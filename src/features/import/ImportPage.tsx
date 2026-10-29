import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useOrg } from "@/features/auth/AuthProvider";
import { Badge, Button, Card, ErrorBox, Table, Td } from "@/components/ui";
import { rpc, friendlyError } from "@/lib/supabase";
import {
  autoMap, errorReportCsv, IMPORT_SPECS, mapServerIssues, parseFile, templateCsv, toServerRows, validateRows,
  type ImportKind, type Mapping, type ParsedFile, type RowIssue, type ValidationResult,
} from "@/lib/importer";
import { SOURCE_PRESETS, type PresetId } from "@/lib/sources";
import { downloadCsv } from "@/lib/export";
import Papa from "papaparse";
import { buildImportReport } from "@/lib/importReport";
import { stepAction } from "@/lib/importSteps";

interface ServerResult { dry_run: boolean; total: number; ok: number; skipped: number; errors_count: number; errors: { row: number; level: string; message: string }[] }
const steps = ["Upload", "Map columns", "Preview & dry run", "Commit"];

export default function ImportPage() {
  const { org, branch } = useOrg();
  const qc = useQueryClient();
  const [kind, setKind] = useState<ImportKind>("customers");
  const [preset, setPreset] = useState<PresetId>("generic");
  const [step, setStep] = useState(0);
  const [file, setFile] = useState<File | null>(null);
  const [parsed, setParsed] = useState<ParsedFile | null>(null);
  const [mapping, setMapping] = useState<Mapping>({});
  const [validation, setValidation] = useState<ValidationResult | null>(null);
  const [dry, setDry] = useState<ServerResult | null>(null);
  const [final, setFinal] = useState<ServerResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const spec = IMPORT_SPECS[kind];
  const [hint, setHint] = useState<string | null>(null);
  useEffect(() => setHint(null), [step]);        // a hint belongs to the step it was shown on

  const reset = () => { setStep(0); setFile(null); setParsed(null); setValidation(null); setDry(null); setFinal(null); setError(null); };

  const onFile = async (f: File | undefined) => {
    if (!f) return;
    setError(null);
    try {
      const p = await parseFile(f, { kind, preset });
      if (!p.rows.length) throw new Error("The file has no data rows.");
      setFile(f); setParsed(p); setMapping(autoMap(p.headers, kind, preset)); setStep(1);
    } catch (e) { setError(friendlyError(e)); }
  };

  const runValidation = async () => {
    if (!parsed) return;
    const v = validateRows(kind, parsed.rows, mapping);
    setValidation(v); setDry(null); setStep(2);
    if (v.valid.length === 0) return;
    setBusy(true); setError(null);
    try {
      const r = await rpc<ServerResult>("import_commit", { p_org: org.id, p_kind: kind, p_rows: toServerRows(v.valid), p_file_name: file?.name ?? null, p_dry_run: true, p_branch: kind === "batches" ? branch.id : null });
      setDry(r);
    } catch (e) { setError(friendlyError(e)); } finally { setBusy(false); }
  };

  const commit = async () => {
    if (!validation) return;
    setBusy(true); setError(null);
    try {
      const r = await rpc<ServerResult>("import_commit", { p_org: org.id, p_kind: kind, p_rows: toServerRows(validation.valid), p_file_name: file?.name ?? null, p_dry_run: false, p_branch: kind === "batches" ? branch.id : null });
      setFinal(r); setStep(3); qc.invalidateQueries();
    } catch (e) { setError(friendlyError(e)); } finally { setBusy(false); }
  };

  /** Clicking a step label: go back to an earlier step, or say plainly what is needed before the clicked step can open. */
  const goStep = (i: number) => {
    setHint(null);
    const a = stepAction(step, i, !spec.fields.some((f) => f.required && !mapping[f.key]));
    if (a.kind === "go") setStep(a.step);
    else if (a.kind === "validate") void runValidation();
    else if (a.kind === "hint") setHint(a.text);
  };

  const allIssues = (res: ServerResult | null): RowIssue[] =>
    [...(validation?.issues ?? []), ...(res && validation ? mapServerIssues(validation.valid, res.errors) : [])].sort((a, b) => a.row - b.row);
  const shown = allIssues(final ?? dry);

  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold">Import data</h1>
      <nav aria-label="Import steps">
        <ol className="flex flex-wrap gap-2 text-sm">
          {steps.map((s, i) => {
            const reachable = i < step && step < 3;                       // earlier steps can be revisited; a finished import cannot be reopened
            return (
              <li key={s}>
                <button type="button" onClick={() => goStep(i)} aria-current={i === step ? "step" : undefined} aria-disabled={!reachable && i !== step}
                  className={`rounded-full px-3 py-1 ${i === step ? "bg-brand-600 text-white" : i < step ? "bg-brand-100 text-brand-900 hover:bg-brand-200" : "bg-slate-200 text-slate-600"} ${reachable ? "cursor-pointer" : "cursor-default"}`}>
                  {i + 1}. {s}
                </button>
              </li>
            );
          })}
        </ol>
        {hint && <p role="status" className="mt-2 rounded border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">{hint}</p>}
      </nav>
      {error && <ErrorBox error={error} />}

      {step === 0 && (
        <Card title="1. Choose what to import and upload a file">
          <div className="flex flex-wrap items-end gap-3">
            <label className="flex flex-col gap-1 text-sm font-medium">Data type
              <select value={kind} onChange={(e) => setKind(e.target.value as ImportKind)}>
                {Object.values(IMPORT_SPECS).map((s) => <option key={s.kind} value={s.kind}>{s.label}</option>)}
              </select></label>
            <label className="flex flex-col gap-1 text-sm font-medium">Source of the file
              <select value={preset} onChange={(e) => setPreset(e.target.value as PresetId)}>
                {Object.values(SOURCE_PRESETS).map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
              </select></label>
            <Button variant="secondary" onClick={() => downloadCsv(Papa.parse<Record<string, string>>(templateCsv(kind), { header: true }).data, `${kind}-template.csv`)}>Download CSV template</Button>
            <label className="flex flex-col gap-1 text-sm font-medium">File (.csv or .xlsx, max 5 MB)
              <input type="file" accept=".csv,.xlsx,.xls,text/csv" onChange={(e) => onFile(e.target.files?.[0])} /></label>
          </div>
          {preset !== "generic" && (
            <p className="mt-3 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
              <b>{SOURCE_PRESETS[preset].label}.</b> {SOURCE_PRESETS[preset].help}{" "}
              <i>These presets have not been tested against real {preset === "marg" ? "Marg" : "Tally"} files — always review the column mapping and the dry-run result.</i>
            </p>
          )}
          <ul className="mt-4 list-disc space-y-1 pl-5 text-sm text-slate-600">
            <li>Import order: Medicines → Batches &amp; opening stock → Retailers → Opening balances.</li>
            {kind === "batches" && <li>Stock is imported into <b>{branch.name}</b>. Medicines are matched by barcode or brand + strength + pack size.</li>}
            {kind === "opening_balances" && <li>Positive amount = retailer owes you. Each retailer can only receive one opening balance; existing ones are never overwritten.</li>}
            <li>Rows that already exist are skipped (never overwritten) and stock is never doubled by re-importing the same file.</li>
            <li>A dry run validates against the live database before anything is saved.</li>
          </ul>
        </Card>
      )}

      {step === 1 && parsed && (
        <Card title={`2. Map columns — ${file?.name} (${parsed.rows.length} rows)`}>
          {!!parsed.headerRow && <p className="mb-3 rounded bg-slate-100 px-3 py-2 text-sm">Detected the column headings on line {parsed.headerRow + 1} of the file; the lines above it were treated as title text and skipped.</p>}
          <div className="grid gap-2 sm:grid-cols-2">
            {spec.fields.map((f) => (
              <label key={f.key} className="flex items-center justify-between gap-3 text-sm">
                <span>{f.label}{f.required && <span className="text-red-600"> *</span>}</span>
                <select className="w-56" value={mapping[f.key] ?? ""} onChange={(e) => setMapping({ ...mapping, [f.key]: e.target.value })}>
                  <option value="">— not in file —</option>{parsed.headers.map((h) => <option key={h}>{h}</option>)}
                </select>
              </label>
            ))}
          </div>
          <div className="mt-4 flex gap-2"><Button variant="ghost" onClick={reset}>Back</Button>
            <Button disabled={spec.fields.some((f) => f.required && !mapping[f.key]) || busy} onClick={runValidation}>Validate &amp; dry run</Button></div>
        </Card>
      )}

      {step === 2 && validation && (
        <Card title="3. Preview & dry run">
          <div className="mb-3 flex flex-wrap gap-3 text-sm">
            <Badge tone="blue">{validation.total} rows in file</Badge>
            {validation.ignored > 0 && <Badge>{validation.ignored} blank / total lines ignored</Badge>}
            <Badge tone="green">{validation.valid.length} pass file checks</Badge>
            <Badge tone={validation.issues.length ? "red" : "slate"}>{validation.issues.length} file issues</Badge>
            {busy && <span className="text-slate-500">Checking against the database…</span>}
            {dry && <><Badge tone="green">{dry.ok} would import</Badge><Badge tone="amber">{dry.skipped} duplicates skipped</Badge><Badge tone={dry.errors_count ? "red" : "slate"}>{dry.errors_count} database errors</Badge></>}
          </div>
          <Table head={Object.keys(validation.valid[0] ?? {}).filter((k) => k !== "__row").slice(0, 8)}>
            {validation.valid.slice(0, 8).map((r, i) => <tr key={i}>{Object.entries(r).filter(([k]) => k !== "__row").slice(0, 8).map(([k, v]) => <Td key={k}>{String(v ?? "")}</Td>)}</tr>)}
          </Table>
          {shown.length > 0 && (
            <div className="mt-3">
              <div className="mb-1 flex items-center justify-between"><b className="text-sm">Issues</b>
                <Button variant="secondary" onClick={() => downloadCsv(Papa.parse<Record<string, string>>(errorReportCsv(shown), { header: true }).data, "import-errors.csv")}>Download error report</Button></div>
              <ul className="max-h-48 overflow-auto rounded border text-sm">
                {shown.slice(0, 200).map((e, i) => <li key={i} className="border-b px-3 py-1 last:border-0"><Badge tone={e.level === "duplicate" ? "amber" : "red"}>{e.level}</Badge> row {e.row}: {e.message}</li>)}
              </ul>
            </div>
          )}
          <div className="mt-4 flex gap-2">
            <Button variant="ghost" onClick={() => setStep(1)}>Back</Button>
            <Button disabled={busy || !dry || dry.ok === 0} onClick={commit}>Commit {dry?.ok ?? 0} rows</Button>
          </div>
          <p className="mt-2 text-xs text-slate-500">Nothing has been saved yet. Commit is an explicit action and is recorded in the audit log.</p>
        </Card>
      )}

      {step === 3 && final && (
        <Card title="4. Import complete">
          <div className="flex flex-wrap gap-3 text-sm"><Badge tone="green">{final.ok} imported</Badge><Badge tone="amber">{final.skipped} duplicates skipped</Badge><Badge tone={final.errors_count ? "red" : "slate"}>{final.errors_count} errors</Badge></div>
          {shown.length > 0 && <Button className="mt-3" variant="secondary" onClick={() => downloadCsv(Papa.parse<Record<string, string>>(errorReportCsv(shown), { header: true }).data, "import-errors.csv")}>Download error report</Button>}
          {validation && (() => {
            const rep = buildImportReport(kind, validation, final);
            return (
              <div className="mt-4 rounded border border-slate-200 p-3 text-sm" aria-label="Import reconciliation">
                <div className="mb-2 flex items-center gap-2"><b>Reconciliation</b><Badge tone={rep.balanced ? "green" : "red"}>{rep.balanced ? "every row accounted for" : "does not add up"}</Badge>
                  <Button className="ml-auto" variant="secondary" onClick={() => downloadCsv(rep.lines.map((l) => ({ item: l.item, value: String(l.value) })), "import-reconciliation.csv")}>Download</Button></div>
                <table className="w-full"><tbody>{rep.lines.map((l, i) => <tr key={i} className="border-b last:border-0"><td className="py-1 pr-4 text-slate-600">{l.item}</td><td className="py-1 text-right tabular-nums">{String(l.value)}</td></tr>)}</tbody></table>
                {rep.warnings.map((w, i) => <p key={i} role="alert" className="mt-2 rounded bg-amber-50 p-2 text-amber-900">⚠ {w}</p>)}
                <p className="mt-2 text-xs text-slate-500">Compare the totals above with your old system's report before relying on this data. The software checks that no row was lost; it cannot know whether the source file itself was complete.</p>
              </div>
            );
          })()}
          <div className="mt-3"><Button onClick={reset}>Import another file</Button></div>
        </Card>
      )}
    </div>
  );
}
