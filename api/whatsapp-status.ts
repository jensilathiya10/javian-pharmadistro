import { handler, HttpError, userClient } from "./_lib/server";

/** GET /api/whatsapp-status?org=<uuid> — which server-side secrets exist (names only, never values). Needs settings.manage. */
export default handler(async (req, res) => {
  if (req.method !== "GET") throw new HttpError(405, "Method not allowed");
  const org = String(req.query.org ?? "");
  if (!/^[0-9a-f-]{36}$/i.test(org)) throw new HttpError(400, "org required");
  const { client } = userClient(req);
  const { data: perms, error } = await client.rpc("my_permissions", { p_org: org });
  if (error) throw new HttpError(401, "Not signed in");
  if (!(perms as string[] | null)?.includes("settings.manage")) throw new HttpError(403, "Forbidden");
  const { data: last } = await client.from("whatsapp_events").select("event_time").eq("org_id", org).order("event_time", { ascending: false }).limit(1).maybeSingle();
  res.status(200).json({
    secrets: { META_APP_SECRET: !!process.env.META_APP_SECRET, WHATSAPP_VERIFY_TOKEN: !!process.env.WHATSAPP_VERIFY_TOKEN, WHATSAPP_ACCESS_TOKEN: !!process.env.WHATSAPP_ACCESS_TOKEN },
    lastEventAt: last?.event_time ?? null,
  });
});
