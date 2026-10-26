import { describe, it, expect, beforeAll } from "vitest";
import { seedWorld, q, qErr, addDays, type World } from "./harness";

let w: World;
let k = 0;
const key = () => `pay-key-${++k}-${Math.random().toString(36).slice(2)}`;
const payable = async () => Number((await q(w.db, w.owner, "select coalesce(sum(credit - debit),0) as p from supplier_ledger where supplier_id=$1", [w.supplier]))[0].p);
const batchId = async (no: string) => (await q(w.db, w.owner, "select id from batches where batch_no=$1 and org_id=$2", [no, w.org]))[0].id;
const stock = async (no: string) => Number((await q(w.db, w.owner, "select qty_available from batches where batch_no=$1 and org_id=$2", [no, w.org]))[0].qty_available);

beforeAll(async () => {
  w = await seedWorld();
  const l = JSON.stringify([{ product_id: w.product, batch_no: "SP1", expiry_date: addDays(300), mrp: 150, ptr: 110, cost: 90, qty: 20, free_qty: 2 }]);
  await q(w.db, w.inventory, "select receive_stock($1,'purchase',$2,'SUP-100',current_date,$3::jsonb)", [w.branch, w.supplier, l]);
}, 120000);

describe("supplier payables", () => {
  it("a purchase receipt creates exactly one payable at cost (free units cost nothing)", async () => {
    expect(await payable()).toBe(1800);             // 20 paid units x 90
    const n = await q(w.db, w.owner, "select count(*)::int as n from supplier_ledger where entry_type='purchase'");
    expect(n[0].n).toBe(1);
  });

  it("opening stock does not create a payable", async () => {
    await q(w.db, w.inventory, "select receive_stock($1,'opening',null,null,null,$2::jsonb)", [w.branch,
      JSON.stringify([{ product_id: w.product2, batch_no: "OP1", expiry_date: addDays(300), mrp: 10, ptr: 8, cost: 5, qty: 100 }])]);
    expect(await payable()).toBe(1800);
  });

  it("payment reduces the payable, is idempotent, and is limited to accounts/admin roles", async () => {
    const idem = key();
    await q(w.db, w.owner, "select record_supplier_payment($1, 500, 'bank', 'NEFT1', null, $2)", [w.supplier, idem]);
    const again = (await q(w.db, w.owner, "select record_supplier_payment($1, 500, 'bank', 'NEFT1', null, $2) as r", [w.supplier, idem]))[0].r;
    expect(again.duplicate).toBe(true);
    expect(await payable()).toBe(1300);
    for (const u of [w.billing, w.inventory, w.auditor, w.outsider]) {
      expect(await qErr(w.db, u, "select record_supplier_payment($1, 10, 'cash', null, null, $2)", [w.supplier, key()])).toMatch(/FORBIDDEN/);
    }
    expect(await qErr(w.db, w.owner, "select record_supplier_payment($1, 0, 'cash', null, null, $2)", [w.supplier, key()])).toMatch(/INVALID_AMOUNT/);
  });
});

describe("purchase returns (debit notes)", () => {
  it("returns stock at batch cost, lowers the payable, logs a movement", async () => {
    const id = await batchId("SP1");
    const r = (await q(w.db, w.inventory, "select create_purchase_return($1,$2,5,'near expiry',$3) as r", [id, w.supplier, key()]))[0].r;
    expect(r.amount).toBeNull();                                // warehouse staff don't see money values; the payable below proves the 450
    expect(await stock("SP1")).toBe(17);
    expect(await payable()).toBe(850);
    const mv = await q(w.db, w.owner, "select qty_delta from stock_movements where movement_type='purchase_return'");
    expect(mv.map((m) => m.qty_delta)).toEqual([-5]);
  });

  it("is idempotent, needs a reason, and cannot exceed batch stock", async () => {
    const id = await batchId("SP1");
    const idem = key();
    const a = (await q(w.db, w.inventory, "select create_purchase_return($1,$2,1,'damaged',$3) as r", [id, w.supplier, idem]))[0].r;
    const b = (await q(w.db, w.inventory, "select create_purchase_return($1,$2,1,'damaged',$3) as r", [id, w.supplier, idem]))[0].r;
    expect(b.id).toBe(a.id);
    expect(await stock("SP1")).toBe(16);
    expect(await qErr(w.db, w.inventory, "select create_purchase_return($1,$2,1,'',$3)", [id, w.supplier, key()])).toMatch(/REASON_REQUIRED/);
    expect(await qErr(w.db, w.inventory, "select create_purchase_return($1,$2,999,'too many',$3)", [id, w.supplier, key()])).toMatch(/INSUFFICIENT_STOCK/);
  });

  it("billing clerks and other tenants cannot return stock", async () => {
    const id = await batchId("SP1");
    expect(await qErr(w.db, w.billing, "select create_purchase_return($1,$2,1,'x y z',$3)", [id, w.supplier, key()])).toMatch(/FORBIDDEN/);
    expect(await qErr(w.db, w.outsider, "select create_purchase_return($1,$2,1,'x y z',$3)", [id, w.supplier, key()])).toMatch(/FORBIDDEN/);
  });
});

describe("supplier ledger integrity and visibility", () => {
  it("balance equals purchases - returns - payments, and the statement reconciles", async () => {
    const s = (await q(w.db, w.owner, "select supplier_statement($1, current_date - 30, current_date) as s", [w.supplier]))[0].s;
    const net = s.entries.reduce((a: number, e: any) => a + Number(e.credit) - Number(e.debit), 0);
    expect(Number(s.opening_payable) + net).toBeCloseTo(Number(s.closing_payable), 2);
    expect(Number(s.closing_payable)).toBe(await payable());
    expect(await payable()).toBe(1800 - 500 - 450 - 1 * 90);
  });

  it("the ledger is append-only and hidden from billing clerks and other tenants", async () => {
    await expect(w.db.exec("delete from supplier_ledger")).rejects.toThrow(/IMMUTABLE_RECORD/);
    expect(await q(w.db, w.billing, "select * from supplier_ledger")).toHaveLength(0);
    expect(await q(w.db, w.outsider, "select * from supplier_ledger")).toHaveLength(0);
    expect(await q(w.db, w.auditor, "select * from supplier_ledger")).not.toHaveLength(0);
    expect(await qErr(w.db, w.owner, "insert into supplier_ledger (org_id, supplier_id, entry_type, debit) values ($1,$2,'payment',1)", [w.org, w.supplier])).toMatch(/permission denied/i);
  });
});
