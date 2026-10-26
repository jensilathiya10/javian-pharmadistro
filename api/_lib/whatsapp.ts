import { createHmac, timingSafeEqual } from "node:crypto";

/** Meta signs each webhook body: header `X-Hub-Signature-256: sha256=<hex HMAC of the RAW body with the app secret>`. */
export function verifySignature(rawBody: Buffer | string, header: string | undefined, appSecret: string | undefined): boolean {
  if (!appSecret || !header?.startsWith("sha256=")) return false;
  const expected = createHmac("sha256", appSecret).update(rawBody).digest();
  const given = Buffer.from(header.slice(7), "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export interface StatusEvent { phoneNumberId: string; messageId: string; status: "sent" | "delivered" | "read" | "failed"; at: Date }

/** Pulls delivery receipts out of a webhook payload. Unknown shapes/statuses are ignored, never trusted. */
export function parseStatuses(payload: unknown): StatusEvent[] {
  const out: StatusEvent[] = [];
  const entries = (payload as any)?.entry;
  if (!Array.isArray(entries)) return out;
  for (const e of entries) for (const c of Array.isArray(e?.changes) ? e.changes : []) {
    const v = c?.value; const phoneNumberId = String(v?.metadata?.phone_number_id ?? "");
    for (const s of Array.isArray(v?.statuses) ? v.statuses : []) {
      if (typeof s?.id !== "string" || !["sent", "delivered", "read", "failed"].includes(s?.status)) continue;
      const ts = Number(s.timestamp);
      out.push({ phoneNumberId, messageId: s.id, status: s.status, at: Number.isFinite(ts) && ts > 0 ? new Date(ts * 1000) : new Date() });
    }
  }
  return out;
}

/** Receipts only move a message forward (sent -> delivered -> read); `failed` always wins. A late "sent" must not undo "read". */
export const STATUS_RANK = { prepared: 0, sent: 1, delivered: 2, read: 3, failed: 4 } as const;
