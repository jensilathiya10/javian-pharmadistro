import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useOrg } from "@/features/auth/AuthProvider";
import { Badge, Button, Card, Empty, ErrorBox, Field, Loading, Modal, Table, Td } from "@/components/ui";
import { friendlyError, must, newIdempotencyKey, rpc, supabase } from "@/lib/supabase";
import { INDIAN_STATES, isValidGstin, stateCodeFromGstin } from "@/lib/gst";
import { formatINR, money } from "@/lib/money";
import { normalizeIndianPhone } from "@/lib/whatsapp";
import { buildStatementPdf, type Statement } from "@/lib/statementPdf";
import { downloadBlob } from "@/lib/invoicePdf";
import type { Customer } from "@/types/db";

const schema = z.object({
  name: z.string().trim().min(1, "Name is required"),
  phone: z.string().trim().optional().refine((v) => { if (!v) return true; try { normalizeIndianPhone(v); return true; } catch { return false; } }, "Enter a valid 10-digit mobile number"),
  gstin: z.string().trim().optional().refine((v) => !v || isValidGstin(v), "GSTIN is not valid (format or check digit)"),
  state_code: z.string().optional(),
  address: z.string().optional(),
  drug_license_no: z.string().optional(),
  drug_license_expiry: z.string().optional(),
  drug_license_type: z.string().max(60).optional(),
  registration_type: z.enum(["registered", "unregistered", "unknown"]),
  credit_policy: z.enum(["limited", "unlimited", "unset"]),
  credit_hold: z.boolean(),
  credit_hold_reason: z.string().optional(),
  credit_limit: z.coerce.number().min(0, "Cannot be negative"),
  credit_days: z.coerce.number().int().min(0),
});
type Form = z.infer<typeof schema>;

export default function CustomersPage() {
  const { org, has } = useOrg();
  const [search, setSearch] = useState("");
  const [edit, setEdit] = useState<Customer | "new" | null>(null);
  const [ledger, setLedger] = useState<Customer | null>(null);
  const [portal, setPortal] = useState<Customer | null>(null);
  const canWrite = has("master.customers");
  const list = useQuery({
    queryKey: ["customers", org.id, search],
    queryFn: async () => {
      let q = supabase.from("customers").select("*").eq("org_id", org.id).eq("is_walkin", false).order("name").limit(200);
      const s = search.replace(/[,()%*\\]/g, " ").trim();
      if (s) q = q.or(`name.ilike.%${s}%,phone.ilike.%${s}%`);
      const customers = must(await q) as Customer[];
      const bal = must(await supabase.from("customer_balances").select("customer_id,balance").eq("org_id", org.id)) as { customer_id: string; balance: number }[];
      const map = new Map(bal.map((b) => [b.customer_id, b.balance]));
      return customers.map((c) => ({ ...c, balance: map.get(c.id) ?? 0 }));
    },
  });
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <h1 className="mr-auto text-xl font-semibold">Retailers &amp; ledger</h1>
        <input placeholder="Search name or phone" aria-label="Search retailers" className="w-64" value={search} onChange={(e) => setSearch(e.target.value)} />
        {canWrite && <Button onClick={() => setEdit("new")}>Add retailer</Button>}
      </div>
      {list.error && <ErrorBox error={list.error} />}
      <Card>
        {list.isLoading ? <Loading /> : (
          <Table head={["Retailer", "Phone", "GSTIN", "Credit limit", "Terms", "Balance", ""]}>
            {list.data?.map((c) => {
              const over = c.credit_policy === "limited" && money(c.balance).gt(c.credit_limit);
              return (
                <tr key={c.id} className="hover:bg-slate-50">
                  <Td className="font-medium">{c.name} {!c.is_active && <Badge>inactive</Badge>}</Td><Td>{c.phone}</Td><Td>{c.gstin ?? (c.registration_type === "unregistered" ? <Badge>unregistered</Badge> : <Badge tone="amber">not decided</Badge>)}</Td>
                  <Td num>{c.credit_policy === "unlimited" ? "Unlimited" : c.credit_policy === "limited" ? formatINR(c.credit_limit) : <Badge tone="amber">not set</Badge>}{c.credit_hold && <Badge tone="red">hold</Badge>}</Td><Td>{c.credit_days}d</Td>
                  <Td num className={over ? "font-semibold text-red-700" : ""}>{formatINR(c.balance)}</Td>
                  <Td><span className="flex gap-2"><Button variant="secondary" onClick={() => setLedger(c)}>Ledger</Button>
                    {canWrite && <Button variant="ghost" onClick={() => setPortal(c)}>Portal access</Button>}
                    {canWrite && <Button variant="ghost" onClick={() => setEdit(c)}>Edit</Button>}</span></Td>
                </tr>
              );
            })}
          </Table>
        )}
        {list.data?.length === 0 && <Empty>No retailers yet. Add one or use Import data.</Empty>}
      </Card>
      {edit && <CustomerForm customer={edit === "new" ? null : edit} onClose={() => setEdit(null)} />}
      {ledger && <LedgerModal customer={ledger} onClose={() => setLedger(null)} />}
      {portal && <PortalAccessModal customer={portal} onClose={() => setPortal(null)} />}
    </div>
  );
}

function PortalAccessModal({ customer, onClose }: { customer: Customer; onClose: () => void }) {
  const { org } = useOrg();
  const qc = useQueryClient();
  const [code, setCode] = useState<string | null>(null);
  const links = useQuery({
    queryKey: ["portal-links", customer.id],
    queryFn: async () => must(await supabase.from("portal_links").select("id,status,created_at,profiles:user_id(full_name)" as any).eq("customer_id", customer.id).order("created_at")) as unknown as
      { id: string; status: string; created_at: string; profiles: { full_name: string | null } | null }[],
  });
  const invite = useMutation({ mutationFn: () => rpc<{ code: string }>("create_portal_invite", { p_customer: customer.id }), onSuccess: (r) => setCode(r.code) });
  const revoke = useMutation({ mutationFn: (id: string) => rpc("revoke_portal_access", { p_link: id }), onSuccess: () => qc.invalidateQueries({ queryKey: ["portal-links"] }) });
  const appUrl = window.location.origin;
  const message = code ? `Hello ${customer.name}, ${org.name} now gives you an online account to see your invoices, balance and statement.\n1) Open ${appUrl}\n2) Create an account (or sign in)\n3) Enter this invite code: ${code}\n(The code works once and expires in 14 days.)` : "";
  let wa: string | null = null;
  try { if (code && customer.phone) wa = `https://wa.me/${normalizeIndianPhone(customer.phone)}?text=${encodeURIComponent(message)}`; } catch { /* no valid phone */ }
  return (
    <Modal open onClose={onClose} title={`Portal access — ${customer.name}`}>
      <div className="space-y-3 text-sm">
        <p className="text-slate-600">Gives this retailer a login to see <b>only their own</b> invoices, balance and statement, download invoices and tell you about payments. They never see your stock, prices of other retailers, costs or margins.</p>
        {code ? (
          <div className="rounded-md border border-emerald-300 bg-emerald-50 p-3">
            <div className="text-xs text-emerald-800">Invite code — shown only now, valid for 14 days, works once</div>
            <div className="my-1 select-all font-mono text-2xl font-bold tracking-wider">{code}</div>
            <div className="flex flex-wrap gap-2">
              {wa ? <a className="rounded-md bg-brand-600 px-3 py-1.5 text-white" href={wa} target="_blank" rel="noopener noreferrer">Send via WhatsApp</a> : <span className="text-xs text-slate-500">Add a valid phone number to send by WhatsApp.</span>}
              <Button variant="secondary" onClick={() => navigator.clipboard?.writeText(message)}>Copy message</Button>
            </div>
          </div>
        ) : <Button onClick={() => invite.mutate()} disabled={invite.isPending}>Create invite code</Button>}
        {invite.error && <ErrorBox error={invite.error} />}
        <div>
          <b>Logins with access</b>
          <ul className="mt-1 divide-y">
            {links.data?.map((l) => (
              <li key={l.id} className="flex items-center justify-between py-1.5">
                <span>{l.profiles?.full_name ?? "Retailer user"} <span className="text-xs text-slate-500">since {new Date(l.created_at).toLocaleDateString()}</span> {l.status === "revoked" && <Badge tone="red">revoked</Badge>}</span>
                {l.status === "active" && <Button variant="ghost" onClick={() => revoke.mutate(l.id)}>Revoke</Button>}
              </li>
            ))}
          </ul>
          {links.data?.length === 0 && <p className="text-xs text-slate-500">No one has joined yet.</p>}
        </div>
      </div>
    </Modal>
  );
}

/** Records that someone has looked at the licence certificate. History is kept; the latest entry is shown. */
function LicenceReview({ customer }: { customer: Customer }) {
  const qc = useQueryClient();
  const status = useQuery({ queryKey: ["licence-status", customer.id], queryFn: async () => (await supabase.from("customer_license_status").select("status,reviewed_at").eq("customer_id", customer.id).maybeSingle()).data as { status: string; reviewed_at: string } | null });
  const { has, org } = useOrg();
  const expired = !!customer.drug_license_expiry && new Date(customer.drug_license_expiry) < new Date(new Date().toDateString());
  const [exReason, setExReason] = useState("");
  const [exDays, setExDays] = useState(7);
  const grant = useMutation({ mutationFn: () => rpc("grant_licence_exception", { p_customer: customer.id, p_reason: exReason, p_valid_until: new Date(Date.now() + exDays * 86400000).toISOString().slice(0, 10) }), onSuccess: () => { setExReason(""); qc.invalidateQueries({ queryKey: ["licence-status"] }); } });
  const review = useMutation({ mutationFn: (s: string) => rpc("review_customer_license", { p_customer: customer.id, p_status: s, p_note: null }), onSuccess: () => qc.invalidateQueries({ queryKey: ["licence-status"] }) });
  return (
    <div className="col-span-2 flex flex-wrap items-center gap-2 rounded bg-slate-50 p-2 text-sm">
      <span>Licence check: <b>{status.data?.status ?? "unverified"}</b>{status.data ? ` (${new Date(status.data.reviewed_at).toLocaleDateString()})` : ""}</span>
      <Button type="button" variant="secondary" disabled={review.isPending || !customer.drug_license_no} onClick={() => review.mutate("verified")}>Mark checked</Button>
      <Button type="button" variant="ghost" disabled={review.isPending} onClick={() => review.mutate("rejected")}>Reject</Button>
      {review.error && <ErrorBox error={review.error} />}
      {expired && has("licence.exception") && org.licence_exceptions_enabled && (
        <div className="basis-full space-y-2 border-t pt-2">
          <div className="text-xs text-slate-600">The licence on record has expired, so Schedule drugs are blocked for this retailer. If a renewal is genuinely pending, a manager can allow a short exception (maximum 30 days). It is logged with your reason.</div>
          <div className="flex flex-wrap items-center gap-2">
            <input aria-label="Exception reason" className="w-64" placeholder="Reason (required)" value={exReason} onChange={(e) => setExReason(e.target.value)} />
            <input aria-label="Days" type="number" min={1} max={30} className="w-20" value={exDays} onChange={(e) => setExDays(Number(e.target.value))} />
            <span className="text-xs">days</span>
            <Button type="button" variant="secondary" disabled={exReason.trim().length < 5 || grant.isPending} onClick={() => grant.mutate()}>Allow exception</Button>
          </div>
          {grant.error && <ErrorBox error={grant.error} />}
          {grant.isSuccess && <p role="status" className="text-xs text-emerald-700">Exception recorded.</p>}
        </div>
      )}
    </div>
  );
}

function CustomerForm({ customer, onClose }: { customer: Customer | null; onClose: () => void }) {
  const { org, has } = useOrg();
  const qc = useQueryClient();
  const { register, handleSubmit, setValue, watch, formState: { errors } } = useForm<Form>({
    resolver: zodResolver(schema) as any,
    defaultValues: customer
      ? {
          name: customer.name, phone: customer.phone ?? "", gstin: customer.gstin ?? "", state_code: customer.state_code ?? org.state_code,
          address: customer.address ?? "", drug_license_no: customer.drug_license_no ?? "", drug_license_expiry: customer.drug_license_expiry ?? "", drug_license_type: customer.drug_license_type ?? "", registration_type: customer.registration_type ?? "unknown", credit_policy: customer.credit_policy ?? "unset", credit_hold: !!customer.credit_hold, credit_hold_reason: customer.credit_hold_reason ?? "", credit_limit: Number(customer.credit_limit), credit_days: customer.credit_days,
        }
      : { credit_limit: 0, credit_days: 30, state_code: org.state_code, registration_type: "unknown", credit_policy: "unset", credit_hold: false },
  });
  const save = useMutation({
    mutationFn: async (v: Form) => {
      const row = { ...v, org_id: org.id, phone: v.phone ? normalizeIndianPhone(v.phone).slice(2) : null, gstin: v.gstin ? v.gstin.toUpperCase() : null, state_code: v.state_code || null, drug_license_expiry: v.drug_license_expiry || null, drug_license_type: v.drug_license_type || null, credit_limit: v.credit_policy === "limited" ? v.credit_limit : 0, credit_hold_reason: v.credit_hold ? (v.credit_hold_reason || null) : null };
      const res = customer ? await supabase.from("customers").update(row).eq("id", customer.id) : await supabase.from("customers").insert(row);
      must(res as any);
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["customers"] }); onClose(); },
  });
  return (
    <Modal open onClose={onClose} title={customer ? "Edit retailer" : "Add retailer"}>
      <form className="grid grid-cols-2 gap-3" onSubmit={handleSubmit((v) => save.mutate(v as unknown as Form))}>
        <div className="col-span-2"><Field label="Name" error={errors.name?.message}><input autoFocus {...register("name")} /></Field></div>
        <Field label="Phone / WhatsApp" error={errors.phone?.message}><input inputMode="tel" {...register("phone")} /></Field>
        <Field label="GSTIN" error={errors.gstin?.message}>
          <input className="uppercase" {...register("gstin", { onBlur: (e) => { const s = stateCodeFromGstin(e.target.value.toUpperCase()); if (s && INDIAN_STATES[s]) setValue("state_code", s); } })} />
        </Field>
        <Field label="GST registration" hint="Registered retailers need a GSTIN; unregistered ones do not"><select {...register("registration_type")}><option value="unknown">Not decided yet</option><option value="registered">Registered</option><option value="unregistered">Unregistered</option></select></Field>
        <Field label="State (place of supply)" hint="Different from your state => IGST">
          <select {...register("state_code")}>{Object.entries(INDIAN_STATES).map(([c, n]) => <option key={c} value={c}>{c} — {n}</option>)}</select>
        </Field>
        <Field label="Drug licence no."><input {...register("drug_license_no")} /></Field>
        <Field label="Licence type / form" hint="As printed on the certificate"><input {...register("drug_license_type")} /></Field>
        <Field label="Licence valid until" hint="Schedule drugs are blocked after this date"><input type="date" {...register("drug_license_expiry")} /></Field>
        {customer && <LicenceReview customer={customer} />}
        <Field label="Credit terms" hint="'Not set' is flagged when billing; it is not treated as zero or unlimited"><select {...register("credit_policy")}><option value="unset">Limit not set yet</option><option value="limited">Limited to an amount</option>{has("credit.unlimited") && <option value="unlimited">Unlimited (needs approval right)</option>}{!has("credit.unlimited") && customer?.credit_policy === "unlimited" && <option value="unlimited">Unlimited</option>}</select></Field>
        {watch("credit_policy") === "limited" && <Field label="Credit limit (₹)" error={errors.credit_limit?.message}><input inputMode="decimal" {...register("credit_limit")} /></Field>}
        <Field label="Credit days" error={errors.credit_days?.message}><input inputMode="numeric" {...register("credit_days")} /></Field>
        <label className="col-span-2 flex items-center gap-2 text-sm"><input type="checkbox" {...register("credit_hold")} /> Credit hold: block new credit sales until a manager overrides</label>
        {watch("credit_hold") && <div className="col-span-2"><Field label="Why is this retailer on hold?"><input {...register("credit_hold_reason")} /></Field></div>}
        <div className="col-span-2"><Field label="Address"><input {...register("address")} /></Field></div>
        {save.error && <div className="col-span-2"><ErrorBox error={save.error} /></div>}
        <div className="col-span-2 flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" disabled={save.isPending}>Save</Button></div>
      </form>
    </Modal>
  );
}

const iso = (d: Date) => d.toISOString().slice(0, 10);

function LedgerModal({ customer, onClose }: { customer: Customer; onClose: () => void }) {
  const { org, has } = useOrg();
  const qc = useQueryClient();
  const [from, setFrom] = useState(iso(new Date(new Date().getFullYear(), new Date().getMonth() - 2, 1)));
  const [to, setTo] = useState(iso(new Date()));
  const [paying, setPaying] = useState(false);
  const [openingAmt, setOpeningAmt] = useState("");
  const [idem, setIdem] = useState(newIdempotencyKey);
  const [pay, setPay] = useState({ amount: "", method: "cash", reference: "" });

  const stmt = useQuery({
    queryKey: ["statement", customer.id, from, to],
    queryFn: () => rpc<Statement>("customer_statement", { p_customer: customer.id, p_from: from, p_to: to }),
  });
  const open = useQuery({
    queryKey: ["open-invoices", customer.id],
    queryFn: async () => must(await supabase.from("invoices").select("invoice_no,invoice_date,grand_total,paid_amount,credited_amount").eq("customer_id", customer.id).eq("status", "final").order("invoice_date")) as
      { invoice_no: string; invoice_date: string; grand_total: number; paid_amount: number; credited_amount: number }[],
  });
  const refresh = () => { qc.invalidateQueries({ queryKey: ["statement"] }); qc.invalidateQueries({ queryKey: ["customers"] }); qc.invalidateQueries({ queryKey: ["open-invoices"] }); qc.invalidateQueries({ queryKey: ["dashboard"] }); };

  const record = useMutation({
    mutationFn: () => rpc("record_payment", { p_customer: customer.id, p_amount: pay.amount, p_method: pay.method, p_reference: pay.reference || null, p_payment_date: iso(new Date()), p_idempotency_key: idem }),
    onSuccess: () => { setPaying(false); setPay({ amount: "", method: "cash", reference: "" }); setIdem(newIdempotencyKey()); refresh(); },
  });
  const opening = useMutation({
    mutationFn: () => rpc("set_opening_balance", { p_customer: customer.id, p_amount: openingAmt, p_as_of: iso(new Date()) }),
    onSuccess: () => { setOpeningAmt(""); refresh(); },
  });
  const openInvoices = (open.data ?? []).map((i) => ({ ...i, due: money(i.grand_total).minus(i.paid_amount).minus(i.credited_amount) })).filter((i) => i.due.gt(0));
  const s = stmt.data;

  return (
    <Modal open onClose={onClose} title={`Ledger — ${customer.name}`} wide>
      <div className="space-y-3 text-sm">
        <div className="flex flex-wrap items-end gap-3">
          <label>From <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          <label>To <input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
          <div className="ml-auto flex gap-2">
            {s && <Button variant="secondary" onClick={async () => downloadBlob(await buildStatementPdf(s, org.name),`statement-${customer.name.replace(/\W+/g, "_")}.pdf`)}>Print statement (PDF)</Button>}
            {has("payments.record") && <Button onClick={() => setPaying(true)}>Record payment</Button>}
          </div>
        </div>
        {stmt.isLoading ? <Loading /> : stmt.error ? <ErrorBox error={stmt.error} /> : s && (
          <>
            <div className="grid grid-cols-3 gap-2 text-center">
              <div className="rounded bg-slate-50 p-2">Opening<div className="font-semibold">{formatINR(s.opening_balance)}</div></div>
              <div className="rounded bg-slate-50 p-2">Period movement<div className="font-semibold">{formatINR(money(s.closing_balance).minus(s.opening_balance).toString())}</div></div>
              <div className="rounded bg-brand-50 p-2">Closing<div className="font-semibold">{formatINR(s.closing_balance)}</div></div>
            </div>
            <Table head={["Date", "Type", "Particulars", "Debit", "Credit"]}>
              {s.entries.map((e, i) => (
                <tr key={i}><Td>{e.date}</Td><Td>{e.type.replace("_", " ")}</Td><Td>{e.narration}</Td>
                  <Td num>{Number(e.debit) ? formatINR(e.debit, false) : ""}</Td><Td num>{Number(e.credit) ? formatINR(e.credit, false) : ""}</Td></tr>
              ))}
            </Table>
            {s.entries.length === 0 && <Empty>No entries in this period.</Empty>}
          </>
        )}
        {openInvoices.length > 0 && (
          <div><b>Open invoices</b> (payments are applied oldest first)
            <ul className="mt-1 space-y-0.5 text-xs">{openInvoices.map((i) => <li key={i.invoice_no}>{i.invoice_no} · {i.invoice_date} · due {formatINR(i.due.toString())}</li>)}</ul></div>
        )}
        {has("ledger.opening") && (
          <div className="flex items-end gap-2 border-t pt-3">
            <Field label="Opening balance (one-time, ₹; negative = advance)"><input inputMode="decimal" value={openingAmt} onChange={(e) => setOpeningAmt(e.target.value)} /></Field>
            <Button variant="secondary" disabled={!openingAmt || opening.isPending} onClick={() => opening.mutate()}>Set</Button>
            {opening.error && <span className="text-xs text-red-700">{friendlyError(opening.error)}</span>}
          </div>
        )}
      </div>
      <Modal open={paying} onClose={() => setPaying(false)} title="Record payment">
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); record.mutate(); }}>
          <Field label="Amount (₹)"><input autoFocus inputMode="decimal" value={pay.amount} onChange={(e) => setPay({ ...pay, amount: e.target.value })} /></Field>
          <Field label="Method"><select value={pay.method} onChange={(e) => setPay({ ...pay, method: e.target.value })}>{["cash", "upi", "bank", "cheque", "other"].map((m) => <option key={m}>{m}</option>)}</select></Field>
          <Field label="Reference (UTR / cheque no.)"><input value={pay.reference} onChange={(e) => setPay({ ...pay, reference: e.target.value })} /></Field>
          {record.error && <ErrorBox error={record.error} />}
          <Button type="submit" disabled={record.isPending || !(Number(pay.amount) > 0)}>Save payment</Button>
          <p className="text-xs text-slate-500">Applied to the oldest open invoices; any excess stays on account. Double-clicking won't record it twice.</p>
        </form>
      </Modal>
    </Modal>
  );
}
