import { describe, it, expect, beforeAll } from "vitest";
import { seedWorld, q, qErr, receive, createUser, type World } from "./harness";

// "Live mode" = organizations.require_verified_tax. These tests prove its safeguards and the owner-only switches around it.
let w: World;
let k = 0;
const key = () => `lm-${++k}-${Math.random().toString(36).slice(2)}`;
let admin: string, hProduct: string;
const bill = (lines: object[], cust?: string) => q(w.db, w.billing, "select finalize_invoice($1,$2,$3::jsonb,$4) as r", [w.branch, cust ?? w.retailer, JSON.stringify(lines), key()]).then((r) => r[0].r);
const billErr = (lines: object[], cust?: string) => qErr(w.db, w.billing, "select finalize_invoice($1,$2,$3::jsonb,$4)", [w.branch, cust ?? w.retailer, JSON.stringify(lines), key()]);
const org = (sql: string, who?: string) => q(w.db, who ?? w.owner, sql, [w.org]);

beforeAll(async () => {
  w = await seedWorld();
  await receive(w, w.product, "LM1", 400, 500, 100, 150, 70);
  admin = await createUser(w.db, "admin@a.test");
  await q(w.db, w.owner, "select add_member($1,'admin@a.test','admin')", [w.org]);
  await q(w.db, w.owner, "insert into trade_schemes (org_id, product_id, name, buy_qty, free_qty) values ($1,$2,'10+1',10,1)", [w.org, w.product]);
  hProduct = (await q(w.db, w.inventory, "insert into products (org_id, brand_name, strength, hsn_code, gst_rate, drug_schedule) values ($1,'Azithra','500mg','3004',12,'H') returning id", [w.org]))[0].id;
  await receive(w, hProduct, "LMH", 400, 100, 100, 150, 70);
}, 120000);

describe("free goods (10+1) in development mode vs live mode", () => {
  it("work in development mode (the CA has not approved them, so this is for testing only)", async () => {
    const inv = await bill([{ product_id: w.product, qty: 10, free_qty: 1 }]);
    expect(inv.id).toBeTruthy();
  });
  it("are refused in live mode until the owner records the CA's approval; ordinary lines are unaffected", async () => {
    await q(w.db, w.owner, "select verify_tax_rate(propose_tax_rate($1,'3004',12,current_date - 1,null,'CA letter, test'))", [w.org]);
    await org("update organizations set require_verified_tax = true where id = $1");
    expect(await billErr([{ product_id: w.product, qty: 10, free_qty: 1 }])).toMatch(/FREE_GOODS_NOT_APPROVED/);
    expect((await bill([{ product_id: w.product, qty: 10 }])).id).toBeTruthy();
    await org("update organizations set free_goods_approved = true where id = $1");
    expect((await bill([{ product_id: w.product, qty: 10, free_qty: 1 }])).id).toBeTruthy();
    await org("update organizations set free_goods_approved = false, require_verified_tax = false where id = $1");
  });
});

describe("the three legal switches belong to the owner", () => {
  it("an administrator cannot change live mode, the free-goods approval or the licence-exception switch", async () => {
    for (const col of ["require_verified_tax", "free_goods_approved", "licence_exceptions_enabled"])
      expect(await qErr(w.db, admin, `update organizations set ${col} = true where id = $1`, [w.org]), col).toMatch(/FORBIDDEN|permission denied|row-level/i);
    expect((await org("select require_verified_tax, free_goods_approved, licence_exceptions_enabled from organizations where id = $1"))[0]).toEqual({ require_verified_tax: false, free_goods_approved: false, licence_exceptions_enabled: false });
  });
  it("an administrator can still change ordinary settings", async () => {
    await q(w.db, admin, "update organizations set credit_mode = 'warn' where id = $1", [w.org]);
  });
});

describe("demo and test accounts versus live mode", () => {
  let demo: string;
  beforeAll(async () => { demo = await createUser(w.db, "trainee@javian.test"); });
  it("can be added in development mode", async () => {
    await org("select add_member($1,'trainee@javian.test','billing')");
    expect(await q(w.db, w.owner, "select 1 from memberships where user_id = $1", [demo])).toHaveLength(1);
  });
  it("live mode cannot be switched on while one is still active; the message says how many", async () => {
    expect(await qErr(w.db, w.owner, "update organizations set require_verified_tax = true where id = $1", [w.org])).toMatch(/DEMO_ACCOUNTS_ACTIVE.*1/);
    expect((await org("select require_verified_tax from organizations where id = $1"))[0].require_verified_tax).toBe(false);
  });
  it("after deactivating them live mode switches on, and from then on demo accounts cannot be added", async () => {
    const mid = (await q(w.db, w.owner, "select id from memberships where user_id = $1", [demo]))[0].id;
    await q(w.db, w.owner, "select set_member_status($1,'suspended')", [mid]);
    await org("update organizations set require_verified_tax = true where id = $1");
    const again = await createUser(w.db, "second.trainee@javian.test");
    expect(await qErr(w.db, w.owner, "select add_member($1,'second.trainee@javian.test','billing')", [w.org])).toMatch(/DEMO_ACCOUNT_BLOCKED/);
    expect(await q(w.db, w.owner, "select 1 from memberships where user_id = $1", [again])).toHaveLength(0);
    await org("update organizations set require_verified_tax = false where id = $1");
  });
});

describe("expired-licence exceptions are off until the owner confirms they are lawful", () => {
  it("an exception row that already exists is ignored while the switch is off", async () => {
    const c = (await q(w.db, w.billing, "insert into customers (org_id, name, state_code, drug_license_no, drug_license_expiry) values ($1,'Old Licence Co','24','GJ-9', current_date - 4) returning id", [w.org]))[0].id;
    await w.db.query("insert into licence_exceptions (org_id, customer_id, reason, valid_until, granted_by) values ($1,$2,'inserted while the switch was on',current_date + 5,$3)", [w.org, c, w.owner]);
    expect(await billErr([{ product_id: hProduct, qty: 1 }], c)).toMatch(/BUYER_DRUG_LICENCE_EXPIRED/);
    await org("update organizations set licence_exceptions_enabled = true where id = $1");
    expect((await bill([{ product_id: hProduct, qty: 1 }], c)).id).toBeTruthy();
    await org("update organizations set licence_exceptions_enabled = false where id = $1");
    expect(await billErr([{ product_id: hProduct, qty: 1 }], c)).toMatch(/BUYER_DRUG_LICENCE_EXPIRED/);        // switching off takes effect at once
  });
});
