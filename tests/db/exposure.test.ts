import { describe, it, expect, beforeAll } from "vitest";
import { seedWorld, type World } from "./harness";

let w: World;
beforeAll(async () => { w = await seedWorld(); }, 120000);

describe("API surface", () => {
  it("no function in public is callable without signing in", async () => {
    const r = await w.db.query<{ f: string }>(`select p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' as f
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.prokind = 'f' and has_function_privilege('anon', p.oid, 'execute')`);
    expect(r.rows.map((x) => x.f)).toEqual([]);
  });
  it("no table in public is readable or writable by anon", async () => {
    const r = await w.db.query<{ t: string }>(`select c.relname as t from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind in ('r','v') and (has_table_privilege('anon', c.oid, 'select') or has_table_privilege('anon', c.oid, 'insert,update,delete'))`);
    expect(r.rows.map((x) => x.t)).toEqual([]);
  });
  it("signed-in users cannot write money, stock or portal tables directly", async () => {
    const r = await w.db.query<{ t: string }>(`select c.relname as t from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'r' and c.relname = any($1)
        and has_table_privilege('authenticated', c.oid, 'insert,update,delete')`,
      [["invoices", "invoice_items", "customer_ledger", "payments", "stock_movements", "supplier_ledger", "audit_events", "sales_orders", "sales_order_lines", "portal_requests", "portal_links", "portal_invites", "payment_claims", "whatsapp_settings", "whatsapp_events", "role_permissions", "user_permissions", "credit_overrides", "licence_exceptions", "customer_license_reviews", "notifications", "notification_reads", "reconciliation_resolutions", "reconciliation_runs", "app_events", "tax_rates"]]);
    expect(r.rows.map((x) => x.t)).toEqual([]);
  });
});

describe("demo data cannot reach a real project by accident", () => {
  it("the demo seed refuses to run unless explicitly allowed", async () => {
    const { readFileSync } = await import("node:fs");
    const seed = readFileSync("supabase/seed.sql", "utf8");
    await w.db.exec("reset role");
    await expect(w.db.exec(seed)).rejects.toThrow(/DEMO_SEED_BLOCKED/);
    expect((await w.db.query("select 1 from auth.users where email = 'demo@javian.test'")).rows).toHaveLength(0);
  });
});
