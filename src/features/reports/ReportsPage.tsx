import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import clsx from "clsx";
import { useOrg } from "@/features/auth/AuthProvider";
import { Badge, Button, Card, Empty, ErrorBox, Loading, Table, Td } from "@/components/ui";
import { rpc } from "@/lib/supabase";
import { formatINR } from "@/lib/money";
import { downloadCsv, downloadXlsx, type Row } from "@/lib/export";

import { Gstr1Panel } from "./Gstr1Panel";

type Tab = "register" | "hsn" | "schedule" | "gstr1" | "overdue";
const iso = (d: Date) => d.toISOString().slice(0, 10);

export default function ReportsPage() {
  const { org } = useOrg();
  const now = new Date();
  const [tab, setTab] = useState<Tab>("register");
  const [from, setFrom] = useState(iso(new Date(now.getFullYear(), now.getMonth(), 1)));
  const [to, setTo] = useState(iso(now));

  const register = useQuery({ queryKey: ["r-register", org.id, from, to], queryFn: () => rpc<Row[]>("sales_register", { p_org: org.id, p_from: from, p_to: to }) });
  const hsn = useQuery({ queryKey: ["r-hsn", org.id, from, to], queryFn: () => rpc<Row[]>("hsn_summary", { p_org: org.id, p_from: from, p_to: to }) });
  const overdue = useQuery({ queryKey: ["r-overdue", org.id], queryFn: () => rpc<Row[]>("overdue_receivables", { p_org: org.id }) });
  const [sched, setSched] = useState("");
  const schedule = useQuery({ queryKey: ["r-schedule", org.id, from, to, sched], enabled: tab === "schedule",
    queryFn: () => rpc<Row[]>("schedule_register", { p_org: org.id, p_from: from, p_to: to, p_schedule: sched || null }) });

  const active = { register, hsn, schedule, gstr1: register, overdue }[tab];
  const rows = (active.data ?? []) as Row[];
  const cols = rows[0] ? Object.keys(rows[0]) : [];
  const exportName = `${tab}-${from}_${to}`;

  const total = (key: string) => rows.filter((r) => r.status !== "cancelled").reduce((a, r) => a + Number(r[key] ?? 0), 0);
  const tabs: [Tab, string][] = [["register", "Sales register"], ["hsn", "HSN summary"], ["schedule", "Schedule H/H1/X register"], ["gstr1", "GSTR-1 JSON"], ["overdue", "Overdue receivables"]];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <h1 className="mr-auto text-xl font-semibold">Reports &amp; exports</h1>
        {tab === "schedule" && (
          <label className="text-sm">Schedule <select value={sched} onChange={(e) => setSched(e.target.value)}><option value="">All</option><option>H</option><option>H1</option><option>X</option></select></label>
        )}
        {tab !== "overdue" && tab !== "gstr1" && <>
          <label className="text-sm">From <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          <label className="text-sm">To <input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        </>}
      </div>
      <div className="flex gap-1 border-b" role="tablist">
        {tabs.map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)}
          className={clsx("-mb-px border-b-2 px-4 py-2 text-sm", tab === k ? "border-brand-600 font-medium text-brand-900" : "border-transparent text-slate-600")}>{l}</button>)}
      </div>
      {tab === "gstr1" ? <Gstr1Panel /> : <Card title={tabs.find(([k]) => k === tab)![1]} actions={
        <>
          <Button variant="secondary" disabled={!rows.length} onClick={() => downloadCsv(rows, `${exportName}.csv`)}>CSV</Button>
          <Button variant="secondary" disabled={!rows.length} onClick={() => downloadXlsx({ [tab]: rows }, `${exportName}.xlsx`)}>Excel</Button>
          {tab !== "overdue" && <Button onClick={() => downloadXlsx({ "Sales register": (register.data ?? []) as Row[], "HSN summary": (hsn.data ?? []) as Row[], "Overdue": (overdue.data ?? []) as Row[] }, `CA-reconciliation-${from}_${to}.xlsx`)}>CA reconciliation pack</Button>}
        </>}>
        {active.isLoading ? <Loading /> : active.error ? <ErrorBox error={active.error} /> : (
          <>
            <Table head={cols.map((c) => c.replace(/_/g, " "))}>
              {rows.map((r, i) => (
                <tr key={i} className={r.status === "cancelled" ? "text-slate-400 line-through" : ""}>
                  {cols.map((c) => {
                    const v = r[c];
                    const money = /value|taxable|cgst|sgst|igst|round|amount|total/.test(c);
                    return <Td key={c} num={money || c === "days_overdue"}>{c === "status" ? <Badge tone={v === "cancelled" ? "red" : "green"}>{String(v)}</Badge> : money ? formatINR(Number(v), false) : String(v ?? "")}</Td>;
                  })}
                </tr>
              ))}
              {rows.length > 0 && tab !== "overdue" && (
                <tr className="font-semibold"><Td>Total</Td>{cols.slice(1).map((c) => <Td key={c} num>{/taxable|cgst|sgst|igst|invoice_value/.test(c) ? formatINR(total(c), false) : ""}</Td>)}</tr>
              )}
            </Table>
            {rows.length === 0 && <Empty>No data for this selection.</Empty>}
          </>
        )}
        {tab === "schedule" && <p className="mt-3 text-xs text-slate-500">IN = purchase receipts, OUT = sales, both from recorded documents; cancelled sales stay listed. Opening stock has no document and is not listed.
          This is a working register, not a certified statutory format: Schedule H1 rules (e.g. prescription/patient details at the retail end) and the format your drug inspector expects must be confirmed with a pharmacy-compliance adviser.</p>}
        <p className="mt-3 text-xs text-slate-500">
          Figures are taken from finalized invoices as stored. Cancelled invoices are listed struck through and excluded from totals (confirm this treatment with your CA).
          These exports are a reconciliation aid, not a GSTR filing; no IRN/e-invoice data is generated. Have your CA validate the formats before relying on them.
        </p>
      </Card>}
    </div>
  );
}
