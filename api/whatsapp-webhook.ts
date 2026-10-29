import type { ApiRequest as VercelRequest, ApiResponse as VercelResponse } from "./_lib/types";
import { adminClient, handler, HttpError, rateLimit } from "./_lib/server";
import { parseStatuses, STATUS_RANK, verifySignature } from "./_lib/whatsapp";

// The signature is computed over the exact bytes Meta sent, so the body must not be parsed before it is verified.
export const config = { api: { bodyParser: false } };

async function readRaw(req: VercelRequest): Promise<Buffer> {
  const chunks: Buffer[] = []; let size = 0;
  for await (const c of req) { const b = Buffer.from(c); size += b.length; if (size > 256_000) throw new HttpError(413, "Payload too large"); chunks.push(b); }
  return Buffer.concat(chunks);
}

/**
 * GET  — Meta's one-time endpoint verification (hub.challenge), checked against WHATSAPP_VERIFY_TOKEN.
 * POST — delivery receipts. Rejected unless the X-Hub-Signature-256 HMAC (META_APP_SECRET) matches. Idempotent: Meta retries.
 */
export default handler(async (req: VercelRequest, res: VercelResponse) => {
  if (req.method === "GET") {
    const token = process.env.WHATSAPP_VERIFY_TOKEN;
    if (token && req.query["hub.mode"] === "subscribe" && req.query["hub.verify_token"] === token) {
      const challenge = String(req.query["hub.challenge"] ?? "");
      if (!/^[A-Za-z0-9_-]{1,100}$/.test(challenge)) throw new HttpError(400, "Bad challenge");   // numeric in practice; refuse anything that could be markup
      res.setHeader("Content-Type", "text/plain; charset=utf-8");
      return res.status(200).send(challenge);
    }
    throw new HttpError(403, "Verification failed");
  }
  if (req.method !== "POST") throw new HttpError(405, "Method not allowed");
  rateLimit(`wa:${req.headers["x-forwarded-for"] ?? "x"}`, 300);
  const raw = await readRaw(req);
  if (!verifySignature(raw, req.headers["x-hub-signature-256"] as string | undefined, process.env.META_APP_SECRET)) throw new HttpError(401, "Bad signature");
  let payload: unknown;
  try { payload = JSON.parse(raw.toString("utf8")); } catch { throw new HttpError(400, "Invalid JSON"); }
  const events = parseStatuses(payload);
  if (events.length) {
    const db = adminClient();
    for (const ev of events) {
      const { data: log } = await db.from("notification_logs").select("id,org_id,status").eq("provider_message_id", ev.messageId).maybeSingle();
      // Receipts for messages we never logged are dropped: they cannot be attributed to a tenant.
      if (!log) continue;
      await db.from("whatsapp_events").upsert({ org_id: log.org_id, provider_message_id: ev.messageId, status: ev.status, event_time: ev.at.toISOString() }, { onConflict: "provider_message_id,status", ignoreDuplicates: true });
      if ((STATUS_RANK as Record<string, number>)[ev.status] > (STATUS_RANK as Record<string, number>)[log.status]) await db.from("notification_logs").update({ status: ev.status }).eq("id", log.id);
    }
  }
  res.status(200).json({ ok: true });
});
