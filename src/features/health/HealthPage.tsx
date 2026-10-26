import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { useOrg } from "@/features/auth/AuthProvider";
import { Badge, Button, Card, Empty, ErrorBox, Field, Loading, Modal, Table, Td } from "@/components/ui";
import { rpc } from "@/lib/supabase";

interface Diff { check_code: string; label: string; ref_type: string; ref_id: string; expected: number; actual: number; difference: number; resolution: string | null; resolved_at: string | null }
interface StockDiff { batch_id: string; batch_no: string; on_hand: number; ledger_total: number; difference: number }
interface Metrics {
  invoices_final: number; invoices_cancelled: number; billing_timed: number; billing_ms_avg: number | null; billing_ms_p50: number | null; billing_ms_p95: number | null;
  billing_failures: number; client_errors: number; top_error_codes: { code: string; n: number }[]; imports: Record<string, number>; import_error_rows: number;
  notifications: Record<string, number>; reconciliation: { run_on: string; differences: number; unresolved: number } | null; access_denied: number;
}
const CHECKS: Record<string, string> = {
  invoice_paid: "Paid amount on invoice ≠ payments applied to it", invoice_credited: "Credited amount on invoice ≠ credit notes raised",
  invoice_ledger: "Invoice total ≠ amount posted to the customer ledger", payment_ledger: "Payment ≠ amount posted to the customer ledger", invoice_stock: "Units invoiced ≠ units taken from stock",
};
const iso = (d: Date) => d.toISOString().slice(0, 10);

/** Finance and operations health. Reports only: nothing here edits a financial or stock record. */
export default function HealthPage() {
  const { has } = useOrg();
  const [tab, setTab] = useState<"recon" | "metrics">("recon");
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold">Health &amp; reconciliation</h1>
      <div className="flex gap-1 border-b" role="tablist">
        {([["recon", "Reconciliation"], ["metrics", "Pilot metrics"]] as const).map(([k, l]) => (
          <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={clsx("-mb-px border-b-2 px-4 py-2 text-sm", tab === k ? "border-brand-600 font-medium text-brand-900" : "border-transparent text-slate-600")}>{l}</button>
        ))}
      </div>
      {tab === "recon" ? <Recon canResolve={has("recon.resolve")} canStock={has("stock.adjust")} /> : <MetricsPanel />}
    </div>
  );
}

function Recon({ canResolve, canStock }: { canResolve: boolean; canStock: boolean }) {
  const { org } = useOrg();
  const qc = useQueryClient();
  const [target, setTarget] = useState<Diff | null>(null);
  const [note, setNote] = useState("");
  const fin = useQuery({ queryKey: ["fin-diff", org.id], queryFn: () => rpc<Diff[]>("financial_discrepancies", { p_org: org.id, p_branch: null }) });
  const stock = useQuery({ queryKey: ["stock-diff", org.id], enabled: canStock, queryFn: () => rpc<StockDiff[]>("stock_discrepancies", { p_org: org.id, p_branch: null }) });
  const resolve = useMutation({
    mutationFn: () => rpc("resolve_discrepancy", { p_org: org.id, p_check: target!.check_code, p_ref: target!.ref_id, p_note: note }),
    onSuccess: () => { setTarget(null); setNote(""); qc.invalidateQueries({ queryKey: ["fin-diff"] }); qc.invalidateQueries({ queryKey: ["notifications"] }); },
  });
  const open = (fin.data ?? []).filter((d) => !d.resolved_at).length;
  return (
    <div className="space-y-4">
      <p className="text-sm text-slate-600">Compares invoices, payments, credit notes, the customer ledger and stock movements against each other. It is re-checked about once an hour and stored once a day. Nothing is corrected automatically: to fix a real error use the normal route (reverse the payment, raise a credit note, make a stock adjustment). Recording a resolution here only documents that someone reviewed the difference and why.</p>
      <Card title={`Money and documents ${fin.data ? `(${open} unresolved of ${fin.data.length})` : ""}`}>
        {fin.isLoading ? <Loading /> : fin.error ? <ErrorBox error={fin.error} /> : (
          <>
            <Table head={["Check", "Record", "Expected", "Actual", "Difference", "Status"]}>
              {fin.data?.map((d) => (
                <tr key={d.check_code + d.ref_id}>
                  <Td>{CHECKS[d.check_code] ?? d.check_code}</Td><Td>{d.label}</Td><Td num>{Number(d.expected).toLocaleString("en-IN")}</Td><Td num>{Number(d.actual).toLocaleString("en-IN")}</Td>
                  <Td num className="font-semibold text-red-700">{Number(d.difference).toLocaleString("en-IN")}</Td>
                  <Td>{d.resolved_at ? <span title={d.resolution ?? ""}><Badge tone="green">reviewed</Badge> <span className="text-xs text-slate-500">{d.resolution}</span></span>
                    : canResolve ? <Button variant="secondary" onClick={() => setTarget(d)}>Record resolution</Button> : <Badge tone="amber">open</Badge>}</Td>
                </tr>
              ))}
            </Table>
            {fin.data?.length === 0 && <Empty>No differences found.</Empty>}
          </>
        )}
      </Card>
      {canStock && (
        <Card title="Stock on hand vs stock ledger">
          {stock.isLoading ? <Loading /> : stock.error ? <ErrorBox error={stock.error} /> : (
            <>
              <Table head={["Batch", "On hand", "Ledger says", "Difference"]}>
                {stock.data?.map((d) => <tr key={d.batch_id}><Td>{d.batch_no}</Td><Td num>{d.on_hand}</Td><Td num>{d.ledger_total}</Td><Td num className="font-semibold text-red-700">{d.difference}</Td></tr>)}
              </Table>
              {stock.data?.length === 0 && <Empty>Every batch matches its ledger.</Empty>}
              <p className="mt-2 text-xs text-slate-500">To correct a batch, use Stock → adjust with a reason; the adjustment is recorded in the ledger and the audit log.</p>
            </>
          )}
        </Card>
      )}
      <Modal open={!!target} onClose={() => setTarget(null)} title="Record resolution">
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); resolve.mutate(); }}>
          <p className="text-sm">{target && `${CHECKS[target.check_code] ?? target.check_code} — ${target.label} (difference ${Number(target.difference).toLocaleString("en-IN")})`}</p>
          <Field label="What was found and what was done (kept permanently)"><input value={note} onChange={(e) => setNote(e.target.value)} /></Field>
          <Button type="submit" disabled={note.trim().length < 5 || resolve.isPending}>Save to audit log</Button>
          {resolve.error && <ErrorBox error={resolve.error} />}
        </form>
      </Modal>
    </div>
  );
}

function MetricsPanel() {
  const { org } = useOrg();
  const [from, setFrom] = useState(iso(new Date(Date.now() - 6 * 86400000)));
  const [to, setTo] = useState(iso(new Date()));
  const m = useQuery({ queryKey: ["pilot-metrics", org.id, from, to], queryFn: () => rpc<Metrics>("pilot_metrics", { p_org: org.id, p_from: from, p_to: to }) });
  const d = m.data;
  const sec = (ms: number | null) => (ms == null ? "—" : `${(ms / 1000).toFixed(1)} s`);
  const failRate = d && d.billing_timed + d.billing_failures > 0 ? `${((d.billing_failures / (d.billing_timed + d.billing_failures)) * 100).toFixed(1)}%` : "—";
  const tile = (label: string, value: string | number, hint?: string) => <div className="rounded border border-slate-200 bg-white p-3"><div className="text-xs text-slate-500">{label}</div><div className="text-xl font-semibold tabular-nums">{value}</div>{hint && <div className="text-[11px] text-slate-400">{hint}</div>}</div>;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-3 text-sm"><label>From <input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} /></label><label>To <input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} /></label></div>
      {m.isLoading ? <Loading /> : m.error ? <ErrorBox error={m.error} /> : d && (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            {tile("Invoices issued", d.invoices_final)}{tile("Invoices cancelled", d.invoices_cancelled)}
            {tile("Billing time, median", sec(d.billing_ms_p50), "first item → saved")}{tile("Billing time, 95th percentile", sec(d.billing_ms_p95))}
            {tile("Billing time, average", sec(d.billing_ms_avg), `${d.billing_timed} timed bills`)}{tile("Billing failure rate", failRate, `${d.billing_failures} failed attempts`)}
            {tile("Other app errors", d.client_errors)}{tile("Access refusals", d.access_denied)}
            {tile("Reconciliation: unresolved", d.reconciliation ? d.reconciliation.unresolved : "—", d.reconciliation ? `${d.reconciliation.differences} found on ${d.reconciliation.run_on}` : "not run yet")}
            {tile("Import error rows", d.import_error_rows, Object.entries(d.imports).map(([k, v]) => `${v} ${k}`).join(", ") || "no imports")}
            {tile("WhatsApp/notices", Object.values(d.notifications).reduce((a, b) => a + b, 0), Object.entries(d.notifications).map(([k, v]) => `${v} ${k}`).join(", ") || "none")}
          </div>
          {d.top_error_codes.length > 0 && <Card title="Most common failures"><ul className="text-sm">{d.top_error_codes.map((e) => <li key={e.code}>{e.code || "(no code)"} × {e.n}</li>)}</ul></Card>}
          <p className="text-xs text-slate-500">Timings come from this browser's own clock for each bill (first item added to saved). They describe what happened with this data and these users — they are measurements, not guarantees. Failures are counted only when the app could report them.</p>
        </>
      )}
    </div>
  );
}
