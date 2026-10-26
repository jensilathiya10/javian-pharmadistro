import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useOrg } from "@/features/auth/AuthProvider";
import { Badge, Button, Card, Empty, ErrorBox, Field, Loading, Modal, Table, Td } from "@/components/ui";
import { must, rpc, supabase } from "@/lib/supabase";
import { formatINR, sum } from "@/lib/money";
import { buildReminderLink } from "@/lib/whatsapp";

interface Overdue { customer_id: string; customer_name: string; invoice_id: string; invoice_no: string; due_date: string; days_overdue: number; amount_due: number | string }

interface Claim { id: string; amount: number | string; method: string; reference: string | null; paid_on: string; status: string; claimed_at: string; customers: { name: string } | null }

/** Payments that retailers say they made through the portal. Nothing is recorded until a person with the right role confirms. */
function Claims() {
  const { org, has } = useOrg();
  const qc = useQueryClient();
  const [rejecting, setRejecting] = useState<Claim | null>(null);
  const [reason, setReason] = useState("");
  const claims = useQuery({
    queryKey: ["claims", org.id],
    queryFn: async () => must(await supabase.from("payment_claims").select("id,amount,method,reference,paid_on,status,claimed_at,customers(name)" as any).eq("org_id", org.id).eq("status", "pending").order("claimed_at")) as unknown as Claim[],
  });
  const done = () => { qc.invalidateQueries({ queryKey: ["claims"] }); qc.invalidateQueries({ queryKey: ["overdue"] }); qc.invalidateQueries({ queryKey: ["dashboard"] }); };
  const confirm = useMutation({ mutationFn: (id: string) => rpc("confirm_payment_claim", { p_claim: id }), onSuccess: done });
  const reject = useMutation({ mutationFn: () => rpc("reject_payment_claim", { p_claim: rejecting!.id, p_reason: reason }), onSuccess: () => { setRejecting(null); setReason(""); done(); } });
  const canReview = has("claims.review");
  if (!claims.data?.length) return null;
  return (
    <Card title={`Payments reported by retailers (${claims.data.length} waiting)`}>
      <Table head={["Retailer", "Amount", "Method / ref", "Paid on", ""]}>
        {claims.data.map((c) => (
          <tr key={c.id}>
            <Td className="font-medium">{c.customers?.name}</Td><Td num>{formatINR(c.amount)}</Td><Td>{c.method}{c.reference ? ` · ${c.reference}` : ""}</Td><Td>{c.paid_on}</Td>
            <Td>{canReview ? <span className="flex gap-1"><Button onClick={() => confirm.mutate(c.id)} disabled={confirm.isPending}>Received — record it</Button><Button variant="ghost" onClick={() => setRejecting(c)}>Reject</Button></span> : <span className="text-xs text-slate-500">accounts/admin confirms</span>}</Td>
          </tr>
        ))}
      </Table>
      {confirm.error && <div className="mt-2"><ErrorBox error={confirm.error} /></div>}
      <p className="mt-2 text-xs text-slate-500">Check your bank/UPI statement first. Confirming records a real payment against the oldest open invoices and updates the retailer's balance.</p>
      <Modal open={!!rejecting} onClose={() => setRejecting(null)} title="Reject payment note">
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); reject.mutate(); }}>
          <Field label="Reason shown to the retailer"><input value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
          {reject.error && <ErrorBox error={reject.error} />}
          <Button type="submit" variant="danger" disabled={reason.trim().length < 3 || reject.isPending}>Reject</Button>
        </form>
      </Modal>
    </Card>
  );
}

/** Overdue receivables grouped per retailer, with a prefilled WhatsApp reminder (manual send — nothing is sent automatically). */
export default function CollectionsPage() {
  const { org } = useOrg();
  const [msg, setMsg] = useState<string | null>(null);
  const overdue = useQuery({ queryKey: ["overdue", org.id], queryFn: () => rpc<Overdue[]>("overdue_receivables", { p_org: org.id }) });
  const phones = useQuery({
    queryKey: ["customer-phones", org.id],
    queryFn: async () => new Map((must(await supabase.from("customers").select("id,phone").eq("org_id", org.id)) as { id: string; phone: string | null }[]).map((c) => [c.id, c.phone])),
  });

  const groups = useMemo(() => {
    const m = new Map<string, { id: string; name: string; rows: Overdue[] }>();
    for (const r of overdue.data ?? []) {
      const g = m.get(r.customer_id) ?? { id: r.customer_id, name: r.customer_name, rows: [] };
      g.rows.push(r); m.set(r.customer_id, g);
    }
    return [...m.values()].map((g) => ({ ...g, total: sum(g.rows.map((r) => r.amount_due)), worst: Math.max(...g.rows.map((r) => r.days_overdue)) })).sort((a, b) => b.worst - a.worst);
  }, [overdue.data]);

  const remind = async (g: (typeof groups)[number]) => {
    setMsg(null);
    try {
      const phone = phones.data?.get(g.id);
      if (!phone) throw new Error(`${g.name} has no phone number. Add one on the Retailers page.`);
      const link = buildReminderLink({
        phone, retailer: g.name, businessName: org.name, totalDue: g.total.toString(), upiId: org.upi_id,
        invoices: g.rows.map((r) => ({ invoiceNo: r.invoice_no, dueDate: r.due_date, amount: r.amount_due, daysOverdue: r.days_overdue })),
      });
      await supabase.from("notification_logs").insert({ org_id: org.id, channel: "whatsapp_link", recipient: phone, ref_type: "reminder", ref_id: g.id, status: "prepared" });
      window.open(link, "_blank", "noopener,noreferrer");
      setMsg(`WhatsApp opened for ${g.name}. Press send there — nothing is sent automatically.`);
    } catch (e) { setMsg((e as Error).message); }
  };

  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold">Collections &amp; reminders</h1>
      <Claims />
      {!org.upi_id && <p className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">No UPI ID set — reminders will not include a payment link. Add one in Settings → Business.</p>}
      {msg && <p role="status" className="rounded-md bg-slate-100 px-3 py-2 text-sm">{msg}</p>}
      <Card title="Retailers past their credit terms">
        {overdue.isLoading ? <Loading /> : overdue.error ? <ErrorBox error={overdue.error} /> : (
          <Table head={["Retailer", "Overdue invoices", "Oldest (days)", "Total due", ""]}>
            {groups.map((g) => (
              <tr key={g.id}>
                <Td className="font-medium">{g.name}</Td>
                <Td>{g.rows.length} <span className="text-xs text-slate-500">({g.rows.slice(0, 3).map((r) => r.invoice_no).join(", ")}{g.rows.length > 3 ? "…" : ""})</span></Td>
                <Td num><Badge tone={g.worst > 60 ? "red" : "amber"}>{g.worst}</Badge></Td>
                <Td num className="font-semibold">{formatINR(g.total.toString())}</Td>
                <Td><Button variant="secondary" onClick={() => remind(g)}>WhatsApp reminder</Button></Td>
              </tr>
            ))}
          </Table>
        )}
        {groups.length === 0 && !overdue.isLoading && <Empty>No overdue invoices.</Empty>}
        <p className="mt-3 text-xs text-slate-500">Reminders are prepared as WhatsApp messages you send yourself. Fully automatic scheduled reminders need the paid WhatsApp Business API and a scheduler — not included.</p>
      </Card>
    </div>
  );
}
