import { describe, it, expect, beforeAll } from "vitest";
import { seedWorld, q, qErr, addDays, type World } from "./harness";

let w: World;
let hProduct: string;
let licensed: string;
const lines = (...l: object[]) => JSON.stringify(l);
const bill = (uid: string, customer: string, l: string, idem: string) => q(w.db, uid, "select finalize_invoice($1,$2,$3::jsonb,$4) as r", [w.branch, customer, l, idem]).then((r) => r[0].r);

beforeAll(async () => {
  w = await seedWorld();
  hProduct = (await q(w.db, w.inventory, "insert into products (org_id, brand_name, strength, hsn_code, gst_rate, drug_schedule) values ($1,'Azithra','500mg','3004',12,'H') returning id", [w.org]))[0].id;
  await q(w.db, w.inventory, "update suppliers set drug_license_no='GJ-W-77' where id=$1", [w.supplier]);
  await q(w.db, w.inventory, "select receive_stock($1,'purchase',$2,'SCH-1',current_date,$3::jsonb)", [w.branch, w.supplier,
    JSON.stringify([{ product_id: hProduct, batch_no: "H1", mfg_date: addDays(-60), expiry_date: addDays(400), mrp: 120, ptr: 90, cost: 70, qty: 50 }])]);
  licensed = (await q(w.db, w.billing, "insert into customers (org_id, name, phone, state_code, drug_license_no) values ($1,'Licensed Chemist','9111111111','24','GJ-R-555') returning id", [w.org]))[0].id;
}, 120000);

describe("Schedule H/H1/X guard", () => {
  it("refuses to sell a scheduled drug to a buyer with no drug licence on record", async () => {
    expect(w.retailer).toBeTruthy();   // seeded retailer has no licence
    expect(await qErr(w.db, w.billing, "select finalize_invoice($1,$2,$3::jsonb,'sched-nolic-001')", [w.branch, w.retailer, lines({ product_id: hProduct, qty: 1 })])).toMatch(/BUYER_DRUG_LICENCE_REQUIRED/);
    const n = await q(w.db, w.owner, "select count(*)::int as n from invoices where idempotency_key='sched-nolic-001'");
    expect(n[0].n).toBe(0);
  });

  it("non-scheduled medicines still sell to unlicensed buyers", async () => {
    await q(w.db, w.inventory, "select receive_stock($1,'opening',null,null,null,$2::jsonb)", [w.branch,
      JSON.stringify([{ product_id: w.product, batch_no: "OTC1", expiry_date: addDays(300), mrp: 10, ptr: 8, cost: 5, qty: 20 }])]);
    expect((await bill(w.billing, w.retailer, lines({ product_id: w.product, qty: 2 }), "sched-otc-0001")).id).toBeTruthy();
  });

  it("a licensed buyer can be sold to, and the licence + schedule are snapshotted", async () => {
    const r = await bill(w.billing, licensed, lines({ product_id: hProduct, qty: 5 }), "sched-lic-00001");
    const inv = (await q(w.db, w.owner, "select customer_drug_license from invoices where id=$1", [r.id]))[0];
    expect(inv.customer_drug_license).toBe("GJ-R-555");
    const it = (await q(w.db, w.owner, "select drug_schedule from invoice_items where invoice_id=$1", [r.id]))[0];
    expect(it.drug_schedule).toBe("H");
    // later edits to the retailer do not rewrite history
    await q(w.db, w.billing, "update customers set drug_license_no='CHANGED' where id=$1", [licensed]);
    expect((await q(w.db, w.owner, "select customer_drug_license from invoices where id=$1", [r.id]))[0].customer_drug_license).toBe("GJ-R-555");
  });

  it("rejects an invalid schedule value", async () => {
    expect(await qErr(w.db, w.inventory, "update products set drug_schedule='Z' where id=$1", [hProduct])).toMatch(/check constraint/i);
  });
});

describe("schedule_register", () => {
  it("lists purchases IN and sales OUT with licences, batches and dates; excludes unscheduled items", async () => {
    const rows = await q(w.db, w.auditor, "select * from schedule_register($1, current_date - 1, current_date)", [w.org]);
    expect(rows.map((r) => [r.direction, r.drug_schedule, r.qty])).toEqual(expect.arrayContaining([["IN", "H", 50], ["OUT", "H", 5]]));
    const out = rows.find((r) => r.direction === "OUT")!;
    expect(out).toMatchObject({ party_name: "Licensed Chemist", party_drug_license: "GJ-R-555", batch_no: "H1", status: "final" });
    const inn = rows.find((r) => r.direction === "IN")!;
    expect(inn).toMatchObject({ party_name: "Sun Dist", party_drug_license: "GJ-W-77", document_no: "SCH-1" });
    expect(rows.some((r) => r.product_name.includes("Paracip"))).toBe(false);
  });

  it("shows cancelled sales flagged, and filters by schedule", async () => {
    const r = await bill(w.billing, licensed, lines({ product_id: hProduct, qty: 1 }), "sched-lic-00002");
    await q(w.db, w.owner, "select cancel_invoice($1,'entered by mistake')", [r.id]);
    const rows = await q(w.db, w.owner, "select * from schedule_register($1, current_date, current_date, 'H')", [w.org]);
    expect(rows.filter((x) => x.status === "cancelled")).toHaveLength(1);
    expect(await q(w.db, w.owner, "select * from schedule_register($1, current_date - 1, current_date, 'H1')", [w.org])).toHaveLength(0);
  });

  it("is tenant-isolated", async () => {
    expect(await qErr(w.db, w.outsider, "select * from schedule_register($1, current_date - 30, current_date)", [w.org])).toMatch(/FORBIDDEN/);
  });
});
