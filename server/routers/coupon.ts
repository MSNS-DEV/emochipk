import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { createTRPCRouter, publicProcedure, adminProcedure } from "@/server/trpc";
import { normalizeCouponCode } from "@/lib/coupons";
import { subtotalForItems, validateCouponForSubtotal } from "@/server/coupons";

const CouponInput = z
  .object({
    code: z.string().trim().min(3).max(30).regex(/^[A-Za-z0-9_-]+$/, "Letters, numbers, - and _ only"),
    description: z.string().max(200).optional(),
    discountType: z.enum(["PERCENTAGE", "FIXED_AMOUNT"]),
    discountValue: z.number().positive().max(1_000_000),
    maxDiscountCap: z.number().positive().optional(),
    minSubtotal: z.number().nonnegative().optional(),
    startsAt: z.string().datetime().optional(),
    endsAt: z.string().datetime().optional(),
    isActive: z.boolean().default(true),
    usageLimit: z.number().int().positive().optional(),
    perUserLimit: z.number().int().positive().optional(),
  })
  .refine((v) => v.discountType !== "PERCENTAGE" || v.discountValue <= 100, {
    message: "Percentage discount cannot exceed 100",
  })
  .refine((v) => !v.startsAt || !v.endsAt || new Date(v.endsAt) > new Date(v.startsAt), {
    message: "End date must be after start date",
  });

function toData(input: z.infer<typeof CouponInput>) {
  return {
    code: normalizeCouponCode(input.code),
    description: input.description ?? null,
    discountType: input.discountType,
    discountValue: input.discountValue,
    maxDiscountCap: input.maxDiscountCap ?? null,
    minSubtotal: input.minSubtotal ?? null,
    startsAt: input.startsAt ? new Date(input.startsAt) : null,
    endsAt: input.endsAt ? new Date(input.endsAt) : null,
    isActive: input.isActive,
    usageLimit: input.usageLimit ?? null,
    perUserLimit: input.perUserLimit ?? null,
  };
}

export const couponRouter = createTRPCRouter({
  /** Cart preview — subtotal is recomputed server-side from variant IDs. */
  validate: publicProcedure
    .input(
      z.object({
        code: z.string().trim().min(1).max(30),
        guestEmail: z.string().email().optional(),
        items: z
          .array(z.object({ variantId: z.string(), quantity: z.number().int().positive().max(50) }))
          .min(1),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const subtotal = await subtotalForItems(ctx.db, input.items);
      const { coupon, discountAmount } = await validateCouponForSubtotal(ctx.db, input.code, subtotal, {
        userId: ctx.session?.user?.id ?? null,
        guestEmail: input.guestEmail ?? null,
      });
      return {
        code: coupon.code,
        discountAmount,
        subtotal,
        // Rule returned so the cart can re-price locally as quantities change;
        // order.create re-validates everything server-side regardless.
        discountType: coupon.discountType,
        discountValue: Number(coupon.discountValue),
        maxDiscountCap: coupon.maxDiscountCap == null ? null : Number(coupon.maxDiscountCap),
        minSubtotal: coupon.minSubtotal == null ? null : Number(coupon.minSubtotal),
      };
    }),

  // ─── Admin ────────────────────────────────────────────────────────────────
  list: adminProcedure.query(({ ctx }) =>
    ctx.db.coupon.findMany({ orderBy: { createdAt: "desc" } })
  ),

  create: adminProcedure.input(CouponInput).mutation(async ({ ctx, input }) => {
    const data = toData(input);
    const existing = await ctx.db.coupon.findUnique({ where: { code: data.code } });
    if (existing) throw new TRPCError({ code: "CONFLICT", message: "A coupon with this code already exists." });
    return ctx.db.coupon.create({ data });
  }),

  update: adminProcedure
    .input(z.object({ id: z.string(), data: CouponInput }))
    .mutation(async ({ ctx, input }) => {
      const data = toData(input.data);
      const clash = await ctx.db.coupon.findFirst({ where: { code: data.code, NOT: { id: input.id } } });
      if (clash) throw new TRPCError({ code: "CONFLICT", message: "A coupon with this code already exists." });
      return ctx.db.coupon.update({ where: { id: input.id }, data });
    }),

  setActive: adminProcedure
    .input(z.object({ id: z.string(), isActive: z.boolean() }))
    .mutation(({ ctx, input }) =>
      ctx.db.coupon.update({ where: { id: input.id }, data: { isActive: input.isActive } })
    ),
});
