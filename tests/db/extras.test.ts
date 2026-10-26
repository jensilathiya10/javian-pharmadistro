import { describe, it, expect, beforeAll } from "vitest";
import { seedWorld, q, qErr, addDays, type World } from "./harness";

let w: World;
beforeAll(async () => { w = await seedWorld(); }, 120000);

describe("manufacturing date snapshot on invoice lines", () => {
  it("copies the batch mfg date onto the invoice item", async () => {
    await q(w.db, w.inventory, "select receive_stock($1,'opening',null,null,null,$2::jsonb)", [w.branch,
      JSON.stringify([{ product_id: w.product, batch_no: "M1", mfg_date: addDays(-100), expiry_date: addDays(500), mrp: 50, ptr: 40, cost: 30, qty: 10 }])]);
    const r = (await q(w.db, w.billing, "select finalize_invoice($1,$2,$3::jsonb,'mfg-key-00001') as r", [w.branch, w.retailer, JSON.stringify([{ product_id: w.product, qty: 2 }])]))[0].r;
    const it = (await q(w.db, w.owner, "select to_char(mfg_date,'YYYY-MM-DD') as m from invoice_items where invoice_id=$1", [r.id]))[0];
    expect(it.m).toBe(addDays(-100));
  });
});

describe("UPI id setting", () => {
  it("admins can set a valid UPI id; invalid ones are rejected; clerks cannot", async () => {
    await q(w.db, w.owner, "update organizations set upi_id='demo@okbank' where id=$1", [w.org]);
    expect((await q(w.db, w.billing, "select upi_id from organizations where id=$1", [w.org]))[0].upi_id).toBe("demo@okbank");
    expect(await qErr(w.db, w.owner, "update organizations set upi_id='not a upi' where id=$1", [w.org])).toMatch(/check constraint/i);
    await q(w.db, w.billing, "update organizations set upi_id='evil@bank' where id=$1", [w.org]);   // no policy match -> silently 0 rows
    expect((await q(w.db, w.owner, "select upi_id from organizations where id=$1", [w.org]))[0].upi_id).toBe("demo@okbank");
  });
});
