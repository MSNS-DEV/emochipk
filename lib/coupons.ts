export type CouponDiscountType = "PERCENTAGE" | "FIXED_AMOUNT";

export interface CouponRule {
  code: string;
  discountType: CouponDiscountType;
  /** 10 means 10% for PERCENTAGE, PKR 10 for FIXED_AMOUNT. */
  discountValue: number;
  maxDiscountCap?: number | null;
  minSubtotal?: number | null;
  startsAt?: Date | string | null;
  endsAt?: Date | string | null;
  isActive: boolean;
  usageLimit?: number | null;
  usedCount: number;
}

export type CouponEvaluation =
  | { valid: true; discountAmount: number }
  | { valid: false; discountAmount: 0; reason: string };

export function normalizeCouponCode(code: string): string {
  return code.trim().toUpperCase().replace(/\s+/g, "");
}

/** Pure, shared by cart preview, validate endpoint and order creation. */
export function evaluateCoupon(
  coupon: CouponRule,
  subtotal: number,
  now: Date = new Date()
): CouponEvaluation {
  const fail = (reason: string): CouponEvaluation => ({ valid: false, discountAmount: 0, reason });
  if (!coupon.isActive) return fail("This coupon is no longer active.");
  if (coupon.startsAt && now < new Date(coupon.startsAt)) return fail("This coupon is not active yet.");
  if (coupon.endsAt && now > new Date(coupon.endsAt)) return fail("This coupon has expired.");
  if (coupon.usageLimit != null && coupon.usedCount >= coupon.usageLimit)
    return fail("This coupon has reached its usage limit.");
  if (!Number.isFinite(subtotal) || subtotal <= 0) return fail("Your cart is empty.");
  if (coupon.minSubtotal != null && subtotal < coupon.minSubtotal)
    return fail(`This coupon needs a subtotal of at least PKR ${coupon.minSubtotal.toLocaleString()}.`);
  if (!Number.isFinite(coupon.discountValue) || coupon.discountValue <= 0)
    return fail("This coupon is not valid.");

  let discount =
    coupon.discountType === "PERCENTAGE"
      ? Math.round((subtotal * Math.min(coupon.discountValue, 100)) / 100)
      : Math.round(coupon.discountValue);
  if (coupon.maxDiscountCap != null) discount = Math.min(discount, Math.round(coupon.maxDiscountCap));
  discount = Math.max(0, Math.min(discount, Math.round(subtotal)));
  if (discount <= 0) return fail("This coupon does not apply to this cart.");
  return { valid: true, discountAmount: discount };
}
