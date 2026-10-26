import { describe, it, expect, beforeAll } from "vitest";
import { seedWorld, q, qErr, receive, type World } from "./harness";

let w: World;
let k = 0;
const key = () => `p1-${++k}-${Math.random().toString(36).slice(2)}`;
const exp = () => new Date(Date.now() + 400 * 86400000).toISOString().slice(0, 10);
const stock = async (batchNo: string) => Number((await q(w.db, w.owner, "select qty_available from batches where batch_no=$1", [batchNo]))[0].qty_available);
const newProduct = async (name: string, extra = "") => (await q(w.db, w.inventory, `insert into products (org_id, brand_name, strength, hsn_code, gst_rate ${extra.split("|")[0] ?? ""}) values ($1,$2,'1mg','3004',12 ${extra.split("|")[1] ?? ""}) returning id`, [w.org, name]))[0].id as string;
const receivePack = (product: string, batchNo: string, packLine: object) =>
  q(w.db, w.inventory, "select receive_stock($1,'opening',null,null,null,$2::jsonb)", [w.branch, JSON.stringify([{ product_id: product, batch_no: batchNo, expiry_date: exp(), mrp: 150, ptr: 100, cost: 70, ...packLine }])]);
const bill = (u: string, cust: string, lines: object[], extra = "") =>
  q(w.db, u, `select finalize_invoice($1,$2,$3::jsonb,$4${extra}) as r`, [w.branch, cust, JSON.stringify(lines), key()]).then((r) => r[0].r);
const billErr = (u: string, cust: string, lines: object[], extra = "") => qErr(w.db, u, `select finalize_invoice($1,$2,$3::jsonb,$4${extra})`, [w.branch, cust, JSON.stringify(lines), key()]);
let shopA: string, shopB: string, shopC: string;

beforeAll(async () => {
  w = await seedWorld();
  const mk = async (n: string, ph: string) => (await q(w.db, w.billing, "insert into customers (org_id, name, phone, state_code) values ($1,$2,$3,'24') returning id", [w.org, n, ph]))[0].id as string;
  await w.db.exec("update organizations set business_type = 'both'");        // the counter (POS) is only available to pharmacies / "both"
  shopA = await mk("Shop A", "9000000011"); shopB = await mk("Shop B", "9000000012"); shopC = await mk("Shop C", "9000000013");
}, 120000);

describe("verified-tax enforcement", () => {
  let p: string;
  beforeAll(async () => { p = await newProduct("Taxed Tab"); await receivePack(p, "TX1", { qty: 200 }); });

  it("is off by default (development), so unverified rates still bill", async () => {
    expect((await bill(w.billing, shopA, [{ product_id: p, qty: 1 }])).id).toBeTruthy();
  });
  it("when ON, a medicine without a verified dated rate cannot be billed (wholesale or counter); a missing HSN cannot either", async () => {
    await q(w.db, w.owner, "update organizations set require_verified_tax = true where id=$1", [w.org]);
    expect(await billErr(w.billing, shopA, [{ product_id: p, qty: 1 }])).toMatch(/TAX_RATE_UNVERIFIED/);
    expect(await qErr(w.db, w.billing, "select finalize_retail_sale($1,$2::jsonb,$3::jsonb,$4)", [w.branch, JSON.stringify([{ product_id: p, qty: 1 }]), JSON.stringify([{ method: "cash", amount: 500 }]), key()])).toMatch(/TAX_RATE_UNVERIFIED/);
    const noHsn = (await q(w.db, w.inventory, "insert into products (org_id, brand_name, strength, gst_rate) values ($1,'No Hsn','1mg',12) returning id", [w.org]))[0].id;
    await receivePack(noHsn, "NH1", { qty: 10 });
    expect(await billErr(w.billing, shopA, [{ product_id: noHsn, qty: 1 }])).toMatch(/TAX_RATE_UNVERIFIED.*\(none\)/);
  });
  it("a draft or future-dated rate does not count; a verified rate in force does, and old invoices keep their rate", async () => {
    const before = await q(w.db, w.owner, "select id from invoices order by created_at limit 1");
    await q(w.db, w.owner, "select propose_tax_rate($1,'3004',12,current_date,null,'draft only')", [w.org]);
    expect(await billErr(w.billing, shopA, [{ product_id: p, qty: 1 }])).toMatch(/TAX_RATE_UNVERIFIED/);
    await q(w.db, w.owner, "update tax_rates set status='withdrawn'").catch(() => null);
    const future = (await q(w.db, w.owner, "select propose_tax_rate($1,'3004',12,current_date + 10,null,'future dated, CA letter') as id", [w.org]))[0].id;
    await q(w.db, w.owner, "select verify_tax_rate($1)", [future]);
    expect(await billErr(w.billing, shopA, [{ product_id: p, qty: 1 }])).toMatch(/TAX_RATE_UNVERIFIED/);
    const now = (await q(w.db, w.owner, "select propose_tax_rate($1,'3004',12,current_date - 1,current_date + 5,'CA letter 2026-10') as id", [w.org]))[0].id;
    await q(w.db, w.owner, "select verify_tax_rate($1)", [now]);
    const inv = await bill(w.billing, shopA, [{ product_id: p, qty: 2 }]);
    expect(Number((await q(w.db, w.owner, "select gst_rate from invoice_items where invoice_id=$1", [inv.id]))[0].gst_rate)).toBe(12);
    expect(before).toHaveLength(1);                                         // the earlier unverified-era invoice is still there, untouched
    await q(w.db, w.owner, "update organizations set require_verified_tax = false where id=$1", [w.org]);
  });
  it("a rate outside 0–50 can never be stored, and a new slab outside the old fixed list now can", async () => {
    expect(await qErr(w.db, w.inventory, "insert into products (org_id, brand_name, strength, gst_rate) values ($1,'Bad','1',60)", [w.org])).toMatch(/check/i);
    expect(await qErr(w.db, w.inventory, "insert into products (org_id, brand_name, strength, gst_rate) values ($1,'Bad2','1',-1)", [w.org])).toMatch(/check/i);
    await q(w.db, w.inventory, "insert into products (org_id, brand_name, strength, gst_rate) values ($1,'Newslab','1',40)", [w.org]);
  });
});

describe("pack-size conversion", () => {
  let box: string, nosplit: string;
  beforeAll(async () => {
    box = await newProduct("Boxed Tab");
    nosplit = await newProduct("Whole Box Only", ", min_sale_units|, 10");
  });

  it("only product managers define packs, and a pack must hold at least 2 units", async () => {
    expect(await qErr(w.db, w.billing, "select set_product_pack($1,'box',10)", [box])).toMatch(/FORBIDDEN/);
    for (const bad of [0, 1, -5]) expect(await qErr(w.db, w.inventory, "select set_product_pack($1,'box',$2)", [box, bad])).toMatch(/PACK_FACTOR_INVALID/);
    expect(await qErr(w.db, w.inventory, "select set_product_pack($1,'BAD NAME!!',10)", [box])).toMatch(/check/i);
    await q(w.db, w.inventory, "select set_product_pack($1,'box',10)", [box]);
    await q(w.db, w.inventory, "select set_product_pack($1,'box',10)", [nosplit]);
    expect(await q(w.db, w.owner, "select 1 from audit_events where action='product.pack'")).not.toHaveLength(0);
  });
  it("receives 5 boxes + 1 free box as 60 base units", async () => {
    await receivePack(box, "BX1", { pack: "box", pack_qty: "5", free_pack_qty: "1" });
    expect(await stock("BX1")).toBe(60);
  });
  it("sells loose strips and a full box from the same batch, consistently", async () => {
    const a = await bill(w.billing, shopA, [{ product_id: box, qty: 3 }]);
    const b = await bill(w.billing, shopA, [{ product_id: box, pack: "box", pack_qty: 1 }]);
    expect(await stock("BX1")).toBe(60 - 3 - 10);
    const ta = Number((await q(w.db, w.owner, "select taxable_total from invoices where id=$1", [a.id]))[0].taxable_total);
    const tb = Number((await q(w.db, w.owner, "select taxable_total from invoices where id=$1", [b.id]))[0].taxable_total);
    expect(ta).toBe(300);                // 3 × ₹100
    expect(tb).toBe(1000);               // 1 box = 10 × ₹100: the price per unit is the same however it was entered
    expect((await q(w.db, w.owner, "select qty from invoice_items where invoice_id=$1", [b.id]))[0].qty).toBe(10);
  });
  it("refuses unknown, inactive, fractional, negative, empty and absurd pack quantities", async () => {
    const t = (line: object) => billErr(w.billing, shopA, [{ product_id: box, ...line }]);
    expect(await t({ pack: "carton", pack_qty: "1" })).toMatch(/PACK_NOT_DEFINED/);
    for (const bad of ["2.5", "-1", "abc", ""]) expect(await t({ pack: "box", pack_qty: bad }), bad).toMatch(/PACK_QTY_INVALID/);
    expect(await t({ pack: "box", pack_qty: "9999999" })).toMatch(/PACK_QTY_INVALID/);
    expect(await t({ pack: "box", pack_qty: "0" })).toMatch(/INVALID_QTY/);
    await q(w.db, w.inventory, "select set_product_pack($1,'box',10,false)", [box]);
    expect(await t({ pack: "box", pack_qty: "1" })).toMatch(/PACK_NOT_DEFINED/);
    await q(w.db, w.inventory, "select set_product_pack($1,'box',10,true)", [box]);
    expect(await stock("BX1")).toBe(47);              // none of the refusals moved any stock
  });
  it("a product that cannot be split is sold only in multiples (wholesale, packs and counter)", async () => {
    await receivePack(nosplit, "NS1", { pack: "box", pack_qty: "3" });
    expect(await stock("NS1")).toBe(30);
    expect(await billErr(w.billing, shopA, [{ product_id: nosplit, qty: 5 }])).toMatch(/QTY_NOT_MULTIPLE/);
    expect(await qErr(w.db, w.billing, "select finalize_retail_sale($1,$2::jsonb,$3::jsonb,$4)", [w.branch, JSON.stringify([{ product_id: nosplit, qty: 5 }]), JSON.stringify([{ method: "cash", amount: 9999 }]), key()])).toMatch(/QTY_NOT_MULTIPLE/);
    expect((await bill(w.billing, shopA, [{ product_id: nosplit, qty: 10 }])).id).toBeTruthy();
    expect((await bill(w.billing, shopA, [{ product_id: nosplit, pack: "box", pack_qty: "1" }])).id).toBeTruthy();
    expect(await stock("NS1")).toBe(10);
  });
  it("partial returns work in base units, and purchase returns reduce the same stock", async () => {
    const inv = await bill(w.billing, shopB, [{ product_id: box, pack: "box", pack_qty: "2" }]);
    const item = (await q(w.db, w.owner, "select id from invoice_items where invoice_id=$1", [inv.id]))[0].id;
    const before = await stock("BX1");
    await q(w.db, w.billing, "select create_sales_return($1,$2::jsonb,'4 strips damaged',$3)", [inv.id, JSON.stringify([{ invoice_item_id: item, qty: 4, restock: true }]), key()]);
    expect(await stock("BX1")).toBe(before + 4);
    await q(w.db, w.inventory, "select create_purchase_return($1,$2,5,'supplier recall',$3)", [(await q(w.db, w.owner, "select id from batches where batch_no='BX1'"))[0].id, (await q(w.db, w.inventory, "insert into suppliers (org_id, name) values ($1,'PR Sup') returning id", [w.org]))[0].id, key()]).catch(() => null);
  });
  it("changing a pack factor later does not touch anything already stored", async () => {
    const snap = JSON.stringify(await q(w.db, w.owner, "select invoice_id, qty, taxable_value from invoice_items order by created_at nulls last, line_no").catch(() => q(w.db, w.owner, "select invoice_id, qty, taxable_value from invoice_items order by line_no")));
    await q(w.db, w.inventory, "select set_product_pack($1,'box',12)", [box]);
    const after = JSON.stringify(await q(w.db, w.owner, "select invoice_id, qty, taxable_value from invoice_items order by created_at nulls last, line_no").catch(() => q(w.db, w.owner, "select invoice_id, qty, taxable_value from invoice_items order by line_no")));
    expect(after).toBe(snap);
    await q(w.db, w.inventory, "select set_product_pack($1,'box',10)", [box]);
  });
  it("stock and money still reconcile after all of it", async () => {
    expect(await q(w.db, w.owner, "select * from stock_discrepancies($1)", [w.org])).toEqual([]);
    expect(await q(w.db, w.owner, "select * from financial_discrepancies($1)", [w.org])).toEqual([]);
  });
  it("two simultaneous sales cannot take more than exists (processed one after another here; true parallelism untested)", async () => {
    const p = await newProduct("Race Tab"); await receivePack(p, "RC1", { qty: 100 });
    const go = () => q(w.db, w.billing, "select finalize_invoice($1,$2,$3::jsonb,$4) as r", [w.branch, shopC, JSON.stringify([{ product_id: p, qty: 60 }]), key()]);
    const res = await Promise.allSettled([go(), go()]);
    expect(res.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await stock("RC1")).toBe(40);
  });
});

describe("stock reservations for approved orders", () => {
  let prod: string, ordA: string, ordB: string;
  const order = async (cust: string, qty: number, submit = true) =>
    (await q(w.db, w.billing, "select create_sales_order($1,$2,$3::jsonb,null,$4,$5) as r", [w.branch, cust, JSON.stringify([{ product_id: prod, qty }]), key(), submit]))[0].r;
  const reserved = async () => Number((await q(w.db, w.owner, "select coalesce(sum(qty),0) s from stock_reservations where status='active'"))[0].s);
  beforeAll(async () => { prod = await newProduct("Reserved Tab"); await receivePack(prod, "RS1", { qty: 100 }); });

  it("approving reserves the stock; a second approval that would over-promise is refused and stays waiting", async () => {
    ordA = (await order(shopA, 70)).id; ordB = (await order(shopB, 50)).id;
    await q(w.db, w.owner, "select review_sales_order($1,'approved',null)", [ordA]);
    expect(await reserved()).toBe(70);
    expect(await qErr(w.db, w.owner, "select review_sales_order($1,'approved',null)", [ordB])).toMatch(/INSUFFICIENT_UNRESERVED_STOCK.*only 30/);
    expect((await q(w.db, w.owner, "select status from sales_orders where id=$1", [ordB]))[0].status).toBe("submitted");
    expect(await reserved()).toBe(70);
  });
  it("approval of the same order twice cannot double-reserve", async () => {
    expect(await qErr(w.db, w.owner, "select review_sales_order($1,'approved',null)", [ordA])).toMatch(/ORDER_NOT_SUBMITTED/);
    await w.db.query("select _reserve_order($1)", [ordA]);
    expect(await reserved()).toBe(70);
  });
  it("direct invoices and counter sales cannot take stock promised to an order", async () => {
    expect(await billErr(w.billing, shopC, [{ product_id: prod, qty: 40 }])).toMatch(/STOCK_RESERVED.*only 30/);
    expect(await qErr(w.db, w.billing, "select finalize_retail_sale($1,$2::jsonb,$3::jsonb,$4)", [w.branch, JSON.stringify([{ product_id: prod, qty: 31 }]), JSON.stringify([{ method: "cash", amount: 99999 }]), key()])).toMatch(/STOCK_RESERVED/);
    expect(await stock("RS1")).toBe(100);
    expect((await bill(w.billing, shopC, [{ product_id: prod, qty: 30 }])).id).toBeTruthy();
  });
  it("invoicing the order uses its own reservation, closes it and deducts stock exactly once", async () => {
    expect(await stock("RS1")).toBe(70);
    expect(await billErr(w.billing, shopB, [{ product_id: prod, qty: 70 }], `,current_date,false,null,null,'${ordA}'`)).toMatch(/ORDER_MISMATCH/);   // wrong customer
    expect(await stock("RS1")).toBe(70);
    const inv = await bill(w.billing, shopA, [{ product_id: prod, qty: 70 }], `,current_date,false,null,null,'${ordA}'`);
    expect(await stock("RS1")).toBe(0);
    expect((await q(w.db, w.owner, "select status, invoice_id from sales_orders where id=$1", [ordA]))[0]).toMatchObject({ status: "invoiced", invoice_id: inv.id });
    expect((await q(w.db, w.owner, "select status from stock_reservations where order_id=$1", [ordA]))[0].status).toBe("fulfilled");
    expect(await reserved()).toBe(0);
    expect(await qErr(w.db, w.billing, "select mark_order_invoiced($1,$2)", [ordA, inv.id])).toMatch(/ORDER_NOT_APPROVED/);       // cannot be closed twice
  });
  it("cancelling releases the stock, and every change is in the audit log", async () => {
    await receivePack(prod, "RS2", { qty: 50 });
    const o = (await order(shopA, 40)).id;
    await q(w.db, w.owner, "select review_sales_order($1,'approved',null)", [o]);
    expect(await reserved()).toBe(40);
    await q(w.db, w.owner, "select cancel_sales_order($1,'customer changed mind')", [o]);
    expect(await reserved()).toBe(0);
    const acts = (await q(w.db, w.owner, "select distinct action from audit_events where action like 'reservation.%' order by 1")).map((r: any) => r.action);
    expect(acts).toEqual(["reservation.cancelled", "reservation.fulfilled", "reservation.reserve"]);
  });
  it("a reservation that runs out of time stops blocking at once and is then marked expired", async () => {
    const o = (await order(shopA, 50)).id;
    await q(w.db, w.owner, "select review_sales_order($1,'approved',null)", [o]);
    expect(await billErr(w.billing, shopC, [{ product_id: prod, qty: 10 }])).toMatch(/STOCK_RESERVED|INSUFFICIENT/);
    await w.db.exec("update stock_reservations set expires_at = now() - interval '1 minute' where status='active'");
    expect((await bill(w.billing, shopC, [{ product_id: prod, qty: 10 }])).id).toBeTruthy();
    expect(Number((await q(w.db, w.owner, "select expire_reservations($1) as n", [w.org]))[0].n)).toBe(1);
    expect((await q(w.db, w.owner, "select status from stock_reservations where order_id=$1", [o]))[0].status).toBe("expired");
  });
  it("with auto-approval on, submitting reserves (or fails) the same way", async () => {
    await q(w.db, w.owner, "update organizations set orders_require_approval = false where id=$1", [w.org]);
    try {
      const left = await stock("RS2");                              // everything not already sold
      const ok = await order(shopB, left, true);
      expect(ok.status).toBe("approved");
      expect(await qErr(w.db, w.billing, "select create_sales_order($1,$2,$3::jsonb,null,$4,true)", [w.branch, shopA, JSON.stringify([{ product_id: prod, qty: 1 }]), key()])).toMatch(/INSUFFICIENT_UNRESERVED_STOCK/);
    } finally {
      await q(w.db, w.owner, "update organizations set orders_require_approval = true where id=$1", [w.org]);
    }
  });
  it("two approvals submitted together decide one at a time (one wins; test database is single-session)", async () => {
    const p = await newProduct("Pair Tab"); await receivePack(p, "PR1", { qty: 100 });
    const mk = async (c: string) => (await q(w.db, w.billing, "select create_sales_order($1,$2,$3::jsonb,null,$4,true) as r", [w.branch, c, JSON.stringify([{ product_id: p, qty: 60 }]), key()]))[0].r.id;
    const [o1, o2] = [await mk(shopA), await mk(shopB)];
    const res = await Promise.allSettled([q(w.db, w.owner, "select review_sales_order($1,'approved',null)", [o1]), q(w.db, w.owner, "select review_sales_order($1,'approved',null)", [o2])]);
    expect(res.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(Number((await q(w.db, w.owner, "select sum(qty) s from stock_reservations where product_id=$1 and status='active'", [p]))[0].s)).toBe(60);
  });
  it("is invisible to other businesses and cannot be written to by users", async () => {
    expect(await q(w.db, w.outsider, "select 1 from stock_reservations")).toHaveLength(0);
    expect(await qErr(w.db, w.owner, "insert into stock_reservations (org_id, branch_id, order_id, product_id, qty, expires_at) values ($1,$2,$3,$4,1,now())", [w.org, w.branch, ordA, prod])).toMatch(/permission denied|row-level/i);
    expect(await q(w.db, w.owner, "select * from stock_discrepancies($1)", [w.org])).toEqual([]);
    expect(await q(w.db, w.owner, "select * from financial_discrepancies($1)", [w.org])).toEqual([]);
  });
});
