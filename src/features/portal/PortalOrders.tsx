import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Badge, Button, Card, Empty, ErrorBox, Field, Loading } from "@/components/ui";
import { newIdempotencyKey, rpc } from "@/lib/supabase";
import { formatINR } from "@/lib/money";
import type { PortalLink } from "./PortalApp";

interface CatItem { product_id: string; brand_name: string; strength: string; pack_size: string; price: number | null; availability: "in_stock" | "low" | "out" }
interface POrder { id: string; order_no: string; status: string; note: string | null; review_note: string | null; created_at: string; invoice_no: string | null; lines: { qty: number; product: string }[] }
interface PRequest { id: string; kind: string; invoice_no: string; message: string; status: string; response: string | null }
interface PNote { at: string; kind: string; title: string; detail: string }
interface PInv { id: string; invoice_no: string; status: string }
interface PBundle { items: { product_id: string | null; product_name: string; qty: number }[] }

const tone = (s: string) => (s === "invoiced" || s === "approved" || s === "accepted" ? "green" : s === "rejected" || s === "cancelled" ? "red" : "amber") as "green" | "red" | "amber";
const avail = { in_stock: ["in stock", "green"], low: ["limited", "amber"], out: ["out of stock", "red"] } as const;

/** Catalogue + cart. Orders are requests: the distributor reviews them and nothing is reserved or billed until they do. */
export function OrderTab({ link }: { link: PortalLink }) {
  const qc = useQueryClient();
  const [q, setQ] = useState("");
  const [cart, setCart] = useState<Record<string, { name: string; qty: number }>>({});
  const [note, setNote] = useState("");
  const [idem, setIdem] = useState(newIdempotencyKey);
  const [sent, setSent] = useState<string | null>(null);
  const cat = useQuery({ queryKey: ["p-cat", link.customer_id, q], queryFn: () => rpc<CatItem[]>("portal_catalogue", { p_customer: link.customer_id, p_q: q || null }) });
  const invs = useQuery({ queryKey: ["p-invoices", link.customer_id], queryFn: () => rpc<PInv[]>("portal_invoices", { p_customer: link.customer_id }) });
  const orders = useQuery({ queryKey: ["p-orders", link.customer_id], queryFn: () => rpc<POrder[]>("portal_orders", { p_customer: link.customer_id }) });
  const lines = Object.entries(cart).filter(([, v]) => v.qty > 0);
  const place = useMutation({
    mutationFn: () => rpc<{ order_no: string }>("portal_create_order", { p_customer: link.customer_id, p_lines: lines.map(([id, v]) => ({ product_id: id, qty: v.qty })), p_note: note || null, p_idempotency_key: idem }),
    onSuccess: (r) => { setSent(r.order_no); setCart({}); setNote(""); setIdem(newIdempotencyKey()); qc.invalidateQueries({ queryKey: ["p-orders"] }); qc.invalidateQueries({ queryKey: ["p-notes"] }); },
  });
  const cancel = useMutation({ mutationFn: (id: string) => rpc("portal_cancel_order", { p_order: id }), onSuccess: () => qc.invalidateQueries({ queryKey: ["p-orders"] }) });
  const [reorderErr, setReorderErr] = useState<unknown>(null);
  const setQty = (id: string, name: string, qty: number) => setCart((c) => ({ ...c, [id]: { name, qty: Math.max(0, Math.min(9999, Math.floor(qty) || 0)) } }));
  const reorder = async (invoiceId: string) => {
    setReorderErr(null);
    try {
      const b = await rpc<PBundle>("portal_invoice", { p_invoice: invoiceId });
      setCart((c) => { const n = { ...c }; for (const it of b.items) if (it.product_id) n[it.product_id] = { name: it.product_name, qty: (n[it.product_id]?.qty ?? 0) + Number(it.qty) }; return n; });
      setSent(null);
    } catch (e) { setReorderErr(e); }
  };
  return (
    <>
      <Card title="Place an order">
        <p className="mb-2 text-xs text-slate-500">Prices are standard rates before GST and may differ on your invoice. {link.org_name} reviews every order — nothing is billed or reserved until they confirm.</p>
        <input aria-label="Search medicines" placeholder="Search medicine, generic or composition" value={q} onChange={(e) => setQ(e.target.value)} />
        {cat.isLoading ? <Loading /> : cat.error ? <ErrorBox error={cat.error} /> : (
          <ul className="mt-2 divide-y text-sm">
            {cat.data?.map((p) => (
              <li key={p.product_id} className="flex items-center justify-between gap-2 py-2">
                <div className="min-w-0"><div className="truncate font-medium">{p.brand_name} {p.strength}</div>
                  <div className="text-xs text-slate-500">{p.pack_size} · {p.price != null ? formatINR(p.price) : "price on request"} · <Badge tone={avail[p.availability][1]}>{avail[p.availability][0]}</Badge></div></div>
                <input aria-label={`Quantity ${p.brand_name}`} className="w-20 text-right" inputMode="numeric" value={cart[p.product_id]?.qty || ""} placeholder="0"
                  onChange={(e) => setQty(p.product_id, `${p.brand_name} ${p.strength}`, Number(e.target.value.replace(/\D/g, "")))} />
              </li>
            ))}
          </ul>
        )}
        {cat.data?.length === 0 && <Empty>No medicines match.</Empty>}
      </Card>
      {lines.length > 0 && (
        <Card title={`Your order (${lines.length} item${lines.length > 1 ? "s" : ""})`}>
          <ul className="divide-y text-sm">{lines.map(([id, v]) => <li key={id} className="flex justify-between py-1.5"><span>{v.name}</span><span className="flex items-center gap-2 tabular-nums">× {v.qty}<button className="text-xs text-red-700 underline" onClick={() => setQty(id, v.name, 0)}>remove</button></span></li>)}</ul>
          <Field label="Note for the distributor (optional)"><input maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
          <Button className="mt-3" disabled={place.isPending} onClick={() => place.mutate()}>{place.isPending ? "Sending…" : "Send order"}</Button>
          {place.error && <div className="mt-2"><ErrorBox error={place.error} /></div>}
        </Card>
      )}
      {sent && <p role="status" className="rounded bg-emerald-50 p-2 text-sm text-emerald-800">Order {sent} sent to {link.org_name}. You can cancel it below until they start reviewing it.</p>}
      <Card title="Order again from an invoice">
        {invs.data?.filter((i) => i.status === "final").slice(0, 5).map((i) => (
          <div key={i.id} className="flex items-center justify-between py-1.5 text-sm"><span>{i.invoice_no}</span><Button variant="secondary" onClick={() => reorder(i.id)}>Add items to order</Button></div>
        ))}
        {invs.data?.length === 0 && <Empty>No past invoices to repeat.</Empty>}
        {!!reorderErr && <ErrorBox error={reorderErr} />}
      </Card>
      <Card title="Your orders">
        {orders.data?.map((o) => (
          <div key={o.id} className="border-b py-2 text-sm last:border-0">
            <div className="flex items-center justify-between"><b>{o.order_no}</b><Badge tone={tone(o.status)}>{o.status}</Badge></div>
            <div className="text-xs text-slate-600">{o.lines.map((l) => `${l.product} × ${l.qty}`).join(", ")}</div>
            {o.invoice_no && <div className="text-xs text-emerald-700">Billed as {o.invoice_no}</div>}
            {o.review_note && <div className="text-xs text-slate-600">Note: {o.review_note}</div>}
            {o.status === "submitted" && <button className="mt-1 text-xs text-red-700 underline" disabled={cancel.isPending} onClick={() => cancel.mutate(o.id)}>Cancel order</button>}
          </div>
        ))}
        {orders.data?.length === 0 && <Empty>No orders yet.</Empty>}
        {cancel.error && <ErrorBox error={cancel.error} />}
      </Card>
    </>
  );
}

/** Return / correction requests tied to a specific invoice. Staff decide; nothing changes in the books from here. */
export function RequestCard({ link, invoiceId, invoiceNo }: { link: PortalLink; invoiceId: string; invoiceNo: string }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState("return");
  const [msg, setMsg] = useState("");
  const [idem, setIdem] = useState(newIdempotencyKey);
  const send = useMutation({
    mutationFn: () => rpc("portal_create_request", { p_customer: link.customer_id, p_invoice: invoiceId, p_kind: kind, p_message: msg, p_idempotency_key: idem }),
    onSuccess: () => { setOpen(false); setMsg(""); setIdem(newIdempotencyKey()); qc.invalidateQueries({ queryKey: ["p-requests"] }); },
  });
  if (!open) return <Button variant="secondary" onClick={() => setOpen(true)}>Report issue</Button>;
  return (
    <form className="mt-2 w-full space-y-2 rounded bg-slate-50 p-2 text-sm" onSubmit={(e) => { e.preventDefault(); send.mutate(); }}>
      <div className="font-medium">Issue with {invoiceNo}</div>
      <select aria-label="Type" value={kind} onChange={(e) => setKind(e.target.value)}><option value="return">I want to return items</option><option value="correction">There is a mistake in the invoice</option></select>
      <textarea aria-label="What happened" rows={3} maxLength={1000} placeholder="Which medicine, how many, and what went wrong" value={msg} onChange={(e) => setMsg(e.target.value)} />
      <div className="flex gap-2"><Button type="submit" disabled={msg.trim().length < 5 || send.isPending}>Send</Button><Button type="button" variant="secondary" onClick={() => setOpen(false)}>Close</Button></div>
      {send.error && <ErrorBox error={send.error} />}
    </form>
  );
}

export function RequestsAndNotes({ link }: { link: PortalLink }) {
  const reqs = useQuery({ queryKey: ["p-requests", link.customer_id], queryFn: () => rpc<PRequest[]>("portal_requests_list", { p_customer: link.customer_id }) });
  const notes = useQuery({ queryKey: ["p-notes", link.customer_id], queryFn: () => rpc<PNote[]>("portal_notifications", { p_customer: link.customer_id }) });
  return (
    <>
      <Card title="Your return / correction requests">
        {reqs.data?.map((r) => (
          <div key={r.id} className="border-b py-2 text-sm last:border-0">
            <div className="flex items-center justify-between"><span>{r.kind} · {r.invoice_no}</span><Badge tone={tone(r.status)}>{r.status}</Badge></div>
            <div className="text-xs text-slate-600">{r.message}</div>
            {r.response && <div className="text-xs text-slate-800">Reply: {r.response}</div>}
          </div>
        ))}
        {reqs.data?.length === 0 && <Empty>None. Use “Report issue” on an invoice.</Empty>}
      </Card>
      <Card title="Recent activity (last 30 days)">
        <ul className="divide-y text-sm">
          {notes.data?.map((n, i) => <li key={i} className="py-1.5"><div className="font-medium">{n.title}</div><div className="text-xs text-slate-500">{n.at.slice(0, 10).split("-").reverse().join("/")}{n.detail ? ` · ${n.detail}` : ""}</div></li>)}
        </ul>
        {notes.data?.length === 0 && <Empty>Nothing new.</Empty>}
      </Card>
    </>
  );
}
