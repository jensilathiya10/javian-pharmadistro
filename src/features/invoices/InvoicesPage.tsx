import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useOrg } from "@/features/auth/AuthProvider";
import { Badge, Button, Card, Empty, ErrorBox, Field, Loading, Modal, Table, Td } from "@/components/ui";
import { must, newIdempotencyKey, rpc, supabase } from "@/lib/supabase";
import { INVOICE_ITEM_COLS } from "@/lib/columns";
import { formatINR, money } from "@/lib/money";
import { downloadBlob, printBlob } from "@/lib/invoicePdf";
import { shareOnWhatsApp, storeInvoicePdf } from "./invoiceService";
import { classifyError, ERROR_TEXT, listView } from "@/lib/listState";
import type { Invoice, InvoiceItem } from "@/types/db";

const due = (i: Invoice) => money(i.grand_total).minus(i.paid_amount).minus(i.credited_amount);

const PAGE = 25;

export default function InvoicesPage() {
  const { org, has } = useOrg();
  const canView = has("sales.view");
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<"" | "final" | "cancelled">("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [page, setPage] = useState(0);
  const [open, setOpen] = useState<Invoice | null>(null);
  const hasFilters = !!(search.trim() || status || from || to);
  const resetPage = <T,>(set: (v: T) => void) => (v: T) => { set(v); setPage(0); };
  const list = useQuery({
    queryKey: ["invoices", org.id, search, status, from, to, page],
    enabled: canView,
    retry: false,
    placeholderData: (prev) => prev,
    queryFn: async () => {
      let q = supabase.from("invoices").select("*", { count: "exact" }).eq("org_id", org.id).order("created_at", { ascending: false }).range(page * PAGE, page * PAGE + PAGE - 1);
      const s = search.replace(/[,()%*\\]/g, " ").trim();
      if (s) q = q.or(`invoice_no.ilike.%${s}%,customer_name.ilike.%${s}%`);
      if (status) q = q.eq("status", status);
      if (from) q = q.gte("invoice_date", from);
      if (to) q = q.lte("invoice_date", to);
      const res = await q;
      if (res.error) throw res.error;
      return { rows: (res.data ?? []) as Invoice[], total: res.count ?? 0 };
    },
  });
  const rows = list.data?.rows ?? [];
  const total = list.data?.total ?? 0;
  const view = listView({ canView, isLoading: list.isLoading, error: list.error, rowCount: rows.length, hasFilters });
  const kind = list.error ? classifyError(list.error) : null;
  const clear = () => { setSearch(""); setStatus(""); setFrom(""); setTo(""); setPage(0); };
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="mr-auto text-xl font-semibold">Invoices</h1>
        {canView && <>
          <input placeholder="Search invoice no. or retailer" aria-label="Search invoices" className="w-64" value={search} onChange={(e) => resetPage(setSearch)(e.target.value)} />
          <select aria-label="Status" value={status} onChange={(e) => resetPage(setStatus)(e.target.value as typeof status)}><option value="">All statuses</option><option value="final">Issued</option><option value="cancelled">Cancelled</option></select>
          <label className="text-sm">From <input type="date" value={from} max={to || undefined} onChange={(e) => resetPage(setFrom)(e.target.value)} /></label>
          <label className="text-sm">To <input type="date" value={to} min={from || undefined} onChange={(e) => resetPage(setTo)(e.target.value)} /></label>
        </>}
      </div>
      <Card>
        {view === "loading" && <Loading />}
        {view === "denied" && <div role="alert" className="p-6 text-center text-sm text-slate-700"><b>No access.</b><p className="mt-1">{ERROR_TEXT.denied}</p></div>}
        {view === "error" && (
          <div role="alert" className="space-y-3 p-6 text-center text-sm text-slate-700">
            <p>{ERROR_TEXT[kind ?? "server"]}</p>
            <Button variant="secondary" onClick={() => list.refetch()} disabled={list.isFetching}>{list.isFetching ? "Trying…" : "Try again"}</Button>
          </div>
        )}
        {view === "empty" && <Empty>No invoices yet. Invoices you create in Wholesale billing or the Pharmacy counter will appear here.</Empty>}
        {view === "no-match" && <div className="p-6 text-center text-sm text-slate-600">No invoices match these filters. <button className="text-brand-700 underline" onClick={clear}>Clear filters</button></div>}
        {view === "results" && (
          <>
            <Table head={["Invoice", "Date", "Retailer", "Total", "Due", "Status", ""]}>
              {rows.map((i) => (
                <tr key={i.id} className="hover:bg-slate-50">
                  <Td className="font-medium">{i.invoice_no}</Td><Td>{i.invoice_date}</Td><Td>{i.customer_name}</Td>
                  <Td num>{formatINR(i.grand_total)}</Td><Td num>{i.status === "final" ? formatINR(due(i)) : "—"}</Td>
                  <Td>{i.status === "cancelled" ? <Badge tone="red">cancelled</Badge> : due(i).lte(0) ? <Badge tone="green">PAID</Badge> : money(i.paid_amount).gt(0) || money(i.credited_amount).gt(0) ? <Badge tone="blue">PARTIAL</Badge> : <Badge tone="amber">UNPAID</Badge>}</Td>
                  <Td><Button variant="secondary" onClick={() => setOpen(i)}>Open</Button></Td>
                </tr>
              ))}
            </Table>
            <div className="mt-3 flex items-center justify-between text-sm text-slate-600">
              <span>Showing {page * PAGE + 1}–{page * PAGE + rows.length} of {total}</span>
              <span className="flex gap-2"><Button variant="secondary" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</Button><Button variant="secondary" disabled={(page + 1) * PAGE >= total} onClick={() => setPage(page + 1)}>Next</Button></span>
            </div>
          </>
        )}
      </Card>
      {open && <InvoiceDetail invoice={open} onClose={() => setOpen(null)} canCancel={has("sales.cancel")} canReturn={has("sales.return")} />}
    </div>
  );
}

function InvoiceDetail({ invoice, onClose, canCancel, canReturn }: { invoice: Invoice; onClose: () => void; canCancel: boolean; canReturn: boolean }) {
  const qc = useQueryClient();
  const items = useQuery({
    queryKey: ["invoice-items", invoice.id],
    queryFn: async () => must(await supabase.from("invoice_items").select(INVOICE_ITEM_COLS).eq("invoice_id", invoice.id).order("line_no")) as InvoiceItem[],
  });
  const returnsRes = useQuery({
    queryKey: ["invoice-returns", invoice.id],
    queryFn: async () => must(await supabase.from("sales_returns").select("credit_note_no,credit_note_date,total,reason").eq("invoice_id", invoice.id)) as
      { credit_note_no: string; credit_note_date: string; total: number; reason: string }[],
  });
  const [mode, setMode] = useState<"view" | "cancel" | "return">("view");
  const [reason, setReason] = useState("");
  const [qtys, setQtys] = useState<Record<string, { qty: string; restock: boolean }>>({});
  const [idem] = useState(newIdempotencyKey);
  const [info, setInfo] = useState<string | null>(null);
  const done = () => { qc.invalidateQueries(); onClose(); };

  const cancel = useMutation({ mutationFn: () => rpc("cancel_invoice", { p_invoice: invoice.id, p_reason: reason }), onSuccess: done });
  const ret = useMutation({
    mutationFn: () => rpc("create_sales_return", {
      p_invoice: invoice.id, p_reason: reason, p_idempotency_key: idem,
      p_items: Object.entries(qtys).filter(([, v]) => parseInt(v.qty || "0", 10) > 0).map(([id, v]) => ({ invoice_item_id: id, qty: parseInt(v.qty, 10), restock: v.restock })),
    }),
    onSuccess: done,
  });
  const file = useMutation({
    mutationFn: async (kind: "print" | "download" | "whatsapp") => {
      setInfo(null);
      if (kind === "whatsapp") { await shareOnWhatsApp(invoice.id); setInfo("WhatsApp opened with a prefilled message — press send there. The PDF is shared as an expiring link, not attached."); return; }
      const { blob } = await storeInvoicePdf(invoice.id);
      if (kind === "print") printBlob(blob); else downloadBlob(blob, `${invoice.invoice_no.replace(/\//g, "-")}.pdf`);
    },
  });

  return (
    <Modal open onClose={onClose} title={`Invoice ${invoice.invoice_no}`} wide>
      <div className="space-y-3 text-sm">
        <div className="flex flex-wrap justify-between gap-2">
          <div><b>{invoice.customer_name}</b><div className="text-slate-500">{invoice.invoice_date} · {invoice.supply_type === "intra" ? "CGST+SGST" : "IGST"}</div></div>
          <div className="text-right"><div className="text-lg font-semibold">{formatINR(invoice.grand_total)}</div>
            {invoice.status === "final" && <div className="text-slate-500">Paid {formatINR(invoice.paid_amount)} · Credited {formatINR(invoice.credited_amount)} · Due {formatINR(due(invoice))}</div>}</div>
        </div>
        {invoice.status === "cancelled" && <p className="rounded bg-red-50 p-2 text-red-800">Cancelled: {invoice.cancel_reason}</p>}
        {items.isLoading ? <Loading /> : (
          <Table head={["Item", "Batch", "Qty", "Free", "Rate", "Taxable", "GST", "Total", mode === "return" ? "Return qty" : ""]}>
            {items.data?.map((it) => (
              <tr key={it.id}>
                <Td>{it.product_name}</Td><Td>{it.batch_no}</Td><Td num>{it.qty}</Td><Td num>{it.free_qty || ""}</Td><Td num>{formatINR(it.rate, false)}</Td>
                <Td num>{formatINR(it.taxable_value, false)}</Td><Td num>{Number(it.gst_rate)}%</Td><Td num>{formatINR(it.line_total, false)}</Td>
                <Td>{mode === "return" && it.qty > 0 && (
                  <span className="flex items-center gap-2">
                    <input className="w-16" inputMode="numeric" aria-label={`Return qty ${it.product_name}`} value={qtys[it.id]?.qty ?? ""} max={it.qty}
                      onChange={(e) => setQtys({ ...qtys, [it.id]: { qty: e.target.value.replace(/\D/g, ""), restock: qtys[it.id]?.restock ?? true } })} />
                    <label className="text-xs"><input type="checkbox" checked={qtys[it.id]?.restock ?? true} onChange={(e) => setQtys({ ...qtys, [it.id]: { qty: qtys[it.id]?.qty ?? "", restock: e.target.checked } })} /> restock</label>
                  </span>)}</Td>
              </tr>
            ))}
          </Table>
        )}
        {returnsRes.data && returnsRes.data.length > 0 && (
          <div className="rounded bg-slate-50 p-2"><b>Credit notes</b>{returnsRes.data.map((r) => <div key={r.credit_note_no}>{r.credit_note_no} · {r.credit_note_date} · {formatINR(r.total)} · {r.reason}</div>)}</div>
        )}

        {mode !== "view" && (
          <div className="space-y-2 rounded border border-amber-200 bg-amber-50 p-3">
            <Field label={mode === "cancel" ? "Reason for cancelling (required, audited)" : "Reason for return (required)"}>
              <input value={reason} onChange={(e) => setReason(e.target.value)} autoFocus />
            </Field>
            {mode === "cancel" && <p className="text-xs">Cancelling reverses stock and the ledger entry; the invoice stays on record. It is blocked when payments or credit notes exist.</p>}
            {mode === "return" && <p className="text-xs">A credit note is raised with GST reversed proportionally and the retailer ledger is credited.</p>}
            <div className="flex gap-2">
              {mode === "cancel"
                ? <Button variant="danger" disabled={reason.trim().length < 3 || cancel.isPending} onClick={() => cancel.mutate()}>Confirm cancellation</Button>
                : <Button disabled={reason.trim().length < 3 || ret.isPending || !Object.values(qtys).some((v) => parseInt(v.qty || "0", 10) > 0)} onClick={() => ret.mutate()}>Create credit note</Button>}
              <Button variant="ghost" onClick={() => setMode("view")}>Back</Button>
            </div>
            {(cancel.error || ret.error) && <ErrorBox error={cancel.error ?? ret.error} />}
          </div>
        )}

        <div className="flex flex-wrap gap-2 border-t pt-3">
          <Button onClick={() => file.mutate("print")} disabled={file.isPending}>Print</Button>
          <Button variant="secondary" onClick={() => file.mutate("download")} disabled={file.isPending}>Download PDF</Button>
          <Button variant="secondary" onClick={() => file.mutate("whatsapp")} disabled={file.isPending}>WhatsApp link</Button>
          {invoice.status === "final" && canReturn && <Button variant="secondary" onClick={() => setMode("return")}>Sales return</Button>}
          {invoice.status === "final" && canCancel && <Button variant="danger" onClick={() => setMode("cancel")}>Cancel invoice</Button>}
        </div>
        {file.error && <ErrorBox error={file.error} />}
        {info && <p role="status" className="text-emerald-700">{info}</p>}
      </div>
    </Modal>
  );
}
