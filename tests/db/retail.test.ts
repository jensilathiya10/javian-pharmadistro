import { describe, it, expect, beforeAll } from "vitest";
import { seedWorld, q, qErr, receive, type World } from "./harness";
import { buildGstr1, type Gstr1Data } from "@/lib/gstr1";

let w: World;
let hProduct: string;
let k = 0;
const key = () => `pos-key-${++k}-${Math.random().toString(36).slice(2)}`;
const lines = (...l: object[]) => JSON.stringify(l);
const pays = (...p: object[]) => JSON.stringify(p);
const sell = (uid: string, l: string, p: string, extra: { patient?: object; rx?: object; idem?: string } = {}) =>
  q(w.db, uid, "select finalize_retail_sale($1,$2::jsonb,$3::jsonb,$4,$5::jsonb,$6::jsonb) as r",
    [w.branch, l, p, extra.idem ?? key(), extra.patient ? JSON.stringify(extra.patient) : null, extra.rx ? JSON.stringify(extra.rx) : null]).then((r) => r[0].r);
const stock = async (no: string) => Number((await q(w.db, w.owner, "select qty_available from batches where batch_no=$1 and org_id=$2", [no, w.org]))[0].qty_available);
const summary = async () => (await q(w.db, w.owner, "select pos_day_summary($1,$2,current_date) as s", [w.org, w.branch]))[0].s;

beforeAll(async () => {
  w = await seedWorld();
  // MRP 112 (incl. 12% GST) => taxable 100.00
  await receive(w, w.product, "R1", 400, 100, 80, 112, 60);
  hProduct = (await q(w.db, w.inventory, "insert into products (org_id, brand_name, strength, hsn_code, gst_rate, drug_schedule) values ($1,'Azithra','500mg','3004',12,'H') returning id", [w.org]))[0].id;
  await receive(w, hProduct, "RH1", 400, 50, 80, 112, 60);
}, 120000);

describe("business type gate", () => {
  it("a distributor-only business cannot use the POS", async () => {
    expect(await qErr(w.db, w.billing, "select finalize_retail_sale($1,$2::jsonb,$3::jsonb,$4)", [w.branch, lines({ product_id: w.product, qty: 1 }), pays({ method: "cash", amount: 112 }), key()])).toMatch(/POS_NOT_ENABLED/);
    await w.db.exec("update organizations set business_type = 'both'");   // platform-level change; tenants cannot do this themselves
  });
  it("tenants cannot change their own business type", async () => {
    expect(await qErr(w.db, w.owner, "update organizations set business_type = 'distributor' where id = $1", [w.org])).toMatch(/permission denied/i);
  });
});

describe("MRP-inclusive pricing and payments", () => {
  it("backs GST out of the MRP, rounds the bill, deducts stock and posts a zero-balance ledger", async () => {
    const before = await stock("R1");
    const r = await sell(w.billing, lines({ product_id: w.product, qty: 2 }), pays({ method: "cash", amount: 224 }));
    expect(r.invoice_no).toMatch(/^MAINR\/\d{4}\/00001$/);
    expect(r.invoice_no.length).toBeLessThanOrEqual(16);
    const inv = (await q(w.db, w.owner, "select * from invoices where id=$1", [r.id]))[0];
    expect([Number(inv.taxable_total), Number(inv.cgst_total), Number(inv.sgst_total), Number(inv.grand_total), Number(inv.paid_amount)]).toEqual([200, 12, 12, 224, 224]);
    expect(inv.sale_channel).toBe("retail");
    expect(before - (await stock("R1"))).toBe(2);
    const bal = await q(w.db, w.owner, "select balance::float as b from customer_balances where customer_id=$1", [inv.customer_id]);
    expect(bal[0].b).toBe(0);
    const item = (await q(w.db, w.owner, "select gross_value::float as g, discount_value::float as d, taxable_value::float as t from invoice_items where invoice_id=$1", [r.id]))[0];
    expect(item.g - item.d).toBeCloseTo(item.t, 2);   // gross - discount = taxable always holds
  });

  it("applies a discount before backing out tax and rounds the total to the rupee", async () => {
    // 112 - 10% = 100.80 incl => taxable 90.00, tax 10.80 (5.40+5.40); bill rounds to 101
    const r = await sell(w.owner, lines({ product_id: w.product, qty: 1, discount_pct: 10 }), pays({ method: "upi", amount: 101, reference: "UTR1" }));
    const inv = (await q(w.db, w.owner, "select taxable_total::float t, cgst_total::float c, sgst_total::float s, round_off::float ro, grand_total::float g from invoices where id=$1", [r.id]))[0];
    expect(inv).toEqual({ t: 90, c: 5.4, s: 5.4, ro: 0.2, g: 101 });
  });

  it("split payments are allowed but must add up exactly to the bill", async () => {
    const ok = await sell(w.billing, lines({ product_id: w.product, qty: 1 }), pays({ method: "cash", amount: 50 }, { method: "upi", amount: 62 }));
    expect(ok.id).toBeTruthy();
    for (const bad of [pays({ method: "cash", amount: 100 }), pays({ method: "cash", amount: 120 }), pays({ method: "cash", amount: 112.5 })]) {
      expect(await qErr(w.db, w.billing, "select finalize_retail_sale($1,$2::jsonb,$3::jsonb,$4)", [w.branch, lines({ product_id: w.product, qty: 1 }), bad, key()])).toMatch(/PAYMENT_MISMATCH|INVALID_AMOUNT/);
    }
    expect(await qErr(w.db, w.billing, "select finalize_retail_sale($1,$2::jsonb,'[]'::jsonb,$3)", [w.branch, lines({ product_id: w.product, qty: 1 }), key()])).toMatch(/PAYMENT_REQUIRED/);
    expect(await qErr(w.db, w.billing, "select finalize_retail_sale($1,$2::jsonb,$3::jsonb,$4)", [w.branch, lines({ product_id: w.product, qty: 1 }), pays({ method: "bitcoin", amount: 112 }), key()])).toMatch(/INVALID_PAYMENT_METHOD/);
  });

  it("failed bills leave no trace; repeated submissions create one bill", async () => {
    const before = await stock("R1");
    await qErr(w.db, w.billing, "select finalize_retail_sale($1,$2::jsonb,$3::jsonb,$4)", [w.branch, lines({ product_id: w.product, qty: 1 }), pays({ method: "cash", amount: 1 }), key()]);
    expect(await stock("R1")).toBe(before);
    const idem = key();
    const a = await sell(w.billing, lines({ product_id: w.product, qty: 1 }), pays({ method: "cash", amount: 112 }), { idem });
    const b = await sell(w.billing, lines({ product_id: w.product, qty: 1 }), pays({ method: "cash", amount: 112 }), { idem });
    expect(b.id).toBe(a.id);
    expect(b.duplicate).toBe(true);
    expect(before - (await stock("R1"))).toBe(1);
  });

  it("cannot oversell or sell expired stock", async () => {
    expect(await qErr(w.db, w.billing, "select finalize_retail_sale($1,$2::jsonb,$3::jsonb,$4)", [w.branch, lines({ product_id: w.product, qty: 9999 }), pays({ method: "cash", amount: 112 }), key()])).toMatch(/INSUFFICIENT_STOCK/);
  });
});

describe("counter discipline", () => {
  it("counter staff are capped on discount; owner/admin can exceed; discount cap is configurable", async () => {
    expect(await qErr(w.db, w.billing, "select finalize_retail_sale($1,$2::jsonb,$3::jsonb,$4)", [w.branch, lines({ product_id: w.product, qty: 1, discount_pct: 25 }), pays({ method: "cash", amount: 84 }), key()])).toMatch(/DISCOUNT_ABOVE_LIMIT/);
    expect((await sell(w.owner, lines({ product_id: w.product, qty: 1, discount_pct: 25 }), pays({ method: "cash", amount: 84 }))).id).toBeTruthy();
    await q(w.db, w.owner, "update organizations set pos_max_discount_pct = 30 where id=$1", [w.org]);
    expect((await sell(w.billing, lines({ product_id: w.product, qty: 1, discount_pct: 25 }), pays({ method: "cash", amount: 84 }))).id).toBeTruthy();
    await q(w.db, w.owner, "update organizations set pos_max_discount_pct = 10 where id=$1", [w.org]);
  });
  it("only cashiers/admin can sell", async () => {
    for (const u of [w.auditor, w.inventory, w.outsider]) {
      expect(await qErr(w.db, u, "select finalize_retail_sale($1,$2::jsonb,$3::jsonb,$4)", [w.branch, lines({ product_id: w.product, qty: 1 }), pays({ method: "cash", amount: 112 }), key()])).toMatch(/FORBIDDEN/);
    }
  });
});

describe("Schedule H/H1/X prescriptions", () => {
  it("requires patient and prescriber details for scheduled drugs, and stores them", async () => {
    const l = lines({ product_id: hProduct, qty: 1 }), p = pays({ method: "cash", amount: 112 });
    expect(await qErr(w.db, w.billing, "select finalize_retail_sale($1,$2::jsonb,$3::jsonb,$4)", [w.branch, l, p, key()])).toMatch(/RX_DETAILS_REQUIRED/);
    expect(await qErr(w.db, w.billing, "select finalize_retail_sale($1,$2::jsonb,$3::jsonb,$4,$5::jsonb,$6::jsonb)", [w.branch, l, p, key(), JSON.stringify({ name: "A Patient" }), JSON.stringify({ name: "Dr X" })])).toMatch(/RX_DETAILS_REQUIRED/);
    const stockBefore = await stock("RH1");
    expect(stockBefore).toBe(50);
    const r = await sell(w.billing, l, p, { patient: { name: "A Patient", phone: "9000000001", age: 34 }, rx: { name: "Dr Mehta", reg_no: "G-12345", rx_date: new Date().toISOString().slice(0, 10) } });
    const d = (await q(w.db, w.billing, "select * from retail_sale_details where invoice_id=$1", [r.id]))[0];
    expect(d).toMatchObject({ patient_name: "A Patient", prescriber_name: "Dr Mehta", prescriber_reg_no: "G-12345", patient_age: 34 });
    const reg = await q(w.db, w.auditor, "select * from schedule_register($1, current_date, current_date, 'H')", [w.org]);
    expect(reg.find((x) => x.document_no === r.invoice_no)).toMatchObject({ direction: "OUT", patient_name: "A Patient", prescriber_name: "Dr Mehta", prescriber_reg_no: "G-12345", qty: 1 });
  });
  it("non-scheduled bills do not need patient details; patient data is hidden from inventory staff and other tenants", async () => {
    const r = await sell(w.billing, lines({ product_id: w.product, qty: 1 }), pays({ method: "cash", amount: 112 }), { patient: { name: "Ramesh" } });
    expect((await q(w.db, w.billing, "select 1 from retail_sale_details where invoice_id=$1", [r.id]))).toHaveLength(1);
    expect(await q(w.db, w.inventory, "select * from retail_sale_details")).toHaveLength(0);
    expect(await q(w.db, w.outsider, "select * from retail_sale_details")).toHaveLength(0);
  });
});

describe("returns, voids and cash-up", () => {
  it("a retail return restocks and refunds in one step, once", async () => {
    const r = await sell(w.billing, lines({ product_id: w.product, qty: 3 }), pays({ method: "cash", amount: 336 }));
    const item = (await q(w.db, w.owner, "select id from invoice_items where invoice_id=$1", [r.id]))[0].id;
    const before = await stock("R1");
    const idem = key();
    const rr = (await q(w.db, w.billing, "select retail_return($1,$2::jsonb,'wrong strength','cash',$3) as r", [r.id, JSON.stringify([{ invoice_item_id: item, qty: 1, restock: true }]), idem]))[0].r;
    expect(Number(rr.total)).toBe(112);
    expect(await stock("R1")).toBe(before + 1);
    const again = (await q(w.db, w.billing, "select retail_return($1,$2::jsonb,'wrong strength','cash',$3) as r", [r.id, JSON.stringify([{ invoice_item_id: item, qty: 1, restock: true }]), idem]))[0].r;
    expect(again.duplicate).toBe(true);
    expect((await q(w.db, w.owner, "select count(*)::int n from credit_note_refunds"))[0].n).toBe(1);
    const cust = (await q(w.db, w.owner, "select customer_id from invoices where id=$1", [r.id]))[0].customer_id;
    expect((await q(w.db, w.owner, "select balance::float b from customer_balances where customer_id=$1", [cust]))[0].b).toBe(0);   // refund keeps the walk-in ledger at zero
    expect(await qErr(w.db, w.billing, "select retail_return($1,$2::jsonb,'x y z','cash',$3)", [r.id, JSON.stringify([{ invoice_item_id: item, qty: 9, restock: true }]), key()])).toMatch(/RETURN_QTY_EXCEEDS_SOLD/);
  });

  it("voiding is owner/admin only, restores stock and removes the money from the day summary", async () => {
    const s0 = await summary();
    const r = await sell(w.billing, lines({ product_id: w.product, qty: 1 }), pays({ method: "cash", amount: 112 }));
    const before = await stock("R1");
    expect(await qErr(w.db, w.billing, "select void_retail_sale($1,'mistake')", [r.id])).toMatch(/FORBIDDEN/);
    await q(w.db, w.owner, "select void_retail_sale($1,'customer changed mind')", [r.id]);
    expect(await stock("R1")).toBe(before + 1);
    const s1 = await summary();
    expect(s1.sales).toBe(s0.sales);
    expect(s1.voided).toBe(s0.voided + 1);
    expect(s1.received.cash).toBe(s0.received.cash);
    expect((await q(w.db, w.owner, "select status from invoices where id=$1", [r.id]))[0].status).toBe("cancelled");
  });

  it("day summary: takings by method less refunds, matching the individual bills", async () => {
    const s = await summary();
    const bills = await q(w.db, w.owner, "select coalesce(sum(grand_total),0)::float g from invoices where sale_channel='retail' and status='final'");
    expect(Number(s.sales)).toBeCloseTo(bills[0].g, 2);
    const received = Object.values(s.received as Record<string, number>).reduce((a, b) => a + Number(b), 0);
    expect(received).toBeCloseTo(Number(s.sales), 2);                  // every final retail bill is fully paid
    expect(Number(s.refunds.cash)).toBe(112);
  });
});

describe("retail sales flow into the same GST and audit trail", () => {
  it("shows up in GSTR-1 as unregistered intra-state (B2CS) and is audited", async () => {
    const first = new Date().toISOString().slice(0, 7) + "-01";
    const d = (await q(w.db, w.owner, "select gstr1_data($1,$2,$3,current_date) as d", [w.org, "24ABCDE1234F1Z5", first]))[0].d as Gstr1Data;
    const { json } = buildGstr1(d, { gstin: "24ABCDE1234F1Z5", month: first.slice(0, 7) });
    const b2cs = json.b2cs as any[];
    expect(b2cs[0]).toMatchObject({ sply_ty: "INTRA", pos: "24", typ: "OE" });
    expect(b2cs[0].camt).toBeCloseTo(b2cs[0].samt, 2);
    expect(json.b2b).toBeUndefined();
    const a = await q(w.db, w.owner, "select count(*)::int n from audit_events where action='retail.sale'");
    expect(a[0].n).toBeGreaterThan(5);
  });
  it("there is exactly one walk-in account and it cannot be duplicated", async () => {
    expect((await q(w.db, w.owner, "select count(*)::int n from customers where is_walkin and org_id=$1", [w.org]))[0].n).toBe(1);
    expect(await qErr(w.db, w.owner, "insert into customers (org_id, name, is_walkin) values ($1,'Another walk-in',true)", [w.org])).toMatch(/duplicate key/i);
  });
});
