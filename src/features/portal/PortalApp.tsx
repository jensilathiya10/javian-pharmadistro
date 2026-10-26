import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { useAuth } from "@/features/auth/AuthProvider";
import { Badge, Button, Card, Empty, ErrorBox, Field, Loading, Table, Td } from "@/components/ui";
import { newIdempotencyKey, rpc } from "@/lib/supabase";
import { formatINR, money } from "@/lib/money";
import { buildInvoicePdf, downloadBlob, type InvoicePdfData } from "@/lib/invoicePdf";
import { buildStatementPdf, type Statement } from "@/lib/statementPdf";
import { downloadCsv } from "@/lib/export";
import { buildUpiLink, isValidUpiId } from "@/lib/whatsapp";
import { OrderTab, RequestCard, RequestsAndNotes } from "./PortalOrders";

export interface PortalLink {
  customer_id: string; customer_name: string; org_name: string; org_phone: string | null; upi_id: string | null;
  credit_limit: number | string; credit_days: number; balance: number | string; overdue: number | string;
}
interface PInvoice { id: string; invoice_no: string; invoice_date: string; status: string; grand_total: number; paid: number; credited: number; due: number; due_date: string }
interface PPayments {
  payments: { date: string; amount: number; method: string; reference: string | null; status: string }[];
  claims: { id: string; date: string; amount: number; method: string; reference: string | null; status: string; note: string | null }[];
}
const iso = (d: Date) => d.toISOString().slice(0, 10);
type Tab = "home" | "order" | "invoices" | "statement" | "payments";

/** Retailer self-service. Sees only their own data, through narrow server functions — never raw tables. */
export default function PortalApp({ links }: { links: PortalLink[] }) {
  const { session, signOut } = useAuth();
  const [idx, setIdx] = useState(0);
  const [tab, setTab] = useState<Tab>("home");
  const link = links[Math.min(idx, links.length - 1)];
  const tabs: [Tab, string][] = [["home", "Home"], ["order", "Order"], ["invoices", "Invoices"], ["statement", "Statement"], ["payments", "Payments"]];
  return (
    <div className="mx-auto min-h-full max-w-3xl bg-slate-50">
      <header className="sticky top-0 z-10 border-b border-slate-200 bg-white px-4 py-3">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="truncate text-xs text-slate-500">Your account with</div>
            {links.length > 1 ? (
              <select aria-label="Supplier" value={idx} onChange={(e) => setIdx(Number(e.target.value))}>{links.map((l, i) => <option key={l.customer_id} value={i}>{l.org_name} — {l.customer_name}</option>)}</select>
            ) : <div className="truncate font-semibold text-brand-900">{link.org_name}</div>}
          </div>
          <button className="shrink-0 text-xs text-brand-700 underline" onClick={signOut}>Sign out<span className="sr-only"> {session?.user.email}</span></button>
        </div>
        <nav className="mt-3 flex gap-1" aria-label="Portal">
          {tabs.map(([k, l]) => <button key={k} onClick={() => setTab(k)} aria-current={tab === k}
            className={clsx("flex-1 rounded-md px-2 py-2 text-sm", tab === k ? "bg-brand-600 font-medium text-white" : "bg-slate-100 text-slate-700")}>{l}</button>)}
        </nav>
      </header>
      <main className="space-y-4 p-4">
        {tab === "home" && <Home link={link} onClaim={() => setTab("payments")} />}
        {tab === "order" && <OrderTab link={link} />}
        {tab === "invoices" && <><Invoices link={link} /><RequestsAndNotes link={link} /></>}
        {tab === "statement" && <StatementTab link={link} />}
        {tab === "payments" && <Payments link={link} />}
        <p className="pb-6 text-center text-[11px] text-slate-400">Orders and requests are reviewed by your supplier. Contact {link.org_name}{link.org_phone ? ` on ${link.org_phone}` : ""} for any query.</p>
      </main>
    </div>
  );
}

function Home({ link, onClaim }: { link: PortalLink; onClaim: () => void }) {
  const balance = money(link.balance), overdue = money(link.overdue), limit = money(link.credit_limit);
  const [amount, setAmount] = useState(balance.gt(0) ? balance.toFixed(2) : "");
  const [copied, setCopied] = useState(false);
  let upi: string | null = null;
  try { if (link.upi_id && isValidUpiId(link.upi_id) && Number(amount) > 0) upi = buildUpiLink(link.upi_id, link.org_name, amount, "Invoice payment"); } catch { /* invalid amount: no link */ }
  return (
    <>
      <Card>
        <div className="text-sm text-slate-500">Amount you owe</div>
        <div className={clsx("text-4xl font-bold tabular-nums", balance.gt(0) ? "text-slate-900" : "text-emerald-700")}>{formatINR(balance.toString())}</div>
        {balance.lt(0) && <p className="mt-1 text-sm text-emerald-700">You have an advance/credit balance with {link.org_name}.</p>}
        <div className="mt-3 grid grid-cols-2 gap-3 text-sm">
          <div className="rounded bg-slate-50 p-2">Overdue<div className={clsx("font-semibold", overdue.gt(0) && "text-red-700")}>{formatINR(overdue.toString())}</div></div>
          <div className="rounded bg-slate-50 p-2">Credit limit<div className="font-semibold">{limit.gt(0) ? formatINR(limit.toString()) : "—"}</div><div className="text-[11px] text-slate-500">{link.credit_days} days terms</div></div>
        </div>
      </Card>
      <Card title="Pay by UPI">
        {link.upi_id ? (
          <div className="space-y-3 text-sm">
            <Field label="Amount (₹)"><input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ""))} /></Field>
            <div>Pay to <b className="select-all">{link.upi_id}</b>{" "}
              <button className="ml-2 text-xs text-brand-700 underline" onClick={async () => { try { await navigator.clipboard.writeText(link.upi_id!); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { /* clipboard blocked */ } }}>{copied ? "copied" : "copy"}</button></div>
            {upi && <a href={upi} className="inline-block rounded-md bg-brand-600 px-4 py-2 font-medium text-white">Open UPI app</a>}
            <p className="text-xs text-slate-500">After paying, tell {link.org_name} with the button below so it can be matched. Your balance updates only when they confirm.</p>
            <Button variant="secondary" onClick={onClaim}>I have paid — notify</Button>
          </div>
        ) : <p className="text-sm text-slate-600">{link.org_name} has not set up UPI here. Pay as you normally do, then tell them using the Payments tab.<br /><Button className="mt-2" variant="secondary" onClick={onClaim}>I have paid — notify</Button></p>}
      </Card>
    </>
  );
}

function Invoices({ link }: { link: PortalLink }) {
  const list = useQuery({ queryKey: ["p-invoices", link.customer_id], queryFn: () => rpc<PInvoice[]>("portal_invoices", { p_customer: link.customer_id }) });
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const download = async (inv: PInvoice) => {
    setBusy(inv.id); setErr(null);
    try {
      const b = await rpc<InvoicePdfData>("portal_invoice", { p_invoice: inv.id });
      downloadBlob(await buildInvoicePdf(b), `${inv.invoice_no.replace(/\//g, "-")}.pdf`);
    } catch (e) { setErr(e); } finally { setBusy(null); }
  };
  return (
    <Card title="Your invoices">
      {list.isLoading ? <Loading /> : list.error ? <ErrorBox error={list.error} /> : (
        <ul className="divide-y">
          {list.data?.map((i) => (
            <li key={i.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
              <div><div className="font-medium">{i.invoice_no}</div><div className="text-xs text-slate-500">{i.invoice_date.split("-").reverse().join("/")} · due {i.due_date.split("-").reverse().join("/")}</div></div>
              <div className="text-right">
                <div className="font-semibold tabular-nums">{formatINR(i.grand_total)}</div>
                {i.status === "cancelled" ? <Badge tone="red">cancelled</Badge> : Number(i.due) <= 0 ? <Badge tone="green">paid</Badge> : <Badge tone={new Date(i.due_date) < new Date() ? "red" : "amber"}>due {formatINR(i.due)}</Badge>}
              </div>
              <Button variant="secondary" disabled={busy === i.id} onClick={() => download(i)}>{busy === i.id ? "…" : "PDF"}</Button>
              {i.status !== "cancelled" && <RequestCard link={link} invoiceId={i.id} invoiceNo={i.invoice_no} />}
            </li>
          ))}
        </ul>
      )}
      {list.data?.length === 0 && <Empty>No invoices yet.</Empty>}
      {!!err && <div className="mt-2"><ErrorBox error={err} /></div>}
    </Card>
  );
}

function StatementTab({ link }: { link: PortalLink }) {
  const [from, setFrom] = useState(iso(new Date(new Date().getFullYear(), new Date().getMonth() - 2, 1)));
  const [to, setTo] = useState(iso(new Date()));
  const st = useQuery({ queryKey: ["p-statement", link.customer_id, from, to], queryFn: () => rpc<Statement>("portal_statement", { p_customer: link.customer_id, p_from: from, p_to: to }) });
  const s = st.data;
  return (
    <Card title="Statement of account" actions={s && <>
      <Button variant="secondary" onClick={async () => downloadBlob(await buildStatementPdf(s, link.org_name), "statement.pdf")}>PDF</Button>
      <Button variant="secondary" onClick={() => downloadCsv(s.entries.map((e) => ({ date: e.date, type: e.type, particulars: e.narration, debit: e.debit, credit: e.credit })), "statement.csv")}>CSV</Button></>}>
      <div className="mb-3 flex flex-wrap gap-3 text-sm">
        <label>From <input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} /></label>
        <label>To <input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} /></label>
      </div>
      {st.isLoading ? <Loading /> : st.error ? <ErrorBox error={st.error} /> : s && (
        <>
          <div className="mb-3 grid grid-cols-3 gap-2 text-center text-sm">
            <div className="rounded bg-slate-50 p-2">Opening<div className="font-semibold">{formatINR(s.opening_balance)}</div></div>
            <div className="rounded bg-slate-50 p-2">Movement<div className="font-semibold">{formatINR(money(s.closing_balance).minus(s.opening_balance).toString())}</div></div>
            <div className="rounded bg-brand-50 p-2">Closing<div className="font-semibold">{formatINR(s.closing_balance)}</div></div>
          </div>
          <Table head={["Date", "Particulars", "Debit", "Credit"]}>
            {s.entries.map((e, i) => <tr key={i}><Td>{e.date.slice(5).split("-").reverse().join("/")}</Td><Td>{e.narration}</Td><Td num>{Number(e.debit) ? formatINR(e.debit, false) : ""}</Td><Td num>{Number(e.credit) ? formatINR(e.credit, false) : ""}</Td></tr>)}
          </Table>
          {s.entries.length === 0 && <Empty>No entries in this period.</Empty>}
          <p className="mt-2 text-xs text-slate-500">Debit = billed to you; Credit = payments and credit notes. A positive closing balance is what you owe.</p>
        </>
      )}
    </Card>
  );
}

function Payments({ link }: { link: PortalLink }) {
  const qc = useQueryClient();
  const data = useQuery({ queryKey: ["p-payments", link.customer_id], queryFn: () => rpc<PPayments>("portal_payments", { p_customer: link.customer_id }) });
  const [f, setF] = useState({ amount: "", method: "upi", reference: "", paid_on: iso(new Date()) });
  const [idem, setIdem] = useState(newIdempotencyKey);
  const [ok, setOk] = useState(false);
  const claim = useMutation({
    mutationFn: () => rpc("portal_claim_payment", { p_customer: link.customer_id, p_amount: f.amount, p_method: f.method, p_reference: f.reference || null, p_paid_on: f.paid_on, p_idempotency_key: idem }),
    onSuccess: () => { setOk(true); setF({ ...f, amount: "", reference: "" }); setIdem(newIdempotencyKey()); qc.invalidateQueries({ queryKey: ["p-payments"] }); },
  });
  return (
    <>
      <Card title="Tell us about a payment you made">
        <form className="grid grid-cols-2 gap-3" onSubmit={(e) => { e.preventDefault(); setOk(false); claim.mutate(); }}>
          <Field label="Amount (₹)"><input inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value.replace(/[^\d.]/g, "") })} /></Field>
          <Field label="How did you pay?"><select value={f.method} onChange={(e) => setF({ ...f, method: e.target.value })}>{["upi", "bank", "cash", "cheque", "card", "other"].map((m) => <option key={m}>{m}</option>)}</select></Field>
          <Field label="UTR / reference"><input value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} /></Field>
          <Field label="Date paid"><input type="date" value={f.paid_on} max={iso(new Date())} onChange={(e) => setF({ ...f, paid_on: e.target.value })} /></Field>
          <div className="col-span-2"><Button type="submit" disabled={!(Number(f.amount) > 0) || claim.isPending}>Send to {link.org_name}</Button></div>
          {claim.error && <div className="col-span-2"><ErrorBox error={claim.error} /></div>}
          {ok && <p role="status" className="col-span-2 rounded bg-emerald-50 p-2 text-sm text-emerald-800">Sent. It will show in your statement once {link.org_name} confirms receiving it.</p>}
        </form>
      </Card>
      <Card title="Your notifications">
        {data.isLoading ? <Loading /> : (
          <ul className="divide-y text-sm">
            {data.data?.claims.map((c) => (
              <li key={c.id} className="flex items-center justify-between py-2"><span>{c.date.split("-").reverse().join("/")} · {c.method}{c.reference ? ` · ${c.reference}` : ""}{c.note ? <span className="block text-xs text-red-700">{c.note}</span> : null}</span>
                <span className="text-right"><div className="font-medium tabular-nums">{formatINR(c.amount)}</div><Badge tone={c.status === "confirmed" ? "green" : c.status === "rejected" ? "red" : "amber"}>{c.status}</Badge></span></li>
            ))}
          </ul>
        )}
        {data.data?.claims.length === 0 && <Empty>Nothing sent yet.</Empty>}
      </Card>
      <Card title="Payments recorded by the supplier">
        <ul className="divide-y text-sm">
          {data.data?.payments.map((p, i) => <li key={i} className="flex justify-between py-2"><span>{p.date.split("-").reverse().join("/")} · {p.method}{p.reference ? ` · ${p.reference}` : ""}{p.status === "reversed" && <Badge tone="red"> reversed</Badge>}</span><b className="tabular-nums">{formatINR(p.amount)}</b></li>)}
        </ul>
        {data.data?.payments.length === 0 && <Empty>No payments recorded yet.</Empty>}
      </Card>
    </>
  );
}
