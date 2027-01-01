import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluateCoupon, normalizeCouponCode, type CouponRule } from "../lib/coupons";
import {
  generatePasswordResetToken,
  hashPasswordResetToken,
  isPasswordResetTokenUsable,
  passwordResetExpiry,
  tokenHashesEqual,
} from "../lib/password-reset";

const base: CouponRule = {
  code: "TEST10",
  discountType: "PERCENTAGE",
  discountValue: 10,
  isActive: true,
  usedCount: 0,
};

test("normalizeCouponCode trims/uppercases", () => {
  assert.equal(normalizeCouponCode(" welcome10 "), "WELCOME10");
});

test("percentage coupon", () => {
  assert.deepEqual(evaluateCoupon(base, 10000), { valid: true, discountAmount: 1000 });
});

test("percentage cap + fixed coupon capped at subtotal", () => {
  assert.deepEqual(evaluateCoupon({ ...base, maxDiscountCap: 500 }, 10000), {
    valid: true, discountAmount: 500,
  });
  assert.deepEqual(
    evaluateCoupon({ ...base, discountType: "FIXED_AMOUNT", discountValue: 500 }, 300),
    { valid: true, discountAmount: 300 }
  );
});

test("inactive / expired / not-yet / usage-limit / min-subtotal rejected", () => {
  const now = new Date("2027-01-01T00:00:00Z");
  assert.equal(evaluateCoupon({ ...base, isActive: false }, 10000, now).valid, false);
  assert.equal(evaluateCoupon({ ...base, endsAt: "2026-12-31T00:00:00Z" }, 10000, now).valid, false);
  assert.equal(evaluateCoupon({ ...base, startsAt: "2027-01-02T00:00:00Z" }, 10000, now).valid, false);
  assert.equal(evaluateCoupon({ ...base, usageLimit: 5, usedCount: 5 }, 10000, now).valid, false);
  assert.equal(evaluateCoupon({ ...base, minSubtotal: 5000 }, 4999, now).valid, false);
  assert.equal(evaluateCoupon(base, 0, now).valid, false);
});

test("reset token: raw != hash, hash stable, expiry + single-use checks", () => {
  const raw = generatePasswordResetToken();
  assert.ok(raw.length >= 40);
  const hash = hashPasswordResetToken(raw);
  assert.notEqual(hash, raw);
  assert.equal(hash, hashPasswordResetToken(raw));
  assert.ok(tokenHashesEqual(hash, hashPasswordResetToken(raw)));
  assert.equal(tokenHashesEqual(hash, hashPasswordResetToken("other")), false);

  const now = new Date("2027-01-01T00:00:00Z");
  const expiresAt = passwordResetExpiry(now);
  assert.equal(expiresAt.getTime() - now.getTime(), 60 * 60 * 1000);
  assert.equal(isPasswordResetTokenUsable({ expiresAt, usedAt: null }, now), true);
  assert.equal(isPasswordResetTokenUsable({ expiresAt, usedAt: now }, now), false);
  assert.equal(
    isPasswordResetTokenUsable({ expiresAt, usedAt: null }, new Date(expiresAt.getTime() + 1)),
    false
  );
});
