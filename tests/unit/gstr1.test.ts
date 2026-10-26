import { describe, it, expect } from "vitest";
import { buildGstr1, type Gstr1Data, type Gstr1Invoice } from "@/lib/gstr1";

const SELLER = "27AAPFU0939F1ZV";
const tax = (rate: number, taxable: number, intra = true) => ({ rate, taxable, cgst: intra ? +(taxable * rate / 200).toFixed(2) : 0, sgst: intra ? +(taxable * rate / 200).toFixed(2) : 0, igst: intra ? 0 : +(taxable * rate / 100).toFixed(2) });
const inv = (no: string, o: Partial<Gstr1Invoice> & { t?: ReturnType<typeof tax>[] }): Gstr1Invoice => ({
  no, date: "2026-10-05", ctin: null, name: "X", pos: "27", supply_type: "intra", total: 1000, tax: o.t ?? [tax(12, 1000)], ...o,
});
const base = (over: Partial<Gstr1Data> = {}): Gstr1Data => ({ invoices: [], credit_notes: [], hsn: [], invoice_numbers: [], credit_note_numbers: [], ...over });
const opts = { gstin: SELLER, month: "2026-10" };

describe("sections", () => {
  it("registered buyers -> b2b grouped by ctin with portal-style dates, pos and per-rate items", () => {
    const d = base({ invoices: [
      inv("A/2627/00001", { ctin: "24AAAAA0000A1Z5", pos: "24", supply_type: "inter", t: [tax(12, 1000, false), tax(5, 200, false)], total: 1286 }),
      inv("A/2627/00002", { ctin: "24AAAAA0000A1Z5", pos: "24", supply_type: "inter", t: [tax(12, 500, false)], total: 560 }),
    ] });
    const { json, summary } = buildGstr1(d, opts);
    expect(json.fp).toBe("102026");
    const b2b = json.b2b as any[];
    expect(b2b).toHaveLength(1);
    expect(b2b[0].ctin).toBe("24AAAAA0000A1Z5");
    expect(b2b[0].inv).toHaveLength(2);
    expect(b2b[0].inv[0]).toMatchObject({ inum: "A/2627/00001", idt: "05-10-2026", val: 1286, pos: "24", rchrg: "N", inv_typ: "R" });
    expect(b2b[0].inv[0].itms[0]).toEqual({ num: 1, itm_det: { txval: 1000, rt: 12, iamt: 120, camt: 0, samt: 0, csamt: 0 } });
    expect(b2b[0].inv[0].itms).toHaveLength(2);
    expect(summary.b2b).toMatchObject({ invoices: 2, taxable: "1700.00" });
  });

  it("unregistered small sales aggregate into b2cs by supply type, place and rate", () => {
    const d = base({ invoices: [
      inv("A/1", { t: [tax(12, 1000)] }), inv("A/2", { t: [tax(12, 500), tax(5, 100)] }),
      inv("A/3", { pos: "29", supply_type: "inter", total: 2000, t: [tax(12, 1000, false)] }),
    ] });
    const b2cs = buildGstr1(d, opts).json.b2cs as any[];
    expect(b2cs).toHaveLength(3);
    const intra12 = b2cs.find((r) => r.sply_ty === "INTRA" && r.rt === 12)!;
    expect(intra12).toMatchObject({ pos: "27", typ: "OE", txval: 1500, camt: 90, samt: 90, iamt: 0 });
    expect(b2cs.find((r) => r.sply_ty === "INTER")).toMatchObject({ pos: "29", txval: 1000, iamt: 120 });
  });

  it("inter-state unregistered invoices above 2.5 lakh go to b2cl; at the limit they stay b2cs", () => {
    const big = inv("A/9", { pos: "29", supply_type: "inter", total: 250000.01, t: [tax(12, 223214.30, false)] });
    const edge = inv("A/10", { pos: "29", supply_type: "inter", total: 250000, t: [tax(12, 223214.29, false)] });
    const { json, summary } = buildGstr1(base({ invoices: [big, edge] }), opts);
    const b2cl = json.b2cl as any[];
    expect(b2cl).toHaveLength(1);
    expect(b2cl[0]).toMatchObject({ pos: "29" });
    expect(b2cl[0].inv).toHaveLength(1);
    expect(b2cl[0].inv[0].itms[0].itm_det).toEqual({ txval: 223214.3, rt: 12, iamt: 26785.72, csamt: 0 });
    expect(summary.b2cl.invoices).toBe(1);
    expect((json.b2cs as any[])).toHaveLength(1);
  });
});

describe("credit notes", () => {
  it("registered -> cdnr; small unregistered reduce b2cs; large inter-state unregistered -> cdnur", () => {
    const d = base({
      invoices: [inv("A/1", { t: [tax(12, 1000)] })],
      credit_notes: [
        { no: "CA/1", date: "2026-10-09", invoice_no: "B/1", invoice_date: "2026-09-01", ctin: "24AAAAA0000A1Z5", pos: "24", supply_type: "inter", total: 112, tax: [tax(12, 100, false)] },
        { no: "CA/2", date: "2026-10-09", invoice_no: "A/1", invoice_date: "2026-10-05", ctin: null, pos: "27", supply_type: "intra", total: 56, tax: [tax(12, 50)] },
        { no: "CA/3", date: "2026-10-10", invoice_no: "Z/1", invoice_date: "2026-09-01", ctin: null, pos: "29", supply_type: "inter", total: 300000, tax: [tax(12, 267857.14, false)] },
      ],
    });
    const { json, summary } = buildGstr1(d, opts);
    expect((json.cdnr as any[])[0].nt[0]).toMatchObject({ ntty: "C", nt_num: "CA/1", nt_dt: "09-10-2026", val: 112, pos: "24", rchrg: "N" });
    expect((json.cdnur as any[])[0]).toMatchObject({ typ: "B2CL", nt_num: "CA/3", pos: "29" });
    expect((json.b2cs as any[])[0]).toMatchObject({ txval: 950, camt: 57, samt: 57 });   // 1000 - 50 netted
    expect(summary.cdnr.notes).toBe(1);
    expect(summary.cdnur.notes).toBe(1);
    expect(summary.netTaxable).toBe(String((1000 - 100 - 50 - 267857.14).toFixed(2)));
  });
});

describe("hsn and documents", () => {
  it("hsn table carries net quantities/values and the document summary spots cancelled and missing numbers", () => {
    const d = base({
      hsn: [
        { hsn: "30049099", rate: 12, qty: 90, val: 1120, taxable: 1000, igst: 0, cgst: 60, sgst: 60 },
        { hsn: "", rate: 5, qty: 1, val: 105, taxable: 100, igst: 0, cgst: 2.5, sgst: 2.5 },
      ],
      invoice_numbers: [{ no: "A/2627/00001", status: "final" }, { no: "A/2627/00002", status: "cancelled" }, { no: "A/2627/00005", status: "final" }],
      credit_note_numbers: ["CA/2627/00001"],
    });
    const { json, warnings } = buildGstr1(d, opts);
    const hsn = (json.hsn as any).data;
    expect(hsn[0]).toMatchObject({ num: 1, hsn_sc: "30049099", uqc: "NOS", qty: 90, txval: 1000, camt: 60, samt: 60 });
    const docs = (json.doc_issue as any).doc_det;
    expect(docs[0]).toMatchObject({ doc_num: 1 });
    expect(docs[0].docs[0]).toMatchObject({ from: "A/2627/00001", to: "A/2627/00005", totnum: 3, cancel: 1, net_issue: 2 });
    expect(docs[1]).toMatchObject({ doc_num: 5 });
    expect(warnings.some((w) => /2 number\(s\) missing/.test(w))).toBe(true);
    expect(warnings.some((w) => /no HSN/.test(w))).toBe(true);
  });
});

describe("validation and warnings", () => {
  it("requires a seller GSTIN and a month", () => {
    expect(() => buildGstr1(base(), { gstin: " ", month: "2026-10" })).toThrow(/GSTIN is required/);
    expect(() => buildGstr1(base(), { gstin: SELLER, month: "" })).toThrow(/month/);
  });
  it("warns on invalid seller/buyer GSTIN, zero turnover and empty periods; never silently invents data", () => {
    const { warnings, json } = buildGstr1(base({ invoices: [inv("A/1", { ctin: "24AAAAA0000A1Z5" })] }), { gstin: "24ABCDE1234F1Z5", month: "2026-10" });
    expect(warnings.join("|")).toMatch(/Seller GSTIN .* fails/);
    expect(warnings.join("|")).toMatch(/buyer GSTIN/);
    expect(warnings.join("|")).toMatch(/gt \/ cur_gt/);
    expect(json.hash).toBe("hash");
    const empty = buildGstr1(base(), opts);
    expect(empty.warnings.join("|")).toMatch(/no invoices or credit notes/);
    expect(empty.json.b2b).toBeUndefined();
  });
  it("uses the supplied aggregate turnover", () => {
    const { json, warnings } = buildGstr1(base(), { ...opts, grossTurnover: 12345678.9, currentGrossTurnover: 500 });
    expect(json).toMatchObject({ gt: 12345678.9, cur_gt: 500 });
    expect(warnings.join("|")).not.toMatch(/gt \/ cur_gt/);
  });
});
