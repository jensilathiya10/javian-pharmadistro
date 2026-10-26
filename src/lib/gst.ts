import { money, round0, round2, sum, type MoneyInput } from "./money";

/**
 * Client-side mirror of the server's GST maths (finalize_invoice in 0003_sales_finance.sql).
 * Used only for live preview while billing. The server recomputes everything and is authoritative;
 * tests/db/parity.test.ts proves the two agree on the same allocation pieces.
 *
 * Rules (verify with your CA before production use):
 *  - taxable = round2(round2(billedQty x PTR) - discount); free goods carry no taxable value
 *  - intra-state: CGST = SGST = round2(taxable x rate / 200); inter-state: IGST = round2(taxable x rate / 100)
 *  - invoice total is rounded to the nearest rupee; the difference is shown as round-off
 */
export type SupplyType = "intra" | "inter";
export const VALID_GST_RATES = [0, 0.25, 3, 5, 12, 18, 28] as const;

export interface LineInput {
  qty: number;        // billed units
  freeQty?: number;   // free units (no value)
  ptr: MoneyInput;    // batch PTR
  discountPct?: MoneyInput;
  gstRate: MoneyInput;
}
export interface LineResult {
  gross: string; discount: string; taxable: string; cgst: string; sgst: string; igst: string; total: string;
}

export function supplyType(sellerState: string | null | undefined, buyerState: string | null | undefined): SupplyType {
  if (!sellerState || !buyerState) return "intra";
  return sellerState === buyerState ? "intra" : "inter";
}

export function calcLine(l: LineInput, supply: SupplyType): LineResult {
  if (!Number.isInteger(l.qty) || l.qty < 0) throw new Error("Quantity must be a non-negative integer");
  const pct = money(l.discountPct ?? 0);
  if (pct.lt(0) || pct.gt(100)) throw new Error("Discount must be between 0 and 100");
  const gross = round2(money(l.ptr).times(l.qty));
  const discount = round2(gross.times(pct).div(100));
  const taxable = gross.minus(discount);
  const rate = money(l.gstRate);
  let cgst = money(0), sgst = money(0), igst = money(0);
  if (supply === "inter") igst = round2(taxable.times(rate).div(100));
  else { cgst = round2(taxable.times(rate).div(200)); sgst = cgst; }
  return {
    gross: gross.toFixed(2), discount: discount.toFixed(2), taxable: taxable.toFixed(2),
    cgst: cgst.toFixed(2), sgst: sgst.toFixed(2), igst: igst.toFixed(2),
    total: taxable.plus(cgst).plus(sgst).plus(igst).toFixed(2),
  };
}

export interface RetailLineResult { gross: string; discount: string; payable: string; taxable: string; cgst: string; sgst: string }
/**
 * Retail POS pricing mirror of finalize_retail_sale: MRP already includes GST, so tax is backed out of what the customer pays.
 * payable = round2(qty×MRP) − discount;  taxable = round2(payable×100/(100+rate));  CGST = round2(tax/2);  SGST = tax − CGST.
 */
export function calcRetailLine(l: { qty: number; mrp: MoneyInput; discountPct?: MoneyInput; gstRate: MoneyInput }): RetailLineResult {
  if (!Number.isInteger(l.qty) || l.qty < 0) throw new Error("Quantity must be a non-negative integer");
  const pct = money(l.discountPct ?? 0);
  if (pct.lt(0) || pct.gt(100)) throw new Error("Discount must be between 0 and 100");
  const gross = round2(money(l.mrp).times(l.qty));
  const discount = round2(gross.times(pct).div(100));
  const payable = gross.minus(discount);
  const taxable = round2(payable.times(100).div(money(100).plus(l.gstRate)));
  const tax = payable.minus(taxable);
  const cgst = round2(tax.div(2));
  return { gross: gross.toFixed(2), discount: discount.toFixed(2), payable: payable.toFixed(2), taxable: taxable.toFixed(2), cgst: cgst.toFixed(2), sgst: tax.minus(cgst).toFixed(2) };
}
export function calcRetailBill(lines: RetailLineResult[]) {
  const raw = sum(lines.map((l) => l.payable));
  const grand = round0(raw);
  return { subtotal: raw.toFixed(2), discount: sum(lines.map((l) => l.discount)).toFixed(2), taxable: sum(lines.map((l) => l.taxable)).toFixed(2),
    cgst: sum(lines.map((l) => l.cgst)).toFixed(2), sgst: sum(lines.map((l) => l.sgst)).toFixed(2), roundOff: grand.minus(raw).toFixed(2), grandTotal: grand.toFixed(2) };
}

export interface InvoiceTotals {
  gross: string; discount: string; taxable: string; cgst: string; sgst: string; igst: string;
  roundOff: string; grandTotal: string;
}
export function calcInvoice(lines: LineResult[]): InvoiceTotals {
  const taxable = sum(lines.map((l) => l.taxable));
  const cgst = sum(lines.map((l) => l.cgst));
  const sgst = sum(lines.map((l) => l.sgst));
  const igst = sum(lines.map((l) => l.igst));
  const raw = taxable.plus(cgst).plus(sgst).plus(igst);
  const grand = round0(raw);
  return {
    gross: sum(lines.map((l) => l.gross)).toFixed(2), discount: sum(lines.map((l) => l.discount)).toFixed(2),
    taxable: taxable.toFixed(2), cgst: cgst.toFixed(2), sgst: sgst.toFixed(2), igst: igst.toFixed(2),
    roundOff: grand.minus(raw).toFixed(2), grandTotal: grand.toFixed(2),
  };
}

/** Free quantity granted by a "buy X get Y" scheme, e.g. 10+1 with qty 25 -> 2. */
export function schemeFreeQty(qty: number, buy: number, free: number): number {
  if (buy <= 0 || free <= 0 || qty < 0) return 0;
  return Math.floor(qty / buy) * free;
}

// ---------------------------------------------------------------- GSTIN
const CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
/** Validates format and the mod-36 check character. */
export function isValidGstin(gstin: string): boolean {
  const g = gstin.trim().toUpperCase();
  if (!/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(g)) return false;
  let total = 0;
  for (let i = 0; i < 14; i++) {
    const v = CHARS.indexOf(g[i]) * (i % 2 === 0 ? 1 : 2);
    total += Math.floor(v / 36) + (v % 36);
  }
  return CHARS[(36 - (total % 36)) % 36] === g[14];
}
export const stateCodeFromGstin = (gstin: string): string | null => (/^[0-9]{2}/.test(gstin) ? gstin.slice(0, 2) : null);

export const INDIAN_STATES: Record<string, string> = {
  "01": "Jammu & Kashmir", "02": "Himachal Pradesh", "03": "Punjab", "04": "Chandigarh", "05": "Uttarakhand", "06": "Haryana",
  "07": "Delhi", "08": "Rajasthan", "09": "Uttar Pradesh", "10": "Bihar", "11": "Sikkim", "12": "Arunachal Pradesh",
  "13": "Nagaland", "14": "Manipur", "15": "Mizoram", "16": "Tripura", "17": "Meghalaya", "18": "Assam", "19": "West Bengal",
  "20": "Jharkhand", "21": "Odisha", "22": "Chhattisgarh", "23": "Madhya Pradesh", "24": "Gujarat", "26": "Dadra & Nagar Haveli and Daman & Diu",
  "27": "Maharashtra", "29": "Karnataka", "30": "Goa", "31": "Lakshadweep", "32": "Kerala", "33": "Tamil Nadu", "34": "Puducherry",
  "35": "Andaman & Nicobar", "36": "Telangana", "37": "Andhra Pradesh", "38": "Ladakh",
};
