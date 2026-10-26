import { describe, it, expect, beforeAll } from "vitest";
import { seedWorld, q, qErr, receive, createUser, type World } from "./harness";

let w: World;
let manager: string, salesman: string, admin: string, accountant: string;
let k = 0;
const key = () => `perm-key-${++k}-${Math.random().toString(36).slice(2)}`;
const perms = async (uid: string) => new Set<string>((await q(w.db, uid, "select my_permissions($1) as p", [w.org]))[0].p);
const lines = (qty: number) => JSON.stringify([{ product_id: w.product, qty }]);

beforeAll(async () => {
  w = await seedWorld();
  await receive(w, w.product, "PM1", 400, 200, 100, 150, 70);
  manager = await createUser(w.db, "manager@a.test"); salesman = await createUser(w.db, "sales@a.test");
  admin = await createUser(w.db, "admin@a.test"); accountant = await createUser(w.db, "acct@a.test");
  await q(w.db, w.owner, "select add_member($1,'manager@a.test','manager')", [w.org]);
  await q(w.db, w.owner, "select add_member($1,'sales@a.test','salesman')", [w.org]);
  await q(w.db, w.owner, "select add_member($1,'admin@a.test','admin')", [w.org]);
  await q(w.db, w.owner, "select add_member($1,'acct@a.test','accounts')", [w.org]);
}, 120000);

describe("default permission matrix", () => {
  it("owner can do everything", async () => {
    const all = (await q(w.db, w.owner, "select count(*)::int n from permission_catalog"))[0].n;
    expect((await perms(w.owner)).size).toBe(all);
  });
  it("sensitive permissions are withheld from operational roles by default", async () => {
    const sensitive = ["cost.view", "margin.view", "reports.financial", "gst.export", "users.manage", "settings.manage", "audit.view", "payments.reverse"];
    for (const u of [w.billing, w.inventory, salesman]) for (const p of sensitive) expect((await perms(u)).has(p), `${u.slice(0, 4)} ${p}`).toBe(false);
    expect((await perms(manager)).has("users.manage")).toBe(false);
    expect((await perms(manager)).has("margin.view")).toBe(false);
    expect((await perms(manager)).has("cost.view")).toBe(false);
  });
  it("each role gets the permissions its job needs", async () => {
    const has = async (u: string, ...p: string[]) => { const s = await perms(u); return p.every((x) => s.has(x)); };
    expect(await has(w.billing, "sales.bill", "pos.sell", "ledger.view", "payments.record", "sales.return")).toBe(true);
    expect(await has(w.inventory, "stock.receive", "stock.adjust", "stock.transfer", "master.products", "intelligence.view")).toBe(true);
    expect(await has(accountant, "reports.financial", "gst.export", "cost.view", "supplier.pay", "payments.reverse", "audit.view")).toBe(true);
    expect(await has(manager, "sales.override", "stock.adjust", "purchases.approve", "orders.approve", "discount.unlimited")).toBe(true);
    expect(await has(w.auditor, "sales.view", "audit.view", "gst.export")).toBe(true);
    expect([...(await perms(w.auditor))].filter((p) => /\.(bill|sell|record|adjust|receive|return|cancel|void|pay)$/.test(p))).toEqual([]);   // auditor never gets a write permission
    expect([...(await perms(salesman))]).toEqual(["orders.create"]);
  });
});

describe("what each role can actually reach", () => {
  it("warehouse staff: no customer money, no margin, no costs", async () => {
    for (const t of ["invoices", "invoice_items", "customer_ledger", "payments", "customer_balances", "supplier_ledger", "audit_events"]) {
      expect((await q(w.db, w.inventory, `select count(*)::int n from ${t}`))[0].n, t).toBe(0);
    }
    const d = (await q(w.db, w.inventory, "select dashboard_summary($1,null,current_date,current_date) as d", [w.org]))[0].d;
    expect([d.sales, d.collections, d.outstanding, d.estimated_margin, d.inventory_value]).toEqual([null, null, null, null, null]);
    expect(d.expiring_1_count).toBeGreaterThanOrEqual(0);        // operational figures are still shown
    expect(await qErr(w.db, w.inventory, "select * from batch_costs($1,null)", [w.org])).toMatch(/FORBIDDEN/);
    expect(await qErr(w.db, w.inventory, "select purchase_cost from batches", [])).toMatch(/permission denied/i);
  });
  it("counter staff: sees balances to bill safely but not costs or margin", async () => {
    await q(w.db, w.billing, "select finalize_invoice($1,$2,$3::jsonb,$4)", [w.branch, w.retailer, lines(2), key()]);
    const d = (await q(w.db, w.billing, "select dashboard_summary($1,null,current_date,current_date) as d", [w.org]))[0].d;
    expect(Number(d.sales)).toBeGreaterThan(0);
    expect(d.estimated_margin).toBeNull();
    expect(d.inventory_value).toBeNull();
    expect(await qErr(w.db, w.billing, "select cost from invoice_items", [])).toMatch(/permission denied/i);
    expect(await qErr(w.db, w.billing, "select * from gstr1_data($1,'x',current_date,current_date)", [w.org])).toMatch(/FORBIDDEN/);
    expect(await qErr(w.db, w.billing, "select * from sales_register($1,current_date,current_date)", [w.org])).toMatch(/FORBIDDEN/);
  });
  it("accountant: financial reports and costs, but cannot bill or move stock", async () => {
    expect((await q(w.db, accountant, "select * from sales_register($1,current_date,current_date)", [w.org])).length).toBeGreaterThan(0);
    expect((await q(w.db, accountant, "select * from batch_costs($1,null)", [w.org])).length).toBeGreaterThan(0);
    expect(await qErr(w.db, accountant, "select finalize_invoice($1,$2,$3::jsonb,$4)", [w.branch, w.retailer, lines(1), key()])).toMatch(/FORBIDDEN/);
    const d = (await q(w.db, accountant, "select dashboard_summary($1,null,current_date,current_date) as d", [w.org]))[0].d;
    expect(d.estimated_margin).toBeNull();                          // profit is owner-only unless granted
    expect(d.inventory_value).not.toBeNull();
  });
  it("manager runs operations but cannot manage users, see costs or grant roles", async () => {
    expect((await q(w.db, manager, "select finalize_invoice($1,$2,$3::jsonb,$4) as r", [w.branch, w.retailer, lines(1), key()]))[0].r.id).toBeTruthy();
    expect(await qErr(w.db, manager, "select add_member($1,'x@y.test','billing')", [w.org])).toMatch(/FORBIDDEN/);
    expect(await qErr(w.db, manager, "select * from batch_costs($1,null)", [w.org])).toMatch(/FORBIDDEN/);
    const b = (await q(w.db, w.owner, "select id from batches where batch_no='PM1'"))[0].id;
    await q(w.db, manager, "select adjust_stock($1,-1,'write_off','damaged')", [b]);
  });
});

describe("owner control, and nobody can lock the owner out or escalate", () => {
  it("only the owner can edit permissions", async () => {
    for (const u of [admin, manager, w.billing, accountant, w.outsider]) {
      expect(await qErr(w.db, u, "select set_role_permission($1,'billing','cost.view',true)", [w.org])).toMatch(/FORBIDDEN/);
      expect(await qErr(w.db, u, "select set_user_permission($1,$2,'cost.view',true)", [w.org, w.billing])).toMatch(/FORBIDDEN/);
    }
  });
  it("the owner's own access cannot be reduced or replaced", async () => {
    expect(await qErr(w.db, w.owner, "select set_role_permission($1,'owner','sales.bill',false)", [w.org])).toMatch(/OWNER_IMMUTABLE/);
    expect(await qErr(w.db, w.owner, "select set_user_permission($1,$2,'sales.bill',false)", [w.org, w.owner])).toMatch(/OWNER_IMMUTABLE/);
    expect(await qErr(w.db, admin, "select add_member($1,'owner@a.test','auditor')", [w.org])).toMatch(/OWNER_IMMUTABLE|FORBIDDEN/);
    expect(await qErr(w.db, w.owner, "select add_member($1,'owner@a.test','auditor')", [w.org])).toMatch(/OWNER_IMMUTABLE/);
    expect((await perms(w.owner)).has("users.manage")).toBe(true);
  });
  it("a role override takes effect immediately and can be reset to the default", async () => {
    await q(w.db, w.owner, "select set_role_permission($1,'billing','sales.bill',false)", [w.org]);
    expect(await qErr(w.db, w.billing, "select finalize_invoice($1,$2,$3::jsonb,$4)", [w.branch, w.retailer, lines(1), key()])).toMatch(/FORBIDDEN/);
    await q(w.db, w.owner, "select set_role_permission($1,'billing','sales.bill',null)", [w.org]);
    expect((await q(w.db, w.billing, "select finalize_invoice($1,$2,$3::jsonb,$4) as r", [w.branch, w.retailer, lines(1), key()]))[0].r.id).toBeTruthy();
  });
  it("a per-user grant beats the role default, and a per-user denial beats a role grant", async () => {
    await q(w.db, w.owner, "select set_user_permission($1,$2,'cost.view',true)", [w.org, w.billing]);
    expect((await q(w.db, w.billing, "select * from batch_costs($1,null)", [w.org])).length).toBeGreaterThan(0);
    const d = (await q(w.db, w.billing, "select dashboard_summary($1,null,current_date,current_date) as d", [w.org]))[0].d;
    expect(d.inventory_value).not.toBeNull();
    await q(w.db, w.owner, "select set_user_permission($1,$2,'cost.view',null)", [w.org, w.billing]);
    expect(await qErr(w.db, w.billing, "select * from batch_costs($1,null)", [w.org])).toMatch(/FORBIDDEN/);
    await q(w.db, w.owner, "select set_user_permission($1,$2,'payments.record',false)", [w.org, accountant]);
    expect(await qErr(w.db, accountant, "select record_payment($1, 10, 'cash', null, null, $2)", [w.retailer, key()])).toMatch(/FORBIDDEN/);
    await q(w.db, w.owner, "select set_user_permission($1,$2,'payments.record',null)", [w.org, accountant]);
  });
  it("permission changes are audited and only affect their own business", async () => {
    const a = await q(w.db, w.owner, "select count(*)::int n from audit_events where action in ('permission.role','permission.user')");
    expect(a[0].n).toBeGreaterThanOrEqual(4);
    // the outsider owns THEIR org (allowed there) but must never be able to touch someone else's
    expect(await qErr(w.db, w.outsider, "select set_role_permission($1,'billing','cost.view',true)", [w.org])).toMatch(/FORBIDDEN/);
    expect(await q(w.db, w.outsider, "select count(*)::int n from role_permissions where org_id = $1", [w.org]).then((r) => r[0].n)).toBe(0);
    expect(await qErr(w.db, w.owner, "select set_role_permission($1,'billing','not.a.permission',true)", [w.org])).toMatch(/UNKNOWN_PERMISSION/);
  });
});

describe("field salesman is limited to assigned retailers", () => {
  it("sees none until the owner assigns retailers, and never sees financial data", async () => {
    expect(await q(w.db, salesman, "select id from customers")).toHaveLength(0);
    await q(w.db, w.owner, "select set_salesman_assignment($1,$2,$3,true)", [w.org, salesman, w.retailer]);
    const mine = await q(w.db, salesman, "select id, name from customers");
    expect(mine.map((r) => r.id)).toEqual([w.retailer]);
    for (const t of ["invoices", "customer_ledger", "payments", "customer_balances", "audit_events"]) expect((await q(w.db, salesman, `select count(*)::int n from ${t}`))[0].n, t).toBe(0);
    expect(await qErr(w.db, salesman, "select finalize_invoice($1,$2,$3::jsonb,$4)", [w.branch, w.retailer, lines(1), key()])).toMatch(/FORBIDDEN/);
    expect(await qErr(w.db, salesman, "select purchase_cost from batches", [])).toMatch(/permission denied/i);
  });
  it("only user managers can assign, and only to salesmen of the same business", async () => {
    expect(await qErr(w.db, w.billing, "select set_salesman_assignment($1,$2,$3,true)", [w.org, salesman, w.retailerFar])).toMatch(/FORBIDDEN/);
    expect(await qErr(w.db, w.owner, "select set_salesman_assignment($1,$2,$3,true)", [w.org, w.billing, w.retailerFar])).toMatch(/NOT_A_SALESMAN/);
    await q(w.db, w.owner, "select set_salesman_assignment($1,$2,$3,false)", [w.org, salesman, w.retailer]);
    expect(await q(w.db, salesman, "select id from customers")).toHaveLength(0);
  });
});
