#!/usr/bin/env node
// Docker-free LOCAL DEVELOPMENT backend for Javian PharmaDistro.
//
//   PGlite (real PostgreSQL in WASM)  <-socket->  PostgREST  <-proxy-  this server (http://localhost:54321)
//
// This server also emulates the tiny slice of Supabase Auth + Storage the app uses (password sign-in, sessions,
// private bucket with signed URLs). It applies the real migrations in supabase/migrations and supabase/seed.sql,
// so RLS and every SQL function behave exactly as they will on Supabase.
//
// !! DEV/TEST ONLY. In-memory data, plaintext dev passwords, no email, no rate limits. Never expose this to a network
// !! and never use it as a production backend. Production uses Supabase (see docs/deployment.md).
//
// Usage: node scripts/local-stack.mjs --postgrest <path-to-postgrest.exe>   (or set POSTGREST_BIN)
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const argOf = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const POSTGREST = argOf("--postgrest") ?? process.env.POSTGREST_BIN;
const API_PORT = 54321, PG_PORT = 54329, REST_PORT = 54330;
// Persisted so restarting the stack doesn't invalidate sessions already stored in the browser.
const secretFile = path.join(root, ".local-jwt-secret");
const JWT_SECRET = fs.existsSync(secretFile) ? fs.readFileSync(secretFile, "utf8").trim() : randomBytes(32).toString("hex");
fs.writeFileSync(secretFile, JWT_SECRET);

if (!POSTGREST || !fs.existsSync(POSTGREST)) {
  console.error("PostgREST binary not found. Download it from https://github.com/PostgREST/postgrest/releases and pass --postgrest <path>.");
  process.exit(1);
}

// ------------------------------------------------------------------ JWT (HS256)
const b64 = (o) => Buffer.from(typeof o === "string" ? o : JSON.stringify(o)).toString("base64url");
const sign = (claims) => { const h = b64({ alg: "HS256", typ: "JWT" }), p = b64(claims), s = createHmac("sha256", JWT_SECRET).update(`${h}.${p}`).digest("base64url"); return `${h}.${p}.${s}`; };
function verify(token) {
  const [h, p, s] = (token ?? "").split(".");
  if (!h || !p || !s) return null;
  if (createHmac("sha256", JWT_SECRET).update(`${h}.${p}`).digest("base64url") !== s) return null;
  const c = JSON.parse(Buffer.from(p, "base64url").toString());
  return c.exp && c.exp < Date.now() / 1000 ? null : c;
}
const FAR = Math.floor(Date.now() / 1000) + 10 * 365 * 86400;
const ANON_KEY = sign({ role: "anon", iss: "local-dev", exp: FAR });
const SERVICE_KEY = sign({ role: "service_role", iss: "local-dev", exp: FAR });

// ------------------------------------------------------------------ database
const db = new PGlite();
await db.exec(fs.readFileSync(path.join(root, "scripts/lib/supabase-shim.sql"), "utf8"));
await db.exec("create table auth.local_passwords (user_id uuid primary key references auth.users(id), password text not null);");
const migDir = path.join(root, "supabase/migrations");
for (const f of fs.readdirSync(migDir).filter((x) => x.endsWith(".sql")).sort()) { await db.exec(fs.readFileSync(path.join(migDir, f), "utf8")); console.log("migrated", f); }

// Auth lookups are served from memory. PostgREST and this process share ONE in-process database connection, so a direct query issued while
// a PostgREST transaction is open would run under that request's restricted role. Only writes (sign-up) touch the database.
const usersById = new Map(), usersByEmail = new Map();
async function createUser(email, password, name) {
  const meta = { full_name: name };
  const r = await db.query("insert into auth.users (email, raw_user_meta_data) values ($1, $2::jsonb) returning id, created_at", [email, JSON.stringify(meta)]);
  await db.query("insert into auth.local_passwords values ($1, $2)", [r.rows[0].id, password]);
  const u = { id: r.rows[0].id, email, password, meta, created_at: new Date(r.rows[0].created_at).toISOString() };
  usersById.set(u.id, u); usersByEmail.set(email.toLowerCase(), u);
  return u.id;
}
const DEMO = { email: "demo@javian.test", password: "Demo@12345" };
const OTHER = { email: "other@javian.test", password: "Other@12345" };
await createUser(DEMO.email, DEMO.password, "Demo Owner");
const otherId = await createUser(OTHER.email, OTHER.password, "Other Tenant Owner");
await createUser("billing@javian.test", "Billing@12345", "Demo Billing Clerk");
await createUser("auditor@javian.test", "Auditor@12345", "Demo Auditor");
await createUser("manager@javian.test", "Manager@12345", "Demo Manager");
await createUser("warehouse@javian.test", "Warehouse@12345", "Demo Warehouse Staff");
await createUser("accounts@javian.test", "Accounts@12345", "Demo Accountant");
const salesId = await createUser("sales@javian.test", "Sales@12345", "Demo Salesman");
await db.exec("set app.allow_demo_seed = 'on'");   // local emulator only: the seed refuses to run anywhere else unless this is set on purpose
await db.exec(fs.readFileSync(path.join(root, "supabase/seed.sql"), "utf8"));
// second tenant, to demonstrate isolation
await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ sub: otherId })]);
await db.exec("select create_organization('Other Tenant Pharma', '27', null, null, 'Pune', 'PUN')");
await db.exec("reset all");
// give the demo org its billing + auditor staff
await db.query("select set_config('request.jwt.claims', (select json_build_object('sub', id)::text from auth.users where email = $1), false)", [DEMO.email]);
await db.exec(`select add_member((select id from organizations where name = 'Demo Pharma Distributors'), 'billing@javian.test', 'billing');
               select add_member((select id from organizations where name = 'Demo Pharma Distributors'), 'auditor@javian.test', 'auditor');
               select add_member((select id from organizations where name = 'Demo Pharma Distributors'), 'manager@javian.test', 'manager');
               select add_member((select id from organizations where name = 'Demo Pharma Distributors'), 'warehouse@javian.test', 'inventory');
               select add_member((select id from organizations where name = 'Demo Pharma Distributors'), 'accounts@javian.test', 'accounts');
               select add_member((select id from organizations where name = 'Demo Pharma Distributors'), 'sales@javian.test', 'salesman');
               select set_salesman_assignment((select id from organizations where name = 'Demo Pharma Distributors'), '${salesId}'::uuid, (select id from customers where name = 'Shree Ram Medical'), true);
               select set_salesman_assignment((select id from organizations where name = 'Demo Pharma Distributors'), '${salesId}'::uuid, (select id from customers where name = 'City Care Pharmacy'), true);`);
// one submitted order from the salesman, so the Orders inbox has something to approve
await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ sub: salesId })]);
await db.exec(`select create_sales_order((select id from branches limit 1), (select id from customers where name = 'Shree Ram Medical'),
  jsonb_build_array(jsonb_build_object('product_id', (select id from products where brand_name = 'Febrinil'), 'qty', 50), jsonb_build_object('product_id', (select id from products where brand_name = 'Metfomin SR'), 'qty', 30)),
  'Monday visit', 'demo-order-0001', true);`);
await db.exec("reset all");

const sock = new PGLiteSocketServer({ db, port: PG_PORT, host: "127.0.0.1", maxConnections: 8 });
await sock.start();

// ------------------------------------------------------------------ PostgREST
const rest = spawn(POSTGREST, [], {
  env: {
    ...process.env, PGRST_DB_URI: `postgres://postgres@127.0.0.1:${PG_PORT}/postgres?sslmode=disable`, PGRST_DB_SCHEMAS: "public", PGRST_DB_ANON_ROLE: "anon",
    PGRST_JWT_SECRET: JWT_SECRET, PGRST_DB_POOL: "1", PGRST_DB_PREPARED_STATEMENTS: "false",PGRST_SERVER_PORT: String(REST_PORT), PGRST_SERVER_HOST: "127.0.0.1", PGRST_DB_CHANNEL_ENABLED: "false",
    PGRST_DB_CONFIG: "false",
  },
  stdio: ["ignore", "pipe", "pipe"],
});
rest.stdout.on("data", (d) => process.stdout.write(`[postgrest] ${d}`));
rest.stderr.on("data", (d) => process.stderr.write(`[postgrest] ${d}`));
process.on("exit", () => rest.kill());
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => process.exit(0));

// ------------------------------------------------------------------ Auth + Storage emulation
const objects = new Map(); // "bucket/path" -> { bytes, type }
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "*", "Access-Control-Expose-Headers": "*" };
let reqHeaders = "authorization, apikey, content-type, x-client-info, prefer, range, accept-profile, content-profile, x-supabase-api-version";
const send = (res, code, body, headers = {}) => { res.writeHead(code, { ...cors, "Access-Control-Allow-Headers": reqHeaders, "Content-Type": "application/json", ...headers }); res.end(body === undefined ? undefined : typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body)); };
const readBody = (req) => new Promise((ok) => { const c = []; req.on("data", (d) => c.push(d)); req.on("end", () => ok(Buffer.concat(c))); });

async function sessionFor(userId) {
  const cu = usersById.get(userId);
  const u = { id: cu.id, email: cu.email, raw_user_meta_data: cu.meta, created_at: cu.created_at };
  const now = Math.floor(Date.now() / 1000), exp = now + 3600;
  const access = sign({ sub: u.id, role: "authenticated", aud: "authenticated", email: u.email, iat: now, exp });
  return {
    access_token: access, token_type: "bearer", expires_in: 3600, expires_at: exp, refresh_token: Buffer.from(u.id).toString("base64url"),
    user: { id: u.id, aud: "authenticated", role: "authenticated", email: u.email, email_confirmed_at: u.created_at, app_metadata: { provider: "email" }, user_metadata: u.raw_user_meta_data ?? {}, created_at: u.created_at },
  };
}

/** Run SQL as an end user so storage RLS policies are really evaluated. */
async function asUser(uid, fn) {
  await db.exec("reset role");
  await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ sub: uid, role: "authenticated" })]);
  await db.exec("set role authenticated");
  try { return await fn(); } finally { await db.exec("reset role"); }
}

async function handleAuth(req, res, url) {
  const p = url.pathname.replace("/auth/v1", "");
  if (p === "/health") return send(res, 200, { status: "ok" });
  if (p === "/logout") return send(res, 204);
  if (p === "/user") {
    const c = verify((req.headers.authorization ?? "").replace(/^Bearer /, ""));
    return c?.sub && usersById.has(c.sub) ? send(res, 200, (await sessionFor(c.sub)).user) : send(res, 401, { message: "invalid token" });
  }
  const body = JSON.parse((await readBody(req)).toString() || "{}");
  if (p === "/signup") {
    if (!body.email || !body.password || body.password.length < 8) return send(res, 422, { code: 422, msg: "Password should be at least 8 characters" });
    if (usersByEmail.has(String(body.email).toLowerCase())) return send(res, 422, { code: 422, msg: "User already registered" });
    const id = await createUser(body.email, body.password, body.data?.full_name);
    return send(res, 200, await sessionFor(id));
  }
  if (p === "/token") {
    const grant = url.searchParams.get("grant_type");
    if (grant === "password") {
      const u = usersByEmail.get(String(body.email ?? "").toLowerCase());
      return u && u.password === body.password ? send(res, 200, await sessionFor(u.id)) : send(res, 400, { code: 400, error_code: "invalid_credentials", msg: "Invalid login credentials" });
    }
    if (grant === "refresh_token") {
      const id = Buffer.from(body.refresh_token ?? "", "base64url").toString();
      return usersById.has(id) ? send(res, 200, await sessionFor(id)) : send(res, 400, { msg: "bad refresh token" });
    }
  }
  if (p === "/recover") return send(res, 200, {});
  return send(res, 404, { msg: "not emulated" });
}

async function handleStorage(req, res, url) {
  const p = decodeURIComponent(url.pathname.replace("/storage/v1", ""));
  const token = (req.headers.authorization ?? "").replace(/^Bearer /, "");
  const claims = verify(token);
  const m = /^\/object\/(sign\/)?([^/]+)\/(.+)$/.exec(p);
  if (!m) return send(res, 404, { message: "not emulated" });
  const [, signed, bucket, objPath] = m;
  const key = `${bucket}/${objPath}`;

  if (req.method === "GET" && signed) { // download via signed URL
    const t = verify(url.searchParams.get("token"));
    if (!t || t.url !== key) return send(res, 400, { message: "invalid or expired signed URL" });
    const o = objects.get(key);
    return o ? send(res, 200, o.bytes, { "Content-Type": o.type }) : send(res, 404, { message: "not found" });
  }
  if (!claims?.sub || claims.role !== "authenticated") return send(res, 401, { message: "not authenticated" });

  if (req.method === "POST" && signed) { // create signed URL (needs SELECT on the object row)
    const { expiresIn } = JSON.parse((await readBody(req)).toString() || "{}");
    const visible = await asUser(claims.sub, async () => (await db.query("select 1 from storage.objects where bucket_id = $1 and name = $2", [bucket, objPath])).rows.length);
    if (!visible) return send(res, 400, { message: "Object not found" });
    const tk = sign({ url: key, exp: Math.floor(Date.now() / 1000) + (expiresIn ?? 60) });
    return send(res, 200, { signedURL: `/object/sign/${bucket}/${objPath}?token=${tk}` });
  }
  if ((req.method === "POST" || req.method === "PUT") && !signed) { // upload (INSERT or UPDATE policy decides)
    let bytes = await readBody(req);
    let ctype = req.headers["content-type"]?.split(";")[0] ?? "application/octet-stream";
    const boundary = /boundary=(.+)$/.exec(req.headers["content-type"] ?? "")?.[1];
    if (ctype === "multipart/form-data" && boundary) { // supabase-js sends Blobs as form data; unwrap the file part like Storage does
      const sep = Buffer.from(`--${boundary}`), start = bytes.indexOf(Buffer.from("\r\n\r\n"), bytes.indexOf(sep)) + 4, end = bytes.lastIndexOf(Buffer.from(`\r\n--${boundary}`));
      const head = bytes.subarray(0, start).toString("latin1");
      ctype = /content-type:\s*([^\r\n]+)/i.exec(head)?.[1] ?? "application/octet-stream";
      bytes = bytes.subarray(start, end);
    }
    try {
      await asUser(claims.sub, async () => {
        const exists = (await db.query("select 1 from storage.objects where bucket_id = $1 and name = $2", [bucket, objPath])).rows.length;
        if (exists) { const r = await db.query("update storage.objects set owner = $3 where bucket_id = $1 and name = $2 returning 1", [bucket, objPath, claims.sub]); if (!r.rows.length) throw new Error("rls"); }
        else await db.query("insert into storage.objects (bucket_id, name, owner) values ($1, $2, $3)", [bucket, objPath, claims.sub]);
      });
    } catch { return send(res, 403, { statusCode: "403", error: "Unauthorized", message: "new row violates row-level security policy" }); }
    objects.set(key, { bytes, type: ctype });
    return send(res, 200, { Key: key, Id: randomUUID() });
  }
  return send(res, 404, { message: "not emulated" });
}

http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${API_PORT}`);
  if (req.method === "OPTIONS") { reqHeaders = req.headers["access-control-request-headers"] ?? reqHeaders; return send(res, 204); }
  try {
    if (url.pathname.startsWith("/auth/v1")) return await handleAuth(req, res, url);
    if (url.pathname.startsWith("/storage/v1")) return await handleStorage(req, res, url);
    if (url.pathname.startsWith("/rest/v1")) { // proxy to PostgREST
      const body = ["GET", "HEAD"].includes(req.method) ? undefined : await readBody(req);
      const headers = { ...req.headers }; delete headers.host; delete headers["content-length"];
      const up = await fetch(`http://127.0.0.1:${REST_PORT}${url.pathname.replace("/rest/v1", "")}${url.search}`, { method: req.method, headers, body });
      const buf = Buffer.from(await up.arrayBuffer());
      const h = {}; up.headers.forEach((v, k) => { if (!["content-encoding", "transfer-encoding", "connection", "content-length"].includes(k) && !k.startsWith("access-control-")) h[k] = v; });
      res.writeHead(up.status, { ...cors, "Access-Control-Allow-Headers": reqHeaders, ...h }); return res.end(buf);
    }
    send(res, 404, { message: "not found" });
  } catch (e) { console.error(e); send(res, 500, { message: String(e.message ?? e) }); }
}).listen(API_PORT, process.env.STACK_BIND ?? "127.0.0.1", async () => {
  // wait for PostgREST, then write env for Vite
  for (let i = 0; i < 60; i++) { try { const r = await fetch(`http://127.0.0.1:${REST_PORT}/`, { headers: { apikey: ANON_KEY } }); if (r.status < 500) break; } catch { /* not up yet */ } await new Promise((r) => setTimeout(r, 500)); }
  fs.writeFileSync(path.join(root, ".env.local"), `# generated by scripts/local-stack.mjs - local emulator only\nVITE_SUPABASE_URL=http://${process.env.STACK_PUBLIC_HOST ?? "localhost"}:${API_PORT}\nVITE_SUPABASE_PUBLISHABLE_KEY=${ANON_KEY}\n`);
  console.log(`\nLOCAL STACK READY  http://${process.env.STACK_PUBLIC_HOST ?? "localhost"}:${API_PORT}\n  owner:   ${DEMO.email} / ${DEMO.password}\n  billing: billing@javian.test / Billing@12345\n  manager: manager@javian.test / Manager@12345\n  warehouse: warehouse@javian.test / Warehouse@12345\n  accountant: accounts@javian.test / Accounts@12345\n  salesman: sales@javian.test / Sales@12345\n  auditor: auditor@javian.test / Auditor@12345\n  other tenant: ${OTHER.email} / ${OTHER.password}\n  (wrote .env.local for Vite - now run: npm run dev)\n`);
});
