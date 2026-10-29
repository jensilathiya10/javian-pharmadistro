import { describe, it, expect, beforeAll } from "vitest";
import { seedWorld, q, qErr, receive, type World } from "./harness";

let w: World;
let k = 0;
const key = () => `cc-key-${++k}-${Math.random().toString(36).slice(2)}`;
let hProduct: string;
const bill = (u: string, cust: string, qty = 1, prod?: string, date = "current_date", extra = "") =>
  q(w.db, u, `select finalize_invoice($1,$2,$3::jsonb,$4,${date}${extra}) as r`, [w.branch, cust, JSON.stringify([{ product_id: prod ?? w.product, qty }]), key()]).then((r) => r[0].r);
const newCustomer = async (cols: string, vals: unknown[] = []) =>
  (await q(w.db, w.billing, `insert into customers (org_id, name, state_code, ${cols.split("|")[0]}) values ($1, 'C' || substr(md5(random()::text),1,6), '24', ${cols.split("|")[1]}) returning id`, [w.org, ...vals]))[0].id as string;

beforeAll(async () => {
  w = await seedWorld();
  await receive(w, w.product, "CC1", 400, 2000, 100, 150, 70);
  hProduct = (await q(w.db, w.inventory, "insert into products (org_id, brand_name, strength, hsn_code, gst_rate, drug_schedule) values ($1,'Azithra','500mg','3004',12,'H') returning id", [w.org]))[0].id;
  await receive(w, hProduct, "CCH", 400, 200, 100, 150, 70);
}, 120000);

describe("GSTIN and registration status", () => {
  it("validates structure and check digit, normalises, and ties the state to the GSTIN", async () => {
    const good = "27AAPFU0939F1ZV";
    const id = (await q(w.db, w.billing, "insert into customers (org_id, name, state_code, gstin) values ($1,'Reg Co','27',' 27aapfu0939f1zv ') returning id", [w.org]))[0].id;
    const row = (await q(w.db, w.billing, "select gstin, registration_type from customers where id=$1", [id]))[0];
    expect(row).toEqual({ gstin: good, registration_type: "registered" });            // trimmed, upper-cased, and a GSTIN implies registered
    expect(await qErr(w.db, w.billing, "insert into customers (org_id, name, state_code, gstin) values ($1,'Bad','27','27AAPFU0939F1ZW')", [w.org])).toMatch(/GSTIN_INVALID/);   // wrong check digit
    expect(await qErr(w.db, w.billing, "insert into customers (org_id, name, state_code, gstin) values ($1,'Bad2','24',$2)", [w.org, good])).toMatch(/GSTIN_STATE_MISMATCH/);
    expect(await qErr(w.db, w.billing, "insert into customers (org_id, name, state_code, registration_type) values ($1,'NoNum','24','registered')", [w.org])).toMatch(/GSTIN_REQUIRED/);
    expect(await qErr(w.db, w.billing, "insert into customers (org_id, name, state_code, gstin, registration_type) values ($1,'Contra','27',$2,'unregistered')", [w.org, good])).toMatch(/GSTIN_WITH_UNREGISTERED/);
  });
  it("an unregistered retailer needs no GSTIN, and a legacy record stays 'unknown' until someone decides", async () => {
    const u = await newCustomer("registration_type|'unregistered'");
    expect((await q(w.db, w.billing, "select gstin, registration_type from customers where id=$1", [u]))[0]).toEqual({ gstin: null, registration_type: "unregistered" });
    const legacy = await newCustomer("phone|'9000000001'");
    expect((await q(w.db, w.billing, "select registration_type from customers where id=$1", [legacy]))[0].registration_type).toBe("unknown");
  });
});

describe("credit states", () => {
  it("an unset limit is neither zero nor unlimited: it is flagged, and blocked in block mode unless overridden with a reason", async () => {
    const c = await newCustomer("phone|'9000000002'");
    expect((await q(w.db, w.billing, "select credit_policy from customers where id=$1", [c]))[0].credit_policy).toBe("unset");
    expect((await bill(w.billing, c)).credit_notice).toBe("NOT_SET");
    await q(w.db, w.owner, "update organizations set credit_mode = 'block' where id=$1", [w.org]);
    expect(await qErr(w.db, w.billing, "select finalize_invoice($1,$2,$3::jsonb,$4)", [w.branch, c, JSON.stringify([{ product_id: w.product, qty: 1 }]), key()])).toMatch(/CREDIT_LIMIT_NOT_SET/);
    const ok = await bill(w.owner, c, 1, undefined, "current_date", ",true,null,'new retailer, limit being agreed'");
    expect(ok.id).toBeTruthy();
    expect((await q(w.db, w.owner, "select control from credit_overrides where invoice_id=$1", [ok.id]))[0].control).toBe("CREDIT_LIMIT_NOT_SET");
    await q(w.db, w.owner, "update organizations set credit_mode = 'warn' where id=$1", [w.org]);
  });
  it("setting a limit makes the account 'limited'; 'limited' without a limit and 'unlimited' without permission are refused", async () => {
    const c = await newCustomer("credit_limit|1000");
    expect((await q(w.db, w.billing, "select credit_policy from customers where id=$1", [c]))[0].credit_policy).toBe("limited");
    expect(await qErr(w.db, w.billing, "insert into customers (org_id, name, state_code, credit_policy) values ($1,'X','24','limited')", [w.org])).toMatch(/CREDIT_LIMIT_REQUIRED/);
    expect(await qErr(w.db, w.billing, "update customers set credit_policy = 'unlimited' where id=$1", [c])).toMatch(/FORBIDDEN/);
    await q(w.db, w.owner, "update customers set credit_policy = 'unlimited' where id=$1", [c]);
    const st = (await q(w.db, w.billing, "select customer_credit_status($1) as s", [c]))[0].s;
    expect(st).toMatchObject({ policy: "unlimited", limit: null, available: null });
  });
  it("a credit hold blocks new sales; only an authorised override with a reason gets through, and is recorded", async () => {
    const c = await newCustomer("credit_limit|100000");
    await q(w.db, w.billing, "update customers set credit_hold = true, credit_hold_reason = 'cheque bounced' where id=$1", [c]);
    expect(await qErr(w.db, w.billing, "select finalize_invoice($1,$2,$3::jsonb,$4)", [w.branch, c, JSON.stringify([{ product_id: w.product, qty: 1 }]), key()])).toMatch(/CREDIT_HOLD/);
    expect(await qErr(w.db, w.billing, "select finalize_invoice($1,$2,$3::jsonb,$4,current_date,true,null,'please')", [w.branch, c, JSON.stringify([{ product_id: w.product, qty: 1 }]), key()])).toMatch(/CREDIT_HOLD/);   // clerks cannot override
    const ok = await bill(w.owner, c, 1, undefined, "current_date", ",true,null,'cleared cheque seen in bank'");
    const rec = (await q(w.db, w.owner, "select control, reason, approved_by, balance_before from credit_overrides where invoice_id=$1", [ok.id]))[0];
    expect(rec).toMatchObject({ control: "CREDIT_HOLD", approved_by: w.owner });
    expect(await qErr(w.db, w.billing, "update customers set credit_hold = true, credit_hold_reason = '' where id=$1", [c])).toMatch(/REASON_REQUIRED/);
  });
  it("overdue blocking is off until configured, then blocks once an invoice is that many days past due", async () => {
    const c = await newCustomer("credit_limit|100000");
    const inv = await bill(w.billing, c, 2);
    await w.db.exec(`update invoices set invoice_date = current_date - 80 where id = '${inv.id}'`);          // 30-day terms ⇒ 50 days overdue
    expect((await bill(w.billing, c)).id).toBeTruthy();                                                       // setting is off
    await q(w.db, w.owner, "update organizations set overdue_block_days = 30 where id=$1", [w.org]);
    const st = (await q(w.db, w.billing, "select customer_credit_status($1) as s", [c]))[0].s;
    expect(st.overdue_days).toBeGreaterThanOrEqual(50);
    expect(st.would_block).toContain("OVERDUE_BLOCK");
    expect(await qErr(w.db, w.billing, "select finalize_invoice($1,$2,$3::jsonb,$4)", [w.branch, c, JSON.stringify([{ product_id: w.product, qty: 1 }]), key()])).toMatch(/OVERDUE_BLOCK/);
    await q(w.db, w.owner, "update organizations set overdue_block_days = null where id=$1", [w.org]);
  });
  it("two invoices submitted together cannot both fit under one remaining limit (processed one after another here: the test database has a single session, so this shows the ordering rule, not true parallelism)", async () => {
    const c = await newCustomer("credit_limit|1500");
    await q(w.db, w.owner, "update organizations set credit_mode = 'block' where id=$1", [w.org]);
    const attempt = () => q(w.db, w.billing, "select finalize_invoice($1,$2,$3::jsonb,$4) as r", [w.branch, c, JSON.stringify([{ product_id: w.product, qty: 10 }]), key()]);   // ≈ ₹1,120 each
    const res = await Promise.allSettled([attempt(), attempt()]);
    expect(res.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(res.filter((r) => r.status === "rejected")).toHaveLength(1);
    await q(w.db, w.owner, "update organizations set credit_mode = 'warn' where id=$1", [w.org]);
  });
  it("status shows outstanding, available credit and who can see it", async () => {
    const c = await newCustomer("credit_limit|5000");
    await bill(w.billing, c, 10);
    const st = (await q(w.db, w.billing, "select customer_credit_status($1) as s", [c]))[0].s;
    expect(st).toMatchObject({ policy: "limited", limit: 5000, outstanding: 1120, available: 3880 });
    expect(await qErr(w.db, w.inventory, "select customer_credit_status($1)", [c])).toMatch(/FORBIDDEN/);
    expect(await qErr(w.db, w.outsider, "select customer_credit_status($1)", [c])).toMatch(/FORBIDDEN/);
  });
});

describe("expired buyer licence", () => {
  it("exceptions are OFF by default: nobody, not even the owner, can grant one until the owner switches them on", async () => {
    const c = await newCustomer("drug_license_no, drug_license_expiry|'GJ-OFF', current_date - 3");
    expect(await qErr(w.db, w.owner, "select grant_licence_exception($1,'renewal pending, certificate to follow',current_date + 5)", [c])).toMatch(/LICENCE_EXCEPTIONS_DISABLED/);
    expect(await q(w.db, w.owner, "select 1 from licence_exceptions")).toHaveLength(0);
  });
  it("is refused for scheduled drugs; an exception (once enabled) needs permission, a reason and a short end date, is used and audited, and can be revoked", async () => {
    await q(w.db, w.owner, "update organizations set licence_exceptions_enabled = true where id=$1", [w.org]);
    const c = await newCustomer("drug_license_no, drug_license_expiry|'GJ-77', current_date - 10");
    const line = JSON.stringify([{ product_id: hProduct, qty: 1 }]);
    expect(await qErr(w.db, w.billing, "select finalize_invoice($1,$2,$3::jsonb,$4)", [w.branch, c, line, key()])).toMatch(/BUYER_DRUG_LICENCE_EXPIRED/);
    expect(await qErr(w.db, w.billing, "select grant_licence_exception($1,'renewal pending',current_date + 5)", [c])).toMatch(/FORBIDDEN/);
    expect(await qErr(w.db, w.owner, "select grant_licence_exception($1,'ok',current_date + 5)", [c])).toMatch(/REASON_REQUIRED/);
    expect(await qErr(w.db, w.owner, "select grant_licence_exception($1,'renewal pending',current_date + 90)", [c])).toMatch(/EXCEPTION_TOO_LONG/);
    const ex = (await q(w.db, w.owner, "select grant_licence_exception($1,'renewal filed, certificate to follow',current_date + 5) as id", [c]))[0].id;
    const inv = await q(w.db, w.billing, "select finalize_invoice($1,$2,$3::jsonb,$4) as r", [w.branch, c, line, key()]);
    expect(inv[0].r.id).toBeTruthy();
    expect(await q(w.db, w.owner, "select 1 from audit_events where action in ('licence.exception_granted','licence.exception_used')")).toHaveLength(2);
    await q(w.db, w.owner, "select revoke_licence_exception($1)", [ex]);
    expect(await qErr(w.db, w.billing, "select finalize_invoice($1,$2,$3::jsonb,$4)", [w.branch, c, line, key()])).toMatch(/BUYER_DRUG_LICENCE_EXPIRED/);
  });
});

describe("tax classification report", () => {
  it("flags missing HSN and unverified rates; never assigns or changes a rate", async () => {
    await q(w.db, w.inventory, "insert into products (org_id, brand_name, strength, gst_rate) values ($1,'No Hsn Tab','1mg',12)", [w.org]);
    const before = (await q(w.db, w.owner, "select sum(gst_rate) s from products"))[0].s;
    const rows = await q(w.db, w.owner, "select product_name, status from tax_classification_report($1)", [w.org]);
    expect(rows.find((r: any) => r.product_name.startsWith("No Hsn"))?.status).toBe("missing_hsn");
    expect(rows.every((r: any) => r.status !== "verified")).toBe(true);          // nothing is verified until a CA-confirmed dated rate exists
    await q(w.db, w.owner, "select verify_tax_rate(propose_tax_rate($1,'3004',12,current_date - 1,null,'CA letter 2026-10'))", [w.org]);
    const after = await q(w.db, w.owner, "select status from tax_classification_report($1) where product_name like 'Paracip%'", [w.org]);
    expect(after[0].status).toBe("verified");
    expect((await q(w.db, w.owner, "select sum(gst_rate) s from products"))[0].s).toBe(before);
    expect(await qErr(w.db, w.billing, "select * from tax_classification_report($1)", [w.org]).catch((e) => String(e))).toBeTruthy();
    expect(await qErr(w.db, w.outsider, "select * from tax_classification_report($1)", [w.org])).toMatch(/FORBIDDEN/);
  });
});
