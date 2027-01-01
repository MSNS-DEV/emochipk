/**
 * Normalize a Pakistani phone number to the digits-only international
 * format WhatsApp Cloud API expects (e.g. "923001234567").
 * Returns null for anything that cannot be a PK mobile number.
 */
export function normalizePkPhone(input: string | null | undefined): string | null {
  if (!input) return null;
  let digits = input.replace(/\D/g, "");
  if (!digits) return null;

  if (digits.startsWith("0092")) digits = digits.slice(2);
  if (digits.startsWith("92") && digits.length === 12) {
    // already international
  } else if (digits.startsWith("0") && digits.length === 11) {
    digits = `92${digits.slice(1)}`;
  } else if (digits.length === 10 && digits.startsWith("3")) {
    digits = `92${digits}`;
  } else {
    return null;
  }

  // PK mobile numbers: 92 + 3XX + 7 digits
  if (!/^923\d{9}$/.test(digits)) return null;
  return digits;
}

export function isValidPkPhone(input: string | null | undefined): boolean {
  return normalizePkPhone(input) !== null;
}
