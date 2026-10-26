import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { useOrg } from "@/features/auth/AuthProvider";
import { Badge, Button, Card, Empty, ErrorBox, Field, Modal, Table, Td } from "@/components/ui";
import { friendlyError, must, newIdempotencyKey, rpc, supabase } from "@/lib/supabase";
import { calcRetailBill, calcRetailLine } from "@/lib/gst";
import { formatINR, money, sum } from "@/lib/money";
import { shortfallOf } from "@/lib/fefo";
import { INVOICE_ITEM_COLS } from "@/lib/columns";
import { downloadBlob, printBlob } from "@/lib/invoicePdf";
import { buildReceiptPdf } from "@/lib/receiptPdf";
import { loadInvoiceBundle } from "@/features/invoices/invoiceService";
import type { FefoPiece, Invoice, InvoiceItem, ProductHit } from "@/types/db";

interface Line { id: string; product: ProductHit; qty: number; disc: number; alloc: FefoPiece[]; shortfall: number; error?: string }
interface Pay { method: "cash" | "upi" | "card" | "other"; amount: string; reference: string }
interface Sale { id: string; invoice_no: string; grand_total: number; duplicate: boolean }
const uid = () => Math.random().toString(36).slice(2);
const METHODS: Pay["method"][] = ["cash", "upi", "card", "other"];

export default function PosPage() {
  const { org, branch, has } = useOrg();
  const qc = useQueryClient();
  const [tab, setTab] = useState<"sale" | "today">("sale");
  const searchRef = useRef<HTMLInputElement>(null);
  const [q, setQ] = useState("");
  const [dq, setDq] = useState("");
  const [lines, setLines] = useState<Line[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [rxOpen, setRxOpen] = useState(false);
  const [payOpen, setPayOpen] = useState(false);
  const [patient, setPatient] = useState({ name: "", phone: "", age: "", address: "" });
  const [rx, setRx] = useState({ name: "", reg_no: "", rx_date: "", rx_ref: "" });
  const [pays, setPays] = useState<Pay[]>([{ method: "cash", amount: "", reference: "" }]);
  const [tendered, setTendered] = useState("");
  const [saved, setSaved] = useState<Sale | null>(null);
  const [idem, setIdem] = useState(newIdempotencyKey);
  const [msg, setMsg] = useState<string | null>(null);
  const versions = useRef<Record<string, number>>({});

  useEffect(() => { const t = setTimeout(() => setDq(q.trim()), 120); return () => clearTimeout(t); }, [q]);
  const hits = useQuery({
    queryKey: ["pos-search", org.id, branch.id, dq], enabled: dq.length > 0, placeholderData: (p) => p,
    queryFn: () => rpc<ProductHit[]>("search_products", { p_org: org.id, p_branch: branch.id, p_q: dq, p_limit: 8 }),
  });
  const list = hits.data ?? [];
  useEffect(() => setActive(0), [list.length]);

  // ------------------------------------------------------------ totals (preview — the server recomputes everything)
  const calc = useMemo(() => {
    const parts = lines.flatMap((l) => l.alloc.map((a) => calcRetailLine({ qty: a.alloc_qty, mrp: a.mrp, discountPct: l.disc, gstRate: l.product.gst_rate })));
    return calcRetailBill(parts);
  }, [lines]);
  const total = money(calc.grandTotal);
  const lineTotal = (l: Line) => sum(l.alloc.map((a) => calcRetailLine({ qty: a.alloc_qty, mrp: a.mrp, discountPct: l.disc, gstRate: l.product.gst_rate }).payable));
  const scheduled = lines.some((l) => l.product.drug_schedule);
  const rxComplete = !!patient.name.trim() && !!rx.name.trim() && !!rx.reg_no.trim();
  const maxDisc = Number(org.pos_max_discount_pct ?? 10);
  const unlimitedDisc = has("discount.unlimited");

  // ------------------------------------------------------------ lines
  const fetchAlloc = useCallback((productId: string, qty: number) => rpc<FefoPiece[]>("fefo_suggest", { p_branch: branch.id, p_product: productId, p_qty: qty }), [branch.id]);
  const refresh = useCallback(async (id: string, patch: Partial<Pick<Line, "qty" | "disc">>) => {
    const ver = (versions.current[id] = (versions.current[id] ?? 0) + 1);
    let cur: Line | undefined;
    setLines((ls) => ls.map((l) => (l.id === id ? (cur = { ...l, ...patch }) : l)));
    if (!cur || cur.qty <= 0) return;
    try {
      const alloc = await fetchAlloc(cur.product.product_id, cur.qty);
      if (versions.current[id] !== ver) return;
      const sf = shortfallOf(alloc, cur.qty);
      setLines((ls) => ls.map((l) => (l.id === id ? { ...l, alloc, shortfall: sf, error: sf > 0 ? `Only ${cur!.qty - sf} in stock` : undefined } : l)));
    } catch (e) { setLines((ls) => ls.map((l) => (l.id === id ? { ...l, error: friendlyError(e) } : l))); }
  }, [fetchAlloc]);

  const add = async (p: ProductHit) => {
    setMsg(null); setQ(""); setOpen(false);
    const existing = lines.find((l) => l.product.product_id === p.product_id && l.disc === 0);
    if (existing) { refresh(existing.id, { qty: existing.qty + 1 }); setTimeout(() => searchRef.current?.focus(), 0); return; }
    try {
      const alloc = await fetchAlloc(p.product_id, 1);
      const sf = shortfallOf(alloc, 1);
      if (sf > 0) { setMsg(`${p.brand_name} is out of (unexpired) stock.`); return; }
      setLines((ls) => [...ls, { id: uid(), product: p, qty: 1, disc: 0, alloc, shortfall: 0 }]);
    } catch (e) { setMsg(friendlyError(e)); }
    setTimeout(() => searchRef.current?.focus(), 0);
  };

  // ------------------------------------------------------------ checkout
  const canCheckout = lines.length > 0 && lines.every((l) => !l.shortfall && !l.error && l.qty > 0) && !saved;
  const startCheckout = useCallback(() => {
    if (!canCheckout) return;
    if (scheduled && !rxComplete) { setRxOpen(true); return; }
    setPays([{ method: "cash", amount: calc.grandTotal, reference: "" }]); setTendered("");
    setPayOpen(true);
  }, [canCheckout, scheduled, rxComplete, calc.grandTotal]);

  const paid = sum(pays.map((p) => p.amount || 0));
  const balanced = paid.eq(total);
  const cashAmt = sum(pays.filter((p) => p.method === "cash").map((p) => p.amount || 0));
  const change = tendered && cashAmt.gt(0) ? money(tendered).minus(cashAmt) : null;

  const sale = useMutation({
    mutationFn: () => rpc<Sale>("finalize_retail_sale", {
      p_branch_id: branch.id, p_idempotency_key: idem,
      p_lines: lines.map((l) => ({ product_id: l.product.product_id, qty: l.qty, discount_pct: l.disc })),
      p_payments: pays.map((p) => ({ method: p.method, amount: p.amount, reference: p.reference || null })),
      p_patient: patient.name.trim() ? { name: patient.name.trim(), phone: patient.phone || null, age: patient.age || null, address: patient.address || null } : null,
      p_prescriber: rx.name.trim() ? { name: rx.name.trim(), reg_no: rx.reg_no.trim(), rx_date: rx.rx_date || null, rx_ref: rx.rx_ref || null } : null,
    }),
    onSuccess: (r) => {
      setSaved(r); setPayOpen(false);
      ["dashboard", "pos-today", "invoices", "stock"].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
      // open the receipt for printing straight away; failures must not hide that the sale was recorded
      printReceipt(r.id).catch(() => setMsg("Sale saved. Could not open the receipt — use Print receipt."));
    },
  });

  const printReceipt = async (id: string, download = false) => {
    const b = await loadInvoiceBundle(id);
    const pay = must(await supabase.from("payment_allocations").select("amount, payments(method)").eq("invoice_id", id)) as unknown as { amount: number; payments: { method: string } }[];
    const blob = await buildReceiptPdf(b, pay.map((p) => ({ method: p.payments.method, amount: p.amount })));
    if (download) downloadBlob(blob, `${b.invoice.invoice_no.replace(/\//g, "-")}.pdf`); else printBlob(blob);
  };

  const reset = () => {
    setLines([]); setSaved(null); setPatient({ name: "", phone: "", age: "", address: "" }); setRx({ name: "", reg_no: "", rx_date: "", rx_ref: "" });
    setIdem(newIdempotencyKey()); setMsg(null); sale.reset(); setTimeout(() => searchRef.current?.focus(), 0);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "F3") { e.preventDefault(); setTab("sale"); searchRef.current?.focus(); }
      else if (e.key === "F4") { e.preventDefault(); setRxOpen(true); }
      else if (e.key === "F10" || e.key === "F6" || (e.key === "Enter" && (e.ctrlKey || e.metaKey))) { e.preventDefault(); if (!payOpen && !rxOpen) startCheckout(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [startCheckout, payOpen, rxOpen]);
  useEffect(() => { if (tab === "sale") searchRef.current?.focus(); }, [tab]);

  const onSearchKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => Math.min(a + 1, list.length - 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
    else if (e.key === "Enter" && list[active]) { e.preventDefault(); add(list[active]); }
    else if (e.key === "Escape") { e.stopPropagation(); setOpen(false); }
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-3">
        <h1 className="mr-auto text-xl font-semibold">Pharmacy counter (POS)</h1>
        {(["sale", "today"] as const).map((t) => (
          <button key={t} onClick={() => setTab(t)} className={clsx("rounded-md px-3 py-1.5 text-sm", tab === t ? "bg-brand-600 text-white" : "bg-white border border-slate-300")}>{t === "sale" ? "New sale" : "Today & bills"}</button>
        ))}
      </div>

      {tab === "today" && <Today onPrint={printReceipt} />}

      {tab === "sale" && saved && (
        <Card title="Bill saved">
          <p className="text-lg"><b>{saved.invoice_no}</b> · {formatINR(saved.grand_total)}{saved.duplicate && <Badge tone="amber"> already saved — no duplicate created</Badge>}</p>
          {change && change.gt(0) && <p className="mt-1 text-2xl font-bold text-emerald-700">Give change: {formatINR(change.toString())}</p>}
          <div className="mt-3 flex flex-wrap gap-2">
            <Button onClick={() => printReceipt(saved.id)}>Print receipt</Button>
            <Button variant="secondary" onClick={() => printReceipt(saved.id, true)}>Download PDF</Button>
            <Button variant="ghost" onClick={reset} autoFocus>New sale</Button>
          </div>
          {msg && <p className="mt-2 text-sm text-amber-700">{msg}</p>}
        </Card>
      )}

      {tab === "sale" && !saved && (
        <div className="grid gap-3 lg:grid-cols-[1fr_20rem]">
          <Card title="Items">
            <div className="relative mb-3">
              <input ref={searchRef} className="w-full text-base" placeholder="Search medicine, salt or barcode — Enter adds 1 (F3)" aria-label="Medicine search"
                value={q} onChange={(e) => { setQ(e.target.value); setOpen(true); }} onKeyDown={onSearchKey} onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 150)} />
              {open && list.length > 0 && (
                <ul role="listbox" className="absolute z-20 mt-1 max-h-80 w-full overflow-auto rounded-md border bg-white shadow-lg">
                  {list.map((p, i) => (
                    <li key={p.product_id} role="option" aria-selected={i === active} onMouseDown={() => add(p)}
                      className={clsx("flex cursor-pointer items-center justify-between gap-3 px-3 py-2 text-sm", i === active && "bg-brand-50", p.available_qty <= 0 && "opacity-50")}>
                      <span><b>{p.brand_name}</b> {p.strength} <span className="text-xs text-slate-500">{p.pack_size} · {p.composition ?? p.generic_name ?? ""}</span> {p.drug_schedule && <Badge tone="red">Sch {p.drug_schedule}</Badge>}</span>
                      <span className="whitespace-nowrap text-xs">{p.available_qty > 0 ? <Badge tone="green">{p.available_qty} in stock</Badge> : <Badge tone="red">no stock</Badge>}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            {msg && <p role="alert" className="mb-2 text-sm text-red-700">{msg}</p>}
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead><tr className="border-b text-left text-xs uppercase text-slate-500"><th className="py-1.5">Medicine</th><th>Batch / exp</th><th className="num">MRP</th><th className="num">Qty</th><th className="num">Disc %</th><th className="num">Amount</th><th /></tr></thead>
                <tbody className="divide-y">
                  {lines.map((l, i) => (
                    <tr key={l.id} className={l.error ? "bg-red-50" : ""}>
                      <td className="py-2"><div className="font-medium">{l.product.brand_name} {l.product.strength} {l.product.drug_schedule && <Badge tone="red">Sch {l.product.drug_schedule}</Badge>}</div>{l.error && <div className="text-xs text-red-700">{l.error}</div>}</td>
                      <td className="text-xs">{l.alloc.map((a) => <div key={a.batch_id}>{a.batch_no} · {a.expiry_date.slice(0, 7)} · {a.alloc_qty}</div>)}</td>
                      <td className="num">{l.alloc[0] ? formatINR(l.alloc[0].mrp, false) : ""}</td>
                      <td className="num"><input className="w-16 text-right" inputMode="numeric" aria-label={`Qty line ${i + 1}`} value={l.qty} onChange={(e) => refresh(l.id, { qty: parseInt(e.target.value.replace(/\D/g, "") || "0", 10) })} /></td>
                      <td className="num"><input className="w-16 text-right" inputMode="decimal" aria-label={`Discount line ${i + 1}`} value={l.disc}
                        onChange={(e) => { const v = Math.min(100, Number(e.target.value.replace(/[^\d.]/g, "")) || 0); refresh(l.id, { disc: v }); }} />
                        {!unlimitedDisc && l.disc > maxDisc && <div className="text-[10px] text-red-600">max {maxDisc}%</div>}</td>
                      <td className="num font-medium">{formatINR(lineTotal(l).toString(), false)}</td>
                      <td><button aria-label={`Remove line ${i + 1}`} className="px-2 text-slate-400 hover:text-red-600" onClick={() => setLines((ls) => ls.filter((x) => x.id !== l.id))}>✕</button></td>
                    </tr>
                  ))}
                  {lines.length === 0 && <tr><td colSpan={7}><Empty>Search a medicine and press Enter to add it. Press <kbd>F6</kbd> to take payment.</Empty></td></tr>}
                </tbody>
              </table>
            </div>
          </Card>

          <div className="space-y-3">
            <Card title="Bill">
              <dl className="space-y-1 text-sm tabular-nums">
                <div className="flex justify-between"><dt className="text-slate-600">Items</dt><dd>{lines.reduce((a, l) => a + l.qty, 0)}</dd></div>
                {Number(calc.discount) > 0 && <div className="flex justify-between"><dt className="text-slate-600">You save</dt><dd>{formatINR(calc.discount, false)}</dd></div>}
                <div className="flex justify-between text-xs text-slate-500"><dt>incl. CGST {formatINR(calc.cgst, false)} + SGST {formatINR(calc.sgst, false)}</dt></div>
                {Number(calc.roundOff) !== 0 && <div className="flex justify-between"><dt className="text-slate-600">Round off</dt><dd>{calc.roundOff}</dd></div>}
                <div className="flex items-baseline justify-between border-t pt-2 text-2xl font-bold"><dt>Total</dt><dd>{formatINR(calc.grandTotal)}</dd></div>
              </dl>
              {scheduled && (
                <div className={clsx("mt-3 rounded-md p-2 text-xs", rxComplete ? "bg-emerald-50 text-emerald-800" : "bg-red-50 text-red-800")}>
                  {rxComplete ? `Prescription: ${patient.name} / ${rx.name}` : "Scheduled drug in bill — patient & prescriber details are required."}{" "}
                  <button className="underline" onClick={() => setRxOpen(true)}>{rxComplete ? "edit" : "enter"} (F4)</button>
                </div>
              )}
              <Button className="mt-3 w-full py-3 text-base" disabled={!canCheckout} onClick={startCheckout}>Take payment <kbd>F6</kbd></Button>
              <p className="mt-2 text-[11px] text-slate-500">Prices are MRP including GST. The server recalculates the bill and stock when you confirm.</p>
            </Card>
            <Card title="Keys"><p className="text-xs text-slate-600"><kbd>F3</kbd> search · <kbd>Enter</kbd> add · <kbd>F4</kbd> prescription · <kbd>F6</kbd>/<kbd>F10</kbd> payment · <kbd>Esc</kbd> close</p></Card>
          </div>
        </div>
      )}

      <Modal open={rxOpen} onClose={() => setRxOpen(false)} title="Patient & prescription">
        <form className="grid grid-cols-2 gap-3" onSubmit={(e) => { e.preventDefault(); setRxOpen(false); }}>
          <div className="col-span-2 text-xs text-slate-500">Mandatory for Schedule H/H1/X medicines. Kept for the drug inspector's register; visible only to owner, admin, billing, accounts and auditor roles.</div>
          <Field label="Patient name *"><input autoFocus value={patient.name} onChange={(e) => setPatient({ ...patient, name: e.target.value })} /></Field>
          <Field label="Patient phone"><input value={patient.phone} onChange={(e) => setPatient({ ...patient, phone: e.target.value })} /></Field>
          <Field label="Age"><input inputMode="numeric" value={patient.age} onChange={(e) => setPatient({ ...patient, age: e.target.value.replace(/\D/g, "") })} /></Field>
          <Field label="Address"><input value={patient.address} onChange={(e) => setPatient({ ...patient, address: e.target.value })} /></Field>
          <Field label="Prescriber (doctor) name *"><input value={rx.name} onChange={(e) => setRx({ ...rx, name: e.target.value })} /></Field>
          <Field label="Registration no. *"><input value={rx.reg_no} onChange={(e) => setRx({ ...rx, reg_no: e.target.value })} /></Field>
          <Field label="Prescription date"><input type="date" value={rx.rx_date} onChange={(e) => setRx({ ...rx, rx_date: e.target.value })} /></Field>
          <Field label="Prescription ref / hospital"><input value={rx.rx_ref} onChange={(e) => setRx({ ...rx, rx_ref: e.target.value })} /></Field>
          <div className="col-span-2 flex justify-end"><Button type="submit">Save details</Button></div>
        </form>
      </Modal>

      <Modal open={payOpen} onClose={() => setPayOpen(false)} title={`Payment — ${formatINR(calc.grandTotal)}`}>
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (balanced && !sale.isPending) sale.mutate(); }}>
          {pays.map((p, i) => (
            <div key={i} className="flex items-end gap-2">
              <Field label="Method"><select value={p.method} onChange={(e) => setPays(pays.map((x, j) => (j === i ? { ...x, method: e.target.value as Pay["method"] } : x)))}>{METHODS.map((m) => <option key={m}>{m}</option>)}</select></Field>
              <Field label="Amount"><input autoFocus={i === 0} className="w-28" inputMode="decimal" value={p.amount} onChange={(e) => setPays(pays.map((x, j) => (j === i ? { ...x, amount: e.target.value.replace(/[^\d.]/g, "") } : x)))} /></Field>
              {p.method !== "cash" && <Field label="Ref"><input className="w-28" value={p.reference} onChange={(e) => setPays(pays.map((x, j) => (j === i ? { ...x, reference: e.target.value } : x)))} /></Field>}
              {pays.length > 1 && <button type="button" aria-label="Remove payment" className="mb-2 text-slate-400" onClick={() => setPays(pays.filter((_, j) => j !== i))}>✕</button>}
            </div>
          ))}
          <Button type="button" variant="ghost" onClick={() => setPays([...pays, { method: "upi", amount: total.minus(paid).gt(0) ? total.minus(paid).toString() : "", reference: "" }])}>+ Split payment</Button>
          {cashAmt.gt(0) && <Field label="Cash received from customer (for change)"><input data-autofocus inputMode="decimal" value={tendered} onChange={(e) => setTendered(e.target.value.replace(/[^\d.]/g, ""))} /></Field>}
          {change && <p className={clsx("text-lg font-semibold", change.gte(0) ? "text-emerald-700" : "text-red-700")}>{change.gte(0) ? `Change to return: ${formatINR(change.toString())}` : `Short by ${formatINR(change.abs().toString())}`}</p>}
          {!balanced && <p className="text-sm text-red-700">Payments add up to {formatINR(paid.toString())} — they must equal {formatINR(calc.grandTotal)}.</p>}
          {sale.error && <ErrorBox error={sale.error} />}
          <Button type="submit" data-autofocus={cashAmt.gt(0) ? undefined : true} className="w-full py-3" disabled={!balanced || sale.isPending || (!!change && change.lt(0))}>{sale.isPending ? "Saving…" : "Confirm & print"}</Button>
        </form>
      </Modal>
    </div>
  );
}

// ---------------------------------------------------------------- today's cash-up and recent bills
function Today({ onPrint }: { onPrint: (id: string) => Promise<void> }) {
  const { org, branch, has } = useOrg();
  const qc = useQueryClient();
  const date = new Date().toISOString().slice(0, 10);
  const [target, setTarget] = useState<{ inv: Invoice; mode: "return" | "void" } | null>(null);
  const s = useQuery({ queryKey: ["pos-today", org.id, branch.id, date], queryFn: () => rpc<{ bills: number; voided: number; sales: number; discount: number; units: number; received: Record<string, number>; refunds: Record<string, number> }>("pos_day_summary", { p_org: org.id, p_branch: branch.id, p_date: date }) });
  const bills = useQuery({
    queryKey: ["pos-bills", org.id, branch.id],
    queryFn: async () => must(await supabase.from("invoices").select("*").eq("org_id", org.id).eq("branch_id", branch.id).eq("sale_channel", "retail").order("created_at", { ascending: false }).limit(30)) as Invoice[],
  });
  const d = s.data;
  const cashIn = Number(d?.received?.cash ?? 0), cashOut = Number(d?.refunds?.cash ?? 0);
  return (
    <div className="space-y-3">
      <Card title={`Cash-up — ${date.split("-").reverse().join("/")} · ${branch.name}`}>
        {d && (
          <div className="grid gap-3 sm:grid-cols-4 text-sm">
            <div><div className="text-slate-500">Bills</div><div className="text-xl font-semibold">{d.bills}{d.voided > 0 && <span className="ml-2 text-xs text-red-600">{d.voided} void</span>}</div></div>
            <div><div className="text-slate-500">Sales</div><div className="text-xl font-semibold">{formatINR(d.sales)}</div></div>
            <div><div className="text-slate-500">Discount given</div><div className="text-xl font-semibold">{formatINR(d.discount)}</div></div>
            <div><div className="text-slate-500">Units sold</div><div className="text-xl font-semibold">{d.units}</div></div>
            <div className="sm:col-span-4 rounded bg-slate-50 p-3">
              {Object.entries(d.received).map(([m, a]) => <span key={m} className="mr-5">{m}: <b>{formatINR(a)}</b></span>)}
              {Object.entries(d.refunds).map(([m, a]) => <span key={m} className="mr-5 text-red-700">refund {m}: <b>−{formatINR(a)}</b></span>)}
              <div className="mt-2 text-base">Expected cash in drawer (takings − cash refunds): <b>{formatINR(cashIn - cashOut)}</b></div>
            </div>
          </div>
        )}
        <p className="mt-2 text-xs text-slate-500">Count the drawer and compare with the expected cash. Opening float is not tracked in this version.</p>
      </Card>
      <Card title="Recent bills">
        <Table head={["Bill", "Time", "Customer", "Total", "Status", ""]}>
          {bills.data?.map((b) => (
            <tr key={b.id}>
              <Td className="font-medium">{b.invoice_no}</Td><Td>{new Date(b.created_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</Td><Td>{b.customer_name}</Td>
              <Td num>{formatINR(b.grand_total)}</Td><Td>{b.status === "cancelled" ? <Badge tone="red">void</Badge> : <Badge tone="green">paid</Badge>}</Td>
              <Td><span className="flex gap-1"><Button variant="ghost" onClick={() => onPrint(b.id)}>Reprint</Button>
                {b.status === "final" && <Button variant="ghost" onClick={() => setTarget({ inv: b, mode: "return" })}>Return</Button>}
                {b.status === "final" && has("pos.void") && <Button variant="ghost" onClick={() => setTarget({ inv: b, mode: "void" })}>Void</Button>}</span></Td>
            </tr>
          ))}
        </Table>
        {bills.data?.length === 0 && <Empty>No retail bills yet.</Empty>}
      </Card>
      {target && <ReturnVoid inv={target.inv} mode={target.mode} onClose={() => setTarget(null)} onDone={() => { setTarget(null); qc.invalidateQueries(); }} />}
    </div>
  );
}

function ReturnVoid({ inv, mode, onClose, onDone }: { inv: Invoice; mode: "return" | "void"; onClose: () => void; onDone: () => void }) {
  const items = useQuery({ queryKey: ["pos-items", inv.id], queryFn: async () => must(await supabase.from("invoice_items").select(INVOICE_ITEM_COLS).eq("invoice_id", inv.id).order("line_no")) as InvoiceItem[] });
  const [qty, setQty] = useState<Record<string, string>>({});
  const [reason, setReason] = useState("");
  const [method, setMethod] = useState("cash");
  const [restock, setRestock] = useState(true);
  const [key] = useState(newIdempotencyKey);
  const go = useMutation({
    mutationFn: () => mode === "void"
      ? rpc("void_retail_sale", { p_invoice: inv.id, p_reason: reason })
      : rpc("retail_return", { p_invoice: inv.id, p_reason: reason, p_method: method, p_idempotency_key: key, p_items: Object.entries(qty).filter(([, v]) => parseInt(v || "0", 10) > 0).map(([id, v]) => ({ invoice_item_id: id, qty: parseInt(v, 10), restock })) }),
    onSuccess: onDone,
  });
  const refund = (items.data ?? []).reduce((a, it) => a.plus(money(it.line_total).times(parseInt(qty[it.id] || "0", 10) || 0).div(it.qty || 1)), money(0));
  return (
    <Modal open onClose={onClose} title={`${mode === "void" ? "Void" : "Return from"} ${inv.invoice_no}`}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); go.mutate(); }}>
        {mode === "return" && (
          <>
            {items.data?.map((it) => (
              <div key={it.id} className="flex items-center justify-between gap-3 text-sm"><span>{it.product_name} <span className="text-slate-500">(sold {it.qty})</span></span>
                <input className="w-16" inputMode="numeric" aria-label={`Return qty ${it.product_name}`} value={qty[it.id] ?? ""} onChange={(e) => setQty({ ...qty, [it.id]: e.target.value.replace(/\D/g, "") })} /></div>
            ))}
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={restock} onChange={(e) => setRestock(e.target.checked)} /> Put back into saleable stock</label>
            <Field label="Refund by"><select value={method} onChange={(e) => setMethod(e.target.value)}>{["cash", "upi", "card", "bank", "other"].map((m) => <option key={m}>{m}</option>)}</select></Field>
            <p className="text-sm">Refund ≈ <b>{formatINR(refund.toString())}</b> (exact amount is computed by the server with GST reversed).</p>
          </>
        )}
        {mode === "void" && <p className="text-sm text-slate-600">Voiding reverses the payment, puts all stock back and keeps the bill on record. Owner/admin only.</p>}
        <Field label="Reason (required)"><input autoFocus value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        {go.error && <ErrorBox error={go.error} />}
        <Button type="submit" variant={mode === "void" ? "danger" : "primary"} disabled={reason.trim().length < 3 || go.isPending || (mode === "return" && refund.lte(0))}>{mode === "void" ? "Void bill" : "Return & refund"}</Button>
      </form>
    </Modal>
  );
}
