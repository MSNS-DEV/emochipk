import { z } from "zod";
import bcrypt from "bcryptjs";
import { TRPCError } from "@trpc/server";
import { createTRPCRouter, publicProcedure, protectedProcedure, adminProcedure } from "@/server/trpc";
import {
  generatePasswordResetToken,
  hashPasswordResetToken,
  isPasswordResetTokenUsable,
  passwordResetExpiry,
  PASSWORD_RESET_MAX_PER_HOUR,
} from "@/lib/password-reset";
import { sendPasswordResetEmail } from "@/server/password-reset-email";
import { actorFromSession, diffFields, writeAudit } from "@/lib/audit";

export const userRouter = createTRPCRouter({
  /** Public registration — creates User + Customer profile (FR-CRM-01) */
  register: publicProcedure
    .input(
      z.object({
        name: z.string().min(1).max(100),
        email: z.string().email().max(255),
        password: z.string().min(8).max(100),
        phone: z.string().max(20).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const sanitizedEmail = input.email.trim().toLowerCase();
      const existing = await ctx.db.user.findUnique({ where: { email: sanitizedEmail } });
      if (existing) {
        throw new TRPCError({
          code: "CONFLICT",
          message: "An account with this email address already exists.",
        });
      }
      const hashed = await bcrypt.hash(input.password, 12);
      const user = await ctx.db.user.create({
        data: {
          email: sanitizedEmail,
          password: hashed,
          name: input.name.trim(),
          phone: input.phone?.trim(),
          role: "CUSTOMER",
        },
        select: { id: true, email: true, name: true, role: true },
      });
      // Auto-create customer profile
      await ctx.db.customer.create({ data: { userId: user.id } });
      return user;
    }),

  /** Change own password (protected) */
  changePassword: protectedProcedure
    .input(
      z.object({
        currentPassword: z.string(),
        newPassword: z.string().min(8).max(100),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const user = await ctx.db.user.findUniqueOrThrow({ where: { id: ctx.session.user.id } });
      const valid = await bcrypt.compare(input.currentPassword, user.password);
      if (!valid) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Current password is incorrect." });
      }
      const hashed = await bcrypt.hash(input.newPassword, 12);
      await ctx.db.$transaction([
        ctx.db.user.update({
          where: { id: user.id },
          data: { password: hashed, passwordChangedAt: new Date() },
        }),
        ctx.db.passwordResetToken.updateMany({
          where: { userId: user.id, usedAt: null },
          data: { usedAt: new Date() },
        }),
      ]);
      return { success: true };
    }),

  /**
   * Request a password reset. Always answers generically (no account
   * enumeration); a single-use, 1-hour token is emailed when the account
   * exists and email delivery is configured. Raw token is never stored/logged.
   */
  requestPasswordReset: publicProcedure
    .input(z.object({ email: z.string().email().max(255) }))
    .mutation(async ({ ctx, input }) => {
      const email = input.email.trim().toLowerCase();
      const user = await ctx.db.user.findUnique({ where: { email } });
      if (user && user.isActive) {
        const since = new Date(Date.now() - 60 * 60 * 1000);
        const recent = await ctx.db.passwordResetToken.count({
          where: { userId: user.id, createdAt: { gte: since } },
        });
        if (recent < PASSWORD_RESET_MAX_PER_HOUR) {
          const rawToken = generatePasswordResetToken();
          await ctx.db.$transaction([
            ctx.db.passwordResetToken.updateMany({
              where: { userId: user.id, usedAt: null },
              data: { usedAt: new Date() },
            }),
            ctx.db.passwordResetToken.create({
              data: {
                userId: user.id,
                tokenHash: hashPasswordResetToken(rawToken),
                expiresAt: passwordResetExpiry(),
              },
            }),
          ]);
          await sendPasswordResetEmail(user.email, rawToken);
        }
      }
      return { success: true };
    }),

  /** Consume a reset token (single use) and set a new password. */
  resetPassword: publicProcedure
    .input(z.object({ token: z.string().min(20).max(200), newPassword: z.string().min(8).max(100) }))
    .mutation(async ({ ctx, input }) => {
      const record = await ctx.db.passwordResetToken.findUnique({
        where: { tokenHash: hashPasswordResetToken(input.token) },
        include: { user: { select: { id: true, isActive: true } } },
      });
      if (!record || !record.user.isActive || !isPasswordResetTokenUsable(record)) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "This reset link is invalid or has expired. Please request a new one.",
        });
      }
      const hashed = await bcrypt.hash(input.newPassword, 12);
      await ctx.db.$transaction(async (tx) => {
        // Claim the token first so concurrent submits cannot both succeed.
        const claimed = await tx.passwordResetToken.updateMany({
          where: { id: record.id, usedAt: null },
          data: { usedAt: new Date() },
        });
        if (claimed.count !== 1) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "This reset link has already been used." });
        }
        await tx.user.update({
          where: { id: record.userId },
          data: { password: hashed, passwordChangedAt: new Date() },
        });
        await tx.passwordResetToken.updateMany({
          where: { userId: record.userId, usedAt: null },
          data: { usedAt: new Date() },
        });
      });
      return { success: true };
    }),

  /** Admin — paginated user list */
  getAll: adminProcedure
    .input(
      z.object({
        page: z.number().default(1),
        pageSize: z.number().default(20),
        role: z.enum(["ADMIN", "BRANCH_MANAGER", "WAREHOUSE_STAFF", "CUSTOMER"]).optional(),
        search: z.string().optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const where: Record<string, any> = {
        ...(input.role && { role: input.role }),
        ...(input.search && {
          OR: [
            { name: { contains: input.search, mode: "insensitive" } },
            { email: { contains: input.search, mode: "insensitive" } },
          ],
        }),
      };
      const [total, items] = await Promise.all([
        ctx.db.user.count({ where }),
        ctx.db.user.findMany({
          where,
          skip: (input.page - 1) * input.pageSize,
          take: input.pageSize,
          orderBy: { createdAt: "desc" },
          select: { id: true, name: true, email: true, phone: true, role: true, isActive: true, createdAt: true },
        }),
      ]);
      return { items, total, totalPages: Math.ceil(total / input.pageSize) };
    }),

  /** Admin — create staff user */
  create: adminProcedure
    .input(
      z.object({
        name: z.string().min(1).max(100),
        email: z.string().email().max(255),
        password: z.string().min(8).max(100),
        phone: z.string().max(20).optional(),
        role: z.enum(["ADMIN", "BRANCH_MANAGER", "WAREHOUSE_STAFF"]),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const sanitizedEmail = input.email.trim().toLowerCase();
      const existing = await ctx.db.user.findUnique({ where: { email: sanitizedEmail } });
      if (existing) {
        throw new TRPCError({ code: "CONFLICT", message: "Email is already in use." });
      }
      const hashed = await bcrypt.hash(input.password, 12);
      return ctx.db.$transaction(async (tx) => {
        const created = await tx.user.create({
          data: { ...input, email: sanitizedEmail, password: hashed },
          select: { id: true, name: true, email: true, role: true, createdAt: true },
        });
        await writeAudit(tx as never, {
          ...actorFromSession(ctx.session),
          source: "user.create",
          action: "user.create",
          entityType: "User",
          entityId: created.id,
          after: { email: created.email, role: created.role },
        });
        return created;
      });
    }),

  /** Admin — update user role / status (excludes password hash, prevents self-lockout) */
  update: adminProcedure
    .input(
      z.object({
        id: z.string(),
        role: z.enum(["ADMIN", "BRANCH_MANAGER", "WAREHOUSE_STAFF", "CUSTOMER"]).optional(),
        isActive: z.boolean().optional(),
        name: z.string().max(100).optional(),
        phone: z.string().max(20).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { id, ...data } = input;

      // Defend against self-lockout / accidental self-demotion
      if (id === ctx.session.user.id) {
        if (data.isActive === false) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Administrators cannot deactivate their own account.",
          });
        }
        if (data.role && data.role !== "ADMIN") {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Administrators cannot remove their own ADMIN role.",
          });
        }
      }

      const before = await ctx.db.user.findUniqueOrThrow({
        where: { id },
        select: { name: true, phone: true, role: true, isActive: true },
      });
      return ctx.db.$transaction(async (tx) => {
        const updated = await tx.user.update({
          where: { id },
          data,
          select: {
            id: true,
            name: true,
            email: true,
            phone: true,
            role: true,
            isActive: true,
            createdAt: true,
            updatedAt: true,
          },
        });
        const diff = diffFields(
          before as unknown as Record<string, unknown>,
          updated as unknown as Record<string, unknown>,
          ["name", "phone", "role", "isActive"]
        );
        await writeAudit(tx as never, {
          ...actorFromSession(ctx.session),
          source: "user.update",
          action: "user.update",
          entityType: "User",
          entityId: id,
          before: diff.before,
          after: diff.after,
        });
        return updated;
      });
    }),
});
