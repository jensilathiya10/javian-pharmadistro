import { describe, it, expect } from "vitest";
import { autoMap, parseCsvText, parseDate, tableFromMatrix, toServerRows, validateRows } from "@/lib/importer";
import { cleanValue, parseSignedAmount, stateCodeFromName } from "@/lib/sources";

describe("value cleaners", () => {
  it.each([
    ["45,200.00 Dr", "45200.00"], ["1,000.00 Cr", "-1000.00"], ["₹ 1,23,456.50", "123456.50"], ["(500.00)", "-500.00"], ["Rs. 750 Dr.", "750"], ["", ""], ["-250", "-250"],
  ])("amount %s -> %s", (i, o) => expect(parseSignedAmount(i)).toBe(o));

  it("cleans GST %, quantities with units, phones, GSTIN placeholders, state names and schedules", () => {
    expect(cleanValue("gst_rate", "12%")).toBe("12");
    expect(cleanValue("gst_rate", "IGST 18.00 %")).toBe("18.00");   // numeric value is what matters; validation parses it as 18
    expect(cleanValue("qty", "100 Strips")).toBe("100");
    expect(cleanValue("qty", "1,200")).toBe("1200");
    expect(cleanValue("qty", "2.5")).toBe("2.5");                    // not silently truncated: validation will reject it
    expect(cleanValue("phone", "98765 43210 / 9123456780")).toBe("98765 43210");
    expect(cleanValue("gstin", "Unregistered")).toBe("");
    expect(cleanValue("gstin", "24 AAAAA 0000 A 1 Z 5")).toBe("24AAAAA0000A1Z5");
    expect(cleanValue("state_code", "Gujarat")).toBe("24");
    expect(cleanValue("state_code", "4")).toBe("04");
    expect(cleanValue("drug_schedule", "Schedule H1")).toBe("H1");
    expect(cleanValue("mrp", "₹ 1,250.50")).toBe("1250.50");
  });

  it("maps state names, including & and common alternates", () => {
    expect(stateCodeFromName("Maharashtra")).toBe("27");
    expect(stateCodeFromName("Jammu & Kashmir")).toBe("01");
    expect(stateCodeFromName("Orissa")).toBe("21");
    expect(stateCodeFromName("Nowhereland")).toBeNull();
  });
});

describe("date formats seen in exports", () => {
  it.each([
    ["31-Mar-2026", "2026-03-31"], ["1 Apr 2026", "2026-04-01"], ["15-Sep-26", "2026-09-15"],
    ["Dec-26", "2026-12-31"], ["Feb 2028", "2028-02-29"], ["12/26", "2026-12-31"], ["03/2027", "2027-03-31"], ["Sept 2026", "2026-09-30"],
  ])("%s -> %s", (i, o) => expect(parseDate(i)).toBe(o));
  it.each(["31-Foo-2026", "13/26", "00/26", "Smarch-26", "32-Jan-2026"])("rejects %s", (i) => expect(parseDate(i)).toBeNull());
});

describe("header-row detection", () => {
  it("skips company/title lines above a Tally-style ledger export", () => {
    const csv = [
      "Demo Pharma Traders,,,,", "Ledger Outstandings,,,,", "1-Apr-2026 to 31-Mar-2027,,,,", ",,,,",
      "Particulars,Mobile No.,GSTIN/UIN,State Name,Closing Balance",
      "Shree Ram Medical,98765 43210 / 9000000000,24AAAAA0000A1Z5,Gujarat,\"45,200.00 Dr\"",
      "Advance Chemist,9811111111,Unregistered,Maharashtra,\"1,000.00 Cr\"",
      "Grand Total,,,,\"44,200.00 Dr\"",
    ].join("\n");
    const p = parseCsvText(csv, { kind: "opening_balances", preset: "tally" });
    expect(p.headerRow).toBe(3);                       // blank lines are dropped before counting
    expect(p.headers).toEqual(["Particulars", "Mobile No.", "GSTIN/UIN", "State Name", "Closing Balance"]);
    const map = autoMap(p.headers, "opening_balances", "tally");
    expect(map).toMatchObject({ name: "Particulars", amount: "Closing Balance" });
    const v = validateRows("opening_balances", p.rows, map);
    expect(v.ignored).toBe(1);                         // the Grand Total footer
    expect(v.issues).toEqual([]);
    expect(v.valid.map((r) => [r.name, r.amount])).toEqual([["Shree Ram Medical", 45200], ["Advance Chemist", -1000]]);
  });

  it("leaves files with a normal first-row header alone", () => {
    const p = parseCsvText("name,phone\nA,9876543210\n", { kind: "customers" });
    expect(p.headerRow).toBe(0);
    expect(p.rows).toEqual([{ name: "A", phone: "9876543210" }]);
  });

  it("keeps duplicate and blank headings distinct", () => {
    const p = tableFromMatrix([["Name", "Name", ""], ["a", "b", "c"]]);
    expect(p.headers).toEqual(["Name", "Name (2)", "Column 3"]);
    expect(p.rows[0]).toEqual({ Name: "a", "Name (2)": "b", "Column 3": "c" });
  });
});

describe("Marg-style exports", () => {
  it("imports a stock/batch list with MM/YY expiry, % GST and quantity units", () => {
    const csv = [
      "DEMO DISTRIBUTORS - STOCK STATEMENT", "As on 24-Oct-2026",
      "Item Name,Pack,Batch No.,Exp.,M.R.P.,Rate,Closing Stock",
      "FEBRINIL 500,10 TABS,FB2503,12/27,32.00,23.00,800 Strips",
      "AMOXIPLUS 250,10 CAPS,AX2506,03/28,98.00,72.00,400",
      "Total,,,,,,\"1,200\"",
    ].join("\n");
    const p = parseCsvText(csv, { kind: "batches", preset: "marg" });
    expect(p.headerRow).toBe(2);
    const map = autoMap(p.headers, "batches", "marg");
    expect(map).toMatchObject({ brand_name: "Item Name", batch_no: "Batch No.", expiry_date: "Exp.", mrp: "M.R.P.", ptr: "Rate", qty: "Closing Stock", pack_size: "Pack" });
    const v = validateRows("batches", p.rows, map);
    expect(v.issues).toEqual([]);
    expect(v.ignored).toBe(1);
    expect(v.valid[0]).toMatchObject({ brand_name: "FEBRINIL 500", expiry_date: "2027-12-31", mrp: 32, ptr: 23, qty: 800 });
    expect(toServerRows(v.valid)[1]).toMatchObject({ batch_no: "AX2506", expiry_date: "2028-03-31", qty: "400" });
  });

  it("imports a party master and derives state from the state name, using the first of several phone numbers", () => {
    const csv = [
      "Party Name,Mobile No.,GSTIN No,DL No,Cr. Limit,Cr. Days,State Name",
      "SHREE RAM MEDICAL,98765 43210 / 9000000000,Unregistered,GJ-R-11,25000,30,Gujarat",
      "LIFELINE CHEMISTS,9844444444,,GJ-R-12,0,45,Gujarat",
    ].join("\n");
    const p = parseCsvText(csv, { kind: "customers", preset: "marg" });
    const v = validateRows("customers", p.rows, autoMap(p.headers, "customers", "marg"));
    expect(v.issues).toEqual([]);
    expect(v.valid[0]).toMatchObject({ name: "SHREE RAM MEDICAL", phone: "9876543210", state_code: "24", drug_license_no: "GJ-R-11", credit_limit: 25000, credit_days: 30 });
    expect(v.valid[0].gstin).toBeUndefined();
  });

  it("still reports genuinely bad rows with row numbers", () => {
    const csv = "Party Name,Mobile No.,GSTIN No\nGood Shop,9876543210,\nBad Shop,12345,\n";
    const p = parseCsvText(csv, { kind: "customers", preset: "marg" });
    const v = validateRows("customers", p.rows, autoMap(p.headers, "customers", "marg"));
    expect(v.valid).toHaveLength(1);
    expect(v.issues).toEqual([expect.objectContaining({ row: 2, level: "error", message: expect.stringMatching(/Phone/) })]);
  });
});

describe("Tally-style separate Debit / Credit columns", () => {
  it("combines them into one signed amount (Debit = retailer owes)", () => {
    const csv = "Name,Debit,Credit\nA Medical,\"12,500.00\",\nB Medical,,\"3,000.00\"\nC Medical,500,200\n";
    const p = parseCsvText(csv, { kind: "opening_balances", preset: "tally" });
    const map = autoMap(p.headers, "opening_balances", "tally");
    expect(map).toMatchObject({ name: "Name", debit: "Debit", credit: "Credit", amount: "" });
    const v = validateRows("opening_balances", p.rows, map);
    expect(v.issues).toEqual([]);
    expect(v.valid.map((r) => r.amount)).toEqual([12500, -3000, 300]);
  });
  it("asks for an amount column when none of Amount/Debit/Credit is mapped", () => {
    const v = validateRows("opening_balances", [{ Name: "A" }], { name: "Name", amount: "", debit: "", credit: "", phone: "", as_of: "" });
    expect(v.issues[0].message).toMatch(/Amount \(or Debit\/Credit\)/);
  });
});
