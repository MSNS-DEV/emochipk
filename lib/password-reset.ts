import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export const PASSWORD_RESET_TTL_MS = 60 * 60 * 1000; // 1 hour
export const PASSWORD_RESET_MAX_PER_HOUR = 3;

export function generatePasswordResetToken(): string {
  return randomBytes(32).toString("base64url");
}

/** Only this hash is stored; a DB leak does not yield usable reset links. */
export function hashPasswordResetToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function passwordResetExpiry(from: Date = new Date()): Date {
  return new Date(from.getTime() + PASSWORD_RESET_TTL_MS);
}

export function isPasswordResetTokenUsable(
  record: { expiresAt: Date; usedAt: Date | null },
  now: Date = new Date()
): boolean {
  return !record.usedAt && record.expiresAt.getTime() > now.getTime();
}

/** Constant-time compare for completeness where a hash is checked in code. */
export function tokenHashesEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}
