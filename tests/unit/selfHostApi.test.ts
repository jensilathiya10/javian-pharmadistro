import { createHmac } from "node:crypto";
import type { AddressInfo } from "node:net";
import type http from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiServer } from "../../deploy/self-host/api-server";

/** The self-hosted API process must behave like the Vercel one for the four functions, without leaking internals and without touching the webhook's raw body. */
let server: http.Server;
let base = "";
const saved = { ...process.env };

beforeAll(async () => {
  delete process.env.SUPABASE_URL; delete process.env.SUPABASE_SERVICE_ROLE_KEY; delete process.env.SUPABASE_PUBLISHABLE_KEY;
  process.env.WHATSAPP_VERIFY_TOKEN = "test-verify-token-not-real";
  process.env.META_APP_SECRET = "test-app-secret-not-real";
  server = createApiServer();
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => { process.env = saved; await new Promise((ok) => server.close(ok)); });

const post = (path: string, body: string, headers: Record<string, string> = {}) => fetch(base + path, { method: "POST", body, headers: { "Content-Type": "application/json", ...headers } });

describe("self-hosted API process", () => {
  it("health answers JSON, says it is not configured, and shows no secrets", async () => {
    const r = await fetch(base + "/api/health");
    const j = await r.json();
    expect(r.status).toBe(200);
    expect(j).toMatchObject({ ok: false, configured: false });
    expect(JSON.stringify(j)).not.toMatch(/test-app-secret|test-verify/);
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
    expect(r.headers.get("cache-control")).toBe("no-store");
  });
  it("unknown paths are 404, and trailing slashes still reach the route", async () => {
    expect((await fetch(base + "/api/nope")).status).toBe(404);
    expect((await fetch(base + "/")).status).toBe(404);
    expect((await fetch(base + "/api/health/")).status).toBe(200);
  });
  it("invoice-share refuses non-POST and malformed or oversized bodies before any database work", async () => {
    expect((await fetch(base + "/api/invoice-share")).status).toBe(405);
    expect((await post("/api/invoice-share", "{not json")).status).toBe(400);
    expect((await post("/api/invoice-share", JSON.stringify({ pad: "x".repeat(1_100_000) }))).status).toBe(413);
  });
  it("invoice-share without sign-in or server configuration is refused, not crashed", async () => {
    const r = await post("/api/invoice-share", JSON.stringify({ invoiceId: "00000000-0000-4000-8000-000000000000" }));
    expect([400, 401, 500]).toContain(r.status);
    expect(JSON.stringify(await r.json())).not.toMatch(/stack|at \w+ \(|node_modules/);
  });
  it("whatsapp webhook: the verification handshake works only with the right token and a safe challenge", async () => {
    const ok = await fetch(`${base}/api/whatsapp-webhook?hub.mode=subscribe&hub.verify_token=test-verify-token-not-real&hub.challenge=12345`);
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe("12345");
    expect(ok.headers.get("content-type")).toMatch(/text\/plain/);
    expect((await fetch(`${base}/api/whatsapp-webhook?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=12345`)).status).toBe(403);
    expect((await fetch(`${base}/api/whatsapp-webhook?hub.mode=subscribe&hub.verify_token=test-verify-token-not-real&hub.challenge=%3Cscript%3E`)).status).toBe(400);
  });
  it("whatsapp webhook: the signature is checked over the exact raw bytes (so the adapter must not have consumed them)", async () => {
    const body = JSON.stringify({ entry: [] });
    const good = "sha256=" + createHmac("sha256", "test-app-secret-not-real").update(body).digest("hex");
    expect((await post("/api/whatsapp-webhook", body, { "X-Hub-Signature-256": good })).status).toBe(200);
    expect((await post("/api/whatsapp-webhook", body + " ", { "X-Hub-Signature-256": good })).status).toBe(401);       // one extra byte
    expect((await post("/api/whatsapp-webhook", body, { "X-Hub-Signature-256": "sha256=00" })).status).toBe(401);
    expect((await post("/api/whatsapp-webhook", body)).status).toBe(401);
  });
  it("keeps idle connections open longer than a reverse proxy does (prevents sporadic 'connection reset' / 502 behind Caddy)", () => {
    expect(server.keepAliveTimeout).toBeGreaterThanOrEqual(60_000);
    expect(server.headersTimeout).toBeGreaterThan(server.keepAliveTimeout);
  });
  it("many requests in a row over reused connections all succeed", async () => {
    for (let i = 0; i < 40; i++) expect((await fetch(base + "/api/health")).status).toBe(200);
  });
  it("only the intended methods reach the webhook", async () => {
    expect((await fetch(base + "/api/whatsapp-webhook", { method: "PUT", body: "{}" })).status).toBe(405);
  });
});
