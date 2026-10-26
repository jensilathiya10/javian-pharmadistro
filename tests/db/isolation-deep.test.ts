import { describe, it, expect, beforeAll } from "vitest";
import { seedWorld, q, qErr, receive, createUser, type World } from "./harness";

// Tenant A (w.owner, w.billing, …) holds real data in many tables. Tenant B's owner (w.outsider) must reach none of it by any route.
let w: World;
let k = 0;
const key = () => `iso-${++k}-${Math.random().toString(36).slice(2)}`;
let inv: string, item: string, batch: string, pay: string, cn: string;
const GHOST = "00000000-0000-4000-8000-000000000000";

beforeAll(async () => {
  w = await seedWorld();
  await receive(w, w.product, "ISO1", 300, 100, 100, 150, 70);
  inv = (await q(w.db, w.billing, "select finalize_invoice($1,$2,$3::jsonb,$4) as r", [w.branch, w.retailer, JSON.stringify([{ product_id: w.product, qty: 5 }]), key()]))[0].r.id;
  item = (await q(w.db, w.owner, "select id from invoice_items where invoice_id=$1", [inv]))[0].id;
  batch = (await q(w.db, w.owner, "select id from batches where batch_no='ISO1'"))[0].id;
  pay = (await q(w.db, w.billing, "select record_payment($1, 100, 'cash', null, current_date, $2) as r", [w.retailer, key()]))[0].r.id;
  cn = (await q(w.db, w.billing, "select create_sales_return($1,$2::jsonb,'damaged goods',$3) as r", [inv, JSON.stringify([{ invoice_item_id: item, qty: 1, restock: true }]), key()]))[0].r.id;
  await q(w.db, w.owner, "select set_opening_balance($1, 500)", [w.retailerFar]);
  await q(w.db, w.owner, "select create_portal_invite($1)", [w.retailer]);
  await q(w.db, w.owner, "select verify_tax_rate(propose_tax_rate($1,'3004',12,current_date - 1,null,'CA letter'))", [w.org]);
  await q(w.db, w.owner, "select save_whatsapp_settings($1,'123456789012',null,null,'invoice_ready',null,true)", [w.org]);
  await q(w.db, w.owner, "select refresh_notifications($1)", [w.org]);
  await q(w.db, w.owner, "select log_access_denied($1,'FORBIDDEN','/x')", [w.org]);
}, 120000);

describe("every table", () => {
  it("returns none of tenant A's rows to tenant B, however it is queried", async () => {
    const tables = (await q(w.db, w.owner, `select table_name from information_schema.tables where table_schema='public' and table_type in ('BASE TABLE','VIEW')
        and table_name in (select table_name from information_schema.columns where table_schema='public' and column_name='org_id') order by 1`)).map((r: any) => r.table_name);
    const populated: string[] = [], leaks: string[] = [];
    for (const t of tables) {
      const n = (await w.db.query<{ n: number }>(`select count(*)::int n from ${t} where org_id = $1`, [w.org])).rows[0].n;
      if (!n) continue;
      populated.push(t);
      const seen = await q(w.db, w.outsider, `select count(*)::int n from ${t} where org_id = $1`, [w.org]).catch(() => [{ n: 0 }]);
      const any = await q(w.db, w.outsider, `select count(*)::int n from ${t}`).catch(() => [{ n: 0 }]);
      const own = (await w.db.query<{ n: number }>(`select count(*)::int n from ${t} where org_id = $1`, [w.otherOrg])).rows[0].n;
      if (seen[0].n || any[0].n > own) leaks.push(t);
    }
    expect(populated.length, `tables with data: ${populated.join(",")}`).toBeGreaterThanOrEqual(20);
    expect(leaks).toEqual([]);
  });
  it("also hides organisations, memberships, profiles of other tenants", async () => {
    expect((await q(w.db, w.outsider, "select id from organizations")).map((r: any) => r.id)).toEqual([w.otherOrg]);
    expect(await q(w.db, w.outsider, "select 1 from memberships where org_id=$1", [w.org])).toHaveLength(0);
  });
});

describe("existence is not revealed", () => {
  // A foreign record that exists and a record that does not exist must be refused with the very same message.
  const cases: [string, (id: string) => [string, unknown[]]][] = [
    ["cancel_invoice", (id) => ["select cancel_invoice($1,'reason here')", [id]]],
    ["create_sales_return", (id) => ["select create_sales_return($1,'[]'::jsonb,'x reason',$2)", [id, key()]]],
    ["set_batch_status", (id) => ["select set_batch_status($1,'quarantined','test reason')", [id]]],
    ["adjust_stock", (id) => ["select adjust_stock($1,-1,'write_off','test reason')", [id]]],
    ["record_payment", (id) => ["select record_payment($1,10,'cash',null,current_date,$2)", [id, key()]]],
    ["reverse_payment", (id) => ["select reverse_payment($1,'test reason')", [id]]],
    ["customer_credit_status", (id) => ["select customer_credit_status($1)", [id]]],
    ["customer_statement", (id) => ["select customer_statement($1, current_date - 30, current_date)", [id]]],
    ["create_portal_invite", (id) => ["select create_portal_invite($1)", [id]]],
    ["review_customer_license", (id) => ["select review_customer_license($1,'verified','note')", [id]]],
    ["grant_licence_exception", (id) => ["select grant_licence_exception($1,'a reason',current_date + 3)", [id]]],
    ["set_opening_balance", (id) => ["select set_opening_balance($1, 10)", [id]]],
    ["set_invoice_pdf", (id) => ["select set_invoice_pdf($1,'x/y.pdf')", [id]]],
    ["fefo_suggest (branch)", (id) => ["select * from fefo_suggest($1,$2,1,null)", [id, w.product]]],
    ["finalize_invoice (branch)", (id) => ["select finalize_invoice($1,$2,$3::jsonb,$4)", [id, w.retailer, JSON.stringify([{ product_id: w.product, qty: 1 }]), key()]]],
  ];
  const ids: Record<string, () => string[]> = {
    cancel_invoice: () => [inv], create_sales_return: () => [inv], set_batch_status: () => [batch], adjust_stock: () => [batch], record_payment: () => [w.retailer],
    reverse_payment: () => [pay], customer_credit_status: () => [w.retailer], customer_statement: () => [w.retailer], create_portal_invite: () => [w.retailer],
    review_customer_license: () => [w.retailer], grant_licence_exception: () => [w.retailer], set_opening_balance: () => [w.retailer], set_invoice_pdf: () => [inv],
    "fefo_suggest (branch)": () => [w.branch], "finalize_invoice (branch)": () => [w.branch],
  };
  for (const [name, mk] of cases) {
    it(`${name}: a real foreign id and a made-up id give the same refusal`, async () => {
      const real = mk(ids[name]()[0]); const ghost = mk(GHOST);
      const a = await qErr(w.db, w.outsider, real[0], real[1]).catch((e) => `NO-ERROR ${e}`);
      const b = await qErr(w.db, w.outsider, ghost[0], ghost[1]).catch((e) => `NO-ERROR ${e}`);
      const norm = (s: string) => s.replace(GHOST, "<id>").replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "<id>");
      expect(norm(a)).toBe(norm(b));
      expect(a).not.toMatch(/NO-ERROR/);
    });
  }
});

describe("the browser cannot choose the numbers", () => {
  it("prices, tax, totals, tenant and role supplied in a request are ignored", async () => {
    const honest = (await q(w.db, w.billing, "select finalize_invoice($1,$2,$3::jsonb,$4) as r", [w.branch, w.retailer, JSON.stringify([{ product_id: w.product, qty: 3 }]), key()]))[0].r;
    const cheat = (await q(w.db, w.billing, "select finalize_invoice($1,$2,$3::jsonb,$4) as r", [w.branch, w.retailer,
      JSON.stringify([{ product_id: w.product, qty: 3, rate: 1, ptr: 1, price: 1, mrp: 1, gst_rate: 0, tax: 0, total: 1, grand_total: 1, org_id: w.otherOrg, role: "owner", cost: 0 }]), key()]))[0].r;
    expect(Number(cheat.grand_total)).toBe(Number(honest.grand_total));
    const row = (await q(w.db, w.owner, "select org_id, gst_rate from invoice_items where invoice_id=$1", [cheat.id]))[0];
    expect(row).toMatchObject({ org_id: w.org, gst_rate: "12.00" });
  });
  it("a user cannot grant themselves anything by writing their own membership or permissions", async () => {
    expect(await qErr(w.db, w.billing, "update memberships set role = 'owner' where user_id = auth.uid()")).toMatch(/permission denied|row-level/i);
    expect(await qErr(w.db, w.billing, "insert into user_permissions (org_id, user_id, permission, allowed) values ($1, auth.uid(), 'cost.view', true)", [w.org])).toMatch(/permission denied|row-level/i);
    expect(await qErr(w.db, w.billing, "select set_user_permission($1, auth.uid(), 'cost.view', true)", [w.org])).toMatch(/FORBIDDEN/);
  });
});

describe("stored invoice files", () => {
  it("are readable only by people who may see that invoice", async () => {
    const path = `${w.org}/${inv}.pdf`;
    await w.db.exec(`insert into storage.objects (bucket_id, name) values ('invoices', '${path}'), ('invoices', 'not-an-invoice/${GHOST}.pdf')`);
    const names = async (u: string) => (await q(w.db, u, "select name from storage.objects where bucket_id='invoices'")).map((r: any) => r.name);
    expect(await names(w.owner)).toEqual([path]);
    expect(await names(w.billing)).toEqual([path]);
    expect(await names(w.inventory)).toEqual([]);               // warehouse has no sales.view
    expect(await names(w.outsider)).toEqual([]);                // other tenant
    expect(await names(w.auditor)).toEqual([path]);             // read-only auditors may read
  });
  it("can be written only by people who may bill, and only for a real invoice of their own business", async () => {
    const ins = (u: string, name: string) => qErr(w.db, u, "insert into storage.objects (bucket_id, name) values ('invoices', $1)", [name]);
    await q(w.db, w.billing, "insert into storage.objects (bucket_id, name) values ('invoices', $1)", [`${w.org}/${inv}.pdf`]);          // a biller can store the PDF of a real invoice
    expect(await ins(w.inventory, `${w.org}/${inv}.pdf`)).toMatch(/row-level|permission/i);
    expect(await ins(w.auditor, `${w.org}/${inv}.pdf`)).toMatch(/row-level|permission/i);
    expect(await ins(w.outsider, `${w.org}/${inv}.pdf`)).toMatch(/row-level|permission/i);
    expect(await ins(w.billing, `${w.org}/${GHOST}.pdf`)).toMatch(/row-level|permission/i);         // no such invoice
  });
});
