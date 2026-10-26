import { describe, it, expect, beforeAll } from "vitest";
import { seedWorld, q, receive, type World } from "./harness";
import { calcRetailBill, calcRetailLine } from "@/lib/gst";

let w: World;
beforeAll(async () => { w = await seedWorld(); await w.db.exec("update organizations set business_type='pharmacy'"); }, 120000);

describe("browser POS preview == server bill", () => {
  const cases = [
    { qty: 1, mrp: "112.00", disc: 0, gst: 12 }, { qty: 3, mrp: "33.33", disc: 7.5, gst: 12 }, { qty: 7, mrp: "18.17", disc: 10, gst: 5 },
    { qty: 11, mrp: "999.99", disc: 0, gst: 18 }, { qty: 2, mrp: "0.99", disc: 0, gst: 12 }, { qty: 5, mrp: "1250.50", disc: 3.33, gst: 28 }, { qty: 9, mrp: "45.45", disc: 10, gst: 0 },
  ];
  for (const c of cases) {
    it(`qty ${c.qty} @ MRP ${c.mrp} -${c.disc}% GST ${c.gst}`, async () => {
      const p = (await q(w.db, w.inventory, "insert into products (org_id, brand_name, hsn_code, gst_rate) values ($1,$2,'3004',$3) returning id", [w.org, `RP-${Math.random()}`, c.gst]))[0].id;
      await receive(w, p, "RP", 300, 1000, 1, Number(c.mrp), 1);
      const client = calcRetailBill([calcRetailLine({ qty: c.qty, mrp: c.mrp, discountPct: c.disc, gstRate: c.gst })]);
      const sale = (await q(w.db, w.owner, "select finalize_retail_sale($1,$2::jsonb,$3::jsonb,$4) as r",
        [w.branch, JSON.stringify([{ product_id: p, qty: c.qty, discount_pct: c.disc }]), JSON.stringify([{ method: "cash", amount: client.grandTotal }]), `rp-${Math.random()}-key`]))[0].r;
      const s = (await q(w.db, w.owner, "select * from invoices where id=$1", [sale.id]))[0];
      expect(Number(s.taxable_total).toFixed(2)).toBe(client.taxable);
      expect(Number(s.cgst_total).toFixed(2)).toBe(client.cgst);
      expect(Number(s.sgst_total).toFixed(2)).toBe(client.sgst);
      expect(Number(s.round_off).toFixed(2)).toBe(client.roundOff);
      expect(Number(s.grand_total).toFixed(2)).toBe(client.grandTotal);
    });
  }
});
