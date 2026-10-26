import { describe, it, expect, beforeAll } from "vitest";
import { seedWorld, q, qErr, receive, createUser, type World } from "./harness";

let w: World;
let k = 0;
const key = () => `portal-key-${++k}-${Math.random().toString(36).slice(2)}`;
let shop: string, rival: string;          // two retailers of the same distributor
let shopUser: string, rivalUser: string;  // their portal logins
let shopInvoice: string, rivalInvoice: string;
let code: string;

beforeAll(async () => {
  w = await seedWorld();
  await receive(w, w.product, "P1", 400, 500, 100, 150, 70);
  shop = w.retailer;
  rival = (await q(w.db, w.billing, "insert into customers (org_id, name, phone, state_code, credit_days) values ($1,'Rival Chemist','9333333333','24',30) returning id", [w.org]))[0].id;
  const bill = async (c: string, qty: number, idem: string) =>
    (await q(w.db, w.billing, "select finalize_invoice($1,$2,$3::jsonb,$4) as r", [w.branch, c, JSON.stringify([{ product_id: w.product, qty }]), idem]))[0].r;
  shopInvoice = (await bill(shop, 10, "portal-inv-0001")).id;
  rivalInvoice = (await bill(rival, 5, "portal-inv-0002")).id;
  shopUser = await createUser(w.db, "shop@retailer.test");
  rivalUser = await createUser(w.db, "rival@retailer.test");
}, 120000);

describe("invites", () => {
  it("only staff who handle retailers can create an invite; the code is not stored in clear", async () => {
    for (const u of [w.inventory, w.auditor, w.outsider, shopUser]) {
      expect(await qErr(w.db, u, "select create_portal_invite($1)", [shop])).toMatch(/FORBIDDEN/);
    }
    const r = (await q(w.db, w.billing, "select create_portal_invite($1) as r", [shop]))[0].r;
    code = r.code;
    expect(code).toMatch(/^JV-[0-9A-F]{5}-[0-9A-F]{5}$/);
    const stored = await q(w.db, w.owner, "select code_hash from portal_invites");
    expect(stored[0].code_hash).not.toContain(code);
    expect(stored[0].code_hash).toHaveLength(64);
  });

  it("a retailer redeems a code once; wrong, reused and expired codes give the same generic error", async () => {
    expect(await qErr(w.db, shopUser, "select redeem_portal_invite('JV-00000-00000')")).toMatch(/INVALID_INVITE/);
    const ok = (await q(w.db, shopUser, "select redeem_portal_invite($1) as r", [code.toLowerCase()]))[0].r;   // case-insensitive
    expect(ok).toMatchObject({ business: "Alpha Pharma", customer: "City Medical" });
    expect(await qErr(w.db, rivalUser, "select redeem_portal_invite($1)", [code])).toMatch(/INVALID_INVITE/);
    const old = (await q(w.db, w.owner, "select create_portal_invite($1) as r", [rival]))[0].r.code;
    await w.db.exec("update portal_invites set expires_at = now() - interval '1 minute'");
    expect(await qErr(w.db, rivalUser, "select redeem_portal_invite($1)", [old])).toMatch(/INVALID_INVITE/);
    const fresh = (await q(w.db, w.owner, "select create_portal_invite($1) as r", [rival]))[0].r.code;
    await q(w.db, rivalUser, "select redeem_portal_invite($1)", [fresh]);
  });
});

describe("what a retailer can see", () => {
  it("home screen shows their own balance, limit and overdue, nothing else", async () => {
    const me = (await q(w.db, shopUser, "select portal_me() as m"))[0].m;
    expect(me).toHaveLength(1);
    expect(me[0]).toMatchObject({ customer_name: "City Medical", org_name: "Alpha Pharma", balance: 1120 });
    const ledger = (await q(w.db, w.owner, "select customer_balance($1) as b", [shop]))[0].b;
    expect(Number(ledger)).toBe(me[0].balance);
  });

  it("lists only their invoices and refuses another retailer's customer id or invoice id", async () => {
    const mine = await q(w.db, shopUser, "select * from portal_invoices($1)", [shop]);
    expect(mine).toHaveLength(1);
    expect(Number(mine[0].due)).toBe(1120);
    expect(await qErr(w.db, shopUser, "select * from portal_invoices($1)", [rival])).toMatch(/FORBIDDEN/);
    expect(await qErr(w.db, shopUser, "select portal_invoice($1)", [rivalInvoice])).toMatch(/FORBIDDEN/);
    expect(await qErr(w.db, shopUser, "select portal_statement($1, current_date - 30, current_date)", [rival])).toMatch(/FORBIDDEN/);
    expect(await qErr(w.db, shopUser, "select portal_payments($1)", [rival])).toMatch(/FORBIDDEN/);
  });

  it("the invoice bundle contains what is needed for a PDF and never the distributor's cost", async () => {
    const b = (await q(w.db, shopUser, "select portal_invoice($1) as b", [shopInvoice]))[0].b;
    expect(b.invoice.invoice_no).toMatch(/^MAIN\//);
    expect(b.items).toHaveLength(1);
    expect(b.items[0]).toMatchObject({ qty: 10, product_name: expect.any(String) });
    const json = JSON.stringify(b);
    expect(json).not.toMatch(/"cost"|created_by|idempotency|notes/);
    expect(b.org.name).toBe("Alpha Pharma");
  });

  it("a retailer's statement matches the ledger", async () => {
    const s = (await q(w.db, shopUser, "select portal_statement($1, current_date - 30, current_date) as s", [shop]))[0].s;
    expect(Number(s.closing_balance)).toBe(1120);
    expect(s.entries.map((e: any) => e.type)).toEqual(["invoice"]);
  });

  it("has no access at all to staff tables, other tenants, or staff actions", async () => {
    for (const t of ["products", "batches", "customers", "invoices", "invoice_items", "customer_ledger", "payments", "stock_movements", "suppliers", "audit_events",
                     "organizations", "memberships", "supplier_ledger", "portal_links", "portal_invites", "payment_claims", "retail_sale_details"]) {
      expect(await q(w.db, shopUser, `select count(*)::int as n from ${t}`).then((r) => r[0].n), t).toBe(0);
    }
    const lines = JSON.stringify([{ product_id: w.product, qty: 1 }]);
    expect(await qErr(w.db, shopUser, "select finalize_invoice($1,$2,$3::jsonb,'portal-evil-0001')", [w.branch, shop, lines])).toMatch(/FORBIDDEN/);
    expect(await qErr(w.db, shopUser, "select record_payment($1, 10, 'cash', null, null, 'portal-evil-0002')", [shop])).toMatch(/FORBIDDEN/);
    expect(await qErr(w.db, shopUser, "select * from dashboard_summary($1, null, current_date, current_date)", [w.org])).toMatch(/FORBIDDEN/);
    expect(await qErr(w.db, shopUser, "select * from search_products($1,$2,'para')", [w.org, w.branch]).catch((e) => String(e))).toBeTruthy();
    expect(await qErr(w.db, shopUser, "select _portal_customers()")).toMatch(/permission denied/i);
    expect(await qErr(w.db, shopUser, "select _walkin_customer($1)", [w.org])).toMatch(/permission denied/i);
  });

  it("search_products returns nothing to a retailer (no stock leak)", async () => {
    expect(await q(w.db, shopUser, "select * from search_products($1,$2,'para')", [w.org, w.branch])).toHaveLength(0);
  });
});

describe("payment claims", () => {
  let claim: string;
  it("a retailer can report a payment; it changes no balance until staff confirm", async () => {
    const r = (await q(w.db, shopUser, "select portal_claim_payment($1, 1000, 'upi', 'UTR12345', current_date, $2) as r", [shop, key()]))[0].r;
    claim = r.id;
    const bal = (await q(w.db, w.owner, "select customer_balance($1) as b", [shop]))[0].b;
    expect(Number(bal)).toBe(1120);
    const pc = await q(w.db, shopUser, "select portal_payments($1) as p", [shop]);
    expect(pc[0].p.claims[0]).toMatchObject({ status: "pending", amount: 1000 });
  });
  it("is idempotent and validated", async () => {
    const idem = key();
    const a = (await q(w.db, shopUser, "select portal_claim_payment($1, 50, 'cash', null, current_date, $2) as r", [shop, idem]))[0].r;
    const b = (await q(w.db, shopUser, "select portal_claim_payment($1, 50, 'cash', null, current_date, $2) as r", [shop, idem]))[0].r;
    expect(b.id).toBe(a.id);
    for (const [amt, method, date] of [[0, "cash", "current_date"], [10.555, "cash", "current_date"], [10, "bitcoin", "current_date"], [10, "cash", "current_date + 1"], [10, "cash", "current_date - 200"]]) {
      expect(await qErr(w.db, shopUser, `select portal_claim_payment($1, ${amt}, '${method}', null, ${date}, $2)`, [shop, key()])).toMatch(/INVALID_/);
    }
    expect(await qErr(w.db, shopUser, "select portal_claim_payment($1, 10, 'cash', null, current_date, $2)", [rival, key()])).toMatch(/FORBIDDEN/);
  });
  it("staff see claims; only owner/admin/accounts can confirm, which records a real payment once", async () => {
    expect((await q(w.db, w.billing, "select count(*)::int n from payment_claims where status='pending'"))[0].n).toBe(2);
    expect(await qErr(w.db, shopUser, "select confirm_payment_claim($1)", [claim])).toMatch(/FORBIDDEN/);
    expect(await qErr(w.db, w.billing, "select confirm_payment_claim($1)", [claim])).toMatch(/FORBIDDEN/);
    await q(w.db, w.owner, "select confirm_payment_claim($1)", [claim]);
    const bal = (await q(w.db, w.owner, "select customer_balance($1) as b", [shop]))[0].b;
    expect(Number(bal)).toBe(120);
    expect(await qErr(w.db, w.owner, "select confirm_payment_claim($1)", [claim])).toMatch(/CLAIM_ALREADY_REVIEWED/);
    const st = (await q(w.db, shopUser, "select portal_payments($1) as p", [shop]))[0].p;
    expect(st.claims.find((c: any) => c.id === claim).status).toBe("confirmed");
    expect(st.payments[0]).toMatchObject({ amount: 1000, method: "upi", status: "received" });
    expect(Number((await q(w.db, shopUser, "select portal_me() as m"))[0].m[0].balance)).toBe(120);
  });
  it("staff can reject with a reason, and the retailer sees it", async () => {
    const pending = (await q(w.db, w.owner, "select id from payment_claims where status='pending' limit 1"))[0].id;
    expect(await qErr(w.db, w.owner, "select reject_payment_claim($1,'')", [pending])).toMatch(/REASON_REQUIRED/);
    await q(w.db, w.owner, "select reject_payment_claim($1,'not received in bank')", [pending]);
    const st = (await q(w.db, shopUser, "select portal_payments($1) as p", [shop]))[0].p;
    expect(st.claims.find((c: any) => c.id === pending)).toMatchObject({ status: "rejected", note: "not received in bank" });
  });
});

describe("revoking access", () => {
  it("staff can revoke a link and the retailer immediately loses everything", async () => {
    const link = (await q(w.db, w.owner, "select id from portal_links where user_id=$1", [shopUser]))[0].id;
    await q(w.db, w.owner, "select revoke_portal_access($1)", [link]);
    expect((await q(w.db, shopUser, "select portal_me() as m"))[0].m).toEqual([]);
    expect(await qErr(w.db, shopUser, "select * from portal_invoices($1)", [shop])).toMatch(/FORBIDDEN/);
    expect(await qErr(w.db, w.inventory, "select revoke_portal_access($1)", [link])).toMatch(/FORBIDDEN/);
  });
  it("the other retailer is unaffected, and cross-tenant staff cannot touch these records", async () => {
    expect((await q(w.db, rivalUser, "select portal_me() as m"))[0].m).toHaveLength(1);
    expect(await qErr(w.db, w.outsider, "select create_portal_invite($1)", [rival])).toMatch(/FORBIDDEN/);
    expect(await q(w.db, w.outsider, "select * from payment_claims")).toHaveLength(0);
  });
});
