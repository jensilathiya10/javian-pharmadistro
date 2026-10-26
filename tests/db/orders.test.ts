import { describe, it, expect, beforeAll } from "vitest";
import { seedWorld, q, qErr, receive, createUser, type World } from "./harness";

let w: World;
let sales1: string, sales2: string, manager: string;
let shop2: string;
let k = 0;
const key = () => `ord-key-${++k}-${Math.random().toString(36).slice(2)}`;
const lines = (qty = 5) => JSON.stringify([{ product_id: w.product, qty }, { product_id: w.product2, qty: 2, note: "urgent" }]);
const place = (uid: string, customer: string, submit = true, idem = key()) =>
  q(w.db, uid, "select create_sales_order($1,$2,$3::jsonb,'visit order',$4,$5) as r", [w.branch, customer, lines(), idem, submit]).then((r) => r[0].r);

beforeAll(async () => {
  w = await seedWorld();
  await receive(w, w.product, "O1", 400, 100, 100, 150, 70);
  await receive(w, w.product2, "O2", 400, 100, 40, 60, 25);
  sales1 = await createUser(w.db, "sales1@a.test"); sales2 = await createUser(w.db, "sales2@a.test"); manager = await createUser(w.db, "mgr@a.test");
  await q(w.db, w.owner, "select add_member($1,'sales1@a.test','salesman')", [w.org]);
  await q(w.db, w.owner, "select add_member($1,'sales2@a.test','salesman')", [w.org]);
  await q(w.db, w.owner, "select add_member($1,'mgr@a.test','manager')", [w.org]);
  shop2 = (await q(w.db, w.billing, "insert into customers (org_id, name, phone, state_code) values ($1,'Second Shop','9444444444','24') returning id", [w.org]))[0].id;
  await q(w.db, w.owner, "select set_salesman_assignment($1,$2,$3,true)", [w.org, sales1, w.retailer]);
  await q(w.db, w.owner, "select set_salesman_assignment($1,$2,$3,true)", [w.org, sales2, shop2]);
}, 120000);

describe("a salesman can only order for assigned retailers", () => {
  it("creates a submitted order with a number, lines and no stock reservation", async () => {
    const before = Number((await q(w.db, w.owner, "select sum(qty_available) s from batches"))[0].s);
    const r = await place(sales1, w.retailer);
    expect(r.order_no).toMatch(/^SO\/MAIN\/\d{4}\/00001$/);
    expect(r.status).toBe("submitted");
    const o = (await q(w.db, sales1, "select source, status, note from sales_orders where id=$1", [r.id]))[0];
    expect(o).toMatchObject({ source: "salesman", status: "submitted", note: "visit order" });
    expect(await q(w.db, sales1, "select qty from sales_order_lines where order_id=$1 order by qty", [r.id])).toHaveLength(2);
    expect(Number((await q(w.db, w.owner, "select sum(qty_available) s from batches"))[0].s)).toBe(before);   // stock is NOT reserved
  });
  it("refuses an unassigned retailer, a walk-in, another tenant's retailer and bad lines", async () => {
    expect(await qErr(w.db, sales1, "select create_sales_order($1,$2,$3::jsonb,null,$4,true)", [w.branch, shop2, lines(), key()])).toMatch(/CUSTOMER_NOT_FOUND/);
    const walkin = (await w.db.query<{ id: string }>("select id from customers where is_walkin limit 1")).rows[0]?.id ?? shop2;
    expect(await qErr(w.db, sales1, "select create_sales_order($1,$2,$3::jsonb,null,$4,true)", [w.branch, walkin, lines(), key()])).toMatch(/CUSTOMER_NOT_FOUND/);
    expect(await qErr(w.db, w.outsider, "select create_sales_order($1,$2,$3::jsonb,null,$4,true)", [w.otherBranch, w.retailer, lines(), key()])).toMatch(/CUSTOMER_NOT_FOUND|FORBIDDEN/);
    expect(await qErr(w.db, sales1, "select create_sales_order($1,$2,'[]'::jsonb,null,$3,true)", [w.branch, w.retailer, key()])).toMatch(/INVALID_LINES/);
    expect(await qErr(w.db, sales1, "select create_sales_order($1,$2,$3::jsonb,null,$4,true)", [w.branch, w.retailer, JSON.stringify([{ product_id: w.product, qty: 0 }]), key()])).toMatch(/check constraint/i);
    expect(await qErr(w.db, sales1, "select create_sales_order($1,$2,$3::jsonb,null,$4,true)", [w.branch, w.retailer, JSON.stringify([{ product_id: w.otherOrg, qty: 1 }]), key()])).toMatch(/PRODUCT_NOT_FOUND/);
  });
  it("is idempotent", async () => {
    const idem = key();
    const a = await place(sales1, w.retailer, true, idem), b = await place(sales1, w.retailer, true, idem);
    expect(b.id).toBe(a.id);
    expect(b.duplicate).toBe(true);
  });
  it("other roles without orders.create (auditor, warehouse) cannot create orders", async () => {
    for (const u of [w.auditor, w.inventory]) expect(await qErr(w.db, u, "select create_sales_order($1,$2,$3::jsonb,null,$4,true)", [w.branch, w.retailer, lines(), key()])).toMatch(/FORBIDDEN/);
  });
});

describe("visibility", () => {
  it("each salesman sees only their own orders; supervisors see all; others none", async () => {
    await place(sales2, shop2);
    const mine1 = await q(w.db, sales1, "select created_by from sales_orders");
    expect(mine1.length).toBeGreaterThan(0);
    expect(new Set(mine1.map((r) => r.created_by))).toEqual(new Set([sales1]));
    expect((await q(w.db, sales2, "select id from sales_orders")).length).toBe(1);
    expect((await q(w.db, manager, "select id from sales_orders")).length).toBeGreaterThanOrEqual(3);
    expect(await q(w.db, w.inventory, "select id from sales_orders")).toHaveLength(0);
    expect(await q(w.db, w.outsider, "select id from sales_orders")).toHaveLength(0);
    expect(await q(w.db, sales2, `select id from sales_order_lines where order_id in (select id from sales_orders where created_by='${sales1}')`)).toHaveLength(0);
  });
});

describe("drafts, approval and invoicing", () => {
  let order: string;
  it("a draft can be submitted only by its creator", async () => {
    order = (await place(sales1, w.retailer, false)).id;
    expect(await qErr(w.db, sales2, "select submit_sales_order($1)", [order])).toMatch(/FORBIDDEN/);
    expect(await q(w.db, sales1, "select submit_sales_order($1) as s", [order]).then((r) => r[0].s)).toBe("submitted");
    expect(await qErr(w.db, sales1, "select submit_sales_order($1)", [order])).toMatch(/ORDER_NOT_DRAFT/);
  });
  it("salesmen cannot approve; managers can; rejection needs a reason; reviewed orders cannot be reviewed again", async () => {
    expect(await qErr(w.db, sales1, "select review_sales_order($1,'approved',null)", [order])).toMatch(/FORBIDDEN/);
    expect(await qErr(w.db, manager, "select review_sales_order($1,'rejected','')", [order])).toMatch(/REASON_REQUIRED/);
    await q(w.db, manager, "select review_sales_order($1,'approved','ok')", [order]);
    expect(await qErr(w.db, manager, "select review_sales_order($1,'approved',null)", [order])).toMatch(/ORDER_NOT_SUBMITTED/);
    expect((await q(w.db, sales1, "select status, review_note from sales_orders where id=$1", [order]))[0]).toEqual({ status: "approved", review_note: "ok" });
  });
  it("an approved order is linked to the invoice made from it — same retailer only, billing staff only", async () => {
    const inv = (await q(w.db, w.billing, "select finalize_invoice($1,$2,$3::jsonb,$4) as r", [w.branch, w.retailer, JSON.stringify([{ product_id: w.product, qty: 5 }]), key()]))[0].r;
    const wrong = (await q(w.db, w.billing, "select finalize_invoice($1,$2,$3::jsonb,$4) as r", [w.branch, shop2, JSON.stringify([{ product_id: w.product, qty: 1 }]), key()]))[0].r;
    expect(await qErr(w.db, sales1, "select mark_order_invoiced($1,$2)", [order, inv.id])).toMatch(/FORBIDDEN/);
    expect(await qErr(w.db, w.billing, "select mark_order_invoiced($1,$2)", [order, wrong.id])).toMatch(/INVOICE_MISMATCH/);
    await q(w.db, w.billing, "select mark_order_invoiced($1,$2)", [order, inv.id]);
    expect((await q(w.db, manager, "select status, invoice_id from sales_orders where id=$1", [order]))[0]).toMatchObject({ status: "invoiced", invoice_id: inv.id });
    expect(await qErr(w.db, w.billing, "select mark_order_invoiced($1,$2)", [order, inv.id])).toMatch(/ORDER_NOT_APPROVED/);
  });
  it("orders can be cancelled by their creator while open, never once invoiced", async () => {
    const o = (await place(sales1, w.retailer)).id;
    expect(await qErr(w.db, sales2, "select cancel_sales_order($1,'x')", [o])).toMatch(/FORBIDDEN/);
    await q(w.db, sales1, "select cancel_sales_order($1,'retailer changed mind')", [o]);
    expect(await qErr(w.db, manager, "select cancel_sales_order($1,'again')", [o])).toMatch(/ORDER_CLOSED/);
    expect(await qErr(w.db, manager, "select cancel_sales_order($1,'x')", [order])).toMatch(/ORDER_CLOSED/);
  });
  it("when approval is switched off, submitting approves straight away", async () => {
    await q(w.db, w.owner, "update organizations set orders_require_approval = false where id=$1", [w.org]);
    expect((await place(sales1, w.retailer)).status).toBe("approved");
    await q(w.db, w.owner, "update organizations set orders_require_approval = true where id=$1", [w.org]);
  });
});

describe("visits", () => {
  it("a salesman logs visits to assigned retailers only, and sees only their own log", async () => {
    await q(w.db, sales1, "select log_visit($1,'will reorder Friday',current_date + 3)", [w.retailer]);
    expect(await qErr(w.db, sales1, "select log_visit($1,'x',null)", [shop2])).toMatch(/FORBIDDEN/);
    expect(await qErr(w.db, sales1, "select log_visit($1,'x',current_date - 30)", [w.retailer])).toMatch(/INVALID_DATE/);
    expect(await q(w.db, sales1, "select note from customer_visits")).toHaveLength(1);
    expect(await q(w.db, sales2, "select note from customer_visits")).toHaveLength(0);
    expect(await q(w.db, manager, "select note from customer_visits")).toHaveLength(1);
  });
});
