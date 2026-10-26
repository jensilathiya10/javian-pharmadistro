import { describe, it, expect, beforeAll } from "vitest";
import { seedWorld, q, qErr, receive, type World } from "./harness";

let w: World;
let k = 0;
const bill = (qty: number, date = "current_date", cust?: string, prod?: string) =>
  q(w.db, w.billing, `select finalize_invoice($1,$2,$3::jsonb,$4,${date}) as r`, [w.branch, cust ?? w.retailer, JSON.stringify([{ product_id: prod ?? w.product, qty }]), `comp-key-${++k}-${Math.random().toString(36).slice(2)}`]).then((r) => r[0].r);

beforeAll(async () => {
  w = await seedWorld();
  await receive(w, w.product, "C1", 400, 500, 100, 150, 70);
}, 120000);

describe("effective-dated GST rates", () => {
  it("falls back to the product rate until a verified rate applies", async () => {
    const inv = await bill(10);
    const it = (await q(w.db, w.owner, "select gst_rate, taxable_value, cgst+sgst+igst as tax from invoice_items where invoice_id=$1", [inv.id]))[0];
    expect(Number(it.gst_rate)).toBe(12);
    expect(Number(it.tax)).toBe(120);                       // 1000 taxable at 12%
  });
  it("only tax.manage holders can propose; a draft rate has no effect", async () => {
    expect(await qErr(w.db, w.billing, "select propose_tax_rate($1,'3004',5,current_date,null,'CA note')", [w.org])).toMatch(/FORBIDDEN/);
    await q(w.db, w.owner, "select propose_tax_rate($1,'3004',5,current_date,null,'Notification ref 123')", [w.org]);
    const inv = await bill(10);
    expect(Number((await q(w.db, w.owner, "select gst_rate from invoice_items where invoice_id=$1", [inv.id]))[0].gst_rate)).toBe(12);
  });
  it("a verified rate applies from its date and never rewrites earlier invoices", async () => {
    const before = await bill(10);
    const id = (await q(w.db, w.owner, "select id from tax_rates where status='draft'"))[0].id;
    await q(w.db, w.owner, "select verify_tax_rate($1)", [id]);
    const after = await bill(10);
    const rate = async (inv: string) => Number((await q(w.db, w.owner, "select gst_rate from invoice_items where invoice_id=$1", [inv]))[0].gst_rate);
    expect(await rate(after.id)).toBe(5);
    expect(await rate(before.id)).toBe(12);                 // history untouched
    const taxSum = (await q(w.db, w.owner, "select gst_rate from invoice_tax_summary where invoice_id=$1", [after.id]))[0];
    expect(Number(taxSum.gst_rate)).toBe(5);
  });
  it("refuses overlapping verified ranges, and withdrawing restores the product rate", async () => {
    const id2 = await q(w.db, w.owner, "select propose_tax_rate($1,'3004',18,current_date + 10,null,'later change') as id", [w.org]).then((r) => r[0].id);
    expect(await qErr(w.db, w.owner, "select verify_tax_rate($1)", [id2])).toMatch(/TAX_RATE_OVERLAP/);
    await q(w.db, w.owner, "select withdraw_tax_rate($1,'wrong')", [(await q(w.db, w.owner, "select id from tax_rates where status='verified'"))[0].id]);
    const inv = await bill(10);
    expect(Number((await q(w.db, w.owner, "select gst_rate from invoice_items where invoice_id=$1", [inv.id]))[0].gst_rate)).toBe(12);
  });
  it("the proposer cannot verify their own entry unless they are the owner", async () => {
    await q(w.db, w.owner, "select set_user_permission($1,$2,'tax.manage',true)", [w.org, w.billing]);
    const id = (await q(w.db, w.billing, "select propose_tax_rate($1,'3005',12,current_date,null,'CA letter') as id", [w.org]))[0].id;
    expect(await qErr(w.db, w.billing, "select verify_tax_rate($1)", [id])).toMatch(/SECOND_PERSON_REQUIRED/);
    await q(w.db, w.owner, "select verify_tax_rate($1)", [id]);
  });
});

describe("drug licence", () => {
  let hProduct: string, shop: string;
  beforeAll(async () => {
    hProduct = (await q(w.db, w.inventory, "insert into products (org_id, brand_name, strength, hsn_code, gst_rate, drug_schedule) values ($1,'Azithra','500mg','3004',12,'H') returning id", [w.org]))[0].id;
    await receive(w, hProduct, "H1", 400, 100, 100, 150, 70);
    shop = (await q(w.db, w.billing, "insert into customers (org_id, name, phone, state_code, drug_license_no, drug_license_expiry) values ($1,'Old Licence Chemist','9222222222','24','GJ-123', current_date - 5) returning id", [w.org]))[0].id;
  });
  it("blocks Schedule drugs for an expired licence but not ordinary drugs", async () => {
    await q(w.db, w.owner, "select withdraw_tax_rate($1,'cleanup')", [(await q(w.db, w.owner, "select id from tax_rates where status='verified'"))[0].id]).catch(() => null);
    expect(await qErr(w.db, w.billing, "select finalize_invoice($1,$2,$3::jsonb,'lic-key-0001')", [w.branch, shop, JSON.stringify([{ product_id: hProduct, qty: 1 }])])).toMatch(/BUYER_DRUG_LICENCE_EXPIRED/);
    await bill(1, "current_date", shop);                    // non-scheduled product is fine
  });
  it("renewing the expiry unblocks it; reviews are an append-only history", async () => {
    await q(w.db, w.billing, "update customers set drug_license_expiry = current_date + 200 where id=$1", [shop]);
    await q(w.db, w.billing, "select finalize_invoice($1,$2,$3::jsonb,'lic-key-0002')", [w.branch, shop, JSON.stringify([{ product_id: hProduct, qty: 1 }])]);
    await q(w.db, w.billing, "select review_customer_license($1,'verified','checked original certificate')", [shop]);
    await q(w.db, w.billing, "select review_customer_license($1,'rejected','photo unclear')", [shop]);
    expect((await q(w.db, w.billing, "select status from customer_license_status where customer_id=$1", [shop]))[0].status).toBe("rejected");
    expect(await q(w.db, w.billing, "select 1 from customer_license_reviews where customer_id=$1", [shop])).toHaveLength(2);
    expect(await qErr(w.db, w.owner, "update customer_license_reviews set status='verified'")).toMatch(/permission denied|append|immutable/i);
    expect(await qErr(w.db, w.inventory, "select review_customer_license($1,'verified','x')", [shop])).toMatch(/FORBIDDEN/);
  });
});

describe("notification centre", () => {
  beforeAll(async () => {
    await receive(w, w.product2, "SOON", 10, 40);           // expires in 10 days
    await q(w.db, w.billing, "insert into customers (org_id, name, phone, state_code, drug_license_no, drug_license_expiry) values ($1,'Soon Expiry Shop','9111111111','24','GJ-1', current_date + 12)", [w.org]);
  });
  const list = (u: string) => q(w.db, u, "select kind, title, body, dedupe_key from notifications where resolved_at is null order by kind, body");
  it("creates one notification per condition, however often it is refreshed", async () => {
    await q(w.db, w.owner, "select refresh_notifications($1)", [w.org]);
    await q(w.db, w.owner, "select refresh_notifications($1)", [w.org]);
    const n = await list(w.owner);
    expect(n.filter((x: any) => x.kind === "expiry" && /SOON/.test(x.body))).toHaveLength(1);
    expect(n.filter((x: any) => x.kind === "licence")).toHaveLength(1);
    expect(new Set(n.map((x: any) => x.dedupe_key)).size).toBe(n.length);
  });
  it("shows each person only what their permissions allow, and nothing to other tenants", async () => {
    expect((await list(w.inventory)).map((x: any) => x.kind)).toContain("expiry");
    expect((await list(w.inventory)).map((x: any) => x.kind)).not.toContain("licence");
    expect((await list(w.billing)).map((x: any) => x.kind)).toContain("licence");
    expect((await list(w.billing)).map((x: any) => x.kind)).not.toContain("expiry");
    expect(await list(w.auditor)).toHaveLength(0);
    expect(await list(w.outsider)).toHaveLength(0);
    expect(await qErr(w.db, w.outsider, "select refresh_notifications($1)", [w.org])).toMatch(/FORBIDDEN/);
  });
  it("previews contain no money", async () => {
    for (const x of await list(w.owner)) expect(`${x.title} ${x.body}`).not.toMatch(/₹|Rs\.?\s?\d|\bINR\b/);
  });
  it("read state is per person, and cleared conditions resolve", async () => {
    await q(w.db, w.inventory, "select mark_notifications_read($1, null)", [w.org]);
    expect(await q(w.db, w.inventory, "select 1 from notification_reads")).not.toHaveLength(0);
    expect(await q(w.db, w.owner, "select 1 from notification_reads")).toHaveLength(0);
    const soon = (await q(w.db, w.owner, "select id from batches where batch_no = 'SOON'"))[0].id;
    await q(w.db, w.inventory, "select adjust_stock($1, -40, 'write_off', 'expired stock destroyed')", [soon]);
    await q(w.db, w.owner, "select refresh_notifications($1)", [w.org]);
    expect((await list(w.owner)).some((x: any) => /SOON/.test(x.body))).toBe(false);
  });
  it("users cannot write notifications directly", async () => {
    expect(await qErr(w.db, w.owner, "insert into notifications (org_id, perm, kind, title, dedupe_key) values ($1,'stock.adjust','x','x','x')", [w.org])).toMatch(/permission denied|row-level/i);
  });
});

describe("stock ledger reconciliation", () => {
  it("cached balances match the ledger after receipts, sales, returns and transfers; tampering is detected", async () => {
    await bill(3);
    expect(await q(w.db, w.inventory, "select * from stock_discrepancies($1)", [w.org])).toEqual([]);
    expect(await qErr(w.db, w.billing, "select * from stock_discrepancies($1)", [w.org])).toMatch(/FORBIDDEN/);
    await w.db.exec("update batches set qty_available = qty_available + 7 where batch_no = 'C1'");   // bypasses the ledger, as a bug or manual edit would
    const d = await q(w.db, w.inventory, "select batch_no, difference from stock_discrepancies($1)", [w.org]);
    expect(d).toEqual([{ batch_no: "C1", difference: 7 }]);
    expect(await q(w.db, w.outsider, "select * from stock_discrepancies($1)", [w.org]).catch(() => "blocked")).toBe("blocked");
  });
});

describe("more alerts", () => {
  it("an overdue customer produces one alert without money in it, which clears when paid", async () => {
    const inv = await bill(5);
    await w.db.exec(`update invoices set invoice_date = current_date - 90 where id = '${inv.id}'`);        // simulate time passing (test superuser only)
    await q(w.db, w.owner, "select refresh_notifications($1)", [w.org]);
    const n = await q(w.db, w.billing, "select body from notifications where kind = 'overdue' and resolved_at is null");
    expect(n.length).toBeGreaterThan(0);
    expect(n.map((x: any) => x.body).join("|")).not.toMatch(/₹|\d{3,}\.\d\d/);
    expect(await q(w.db, w.inventory, "select 1 from notifications where kind = 'overdue'")).toHaveLength(0);   // no collections permission
  });
  it("a ledger mismatch raises an alert at most once an hour and clears once repaired", async () => {
    await w.db.exec("update batches set qty_available = qty_available - 7 where batch_no = 'C1'");   // undo the deliberate tampering of the reconciliation test above
    await w.db.exec("update batches set qty_available = qty_available + 2 where batch_no = 'C1'");
    await w.db.exec("update notification_state set last_recon_at = now() - interval '2 hours'");
    await q(w.db, w.owner, "select refresh_notifications($1)", [w.org]);
    expect(await q(w.db, w.inventory, "select 1 from notifications where kind = 'stock_mismatch' and resolved_at is null")).toHaveLength(1);
    await w.db.exec("update batches set qty_available = qty_available - 2 where batch_no = 'C1'");
    await q(w.db, w.owner, "select refresh_notifications($1)", [w.org]);                       // within the hour: not re-checked, alert stays
    expect(await q(w.db, w.inventory, "select 1 from notifications where kind = 'stock_mismatch' and resolved_at is null")).toHaveLength(1);
    await w.db.exec("update notification_state set last_recon_at = now() - interval '2 hours'");
    await q(w.db, w.owner, "select refresh_notifications($1)", [w.org]);
    expect(await q(w.db, w.inventory, "select 1 from notifications where kind = 'stock_mismatch' and resolved_at is null")).toHaveLength(0);
  });
});

describe("denied-attempt trail", () => {
  it("members can report a refusal; it is sanitised, rate-limited, tenant-bound and visible to auditors only", async () => {
    await q(w.db, w.billing, "select log_access_denied($1, 'FORBIDDEN <script>', '/settings?tab=x')", [w.org]);
    const row = (await q(w.db, w.owner, "select changes from audit_events where action = 'access.denied'"))[0].changes;
    expect(row).toMatchObject({ code: "FORBIDDEN script", screen: "/settings?tab=x", source: "client" });
    for (let i = 0; i < 30; i++) await q(w.db, w.billing, "select log_access_denied($1, 'FORBIDDEN', '/x')", [w.org]);
    expect((await q(w.db, w.owner, "select count(*)::int n from audit_events where action = 'access.denied'"))[0].n).toBe(20);
    await q(w.db, w.outsider, "select log_access_denied($1, 'FORBIDDEN', '/x')", [w.org]);        // not a member: ignored
    expect((await q(w.db, w.owner, "select count(*)::int n from audit_events where action = 'access.denied'"))[0].n).toBe(20);
    expect(await q(w.db, w.billing, "select 1 from audit_events")).toHaveLength(0);
  });
});
