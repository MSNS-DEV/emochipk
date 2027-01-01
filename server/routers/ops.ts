import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { createTRPCRouter, adminProcedure } from "@/server/trpc";
import { actorFromSession, maskRecipient, writeAudit } from "@/lib/audit";
import {
  canIgnore,
  evaluateInternalReconciliation,
  summarizeCodOutstanding,
} from "@/lib/reconciliation";

/**
 * Ops: admin audit log, notification-log viewer, internal reconciliation.
 * Every procedure is ADMIN-gated server-side (adminProcedure re-checks the
 * DB role). Reads never return raw recipient numbers or message body params.
 */

const pageInput = {
  limit: z.number().int().min(1).max(100).default(50),
  cursor: z.string().optional(),
};

function paginate<T extends { id: string }>(rows: T[], limit: number) {
  const hasMore = rows.length > limit;
  const items = hasMore ? rows.slice(0, limit) : rows;
  return { items, nextCursor: hasMore ? items[items.length - 1].id : null };
}

const auditRouter = createTRPCRouter({
  list: adminProcedure
    .input(
      z.object({
        ...pageInput,
        action: z.string().max(100).optional(),
        entityType: z.string().max(60).optional(),
        entityId: z.string().max(100).optional(),
        actorId: z.string().max(100).optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      const rows = await ctx.db.auditLog.findMany({
        where: {
          ...(input.action && { action: input.action }),
          ...(input.entityType && { entityType: input.entityType }),
          ...(input.entityId && { entityId: input.entityId }),
          ...(input.actorId && { actorId: input.actorId }),
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: input.limit + 1,
        ...(input.cursor && { cursor: { id: input.cursor }, skip: 1 }),
      });
      return paginate(rows, input.limit);
    }),

  forEntity: adminProcedure
    .input(
      z.object({
        entityType: z.string().min(1).max(60),
        entityId: z.string().min(1).max(100),
        limit: z.number().int().min(1).max(100).default(50),
      })
    )
    .query(({ ctx, input }) =>
      ctx.db.auditLog.findMany({
        where: { entityType: input.entityType, entityId: input.entityId },
        orderBy: { createdAt: "desc" },
        take: input.limit,
      })
    ),
});

const notificationsRouter = createTRPCRouter({
  list: adminProcedure
    .input(
      z.object({
        ...pageInput,
        status: z
          .enum(["QUEUED", "SENT", "DELIVERED", "READ", "FAILED", "SKIPPED"])
          .optional(),
        event: z.string().max(60).optional(),
        channel: z.string().max(30).optional(),
        orderId: z.string().max(100).optional(),
        search: z.string().max(100).optional(), // order number or provider message id
      })
    )
    .query(async ({ ctx, input }) => {
      const rows = await ctx.db.notificationLog.findMany({
        where: {
          ...(input.status && { status: input.status }),
          ...(input.event && { event: input.event }),
          ...(input.channel && { channel: input.channel }),
          ...(input.orderId && { orderId: input.orderId }),
          ...(input.search && {
            OR: [
              { waMessageId: { contains: input.search } },
              { order: { orderNumber: { contains: input.search, mode: "insensitive" as const } } },
            ],
          }),
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: input.limit + 1,
        ...(input.cursor && { cursor: { id: input.cursor }, skip: 1 }),
        select: {
          id: true,
          orderId: true,
          event: true,
          channel: true,
          recipient: true,
          templateName: true,
          languageCode: true,
          status: true,
          waMessageId: true,
          error: true,
          attempts: true,
          nextAttemptAt: true,
          createdAt: true,
          updatedAt: true,
          order: { select: { orderNumber: true } },
        },
      });
      const masked = rows.map(({ recipient, ...row }) => ({
        ...row,
        recipientMasked: maskRecipient(recipient),
      }));
      return paginate(masked, input.limit);
    }),

  forOrder: adminProcedure
    .input(z.object({ orderId: z.string().min(1) }))
    .query(async ({ ctx, input }) => {
      const rows = await ctx.db.notificationLog.findMany({
        where: { orderId: input.orderId },
        orderBy: { createdAt: "asc" },
        select: {
          id: true,
          event: true,
          channel: true,
          recipient: true,
          templateName: true,
          status: true,
          waMessageId: true,
          error: true,
          attempts: true,
          createdAt: true,
          updatedAt: true,
        },
      });
      return rows.map(({ recipient, ...row }) => ({
        ...row,
        recipientMasked: maskRecipient(recipient),
      }));
    }),

  summary: adminProcedure.query(async ({ ctx }) => {
    const now = new Date();
    const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
    const [today, month] = await Promise.all([
      ctx.db.notificationLog.groupBy({
        by: ["status"],
        where: { createdAt: { gte: startOfDay } },
        _count: { _all: true },
      }),
      ctx.db.notificationLog.groupBy({
        by: ["status"],
        where: { createdAt: { gte: startOfMonth } },
        _count: { _all: true },
      }),
    ]);
    const toCounts = (rows: typeof today) =>
      Object.fromEntries(rows.map((r) => [r.status, r._count._all]));
    const monthCounts = toCounts(month);
    const attempted =
      (monthCounts.SENT ?? 0) +
      (monthCounts.DELIVERED ?? 0) +
      (monthCounts.READ ?? 0) +
      (monthCounts.FAILED ?? 0);
    return {
      today: toCounts(today),
      month: monthCounts,
      monthFailureRate: attempted > 0 ? (monthCounts.FAILED ?? 0) / attempted : 0,
    };
  }),

  /** Requeue a FAILED notification as a NEW row; the failed row is history. */
  resend: adminProcedure
    .input(z.object({ id: z.string().min(1) }))
    .mutation(async ({ ctx, input }) => {
      const original = await ctx.db.notificationLog.findUniqueOrThrow({
        where: { id: input.id },
      });
      if (original.status !== "FAILED") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `Only FAILED notifications can be resent (this one is ${original.status}).`,
        });
      }
      const resendCount = await ctx.db.notificationLog.count({
        where: { idempotencyKey: { startsWith: `${original.idempotencyKey}:resend:` } },
      });
      return ctx.db.$transaction(async (tx) => {
        const created = await tx.notificationLog.create({
          data: {
            orderId: original.orderId,
            event: original.event,
            channel: original.channel,
            recipient: original.recipient,
            templateName: original.templateName,
            languageCode: original.languageCode,
            bodyParams: original.bodyParams as never,
            status: "QUEUED",
            idempotencyKey: `${original.idempotencyKey}:resend:${resendCount + 1}`,
          },
          select: { id: true, status: true, event: true, orderId: true },
        });
        await writeAudit(tx as never, {
          ...actorFromSession(ctx.session),
          source: "ops.notifications.resend",
          action: "notification.resend",
          entityType: "NotificationLog",
          entityId: original.id,
          before: { status: original.status, attempts: original.attempts },
          after: { resendId: created.id, status: "QUEUED" },
        });
        return created;
      });
    }),
});

const reconciliationRouter = createTRPCRouter({
  summary: adminProcedure.query(async ({ ctx }) => {
    const [openBySeverity, lastRuns, codOrders, stuckCount] = await Promise.all([
      ctx.db.reconciliationItem.groupBy({
        by: ["severity"],
        where: { status: "OPEN" },
        _count: { _all: true },
      }),
      ctx.db.reconciliationRun.findMany({ orderBy: { createdAt: "desc" }, take: 5 }),
      ctx.db.order.findMany({
        where: {
          paymentMethod: "COD",
          status: "DELIVERED",
          paymentStatus: "COD_PENDING_COLLECTION",
        },
        select: {
          id: true,
          orderNumber: true,
          status: true,
          paymentMethod: true,
          paymentStatus: true,
          totalAmount: true,
          courierService: true,
          awbNumber: true,
          createdAt: true,
          updatedAt: true,
        },
      }),
      ctx.db.order.count({
        where: {
          paymentStatus: "UNPAID",
          paymentMethod: { notIn: ["COD", "STORE_CREDIT", "LOYALTY_POINTS"] },
          status: { notIn: ["CANCELLED", "CANCELLED_VERIFICATION_FAILED", "RTO", "RETURNED"] },
          createdAt: { lt: new Date(Date.now() - 24 * 60 * 60 * 1000) },
        },
      }),
    ]);
    return {
      openBySeverity: Object.fromEntries(
        openBySeverity.map((r) => [r.severity, r._count._all])
      ),
      lastRuns,
      codOutstanding: summarizeCodOutstanding(codOrders),
      stuckPrepaidCount: stuckCount,
    };
  }),

  items: adminProcedure
    .input(
      z.object({
        ...pageInput,
        status: z.enum(["OPEN", "RESOLVED", "IGNORED"]).optional(),
        severity: z.enum(["INFO", "WARNING", "CRITICAL"]).optional(),
        checkType: z.string().max(60).optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      const rows = await ctx.db.reconciliationItem.findMany({
        where: {
          ...(input.status && { status: input.status }),
          ...(input.severity && { severity: input.severity }),
          ...(input.checkType && { checkType: input.checkType }),
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: input.limit + 1,
        ...(input.cursor && { cursor: { id: input.cursor }, skip: 1 }),
      });
      return paginate(rows, input.limit);
    }),

  /**
   * Run internal checks now. Read-and-flag: creates/refreshes OPEN items by
   * dedupeKey, never reopens RESOLVED/IGNORED items, never mutates orders.
   */
  runNow: adminProcedure.mutation(async ({ ctx }) => {
    const now = new Date();
    const [orders, transactions, storeCredits] = await Promise.all([
      ctx.db.order.findMany({
        select: {
          id: true,
          orderNumber: true,
          status: true,
          paymentMethod: true,
          paymentStatus: true,
          totalAmount: true,
          courierService: true,
          awbNumber: true,
          createdAt: true,
          updatedAt: true,
        },
      }),
      ctx.db.paymentTransaction.findMany({
        select: {
          id: true,
          orderId: true,
          gateway: true,
          status: true,
          amount: true,
          currency: true,
          createdAt: true,
        },
      }),
      ctx.db.storeCredit.findMany({
        select: {
          id: true,
          voucherCode: true,
          amount: true,
          remaining: true,
          status: true,
          expiresAt: true,
        },
      }),
    ]);

    const findings = evaluateInternalReconciliation(orders, transactions, storeCredits, { now });
    const actor = actorFromSession(ctx.session);

    return ctx.db.$transaction(async (tx) => {
      const run = await tx.reconciliationRun.create({
        data: {
          kind: "INTERNAL",
          source: "internal",
          periodFrom: new Date(0),
          periodTo: now,
          status: "COMPLETED",
          completedAt: now,
          createdById: actor.actorId,
          totals: {
            ordersChecked: orders.length,
            transactionsChecked: transactions.length,
            storeCreditsChecked: storeCredits.length,
            findings: findings.length,
            critical: findings.filter((f) => f.severity === "CRITICAL").length,
            warning: findings.filter((f) => f.severity === "WARNING").length,
            varianceMinor: findings.reduce(
              (sum, f) => sum + ((f.actualMinor ?? 0) - (f.expectedMinor ?? 0)),
              0
            ),
          },
        },
      });

      let created = 0;
      let refreshed = 0;
      let skippedResolved = 0;
      for (const finding of findings) {
        const existing = await tx.reconciliationItem.findUnique({
          where: { dedupeKey: finding.dedupeKey },
          select: { id: true, status: true },
        });
        if (!existing) {
          await tx.reconciliationItem.create({
            data: { ...finding, runId: run.id, detail: finding.detail as never },
          });
          created += 1;
        } else if (existing.status === "OPEN") {
          await tx.reconciliationItem.update({
            where: { id: existing.id },
            data: {
              runId: run.id,
              severity: finding.severity,
              expectedMinor: finding.expectedMinor,
              actualMinor: finding.actualMinor,
              detail: finding.detail as never,
            },
          });
          refreshed += 1;
        } else {
          skippedResolved += 1; // same evidence never reopens a closed item
        }
      }

      await writeAudit(tx as never, {
        ...actor,
        source: "ops.reconciliation.runNow",
        action: "reconciliation.run",
        entityType: "ReconciliationRun",
        entityId: run.id,
        after: { findings: findings.length, created, refreshed, skippedResolved },
      });

      return { runId: run.id, findings: findings.length, created, refreshed, skippedResolved };
    });
  }),

  resolveItem: adminProcedure
    .input(
      z.object({
        id: z.string().min(1),
        status: z.enum(["RESOLVED", "IGNORED"]),
        note: z.string().trim().min(3).max(1000),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const item = await ctx.db.reconciliationItem.findUniqueOrThrow({
        where: { id: input.id },
      });
      if (item.status !== "OPEN") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `Item is already ${item.status}.`,
        });
      }
      if (input.status === "IGNORED" && !canIgnore(item.severity)) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "CRITICAL items cannot be ignored; resolve them with a note.",
        });
      }
      const actor = actorFromSession(ctx.session);
      return ctx.db.$transaction(async (tx) => {
        const updated = await tx.reconciliationItem.update({
          where: { id: input.id },
          data: {
            status: input.status,
            resolvedById: actor.actorId,
            resolvedAt: new Date(),
            resolutionNote: input.note,
          },
        });
        await writeAudit(tx as never, {
          ...actor,
          source: "ops.reconciliation.resolveItem",
          action: "reconciliation.resolve",
          entityType: "ReconciliationItem",
          entityId: item.id,
          before: { status: item.status, checkType: item.checkType, severity: item.severity },
          after: { status: input.status },
          reason: input.note,
        });
        return updated;
      });
    }),

  /** Read-only payments aggregation (last 30 days by default). */
  paymentsReport: adminProcedure
    .input(z.object({ days: z.number().int().min(1).max(365).default(30) }))
    .query(async ({ ctx, input }) => {
      const since = new Date(Date.now() - input.days * 24 * 60 * 60 * 1000);
      const grouped = await ctx.db.paymentTransaction.groupBy({
        by: ["gateway", "status"],
        where: { createdAt: { gte: since } },
        _count: { _all: true },
        _sum: { amount: true },
      });
      return {
        since,
        rows: grouped.map((r) => ({
          gateway: r.gateway,
          status: r.status,
          count: r._count._all,
          amount: r._sum.amount?.toString() ?? "0",
        })),
      };
    }),
});

export const opsRouter = createTRPCRouter({
  audit: auditRouter,
  notifications: notificationsRouter,
  reconciliation: reconciliationRouter,
});
