import { describe, it, expect, beforeAll } from "vitest";
import { seedWorld, q, qErr, createUser, addDays, type World } from "./harness";

let w: World;
let manager: string, accountant: string;
let fast: string, slow: string, newp: string;
let k = 0;
const key = () => `ri-key-${++k}-${Math.random().toString(36).slice(2)}`;
const sug = async (uid = w.inventory, onlyActionable = true, includeDismissed = false) =>
  q(w.db, uid, "select * from reorder_suggestions($1,$2,$3,$4)", [w.org, w.branch, onlyActionable, includeDismissed]);
const find = (rows: any[], id: string) => rows.find((r) => r.product_id === id);

/** insert a batch directly (superuser) with a back-dated creation so "days stocked" is realistic */
async function stockBatch(product: string, no: string, qty: number, expiryDays: number, ageDays = 90, status = "available") {
  await w.db.query(
    "insert into batches (org_id, branch_id, product_id, supplier_id, batch_no, expiry_date, mrp, ptr, purchase_cost, qty_available, status, created_at) values ($1,$2,$3,$4,$5,$6,150,100,70,$7,$8, now() - make_interval(days => $9))",
    [w.org, w.branch, product, w.supplier, no, addDays(expiryDays), qty, status, ageDays]);
}
/** record sales of `units` spread over the last `days` days (superuser path through the real function would need stock; this writes invoice history directly) */
async function history(product: string, units: number, days: number) {
  const inv = await w.db.query<{ id: string }>(
    "insert into invoices (org_id, branch_id, customer_id, invoice_no, invoice_date, supply_type, place_of_supply, customer_name, idempotency_key, grand_total) values ($1,$2,$3,$4,current_date - $5,'intra','24','x',$6,0) returning id".replace("current_date - $5", "current_date - $5::int"),
    [w.org, w.branch, w.retailer, `H/${Math.random().toString(36).slice(2, 9)}`, Math.floor(days / 2), key()]);
  const b = (await w.db.query<{ id: string }>("select id from batches where product_id=$1 limit 1", [product])).rows[0].id;
  await w.db.query(
    "insert into invoice_items (org_id, invoice_id, line_no, product_id, batch_id, product_name, batch_no, expiry_date, mrp, rate, qty, gross_value, discount_value, taxable_value, gst_rate, line_total) values ($1,$2,1,$3,$4,'h','h',current_date + 300,1,1,$5,1,0,1,12,1)",
    [w.org, inv.rows[0].id, product, b, units]);
}

beforeAll(async () => {
  w = await seedWorld();
  manager = await createUser(w.db, "mgr@a.test"); accountant = await createUser(w.db, "acct@a.test");
  await q(w.db, w.owner, "select add_member($1,'mgr@a.test','manager')", [w.org]);
  await q(w.db, w.owner, "select add_member($1,'acct@a.test','accounts')", [w.org]);
  fast = w.product;
  slow = w.product2;
  newp = (await q(w.db, w.inventory, "insert into products (org_id, brand_name, gst_rate) values ($1,'Newbie',12) returning id", [w.org]))[0].id;
  await w.db.query("update suppliers set lead_time_days = 7 where id=$1", [w.supplier]);
  // FAST: 120 units over the 60-day window => 2.0 / day ; 20 usable on hand
  await stockBatch(fast, "F1", 20, 400);
  await history(fast, 120, 50);
  // SLOW: 6 units in 60 days => 0.1/day ; plenty of stock
  await stockBatch(slow, "S1", 500, 400);
  await history(slow, 6, 50);
  // NEWBIE: just stocked yesterday, one sale
  await stockBatch(newp, "N1", 2, 400, 1);
  await history(newp, 1, 1);
}, 120000);

describe("the numbers follow the documented formula", () => {
  it("average daily demand, reorder point, target and suggested quantity", async () => {
    const r = find(await sug(), fast);
    expect(r).toBeTruthy();
    expect(Number(r.avg_daily)).toBeCloseTo(2, 2);               // 120 sold / 60 days
    expect(r.usable_qty).toBe(20);
    expect(Number(r.reorder_point)).toBeCloseTo(20, 1);          // 2 x (7 lead + 3 safety)
    expect(Number(r.target_stock)).toBeCloseTo(66, 1);           // 2 x (30 target + 3 safety)
    expect(r.suggested_qty).toBe(46);                            // 66 - 20
    expect(r.urgency).toBe("high");                              // 10 days cover >= 7 days lead time, but at/below reorder point
    expect(r.explanation).toMatch(/Sold 120 in the last 60 days/);
    expect(r.explanation).toMatch(/suggest ordering 46/);
  });
  it("slow-moving, well-stocked medicines are not suggested", async () => {
    expect(find(await sug(), slow)).toBeUndefined();
    const all = find(await sug(w.inventory, false), slow);
    expect(all.suggested_qty).toBe(0);
    expect(all.urgency).toBe("ok");
  });
  it("a medicine stocked only yesterday is flagged low-data and not judged on a 1-day window", async () => {
    const all = find(await sug(w.inventory, false), newp);
    expect(all.low_data).toBe(true);
    expect(all.history_days).toBe(7);                            // floor of 7 days, not 1
  });
  it("supplier lead time raises the urgency: stock that won't last until delivery is critical", async () => {
    await w.db.query("update suppliers set lead_time_days = 14 where id=$1", [w.supplier]);
    const r = find(await sug(), fast);
    expect(r.urgency).toBe("critical");                          // 10 days of stock < 14 days lead time
    expect(Number(r.reorder_point)).toBeCloseTo(34, 1);
    await w.db.query("update suppliers set lead_time_days = 7 where id=$1", [w.supplier]);
  });
});

describe("stock that cannot be sold does not count", () => {
  it("expired, quarantined and recalled stock is excluded; near-expiry stock only counts for what can sell in time", async () => {
    await stockBatch(fast, "F-EXP", 100, -5);
    await stockBatch(fast, "F-Q", 100, 300, 90, "quarantined");
    await stockBatch(fast, "F-NEAR", 100, 10);                   // 100 on hand, but only 2/day x 10 days = 20 will sell
    try {
      const r = find(await sug(w.inventory, false), fast);
      expect(r.available_qty).toBe(120);                         // F1 20 + F-NEAR 100 (expired and quarantined are not "available")
      expect(r.usable_qty).toBe(40);                             // 20 + min(100, 2 x 10)
      expect(r.at_risk_expiry_qty).toBe(80);
      expect(r.expired_qty).toBe(100);
      expect(r.blocked_qty).toBe(100);
      expect(r.explanation).toMatch(/80 unlikely to sell before expiry/);
    } finally {
      await w.db.query("delete from batches where batch_no in ('F-EXP','F-Q','F-NEAR')");
    }
  });
});

describe("incoming purchase orders and customer orders are counted once", () => {
  let po: string;
  it("a draft purchase order changes nothing; an approved one counts as incoming", async () => {
    const created = (await q(w.db, w.inventory, "select create_purchase_order($1,$2,$3::jsonb,'from suggestions') as r", [w.branch, w.supplier, JSON.stringify([{ product_id: fast, qty: 46, suggested_qty: 46 }])]))[0].r;
    po = created.id;
    expect(created.po_no).toMatch(/^PO\/MAIN\/\d{4}\/00001$/);
    expect(find(await sug(), fast).incoming_qty).toBe(0);
    await q(w.db, manager, "select set_purchase_order_status($1,'approved')", [po]);
    const r = find(await sug(w.inventory, false), fast);
    expect(r.incoming_qty).toBe(46);
    expect(r.suggested_qty).toBe(0);                             // 20 + 46 = 66 = target: nothing more to order
  });
  it("once received (stock is in), the PO stops counting as incoming", async () => {
    await q(w.db, w.inventory, "select set_purchase_order_status($1,'ordered')", [po]);
    await q(w.db, w.inventory, "select set_purchase_order_status($1,'received')", [po]);
    expect(find(await sug(w.inventory, false), fast).incoming_qty).toBe(0);
  });
  it("submitted customer orders are allocated demand and raise the suggestion", async () => {
    const cust = w.retailer;
    await q(w.db, w.billing, "select create_sales_order($1,$2,$3::jsonb,null,$4,true)", [w.branch, cust, JSON.stringify([{ product_id: fast, qty: 15 }]), key()]);
    const r = find(await sug(), fast);
    expect(r.allocated_qty).toBe(15);
    expect(r.stock_position === undefined ? 0 : Number(r.stock_position)).toBeCloseTo(5, 1);   // 20 usable - 15 promised
    expect(r.suggested_qty).toBe(61);                            // 66 - 5
  });
});

describe("configuration, rounding and dismissals", () => {
  it("order multiples round the suggestion up", async () => {
    await w.db.query("update products set order_multiple = 12 where id=$1", [fast]);
    const r = find(await sug(), fast);
    expect(r.suggested_qty % 12).toBe(0);
    expect(r.suggested_qty).toBeGreaterThanOrEqual(61);
    await w.db.query("update products set order_multiple = 1 where id=$1", [fast]);
  });
  it("owner-tunable assumptions change the result and are visible in the explanation", async () => {
    await q(w.db, w.owner, "update organizations set ri_target_days = 14, ri_safety_days = 0 where id=$1", [w.org]);
    const r = find(await sug(), fast);
    expect(Number(r.target_stock)).toBeCloseTo(28, 1);           // 2 x 14
    expect(r.explanation).toMatch(/0 safety days/);
    await q(w.db, w.owner, "update organizations set ri_target_days = 30, ri_safety_days = 3 where id=$1", [w.org]);
    expect(await qErr(w.db, w.owner, "update organizations set ri_history_days = 3 where id=$1", [w.org])).toMatch(/check constraint/i);
  });
  it("a minimum stock level triggers a suggestion even with no recent sales", async () => {
    await w.db.query("update products set reorder_level = 100 where id=$1", [slow]);
    expect(find(await sug(), slow)).toBeUndefined();            // 500 physically on hand >= 100: a slow mover is not reordered just because little will sell
    await w.db.query("update products set reorder_level = 900 where id=$1", [slow]);
    const r2 = find(await sug(), slow);
    expect(r2.suggested_qty).toBe(400);                          // 900 - 500
    expect(r2.explanation).toMatch(/Below the minimum stock level of 900/);
    await w.db.query("update products set reorder_level = 0 where id=$1", [slow]);
  });
  it("dismissing hides a suggestion for a while, with an audit trail, and can be included on request", async () => {
    await q(w.db, w.inventory, "select dismiss_suggestion($1,$2,7,'supplier on holiday')", [w.branch, fast]);
    expect(find(await sug(), fast)).toBeUndefined();
    expect(find(await sug(w.inventory, true, true), fast).dismissed).toBe(true);
    expect((await q(w.db, w.owner, "select count(*)::int n from audit_events where action='suggestion.dismiss'"))[0].n).toBe(1);
    await w.db.query("delete from suggestion_dismissals");
  });
});

describe("who may use it, and what they see", () => {
  it("only users with intelligence.view; other businesses are refused", async () => {
    for (const u of [w.billing, w.auditor, accountant, w.outsider]) expect(await qErr(w.db, u, "select * from reorder_suggestions($1,$2)", [w.org, w.branch])).toMatch(/FORBIDDEN/);
    expect((await sug(manager)).length).toBeGreaterThan(0);
  });
  it("estimated cost is shown only to users who may see costs", async () => {
    expect(find(await sug(w.inventory), fast).est_cost).toBeNull();
    expect(Number(find(await sug(w.owner), fast).est_cost)).toBeGreaterThan(0);
    await q(w.db, w.owner, "select set_user_permission($1,$2,'cost.view',true)", [w.org, w.inventory]);
    expect(Number(find(await sug(w.inventory), fast).est_cost)).toBeGreaterThan(0);
    await q(w.db, w.owner, "select set_user_permission($1,$2,'cost.view',null)", [w.org, w.inventory]);
  });
});

describe("purchase order workflow", () => {
  let po: string;
  const lines = () => JSON.stringify([{ product_id: fast, qty: 10 }, { product_id: slow, qty: 5 }]);   // lazy: ids are assigned in beforeAll
  it("creating needs purchases.create; lines are editable only while draft", async () => {
    expect(await qErr(w.db, w.billing, "select create_purchase_order($1,$2,$3::jsonb,null)", [w.branch, w.supplier, lines()])).toMatch(/FORBIDDEN/);
    po = (await q(w.db, w.inventory, "select create_purchase_order($1,$2,$3::jsonb,null) as r", [w.branch, w.supplier, lines()]))[0].r.id;
    await q(w.db, w.inventory, "select update_purchase_order_lines($1,$2::jsonb)", [po, JSON.stringify([{ product_id: fast, qty: 12, suggested_qty: 10 }])]);
    expect((await q(w.db, w.inventory, "select qty, suggested_qty from purchase_order_lines where po_id=$1", [po]))[0]).toEqual({ qty: 12, suggested_qty: 10 });
  });
  it("approval needs purchases.approve and a different person from the creator (except the owner)", async () => {
    expect(await qErr(w.db, w.inventory, "select set_purchase_order_status($1,'approved')", [po])).toMatch(/FORBIDDEN/);
    await q(w.db, w.owner, "select set_user_permission($1,$2,'purchases.approve',true)", [w.org, w.inventory]);
    expect(await qErr(w.db, w.inventory, "select set_purchase_order_status($1,'approved')", [po])).toMatch(/someone other than its creator/);
    await q(w.db, w.owner, "select set_user_permission($1,$2,'purchases.approve',null)", [w.org, w.inventory]);
    await q(w.db, manager, "select set_purchase_order_status($1,'approved')", [po]);
    expect(await qErr(w.db, w.inventory, "select update_purchase_order_lines($1,$2::jsonb)", [po, lines()])).toMatch(/PO_NOT_DRAFT/);
  });
  it("only legal transitions are possible, rejection needs a reason, other tenants are blocked", async () => {
    expect(await qErr(w.db, manager, "select set_purchase_order_status($1,'approved')", [po])).toMatch(/INVALID_PO_TRANSITION/);
    const p2 = (await q(w.db, w.inventory, "select create_purchase_order($1,$2,$3::jsonb,null) as r", [w.branch, w.supplier, lines()]))[0].r.id;
    expect(await qErr(w.db, manager, "select set_purchase_order_status($1,'rejected','')", [p2])).toMatch(/REASON_REQUIRED/);
    await q(w.db, manager, "select set_purchase_order_status($1,'rejected','too much stock')", [p2]);
    expect(await qErr(w.db, w.owner, "select set_purchase_order_status($1,'approved')", [p2])).toMatch(/INVALID_PO_TRANSITION/);
    expect(await qErr(w.db, w.outsider, "select set_purchase_order_status($1,'cancelled')", [p2])).toMatch(/FORBIDDEN/);
    expect(await q(w.db, w.outsider, "select id from purchase_orders")).toHaveLength(0);
    expect(await q(w.db, w.billing, "select id from purchase_orders")).toHaveLength(0);       // billing staff don't see purchasing
  });
});
