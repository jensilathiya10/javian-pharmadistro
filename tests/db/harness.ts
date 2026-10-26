import { PGlite } from "@electric-sql/pglite";
import fs from "node:fs";
import path from "node:path";

// Minimal stand-in for the parts of Supabase the migrations depend on (roles, auth.uid(), storage tables).
const SUPABASE_SHIM = fs.readFileSync(path.resolve(__dirname, "../../scripts/lib/supabase-shim.sql"), "utf8");

export async function createDb() {
  const db = new PGlite();
  await db.exec(SUPABASE_SHIM);
  const dir = path.resolve(__dirname, "../../supabase/migrations");
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".sql")).sort()) {
    try {
      await db.exec(fs.readFileSync(path.join(dir, f), "utf8"));
    } catch (e) {
      throw new Error(`Migration ${f} failed: ${(e as Error).message}`);
    }
  }
  return db;
}

export type Db = Awaited<ReturnType<typeof createDb>>;

export async function asUser(db: Db, userId: string | null) {
  await db.exec("reset role");
  if (userId) {
    await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ sub: userId, role: "authenticated" })]);
    await db.exec("set role authenticated");
  } else {
    await db.query("select set_config('request.jwt.claims', '', false)");
    await db.exec("set role anon");
  }
}
export async function asAdmin(db: Db) {
  await db.exec("reset role");
}

export async function createUser(db: Db, email: string): Promise<string> {
  await asAdmin(db);
  const r = await db.query<{ id: string }>("insert into auth.users (email) values ($1) returning id", [email]);
  return r.rows[0].id;
}

/** Run a query as a user and return rows. */
export async function q<T = any>(db: Db, uid: string | null, sql: string, params: unknown[] = []): Promise<T[]> {
  await asUser(db, uid);
  try {
    return (await db.query<T>(sql, params)).rows;
  } finally {
    await asAdmin(db);
  }
}

/** Expect a SQL error whose message contains `needle`. */
export async function qErr(db: Db, uid: string | null, sql: string, params: unknown[] = []): Promise<string> {
  try {
    await q(db, uid, sql, params);
  } catch (e) {
    return (e as Error).message;
  }
  throw new Error(`Expected error but query succeeded: ${sql}`);
}

export interface World {
  db: Db;
  owner: string; billing: string; inventory: string; auditor: string; outsider: string;
  org: string; branch: string; otherOrg: string; otherBranch: string;
  product: string; product2: string; retailer: string; retailerFar: string; supplier: string;
}

/** Org A (Gujarat 24) with staff of each role; Org B belongs to a different owner. */
export async function seedWorld(): Promise<World> {
  const db = await createDb();
  const owner = await createUser(db, "owner@a.test");
  const billing = await createUser(db, "billing@a.test");
  const inventory = await createUser(db, "inventory@a.test");
  const auditor = await createUser(db, "auditor@a.test");
  const outsider = await createUser(db, "owner@b.test");

  const org = (await q(db, owner, "select create_organization('Alpha Pharma', '24', '24ABCDE1234F1Z5', 'DL-1', 'Main', 'MAIN') as id"))[0].id;
  const otherOrg = (await q(db, outsider, "select create_organization('Beta Pharma', '24', null, null, 'Main', 'MAIN') as id"))[0].id;
  await q(db, owner, "select add_member($1, 'billing@a.test', 'billing')", [org]);
  await q(db, owner, "select add_member($1, 'inventory@a.test', 'inventory')", [org]);
  await q(db, owner, "select add_member($1, 'auditor@a.test', 'auditor')", [org]);

  const branch = (await q(db, owner, "select id from branches where org_id = $1", [org]))[0].id;
  const otherBranch = (await q(db, outsider, "select id from branches where org_id = $1", [otherOrg]))[0].id;

  const product = (await q(db, inventory, `insert into products (org_id, brand_name, generic_name, composition, strength, hsn_code, gst_rate, pack_size)
      values ($1, 'Paracip 500', 'Paracetamol', 'Paracetamol 500mg', '500mg', '3004', 12, '10 tabs') returning id`, [org]))[0].id;
  const product2 = (await q(db, inventory, `insert into products (org_id, brand_name, composition, strength, hsn_code, gst_rate, pack_size)
      values ($1, 'Amoxy 250', 'Amoxicillin 250mg', '250mg', '3004', 5, '10 caps') returning id`, [org]))[0].id;
  const supplier = (await q(db, inventory, "insert into suppliers (org_id, name) values ($1, 'Sun Dist') returning id", [org]))[0].id;
  const retailer = (await q(db, billing, `insert into customers (org_id, name, phone, state_code, credit_limit, credit_days)
      values ($1, 'City Medical', '9876543210', '24', 10000, 30) returning id`, [org]))[0].id;
  const retailerFar = (await q(db, billing, `insert into customers (org_id, name, phone, state_code, credit_limit)
      values ($1, 'Mumbai Chemists', '9000000001', '27', 0) returning id`, [org]))[0].id;

  return { db, owner, billing, inventory, auditor, outsider, org, branch, otherOrg, otherBranch, product, product2, retailer, retailerFar, supplier };
}

export function addDays(n: number): string {
  const d = new Date(Date.now() + n * 86400000);
  return d.toISOString().slice(0, 10);
}

export async function receive(w: World, product: string, batchNo: string, expiryDays: number, qty: number, ptr = 100, mrp = 150, cost = 80) {
  return q(w.db, w.inventory, "select receive_stock($1, 'opening', null, null, null, $2::jsonb)", [
    w.branch,
    JSON.stringify([{ product_id: product, batch_no: batchNo, expiry_date: addDays(expiryDays), mrp, ptr, cost, qty }]),
  ]);
}
