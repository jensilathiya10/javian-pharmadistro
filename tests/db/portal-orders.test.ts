import { describe, it, expect, beforeAll } from "vitest";
import { seedWorld, q, qErr, receive, createUser, type World } from "./harness";

let w: World;
let k = 0;
const key = () => `portal-ord-${++k}-${Math.random().toString(36).slice(2)}`;
let shop: string, rival: string, shopUser: string, rivalUser: string, shopInvoice: string;

beforeAll(async () => {
  w = await seedWorld();
  await receive(w, w.product, "P1", 400, 500, 100, 150, 70);
  shop = w.retailer;
  rival = (await q(w.db, w.billing, "insert into customers (org_id, name, phone, state_code, credit_days) values ($1,'Rival Chemist','9333333333','24',30) returning id", [w.org]))[0].id;
  shopInvoice = (await q(w.db, w.billing, "select finalize_invoice($1,$2,$3::jsonb,'po-inv-0001') as r", [w.branch, shop, JSON.stringify([{ product_id: w.product, qty: 5 }])]))[0].r.id;
  shopUser = await createUser(w.db, "shop2@retailer.test");
  rivalUser = await createUser(w.db, "rival2@retailer.test");
  await q(w.db, shopUser, "select redeem_portal_invite($1)", [(await q(w.db, w.billing, "select create_portal_invite($1) as r", [shop]))[0].r.code]);
  await q(w.db, rivalUser, "select redeem_portal_invite($1)", [(await q(w.db, w.billing, "select create_portal_invite($1) as r", [rival]))[0].r.code]);
}, 120000);

const lines = () => JSON.stringify([{ product_id: w.product, qty: 12 }]);

describe("catalogue", () => {
  it("shows standard prices and a coarse availability, never exact stock or cost", async () => {
    const rows = await q(w.db, shopUser, "select * from portal_catalogue($1, null)", [shop]);
    const p = rows.find((r: any) => r.product_id === w.product);
    expect(p).toBeTruthy();
    expect(Number(p.price)).toBe(100);
    expect(p.availability).toBe("in_stock");
    expect(JSON.stringify(rows)).not.toMatch(/qty|cost|purchase/);
  });
  it("is refused for another retailer's id", async () => {
    expect(await qErr(w.db, shopUser, "select * from portal_catalogue($1, null)", [rival])).toMatch(/FORBIDDEN/);
  });
});

describe("orders", () => {
  it("creates a submitted order that staff can see; the same key does not duplicate", async () => {
    const idem = key();
    const a = (await q(w.db, shopUser, "select portal_create_order($1,$2::jsonb,'urgent',$3) as r", [shop, lines(), idem]))[0].r;
    const b = (await q(w.db, shopUser, "select portal_create_order($1,$2::jsonb,'urgent',$3) as r", [shop, lines(), idem]))[0].r;
    expect(a).toMatchObject({ status: "submitted", duplicate: false });
    expect(b).toMatchObject({ id: a.id, duplicate: true });
    const staff = await q(w.db, w.owner, "select source, status, customer_id from sales_orders where id = $1", [a.id]);
    expect(staff[0]).toMatchObject({ source: "portal", status: "submitted", customer_id: shop });
    const mine = (await q(w.db, shopUser, "select portal_orders($1) as o", [shop]))[0].o;
    expect(mine.some((o: any) => o.id === a.id)).toBe(true);
    expect((await q(w.db, rivalUser, "select portal_orders($1) as o", [rival]))[0].o).toHaveLength(0);
  });
  it("rejects bad input, foreign customers and foreign products", async () => {
    expect(await qErr(w.db, shopUser, "select portal_create_order($1,$2::jsonb,null,$3)", [rival, lines(), key()])).toMatch(/FORBIDDEN/);
    expect(await qErr(w.db, shopUser, "select portal_create_order($1,'[]'::jsonb,null,$2)", [shop, key()])).toMatch(/INVALID_LINES/);
    expect(await qErr(w.db, shopUser, "select portal_create_order($1,$2::jsonb,null,'x')", [shop, lines()])).toMatch(/IDEMPOTENCY/);
    const bad = JSON.stringify([{ product_id: "00000000-0000-0000-0000-000000000000", qty: 1 }]);
    expect(await qErr(w.db, shopUser, "select portal_create_order($1,$2::jsonb,null,$3)", [shop, bad, key()])).toMatch(/PRODUCT_NOT_FOUND/);
    const zero = JSON.stringify([{ product_id: w.product, qty: 0 }]);
    expect(await qErr(w.db, shopUser, "select portal_create_order($1,$2::jsonb,null,$3)", [shop, zero, key()])).toBeTruthy();
  });
  it("a colliding idempotency key from another retailer reveals nothing, and quantities are bounded", async () => {
    const idem = key();
    await q(w.db, shopUser, "select portal_create_order($1,$2::jsonb,null,$3)", [shop, lines(), idem]);
    expect(await qErr(w.db, rivalUser, "select portal_create_order($1,$2::jsonb,null,$3)", [rival, lines(), idem])).toMatch(/IDEMPOTENCY_KEY_REUSED/);
    for (const qty of ["-5", "0", "1000000", "1.5", "null"]) {
      const bad = `[{"product_id":"${w.product}","qty":${qty}}]`;
      expect(await qErr(w.db, shopUser, "select portal_create_order($1,$2::jsonb,null,$3)", [shop, bad, key()]), qty).toMatch(/INVALID_QTY|invalid input/);
    }
  });
  it("the retailer can cancel only their own submitted order", async () => {
    const o = (await q(w.db, shopUser, "select portal_create_order($1,$2::jsonb,null,$3) as r", [shop, lines(), key()]))[0].r;
    expect(await qErr(w.db, rivalUser, "select portal_cancel_order($1)", [o.id])).toMatch(/FORBIDDEN/);
    await q(w.db, shopUser, "select portal_cancel_order($1)", [o.id]);
    expect(await qErr(w.db, shopUser, "select portal_cancel_order($1)", [o.id])).toMatch(/ORDER_CLOSED/);
  });
});

describe("return / correction requests", () => {
  it("are tied to the retailer's own final invoice and are idempotent", async () => {
    const idem = key();
    const a = (await q(w.db, shopUser, "select portal_create_request($1,$2,'return','3 strips damaged',$3) as r", [shop, shopInvoice, idem]))[0].r;
    const b = (await q(w.db, shopUser, "select portal_create_request($1,$2,'return','3 strips damaged',$3) as r", [shop, shopInvoice, idem]))[0].r;
    expect(b).toMatchObject({ id: a.id, duplicate: true });
    expect(await qErr(w.db, rivalUser, "select portal_create_request($1,$2,'return','not mine at all',$3)", [rival, shopInvoice, key()])).toMatch(/FORBIDDEN/);
    expect(await qErr(w.db, shopUser, "select portal_create_request($1,$2,'refund','bad kind here',$3)", [shop, shopInvoice, key()])).toMatch(/INVALID_KIND/);
    expect(await qErr(w.db, shopUser, "select portal_create_request($1,$2,'return','x',$3)", [shop, shopInvoice, key()])).toMatch(/MESSAGE_REQUIRED/);
    expect((await q(w.db, rivalUser, "select portal_requests_list($1) as l", [rival]))[0].l).toHaveLength(0);
  });
  it("staff with sales.return respond; others cannot; the answer shows in notifications", async () => {
    const id = (await q(w.db, w.owner, "select id from portal_requests limit 1"))[0].id;
    for (const u of [w.inventory, w.auditor, w.outsider, shopUser]) {
      expect(await qErr(w.db, u, "select respond_portal_request($1,'accepted','ok go ahead')", [id])).toMatch(/FORBIDDEN/);
    }
    expect(await qErr(w.db, w.owner, "select respond_portal_request($1,'accepted','')", [id])).toMatch(/REASON_REQUIRED/);
    await q(w.db, w.owner, "select respond_portal_request($1,'accepted','send it back with the driver')", [id]);
    expect(await qErr(w.db, w.owner, "select respond_portal_request($1,'rejected','changed my mind')", [id])).toMatch(/REQUEST_CLOSED/);
    const list = (await q(w.db, shopUser, "select portal_requests_list($1) as l", [shop]))[0].l;
    expect(list[0]).toMatchObject({ status: "accepted", response: "send it back with the driver" });
    const notes = (await q(w.db, shopUser, "select portal_notifications($1) as n", [shop]))[0].n;
    expect(notes.map((n: any) => n.kind)).toEqual(expect.arrayContaining(["invoice", "order", "request"]));
    expect((await q(w.db, rivalUser, "select portal_notifications($1) as n", [rival]))[0].n.some((n: any) => n.kind === "request")).toBe(false);
  });
});
