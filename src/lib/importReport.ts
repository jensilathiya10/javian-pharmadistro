import { mapServerIssues, type ImportKind, type ValidationResult } from "./importer";

/**
 * Reconciliation of one import: every row of the file ends up in exactly one bucket, and the totals the file promised can be compared with what the
 * database now holds. Nothing is dropped silently: a row is ignored (blank/total line), rejected, a duplicate, skipped as existing, or imported.
 */
export interface ServerImportResult { ok: number; skipped: number; errors_count: number; errors: { row: number; level: string; message: string }[] }
export interface ReportLine { item: string; value: string | number }
export interface ImportReport {
  kind: ImportKind; lines: ReportLine[]; expectedTotals: { label: string; value: number }[]; unresolved: string[]; warnings: string[]; balanced: boolean;
}

const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const round2 = (n: number) => Math.round(n * 100) / 100;

export function buildImportReport(kind: ImportKind, v: ValidationResult, res: ServerImportResult): ImportReport {
  const fileRejected = v.issues.filter((i) => i.level === "error" && i.row > 0).length;
  const fileDuplicates = v.issues.filter((i) => i.level === "duplicate").length;
  const blocked = v.issues.some((i) => i.row === 0);
  const serverIssues = mapServerIssues(v.valid, res.errors);
  const flagged = new Set(serverIssues.map((i) => i.row));
  const imported = v.valid.filter((r) => !flagged.has(r.__row));               // rows the server accepted (new or skipped-as-existing are flagged separately)
  const serverRejected = serverIssues.filter((i) => i.level === "error").length;
  const serverSkipped = serverIssues.filter((i) => i.level === "duplicate").length;

  const unresolved: string[] = [];
  if (blocked) unresolved.push("A required column was not mapped, so nothing could be imported.");
  if (v.total - v.ignored !== fileRejected + fileDuplicates + v.valid.length && !blocked) unresolved.push("Some rows in the file are not accounted for.");
  if (res.ok + res.skipped + res.errors_count !== v.valid.length) unresolved.push("The database result does not add up to the rows sent.");
  if (res.ok !== imported.length) unresolved.push(`The database says ${res.ok} imported but ${imported.length} rows were not flagged.`);

  const warnings: string[] = [];
  const expected: { label: string; value: number }[] = [];
  if (kind === "batches") {
    const today = new Date().toISOString().slice(0, 10);
    const expired = imported.filter((r) => String(r.expiry_date ?? "") !== "" && String(r.expiry_date) < today);
    if (expired.length) warnings.push(`${expired.length} imported batch(es) are already expired (${expired.reduce((s, r) => s + num(r.qty), 0)} units). They are kept as stock for valuation and write-off but can never be sold.`);
    expected.push({ label: "Total units in imported rows", value: imported.reduce((s, r) => s + num(r.qty), 0) });
    expected.push({ label: "Stock value at cost in imported rows (₹)", value: round2(imported.reduce((s, r) => s + num(r.qty) * num(r.cost), 0)) });
    expected.push({ label: "Stock value at trade price in imported rows (₹)", value: round2(imported.reduce((s, r) => s + num(r.qty) * num(r.ptr), 0)) });
  } else if (kind === "opening_balances") {
    expected.push({ label: "Net receivable in imported rows (₹)", value: round2(imported.reduce((s, r) => s + num(r.amount), 0)) });
  } else {
    expected.push({ label: kind === "products" ? "Medicines imported" : kind === "customers" ? "Retailers imported" : "Suppliers imported", value: imported.length });
  }
  const lines: ReportLine[] = [
    { item: "Rows in file", value: v.total },
    { item: "Blank / total lines ignored", value: v.ignored },
    { item: "Rejected by file checks", value: fileRejected },
    { item: "Duplicates inside the file", value: fileDuplicates },
    { item: "Sent to the database", value: v.valid.length },
    { item: "Imported", value: res.ok },
    { item: "Already existed (skipped, not changed)", value: serverSkipped },
    { item: "Rejected by the database", value: serverRejected },
    ...expected.map((e) => ({ item: e.label, value: e.value })),
    ...warnings.map((x) => ({ item: "Warning", value: x })),
    { item: "Unresolved", value: unresolved.length ? unresolved.join(" ") : "none" },
  ];
  return { kind, lines, expectedTotals: expected, unresolved, warnings, balanced: unresolved.length === 0 };
}
