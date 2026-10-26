import { describe, it, expect } from "vitest";
import { autoMap, errorReportCsv, mapServerIssues, parseCsvText, parseDate, templateCsv, toServerRows, validateRows } from "@/lib/importer";

describe("parseDate", () => {
  it.each([
    ["2027-06-30", "2027-06-30"], ["30/06/2027", "2027-06-30"], ["30-06-2027", "2027-06-30"], ["06/2027", "2027-06-30"], ["02/2028", "2028-02-29"],
  ])("%s", (i, o) => expect(parseDate(i)).toBe(o));
  it.each(["31/02/2027", "2027-13-01", "tomorrow", ""])("rejects %s", (i) => expect(parseDate(i)).toBeNull());
});

describe("CSV parsing and column mapping", () => {
  const csv = "﻿Party Name,Mobile,GST No,Limit\nCity Medical,98765 43210,27AAPFU0939F1ZV,5000\n";
  it("strips BOM and auto-maps synonyms", () => {
    const p = parseCsvText(csv);
    expect(p.headers[0]).toBe("Party Name");
    const m = autoMap(p.headers, "customers");
    expect(m).toMatchObject({ name: "Party Name", phone: "Mobile", gstin: "GST No", credit_limit: "Limit" });
  });
});

describe("validateRows", () => {
  it("validates customers, normalises phone, derives state from GSTIN", () => {
    const p = parseCsvText(csv2());
    const r = validateRows("customers", p.rows, autoMap(p.headers, "customers"));
    expect(r.valid).toHaveLength(1);
    expect(r.valid[0]).toMatchObject({ name: "City Medical", phone: "9876543210", state_code: "27", credit_limit: 5000 });
    expect(r.issues.map((i) => [i.row, i.level])).toEqual([[2, "error"], [3, "error"], [4, "duplicate"]]);
    expect(r.issues[0].message).toMatch(/Name is required/);
    expect(r.issues[1].message).toMatch(/GSTIN is not valid/);
  });

  it("requires mapping of mandatory columns", () => {
    const r = validateRows("products", [{ a: "x" }], autoMap(["a"], "products"));
    expect(r.valid).toHaveLength(0);
    expect(r.issues[0].message).toMatch(/Map required column/);
  });

  it("validates batches: expiry date, PTR<=MRP, integer qty, GST slabs for products", () => {
    const hdr = ["brand_name", "batch_no", "expiry_date", "mrp", "ptr", "qty"];
    const mk = (o: Record<string, string>) => ({ brand_name: "X", batch_no: "B", expiry_date: "2028-01-31", mrp: "10", ptr: "8", qty: "5", ...o });
    const map = autoMap(hdr, "batches");
    const r = validateRows("batches", [mk({}), mk({ batch_no: "B2", ptr: "11" }), mk({ batch_no: "B3", qty: "2.5" }), mk({ batch_no: "B4", expiry_date: "soon" })], map);
    expect(r.valid.map((v) => v.batch_no)).toEqual(["B"]);
    expect(r.issues.map((i) => i.message)).toEqual([
      expect.stringContaining("PTR cannot exceed MRP"), expect.stringContaining("whole number"), expect.stringContaining("valid date"),
    ]);
    const p = validateRows("products", [{ brand_name: "A", gst_rate: "13" }, { brand_name: "B", gst_rate: "12" }], autoMap(["brand_name", "gst_rate"], "products"));
    expect(p.valid).toHaveLength(1);
    expect(p.issues[0].message).toMatch(/GST rate must be one of/);
  });

  it("maps server row numbers back to the user's file rows", () => {
    const sent = [{ __row: 1 }, { __row: 4 }, { __row: 9 }];
    expect(mapServerIssues(sent, [{ row: 2, level: "error", message: "boom" }])[0].row).toBe(4);
  });

  it("produces error report and template CSV, and server rows without helper keys", () => {
    expect(errorReportCsv([{ row: 2, level: "error", message: "bad, value" }])).toContain('2,error,"bad, value"');
    expect(templateCsv("suppliers").split(/\r?\n/)[0]).toBe("name,gstin,state_code,phone,address");
    expect(toServerRows([{ __row: 3, name: "A", credit_limit: 5, x: undefined }])).toEqual([{ name: "A", credit_limit: "5" }]);
  });
});

function csv2() {
  return [
    "name,phone,gstin,limit",
    "City Medical,98765 43210,27AAPFU0939F1ZV,5000",
    ",9000000000,,",
    "Bad GST,9000000001,27AAPFU0939F1ZA,",
    "city medical,9876543210,,",
  ].join("\n");
}

