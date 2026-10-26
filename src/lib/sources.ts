import { INDIAN_STATES } from "./gst";

/**
 * Source "presets" for importing exports from other billing/accounting tools (Marg ERP, Tally Prime).
 *
 * HONEST LIMIT: these were written from commonly seen export conventions (title rows above headers, "Dr/Cr" balances, text dates such as
 * 31-Mar-2026, state names, MM/YY expiries, multiple phone numbers in one cell). They were NOT tested against real Marg/Tally files —
 * header names differ between versions and customisations. The wizard shows the detected header row and the proposed column mapping so
 * you can correct it, and a dry run validates everything before anything is saved.
 */
export type PresetId = "generic" | "marg" | "tally";
export type SynonymMap = Partial<Record<string, string[]>>; // field key -> extra header aliases

export interface SourcePreset {
  id: PresetId; label: string; help: string;
  synonyms: Partial<Record<"products" | "batches" | "customers" | "opening_balances" | "suppliers", SynonymMap>>;
}

const PRODUCT_NAME = ["item name", "product name", "name of item", "description of goods"];
export const SOURCE_PRESETS: Record<PresetId, SourcePreset> = {
  generic: { id: "generic", label: "Generic CSV / Excel", help: "Any spreadsheet. Column names are matched to Javian fields; you can adjust the mapping.", synonyms: {} },
  marg: {
    id: "marg", label: "Marg ERP export",
    help: "Export the item / party / stock / outstanding list to Excel or CSV from Marg. Title lines above the column headings are skipped automatically; "
      + "expiry as MM/YY, text dates, '%' in GST columns and several phone numbers in one cell are understood. Check the mapping preview — headings vary by Marg version.",
    synonyms: {
      products: { brand_name: PRODUCT_NAME, manufacturer: ["company", "company name", "mfr"], pack_size: ["pack", "packing"], hsn_code: ["hsn code", "hsn/sac"],
        gst_rate: ["gst %", "gst%", "tax %", "igst %", "gst rate"], composition: ["salt", "formula", "generic"], dosage_form: ["type", "form"], drug_schedule: ["schedule", "sch"],
        reorder_level: ["min qty", "minimum stock", "reorder qty"], barcode: ["bar code"] },
      batches: { brand_name: PRODUCT_NAME, batch_no: ["batch no.", "batch no", "batchno", "batch"], expiry_date: ["exp.", "exp", "exp. date", "exp dt", "expiry"], mfg_date: ["mfg.", "mfg", "mfg date"],
        mrp: ["m.r.p.", "mrp"], ptr: ["ptr", "p.t.r.", "pts", "sale rate", "rate"], cost: ["purchase rate", "p. rate", "pur rate", "purchase price"],
        qty: ["closing stock", "cl. stock", "balance qty", "stock", "qty"], pack_size: ["pack", "packing"] },
      customers: { name: ["party name", "name of party", "account name", "customer name"], phone: ["mobile no.", "mobile no", "phone no", "contact no", "mobile"], gstin: ["gstin no", "gst no", "gstin/uin"],
        drug_license_no: ["dl no", "dl no.", "d.l. no", "drug lic no", "drug licence no"], address: ["address 1", "addr"], credit_limit: ["cr. limit", "credit limit", "limit"],
        credit_days: ["cr. days", "credit days", "days"], state_code: ["state name", "state"] },
      opening_balances: { name: ["party name", "particulars", "account name"], amount: ["closing balance", "cl. balance", "balance", "outstanding", "opening balance"], debit: ["debit", "dr. amount", "dr"], credit: ["credit", "cr. amount", "cr"] },
      suppliers: { name: ["party name", "supplier name", "vendor name"], gstin: ["gstin no", "gst no", "gstin/uin"], phone: ["mobile no.", "phone no", "mobile"], state_code: ["state name", "state"] },
    },
  },
  tally: {
    id: "tally", label: "Tally Prime export",
    help: "Export the Ledger / Stock Item list or Outstanding report as Excel or CSV. Title rows, 'Dr/Cr' suffixes on balances (Dr = retailer owes you), separate Debit/Credit columns, "
      + "state names and dates like 31-Mar-2026 are understood. Check the mapping preview — headings depend on the report and configuration.",
    synonyms: {
      products: { brand_name: ["name", "particulars", "stock item", ...PRODUCT_NAME], unit: ["units", "base units", "uom"], hsn_code: ["hsn/sac", "hsn code"], gst_rate: ["gst rate", "rate of tax", "igst rate", "tax rate"], pack_size: ["pack", "packing"] },
      batches: { brand_name: ["name", "particulars", "stock item", ...PRODUCT_NAME], batch_no: ["batch", "batch name", "batch/lot no."], expiry_date: ["expiry date", "expiry", "exp. date"], mfg_date: ["manufacturing date", "mfg. date"],
        qty: ["closing quantity", "closing qty", "quantity", "qty"], mrp: ["mrp", "m.r.p."], ptr: ["rate", "selling price", "std. selling price"], cost: ["cost", "std. cost", "purchase price"] },
      customers: { name: ["name", "particulars", "ledger name", "ledger"], phone: ["mobile no.", "phone no.", "contact", "mobile"], gstin: ["gstin/uin", "gst registration no", "gstin"], state_code: ["state name", "state", "place of supply"],
        address: ["mailing address", "address"], credit_limit: ["credit limit"], credit_days: ["credit period", "bill credit period", "credit days"], drug_license_no: ["drug license no", "dl no"] },
      opening_balances: { name: ["particulars", "ledger", "name"], amount: ["closing balance", "opening balance", "balance", "pending amount"], debit: ["debit"], credit: ["credit"] },
      suppliers: { name: ["name", "particulars", "ledger name"], gstin: ["gstin/uin", "gstin"], phone: ["mobile no.", "phone no."], state_code: ["state name", "state"] },
    },
  },
};

// ---------------------------------------------------------------- header row detection
export const normHeader = (s: string) => s.toLowerCase().replace(/[^a-z0-9%]/g, "");

/** Finds the row that looks most like a header (exports often have company/title lines above it). Falls back to row 0. */
export function findHeaderRow(matrix: string[][], knownHeaders: Set<string>, scanRows = 25): number {
  let best = 0, bestScore = 0;
  matrix.slice(0, scanRows).forEach((row, i) => {
    const score = row.reduce((n, c) => n + (c && knownHeaders.has(normHeader(c)) ? 1 : 0), 0);
    if (score > bestScore) { best = i; bestScore = score; }
  });
  return bestScore >= 2 ? best : 0;
}

// ---------------------------------------------------------------- value cleaners
const NUM_FIELDS = new Set(["mrp", "ptr", "cost", "credit_limit", "amount", "debit", "credit"]);
const INT_FIELDS = new Set(["qty", "reorder_level", "credit_days"]);

/** "1,23,456.78 Dr" -> "123456.78"; "... Cr" or "(500)" -> negative. Dr = receivable (positive). Returns "" if nothing numeric. */
export function parseSignedAmount(raw: string): string {
  let s = raw.trim().replace(/[₹]|rs\.?|inr/gi, "").replace(/\s+/g, " ");
  if (!s) return "";
  let sign = 1;
  if (/\bcr\b/i.test(s)) sign = -1;
  s = s.replace(/\b(dr|cr)\b\.?/gi, "").trim();
  if (/^\(.*\)$/.test(s)) { sign = -sign; s = s.slice(1, -1); }
  if (s.startsWith("-")) { sign = -sign; s = s.slice(1); }
  s = s.replace(/,/g, "").trim();
  return /^\d+(\.\d+)?$/.test(s) ? (sign < 0 ? "-" : "") + s : raw.trim();
}

export function stateCodeFromName(name: string): string | null {
  const t = normHeader(name.replace(/&/g, "and"));
  if (!t) return null;
  for (const [code, n] of Object.entries(INDIAN_STATES)) if (normHeader(n.replace(/&/g, "and")) === t) return code;
  const alias: Record<string, string> = { jk: "01", jammuandkashmir: "01", orissa: "21", pondicherry: "34", telangana: "36", andhrapradesh: "37", dadraandnagarhaveli: "26", damananddiu: "26" };
  return alias[t] ?? null;
}

/** Cleans one raw cell for a given Javian field. Safe on already-clean values (so it applies to every source, including generic CSV). */
export function cleanValue(field: string, raw: string): string {
  const v = (raw ?? "").trim();
  if (!v) return "";
  if (field === "gst_rate") { const m = /(\d+(?:\.\d+)?)\s*%?/.exec(v.replace(/,/g, "")); return m ? m[1] : v; }
  if (INT_FIELDS.has(field)) { const m = /^\s*(\d[\d,]*)(?:\.0+)?\s*[A-Za-z.]*\s*$/.exec(v); return m ? m[1].replace(/,/g, "") : v; }
  if (field === "amount" || field === "debit" || field === "credit") return parseSignedAmount(v);
  if (NUM_FIELDS.has(field)) return v.replace(/[₹]|rs\.?|inr/gi, "").replace(/,/g, "").trim();
  if (field === "phone") return v.split(/[/,;&|]/)[0].trim();
  if (field === "gstin") return /^(unregistered|na|n\/a|nil|none|-+|0)$/i.test(v) ? "" : v.replace(/\s+/g, "");
  if (field === "state_code") return /^\d{1,2}$/.test(v) ? v.padStart(2, "0") : stateCodeFromName(v) ?? v;
  if (field === "drug_schedule") { const m = /(?:schedule|sch\.?)?\s*-?\s*(h1|h|x)\b/i.exec(v); return m ? m[1].toUpperCase() : v; }
  return v;
}

/** Footer/summary lines that exports append (and that must never be imported as data). */
export const isFooterLabel = (v: string) => /^\s*(grand\s+)?total(s)?\s*:?\s*$|^\s*(opening|closing)\s+balance\s*:?\s*$|^\s*carried\s+forward|^\s*brought\s+forward/i.test(v);
