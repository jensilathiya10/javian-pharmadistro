import { describe, it, expect, beforeAll } from "vitest";
import { seedWorld, q, qErr, receive, addDays, type World } from "./harness";

let w: World;
let k = 0;
const key = () => `bi-key-${++k}-${Math.random().toString(36).slice(2)}`;
const lines = (qty: number, extra: object = {}) => JSON.stringify([{ product_id: w.product, qty, ...extra }]);
const bid = async (no: string) => (await q(w.db, w.owner, "select id from batches where batch_no=$1 and org_id=$2", [no, w.org]))[0].id;
const sellable = async (qty: number) => (await q(w.db, w.billing, "select * from fefo_suggest($1,$2,$3)", [w.branch, w.product, qty])).map((r) => r.batch_no);

beforeAll(async () => {
  w = await seedWorld();
  await w.db.exec("update organizations set business_type='both'");
  await receive(w, w.product, "GOOD", 400, 50, 100, 150, 70);
  await receive(w, w.product, "SOON", 20, 30, 100, 150, 70);      // expires in 20 days
  await receive(w, w.product, "BAD", 100, 40, 100, 150, 70);
}, 120000);

describe("quarantine / recall / damaged stock is never sold", () => {
  it("is excluded from FEFO suggestions and from invoices once marked", async () => {
    expect(await sellable(100)).toContain("BAD");
    await q(w.db, w.inventory, "select set_batch_status($1,'quarantined','awaiting QC result')", [await bid("BAD")]);
    expect(await sellable(100)).not.toContain("BAD");
    const r = (await q(w.db, w.billing, "select finalize_invoice($1,$2,$3::jsonb,$4) as r", [w.branch, w.retailer, lines(60), key()]))[0].r;
    const used = await q(w.db, w.owner, "select batch_no from invoice_items where invoice_id=$1", [r.id]);
    expect(used.map((x) => x.batch_no)).not.toContain("BAD");
    expect(await qErr(w.db, w.billing, "select finalize_invoice($1,$2,$3::jsonb,$4)", [w.branch, w.retailer, lines(40), key()])).toMatch(/INSUFFICIENT_STOCK/);   // only quarantined stock is left
  });
  it("also blocks a manual batch override and the retail counter", async () => {
    const bad = await bid("BAD");
    expect(await qErr(w.db, w.owner, "select finalize_invoice($1,$2,$3::jsonb,$4)", [w.branch, w.retailer, lines(1, { batch_id: bad }), key()])).toMatch(/INSUFFICIENT_STOCK/);
    expect(await qErr(w.db, w.owner, "select finalize_retail_sale($1,$2::jsonb,$3::jsonb,$4)", [w.branch, lines(1, { batch_id: bad }), JSON.stringify([{ method: "cash", amount: 150 }]), key()])).toMatch(/INSUFFICIENT_STOCK/);
    expect(await qErr(w.db, w.billing, "select finalize_retail_sale($1,$2::jsonb,$3::jsonb,$4)", [w.branch, lines(1, { batch_id: bad }), JSON.stringify([{ method: "cash", amount: 150 }]), key()])).toMatch(/BATCH_OVERRIDE_FORBIDDEN/);
  });
  it("search results and low-stock counts treat it as unavailable", async () => {
    const hit = (await q(w.db, w.billing, "select available_qty::int a from search_products($1,$2,'paracip')", [w.org, w.branch]))[0];
    const total = Number((await q(w.db, w.owner, "select coalesce(sum(qty_available),0) s from batches where status='available' and expiry_date >= current_date and org_id=$1", [w.org]))[0].s);
    expect(hit.a).toBe(total);
  });
  it("cannot be transferred, but can still be returned to the supplier or written off", async () => {
    const branch2 = (await q(w.db, w.owner, "insert into branches (org_id, name, code, state_code) values ($1,'Surat','SUR','24') returning id", [w.org]))[0].id;
    expect(await qErr(w.db, w.inventory, "select transfer_stock($1,$2,1,null,$3)", [await bid("BAD"), branch2, key()])).toMatch(/BATCH_NOT_AVAILABLE/);
    await q(w.db, w.inventory, "select create_purchase_return($1,$2,5,'QC failed',$3)", [await bid("BAD"), w.supplier, key()]);
    await q(w.db, w.inventory, "select adjust_stock($1,-5,'write_off','QC failed')", [await bid("BAD")]);
  });
  it("needs a reason, the right permission, and a supervisor to release a recall", async () => {
    const bad = await bid("BAD");
    expect(await qErr(w.db, w.inventory, "select set_batch_status($1,'recalled','')", [bad])).toMatch(/REASON_REQUIRED/);
    expect(await qErr(w.db, w.billing, "select set_batch_status($1,'quarantined','just because')", [bad])).toMatch(/FORBIDDEN/);
    expect(await qErr(w.db, w.outsider, "select set_batch_status($1,'quarantined','just because')", [bad])).toMatch(/FORBIDDEN/);
    await q(w.db, w.inventory, "select set_batch_status($1,'recalled','manufacturer recall notice 12/10')", [bad]);
    expect(await qErr(w.db, w.inventory, "select set_batch_status($1,'available',null)", [bad])).toMatch(/FORBIDDEN/);       // warehouse cannot un-recall
    await q(w.db, w.owner, "select set_batch_status($1,'available',null)", [bad]);
    expect(await sellable(100)).toContain("BAD");
  });
  it("status changes are audited", async () => {
    const n = (await q(w.db, w.owner, "select count(*)::int n from audit_events where action='batch.status'"))[0].n;
    expect(n).toBeGreaterThanOrEqual(3);
  });
});

describe("near-expiry sales rule", () => {
  beforeAll(async () => { await receive(w, w.product, "SOON2", 20, 30, 100, 150, 70); });   // fresh stock 20 days from expiry
  it("with the rule off, a batch 20 days from expiry is sold (earliest expiry first)", async () => {
    expect((await sellable(10))[0]).toBe("SOON2");
  });
  it("with a 30-day block, it is no longer sold at the counter or in wholesale billing, but still counts as stock to clear", async () => {
    await q(w.db, w.owner, "update organizations set near_expiry_block_days = 30 where id=$1", [w.org]);
    expect(await sellable(10)).not.toContain("SOON2");
    const pos = (await q(w.db, w.billing, "select finalize_retail_sale($1,$2::jsonb,$3::jsonb,$4) as r", [w.branch, lines(1), JSON.stringify([{ method: "cash", amount: 150 }]), key()]))[0].r;
    const used = await q(w.db, w.owner, "select batch_no from invoice_items where invoice_id=$1", [pos.id]);
    expect(used[0].batch_no).not.toBe("SOON2");
    const expiring = await q(w.db, w.inventory, "select batch_no from expiring_batches($1,null,60)", [w.org]);
    expect(expiring.map((e) => e.batch_no)).toContain("SOON2");           // still visible in the expiry alerts so it can be returned/discounted
    await q(w.db, w.owner, "update organizations set near_expiry_block_days = 0 where id=$1", [w.org]);
  });
  it("rejects nonsense values", async () => {
    expect(await qErr(w.db, w.owner, "update organizations set near_expiry_block_days = -1 where id=$1", [w.org])).toMatch(/check constraint/i);
    expect(await qErr(w.db, w.owner, "update organizations set near_expiry_block_days = 999 where id=$1", [w.org])).toMatch(/check constraint/i);
    void addDays;
  });
});
