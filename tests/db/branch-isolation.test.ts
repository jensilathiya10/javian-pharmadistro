import { describe, it, expect, beforeAll } from "vitest";
import { seedWorld, q, qErr, createUser, receive, type World } from "./harness";

// A member restricted to one branch must be unable to read or change another branch's records through any table or function.
let w: World;
let surat: string;                      // second branch of the same business
let sBill: string, sStock: string;      // staff restricted to Surat
let mainBatch: string, suratBatch: string, mainInvoice: string, suratInvoice: string;
let k = 0;
const key = () => `branch-key-${++k}-${Math.random().toString(36).slice(2)}`;

beforeAll(async () => {
  w = await seedWorld();
  surat = (await q(w.db, w.owner, "insert into branches (org_id, name, code, state_code) values ($1,'Surat','SUR','24') returning id", [w.org]))[0].id;
  sBill = await createUser(w.db, "sbill@a.test");
  sStock = await createUser(w.db, "sstock@a.test");
  await q(w.db, w.owner, "select add_member($1,'sbill@a.test','billing',$2)", [w.org, surat]);
  await q(w.db, w.owner, "select add_member($1,'sstock@a.test','inventory',$2)", [w.org, surat]);
  await receive(w, w.product, "MAINB", 400, 300);
  const exp = new Date(Date.now() + 400 * 86400000).toISOString().slice(0, 10);
  await q(w.db, w.owner, "select receive_stock($1,'opening',null,null,null,$2::jsonb)", [surat, JSON.stringify([{ product_id: w.product, batch_no: "SURB", expiry_date: exp, mrp: 150, ptr: 100, cost: 70, qty: 200 }])]);
  mainBatch = (await q(w.db, w.owner, "select id from batches where batch_no='MAINB'"))[0].id;
  suratBatch = (await q(w.db, w.owner, "select id from batches where batch_no='SURB'"))[0].id;
  const bill = async (br: string, who: string) => (await q(w.db, who, "select finalize_invoice($1,$2,$3::jsonb,$4) as r", [br, w.retailer, JSON.stringify([{ product_id: w.product, qty: 5 }]), key()]))[0].r.id;
  mainInvoice = await bill(w.branch, w.billing);
  suratInvoice = await bill(surat, w.owner);
}, 120000);

describe("reading", () => {
  it("a Surat-only member sees Surat's stock, movements and invoices and nothing of the main branch", async () => {
    expect((await q(w.db, sStock, "select batch_no from batches")).map((r: any) => r.batch_no)).toEqual(["SURB"]);
    expect((await q(w.db, sStock, "select distinct batch_id from stock_movements")).map((r: any) => r.batch_id)).toEqual([suratBatch]);
    expect((await q(w.db, sBill, "select id from invoices")).map((r: any) => r.id)).toEqual([suratInvoice]);
    expect(await q(w.db, sBill, "select 1 from invoice_items where invoice_id = $1", [mainInvoice])).toHaveLength(0);
    expect(await q(w.db, sBill, "select 1 from invoice_tax_summary where invoice_id = $1", [mainInvoice])).toHaveLength(0);
  });
  it("branch-wide reports and helpers refuse or return nothing for another branch", async () => {
    expect(await q(w.db, sStock, "select * from expiring_batches($1,$2,1000)", [w.org, w.branch])).toHaveLength(0);
    expect(await q(w.db, sStock, "select * from low_stock($1,$2)", [w.org, w.branch])).toHaveLength(0);
    expect(await q(w.db, sStock, "select * from stock_discrepancies($1,$2)", [w.org, w.branch]).catch(() => [])).toHaveLength(0);
    expect(await q(w.db, sBill, "select * from fefo_suggest($1,$2,5,null)", [w.branch, w.product]).catch(() => [])).toHaveLength(0);
  });
  it("the owner (all branches) still sees both", async () => {
    expect((await q(w.db, w.owner, "select batch_no from batches order by 1")).map((r: any) => r.batch_no)).toEqual(["MAINB", "SURB"]);
  });
  it("notifications about another branch's stock are not shown", async () => {
    await w.db.exec("update batches set expiry_date = current_date + 5 where batch_no in ('MAINB','SURB')");
    await q(w.db, w.owner, "select refresh_notifications($1)", [w.org]);
    const seen = await q(w.db, sStock, "select body from notifications where kind = 'expiry'");
    expect(seen.map((r: any) => r.body).join("|")).toMatch(/SURB/);
    expect(seen.map((r: any) => r.body).join("|")).not.toMatch(/MAINB/);
    expect((await q(w.db, w.owner, "select body from notifications where kind = 'expiry'")).length).toBe(2);
  });
});

describe("writing", () => {
  it("cannot bill, receive, adjust, quarantine or transfer using another branch", async () => {
    const lines = JSON.stringify([{ product_id: w.product, qty: 1 }]);
    expect(await qErr(w.db, sBill, "select finalize_invoice($1,$2,$3::jsonb,$4)", [w.branch, w.retailer, lines, key()])).toMatch(/FORBIDDEN/);
    const rec = JSON.stringify([{ product_id: w.product, batch_no: "X1", expiry_date: "2030-01-01", mrp: 10, ptr: 8, cost: 5, qty: 5 }]);
    expect(await qErr(w.db, sStock, "select receive_stock($1,'opening',null,null,null,$2::jsonb)", [w.branch, rec])).toMatch(/FORBIDDEN/);
    expect(await qErr(w.db, sStock, "select adjust_stock($1, -1, 'write_off', 'not mine')", [mainBatch])).toMatch(/FORBIDDEN|NOT_FOUND/);
    expect(await qErr(w.db, sStock, "select set_batch_status($1,'quarantined','not mine')", [mainBatch])).toMatch(/FORBIDDEN|NOT_FOUND/);
    expect(await qErr(w.db, sStock, "select transfer_stock($1,$2,$3,1,'steal')", [w.branch, surat, mainBatch]).catch((e) => String(e))).toMatch(/FORBIDDEN|NOT_FOUND|invalid|function/i);
  });
  it("cannot cancel or return against another branch's invoice", async () => {
    expect(await qErr(w.db, sBill, "select cancel_invoice($1,'not mine')", [mainInvoice])).toMatch(/FORBIDDEN|NOT_FOUND/);
  });
  it("can do the same actions in their own branch", async () => {
    const r = (await q(w.db, sBill, "select finalize_invoice($1,$2,$3::jsonb,$4) as r", [surat, w.retailer, JSON.stringify([{ product_id: w.product, qty: 2 }]), key()]))[0].r;
    expect(r.invoice_no).toMatch(/^SUR\//);
  });
});

describe("every table that carries a branch", () => {
  it("shows a restricted member nothing from another branch, whatever the table", async () => {
    // owner-visible rows in the main branch, per branch-carrying table, must be invisible to a Surat-only member
    const tables = (await q(w.db, w.owner, `select table_name from information_schema.columns where table_schema = 'public' and column_name = 'branch_id' order by 1`)).map((r: any) => r.table_name);
    expect(tables.length).toBeGreaterThan(8);
    const leaks: string[] = [];
    for (const t of tables) {
      const rows = (await q(w.db, w.owner, `select count(*)::int n from ${t} where branch_id = $1`, [w.branch]))[0].n;
      if (!rows) continue;
      for (const u of [sStock, sBill]) {
        const seen = await q(w.db, u, `select count(*)::int n from ${t} where branch_id = $1`, [w.branch]).catch(() => [{ n: 0 }]);
        if (seen[0].n) leaks.push(`${t} (as ${u === sStock ? "stock" : "billing"})`);
      }
    }
    expect(leaks).toEqual([]);
  });
  it("line and detail tables inherit their parent's branch rule", async () => {
    const lines = ["purchase_items", "sales_return_items", "retail_sale_details", "purchase_order_lines"];
    for (const t of lines) expect(await q(w.db, sStock, `select count(*)::int n from ${t}`).then((r) => r[0].n), t).toBe(0);
    const mainBillId = mainInvoice;
    for (const t of ["invoice_items", "invoice_tax_summary"]) expect(await q(w.db, sBill, `select 1 from ${t} where invoice_id = $1`, [mainBillId]), t).toHaveLength(0);
  });
});
