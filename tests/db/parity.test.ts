import { describe, it, expect, beforeAll } from "vitest";
import { seedWorld, q, receive, type World } from "./harness";
import { calcInvoice, calcLine, supplyType } from "@/lib/gst";

// The browser previews totals with src/lib/gst.ts; the database is authoritative. They must agree to the paisa.
let w: World;
beforeAll(async () => {
  w = await seedWorld();
}, 120000);

describe("client preview == server result", () => {
  const cases = [
    { qty: 7, ptr: "33.33", disc: 7.5, gst: 12 },
    { qty: 13, ptr: "18.17", disc: 0, gst: 5 },
    { qty: 1, ptr: "0.01", disc: 0, gst: 12 },
    { qty: 99, ptr: "1234.56", disc: 12.5, gst: 18 },
    { qty: 3, ptr: "999.99", disc: 33.33, gst: 28 },
  ];
  for (const c of cases) {
    for (const customer of ["retailer", "retailerFar"] as const) {
      it(`qty ${c.qty} @ ${c.ptr} -${c.disc}% GST ${c.gst} (${customer})`, async () => {
        const p = (await q(w.db, w.inventory, `insert into products (org_id, brand_name, hsn_code, gst_rate) values ($1,$2,'3004',$3) returning id`,
          [w.org, `P-${Math.random()}`, c.gst]))[0].id;
        await receive(w, p, "PAR", 300, 1000, Number(c.ptr));
        const cust = w[customer];
        const state = (await q(w.db, w.owner, "select state_code from customers where id=$1", [cust]))[0].state_code;
        const r = (await q(w.db, w.billing, "select finalize_invoice($1,$2,$3::jsonb,$4) as r",
          [w.branch, cust, JSON.stringify([{ product_id: p, qty: c.qty, discount_pct: c.disc }]), `parity-${Math.random()}`]))[0].r;
        const server = (await q(w.db, w.owner, "select * from invoices where id=$1", [r.id]))[0];
        const client = calcInvoice([calcLine({ qty: c.qty, ptr: c.ptr, discountPct: c.disc, gstRate: c.gst }, supplyType("24", state))]);
        expect(Number(server.taxable_total).toFixed(2)).toBe(client.taxable);
        expect(Number(server.cgst_total).toFixed(2)).toBe(client.cgst);
        expect(Number(server.sgst_total).toFixed(2)).toBe(client.sgst);
        expect(Number(server.igst_total).toFixed(2)).toBe(client.igst);
        expect(Number(server.round_off).toFixed(2)).toBe(client.roundOff);
        expect(Number(server.grand_total).toFixed(2)).toBe(client.grandTotal);
      });
    }
  }
});
