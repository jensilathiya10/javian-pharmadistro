import { describe, it, expect, beforeAll } from "vitest";
import { seedWorld, q, qErr, receive, type World } from "./harness";

/**
 * One continuous customer story, checked step by step. Each step records EXPECTED (worked out by hand below) and ACTUAL (read from the database),
 * and the table is printed at the end so it can be copied into the evidence document.
 *
 * Setup: Gujarat distributor, Gujarat retailer ⇒ CGST+SGST. Paracip 500 (12%): batch E1 (expires first) 6 units @ ₹100, batch E2 50 units @ ₹110. Amoxy 250 (5%): 45 units @ ₹200.
 * Invoice: 10 × Paracip ⇒ FEFO takes 6 from E1 and 4 from E2; 5 × Amoxy.
 *   Paracip taxable = 6×100 + 4×110 = 1,040  → GST 12% = 124.80
 *   Amoxy   taxable = 5×200       = 1,000  → GST  5% =  50.00
 *   exact total 2,214.80 → rounded to ₹2,215 (round-off +0.20)
 */
let w: World;
let k = 0;
const key = () => `e2e-${++k}-${Math.random().toString(36).slice(2)}`;
const rows: { step: string; item: string; expected: string | number; actual: string | number }[] = [];
const check = (step: string, item: string, expected: string | number, actual: string | number) => {
  rows.push({ step, item, expected, actual });
  expect(String(actual), `${step} · ${item}`).toBe(String(expected));
};
let cust: string, e1: string, e2: string, a1: string, inv: { id: string; invoice_no: string; grand_total: number }, retKey: string;
const bal = async () => String(Number((await q(w.db, w.owner, "select customer_balance($1) as b", [cust]))[0].b));
const stockOf = async (batch: string) => String((await q(w.db, w.owner, "select qty_available from batches where id=$1", [batch]))[0].qty_available);
const count = async (t: string) => (await q(w.db, w.owner, `select count(*)::int n from ${t}`))[0].n as number;
const snapshot = async () => ({
  invoices: await count("invoices"), items: await count("invoice_items"), moves: await count("stock_movements"), ledger: await count("customer_ledger"),
  audit: await count("audit_events"), e1: await stockOf(e1), e2: await stockOf(e2), a1: await stockOf(a1),
  seq: JSON.stringify(await q(w.db, w.owner, "select doc_type, last_number from invoice_sequences order by 1")),
});

beforeAll(async () => {
  w = await seedWorld();
  await receive(w, w.product, "E1", 100, 6, 100, 150, 70);
  await receive(w, w.product, "E2", 300, 50, 110, 150, 70);
  await receive(w, w.product2, "A1", 300, 45, 200, 250, 150);
  e1 = (await q(w.db, w.owner, "select id from batches where batch_no='E1'"))[0].id;
  e2 = (await q(w.db, w.owner, "select id from batches where batch_no='E2'"))[0].id;
  a1 = (await q(w.db, w.owner, "select id from batches where batch_no='A1'"))[0].id;
  cust = (await q(w.db, w.billing, "insert into customers (org_id, name, phone, state_code, credit_limit, credit_days) values ($1,'Story Chemist','9111122222','24',20000,30) returning id", [w.org]))[0].id;
}, 120000);

describe("customer story: opening balance → invoice → part payment → return → repeat → forced failure", () => {
  it("step 1 · opening balance", async () => {
    await q(w.db, w.owner, "select set_opening_balance($1, 1000)", [cust]);
    check("1 opening balance", "customer balance", "1000", await bal());
  });

  it("step 2 · invoice with two products across two batches", async () => {
    retKey = key();
    const idem = key();
    inv = (await q(w.db, w.billing, "select finalize_invoice($1,$2,$3::jsonb,$4) as r",
      [w.branch, cust, JSON.stringify([{ product_id: w.product, qty: 10 }, { product_id: w.product2, qty: 5 }]), idem]))[0].r;
    (globalThis as any).__idem = idem;
    const t = (await q(w.db, w.owner, "select taxable_total, cgst_total, sgst_total, igst_total, round_off, grand_total from invoices where id=$1", [inv.id]))[0];
    check("2 invoice", "taxable value", "2040", String(Number(t.taxable_total)));
    check("2 invoice", "CGST (half of 174.80)", "87.4", String(Number(t.cgst_total)));
    check("2 invoice", "SGST", "87.4", String(Number(t.sgst_total)));
    check("2 invoice", "IGST (same state ⇒ none)", "0", String(Number(t.igst_total)));
    check("2 invoice", "round-off", "0.2", String(Number(t.round_off)));
    check("2 invoice", "grand total", "2215", String(Number(t.grand_total)));
    const items = await q(w.db, w.owner, "select batch_no, qty, gst_rate from invoice_items where invoice_id=$1 order by line_no", [inv.id]);
    check("2 invoice", "lines (FEFO split)", "E1:6,E2:4,A1:5", items.map((i: any) => `${i.batch_no}:${i.qty}`).join(","));
    check("2 invoice", "stock E1 (6 → 0)", "0", await stockOf(e1));
    check("2 invoice", "stock E2 (50 → 46)", "46", await stockOf(e2));
    check("2 invoice", "stock A1 (45 → 40)", "40", await stockOf(a1));
    check("2 invoice", "sale movements", "3", String((await q(w.db, w.owner, "select count(*)::int n from stock_movements where ref_id=$1 and movement_type='sale'", [inv.id]))[0].n));
    check("2 invoice", "customer balance (1000 + 2215)", "3215", await bal());
    check("2 invoice", "invoice number length ≤ 16", "true", String(inv.invoice_no.length <= 16));
  });

  it("step 3 · partial payment", async () => {
    const pay = (await q(w.db, w.billing, "select record_payment($1, 1000, 'cash', null, current_date, $2) as r", [cust, key()]))[0].r;
    expect(pay.id).toBeTruthy();
    const i = (await q(w.db, w.owner, "select paid_amount, credited_amount, grand_total from invoices where id=$1", [inv.id]))[0];
    check("3 part payment", "applied to this invoice", "1000", String(Number(i.paid_amount)));
    check("3 part payment", "left to pay on invoice (2215 − 1000)", "1215", String(Number(i.grand_total) - Number(i.paid_amount)));
    check("3 part payment", "customer balance (3215 − 1000)", "2215", await bal());
  });

  it("step 4 · return part of an item and put it back in stock", async () => {
    const e2item = (await q(w.db, w.owner, "select id from invoice_items where invoice_id=$1 and batch_no='E2'", [inv.id]))[0].id;
    const cn = (await q(w.db, w.billing, "select create_sales_return($1,$2::jsonb,'3 strips damaged in transit',$3) as r",
      [inv.id, JSON.stringify([{ invoice_item_id: e2item, qty: 3, restock: true }]), retKey]))[0].r;
    (globalThis as any).__cn = cn;
    // 3 × ₹110 = 330 taxable; GST 12% = 39.60; credit note = 369.60. Credit notes carry the exact amount (no round-off): CA to confirm this treatment.
    check("4 return", "credit note total (330 + 39.60)", "369.6", String(Number(cn.total)));
    check("4 return", "stock E2 (46 + 3 restocked)", "49", await stockOf(e2));
    const i = (await q(w.db, w.owner, "select credited_amount, grand_total, paid_amount from invoices where id=$1", [inv.id]))[0];
    check("4 return", "credited amount on invoice", "369.6", String(Number(i.credited_amount)));
    check("4 return", "left to pay (2215 − 1000 − 369.60)", "845.4", String(Number(i.grand_total) - Number(i.paid_amount) - Number(i.credited_amount)));
    check("4 return", "customer balance (2215 − 369.60)", "1845.4", await bal());
    const led = await q(w.db, w.owner, "select entry_type from customer_ledger where customer_id=$1 order by created_at", [cust]);
    check("4 return", "ledger entries in order", "opening,invoice,payment,credit_note", led.map((l: any) => l.entry_type).join(","));
  });

  it("step 5 · everything reconciles and the audit trail is complete", async () => {
    check("5 reconcile", "financial differences", "0", String((await q(w.db, w.owner, "select * from financial_discrepancies($1)", [w.org])).length));
    check("5 reconcile", "stock vs ledger differences", "0", String((await q(w.db, w.owner, "select * from stock_discrepancies($1)", [w.org])).length));
    const acts = (await q(w.db, w.owner, "select action from audit_events where action in ('ledger.opening','invoice.finalize','payment.record','credit_note.create') order by created_at")).map((r: any) => r.action);
    check("5 audit", "audit actions, in order", "ledger.opening,invoice.finalize,payment.record,credit_note.create", acts.join(","));
    const who = (await q(w.db, w.owner, "select count(*)::int n from audit_events where action in ('invoice.finalize','payment.record','credit_note.create') and actor_id is not null"))[0].n;
    check("5 audit", "each money event names its actor", "3", String(who));
  });

  it("step 6 · repeating the same requests changes nothing", async () => {
    const before = await snapshot();
    const again = (await q(w.db, w.billing, "select finalize_invoice($1,$2,$3::jsonb,$4) as r",
      [w.branch, cust, JSON.stringify([{ product_id: w.product, qty: 10 }, { product_id: w.product2, qty: 5 }]), (globalThis as any).__idem]))[0].r;
    check("6 repeat", "same invoice returned", inv.invoice_no, again.invoice_no);
    check("6 repeat", "flagged as duplicate", "true", String(again.duplicate));
    const e2item = (await q(w.db, w.owner, "select id from invoice_items where invoice_id=$1 and batch_no='E2'", [inv.id]))[0].id;
    const cn2 = (await q(w.db, w.billing, "select create_sales_return($1,$2::jsonb,'3 strips damaged in transit',$3) as r",
      [inv.id, JSON.stringify([{ invoice_item_id: e2item, qty: 3, restock: true }]), retKey]))[0].r;
    check("6 repeat", "same credit note returned", (globalThis as any).__cn.credit_note_no, cn2.credit_note_no);
    const pay = await q(w.db, w.billing, "select record_payment($1, 1000, 'cash', null, current_date, $2) as r", [cust, "fixed-payment-key-1"]);
    const pay2 = await q(w.db, w.billing, "select record_payment($1, 1000, 'cash', null, current_date, $2) as r", [cust, "fixed-payment-key-1"]);
    check("6 repeat", "same payment returned", pay[0].r.id, pay2[0].r.id);
    // the one deliberate extra payment above (first use of its key) moved the balance by 1000; everything else must be identical
    const after = await snapshot();
    expect({ ...after, ledger: after.ledger - 1, audit: after.audit - 1 }).toEqual({ ...before });   // only the deliberate new payment (1 ledger row, 1 audit row) differs
    check("6 repeat", "customer balance (1845.40 − 1000 extra payment)", "845.4", await bal());
  });

  it("step 7 · a failure part-way through leaves nothing behind", async () => {
    await w.db.exec(`create table if not exists _boom (armed boolean); delete from _boom; insert into _boom values (true);
      create or replace function _explode() returns trigger language plpgsql as $$ begin if exists (select 1 from _boom where armed) then raise exception 'FORCED_FAILURE'; end if; return new; end $$;
      create trigger _boom_t before insert on invoice_tax_summary for each row execute function _explode();`);        // fires after items and stock movements were written
    const before = await snapshot();
    const err = await qErr(w.db, w.billing, "select finalize_invoice($1,$2,$3::jsonb,$4)", [w.branch, cust, JSON.stringify([{ product_id: w.product, qty: 5 }, { product_id: w.product2, qty: 2 }]), key()]);
    check("7 forced failure", "error surfaced", "true", String(/FORCED_FAILURE/.test(err)));
    const after = await snapshot();
    check("7 forced failure", "invoices / items / movements / ledger / audit / stock / numbering unchanged", "identical", JSON.stringify(after) === JSON.stringify(before) ? "identical" : `${JSON.stringify(before)} vs ${JSON.stringify(after)}`);
    // a failing payment: break the allocation insert
    await w.db.exec(`create trigger _boom_p before insert on customer_ledger for each row when (new.entry_type = 'payment') execute function _explode();`);        // the last step of a payment
    const pBefore = await count("payments"); const pSnap = await snapshot();
    const perr = await qErr(w.db, w.billing, "select record_payment($1, 100, 'cash', null, current_date, $2)", [cust, key()]);
    check("7 forced failure", "payment error surfaced", "true", String(/FORCED_FAILURE/.test(perr)));
    check("7 forced failure", "no payment row left", String(pBefore), String(await count("payments")));
    check("7 forced failure", "payment: nothing else changed either", "identical", JSON.stringify(await snapshot()) === JSON.stringify(pSnap) ? "identical" : "changed");
    await w.db.exec(`drop trigger _boom_t on invoice_tax_summary; drop trigger _boom_p on customer_ledger; update _boom set armed = false;`);
    const ok = await q(w.db, w.billing, "select finalize_invoice($1,$2,$3::jsonb,$4) as r", [w.branch, cust, JSON.stringify([{ product_id: w.product, qty: 1 }]), key()]);
    expect(ok[0].r.id).toBeTruthy();                                    // and the system works normally afterwards
    check("7 forced failure", "next invoice number continues without a gap", "true", String(Number(ok[0].r.invoice_no.split("/").pop()) === Number(inv.invoice_no.split("/").pop()) + 1));
  });

  it("final · reconciliation is still clean; evidence table", async () => {
    check("final", "financial differences", "0", String((await q(w.db, w.owner, "select * from financial_discrepancies($1)", [w.org])).length));
    check("final", "stock vs ledger differences", "0", String((await q(w.db, w.owner, "select * from stock_discrepancies($1)", [w.org])).length));
    console.log("EVIDENCE_TABLE\n" + rows.map((r) => `${r.step} | ${r.item} | expected ${r.expected} | actual ${r.actual}`).join("\n"));
  });
});
