import { useState } from "react";
import { useOrg } from "@/features/auth/AuthProvider";
import { Badge, Button, Card, ErrorBox, Field, Table, Td } from "@/components/ui";
import { rpc } from "@/lib/supabase";
import { formatINR } from "@/lib/money";
import { buildGstr1, GSTR1_SCHEMA_VERSION, type Gstr1Data, type Gstr1Result } from "@/lib/gstr1";

const lastDay = (month: string) => { const [y, m] = month.split("-").map(Number); return `${month}-${String(new Date(y, m, 0).getDate()).padStart(2, "0")}`; };

/** Prepares a GSTR-1 JSON for the offline tool. It never files or uploads anything. */
export function Gstr1Panel() {
  const { org, branches } = useOrg();
  const prev = new Date(); prev.setMonth(prev.getMonth() - 1);
  const [month, setMonth] = useState(`${prev.getFullYear()}-${String(prev.getMonth() + 1).padStart(2, "0")}`);
  const gstins = [...new Set([org.gstin, ...branches.map((b) => b.gstin)].filter(Boolean) as string[])];
  const [gstin, setGstin] = useState(gstins[0] ?? "");
  const [gt, setGt] = useState("");
  const [cgt, setCgt] = useState("");
  const [res, setRes] = useState<Gstr1Result | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);

  const generate = async () => {
    setBusy(true); setErr(null); setRes(null);
    try {
      const data = await rpc<Gstr1Data>("gstr1_data", { p_org: org.id, p_gstin: gstin.trim().toUpperCase(), p_from: `${month}-01`, p_to: lastDay(month) });
      setRes(buildGstr1(data, { gstin, month, grossTurnover: gt ? Number(gt) : undefined, currentGrossTurnover: cgt ? Number(cgt) : undefined }));
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  const download = () => {
    if (!res) return;
    const blob = new Blob([JSON.stringify(res.json, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = `GSTR1_${gstin}_${String(res.json.fp)}.json`; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };
  const s = res?.summary;

  return (
    <Card title="GSTR-1 JSON (for the GST offline tool)">
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Return period"><input type="month" value={month} onChange={(e) => setMonth(e.target.value)} /></Field>
        <Field label="Seller GSTIN" hint={gstins.length ? undefined : "Add your GSTIN in Settings → Business"}>
          {gstins.length > 1 ? <select value={gstin} onChange={(e) => setGstin(e.target.value)}>{gstins.map((g) => <option key={g}>{g}</option>)}</select>
            : <input className="uppercase" value={gstin} onChange={(e) => setGstin(e.target.value)} />}
        </Field>
        <Field label="Aggregate turnover — preceding FY (₹)" hint="gt"><input inputMode="decimal" value={gt} onChange={(e) => setGt(e.target.value.replace(/[^\d.]/g, ""))} /></Field>
        <Field label="Turnover — current FY so far (₹)" hint="cur_gt"><input inputMode="decimal" value={cgt} onChange={(e) => setCgt(e.target.value.replace(/[^\d.]/g, ""))} /></Field>
        <Button onClick={generate} disabled={busy || !gstin.trim()}>{busy ? "Preparing…" : "Prepare JSON"}</Button>
      </div>
      {!!err && <div className="mt-3"><ErrorBox error={err} /></div>}

      {res && s && (
        <div className="mt-4 space-y-3">
          <Table head={["Section", "Count", "Taxable value", "Tax"]}>
            <tr><Td>B2B (registered buyers)</Td><Td num>{s.b2b.invoices}</Td><Td num>{formatINR(s.b2b.taxable, false)}</Td><Td num>{formatINR(s.b2b.tax, false)}</Td></tr>
            <tr><Td>B2CL (inter-state unregistered &gt; limit)</Td><Td num>{s.b2cl.invoices}</Td><Td num>{formatINR(s.b2cl.taxable, false)}</Td><Td num>{formatINR(s.b2cl.tax, false)}</Td></tr>
            <tr><Td>B2CS (other unregistered, summarised, net of small credit notes)</Td><Td num>{s.b2cs.rows} rows</Td><Td num>{formatINR(s.b2cs.taxable, false)}</Td><Td num>{formatINR(s.b2cs.tax, false)}</Td></tr>
            <tr><Td>Credit notes — registered (CDNR)</Td><Td num>{s.cdnr.notes}</Td><Td num>{formatINR(s.cdnr.taxable, false)}</Td><Td num>{formatINR(s.cdnr.tax, false)}</Td></tr>
            <tr><Td>Credit notes — unregistered (CDNUR)</Td><Td num>{s.cdnur.notes}</Td><Td num>{formatINR(s.cdnur.taxable, false)}</Td><Td num>{formatINR(s.cdnur.tax, false)}</Td></tr>
            <tr><Td>HSN summary (net of credit notes)</Td><Td num>{s.hsn.rows} rows</Td><Td num>{formatINR(s.hsn.taxable, false)}</Td><Td /></tr>
            <tr><Td>Documents issued</Td><Td num>{s.documents.invoicesIssued} inv · {s.documents.creditNotes} CN</Td><Td>{s.documents.invoicesCancelled} cancelled</Td><Td /></tr>
            <tr className="font-semibold"><Td>Net taxable (reconcile with Sales register − credit notes)</Td><Td /><Td num>{formatINR(s.netTaxable, false)}</Td><Td /></tr>
          </Table>
          {res.warnings.length > 0 && (
            <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
              <b>Check before filing</b>
              <ul className="mt-1 list-disc pl-5">{res.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
            </div>
          )}
          <div className="flex items-center gap-3"><Button onClick={download}>Download JSON</Button><Badge>schema {GSTR1_SCHEMA_VERSION} (unverified)</Badge></div>
        </div>
      )}
      <p className="mt-4 text-xs text-slate-500">
        This prepares a file laid out like the GST offline tool's GSTR-1 import. It does <b>not</b> file anything. The portal's schema, version and limits change, and this layout has not been
        validated against the live tool — open the file in the official offline tool and have your CA review it before filing. e-invoice (IRN) data, B2B amendments, exports, nil-rated/exempt tables
        and cess are not included.
      </p>
    </Card>
  );
}
