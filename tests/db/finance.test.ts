import { describe, it, expect, beforeAll } from "vitest";
import { seedWorld, q, qErr, receive, type World } from "./harness";

let w: World;
let k = 0;
const key = () => `fin-key-${++k}-${Math.random().toString(36).slice(2)}`;
const lines = (...l: object[]) => JSON.stringify(l);
const bill = async (qty: number, customer = w.retailer) =>
  (await q(w.db, w.billing, "select finalize_invoice($1,$2,$3::jsonb,$4) as r", [w.branch, customer, lines({ product_id: w.product, qty }), key()]))[0].r;
const balance = async (c = w.retailer) => Number((await q(w.db, w.owner, "select customer_balance($1) as b", [c]))[0].b);
const stock = async (batchNo: string) =>
  Number((await q(w.db, w.owner, "select qty_available from batches where batch_no=$1 and org_id=$2", [batchNo, w.org]))[0].qty_available);

beforeAll(async () => {
  w = await seedWorld();
  await receive(w, w.product, "F1", 400, 1000, 100);
}, 120000);

describe("ledger, payments and allocations", () => {
  let inv1: any, inv2: any;
  it("every finalized invoice posts exactly one debit ledger entry", async () => {
    inv1 = await bill(10);  // 1000 + 12% = 1120
    inv2 = await bill(5);   // 500 + 12% = 560
    expect(inv1.grand_total).toBe(1120);
    expect(await balance()).toBe(1680);
    const n = await q(w.db, w.owner, "select count(*)::int as n from customer_ledger where ref_id = $1 and entry_type='invoice'", [inv1.id]);
    expect(n[0].n).toBe(1);
  });

  it("partial payment allocates to the oldest invoice first and reduces the balance", async () => {
    const p = (await q(w.db, w.billing, "select record_payment($1, 1200, 'upi', 'UTR1', null, $2) as r", [w.retailer, key()]))[0].r;
    expect(Number(p.allocated)).toBe(1200);
    expect(await balance()).toBe(480);
    const invs = await q(w.db, w.owner, "select invoice_no, paid_amount::float as p from invoices where customer_id=$1 order by created_at", [w.retailer]);
    expect(invs.map((i) => i.p)).toEqual([1120, 80]);
  });

  it("explicit allocation is validated against what is actually due", async () => {
    expect(await qErr(w.db, w.billing, "select record_payment($1, 100, 'cash', null, null, $2, $3::jsonb)", [w.retailer, key(), JSON.stringify([{ invoice_id: inv1.id, amount: 100 }])])).toMatch(/INVALID_ALLOCATION|INVOICE_NOT_FOUND/);
    const r = (await q(w.db, w.billing, "select record_payment($1, 480, 'cash', null, null, $2, $3::jsonb) as r", [w.retailer, key(), JSON.stringify([{ invoice_id: inv2.id, amount: 400 }])]))[0].r;
    expect(Number(r.allocated)).toBe(400);
    expect(Number(r.on_account)).toBe(80);     // remainder stays on account
    expect(await balance()).toBe(0);
  });

  it("repeated payment submission records the payment once", async () => {
    const idem = key();
    await q(w.db, w.billing, "select record_payment($1, 50, 'cash', null, null, $2)", [w.retailer, idem]);
    const again = (await q(w.db, w.billing, "select record_payment($1, 50, 'cash', null, null, $2) as r", [w.retailer, idem]))[0].r;
    expect(again.duplicate).toBe(true);
    expect(await balance()).toBe(-50);
  });

  it("rejects non-positive or sub-paisa amounts", async () => {
    expect(await qErr(w.db, w.billing, "select record_payment($1, 0, 'cash', null, null, $2)", [w.retailer, key()])).toMatch(/INVALID_AMOUNT/);
    expect(await qErr(w.db, w.billing, "select record_payment($1, 1.005, 'cash', null, null, $2)", [w.retailer, key()])).toMatch(/INVALID_AMOUNT/);
  });

  it("ledger balance always equals invoices - payments - credit notes", async () => {
    const r = await q(w.db, w.owner, `select
      (select coalesce(sum(grand_total),0) from invoices where customer_id=$1 and status='final')
      - (select coalesce(sum(amount),0) from payments where customer_id=$1 and status='received')
      - (select coalesce(sum(total),0) from sales_returns where customer_id=$1) as expected`, [w.retailer]);
    expect(Number(r[0].expected)).toBe(await balance());
  });

  it("payment reversal restores invoice dues and the ledger, and cannot repeat", async () => {
    const p = (await q(w.db, w.billing, "select record_payment($1, 560, 'bank', null, null, $2) as r", [w.retailer, key()]))[0].r;
    const before = await balance();
    expect(await qErr(w.db, w.billing, "select reverse_payment($1,'oops')", [p.id])).toMatch(/FORBIDDEN/);   // clerks can't reverse
    await q(w.db, w.owner, "select reverse_payment($1,'cheque bounced')", [p.id]);
    expect(await balance()).toBe(before + 560);
    expect(await qErr(w.db, w.owner, "select reverse_payment($1,'again')", [p.id])).toMatch(/ALREADY_REVERSED/);
  });

  it("opening balance is written once and never silently overwritten", async () => {
    await q(w.db, w.owner, "select set_opening_balance($1, 2500)", [w.retailerFar]);
    expect(await balance(w.retailerFar)).toBe(2500);
    expect(await qErr(w.db, w.owner, "select set_opening_balance($1, 9999)", [w.retailerFar])).toMatch(/OPENING_BALANCE_EXISTS/);
    expect(await balance(w.retailerFar)).toBe(2500);
  });
});

describe("returns and credit notes", () => {
  let inv: any; let itemId: string;
  it("partial return restocks the same batch and credits GST-proportionally", async () => {
    inv = await bill(10, w.retailerFar);           // inter-state: IGST 12% => 1120
    itemId = (await q(w.db, w.owner, "select id from invoice_items where invoice_id=$1", [inv.id]))[0].id;
    const before = await stock("F1");
    const cn = (await q(w.db, w.billing, "select create_sales_return($1,$2::jsonb,'damaged strips',$3) as r",
      [inv.id, JSON.stringify([{ invoice_item_id: itemId, qty: 4, restock: true }]), key()]))[0].r;
    expect(Number(cn.total)).toBe(448);            // 400 + 48 IGST
    expect(cn.credit_note_no).toMatch(/^CMAIN\/\d{4}\/00001$/);
    expect(await stock("F1")).toBe(before + 4);
    const after = (await q(w.db, w.owner, "select credited_amount::float as c from invoices where id=$1", [inv.id]))[0];
    expect(after.c).toBe(448);
  });

  it("cannot return more than was sold, across multiple credit notes", async () => {
    expect(await qErr(w.db, w.billing, "select create_sales_return($1,$2::jsonb,'too many',$3)",
      [inv.id, JSON.stringify([{ invoice_item_id: itemId, qty: 7, restock: true }]), key()])).toMatch(/RETURN_QTY_EXCEEDS_SOLD/);
    const cn = (await q(w.db, w.billing, "select create_sales_return($1,$2::jsonb,'rest',$3) as r",
      [inv.id, JSON.stringify([{ invoice_item_id: itemId, qty: 6, restock: false }]), key()]))[0].r;
    expect(Number(cn.total)).toBe(672);            // remainder, exact; total credited == invoice value
    const c = (await q(w.db, w.owner, "select credited_amount::float as c, grand_total::float as g from invoices where id=$1", [inv.id]))[0];
    expect(c.c).toBe(c.g);
  });

  it("returns require a reason and are idempotent", async () => {
    const inv2 = await bill(2);
    const it2 = (await q(w.db, w.owner, "select id from invoice_items where invoice_id=$1", [inv2.id]))[0].id;
    const items = JSON.stringify([{ invoice_item_id: it2, qty: 1, restock: true }]);
    expect(await qErr(w.db, w.billing, "select create_sales_return($1,$2::jsonb,'',$3)", [inv2.id, items, key()])).toMatch(/REASON_REQUIRED/);
    const idem = key();
    const a = (await q(w.db, w.billing, "select create_sales_return($1,$2::jsonb,'wrong item',$3) as r", [inv2.id, items, idem]))[0].r;
    const b = (await q(w.db, w.billing, "select create_sales_return($1,$2::jsonb,'wrong item',$3) as r", [inv2.id, items, idem]))[0].r;
    expect(b.id).toBe(a.id);
    expect(b.duplicate).toBe(true);
  });
});

describe("controlled invoice cancellation", () => {
  it("restores stock and posts a reversal; clerks cannot cancel; paid invoices are protected", async () => {
    const before = await stock("F1");
    const inv = await bill(3);
    expect(await stock("F1")).toBe(before - 3);
    const bal = await balance();
    expect(await qErr(w.db, w.billing, "select cancel_invoice($1,'mistake')", [inv.id])).toMatch(/FORBIDDEN/);
    expect(await qErr(w.db, w.owner, "select cancel_invoice($1,'')", [inv.id])).toMatch(/REASON_REQUIRED/);
    await q(w.db, w.owner, "select cancel_invoice($1,'billed to wrong retailer')", [inv.id]);
    expect(await stock("F1")).toBe(before);
    expect(await balance()).toBe(bal - inv.grand_total);
    const row = (await q(w.db, w.owner, "select status from invoices where id=$1", [inv.id]))[0];
    expect(row.status).toBe("cancelled");
    expect(await qErr(w.db, w.owner, "select cancel_invoice($1,'again')", [inv.id])).toMatch(/INVOICE_NOT_FINAL/);

    const paid = await bill(1, w.retailerFar);
    await q(w.db, w.billing, "select record_payment($1, 10, 'cash', null, null, $2)", [w.retailerFar, key()]);
    expect(await qErr(w.db, w.owner, "select cancel_invoice($1,'paid already')", [paid.id])).toMatch(/INVOICE_HAS_PAYMENTS/);
  });

  it("the invoice record itself is never deleted and audit trail exists", async () => {
    const a = await q(w.db, w.owner, "select action from audit_events where org_id=$1 and action in ('invoice.finalize','invoice.cancel','payment.record','credit_note.create')", [w.org]);
    const actions = new Set(a.map((x) => x.action));
    for (const x of ["invoice.finalize", "invoice.cancel", "payment.record", "credit_note.create"]) expect(actions.has(x)).toBe(true);
    expect(await qErr(w.db, w.owner, "delete from invoices", [])).toMatch(/permission denied/i);
  });
});

describe("statements and reports", () => {
  it("statement shows opening, movements and closing that reconcile", async () => {
    const s = (await q(w.db, w.billing, "select customer_statement($1, current_date - 30, current_date) as s", [w.retailer]))[0].s;
    const net = s.entries.reduce((a: number, e: any) => a + Number(e.debit) - Number(e.credit), 0);
    expect(Number(s.opening_balance) + net).toBeCloseTo(Number(s.closing_balance), 2);
    expect(Number(s.closing_balance)).toBe(await balance());
  });

  it("dashboard separates sales, collections, outstanding and margin", async () => {
    const d = (await q(w.db, w.owner, "select dashboard_summary($1,null,current_date,current_date) as d", [w.org]))[0].d;
    expect(Number(d.sales)).toBeGreaterThan(0);
    expect(Number(d.collections)).toBeGreaterThan(0);
    expect(Number(d.collections)).not.toBe(Number(d.sales));
    expect(Number(d.estimated_margin)).toBeGreaterThan(0);
    expect(d.top_retailers.length).toBeGreaterThan(0);
    expect(Number(d.outstanding)).toBe((await balance()) + (await balance(w.retailerFar)));
  });

  it("sales register and HSN summary agree with invoice totals", async () => {
    const reg = await q(w.db, w.owner, "select * from sales_register($1, current_date - 1, current_date)", [w.org]);
    const hsn = await q(w.db, w.owner, "select * from hsn_summary($1, current_date - 1, current_date)", [w.org]);
    const regTaxable = reg.filter((r) => r.status === "final").reduce((a, r) => a + Number(r.taxable_value), 0);
    const hsnTaxable = hsn.reduce((a, r) => a + Number(r.taxable_value), 0);
    expect(hsnTaxable).toBeCloseTo(regTaxable, 2);
  });
});

describe("CSV import engine", () => {
  it("dry run changes nothing; commit skips duplicates and reports bad rows", async () => {
    const rows = [
      { name: "Import Chemist 1", phone: "9111111111", state_code: "24", credit_limit: "5000", credit_days: "15" },
      { name: "Import Chemist 1", phone: "9111111111" },                // duplicate of row 1 within file
      { name: "", phone: "9" },                                       // invalid
      { name: "City Medical", phone: "9876543210" },                  // already exists
    ];
    const dry = (await q(w.db, w.owner, "select import_commit($1,'customers',$2::jsonb,'c.csv',true) as r", [w.org, JSON.stringify(rows)]))[0].r;
    expect(dry.ok).toBe(2);   // row 1 and its in-file twin both pass in isolation (dry run rolls each row back)
    expect(await q(w.db, w.owner, "select 1 from customers where name='Import Chemist 1'")).toHaveLength(0);
    const real = (await q(w.db, w.owner, "select import_commit($1,'customers',$2::jsonb,'c.csv',false) as r", [w.org, JSON.stringify(rows)]))[0].r;
    expect(real).toMatchObject({ total: 4, ok: 1, skipped: 2, errors_count: 1 });
    expect(real.errors.map((e: any) => e.row)).toEqual([2, 3, 4]);
    const job = await q(w.db, w.owner, "select ok_rows, skipped_rows, error_rows from import_jobs where org_id=$1", [w.org]);
    expect(job[0]).toMatchObject({ ok_rows: 1, skipped_rows: 2, error_rows: 1 });
  });

  it("products -> batches -> opening balances; re-importing never doubles stock or balances", async () => {
    const products = [{ brand_name: "ImpMed", strength: "10mg", pack_size: "10s", gst_rate: "12", hsn_code: "3004", barcode: "BC-IMP-1" }];
    expect((await q(w.db, w.owner, "select import_commit($1,'products',$2::jsonb,'p.csv',false) as r", [w.org, JSON.stringify(products)]))[0].r.ok).toBe(1);
    const batches = [{ brand_name: "ImpMed", strength: "10mg", pack_size: "10s", batch_no: "IMP1", expiry_date: "2030-01-31", mrp: "50", ptr: "40", cost: "30", qty: "25" }];
    const imp = () => q(w.db, w.owner, "select import_commit($1,'batches',$2::jsonb,'b.csv',false,$3) as r", [w.org, JSON.stringify(batches), w.branch]);
    expect((await imp())[0].r.ok).toBe(1);
    expect((await imp())[0].r.skipped).toBe(1);
    expect(await stock("IMP1")).toBe(25);
    const ob = [{ name: "City Medical", phone: "9876543210", amount: "777" }];
    const before = await balance();
    const run = () => q(w.db, w.owner, "select import_commit($1,'opening_balances',$2::jsonb,'o.csv',false) as r", [w.org, JSON.stringify(ob)]);
    expect((await run())[0].r.ok).toBe(1);
    expect((await run())[0].r.skipped).toBe(1);
    expect(await balance()).toBe(before + 777);
  });

  it("billing clerks cannot import stock", async () => {
    expect(await qErr(w.db, w.billing, "select import_commit($1,'products','[]'::jsonb,'x',true)", [w.org])).toMatch(/FORBIDDEN/);
  });
});
