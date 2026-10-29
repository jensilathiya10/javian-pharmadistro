import http from "node:http";
import { pathToFileURL } from "node:url";
import health from "../../api/health";
import invoiceShare from "../../api/invoice-share";
import whatsappStatus from "../../api/whatsapp-status";
import whatsappWebhook, { config as webhookConfig } from "../../api/whatsapp-webhook";

/**
 * Runs the four small server functions in /api WITHOUT Vercel, as one tiny Node process behind the reverse proxy.
 * It only supplies what the functions expect from a Vercel request/response (method, headers, query, parsed JSON body, status/json/send/setHeader);
 * the functions themselves are unchanged. By default it listens on 127.0.0.1 only: the public face is the reverse proxy (Caddy), never this port.
 */
type Handler = (req: any, res: any) => Promise<unknown> | unknown;
interface Route { handler: Handler; rawBody: boolean }

const routes: Record<string, Route> = {
  "/api/health": { handler: health as Handler, rawBody: false },
  "/api/invoice-share": { handler: invoiceShare as Handler, rawBody: false },
  "/api/whatsapp-status": { handler: whatsappStatus as Handler, rawBody: false },
  // the webhook verifies a signature over the exact bytes Meta sent, so its body must stay unread until the function reads it itself
  "/api/whatsapp-webhook": { handler: whatsappWebhook as Handler, rawBody: (webhookConfig as any)?.api?.bodyParser === false },
};

const MAX_JSON_BYTES = 1_000_000;

function decorate(res: http.ServerResponse) {
  const r = res as any;
  r.status = (code: number) => { res.statusCode = code; return r; };
  r.json = (body: unknown) => {
    if (!res.headersSent) res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.end(JSON.stringify(body));
    return r;
  };
  r.send = (body: unknown) => {
    if (body !== null && typeof body === "object") return r.json(body);
    if (!res.headersSent && !res.getHeader("Content-Type")) res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.end(body === undefined ? "" : String(body));
    return r;
  };
  return r;
}

function parseQuery(url: URL): Record<string, string | string[]> {
  const q: Record<string, string | string[]> = {};
  for (const [k, v] of url.searchParams) {
    const prev = q[k];
    q[k] = prev === undefined ? v : Array.isArray(prev) ? [...prev, v] : [prev, v];
  }
  return q;
}

/**
 * Reads a JSON body without ever abandoning the request mid-upload. If the body is too large the promise resolves at once (so we can answer 413),
 * but the remaining bytes keep being read and thrown away: leaving them unread on a reused connection makes the NEXT request on it hang or reset.
 */
function readJson(req: http.IncomingMessage): Promise<{ ok: true; body: unknown } | { ok: false; status: number; error: string }> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = []; let size = 0; let over = false;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (over) return;                                                     // discard the rest of an oversized upload
      if (size > MAX_JSON_BYTES) { over = true; chunks.length = 0; resolve({ ok: false, status: 413, error: "Payload too large" }); return; }
      chunks.push(c);
    });
    req.on("end", () => {
      if (over) return;
      if (!chunks.length) return resolve({ ok: true, body: undefined });
      if (!String(req.headers["content-type"] ?? "").includes("json")) return resolve({ ok: true, body: undefined });
      try { resolve({ ok: true, body: JSON.parse(Buffer.concat(chunks).toString("utf8")) }); } catch { resolve({ ok: false, status: 400, error: "Invalid JSON" }); }
    });
    req.on("error", () => resolve({ ok: false, status: 400, error: "Upload interrupted" }));
  });
}

export function createApiServer() {
  const server = http.createServer(async (req, res) => {
    const r = decorate(res);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      const route = routes[url.pathname.replace(/\/+$/, "") || "/"];
      if (!route) { r.status(404).json({ error: "Not found" }); return; }
      const request = req as any;
      request.query = parseQuery(url);
      if (!route.rawBody && req.method !== "GET" && req.method !== "HEAD") {
        const parsed = await readJson(req);
        if (!parsed.ok) {
          if (parsed.status === 413) {
            // the upload is still arriving: say we will close the connection after answering, and give up on it after 3 s whatever happens
            res.setHeader("Connection", "close");
            const t = setTimeout(() => req.destroy(), 3000); res.once("close", () => clearTimeout(t));
          }
          r.status(parsed.status).json({ error: parsed.error }); return;
        }
        request.body = parsed.body;
      }
      await route.handler(request, r);
      if (!res.writableEnded) res.end();
    } catch {
      // never echo internals to the caller
      if (!res.headersSent) r.status(500).json({ error: "Unexpected server error" }); else res.end();
    }
  });
  // Node closes idle keep-alive connections after 5 s by default, but a reverse proxy (Caddy) keeps connections to us open far longer and reuses them.
  // If we close first, the proxy occasionally sends a request down a connection that has just died ("connection reset" / 502). Stay open longer than any proxy.
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
  return server;
}

// Started directly (node api-server.mjs): listen. Imported by tests: do nothing.
const entry = process.argv[1] ? pathToFileURL(process.argv[1]).href : "";
if (import.meta.url === entry) {
  const port = Number(process.env.API_PORT ?? 3001);
  const host = process.env.API_HOST ?? "127.0.0.1";
  const server = createApiServer();
  server.requestTimeout = 30_000;
  server.listen(port, host, () => console.log(`Javian API listening on http://${host}:${port}`));
  for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => server.close(() => process.exit(0)));
}
