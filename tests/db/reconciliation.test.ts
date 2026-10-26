import { describe, it, expect, beforeAll } from "vitest";
import { seedWorld, q, qErr, receive, type World } from "./harness";

let w: World;
let k = 0;
const key = () => `recon-key-${++k}-${Math.random().toString(36).slice(2)}`;
let inv: { id: string; invoice_no: string };

beforeAll(async () => {
  w = await seedWorld();
  await receive(w, w.product, "R1", 400, 500, 100, 150, 70);
  await q(w.db, w.owner, "select add_member($1,'acct-r@a.test','accounts')", [w.org]).catch(() => null);
  inv = (await q(w.db, w.billing, "select finalize_invoice($1,$2,$3::jsonb,$4) as r", [w.branch, w.retailer, JSON.stringify([{ product_id: w.product, qty: 10 }, { product_id: w.product, qty: 2 }]), key()]))[0].r;
  await q(w.db, w.billing, "select record_payment($1, 400, 'cash', null, null, $2)", [w.retailer, key()]);
}, 120000);

const diffs = (u = w.owner) => q(w.db, u, "select check_code, label, expected, actual, difference, resolution from financial_discrepancies($1)", [w.org]);

describe("financial reconciliation", () => {
  it("is clean after ordinary billing, payment, credit note and cancellation", async () => {
    const items = await q(w.db, w.owner, "select id from invoice_items where invoice_id = $1 limit 1", [inv.id]);
    await q(w.db, w.owner, "select create_sales_return($1,$2::jsonb,'damaged',$3)", [inv.id, JSON.stringify([{ invoice_item_id: items[0].id, qty: 1, restock: true }]), key()]);
    expect(await q(w.db, w.owner, "select 1 from sales_returns")).toHaveLength(1);
    const other = (await q(w.db, w.billing, "select finalize_invoice($1,$2,$3::jsonb,$4) as r", [w.branch, w.retailer, JSON.stringify([{ product_id: w.product, qty: 3 }]), key()]))[0].r;
    await q(w.db, w.owner, "select cancel_invoice($1,'entered twice')", [other.id]);
    expect(await diffs()).toEqual([]);
  });

  it("reports expected vs actual for a disagreement and never changes anything itself", async () => {
    await w.db.exec(`update invoices set paid_amount = paid_amount + 10 where id = '${inv.id}'`);
    const d = await diffs();
    const paid = d.find((x: any) => x.check_code === "invoice_paid");
    expect(paid).toMatchObject({ label: inv.invoice_no });
    expect(Number(paid.difference)).toBe(10);
    expect(Number(paid.actual) - Number(paid.expected)).toBe(10);
    const before = (await q(w.db, w.owner, "select paid_amount from invoices where id = $1", [inv.id]))[0].paid_amount;
    await diffs();
    expect((await q(w.db, w.owner, "select paid_amount from invoices where id = $1", [inv.id]))[0].paid_amount).toBe(before);
  });

  it("only authorised people can read the report", async () => {
    for (const u of [w.billing, w.inventory, w.outsider]) expect(await qErr(w.db, u, "select * from financial_discrepancies($1)", [w.org])).toMatch(/FORBIDDEN/);
  });

  it("resolution needs permission and a real explanation, is recorded, and reopens if the difference changes", async () => {
    expect(await qErr(w.db, w.billing, "select resolve_discrepancy($1,'invoice_paid',$2,'manual fix noted')", [w.org, inv.id])).toMatch(/FORBIDDEN/);
    expect(await qErr(w.db, w.owner, "select resolve_discrepancy($1,'invoice_paid',$2,'ok')", [w.org, inv.id])).toMatch(/REASON_REQUIRED/);
    expect(await qErr(w.db, w.owner, "select resolve_discrepancy($1,'invoice_paid',$2,'a long enough note')", [w.org, w.product])).toMatch(/NO_DIFFERENCE/);
    await q(w.db, w.owner, "select resolve_discrepancy($1,'invoice_paid',$2,'Rs 10 cash handed over, entered on paper receipt 114')", [w.org, inv.id]);
    const row = (await diffs()).find((x: any) => x.check_code === "invoice_paid");
    expect(row.resolution).toMatch(/receipt 114/);
    expect(await q(w.db, w.owner, "select 1 from audit_events where action = 'recon.resolve'")).toHaveLength(1);
    expect(await qErr(w.db, w.owner, "delete from reconciliation_resolutions")).toMatch(/permission denied|append|immutable/i);
    await w.db.exec(`update invoices set paid_amount = paid_amount + 5 where id = '${inv.id}'`);               // changes again → no longer covered by the old explanation
    expect((await diffs()).find((x: any) => x.check_code === "invoice_paid").resolution).toBeNull();
  });

  it("daily run is stored and unresolved items raise one notification for finance users", async () => {
    await w.db.exec("insert into notification_state (org_id, last_recon_at) values ('" + w.org + "', now() - interval '2 hours') on conflict (org_id) do update set last_recon_at = now() - interval '2 hours'");
    await q(w.db, w.owner, "select refresh_notifications($1)", [w.org]);
    const run = (await q(w.db, w.owner, "select differences, unresolved from reconciliation_runs"))[0];
    expect(run.unresolved).toBeGreaterThan(0);
    const n = await q(w.db, w.owner, "select body from notifications where kind = 'finance_mismatch' and resolved_at is null");
    expect(n).toHaveLength(1);
    expect(n[0].body).not.toMatch(/₹|\d+\.\d\d/);
    expect(await q(w.db, w.inventory, "select 1 from notifications where kind = 'finance_mismatch'")).toHaveLength(0);
  });
});

describe("pilot metrics and events", () => {
  it("stores only whitelisted, sanitised codes; ignores outsiders; caps volume", async () => {
    await q(w.db, w.billing, "select log_app_event($1,'billing_time',true,4200,null,'abc-123')", [w.org]);
    await q(w.db, w.billing, "select log_app_event($1,'billing_time',true,9000,null,'abc-124')", [w.org]);
    await q(w.db, w.billing, "select log_app_event($1,'billing_error',false,null,'STOCK <b>SHORT</b>','abc-125')", [w.org]);
    await q(w.db, w.billing, "select log_app_event($1,'hacker_kind',true,1,null,null)", [w.org]);
    await q(w.db, w.outsider, "select log_app_event($1,'billing_time',true,1,null,null)", [w.org]);
    const rows = await q(w.db, w.owner, "select kind, code from app_events order by created_at");
    expect(rows).toHaveLength(3);
    expect(rows[2].code).toBe("STOCK bSHORTb");
    for (let i = 0; i < 320; i++) await q(w.db, w.billing, "select log_app_event($1,'client_error',false,null,'X',null)", [w.org]);
    expect((await q(w.db, w.owner, "select count(*)::int n from app_events"))[0].n).toBe(300);
  });
  it("summarises the period for authorised users only", async () => {
    const m = (await q(w.db, w.owner, "select pilot_metrics($1, current_date - 1, current_date) as m", [w.org]))[0].m;
    expect(m.invoices_final).toBeGreaterThan(0);
    expect(m.billing_timed).toBe(2);
    expect(m.billing_ms_p50).toBeGreaterThanOrEqual(4200);
    expect(m.billing_failures).toBe(1);
    expect(m.reconciliation.unresolved).toBeGreaterThan(0);
    expect(await qErr(w.db, w.billing, "select pilot_metrics($1, current_date, current_date)", [w.org])).toMatch(/FORBIDDEN/);
    expect(await q(w.db, w.billing, "select 1 from app_events")).toHaveLength(0);
  });
});

describe("setup checklist", () => {
  it("reflects the real state and is for settings managers only", async () => {
    const steps = (await q(w.db, w.owner, "select onboarding_status($1) as s", [w.org]))[0].s as { key: string; done: boolean }[];
    const by = Object.fromEntries(steps.map((s) => [s.key, s.done]));
    expect(by).toMatchObject({ branches: true, products: true, stock: true, customers: true, first_invoice: true, tax: false, recon: false, demo_accounts: false });   // the test users are @a.test, which the checklist treats as demo accounts
    expect(await qErr(w.db, w.billing, "select onboarding_status($1)", [w.org])).toMatch(/FORBIDDEN/);
  });
});

describe("medicine identity", () => {
  it("allows the same name from different manufacturers, blocks case/spacing duplicates", async () => {
    const add = (name: string, mfr: string | null) => q(w.db, w.inventory, "insert into products (org_id, brand_name, strength, pack_size, manufacturer, gst_rate) values ($1,$2,'500mg','10 tabs',$3,12)", [w.org, name, mfr]);
    await add("Dolo", "Micro Labs");
    await add("Dolo", "Other Pharma");
    expect(await qErr(w.db, w.inventory, "insert into products (org_id, brand_name, strength, pack_size, manufacturer, gst_rate) values ($1,' DOLO ','500MG','10 TABS','micro labs',12)", [w.org])).toMatch(/duplicate|unique/i);
  });
});
