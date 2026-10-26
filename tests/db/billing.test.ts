import { describe, it, expect, beforeAll } from "vitest";
import { seedWorld, q, qErr, receive, addDays, type World } from "./harness";

let w: World;
let k = 0;
const key = () => `test-key-${++k}-${Math.random().toString(36).slice(2)}`;
const lines = (...l: object[]) => JSON.stringify(l);
const invoice = (uid: string, customer: string, l: string, idem = key(), extra = "") =>
  q(w.db, uid, `select finalize_invoice($1,$2,$3::jsonb,$4${extra}) as r`, [w.branch, customer, l, idem]).then((r) => r[0].r);
const stock = async (batchNo: string) =>
  Number((await q(w.db, w.owner, "select qty_available from batches where batch_no = $1 and org_id = $2", [batchNo, w.org]))[0].qty_available);

beforeAll(async () => {
  w = await seedWorld();
  await receive(w, w.product, "EARLY", 60, 10, 100);   // expires first
  await receive(w, w.product, "LATE", 300, 50, 100);
  await receive(w, w.product, "EXPIRED", -5, 100, 100); // opening stock may contain expired lots; sales must ignore them
}, 120000);

describe("FEFO allocation", () => {
  it("suggests earliest-expiry batch first and skips expired", async () => {
    const rows = await q(w.db, w.billing, "select * from fefo_suggest($1,$2,15)", [w.branch, w.product]);
    expect(rows.map((r) => [r.batch_no, r.alloc_qty])).toEqual([["EARLY", 10], ["LATE", 5]]);
    expect(rows.every((r) => r.shortfall === 0)).toBe(true);
  });

  it("reports shortfall instead of dipping into expired stock", async () => {
    const rows = await q(w.db, w.billing, "select * from fefo_suggest($1,$2,100)", [w.branch, w.product]);
    expect(rows.reduce((a, r) => a + r.alloc_qty, 0)).toBe(60);
    expect(rows[0].shortfall).toBe(40);
  });

  it("splits a sale across batches, deducts stock, writes movements", async () => {
    const r = await invoice(w.billing, w.retailer, lines({ product_id: w.product, qty: 12 }));
    expect(r.invoice_no).toMatch(/^MAIN\/\d{4}\/00001$/);
    expect(await stock("EARLY")).toBe(0);
    expect(await stock("LATE")).toBe(48);
    const items = await q(w.db, w.owner, "select batch_no, qty from invoice_items where invoice_id = $1 order by line_no", [r.id]);
    expect(items.map((i) => [i.batch_no, i.qty])).toEqual([["EARLY", 10], ["LATE", 2]]);
    const mv = await q(w.db, w.owner, "select sum(qty_delta)::int as s from stock_movements where ref_id = $1 and movement_type = 'sale'", [r.id]);
    expect(mv[0].s).toBe(-12);
  });

  it("never sells expired stock and rejects insufficient stock atomically", async () => {
    const before = await stock("LATE");
    const err = await qErr(w.db, w.billing, "select finalize_invoice($1,$2,$3::jsonb,$4)", [w.branch, w.retailer, lines({ product_id: w.product, qty: 49 }), key()]);
    expect(err).toMatch(/INSUFFICIENT_STOCK/);
    expect(await stock("LATE")).toBe(before);
    expect(await stock("EXPIRED")).toBe(100);
  });

  it("manual batch override needs admin rights and still honours expiry", async () => {
    const late = (await q(w.db, w.owner, "select id from batches where batch_no='LATE' and org_id=$1", [w.org]))[0].id;
    const expired = (await q(w.db, w.owner, "select id from batches where batch_no='EXPIRED' and org_id=$1", [w.org]))[0].id;
    expect(await qErr(w.db, w.billing, "select finalize_invoice($1,$2,$3::jsonb,$4)", [w.branch, w.retailer, lines({ product_id: w.product, qty: 1, batch_id: late }), key()])).toMatch(/BATCH_OVERRIDE_FORBIDDEN/);
    expect(await qErr(w.db, w.owner, "select finalize_invoice($1,$2,$3::jsonb,$4)", [w.branch, w.retailer, lines({ product_id: w.product, qty: 1, batch_id: expired }), key()])).toMatch(/INSUFFICIENT_STOCK/);
    const ok = await invoice(w.owner, w.retailer, lines({ product_id: w.product, qty: 1, batch_id: late }));
    expect(ok.id).toBeTruthy();
  });
});

describe("GST and totals are server-derived", () => {
  it("intra-state: CGST+SGST, PTR from batch, rounding to whole rupee", async () => {
    // PTR 100 x 3 = 300, 5% discount -> taxable 285.00, GST 12% -> 17.10 + 17.10
    const r = await invoice(w.billing, w.retailer, lines({ product_id: w.product, qty: 3, discount_pct: 5 }));
    const inv = (await q(w.db, w.owner, "select * from invoices where id = $1", [r.id]))[0];
    expect(inv.supply_type).toBe("intra");
    expect(Number(inv.taxable_total)).toBe(285);
    expect(Number(inv.cgst_total)).toBe(17.1);
    expect(Number(inv.sgst_total)).toBe(17.1);
    expect(Number(inv.igst_total)).toBe(0);
    expect(Number(inv.grand_total)).toBe(319);   // 319.20 rounded
    expect(Number(inv.round_off)).toBe(-0.2);
    const tax = await q(w.db, w.owner, "select * from invoice_tax_summary where invoice_id = $1", [r.id]);
    expect(tax).toHaveLength(1);
    expect(Number(tax[0].gst_rate)).toBe(12);
  });

  it("inter-state: IGST only", async () => {
    const r = await invoice(w.billing, w.retailerFar, lines({ product_id: w.product, qty: 2 }));
    const inv = (await q(w.db, w.owner, "select * from invoices where id = $1", [r.id]))[0];
    expect(inv.supply_type).toBe("inter");
    expect(Number(inv.igst_total)).toBe(24);
    expect(Number(inv.cgst_total)).toBe(0);
    expect(Number(inv.grand_total)).toBe(224);
  });

  it("different products keep their own GST rates", async () => {
    await receive(w, w.product2, "A1", 200, 20, 40);
    const r = await invoice(w.billing, w.retailer, lines({ product_id: w.product, qty: 1 }, { product_id: w.product2, qty: 10 }));
    const tax = await q(w.db, w.owner, "select gst_rate::float as g from invoice_tax_summary where invoice_id = $1 order by 1", [r.id]);
    expect(tax.map((t) => t.g)).toEqual([5, 12]);
  });

  it("ignores any client-supplied price or total", async () => {
    const r = await invoice(w.billing, w.retailer, lines({ product_id: w.product, qty: 1, rate: 0.01, ptr: 0.01, grand_total: 1, gst_rate: 0 }));
    expect(r.grand_total).toBe(112);
  });

  it("rejects invalid quantities and discounts", async () => {
    expect(await qErr(w.db, w.billing, "select finalize_invoice($1,$2,$3::jsonb,$4)", [w.branch, w.retailer, lines({ product_id: w.product, qty: -1 }), key()])).toMatch(/INVALID_QTY/);
    expect(await qErr(w.db, w.billing, "select finalize_invoice($1,$2,$3::jsonb,$4)", [w.branch, w.retailer, lines({ product_id: w.product, qty: 1, discount_pct: 101 }), key()])).toMatch(/INVALID_DISCOUNT/);
    expect(await qErr(w.db, w.billing, "select finalize_invoice($1,$2,'[]'::jsonb,$3)", [w.branch, w.retailer, key()])).toMatch(/INVALID_LINES/);
  });
});

describe("trade schemes and free quantity", () => {
  it("rejects free qty without a matching scheme, accepts 10+1 and deducts free stock", async () => {
    await q(w.db, w.owner, "insert into trade_schemes (org_id, product_id, name, buy_qty, free_qty) values ($1,$2,'10+1',10,1)", [w.org, w.product2]);
    await receive(w, w.product2, "S1", 250, 100, 40);
    expect(await qErr(w.db, w.billing, "select finalize_invoice($1,$2,$3::jsonb,$4)", [w.branch, w.retailer, lines({ product_id: w.product2, qty: 10, free_qty: 2 }), key()])).toMatch(/SCHEME_NOT_APPLICABLE/);
    const before = await stock("S1");
    const r = await invoice(w.billing, w.retailer, lines({ product_id: w.product2, qty: 20, free_qty: 2 }));
    const items = await q(w.db, w.owner, "select qty, free_qty, taxable_value::float as t from invoice_items where invoice_id = $1 order by line_no", [r.id]);
    expect(items.reduce((a, i) => a + i.qty, 0)).toBe(20);
    expect(items.reduce((a, i) => a + i.free_qty, 0)).toBe(2);
    expect(items.reduce((a, i) => a + i.t, 0)).toBe(800);         // free goods are not charged
    expect(before - (await stock("S1"))).toBeGreaterThanOrEqual(0);
    const mv = await q(w.db, w.owner, "select sum(qty_delta)::int as s from stock_movements where ref_id = $1", [r.id]);
    expect(mv[0].s).toBe(-22);
  });
});

describe("idempotency and concurrency", () => {
  it("a repeated submission returns the same invoice and deducts stock once", async () => {
    await receive(w, w.product2, "IDEM", 220, 30, 10);
    const before = await stock("IDEM");
    const idem = key();
    const l = lines({ product_id: w.product2, qty: 4, batch_id: (await q(w.db, w.owner, "select id from batches where batch_no='IDEM' and org_id=$1", [w.org]))[0].id });
    const a = await invoice(w.owner, w.retailer, l, idem);
    const b = await invoice(w.owner, w.retailer, l, idem);
    expect(b.id).toBe(a.id);
    expect(b.duplicate).toBe(true);
    expect(before - (await stock("IDEM"))).toBe(4);
    const n = await q(w.db, w.owner, "select count(*)::int as n from invoices where idempotency_key = $1", [idem]);
    expect(n[0].n).toBe(1);
  });

  it("invoice numbers are sequential with no gaps", async () => {
    const nos = await q(w.db, w.owner, "select invoice_no from invoices where org_id=$1 order by invoice_no", [w.org]);
    const seqs = nos.map((r) => Number(r.invoice_no.split("/")[2]));
    expect(seqs).toEqual(seqs.map((_, i) => i + 1));
    expect(nos.every((r) => r.invoice_no.length <= 16)).toBe(true);
  });

  it("overselling is blocked even when many requests race for the last units", async () => {
    // PGlite serialises sessions, so this verifies the stock-guard logic, not true parallel locking (see docs/testing.md).
    await receive(w, w.product2, "RACE", 230, 5, 10);
    const results = await Promise.allSettled(
      Array.from({ length: 4 }, () =>
        q(w.db, w.owner, "select finalize_invoice($1,$2,$3::jsonb,$4)", [
          w.branch, w.retailer, lines({ product_id: w.product2, qty: 2, batch_id: null }), key(),
        ]),
      ),
    );
    const total = Number((await q(w.db, w.owner, "select sum(qty_available) as s from batches where batch_no='RACE' and org_id=$1", [w.org]))[0].s);
    expect(total).toBeGreaterThanOrEqual(0);
    expect(results.filter((r) => r.status === "fulfilled").length).toBeGreaterThan(0);
  });
});

describe("credit limits", () => {
  it("warns in warn-mode, blocks in block-mode, and allows an admin override", async () => {
    const p3 = (await q(w.db, w.inventory, `insert into products (org_id, brand_name, hsn_code, gst_rate) values ($1,'Credit Test','3004',5) returning id`, [w.org]))[0].id;
    await receive(w, p3, "CRED", 240, 500, 100);
    const small = await q(w.db, w.owner, `insert into customers (org_id, name, state_code, credit_limit) values ($1,'Tiny Chemist','24',500) returning id`, [w.org]);
    const cid = small[0].id;
    const big = lines({ product_id: p3, qty: 10 });                        // 1000 + 5% = 1050
    const warn = await invoice(w.billing, cid, big);
    expect(warn.credit_warning).toBe(true);                                // warn mode: allowed

    await q(w.db, w.owner, "update organizations set credit_mode = 'block' where id = $1", [w.org]);
    expect(await qErr(w.db, w.billing, "select finalize_invoice($1,$2,$3::jsonb,$4)", [w.branch, cid, big, key()])).toMatch(/CREDIT_LIMIT_EXCEEDED/);
    expect(await qErr(w.db, w.billing, "select finalize_invoice($1,$2,$3::jsonb,$4,current_date,true)", [w.branch, cid, big, key()])).toMatch(/CREDIT_LIMIT_EXCEEDED/); // clerk cannot override
    expect(await qErr(w.db, w.owner, "select finalize_invoice($1,$2,$3::jsonb,$4,current_date,true)", [w.branch, cid, big, key()])).toMatch(/OVERRIDE_REASON_REQUIRED/);   // a reason is mandatory
    const ok = await q(w.db, w.owner, "select finalize_invoice($1,$2,$3::jsonb,$4,current_date,true,null,'Owner agreed by phone, pays on delivery') as r", [w.branch, cid, big, key()]);
    expect(ok[0].r.id).toBeTruthy();
    const rec = await q(w.db, w.owner, "select control, reason, approved_by, invoice_total from credit_overrides where invoice_id = $1", [ok[0].r.id]);
    expect(rec).toHaveLength(1);
    expect(rec[0]).toMatchObject({ control: "CREDIT_LIMIT_EXCEEDED", reason: "Owner agreed by phone, pays on delivery", approved_by: w.owner });
    const flagged = await q(w.db, w.owner, "select credit_override from invoices where id = $1", [ok[0].r.id]);
    expect(flagged[0].credit_override).toBe(true);
    await q(w.db, w.owner, "update organizations set credit_mode = 'warn' where id = $1", [w.org]);
  });
});

describe("inventory operations", () => {
  it("purchase receipts are deduplicated and expired lots rejected", async () => {
    const l = JSON.stringify([{ product_id: w.product, batch_no: "PUR1", expiry_date: addDays(365), mrp: 150, ptr: 110, cost: 90, qty: 20, free_qty: 2 }]);
    const r = await q(w.db, w.inventory, "select receive_stock($1,'purchase',$2,'SUP-001',current_date,$3::jsonb) as r", [w.branch, w.supplier, l]);
    expect(r[0].r.total_cost).toBeNull();                      // warehouse staff enter costs but do not get them back (no 'cost.view')
    const stored = await w.db.query<{ t: string }>("select total_cost::text as t from purchase_invoices where supplier_invoice_no='SUP-001'");   // superuser read of the stored value
    expect(Number(stored.rows[0].t)).toBe(1800);
    expect(await stock("PUR1")).toBe(22);
    expect(await qErr(w.db, w.inventory, "select receive_stock($1,'purchase',$2,'SUP-001',current_date,$3::jsonb)", [w.branch, w.supplier, l])).toMatch(/duplicate key/i);
    const bad = JSON.stringify([{ product_id: w.product, batch_no: "OLD", expiry_date: addDays(-1), mrp: 1, ptr: 1, cost: 1, qty: 1 }]);
    expect(await qErr(w.db, w.inventory, "select receive_stock($1,'purchase',$2,'SUP-002',current_date,$3::jsonb)", [w.branch, w.supplier, bad])).toMatch(/EXPIRED_BATCH_REJECTED/);
  });

  it("adjustments need a reason and can't go negative; write-offs are logged", async () => {
    const b = (await q(w.db, w.owner, "select id from batches where batch_no='PUR1' and org_id=$1", [w.org]))[0].id;
    expect(await qErr(w.db, w.inventory, "select adjust_stock($1,-1,'adjustment','')", [b])).toMatch(/REASON_REQUIRED/);
    expect(await qErr(w.db, w.inventory, "select adjust_stock($1,-999,'adjustment','recount')", [b])).toMatch(/INSUFFICIENT_STOCK/);
    await q(w.db, w.inventory, "select adjust_stock($1,-2,'write_off','damaged in transit')", [b]);
    expect(await stock("PUR1")).toBe(20);
    const mv = await q(w.db, w.owner, "select movement_type, reason, actor_id from stock_movements where batch_id=$1 order by created_at desc limit 1", [b]);
    expect(mv[0]).toMatchObject({ movement_type: "write_off", reason: "damaged in transit", actor_id: w.inventory });
  });

  it("product search covers brand, composition, alias and barcode", async () => {
    await q(w.db, w.inventory, "insert into product_aliases (org_id, product_id, alias) values ($1,$2,'crocin-like')", [w.org, w.product]);
    await q(w.db, w.inventory, "insert into product_barcodes (org_id, product_id, barcode) values ($1,$2,'8901234567890')", [w.org, w.product]);
    for (const term of ["parac", "Paracetamol", "crocin", "8901234567890"]) {
      const r = await q(w.db, w.billing, "select * from search_products($1,$2,$3)", [w.org, w.branch, term]);
      expect(r.map((x) => x.brand_name), term).toContain("Paracip 500");
    }
    const r = await q(w.db, w.billing, "select available_qty::int as a from search_products($1,$2,'paracip')", [w.org, w.branch]);
    expect(r[0].a).toBeGreaterThan(0);
  });

  it("dashboard flags expiring and expired stock using the configured thresholds", async () => {
    await receive(w, w.product2, "SOON", 45, 10, 10);
    const d = (await q(w.db, w.billing, "select dashboard_summary($1,null,current_date - 30,current_date) as d", [w.org]))[0].d;
    expect(d.expiring_1_count).toBeGreaterThanOrEqual(1);       // 60-day window
    expect(d.expired_count).toBeGreaterThanOrEqual(1);
    const rows = await q(w.db, w.billing, "select * from expiring_batches($1,null,60)", [w.org]);
    expect(rows.some((r) => r.batch_no === "SOON" && !r.is_expired)).toBe(true);
    expect(rows.some((r) => r.batch_no === "EXPIRED" && r.is_expired)).toBe(true);
  });
});
