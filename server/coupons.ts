import { TRPCError } from "@trpc/server";
import type { PrismaClient } from "@prisma/client";
import { evaluateCoupon, normalizeCouponCode } from "@/lib/coupons";

type Db = PrismaClient | Parameters<Parameters<PrismaClient["$transaction"]>[0]>[0];

export interface CouponIdentity {
  userId?: string | null;
  guestEmail?: string | null;
}

/**
 * Loads a coupon and validates it against a server-computed subtotal.
 * Throws BAD_REQUEST with a customer-safe reason; never trusts client totals.
 */
export async function validateCouponForSubtotal(
  db: Db,
  rawCode: string,
  subtotal: number,
  identity: CouponIdentity = {}
) {
  const code = normalizeCouponCode(rawCode);
  const coupon = await db.coupon.findUnique({ where: { code } });
  if (!coupon) throw new TRPCError({ code: "BAD_REQUEST", message: "Invalid coupon code." });

  const result = evaluateCoupon(
    {
      code: coupon.code,
      discountType: coupon.discountType,
      discountValue: Number(coupon.discountValue),
      maxDiscountCap: coupon.maxDiscountCap == null ? null : Number(coupon.maxDiscountCap),
      minSubtotal: coupon.minSubtotal == null ? null : Number(coupon.minSubtotal),
      startsAt: coupon.startsAt,
      endsAt: coupon.endsAt,
      isActive: coupon.isActive,
      usageLimit: coupon.usageLimit,
      usedCount: coupon.usedCount,
    },
    subtotal
  );
  if (!result.valid) throw new TRPCError({ code: "BAD_REQUEST", message: result.reason });

  if (coupon.perUserLimit != null) {
    const guestEmail = identity.guestEmail?.trim().toLowerCase() || null;
    if (identity.userId || guestEmail) {
      const used = await db.couponRedemption.count({
        where: {
          couponId: coupon.id,
          ...(identity.userId ? { userId: identity.userId } : { guestEmail }),
        },
      });
      if (used >= coupon.perUserLimit) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "You have already used this coupon the maximum number of times.",
        });
      }
    }
  }
  return { coupon, discountAmount: result.discountAmount };
}

/** Server-side subtotal for a set of variants (same pricing rule as order.create). */
export async function subtotalForItems(
  db: Db,
  items: { variantId: string; quantity: number }[]
): Promise<number> {
  const itemMap = new Map<string, number>();
  for (const i of items) itemMap.set(i.variantId, (itemMap.get(i.variantId) ?? 0) + i.quantity);
  const variants = await db.productVariant.findMany({
    where: { id: { in: [...itemMap.keys()] } },
    include: { product: true },
  });
  let subtotal = 0;
  for (const [variantId, quantity] of itemMap) {
    const variant = variants.find((v) => v.id === variantId);
    if (!variant) throw new TRPCError({ code: "NOT_FOUND", message: "A cart item is no longer available." });
    const unitPrice =
      Number(variant.product.salePrice ?? variant.product.basePrice) + Number(variant.priceDelta);
    subtotal += unitPrice * quantity;
  }
  return subtotal;
}
