import { describe, it, expect } from "vitest";
import { calcInvoice, calcLine, isValidGstin, schemeFreeQty, supplyType } from "@/lib/gst";
import { formatINR, money, round2 } from "@/lib/money";

describe("decimal-safe money", () => {
  it("avoids binary floating point errors", () => {
    expect(0.1 + 0.2).not.toBe(0.3);
    expect(money("0.1").plus("0.2").toString()).toBe("0.3");
  });
  it("rounds ties away from zero like PostgreSQL numeric", () => {
    expect(round2("1.005").toString()).toBe("1.01");
    expect(round2("2.675").toString()).toBe("2.68");
    expect(round2("-1.005").toString()).toBe("-1.01");
  });
  it("formats Indian digit grouping", () => {
    expect(formatINR("1234567.5")).toBe("₹12,34,567.50");
    expect(formatINR(999)).toBe("₹999.00");
    expect(formatINR("-1500")).toBe("-₹1,500.00");
  });
});

describe("GST line maths", () => {
  it("intra-state splits tax equally into CGST and SGST", () => {
    const l = calcLine({ qty: 3, ptr: 100, discountPct: 5, gstRate: 12 }, "intra");
    expect(l).toMatchObject({ gross: "300.00", discount: "15.00", taxable: "285.00", cgst: "17.10", sgst: "17.10", igst: "0.00", total: "319.20" });
  });
  it("inter-state uses IGST only", () => {
    const l = calcLine({ qty: 2, ptr: 100, gstRate: 12 }, "inter");
    expect(l).toMatchObject({ taxable: "200.00", cgst: "0.00", sgst: "0.00", igst: "24.00", total: "224.00" });
  });
  it("supports the full slab list including 0% and 28%", () => {
    expect(calcLine({ qty: 1, ptr: 100, gstRate: 0 }, "intra").total).toBe("100.00");
    expect(calcLine({ qty: 1, ptr: 100, gstRate: 28 }, "inter").igst).toBe("28.00");
  });
  it("free goods carry no value", () => {
    expect(calcLine({ qty: 0, freeQty: 2, ptr: 100, gstRate: 12 }, "intra").total).toBe("0.00");
  });
  it("rejects bad input", () => {
    expect(() => calcLine({ qty: -1, ptr: 1, gstRate: 5 }, "intra")).toThrow();
    expect(() => calcLine({ qty: 1, ptr: 1, gstRate: 5, discountPct: 120 }, "intra")).toThrow();
    expect(() => calcLine({ qty: 1.5, ptr: 1, gstRate: 5 }, "intra")).toThrow();
  });
  it("invoice total is rounded to the rupee with explicit round-off", () => {
    const t = calcInvoice([calcLine({ qty: 3, ptr: 100, discountPct: 5, gstRate: 12 }, "intra")]);
    expect(t).toMatchObject({ taxable: "285.00", cgst: "17.10", sgst: "17.10", roundOff: "-0.20", grandTotal: "319.00" });
  });
  it("no drift on many small lines", () => {
    const lines = Array.from({ length: 100 }, () => calcLine({ qty: 1, ptr: "0.10", gstRate: 12 }, "intra"));
    expect(calcInvoice(lines).taxable).toBe("10.00");
  });
});

describe("place of supply", () => {
  it("same state -> intra, different -> inter, unknown buyer -> intra", () => {
    expect(supplyType("24", "24")).toBe("intra");
    expect(supplyType("24", "27")).toBe("inter");
    expect(supplyType("24", null)).toBe("intra");
  });
});

describe("schemes", () => {
  it("computes free quantity for buy-X-get-Y", () => {
    expect(schemeFreeQty(25, 10, 1)).toBe(2);
    expect(schemeFreeQty(40, 20, 2)).toBe(4);
    expect(schemeFreeQty(9, 10, 1)).toBe(0);
    expect(schemeFreeQty(10, 0, 1)).toBe(0);
  });
});

describe("GSTIN validation", () => {
  it("accepts a GSTIN with a correct check character", () => {
    expect(isValidGstin("27AAPFU0939F1ZV")).toBe(true);
    expect(isValidGstin(" 27aapfu0939f1zv ")).toBe(true);
  });
  it("rejects wrong check digit, wrong shape and junk", () => {
    expect(isValidGstin("27AAPFU0939F1ZA")).toBe(false);
    expect(isValidGstin("27AAPFU0939F1Z")).toBe(false);
    expect(isValidGstin("not-a-gstin")).toBe(false);
  });
});
