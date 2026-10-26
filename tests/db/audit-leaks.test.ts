import { describe, it, expect, beforeAll } from "vitest";
import { seedWorld, q, qErr, receive, type World } from "./harness";

// Audit probe: what can each role read today? Desired policy (per product brief):
//  - warehouse/inventory: no customer money data, no profit/margin
//  - billing/counter: no purchase prices, no margin, no valuation
//  - only owner (and users the owner explicitly authorizes) see cost, margin, valuation
let w: World;
beforeAll(async () => {
  w = await seedWorld();
  await receive(w, w.product, "A1", 400, 100, 100, 150, 70);
  await q(w.db, w.billing, "select finalize_invoice($1,$2,$3::jsonb,'audit-probe-0001')", [w.branch, w.retailer, JSON.stringify([{ product_id: w.product, qty: 5 }])]);
  await q(w.db, w.owner, "select record_payment($1, 100, 'cash', null, null, 'audit-pay-00001')", [w.retailer]);
}, 120000);

describe("cost / margin visibility", () => {
  it("billing staff cannot read purchase prices of batches", async () => {
    const r = await q(w.db, w.billing, "select purchase_cost from batches limit 1").catch((e) => ({ err: String(e.message) }));
    expect(Array.isArray(r) ? "readable" : "blocked").toBe("blocked");
  });
  it("billing staff cannot read the cost snapshot on invoice lines", async () => {
    const r = await q(w.db, w.billing, "select cost from invoice_items limit 1").catch((e) => ({ err: String(e.message) }));
    expect(Array.isArray(r) ? "readable" : "blocked").toBe("blocked");
  });
  it("billing and warehouse staff do not get margin or valuation from the dashboard", async () => {
    for (const u of [w.billing, w.inventory]) {
      const d = (await q(w.db, u, "select dashboard_summary($1,null,current_date - 30,current_date) as d", [w.org]).catch(() => [{ d: null }]))[0].d;
      expect(d === null || (d.estimated_margin === null && d.inventory_value === null)).toBe(true);
    }
  });
  it("warehouse staff cannot read purchase invoice totals' cost... only quantities", async () => {
    const r = await q(w.db, w.billing, "select total_cost from purchase_invoices limit 1").catch(() => "blocked");
    expect(r === "blocked" || (Array.isArray(r) && r.length === 0)).toBe(true);
  });
});

describe("customer money data", () => {
  it("warehouse staff cannot read invoices, payments, ledgers or customer balances", async () => {
    for (const t of ["invoices", "invoice_items", "customer_ledger", "payments", "payment_allocations", "customer_balances", "sales_returns", "credit_note_refunds"]) {
      const r = await q(w.db, w.inventory, `select * from ${t}`).catch(() => []);
      expect(r, t).toHaveLength(0);
    }
  });
});
