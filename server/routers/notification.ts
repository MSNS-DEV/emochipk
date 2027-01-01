import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { createTRPCRouter, adminProcedure } from "@/server/trpc";
import { isWhatsAppConfigured, sendWhatsAppTemplate } from "@/lib/whatsapp/client";
import { normalizePkPhone } from "@/lib/whatsapp/phone";
import { getNotificationSettings } from "@/lib/whatsapp/notify";
import { NOTIFICATION_EVENTS, templateNameForEvent } from "@/lib/whatsapp/templates";

const StaffNumberSchema = z.object({
  name: z.string().min(1).max(80),
  phone: z.string().min(10).max(20),
  role: z.string().max(40).optional(),
  active: z.boolean().default(true),
});

/**
 * Admin notification settings (Phase 1 WhatsApp).
 * Secrets are never stored here — only toggles and staff numbers.
 * Sending also requires the WhatsApp env credentials on the tenant.
 */
export const notificationRouter = createTRPCRouter({
  getSettings: adminProcedure.query(async ({ ctx }) => {
    const settings = await getNotificationSettings(ctx.db);
    return {
      enabled: settings.enabled,
      eventToggles: (settings.eventToggles ?? {}) as Record<string, boolean>,
      staffNumbers: (settings.staffNumbers ?? []) as z.infer<
        typeof StaffNumberSchema
      >[],
      publicNumber: settings.publicNumber,
      whatsappConfigured: isWhatsAppConfigured(),
      events: NOTIFICATION_EVENTS.map((event) => ({
        event,
        templateName: templateNameForEvent(event),
      })),
    };
  }),

  updateSettings: adminProcedure
    .input(
      z.object({
        enabled: z.boolean(),
        eventToggles: z.record(z.boolean()),
        staffNumbers: z.array(StaffNumberSchema).max(20),
        publicNumber: z.string().max(20).nullable().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      for (const member of input.staffNumbers) {
        if (!normalizePkPhone(member.phone)) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `Invalid staff phone number for ${member.name}.`,
          });
        }
      }
      await getNotificationSettings(ctx.db);
      return ctx.db.notificationSettings.update({
        where: { id: "singleton" },
        data: {
          enabled: input.enabled,
          eventToggles: input.eventToggles,
          staffNumbers: input.staffNumbers,
          publicNumber: input.publicNumber ?? null,
        },
      });
    }),

  listLogs: adminProcedure
    .input(z.object({ limit: z.number().int().min(1).max(100).default(50) }))
    .query(async ({ ctx, input }) => {
      const [logs, monthCount] = await Promise.all([
        ctx.db.notificationLog.findMany({
          orderBy: { createdAt: "desc" },
          take: input.limit,
          include: { order: { select: { orderNumber: true } } },
        }),
        ctx.db.notificationLog.count({
          where: {
            status: { in: ["SENT", "DELIVERED", "READ"] },
            createdAt: {
              gte: new Date(new Date().getFullYear(), new Date().getMonth(), 1),
            },
          },
        }),
      ]);
      return { logs, sentThisMonth: monthCount };
    }),

  /** Send the order_confirmed template to one number to prove the setup. */
  testSend: adminProcedure
    .input(z.object({ phone: z.string().min(10).max(20) }))
    .mutation(async ({ input }) => {
      if (!isWhatsAppConfigured()) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message:
            "WhatsApp is not configured on the server (WHATSAPP_ACCESS_TOKEN / WHATSAPP_PHONE_NUMBER_ID).",
        });
      }
      const result = await sendWhatsAppTemplate({
        to: input.phone,
        templateName: templateNameForEvent("order_confirmed"),
        bodyParams: ["Test", "EM-TEST", "PKR 0"],
      });
      if (!result.ok) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: result.error || "Test send failed.",
        });
      }
      return { ok: true, waMessageId: result.waMessageId ?? null };
    }),
});
