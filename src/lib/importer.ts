import Papa from "papaparse";
import { z } from "zod";
import { isValidGstin, stateCodeFromGstin, VALID_GST_RATES } from "./gst";
import { cleanValue, findHeaderRow, isFooterLabel, normHeader, SOURCE_PRESETS, type PresetId } from "./sources";

export type ImportKind = "products" | "batches" | "customers" | "opening_balances" | "suppliers";

export interface FieldSpec { key: string; label: string; required?: boolean; synonyms: string[]; example: string }
export interface ImportSpec { kind: ImportKind; label: string; fields: FieldSpec[]; dupKey: (r: Record<string, any>) => string }

const f = (key: string, label: string, example: string, synonyms: string[] = [], required = false): FieldSpec => ({ key, label, required, synonyms, example });

export const IMPORT_SPECS: Record<ImportKind, ImportSpec> = {
  products: {
    kind: "products", label: "Medicines",
    fields: [
      f("brand_name", "Brand name", "Paracip 500", ["name", "product", "item", "medicine", "brand", "item name", "product name", "medicine name"], true),
      f("generic_name", "Generic name", "Paracetamol", ["generic"]),
      f("composition", "Composition / salt", "Paracetamol 500mg", ["salt", "content"]),
      f("strength", "Strength", "500mg", []),
      f("dosage_form", "Dosage form", "Tablet", ["form", "type"]),
      f("manufacturer", "Manufacturer", "Cipla", ["mfr", "company", "mfg"]),
      f("hsn_code", "HSN code", "3004", ["hsn"]),
      f("gst_rate", "GST rate %", "12", ["gst", "tax", "gst%"], true),
      f("pack_size", "Pack size", "10 tabs", ["pack", "packing"]),
      f("unit", "Unit", "strip", []),
      f("reorder_level", "Reorder level", "20", ["min stock", "reorder"]),
      f("barcode", "Barcode", "8901234567890", ["ean", "upc"]),
      f("drug_schedule", "Schedule (H, H1, X)", "H", ["schedule", "sch"]),
    ],
    dupKey: (r) => [r.brand_name, r.strength ?? "", r.pack_size ?? ""].join("|").toLowerCase(),
  },
  batches: {
    kind: "batches", label: "Batches & opening stock",
    fields: [
      f("brand_name", "Brand name", "Paracip 500", ["name", "product", "item", "medicine", "item name", "product name"], true),
      f("strength", "Strength", "500mg"), f("pack_size", "Pack size", "10 tabs", ["pack"]),
      f("barcode", "Barcode (optional match)", "8901234567890"),
      f("batch_no", "Batch no", "B2401", ["batch", "batchno"], true),
      f("mfg_date", "Mfg date", "2025-01-01", ["mfg", "manufacturing"]),
      f("expiry_date", "Expiry date", "2027-06-30", ["expiry", "exp"], true),
      f("mrp", "MRP", "150", [], true), f("ptr", "PTR", "110", ["rate", "pts"], true),
      f("cost", "Purchase cost", "90", ["purchase", "pcost"]),
      f("qty", "Quantity", "100", ["stock", "quantity", "qty"], true),
    ],
    dupKey: (r) => [r.brand_name, r.strength ?? "", r.pack_size ?? "", r.batch_no].join("|").toLowerCase(),
  },
  customers: {
    kind: "customers", label: "Retailers",
    fields: [
      f("name", "Name", "City Medical", ["retailer", "customer", "party", "retailer name", "customer name", "party name"], true),
      f("phone", "Phone", "9876543210", ["mobile", "contact"]),
      f("gstin", "GSTIN", "24ABCDE1234F1Z5", ["gst no", "gst"]),
      f("state_code", "State code", "24", ["state"]),
      f("address", "Address", "Ahmedabad"),
      f("drug_license_no", "Drug licence", "DL-1234", ["dl", "license"]),
      f("credit_limit", "Credit limit", "50000", ["limit"]), f("credit_days", "Credit days", "30", ["days", "terms"]),
    ],
    dupKey: (r) => [r.name, r.phone ?? ""].join("|").toLowerCase(),
  },
  opening_balances: {
    kind: "opening_balances", label: "Opening balances",
    fields: [
      f("name", "Retailer name", "City Medical", ["retailer", "customer", "party"], true),
      f("phone", "Phone (disambiguates)", "9876543210", ["mobile"]),
      f("amount", "Amount receivable (₹)", "12500.50", ["balance", "outstanding", "opening"]),
      f("debit", "Debit (alternative to Amount)", "", []),
      f("credit", "Credit (alternative to Amount)", "", []),
      f("as_of", "As-of date", "2026-03-31", ["date"]),
    ],
    dupKey: (r) => [r.name, r.phone ?? ""].join("|").toLowerCase(),
  },
  suppliers: {
    kind: "suppliers", label: "Suppliers",
    fields: [
      f("name", "Name", "Sun Distributors", ["supplier", "vendor", "party", "supplier name", "vendor name", "party name"], true),
      f("gstin", "GSTIN", "24ABCDE1234F1Z5"), f("state_code", "State code", "24", ["state"]),
      f("phone", "Phone", "9876543210", ["mobile"]), f("address", "Address", "Surat"),
    ],
    dupKey: (r) => String(r.name).toLowerCase(),
  },
};

// ---------------------------------------------------------------- parsing
export interface ParsedFile { headers: string[]; rows: Record<string, string>[]; headerRow?: number /* 0-based index of the detected header line */ }
export interface ParseOptions { kind?: ImportKind; preset?: PresetId }

const cleanCell = (v: unknown) => String(v ?? "").replace(/\u00A0/g, " ").trim();

/** Every header string we would recognise for this data type (generic + all presets), used to locate the header line. */
function knownHeaders(kind: ImportKind): Set<string> {
  const set = new Set<string>();
  for (const fld of IMPORT_SPECS[kind].fields) [fld.key, fld.label, ...fld.synonyms].forEach((s) => set.add(normHeader(s)));
  for (const p of Object.values(SOURCE_PRESETS)) for (const list of Object.values(p.synonyms[kind] ?? {})) (list ?? []).forEach((s) => set.add(normHeader(s)));
  return set;
}

/** Turns a grid of cells into header + row objects, skipping title lines above the header when a kind is given. */
export function tableFromMatrix(matrix: unknown[][], opt: ParseOptions = {}): ParsedFile {
  const grid = matrix.map((r) => r.map(cleanCell)).filter((r) => r.some((c) => c !== ""));
  if (!grid.length) return { headers: [], rows: [] };
  const h = opt.kind ? findHeaderRow(grid, knownHeaders(opt.kind)) : 0;
  const seen = new Map<string, number>();
  const headers = grid[h].map((c, i) => {
    const base = c || `Column ${i + 1}`;
    const n = (seen.get(base) ?? 0) + 1; seen.set(base, n);
    return n > 1 ? `${base} (${n})` : base;     // duplicate headings stay distinct instead of overwriting each other
  });
  const rows = grid.slice(h + 1).map((r) => Object.fromEntries(headers.map((hd, i) => [hd, r[i] ?? ""])));
  return { headers, rows, headerRow: h };
}

export function parseCsvText(text: string, opt: ParseOptions = {}): ParsedFile {
  const res = Papa.parse<string[]>(text.replace(/^\uFEFF/, ""), { header: false, skipEmptyLines: "greedy" });
  return tableFromMatrix(res.data, opt);
}
export async function parseXlsxBuffer(buf: ArrayBuffer, opt: ParseOptions = {}): Promise<ParsedFile> {
  const XLSX = await import("xlsx");
  const wb = XLSX.read(buf, { type: "array", cellDates: false });
  const ws = wb.Sheets[wb.SheetNames[0]];
  return tableFromMatrix(XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, defval: "", raw: false, blankrows: false }), opt);
}

export const MAX_IMPORT_BYTES = 5 * 1024 * 1024;
export async function parseFile(file: File, opt: ParseOptions = {}): Promise<ParsedFile> {
  if (file.size > MAX_IMPORT_BYTES) throw new Error("File is larger than 5 MB. Split it into smaller files.");
  if (/\.xlsx?$/i.test(file.name)) return parseXlsxBuffer(await file.arrayBuffer(), opt);
  if (/\.(csv|txt)$/i.test(file.name)) return parseCsvText(await file.text(), opt);
  throw new Error("Unsupported file type. Upload .csv or .xlsx.");
}

// ---------------------------------------------------------------- column mapping
const norm = normHeader;
export type Mapping = Record<string, string>; // field key -> source header ("" = unmapped)

export function autoMap(headers: string[], kind: ImportKind, preset: PresetId = "generic"): Mapping {
  const m: Mapping = {};
  const used = new Set<string>();
  const extra = SOURCE_PRESETS[preset].synonyms[kind] ?? {};
  for (const fld of IMPORT_SPECS[kind].fields) {
    const candidates = [...(extra[fld.key] ?? []), fld.key, fld.label, ...fld.synonyms].map(norm);
    const hit = headers.find((h) => !used.has(h) && candidates.includes(norm(h)));
    m[fld.key] = hit ?? "";
    if (hit) used.add(hit);
  }
  return m;
}

// ---------------------------------------------------------------- validation
const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
const monthOf = (name: string) => MONTHS[name.toLowerCase().slice(0, name.toLowerCase().startsWith("sept") ? 4 : 3)];
const fullYear = (y: string) => (y.length === 2 ? 2000 + +y : +y);

/**
 * Accepts YYYY-MM-DD, DD/MM/YYYY, DD-MM-YYYY, DD-Mon-YYYY (31-Mar-2026), and month-only forms that mean the LAST day of the month:
 * MM/YYYY, MM/YY (12/26), Mon-YY (Dec-26), Mon YYYY. Returns an ISO date or null.
 */
export function parseDate(s: string): string | null {
  const t = s.trim();
  let y: number, mo: number, d: number;
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(t);
  const lastDay = () => new Date(Date.UTC(y, mo, 0)).getUTCDate();
  if (m) { y = +m[1]; mo = +m[2]; d = +m[3]; }
  else if ((m = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(t))) { d = +m[1]; mo = +m[2]; y = +m[3]; }
  else if ((m = /^(\d{1,2})[-/ ]([A-Za-z]{3,9})[-/ ,]+(\d{2}|\d{4})$/.exec(t))) { d = +m[1]; mo = monthOf(m[2]); y = fullYear(m[3]); if (!mo) return null; }
  else if ((m = /^([A-Za-z]{3,9})[-/ ,.]+(\d{2}|\d{4})$/.exec(t))) { mo = monthOf(m[1]); y = fullYear(m[2]); if (!mo) return null; d = lastDay(); }
  else if ((m = /^(\d{1,2})[/-](\d{4})$/.exec(t))) { mo = +m[1]; y = +m[2]; d = lastDay(); }
  else if ((m = /^(\d{1,2})[/-](\d{2})$/.exec(t))) { mo = +m[1]; y = 2000 + +m[2]; d = lastDay(); }
  else return null;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return dt.toISOString().slice(0, 10);
}

const num = (label: string, opts: { min?: number; int?: boolean } = {}) =>
  z.string().trim().refine((v) => v !== "" && !isNaN(Number(v.replace(/,/g, ""))), `${label} must be a number`)
    .transform((v) => Number(v.replace(/,/g, "")))
    .refine((v) => (opts.min === undefined ? true : v >= opts.min), `${label} must be at least ${opts.min}`)
    .refine((v) => (opts.int ? Number.isInteger(v) : true), `${label} must be a whole number`);
const optNum = (label: string, opts: { min?: number; int?: boolean } = {}) =>
  z.string().trim().optional().transform((v) => (v === undefined || v === "" ? undefined : v)).pipe(num(label, opts).optional());
const date = (label: string) => z.string().trim().transform((v, ctx) => {
  const p = parseDate(v);
  if (!p) ctx.addIssue({ code: "custom", message: `${label} must be a valid date (YYYY-MM-DD or DD/MM/YYYY)` });
  return p ?? "";
});
const optDate = (label: string) => z.string().trim().optional().transform((v, ctx) => {
  if (!v) return undefined;
  const p = parseDate(v);
  if (!p) ctx.addIssue({ code: "custom", message: `${label} must be a valid date` });
  return p ?? undefined;
});
const phone = z.string().trim().optional().transform((v, ctx) => {
  if (!v) return undefined;
  const d = v.replace(/\D/g, "").replace(/^(0091|91|0)(?=\d{10}$)/, "");
  if (!/^[6-9]\d{9}$/.test(d)) ctx.addIssue({ code: "custom", message: "Phone must be a valid 10-digit Indian mobile number" });
  return d;
});
const gstin = z.string().trim().optional().transform((v, ctx) => {
  if (!v) return undefined;
  const g = v.toUpperCase();
  if (!isValidGstin(g)) ctx.addIssue({ code: "custom", message: "GSTIN is not valid (format or check digit)" });
  return g;
});
const stateCode = z.string().trim().optional().refine((v) => !v || /^\d{2}$/.test(v), "State code must be 2 digits");
const req = (label: string) => z.string().trim().min(1, `${label} is required`);
const opt = z.string().trim().optional();

const gstRate = num("GST rate", { min: 0 }).refine((v) => (VALID_GST_RATES as readonly number[]).includes(v), `GST rate must be one of ${VALID_GST_RATES.join(", ")}`);

const SCHEMAS: Record<ImportKind, z.ZodType<any>> = {
  products: z.object({
    brand_name: req("Brand name"), generic_name: opt, composition: opt, strength: opt, dosage_form: opt, manufacturer: opt,
    hsn_code: z.string().trim().optional().refine((v) => !v || /^\d{4,8}$/.test(v), "HSN must be 4–8 digits"),
    gst_rate: gstRate, pack_size: opt, unit: opt, reorder_level: optNum("Reorder level", { min: 0, int: true }), barcode: opt,
    drug_schedule: z.string().trim().optional().transform((v) => (v ? v.toUpperCase() : undefined)).refine((v) => !v || ["H", "H1", "X"].includes(v), "Schedule must be H, H1 or X"),
  }),
  batches: z.object({
    brand_name: req("Brand name"), strength: opt, pack_size: opt, barcode: opt, batch_no: req("Batch no"),
    mfg_date: optDate("Mfg date"), expiry_date: date("Expiry date"),
    mrp: num("MRP", { min: 0 }), ptr: num("PTR", { min: 0 }), cost: optNum("Cost", { min: 0 }), qty: num("Quantity", { min: 1, int: true }),
  }).refine((r) => r.ptr <= r.mrp, { message: "PTR cannot exceed MRP", path: ["ptr"] })
    .refine((r) => !r.mfg_date || r.mfg_date < r.expiry_date, { message: "Mfg date must be before expiry", path: ["mfg_date"] }),
  customers: z.object({
    name: req("Name"), phone, gstin, state_code: stateCode, address: opt, drug_license_no: opt,
    credit_limit: optNum("Credit limit", { min: 0 }), credit_days: optNum("Credit days", { min: 0, int: true }),
  }),
  opening_balances: z.object({
    name: req("Retailer name"), phone,
    amount: z.string().trim().min(1, "Amount (or Debit/Credit) is required").pipe(num("Amount")).refine((v) => v !== 0, "Amount cannot be zero"), as_of: optDate("As-of date"),
  }),
  suppliers: z.object({ name: req("Name"), gstin, state_code: stateCode, phone, address: opt }),
};

export interface RowIssue { row: number; level: "error" | "duplicate"; message: string }
export interface ValidationResult { valid: Record<string, any>[]; issues: RowIssue[]; total: number; ignored: number }

/** Row numbers are 1-based data rows (header excluded). The server numbers only the rows we send; see mapServerIssues. */
export function validateRows(kind: ImportKind, rows: Record<string, string>[], mapping: Mapping): ValidationResult {
  const spec = IMPORT_SPECS[kind];
  const missing = spec.fields.filter((fl) => fl.required && !mapping[fl.key]);
  if (kind === "opening_balances" && !mapping.amount && !mapping.debit && !mapping.credit) missing.push({ key: "amount", label: "Amount (or Debit/Credit)", synonyms: [], example: "" });
  if (missing.length) {
    return { valid: [], total: rows.length, ignored: 0, issues: [{ row: 0, level: "error", message: `Map required column(s): ${missing.map((m) => m.label).join(", ")}` }] };
  }
  const issues: RowIssue[] = [];
  const valid: Record<string, any>[] = [];
  const seen = new Set<string>();
  let ignored = 0;
  rows.forEach((raw, i) => {
    const pick: Record<string, string> = {};
    for (const fl of spec.fields) pick[fl.key] = mapping[fl.key] ? cleanValue(fl.key, raw[mapping[fl.key]] ?? "") : "";
    // exports append totals/blank spacer lines: ignore them instead of reporting errors
    const label = pick.name ?? pick.brand_name ?? "";
    if (Object.values(pick).every((v) => v === "") || isFooterLabel(label)) { ignored++; return; }
    if (kind === "opening_balances" && !pick.amount) {
      const dr = Number(pick.debit || 0), cr = Number(pick.credit || 0);   // Tally-style separate columns: Debit = receivable
      if (Number.isFinite(dr) && Number.isFinite(cr) && (dr || cr)) pick.amount = String(Math.round((dr - cr) * 100) / 100);
    }
    const parsed = SCHEMAS[kind].safeParse(pick);
    if (!parsed.success) {
      issues.push({ row: i + 1, level: "error", message: parsed.error.issues.map((x) => x.message).join("; ") });
      return;
    }
    const data = { ...parsed.data } as Record<string, any>;
    if (kind === "customers" && !data.state_code && data.gstin) data.state_code = stateCodeFromGstin(data.gstin) ?? undefined;
    const key = spec.dupKey(data);
    if (seen.has(key)) { issues.push({ row: i + 1, level: "duplicate", message: "Duplicate of an earlier row in this file" }); return; }
    seen.add(key);
    valid.push({ ...data, __row: i + 1 });
  });
  return { valid, issues, total: rows.length, ignored };
}

/** Rows to send to import_commit. Strips helper keys and stringifies values (the RPC re-validates server-side). */
export function toServerRows(valid: Record<string, any>[]): Record<string, string>[] {
  return valid.map(({ __row, ...rest }) => Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)])));
}

/** Translate server row numbers (index into the rows we sent) back to rows of the user's file. */
export function mapServerIssues(sent: Record<string, any>[], serverErrors: { row: number; level: string; message: string }[]): RowIssue[] {
  return serverErrors.map((e) => ({ row: sent[e.row - 1]?.__row ?? e.row, level: e.level === "duplicate" ? "duplicate" : "error", message: e.message }));
}

export function errorReportCsv(issues: RowIssue[]): string {
  return Papa.unparse({ fields: ["row", "level", "message"], data: issues.map((i) => [i.row, i.level, i.message]) });
}
export function templateCsv(kind: ImportKind): string {
  const fields = IMPORT_SPECS[kind].fields;
  return Papa.unparse({ fields: fields.map((x) => x.key), data: [fields.map((x) => x.example)] });
}

