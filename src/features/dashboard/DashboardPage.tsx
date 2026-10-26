import { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { useOrg } from "@/features/auth/AuthProvider";
import { Badge, Card, Empty, ErrorBox, Loading, Stat, Table, Td } from "@/components/ui";
import { rpc } from "@/lib/supabase";
import { formatINR } from "@/lib/money";
import type { DashboardData } from "@/types/db";

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

export default function DashboardPage() {
  const { org, branch, branches } = useOrg();
  const now = new Date();
  const [from, setFrom] = useState(iso(new Date(now.getFullYear(), now.getMonth(), 1)));
  const [to, setTo] = useState(iso(now));
  const [branchId, setBranchId] = useState<string>(""); // "" = all branches
  const q = useQuery({
    queryKey: ["dashboard", org.id, branchId, from, to],
    queryFn: () => rpc<DashboardData>("dashboard_summary", { p_org: org.id, p_branch: branchId || null, p_from: from, p_to: to }),
  });
  const d = q.data;
  const max = Math.max(1, ...(d?.daily_sales?.map((x) => Number(x.sales)) ?? [1]));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <h1 className="mr-auto text-xl font-semibold">Dashboard</h1>
        <label className="text-sm">From <input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="text-sm">To <input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} /></label>
        <label className="text-sm">Branch{" "}
          <select value={branchId} onChange={(e) => setBranchId(e.target.value)}>
            <option value="">All branches</option>
            {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        </label>
      </div>
      {q.isLoading && <Loading />}
      {q.error && <ErrorBox error={q.error} />}
      {d && (
        <>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {/* a figure the user is not permitted to see arrives as null from the server and its tile is simply not shown */}
            {d.sales !== null && <Stat label="Invoiced sales" value={formatINR(d.sales)} sub={`${d.invoice_count} invoices in range`} />}
            {d.collections !== null && <Stat label="Cash collected" value={formatINR(d.collections)} sub="Payments received in range (all branches)" />}
            {d.outstanding !== null && <Stat label="Outstanding receivables" value={formatINR(d.outstanding)} sub="Total owed by retailers today" />}
            {d.overdue !== null && <Stat label="Overdue" value={formatINR(d.overdue)} tone={Number(d.overdue) > 0 ? "red" : undefined} sub="Past each retailer's credit terms" />}
            {d.estimated_margin !== null && <Stat label="Estimated margin" value={formatINR(d.estimated_margin)} sub="Taxable value − batch cost (estimate)" />}
            {d.inventory_value !== null && <Stat label="Inventory value" value={formatINR(d.inventory_value)} sub="Unexpired stock at purchase cost" />}
            <Stat label={`Expiring ≤ ${d.expiring_1_days} days`} value={d.expiring_1_count} tone={d.expiring_1_count ? "amber" : undefined} sub={`${d.expiring_2_count} within ${d.expiring_2_days} days`} />
            <Stat label="Expired stock" value={d.expired_count} tone={d.expired_count ? "red" : undefined} sub={`${d.expired_value !== null ? `${formatINR(d.expired_value)} at cost · ` : ""}${d.low_stock_count} low-stock items`} />
          </div>

          <div className="grid gap-4 lg:grid-cols-3">
            {d.daily_sales && <Card title="Daily invoiced sales" className="lg:col-span-2">
              {d.daily_sales.length === 0 ? <Empty>No invoices in this range.</Empty> : (
                <div className="flex h-40 items-end gap-1" role="img" aria-label="Daily sales bar chart">
                  {d.daily_sales.map((x) => (
                    <div key={x.day} className="group relative flex h-full flex-1 items-end">
                      <div className="w-full rounded-t bg-brand-500 hover:bg-brand-700" style={{ height: `${Math.max(2, (Number(x.sales) / max) * 100)}%` }} />
                      <div className="pointer-events-none absolute -top-8 left-1/2 hidden -translate-x-1/2 whitespace-nowrap rounded bg-slate-800 px-2 py-1 text-xs text-white group-hover:block">
                        {x.day.slice(5)}: {formatINR(x.sales)}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </Card>}
            <Card title="Needs attention">
              <ul className="space-y-2 text-sm">
                <li><Link className="text-brand-700 underline" to="/inventory">{d.expired_count} expired batches with stock</Link></li>
                <li><Link className="text-brand-700 underline" to="/inventory">{d.expiring_1_count} batches expire within {d.expiring_1_days} days</Link></li>
                <li><Link className="text-brand-700 underline" to="/inventory?tab=low">{d.low_stock_count} medicines at/below reorder level</Link></li>
                <li><Link className="text-brand-700 underline" to="/reports">Overdue receivables report</Link></li>
              </ul>
              <p className="mt-3 text-xs text-slate-500">Viewing {branchId ? branches.find((b) => b.id === branchId)?.name : "all branches"} · home branch {branch.name}</p>
            </Card>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            {d.top_retailers && <Card title="Top retailers"><Ranked rows={d.top_retailers.map((r) => [r.customer, formatINR(r.sales)])} /></Card>}
            {d.top_medicines && <Card title="Best-selling medicines"><Ranked rows={d.top_medicines.map((r) => [`${r.product} (${r.qty} units)`, formatINR(r.value)])} /></Card>}
            {d.recent_invoices && <Card title="Recent invoices">
              <Table head={["No.", "Retailer", "Date", "Total"]}>
                {d.recent_invoices.map((i) => (
                  <tr key={i.id}><Td>{i.invoice_no} {i.status === "cancelled" && <Badge tone="red">cancelled</Badge>}</Td><Td>{i.customer_name}</Td><Td>{i.invoice_date}</Td><Td num>{formatINR(i.grand_total)}</Td></tr>
                ))}
              </Table>
              {d.recent_invoices.length === 0 && <Empty>No invoices yet — start with Billing.</Empty>}
            </Card>}
            {d.recent_payments && <Card title="Recent payments">
              <Table head={["Retailer", "Date", "Method", "Amount"]}>
                {d.recent_payments.map((p) => (
                  <tr key={p.id}><Td>{p.customer_name} {p.status === "reversed" && <Badge tone="red">reversed</Badge>}</Td><Td>{p.payment_date}</Td><Td>{p.method}</Td><Td num>{formatINR(p.amount)}</Td></tr>
                ))}
              </Table>
              {d.recent_payments.length === 0 && <Empty>No payments recorded yet.</Empty>}
            </Card>}
          </div>
        </>
      )}
    </div>
  );
}

function Ranked({ rows }: { rows: string[][] }) {
  if (!rows.length) return <Empty>No data in this range.</Empty>;
  return (
    <ol className="space-y-1.5 text-sm">
      {rows.map(([a, b], i) => (
        <li key={i} className="flex justify-between gap-3"><span className="truncate"><span className="mr-2 text-slate-400">{i + 1}.</span>{a}</span><span className="tabular-nums font-medium">{b}</span></li>
      ))}
    </ol>
  );
}
