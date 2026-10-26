import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useOrg } from "@/features/auth/AuthProvider";
import { Button, Card, Empty, ErrorBox, Field, Loading, Modal, Table, Td } from "@/components/ui";
import { must, newIdempotencyKey, rpc, supabase } from "@/lib/supabase";
import { formatINR, money } from "@/lib/money";
import { downloadCsv } from "@/lib/export";
import type { Supplier } from "@/types/db";

interface PLine { key: string; label: string; productId: string; batch_no: string; mfg_date: string; expiry_date: string; mrp: string; ptr: string; cost: string; qty: string; free_qty: string }
const blank = (): PLine => ({ key: Math.random().toString(36).slice(2), label: "", productId: "", batch_no: "", mfg_date: "", expiry_date: "", mrp: "", ptr: "", cost: "", qty: "", free_qty: "" });

export default function PurchasesPage() {
  const { org, branch } = useOrg();
  const qc = useQueryClient();
  const [kind, setKind] = useState<"purchase" | "opening">("purchase");
  const [supplierId, setSupplierId] = useState("");
  const [invNo, setInvNo] = useState("");
  const [invDate, setInvDate] = useState(new Date().toISOString().slice(0, 10));
  const [lines, setLines] = useState<PLine[]>([blank()]);
  const [done, setDone] = useState<string | null>(null);

  const suppliers = useQuery({ queryKey: ["suppliers", org.id], queryFn: async () => must(await supabase.from("suppliers").select("*").eq("org_id", org.id).order("name")) as Supplier[] });
  const products = useQuery({ queryKey: ["products-lite", org.id], queryFn: async () => must(await supabase.from("products").select("id,brand_name,strength,pack_size").eq("org_id", org.id).eq("is_active", true).order("brand_name")) as { id: string; brand_name: string; strength: string; pack_size: string }[] });
  const labelOf = (p: { brand_name: string; strength: string; pack_size: string }) => `${p.brand_name} ${p.strength} ${p.pack_size}`.replace(/\s+/g, " ").trim();

  const set = (key: string, patch: Partial<PLine>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const total = lines.reduce((a, l) => a.plus(money(l.cost || 0).times(parseInt(l.qty || "0", 10) || 0)), money(0));
  const valid = lines.every((l) => l.productId && l.batch_no && l.expiry_date && l.mrp && l.ptr && parseInt(l.qty, 10) > 0 && Number(l.ptr) <= Number(l.mrp))
    && (kind === "opening" || (supplierId && invNo.trim()));

  const receive = useMutation({
    mutationFn: () => rpc<{ lines: number; total_cost: number }>("receive_stock", {
      p_branch: branch.id, p_kind: kind, p_supplier: kind === "purchase" ? supplierId : null, p_supplier_invoice_no: kind === "purchase" ? invNo : null, p_invoice_date: invDate,
      p_lines: lines.map((l) => ({ product_id: l.productId, batch_no: l.batch_no, mfg_date: l.mfg_date || null, expiry_date: l.expiry_date, mrp: l.mrp, ptr: l.ptr, cost: l.cost || "0", qty: l.qty, free_qty: l.free_qty || "0" })),
    }),
    onSuccess: (r) => { setDone(`Received ${r.lines} batch line(s)${kind === "purchase" ? `, cost ${formatINR(r.total_cost)}` : " as opening stock"}.`); setLines([blank()]); setInvNo(""); qc.invalidateQueries(); },
  });

  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold">Purchases &amp; suppliers — {branch.name}</h1>
      <Card title="Receive stock">
        <div className="mb-3 flex flex-wrap items-end gap-3">
          <Field label="Entry type"><select value={kind} onChange={(e) => setKind(e.target.value as any)}><option value="purchase">Purchase invoice</option><option value="opening">Opening stock</option></select></Field>
          {kind === "purchase" && <>
            <Field label="Supplier"><select value={supplierId} onChange={(e) => setSupplierId(e.target.value)}><option value="">Select…</option>{suppliers.data?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>
            <Field label="Supplier invoice no."><input value={invNo} onChange={(e) => setInvNo(e.target.value)} /></Field>
            <Field label="Invoice date"><input type="date" value={invDate} onChange={(e) => setInvDate(e.target.value)} /></Field>
          </>}
        </div>
        <datalist id="product-options">{products.data?.map((p) => <option key={p.id} value={labelOf(p)} />)}</datalist>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr className="text-left text-xs uppercase text-slate-500"><th>Medicine</th><th>Batch</th><th>Mfg</th><th>Expiry*</th><th>MRP*</th><th>PTR*</th><th>Cost</th><th>Qty*</th><th>Free</th><th /></tr></thead>
            <tbody>
              {lines.map((l, i) => (
                <tr key={l.key}>
                  <td><input list="product-options" aria-label={`Medicine ${i + 1}`} className="w-56" value={l.label}
                    onChange={(e) => { const p = products.data?.find((x) => labelOf(x) === e.target.value); set(l.key, { label: e.target.value, productId: p?.id ?? "" }); }} /></td>
                  <td><input aria-label="Batch no" className="w-24" value={l.batch_no} onChange={(e) => set(l.key, { batch_no: e.target.value })} /></td>
                  <td><input type="date" aria-label="Mfg date" value={l.mfg_date} onChange={(e) => set(l.key, { mfg_date: e.target.value })} /></td>
                  <td><input type="date" aria-label="Expiry date" value={l.expiry_date} onChange={(e) => set(l.key, { expiry_date: e.target.value })} /></td>
                  {(["mrp", "ptr", "cost"] as const).map((f) => <td key={f}><input aria-label={f} inputMode="decimal" className="w-20 text-right" value={l[f]} onChange={(e) => set(l.key, { [f]: e.target.value.replace(/[^\d.]/g, "") })} /></td>)}
                  <td><input aria-label="Quantity" inputMode="numeric" className="w-16 text-right" value={l.qty} onChange={(e) => set(l.key, { qty: e.target.value.replace(/\D/g, "") })} /></td>
                  <td><input aria-label="Free quantity" inputMode="numeric" className="w-14 text-right" value={l.free_qty} onChange={(e) => set(l.key, { free_qty: e.target.value.replace(/\D/g, "") })} /></td>
                  <td><button aria-label="Remove line" className="px-2 text-slate-400 hover:text-red-600" onClick={() => setLines((ls) => (ls.length > 1 ? ls.filter((x) => x.key !== l.key) : ls))}>✕</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="mt-3 flex items-center gap-3">
          <Button variant="secondary" onClick={() => setLines([...lines, blank()])}>Add line</Button>
          <span className="text-sm text-slate-600">Cost total: <b>{formatINR(total.toString())}</b></span>
          <Button className="ml-auto" disabled={!valid || receive.isPending} onClick={() => receive.mutate()}>{receive.isPending ? "Saving…" : "Receive into stock"}</Button>
        </div>
        {lines.some((l) => l.ptr && l.mrp && Number(l.ptr) > Number(l.mrp)) && <p className="mt-2 text-sm text-red-700">PTR cannot exceed MRP.</p>}
        {receive.error && <div className="mt-2"><ErrorBox error={receive.error} /></div>}
        {done && <p role="status" className="mt-2 text-sm text-emerald-700">{done}</p>}
        <p className="mt-2 text-xs text-slate-500">Expired batches are rejected on purchase receipts. Re-entering the same supplier invoice number is blocked. Receiving an existing batch adds to it (expiry must match).</p>
      </Card>
      <SupplierSection />
    </div>
  );
}

function SupplierSection() {
  const { org } = useOrg();
  const qc = useQueryClient();
  const [f, setF] = useState({ name: "", gstin: "", phone: "", dl: "", lead: "7" });
  const { has } = useOrg();
  const [paying, setPaying] = useState<Supplier | null>(null);
  const [statementOf, setStatementOf] = useState<Supplier | null>(null);
  const list = useQuery({ queryKey: ["suppliers", org.id], queryFn: async () => must(await supabase.from("suppliers").select("*").eq("org_id", org.id).order("name")) as Supplier[] });
  const balances = useQuery({
    queryKey: ["supplier-balances", org.id],
    queryFn: async () => new Map((must(await supabase.from("supplier_balances").select("supplier_id,payable").eq("org_id", org.id)) as { supplier_id: string; payable: number }[]).map((b) => [b.supplier_id, b.payable])),
  });
  const add = useMutation({
    mutationFn: async () => must((await supabase.from("suppliers").insert({ org_id: org.id, name: f.name.trim(), gstin: f.gstin.toUpperCase() || null, phone: f.phone || null, drug_license_no: f.dl.trim() || null, lead_time_days: Math.min(180, Number(f.lead) || 7) })) as any),
    onSuccess: () => { setF({ name: "", gstin: "", phone: "", dl: "", lead: "7" }); qc.invalidateQueries({ queryKey: ["suppliers"] }); },
  });
  return (
    <Card title="Suppliers">
      <div className="flex flex-wrap items-end gap-2">
        <Field label="Name"><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Drug licence no."><input value={f.dl} onChange={(e) => setF({ ...f, dl: e.target.value })} /></Field>
        <Field label="Lead time (days)" hint="Order → delivery"><input className="w-20" inputMode="numeric" value={f.lead} onChange={(e) => setF({ ...f, lead: e.target.value.replace(/\D/g, "") })} /></Field>
        <Field label="GSTIN"><input className="uppercase" value={f.gstin} onChange={(e) => setF({ ...f, gstin: e.target.value })} /></Field>
        <Field label="Phone"><input value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
        <Button disabled={!f.name.trim() || add.isPending} onClick={() => add.mutate()}>Add supplier</Button>
      </div>
      {add.error && <div className="mt-2"><ErrorBox error={add.error} /></div>}
      {list.isLoading ? <Loading /> : (
        <Table head={["Supplier", "GSTIN", "Phone", "Lead time", "Payable", ""]} className="mt-3">
          {list.data?.map((s) => (
            <tr key={s.id}><Td className="font-medium">{s.name}</Td><Td>{s.gstin}</Td><Td>{s.phone}</Td><Td>{(s as Supplier & { lead_time_days?: number }).lead_time_days ?? 7} days</Td>
              <Td num>{balances.data ? formatINR(balances.data.get(s.id) ?? 0) : "…"}</Td>
              <Td><span className="flex gap-1"><Button variant="ghost" onClick={() => setStatementOf(s)}>Statement</Button>
                {has("supplier.pay") && <Button variant="secondary" onClick={() => setPaying(s)}>Pay</Button>}</span></Td></tr>
          ))}
        </Table>
      )}
      {list.data?.length === 0 && <Empty>No suppliers yet.</Empty>}
      <p className="mt-2 text-xs text-slate-500">Payable = purchase invoices (at cost, ex-GST) − returns − payments. Input-tax credit is not tracked.</p>
      {paying && <PaySupplier supplier={paying} onClose={() => setPaying(null)} />}
      {statementOf && <SupplierStatement supplier={statementOf} onClose={() => setStatementOf(null)} />}
    </Card>
  );
}

interface SupStmt { supplier: string; opening_payable: number | string; closing_payable: number | string; entries: { date: string; type: string; narration: string | null; debit: number | string; credit: number | string }[] }

function SupplierStatement({ supplier, onClose }: { supplier: Supplier; onClose: () => void }) {
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  const [from, setFrom] = useState(iso(new Date(new Date().getFullYear(), new Date().getMonth() - 2, 1)));
  const [to, setTo] = useState(iso(new Date()));
  const st = useQuery({ queryKey: ["supplier-statement", supplier.id, from, to], queryFn: () => rpc<SupStmt>("supplier_statement", { p_supplier: supplier.id, p_from: from, p_to: to }) });
  const s = st.data;
  return (
    <Modal open onClose={onClose} title={`Statement — ${supplier.name}`} wide>
      <div className="space-y-3 text-sm">
        <div className="flex flex-wrap items-end gap-3">
          <label>From <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          <label>To <input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
          {s && <Button className="ml-auto" variant="secondary" onClick={() => downloadCsv(s.entries.map((e) => ({ date: e.date, type: e.type, particulars: e.narration, paid_or_returned: e.debit, purchased: e.credit })), `supplier-statement-${supplier.name.replace(/\W+/g, "_")}.csv`)}>CSV</Button>}
        </div>
        {st.isLoading ? <Loading /> : st.error ? <ErrorBox error={st.error} /> : s && (
          <>
            <div className="grid grid-cols-3 gap-2 text-center">
              <div className="rounded bg-slate-50 p-2">Opening payable<div className="font-semibold">{formatINR(s.opening_payable)}</div></div>
              <div className="rounded bg-slate-50 p-2">Movement<div className="font-semibold">{formatINR(money(s.closing_payable).minus(s.opening_payable).toString())}</div></div>
              <div className="rounded bg-brand-50 p-2">Closing payable<div className="font-semibold">{formatINR(s.closing_payable)}</div></div>
            </div>
            <Table head={["Date", "Type", "Particulars", "Paid / returned", "Purchased"]}>
              {s.entries.map((e, i) => (
                <tr key={i}><Td>{e.date}</Td><Td>{e.type.replace("_", " ")}</Td><Td>{e.narration}</Td>
                  <Td num>{Number(e.debit) ? formatINR(e.debit, false) : ""}</Td><Td num>{Number(e.credit) ? formatINR(e.credit, false) : ""}</Td></tr>
              ))}
            </Table>
            {s.entries.length === 0 && <Empty>No entries in this period.</Empty>}
          </>
        )}
      </div>
    </Modal>
  );
}

function PaySupplier({ supplier, onClose }: { supplier: Supplier; onClose: () => void }) {
  const qc = useQueryClient();
  const [f, setF] = useState({ amount: "", method: "bank", reference: "" });
  const [idem] = useState(newIdempotencyKey);
  const pay = useMutation({
    mutationFn: () => rpc("record_supplier_payment", { p_supplier: supplier.id, p_amount: f.amount, p_method: f.method, p_reference: f.reference || null, p_payment_date: new Date().toISOString().slice(0, 10), p_idempotency_key: idem }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["supplier-balances"] }); onClose(); },
  });
  return (
    <Modal open onClose={onClose} title={`Pay ${supplier.name}`}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); pay.mutate(); }}>
        <Field label="Amount (₹)"><input autoFocus inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></Field>
        <Field label="Method"><select value={f.method} onChange={(e) => setF({ ...f, method: e.target.value })}>{["bank", "upi", "cash", "cheque", "other"].map((m) => <option key={m}>{m}</option>)}</select></Field>
        <Field label="Reference"><input value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} /></Field>
        {pay.error && <ErrorBox error={pay.error} />}
        <Button type="submit" disabled={!(Number(f.amount) > 0) || pay.isPending}>Record payment</Button>
      </form>
    </Modal>
  );
}
