/**
 * Password-reset email delivery via Resend's HTTP API (no SDK dependency).
 * Configure RESEND_API_KEY + EMAIL_FROM (or PASSWORD_RESET_FROM_EMAIL) in the
 * tenant env. Without them this returns false and the caller still answers
 * generically — the raw token is never logged or returned to the client.
 */
export async function sendPasswordResetEmail(email: string, rawToken: string): Promise<boolean> {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.PASSWORD_RESET_FROM_EMAIL || process.env.EMAIL_FROM;
  if (!apiKey || !from) {
    console.warn("[password-reset] email delivery not configured (RESEND_API_KEY / EMAIL_FROM missing)");
    return false;
  }
  const base = (process.env.NEXT_PUBLIC_APP_URL || process.env.NEXTAUTH_URL || "https://executivemochi.pk").replace(/\/$/, "");
  const link = `${base}/reset-password?token=${encodeURIComponent(rawToken)}`;
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from,
        to: [email],
        subject: "Reset your Executive Mochi password",
        text: `We received a request to reset your Executive Mochi password.\n\nReset it here (link valid for 1 hour, single use):\n${link}\n\nIf you did not request this, ignore this email — your password stays unchanged.`,
        html: `<p>We received a request to reset your Executive Mochi password.</p><p><a href="${link}">Reset your password</a> (link valid for 1 hour, single use).</p><p>If you did not request this, ignore this email — your password stays unchanged.</p>`,
      }),
    });
    if (!res.ok) {
      console.error("[password-reset] email provider rejected send", res.status);
      return false;
    }
    return true;
  } catch (err) {
    console.error("[password-reset] email send failed", err instanceof Error ? err.message : "unknown");
    return false;
  }
}
