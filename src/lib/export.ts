import Papa from "papaparse";

export type Row = Record<string, string | number | null | undefined>;

/** Cells starting with = + - @ are treated as formulas by spreadsheet apps; prefix them so exported data can't execute. */
const safeCell = (v: unknown) => (typeof v === "string" && /^[=+\-@\t\r]/.test(v) && !/^-?\d+(\.\d+)?$/.test(v) ? `'${v}` : v);
const sanitize = (rows: Row[]) => rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, safeCell(v) ?? ""])));

function save(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
export const toCsv = (rows: Row[]) => Papa.unparse(sanitize(rows));
export const downloadCsv = (rows: Row[], name: string) => save(new Blob(["﻿" + toCsv(rows)], { type: "text/csv;charset=utf-8" }), name);

export async function downloadXlsx(sheets: Record<string, Row[]>, name: string) {
  const XLSX = await import("xlsx"); // on demand: keeps SheetJS out of the main bundle
  const wb = XLSX.utils.book_new();
  for (const [title, rows] of Object.entries(sheets)) XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(sanitize(rows)), title.slice(0, 31));
  const out = XLSX.write(wb, { type: "array", bookType: "xlsx" });
  save(new Blob([out], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), name);
}
