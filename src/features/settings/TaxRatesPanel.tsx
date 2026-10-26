import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useOrg } from "@/features/auth/AuthProvider";
import { Badge, Button, Card, Empty, ErrorBox, Field, Loading } from "@/components/ui";
import { must, rpc, supabase } from "@/lib/supabase";
import { downloadCsv } from "@/lib/export";

interface Rate { id: string; hsn_code: string; gst_rate: number; effective_from: string; effective_to: string | null; source: string; status: string }
const today = () => new Date().toISOString().slice(0, 10);
interface Cls { product_id: string; product_name: string; hsn_code: string | null; product_gst_rate: number; verified_rate: number | null; status: "missing_hsn" | "unverified" | "differs" | "verified"; note: string }
const CLS_TONE = { missing_hsn: "red", unverified: "amber", differs: "red", verified: "green" } as const;

/** Every active medicine and whether its GST rate is backed by a verified, dated rate. It only reports; it never changes or guesses a rate. */
function ClassificationReport() {
  const { org } = useOrg();
  const [onlyIssues, setOnlyIssues] = useState(true);
  const rep = useQuery({ queryKey: ["tax-class", org.id], queryFn: () => rpc<Cls[]>("tax_classification_report", { p_org: org.id }) });
  const issues = (rep.data ?? []).filter((r) => r.status !== "verified");
  const rows = onlyIssues ? issues : rep.data ?? [];
  return (
    <Card title={`Medicine tax classification${rep.data ? `: ${issues.length} of ${rep.data.length} need attention` : ""}`} actions={<><Button variant="secondary" disabled={!rep.data} onClick={() => downloadCsv((rep.data ?? []).map((r) => ({
      Medicine: r.product_name, "HSN code": r.hsn_code ?? "", "Rate stored on medicine %": r.product_gst_rate, "Verified rate in force %": r.verified_rate ?? "", "System status": r.status,
      "Proposed rate % (CA)": "", "Effective from (CA)": "", "Source notification / reference (CA)": "", "Verification status (CA)": "", "Reviewer (CA)": "", "Approval date (CA)": "",
    })), "ca-gst-worksheet.csv")}>CA worksheet (CSV)</Button><label className="text-xs"><input type="checkbox" checked={onlyIssues} onChange={(e) => setOnlyIssues(e.target.checked)} /> only show problems</label></>}>
      {rep.isLoading ? <Loading /> : rep.error ? <ErrorBox error={rep.error} /> : (
        <>
          <ul className="divide-y text-sm">
            {rows.map((r) => (
              <li key={r.product_id} className="flex flex-wrap items-center gap-2 py-1.5">
                <b>{r.product_name}</b><span className="text-slate-500">HSN {r.hsn_code ?? "—"} · {Number(r.product_gst_rate)}%</span>
                <Badge tone={CLS_TONE[r.status]}>{r.status.replace("_", " ")}</Badge><span className="text-xs text-slate-500">{r.note}</span>
              </li>
            ))}
          </ul>
          {rows.length === 0 && <Empty>{onlyIssues ? "Every medicine matches a verified, dated rate." : "No medicines."}</Empty>}
          <p className="mt-2 text-xs text-slate-500">Rates recently changed by the government must be checked against the official notification and your CA before they are verified here. This list does not decide any rate for you.</p>
        </>
      )}
    </Card>
  );
}

/**
 * Effective-dated GST rates. A VERIFIED rate in force on the invoice date overrides the product's own rate; drafts do nothing.
 * Saved invoices keep the rate they were issued with. Enter only rates you have confirmed from a notification or your CA — this software does not know current law.
 */
export function TaxRatesPanel() {
  const { org } = useOrg();
  const qc = useQueryClient();
  const [f, setF] = useState({ hsn: "", rate: "", from: today(), to: "", source: "" });
  const list = useQuery({ queryKey: ["tax-rates", org.id], queryFn: async () => must(await supabase.from("tax_rates").select("*").eq("org_id", org.id).order("hsn_code").order("effective_from", { ascending: false })) as Rate[] });
  const done = () => qc.invalidateQueries({ queryKey: ["tax-rates"] });
  const propose = useMutation({
    mutationFn: () => rpc("propose_tax_rate", { p_org: org.id, p_hsn: f.hsn, p_rate: f.rate, p_from: f.from, p_to: f.to || null, p_source: f.source }),
    onSuccess: () => { setF({ ...f, hsn: "", rate: "", source: "", to: "" }); done(); },
  });
  const verify = useMutation({ mutationFn: (id: string) => rpc("verify_tax_rate", { p_rate: id }), onSuccess: done });
  const withdraw = useMutation({ mutationFn: (id: string) => rpc("withdraw_tax_rate", { p_rate: id, p_reason: "withdrawn by user" }), onSuccess: done });
  const tone = (s: string) => (s === "verified" ? "green" : s === "withdrawn" ? "red" : "amber") as "green" | "red" | "amber";
  return (
    <div className="space-y-4">
      <Card title="Add a rate change">
        <form className="grid gap-3 sm:grid-cols-5" onSubmit={(e) => { e.preventDefault(); propose.mutate(); }}>
          <Field label="HSN code"><input inputMode="numeric" value={f.hsn} onChange={(e) => setF({ ...f, hsn: e.target.value.replace(/\D/g, "") })} /></Field>
          <Field label="GST %"><input inputMode="decimal" value={f.rate} onChange={(e) => setF({ ...f, rate: e.target.value.replace(/[^\d.]/g, "") })} /></Field>
          <Field label="Effective from"><input type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></Field>
          <Field label="Until (optional)"><input type="date" value={f.to} min={f.from} onChange={(e) => setF({ ...f, to: e.target.value })} /></Field>
          <Field label="Source / CA reference"><input value={f.source} onChange={(e) => setF({ ...f, source: e.target.value })} /></Field>
          <div className="sm:col-span-5"><Button type="submit" disabled={!f.hsn || !f.rate || f.source.trim().length < 3 || propose.isPending}>Save as draft</Button></div>
          {propose.error && <div className="sm:col-span-5"><ErrorBox error={propose.error} /></div>}
        </form>
        <p className="mt-2 text-xs text-slate-500">A second person verifies it (the owner may verify their own). Only then is it used for new invoices dated on or after the effective date.</p>
      </Card>
      <Card title="Rates">
        {list.isLoading ? <Loading /> : (
          <ul className="divide-y text-sm">
            {list.data?.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-2 py-2">
                <b>HSN {r.hsn_code}</b><span>{Number(r.gst_rate)}%</span><span className="text-slate-500">from {r.effective_from.split("-").reverse().join("/")}{r.effective_to ? ` to ${r.effective_to.split("-").reverse().join("/")}` : ""}</span>
                <Badge tone={tone(r.status)}>{r.status}</Badge><span className="text-xs text-slate-500">{r.source}</span>
                <span className="ml-auto flex gap-2">
                  {r.status === "draft" && <Button onClick={() => verify.mutate(r.id)} disabled={verify.isPending}>Verify</Button>}
                  {r.status !== "withdrawn" && <Button variant="ghost" onClick={() => withdraw.mutate(r.id)} disabled={withdraw.isPending}>Withdraw</Button>}
                </span>
              </li>
            ))}
          </ul>
        )}
        {list.data?.length === 0 && <Empty>No dated rates. Invoices use each medicine's own GST rate.</Empty>}
        {(verify.error || withdraw.error) && <ErrorBox error={verify.error ?? withdraw.error} />}
      </Card>
      <ClassificationReport />
    </div>
  );
}
