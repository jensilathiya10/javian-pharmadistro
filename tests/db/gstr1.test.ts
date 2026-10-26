import { describe, it, expect, beforeAll } from "vitest";
import { seedWorld, q, qErr, receive, type World } from "./harness";
import { buildGstr1, type Gstr1Data } from "@/lib/gstr1";

let w: World;
let registered: string;
const GSTIN = "24ABCDE1234F1Z5";
const lines = (...l: object[]) => JSON.stringify(l);
const bill = async (customer: string, l: string, key: string) =>
  (await q(w.db, w.billing, "select finalize_invoice($1,$2,$3::jsonb,$4) as r", [w.branch, customer, l, key]))[0].r;
const month = new Date().toISOString().slice(0, 7);
const first = `${month}-01`;
const last = new Date(new Date(`${month}-01`).getFullYear(), new Date(`${month}-01`).getMonth() + 1, 0);
const to = `${last.getFullYear()}-${String(last.getMonth() + 1).padStart(2, "0")}-${String(last.getDate()).padStart(2, "0")}`;
const data = async (uid = w.owner, org = w.org, gstin = GSTIN) => (await q(w.db, uid, "select gstr1_data($1,$2,$3,$4) as d", [org, gstin, first, to]))[0].d as Gstr1Data;

beforeAll(async () => {
  w = await seedWorld();
  await receive(w, w.product, "G1", 400, 1000, 100);
  await receive(w, w.product2, "G2", 400, 1000, 40);
  registered = (await q(w.db, w.billing, "insert into customers (org_id, name, phone, state_code, gstin) values ($1,'Reg Retail','9222222222','27','27AAPFU0939F1ZV') returning id", [w.org]))[0].id;
  await bill(registered, lines({ product_id: w.product, qty: 10 }, { product_id: w.product2, qty: 5 }), "g1-key-0001");    // inter-state B2B
  await bill(w.retailer, lines({ product_id: w.product, qty: 20 }), "g1-key-0002");                                           // intra-state B2C
  const cancelled = await bill(w.retailer, lines({ product_id: w.product, qty: 1 }), "g1-key-0003");
  await q(w.db, w.owner, "select cancel_invoice($1,'test cancel')", [cancelled.id]);
  const inv = await bill(registered, lines({ product_id: w.product, qty: 4 }), "g1-key-0004");
  const item = (await q(w.db, w.owner, "select id from invoice_items where invoice_id=$1", [inv.id]))[0].id;
  await q(w.db, w.billing, "select create_sales_return($1,$2::jsonb,'damaged','g1-ret-00001')", [inv.id, JSON.stringify([{ invoice_item_id: item, qty: 1, restock: true }])]);
}, 120000);

describe("gstr1_data (SQL)", () => {
  it("returns only this seller's final invoices, plus cancelled numbers for the document summary", async () => {
    const d = await data();
    expect(d.invoices).toHaveLength(3);
    expect(d.invoice_numbers).toHaveLength(4);
    expect(d.invoice_numbers.filter((x) => x.status === "cancelled")).toHaveLength(1);
    expect(d.credit_notes).toHaveLength(1);
    expect((await data(w.owner, w.org, "24ZZZZZ9999Z1Z1")).invoices).toHaveLength(0);
  });
  it("is tenant-isolated", async () => {
    expect(await qErr(w.db, w.outsider, "select gstr1_data($1,$2,$3,$4)", [w.org, GSTIN, first, to])).toMatch(/FORBIDDEN/);
  });
});

describe("GSTR-1 JSON from real data reconciles to the sales register", () => {
  it("taxable value across sections == register taxable of final invoices minus credit notes", async () => {
    const { json, summary, warnings } = buildGstr1(await data(), { gstin: GSTIN, month });
    const reg = await q(w.db, w.owner, "select taxable_value::float as t, status from sales_register($1,$2,$3)", [w.org, first, to]);
    const regTaxable = reg.filter((r) => r.status === "final").reduce((a, r) => a + r.t, 0);
    const cn = Number((await q(w.db, w.owner, "select sum(taxable_total) as t from sales_returns where org_id=$1", [w.org]))[0].t);
    expect(Number(summary.netTaxable)).toBeCloseTo(regTaxable - cn, 2);
    const hsnTotal = Number(summary.hsn.taxable);
    expect(hsnTotal).toBeCloseTo(regTaxable - cn, 2);     // HSN table is net of credit notes too
    expect(summary.b2b.invoices).toBe(2);
    expect(summary.cdnr.notes).toBe(1);
    expect(summary.documents).toMatchObject({ invoicesIssued: 4, invoicesCancelled: 1, creditNotes: 1 });
    expect((json.b2b as any[])[0].ctin).toBe("27AAPFU0939F1ZV");
    expect(warnings.join("|")).toMatch(/Seller GSTIN/);    // the test org's GSTIN is a fictional one
  });

  it("intra-state B2C lands in b2cs with CGST/SGST; inter-state B2B uses IGST", async () => {
    const { json } = buildGstr1(await data(), { gstin: GSTIN, month });
    const b2cs = json.b2cs as any[];
    expect(b2cs[0]).toMatchObject({ sply_ty: "INTRA", pos: "24", rt: 12, txval: 2000, camt: 120, samt: 120, iamt: 0 });
    const itm = (json.b2b as any[])[0].inv[0].itms[0].itm_det;
    expect(itm.camt).toBe(0);
    expect(itm.iamt).toBeGreaterThan(0);
  });
});
