import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { useOrg } from "@/features/auth/AuthProvider";
import { Badge, Button, Card, Empty, ErrorBox, Field, Loading, Modal } from "@/components/ui";
import { must, newIdempotencyKey, rpc, supabase } from "@/lib/supabase";
import { formatINR } from "@/lib/money";
import type { Customer, ProductHit } from "@/types/db";

type Tab = "today" | "retailers" | "order" | "orders";
interface OrderRow { id: string; order_no: string; status: string; note: string | null; review_note: string | null; created_at: string; customers: { name: string } | null; sales_order_lines: { id: string; qty: number; products: { brand_name: string; strength: string } | null }[] }
interface Visit { id: string; visited_at: string; note: string | null; next_followup: string | null; customer_id: string; customers: { name: string } | null }
interface Line { product: ProductHit; qty: number }

const STATUS_TONE = { draft: "slate", submitted: "amber", approved: "green", rejected: "red", invoiced: "blue", cancelled: "red" } as const;

/** Phone-first workspace for a salesperson: only their retailers, order entry, visit notes and order tracking. */
export default function FieldSalesPage() {
  const { org, branch, has } = useOrg();
  const qc = useQueryClient();
  const [tab, setTab] = useState<Tab>("today");
  const [customerId, setCustomerId] = useState("");
  const [online, setOnline] = useState(navigator.onLine);
  const [visitFor, setVisitFor] = useState<Customer | null>(null);
  useEffect(() => {
    const on = () => setOnline(true), off = () => setOnline(false);
    window.addEventListener("online", on); window.addEventListener("offline", off);
    return () => { window.removeEventListener("online", on); window.removeEventListener("offline", off); };
  }, []);

  const customers = useQuery({ queryKey: ["field-customers", org.id], queryFn: async () => must(await supabase.from("customers").select("id,name,phone,address,gstin,credit_limit,credit_days,is_active,org_id,state_code,drug_license_no").eq("org_id", org.id).eq("is_walkin", false).eq("is_active", true).order("name")) as Customer[] });
  const balances = useQuery({
    queryKey: ["field-balances", org.id], enabled: has("ledger.view"),
    queryFn: async () => new Map((must(await supabase.from("customer_balances").select("customer_id,balance").eq("org_id", org.id)) as { customer_id: string; balance: number }[]).map((b) => [b.customer_id, b.balance])),
  });
  const orders = useQuery({
    queryKey: ["field-orders", org.id],
    queryFn: async () => must(await supabase.from("sales_orders").select("id,order_no,status,note,review_note,created_at,customers(name),sales_order_lines(id,qty,products(brand_name,strength))" as any).eq("org_id", org.id).order("created_at", { ascending: false }).limit(60)) as unknown as OrderRow[],
  });
  const visits = useQuery({
    queryKey: ["field-visits", org.id],
    queryFn: async () => must(await supabase.from("customer_visits").select("id,visited_at,note,next_followup,customer_id,customers(name)" as any).eq("org_id", org.id).order("visited_at", { ascending: false }).limit(100)) as unknown as Visit[],
  });

  const today = new Date().toISOString().slice(0, 10);
  const followups = useMemo(() => {
    const latest = new Map<string, Visit>();
    for (const v of visits.data ?? []) if (!latest.has(v.customer_id)) latest.set(v.customer_id, v);
    return [...latest.values()].filter((v) => v.next_followup && v.next_followup <= today).sort((a, b) => (a.next_followup! < b.next_followup! ? -1 : 1));
  }, [visits.data, today]);
  const todayOrders = (orders.data ?? []).filter((o) => o.created_at.slice(0, 10) === today);
  const todayVisits = (visits.data ?? []).filter((v) => v.visited_at.slice(0, 10) === today);
  const tabs: [Tab, string][] = [["today", "Today"], ["retailers", "Retailers"], ["order", "New order"], ["orders", "My orders"]];

  return (
    <div className="mx-auto max-w-2xl space-y-3">
      {!online && <div role="alert" className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">You are offline. Orders cannot be saved until the connection returns — nothing you type here is stored for later yet.</div>}
      <nav className="sticky top-0 z-10 -mx-3 flex gap-1 bg-slate-50 px-3 pb-2 pt-1" aria-label="Field sales">
        {tabs.map(([k, l]) => <button key={k} onClick={() => setTab(k)} aria-current={tab === k}
          className={clsx("flex-1 rounded-lg px-2 py-3 text-sm font-medium", tab === k ? "bg-brand-600 text-white" : "border border-slate-300 bg-white text-slate-700")}>{l}</button>)}
      </nav>

      {tab === "today" && (
        <>
          <div className="grid grid-cols-3 gap-2 text-center">
            <Card><div className="text-2xl font-bold">{todayOrders.length}</div><div className="text-xs text-slate-500">orders today</div></Card>
            <Card><div className="text-2xl font-bold">{todayVisits.length}</div><div className="text-xs text-slate-500">visits logged</div></Card>
            <Card><div className="text-2xl font-bold">{(orders.data ?? []).filter((o) => o.status === "submitted").length}</div><div className="text-xs text-slate-500">awaiting approval</div></Card>
          </div>
          <Card title="Follow-ups due">
            {visits.isLoading ? <Loading /> : followups.length === 0 ? <Empty>No follow-ups due.</Empty> : (
              <ul className="divide-y">{followups.map((v) => (
                <li key={v.id} className="flex items-center justify-between gap-2 py-3"><div><div className="font-medium">{v.customers?.name}</div><div className="text-xs text-slate-500">due {v.next_followup} · {v.note}</div></div>
                  <Button onClick={() => { setCustomerId(v.customer_id); setTab("order"); }}>Order</Button></li>))}</ul>
            )}
          </Card>
          <Card title="Today's summary"><p className="text-sm text-slate-600">{todayOrders.length} order(s) taken, {todayVisits.length} visit(s) logged, {(customers.data ?? []).length} assigned retailer(s).</p></Card>
        </>
      )}

      {tab === "retailers" && <Retailers customers={customers.data ?? []} loading={customers.isLoading} balances={balances.data} onOrder={(id) => { setCustomerId(id); setTab("order"); }} onVisit={setVisitFor} />}
      {tab === "order" && <NewOrder customers={customers.data ?? []} customerId={customerId} setCustomerId={setCustomerId} branchId={branch.id} orgId={org.id}
        onDone={() => { qc.invalidateQueries({ queryKey: ["field-orders"] }); setTab("orders"); }} online={online} />}
      {tab === "orders" && <MyOrders orders={orders.data ?? []} loading={orders.isLoading} />}

      {visitFor && <VisitModal customer={visitFor} onClose={() => setVisitFor(null)} onSaved={() => { setVisitFor(null); qc.invalidateQueries({ queryKey: ["field-visits"] }); }} />}
    </div>
  );
}

function Retailers({ customers, loading, balances, onOrder, onVisit }: { customers: Customer[]; loading: boolean; balances?: Map<string, number>; onOrder: (id: string) => void; onVisit: (c: Customer) => void }) {
  const [s, setS] = useState("");
  const list = customers.filter((c) => !s || `${c.name} ${c.phone ?? ""} ${c.address ?? ""}`.toLowerCase().includes(s.toLowerCase()));
  return (
    <>
      <input className="w-full py-3 text-base" placeholder="Search retailer, phone or area" aria-label="Search retailers" value={s} onChange={(e) => setS(e.target.value)} />
      {loading ? <Loading /> : list.map((c) => (
        <Card key={c.id}>
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0"><div className="font-semibold">{c.name}</div><div className="truncate text-xs text-slate-500">{c.address}</div>
              {c.phone && <a className="text-sm text-brand-700 underline" href={`tel:${c.phone}`}>{c.phone}</a>}</div>
            {balances && <div className="text-right text-sm"><div className="text-xs text-slate-500">Outstanding</div><div className="font-semibold tabular-nums">{formatINR(balances.get(c.id) ?? 0)}</div></div>}
          </div>
          <div className="mt-3 flex gap-2"><Button className="flex-1 py-3" onClick={() => onOrder(c.id)}>Take order</Button><Button variant="secondary" className="flex-1 py-3" onClick={() => onVisit(c)}>Log visit</Button></div>
        </Card>
      ))}
      {!loading && list.length === 0 && <Empty>{customers.length === 0 ? "No retailers are assigned to you yet. Ask your manager." : "No match."}</Empty>}
    </>
  );
}

function NewOrder({ customers, customerId, setCustomerId, branchId, orgId, onDone, online }: { customers: Customer[]; customerId: string; setCustomerId: (v: string) => void; branchId: string; orgId: string; onDone: () => void; online: boolean }) {
  const [q, setQ] = useState("");
  const [dq, setDq] = useState("");
  const [lines, setLines] = useState<Line[]>([]);
  const [note, setNote] = useState("");
  const [key, setKey] = useState(newIdempotencyKey);
  const [done, setDone] = useState<string | null>(null);
  useEffect(() => { const t = setTimeout(() => setDq(q.trim()), 200); return () => clearTimeout(t); }, [q]);
  const hits = useQuery({ queryKey: ["field-search", orgId, branchId, dq], enabled: dq.length > 0, placeholderData: (p) => p,
    queryFn: () => rpc<ProductHit[]>("search_products", { p_org: orgId, p_branch: branchId, p_q: dq, p_limit: 8 }) });
  const save = useMutation({
    mutationFn: (submit: boolean) => rpc<{ order_no: string; status: string }>("create_sales_order", { p_branch: branchId, p_customer: customerId, p_note: note || null, p_idempotency_key: key, p_submit: submit,
      p_lines: lines.map((l) => ({ product_id: l.product.product_id, qty: l.qty })) }),
    onSuccess: (r) => { setDone(`${r.order_no} saved as ${r.status}.`); setLines([]); setNote(""); setKey(newIdempotencyKey()); setTimeout(onDone, 1200); },
  });
  const add = (p: ProductHit) => { setQ(""); setLines((ls) => ls.some((l) => l.product.product_id === p.product_id) ? ls.map((l) => l.product.product_id === p.product_id ? { ...l, qty: l.qty + 1 } : l) : [...ls, { product: p, qty: 1 }]); };
  const valid = !!customerId && lines.length > 0 && lines.every((l) => l.qty > 0);

  return (
    <>
      <Field label="Retailer"><select className="py-3 text-base" value={customerId} onChange={(e) => setCustomerId(e.target.value)}><option value="">Select retailer…</option>{customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
      <div className="relative">
        <input className="w-full py-3 text-base" placeholder="Search medicine to add" aria-label="Medicine search" value={q} onChange={(e) => setQ(e.target.value)} />
        {q && hits.data && hits.data.length > 0 && (
          <ul className="absolute z-10 mt-1 max-h-72 w-full overflow-auto rounded-lg border bg-white shadow-lg">
            {hits.data.map((p) => (
              <li key={p.product_id}><button className="flex w-full items-center justify-between gap-2 px-3 py-3 text-left" onClick={() => add(p)}>
                <span><b>{p.brand_name}</b> {p.strength}<span className="block text-xs text-slate-500">{p.pack_size}</span></span>
                {p.available_qty > 0 ? <Badge tone="green">{p.available_qty} avail</Badge> : <Badge tone="red">out of stock</Badge>}</button></li>
            ))}
          </ul>
        )}
      </div>
      <Card title={`Order lines (${lines.length})`}>
        {lines.length === 0 ? <Empty>Search a medicine above to add it.</Empty> : (
          <ul className="divide-y">{lines.map((l, i) => (
            <li key={l.product.product_id} className="flex items-center justify-between gap-2 py-3">
              <div className="min-w-0"><div className="truncate font-medium">{l.product.brand_name} {l.product.strength}</div><div className="text-xs text-slate-500">{l.product.pack_size} · {l.product.available_qty} available now</div></div>
              <div className="flex items-center gap-1">
                <button aria-label="Decrease" className="size-10 rounded-lg border text-lg" onClick={() => setLines((ls) => ls.map((x, j) => j === i ? { ...x, qty: Math.max(1, x.qty - 1) } : x))}>−</button>
                <input aria-label={`Quantity ${l.product.brand_name}`} className="w-16 py-2 text-center text-base" inputMode="numeric" value={l.qty} onChange={(e) => setLines((ls) => ls.map((x, j) => j === i ? { ...x, qty: parseInt(e.target.value.replace(/\D/g, "") || "0", 10) } : x))} />
                <button aria-label="Increase" className="size-10 rounded-lg border text-lg" onClick={() => setLines((ls) => ls.map((x, j) => j === i ? { ...x, qty: x.qty + 1 } : x))}>+</button>
                <button aria-label="Remove" className="size-10 text-slate-400" onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}>✕</button>
              </div>
            </li>))}</ul>
        )}
      </Card>
      <input className="w-full py-3" placeholder="Note for the office (optional)" aria-label="Order note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} />
      {save.error && <ErrorBox error={save.error} />}
      {done && <p role="status" className="rounded-md bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{done}</p>}
      <div className="flex gap-2">
        <Button variant="secondary" className="flex-1 py-3" disabled={!valid || save.isPending || !online} onClick={() => save.mutate(false)}>Save draft</Button>
        <Button className="flex-1 py-3" disabled={!valid || save.isPending || !online} onClick={() => save.mutate(true)}>Submit order</Button>
      </div>
      <p className="text-xs text-slate-500">Availability is what is in stock right now. Stock is held for this order only once the office approves it, and prices are applied by the office when the invoice is made.</p>
    </>
  );
}

function MyOrders({ orders, loading }: { orders: OrderRow[]; loading: boolean }) {
  const qc = useQueryClient();
  const act = useMutation({
    mutationFn: (v: { id: string; kind: "submit" | "cancel" }) => v.kind === "submit" ? rpc("submit_sales_order", { p_order: v.id }) : rpc("cancel_sales_order", { p_order: v.id, p_reason: "cancelled by salesman" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["field-orders"] }),
  });
  if (loading) return <Loading />;
  return (
    <>
      {act.error && <ErrorBox error={act.error} />}
      {orders.map((o) => (
        <Card key={o.id} title={<span>{o.order_no} <Badge tone={STATUS_TONE[o.status as keyof typeof STATUS_TONE]}>{o.status}</Badge></span>}>
          <div className="text-sm font-medium">{o.customers?.name}</div>
          <ul className="my-2 text-sm text-slate-600">{o.sales_order_lines.map((l) => <li key={l.id}>{l.qty} × {l.products?.brand_name} {l.products?.strength}</li>)}</ul>
          {o.review_note && <p className="text-xs text-slate-500">Office note: {o.review_note}</p>}
          <div className="mt-2 flex gap-2">
            {o.status === "draft" && <Button className="flex-1 py-3" onClick={() => act.mutate({ id: o.id, kind: "submit" })} disabled={act.isPending}>Submit</Button>}
            {["draft", "submitted"].includes(o.status) && <Button variant="secondary" className="flex-1 py-3" onClick={() => act.mutate({ id: o.id, kind: "cancel" })} disabled={act.isPending}>Cancel</Button>}
          </div>
        </Card>
      ))}
      {orders.length === 0 && <Empty>No orders yet.</Empty>}
    </>
  );
}

function VisitModal({ customer, onClose, onSaved }: { customer: Customer; onClose: () => void; onSaved: () => void }) {
  const [note, setNote] = useState("");
  const [next, setNext] = useState("");
  const save = useMutation({ mutationFn: () => rpc("log_visit", { p_customer: customer.id, p_note: note || null, p_next_followup: next || null }), onSuccess: onSaved });
  return (
    <Modal open onClose={onClose} title={`Visit — ${customer.name}`}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <Field label="Notes"><input className="py-3" value={note} onChange={(e) => setNote(e.target.value)} placeholder="What was discussed?" /></Field>
        <Field label="Follow-up on (optional)"><input className="py-3" type="date" min={new Date().toISOString().slice(0, 10)} value={next} onChange={(e) => setNext(e.target.value)} /></Field>
        {save.error && <ErrorBox error={save.error} />}
        <Button type="submit" className="w-full py-3" disabled={save.isPending}>Save visit</Button>
      </form>
    </Modal>
  );
}
