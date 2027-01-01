/**
 * Admin audit log helper.
 *
 * Rules (see docs/audit-reconciliation.md):
 * - Append-only: app code only inserts AuditLog rows, never updates/deletes.
 * - Write in the SAME DB transaction as the mutation it describes.
 * - before/after hold changed fields only, redacted: no passwords, tokens,
 *   secrets or card data; phone/email are masked.
 */

const SENSITIVE_KEY =
  /password|passwd|secret|token|api[-_]?key|authorization|cookie|credential|private|hash|cvv|cvc|cardnumber|pan\b/i;
const PHONE_KEY = /phone|mobile|whatsapp|recipient/i;
const EMAIL_KEY = /email/i;

export function maskPhone(value: string): string {
  const digits = value.replace(/\D/g, "");
  if (digits.length <= 4) return "••••";
  return `${digits.slice(0, 2)}•••••${digits.slice(-4)}`;
}

export function maskEmail(value: string): string {
  const [local, domain] = value.split("@");
  if (!domain) return "••••";
  return `${(local || "•").slice(0, 1)}•••@${domain}`;
}

export function maskRecipient(value: string): string {
  return value.includes("@") ? maskEmail(value) : maskPhone(value);
}

/** Deep-redact a value for storage in AuditLog.before/after or API output. */
export function redactValue(value: unknown, key = ""): unknown {
  if (SENSITIVE_KEY.test(key)) return "[redacted]";
  if (value === null || value === undefined) return value ?? null;
  if (typeof value === "string") {
    if (PHONE_KEY.test(key)) return maskPhone(value);
    if (EMAIL_KEY.test(key)) return maskEmail(value);
    return value.length > 500 ? `${value.slice(0, 500)}…` : value;
  }
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => redactValue(v, key));
  if (typeof value === "object") {
    // Prisma Decimal and similar: serialize via toString, not internal fields.
    const ctor = (value as { constructor?: { name?: string } }).constructor?.name;
    if (ctor === "Decimal" || ctor === "Decimal2") return String(value);
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = redactValue(v, k);
    }
    return out;
  }
  return String(value);
}

export function redactRecord(
  record: Record<string, unknown> | null | undefined
): Record<string, unknown> | null {
  if (!record) return null;
  return redactValue(record) as Record<string, unknown>;
}

/** Changed-fields-only, redacted before/after pair for an update. */
export function diffFields(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  keys?: string[]
): { before: Record<string, unknown>; after: Record<string, unknown> } {
  const fields = keys ?? Object.keys(after);
  const b: Record<string, unknown> = {};
  const a: Record<string, unknown> = {};
  for (const k of fields) {
    if (String(before[k] ?? "") !== String(after[k] ?? "")) {
      b[k] = redactValue(before[k] ?? null, k);
      a[k] = redactValue(after[k] ?? null, k);
    }
  }
  return { before: b, after: a };
}

export interface AuditEntry {
  actorType?: "USER" | "SYSTEM" | "WEBHOOK";
  actorId?: string | null;
  actorRole?: string | null;
  source?: string;
  action: string;
  entityType: string;
  entityId: string;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
  reason?: string | null;
  requestId?: string | null;
}

interface AuditWriter {
  auditLog: { create: (args: { data: Record<string, unknown> }) => Promise<unknown> };
}

/**
 * Insert one audit row. Pass the transaction client (`tx`) so the audit row
 * commits or rolls back together with the mutation.
 */
export async function writeAudit(db: AuditWriter, entry: AuditEntry): Promise<void> {
  await db.auditLog.create({
    data: {
      actorType: entry.actorType ?? (entry.actorId ? "USER" : "SYSTEM"),
      actorId: entry.actorId ?? null,
      actorRole: entry.actorRole ?? null,
      source: entry.source ?? null,
      action: entry.action,
      entityType: entry.entityType,
      entityId: entry.entityId,
      before: redactRecord(entry.before),
      after: redactRecord(entry.after),
      reason: entry.reason?.slice(0, 1000) ?? null,
      requestId: entry.requestId ?? null,
    },
  });
}

/** Actor fields from a NextAuth session user, for tRPC mutations. */
export function actorFromSession(session: {
  user?: { id?: string; role?: string } | null;
} | null | undefined): { actorId: string | null; actorRole: string | null } {
  return {
    actorId: session?.user?.id ?? null,
    actorRole: session?.user?.role ?? null,
  };
}
