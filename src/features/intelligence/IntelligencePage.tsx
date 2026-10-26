import { Fragment, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { useOrg } from "@/features/auth/AuthProvider";
import { Badge, Button, Card, Empty, ErrorBox, Field, Loading, Modal, Table, Td } from "@/components/ui";
import { must, rpc, supabase } from "@/lib/supabase";
import { formatINR } from "@/lib/money";
import { downloadCsv } from "@/lib/export";

interface Suggestion {
  product_id: string; brand_name: string; strength: string; pack_size: string; supplier_id: string | null; supplier_name: string | null; lead_time_days: number;
  available_qty: number; usable_qty: number; at_risk_expiry_qty: number; expired_qty: number; blocked_qty: number; incoming_qty: number; allocated_qty: number;
  sold_units: number; history_days: number; avg_daily: number | string; days_cover: number | string | null; reorder_point: number | string; target_stock: number | string;
  stock_position: number | string; min_stock: number; order_multiple: number; suggested_qty: number; urgency: "critical" | "high" | "medium" | "ok";
  est_cost: number | string | null; low_data: boolean; dismissed: boolean; explanation: string;
}
interface PO { id: string; po_no: string; status: string; note: string | null; review_note: string | null; created_at: string; created_by: string; supplier_id: string; suppliers: { name: string } | null; purchase_order_lines: { id: string; qty: number; suggested_qty: number | null; product_id: string; products: { brand_name: string; strength: string } | null }[] }

const TONE = { critical: "red", high: "amber", medium: "blue", ok: "slate" } as const;

export default function IntelligencePage() {
  const { org } = useOrg();
  const [tab, setTab] = useState<"suggestions" | "orders">("suggestions");
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="mr-auto text-xl font-semibold">Inventory Intelligence</h1>
        {(["suggestions", "orders"] as const).map((t) => (
          <button key={t} onClick={() => setTab(t)} className={clsx("rounded-md px-3 py-1.5 text-sm", tab === t ? "bg-brand-600 text-white" : "border border-slate-300 bg-white")}>{t === "suggestions" ? "Reorder suggestions" : "Purchase orders"}</button>
        ))}
      </div>
      <p className="text-sm text-slate-600">
        Rules, not guesswork: demand is the average of the last {org.ri_history_days} days of sales; stock that is expired, blocked or won't sell before it expires is not counted; incoming purchase orders and promised customer orders are
        included exactly once. Assumptions are editable in Settings → Business. Seasonality is not modelled.
      </p>
      {tab === "suggestions" ? <Suggestions /> : <PurchaseOrders />}
    </div>
  );
}

function Suggestions() {
  const { org, branch, has } = useOrg();
  const qc = useQueryClient();
  const [supplier, setSupplier] = useState("");
  const [urgency, setUrgency] = useState("");
  const [search, setSearch] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [dismiss, setDismiss] = useState<Suggestion | null>(null);

  const q = useQuery({ queryKey: ["suggestions", org.id, branch.id, showAll], queryFn: () => rpc<Suggestion[]>("reorder_suggestions", { p_org: org.id, p_branch: branch.id, p_only_actionable: !showAll, p_include_dismissed: false }) });
  const suppliers = useQuery({ queryKey: ["suppliers-lite", org.id], queryFn: async () => must(await supabase.from("suppliers").select("id,name,lead_time_days").eq("org_id", org.id).order("name")) as { id: string; name: string; lead_time_days: number }[] });

  const rows = useMemo(() => (q.data ?? []).filter((r) => (!supplier || r.supplier_id === supplier) && (!urgency || r.urgency === urgency) &&
    (!search || `${r.brand_name} ${r.strength}`.toLowerCase().includes(search.toLowerCase()))), [q.data, supplier, urgency, search]);
  const qtyOf = (r: Suggestion) => Number(edits[r.product_id] ?? r.suggested_qty) || 0;

  const create = useMutation({
    mutationFn: async () => {
      const by = new Map<string, Suggestion[]>();
      for (const r of rows.filter((x) => picked.has(x.product_id) && qtyOf(x) > 0)) {
        if (!r.supplier_id) throw new Error(`${r.brand_name} has no supplier. Set a preferred supplier on the medicine first.`);
        by.set(r.supplier_id, [...(by.get(r.supplier_id) ?? []), r]);
      }
      if (!by.size) throw new Error("Tick at least one medicine with a quantity above zero.");
      const made: string[] = [];
      for (const [sid, list] of by) {
        const po = await rpc<{ po_no: string }>("create_purchase_order", { p_branch: branch.id, p_supplier: sid, p_note: "From reorder suggestions",
          p_lines: list.map((r) => ({ product_id: r.product_id, qty: qtyOf(r), suggested_qty: r.suggested_qty })) });
        made.push(po.po_no);
      }
      return made;
    },
    onSuccess: (made) => { setMsg(`Created draft purchase order(s): ${made.join(", ")}. Review and approve them under "Purchase orders".`); setPicked(new Set()); qc.invalidateQueries({ queryKey: ["pos"] }); },
  });
  const dismissM = useMutation({
    mutationFn: (v: { r: Suggestion; days: number; reason: string }) => rpc("dismiss_suggestion", { p_branch: branch.id, p_product: v.r.product_id, p_days: v.days, p_reason: v.reason }),
    onSuccess: () => { setDismiss(null); qc.invalidateQueries({ queryKey: ["suggestions"] }); },
  });

  const exportCsv = () => downloadCsv(rows.map((r) => ({
    medicine: `${r.brand_name} ${r.strength}`.trim(), pack: r.pack_size, supplier: r.supplier_name ?? "", urgency: r.urgency, available: r.available_qty, usable: r.usable_qty, expired: r.expired_qty,
    blocked: r.blocked_qty, at_risk_of_expiry: r.at_risk_expiry_qty, incoming: r.incoming_qty, promised_to_customers: r.allocated_qty, avg_daily_sales: r.avg_daily, lead_time_days: r.lead_time_days,
    reorder_point: r.reorder_point, suggested_qty: r.suggested_qty, order_qty: qtyOf(r), est_cost: r.est_cost ?? "", why: r.explanation })), `reorder-suggestions-${new Date().toISOString().slice(0, 10)}.csv`);

  return (
    <>
      <Card>
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Search"><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Medicine" /></Field>
          <Field label="Supplier"><select value={supplier} onChange={(e) => setSupplier(e.target.value)}><option value="">All suppliers</option>{suppliers.data?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>
          <Field label="Urgency"><select value={urgency} onChange={(e) => setUrgency(e.target.value)}><option value="">All</option><option value="critical">Critical</option><option value="high">High</option><option value="medium">Medium</option></select></Field>
          <label className="flex items-center gap-2 pb-2 text-sm"><input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} /> include items that need no order</label>
          <div className="ml-auto flex gap-2">
            <Button variant="secondary" disabled={!rows.length} onClick={exportCsv}>Export CSV</Button>
            {has("purchases.create") && <Button disabled={!picked.size || create.isPending} onClick={() => { setMsg(null); create.mutate(); }}>Create draft PO ({picked.size})</Button>}
          </div>
        </div>
      </Card>
      {msg && <p role="status" className="rounded-md bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{msg}</p>}
      {create.error && <ErrorBox error={create.error} />}
      {q.isLoading ? <Loading /> : q.error ? <ErrorBox error={q.error} /> : (
        <Card>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="border-b text-left text-xs uppercase text-slate-500">
                <th className="w-8 py-2" /><th>Medicine</th><th>Urgency</th><th className="num">On hand</th><th className="num">Usable</th><th className="num">Sold/day</th><th className="num">Lead</th><th className="num">Reorder pt</th>
                <th>Supplier</th><th className="num">Suggested</th><th className="num">Order qty</th>{has("cost.view") && <th className="num">Est. cost</th>}<th /></tr></thead>
              <tbody>
                {rows.map((r) => (
                  <Fragment key={r.product_id}>
                    <tr className="border-b border-slate-100 align-top">
                      <td className="py-2"><input type="checkbox" aria-label={`Select ${r.brand_name}`} checked={picked.has(r.product_id)} disabled={r.suggested_qty === 0}
                        onChange={(e) => setPicked((p) => { const n = new Set(p); e.target.checked ? n.add(r.product_id) : n.delete(r.product_id); return n; })} /></td>
                      <td><div className="font-medium">{r.brand_name} {r.strength}</div><div className="text-xs text-slate-500">{r.pack_size}</div>
                        <div className="mt-0.5 flex flex-wrap gap-1">{r.expired_qty > 0 && <Badge tone="red">{r.expired_qty} expired</Badge>}{r.blocked_qty > 0 && <Badge tone="amber">{r.blocked_qty} blocked</Badge>}
                          {r.at_risk_expiry_qty > 0 && <Badge tone="amber">{r.at_risk_expiry_qty} may expire unsold</Badge>}{r.low_data && <Badge>little sales data</Badge>}</div></td>
                      <td><Badge tone={TONE[r.urgency]}>{r.urgency}</Badge></td>
                      <td className="num">{r.available_qty}</td><td className="num">{r.usable_qty}</td><td className="num">{Number(r.avg_daily).toFixed(2)}</td>
                      <td className="num">{r.lead_time_days}d</td><td className="num">{Number(r.reorder_point).toFixed(0)}</td>
                      <td>{r.supplier_name ?? <span className="text-red-700">none set</span>}</td>
                      <td className="num font-semibold">{r.suggested_qty}</td>
                      <td className="num"><input className="w-20 text-right" inputMode="numeric" aria-label={`Order quantity ${r.brand_name}`} value={edits[r.product_id] ?? String(r.suggested_qty)}
                        onChange={(e) => setEdits({ ...edits, [r.product_id]: e.target.value.replace(/\D/g, "") })} /></td>
                      {has("cost.view") && <td className="num">{r.est_cost != null ? formatINR(Number(r.est_cost) / Math.max(r.suggested_qty, 1) * qtyOf(r)) : "—"}</td>}
                      <td className="whitespace-nowrap"><button className="text-xs text-brand-700 underline" onClick={() => setOpen(open === r.product_id ? null : r.product_id)}>why?</button>{" "}
                        <button className="text-xs text-slate-500 underline" onClick={() => setDismiss(r)}>not now</button></td>
                    </tr>
                    {open === r.product_id && <tr className="bg-slate-50"><td /><td colSpan={11} className="px-2 py-2 text-xs text-slate-700">{r.explanation}</td><td /></tr>}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
          {rows.length === 0 && <Empty>{showAll ? "No medicines match." : "Nothing needs ordering right now. Tick “include items that need no order” to see everything."}</Empty>}
        </Card>
      )}
      <Modal open={!!dismiss} onClose={() => setDismiss(null)} title={`Not now — ${dismiss?.brand_name ?? ""}`}>
        <DismissForm busy={dismissM.isPending} error={dismissM.error} onSubmit={(days, reason) => dismiss && dismissM.mutate({ r: dismiss, days, reason })} />
      </Modal>
    </>
  );
}

function DismissForm({ onSubmit, busy, error }: { onSubmit: (days: number, reason: string) => void; busy: boolean; error: unknown }) {
  const [days, setDays] = useState("7");
  const [reason, setReason] = useState("");
  return (
    <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); onSubmit(Number(days), reason); }}>
      <p className="text-sm text-slate-600">Hide this suggestion for a while. It comes back automatically and the choice is recorded in the audit log.</p>
      <Field label="Hide for (days)"><select value={days} onChange={(e) => setDays(e.target.value)}>{[1, 3, 7, 14, 30].map((d) => <option key={d}>{d}</option>)}</select></Field>
      <Field label="Reason"><input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. supplier on holiday" /></Field>
      {!!error && <ErrorBox error={error} />}
      <Button type="submit" disabled={busy}>Hide suggestion</Button>
    </form>
  );
}

function PurchaseOrders() {
  const { org, branch, has } = useOrg();
  const qc = useQueryClient();
  const [status, setStatus] = useState("");
  const [reject, setReject] = useState<PO | null>(null);
  const [reason, setReason] = useState("");
  const list = useQuery({
    queryKey: ["pos", org.id, branch.id],
    queryFn: async () => must(await supabase.from("purchase_orders").select("id,po_no,status,note,review_note,created_at,created_by,supplier_id,suppliers(name),purchase_order_lines(id,qty,suggested_qty,product_id,products(brand_name,strength))")
      .eq("org_id", org.id).eq("branch_id", branch.id).order("created_at", { ascending: false }).limit(100) as any) as unknown as PO[],
  });
  const move = useMutation({
    mutationFn: (v: { id: string; status: string; note?: string }) => rpc("set_purchase_order_status", { p_po: v.id, p_status: v.status, p_note: v.note ?? null }),
    onSuccess: () => { setReject(null); setReason(""); qc.invalidateQueries({ queryKey: ["pos"] }); qc.invalidateQueries({ queryKey: ["suggestions"] }); },
  });
  const rows = (list.data ?? []).filter((p) => !status || p.status === status);
  const tone = (s: string) => ({ draft: "slate", approved: "blue", ordered: "amber", received: "green", rejected: "red", cancelled: "red" } as const)[s as "draft"] ?? "slate";
  const exportPo = (p: PO) => downloadCsv(p.purchase_order_lines.map((l) => ({ po_no: p.po_no, supplier: p.suppliers?.name ?? "", medicine: `${l.products?.brand_name ?? ""} ${l.products?.strength ?? ""}`.trim(), qty: l.qty })), `${p.po_no.replace(/\//g, "-")}.csv`);
  return (
    <>
      <div className="flex items-center gap-3"><Field label="Status"><select value={status} onChange={(e) => setStatus(e.target.value)}><option value="">All</option>{["draft", "approved", "ordered", "received", "rejected", "cancelled"].map((s) => <option key={s}>{s}</option>)}</select></Field></div>
      {list.isLoading ? <Loading /> : list.error ? <ErrorBox error={list.error} /> : (
        <div className="space-y-3">
          {rows.map((p) => (
            <Card key={p.id} title={<span>{p.po_no} · {p.suppliers?.name} <Badge tone={tone(p.status)}>{p.status}</Badge></span>}
              actions={<><Button variant="ghost" onClick={() => exportPo(p)}>CSV</Button>
                {p.status === "draft" && has("purchases.approve") && <><Button onClick={() => move.mutate({ id: p.id, status: "approved" })} disabled={move.isPending}>Approve</Button><Button variant="danger" onClick={() => setReject(p)}>Reject</Button></>}
                {p.status === "approved" && has("purchases.create") && <Button onClick={() => move.mutate({ id: p.id, status: "ordered" })}>Mark ordered</Button>}
                {["approved", "ordered"].includes(p.status) && has("stock.receive") && <Button variant="secondary" onClick={() => move.mutate({ id: p.id, status: "received" })}>Mark received</Button>}
                {["draft", "approved", "ordered"].includes(p.status) && <Button variant="ghost" onClick={() => move.mutate({ id: p.id, status: "cancelled", note: "cancelled" })}>Cancel</Button>}</>}>
              <Table head={["Medicine", "Quantity", "Suggested"]}>
                {p.purchase_order_lines.map((l) => <tr key={l.id}><Td>{l.products?.brand_name} {l.products?.strength}</Td><Td num>{l.qty}</Td><Td num>{l.suggested_qty ?? "—"}{l.suggested_qty != null && l.suggested_qty !== l.qty && <span className="ml-1 text-xs text-amber-700">edited</span>}</Td></tr>)}
              </Table>
              {p.review_note && <p className="mt-2 text-xs text-slate-500">Note: {p.review_note}</p>}
              <p className="mt-2 text-xs text-slate-400">Created {new Date(p.created_at).toLocaleString()}. Approved orders count as incoming stock in suggestions; drafts do not. "Mark received" only closes the order — enter the supplier bill under Purchases to add the stock.</p>
            </Card>
          ))}
          {rows.length === 0 && <Empty>No purchase orders yet. Tick suggestions and choose “Create draft PO”.</Empty>}
        </div>
      )}
      {move.error && <ErrorBox error={move.error} />}
      <Modal open={!!reject} onClose={() => setReject(null)} title={`Reject ${reject?.po_no ?? ""}`}>
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); reject && move.mutate({ id: reject.id, status: "rejected", note: reason }); }}>
          <Field label="Reason (required)"><input value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
          <Button type="submit" variant="danger" disabled={reason.trim().length < 3 || move.isPending}>Reject order</Button>
        </form>
      </Modal>
    </>
  );
}
