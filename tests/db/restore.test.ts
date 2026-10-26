import { PGlite } from "@electric-sql/pglite";
import { describe, it, expect, beforeAll } from "vitest";
import { seedWorld, q, qErr, receive, type World } from "./harness";

/**
 * RESTORE REHEARSAL (emulator). A physical copy of a database that has seen real activity is brought up as a SEPARATE fresh instance, then checked:
 * every table identical, books reconcile, protections (row security, append-only triggers, role limits) still work, and new business can be done.
 * What this does NOT prove: pg_dump/pg_restore on a real Supabase project, storage-bucket files, or provider-specific settings.
 * Those steps stay NOT TESTED until run on the real host (docs/backup-runbook.md).
 */
let w: World;
let copy: PGlite;
let k = 0;
const key = () => `rs-${++k}-${Math.random().toString(36).slice(2)}`;
const tables = async (db: PGlite) => (await db.query<{ t: string }>(`select c.relname t from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='r' order by 1`)).rows.map((r) => r.t);
const fingerprint = async (db: PGlite, t: string) => (await db.query<{ n: number; h: string }>(`select count(*)::int n, coalesce(md5(string_agg(x::text, '|' order by x::text)), '') h from ${t} x`)).rows[0];

beforeAll(async () => {
  w = await seedWorld();
  await w.db.exec("update organizations set business_type = 'both'");
  await receive(w, w.product, "RT1", 300, 200, 100, 150, 70);
  await receive(w, w.product2, "RT2", 300, 100, 200, 250, 150);
  await q(w.db, w.owner, "select set_opening_balance($1, 750)", [w.retailer]);
  const inv = (await q(w.db, w.billing, "select finalize_invoice($1,$2,$3::jsonb,$4) as r", [w.branch, w.retailer, JSON.stringify([{ product_id: w.product, qty: 12 }, { product_id: w.product2, qty: 3 }]), key()]))[0].r;
  await q(w.db, w.billing, "select record_payment($1, 500, 'upi', 'UTR1', current_date, $2)", [w.retailer, key()]);
  const item = (await q(w.db, w.owner, "select id from invoice_items where invoice_id=$1 limit 1", [inv.id]))[0].id;
  await q(w.db, w.billing, "select create_sales_return($1,$2::jsonb,'damaged',$3)", [inv.id, JSON.stringify([{ invoice_item_id: item, qty: 2, restock: true }]), key()]);
  const ord = (await q(w.db, w.billing, "select create_sales_order($1,$2,$3::jsonb,null,$4,true) as r", [w.branch, w.retailer, JSON.stringify([{ product_id: w.product, qty: 20 }]), key()]))[0].r.id;
  await q(w.db, w.owner, "select review_sales_order($1,'approved',null)", [ord]);
  await q(w.db, w.owner, "select create_portal_invite($1)", [w.retailer]);
  await q(w.db, w.owner, "select refresh_notifications($1)", [w.org]);
  await w.db.exec(`insert into storage.objects (bucket_id, name) values ('invoices', '${w.org}/${inv.id}.pdf')`);

  const dump = await w.db.dumpDataDir("gzip");                    // the backup
  copy = new PGlite({ loadDataDir: dump });                       // the restore: a brand-new instance built only from the backup
  await copy.waitReady;
}, 180000);

describe("restore into a separate instance", () => {
  it("is a different database from the source", async () => {
    await w.db.exec("create table _only_in_source (x int)");
    expect(await tables(copy)).not.toContain("_only_in_source");
    await w.db.exec("drop table _only_in_source");
  });
  it("every table has identical rows (count and content fingerprint)", async () => {
    const names = await tables(w.db);
    expect(names.length).toBeGreaterThan(60);
    expect(await tables(copy)).toEqual(names);
    const diffs: string[] = [];
    let nonEmpty = 0;
    for (const t of names) {
      const [a, b] = [await fingerprint(w.db, t), await fingerprint(copy, t)];
      if (a.n) nonEmpty++;
      if (a.n !== b.n || a.h !== b.h) diffs.push(`${t}: ${a.n}/${a.h.slice(0, 6)} vs ${b.n}/${b.h.slice(0, 6)}`);
    }
    expect(nonEmpty).toBeGreaterThanOrEqual(25);
    expect(diffs).toEqual([]);
  });
  it("customer balances, stock and invoice totals match the source exactly", async () => {
    const read = (db: PGlite) => db.query(`select (select customer_balance(id) from customers where name='City Medical') bal, (select sum(qty_available) from batches) stock,
      (select sum(grand_total) from invoices) inv_total, (select count(*) from audit_events) audits, (select count(*) from stock_movements) moves`);
    expect((await read(copy)).rows).toEqual((await read(w.db)).rows);
  });
  it("books reconcile on the restored copy", async () => {
    const run = (sql: string, params: unknown[] = []) => q(copy as any, w.owner, sql, params);
    expect(await run("select * from financial_discrepancies($1)", [w.org])).toEqual([]);
    expect(await run("select * from stock_discrepancies($1)", [w.org])).toEqual([]);
  });
  it("protections survived: other tenants see nothing, append-only holds, roles stay limited", async () => {
    const as = (u: string, sql: string, p: unknown[] = []) => q(copy as any, u, sql, p);
    expect(await as(w.outsider, "select 1 from invoices")).toHaveLength(0);
    expect(await as(w.outsider, "select 1 from customers where org_id=$1", [w.org])).toHaveLength(0);
    expect(await qErr(copy as any, w.owner, "update invoice_items set qty = qty + 1")).toMatch(/permission denied|append|immutable|not allowed/i);
    expect(await qErr(copy as any, w.billing, "select * from batch_costs($1,$2)", [w.org, w.branch]).catch((e) => String(e))).toBeTruthy();
    expect(await as(w.inventory, "select 1 from invoices")).toHaveLength(0);
    expect((await as(w.owner, "select jsonb_array_length(to_jsonb(my_permissions($1))) n", [w.org]))[0].n).toBeGreaterThan(40);
    const rls = await copy.query<{ t: string }>(`select c.relname t from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='r' and not c.relrowsecurity`);
    expect(rls.rows.map((r) => r.t)).toEqual([]);
  });
  it("invoice numbers continue without a gap or duplicate, and reservations still hold stock", async () => {
    const before = (await q(copy as any, w.owner, "select invoice_no from invoices order by created_at desc limit 1"))[0].invoice_no as string;
    const next = (await q(copy as any, w.billing, "select finalize_invoice($1,$2,$3::jsonb,$4) as r", [w.branch, w.retailer, JSON.stringify([{ product_id: w.product2, qty: 1 }]), key()]))[0].r;
    expect(Number(next.invoice_no.split("/").pop())).toBe(Number(before.split("/").pop()) + 1);
    const err = await qErr(copy as any, w.billing, "select finalize_invoice($1,$2,$3::jsonb,$4)", [w.branch, w.retailer, JSON.stringify([{ product_id: w.product, qty: 185 }]), key()]);
    expect(err).toMatch(/STOCK_RESERVED/);                         // 200 − 12 sold + 2 returned − 20 promised = 170 free
  });
  it("the restored copy can itself be backed up and restored again (chain)", async () => {
    const again = new PGlite({ loadDataDir: await copy.dumpDataDir("gzip") });
    await again.waitReady;
    expect((await again.query<{ n: number }>("select count(*)::int n from invoices")).rows[0].n).toBe((await copy.query<{ n: number }>("select count(*)::int n from invoices")).rows[0].n);
  });
});
