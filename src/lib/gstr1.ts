import { money, round2, sum, type MoneyInput } from "./money";
import { isValidGstin } from "./gst";

/**
 * Maps recorded sales to a GSTR-1 JSON laid out like the GST offline tool's import file.
 *
 * IMPORTANT: this is a best-effort preparation aid. The portal's schema, version string, thresholds and mandatory fields change over time and
 * were NOT validated against the live GST offline tool or portal. Always load the file in the official offline tool / get your CA to review it
 * before filing. Nothing is uploaded or filed by this software.
 */
export const GSTR1_SCHEMA_VERSION = "GST3.0.4"; // configurable constant — confirm the version your offline tool expects
export const B2CL_THRESHOLD = 250000;            // inter-state unregistered invoices above this go to B2CL — confirm current limit
export const DEFAULT_UQC = "NOS";                // strips/bottles are all reported as NOS here — confirm with your CA

export interface Gstr1Tax { rate: MoneyInput; taxable: MoneyInput; cgst: MoneyInput; sgst: MoneyInput; igst: MoneyInput }
export interface Gstr1Invoice { no: string; date: string; ctin: string | null; name: string; pos: string; supply_type: "intra" | "inter"; total: MoneyInput; tax: Gstr1Tax[] }
export interface Gstr1CreditNote { no: string; date: string; invoice_no: string; invoice_date: string; ctin: string | null; pos: string; supply_type: "intra" | "inter"; total: MoneyInput; tax: Gstr1Tax[] }
export interface Gstr1Hsn { hsn: string; rate: MoneyInput; qty: MoneyInput; val: MoneyInput; taxable: MoneyInput; igst: MoneyInput; cgst: MoneyInput; sgst: MoneyInput }
export interface Gstr1Data {
  invoices: Gstr1Invoice[]; credit_notes: Gstr1CreditNote[]; hsn: Gstr1Hsn[];
  invoice_numbers: { no: string; status: string }[]; credit_note_numbers: string[];
}
export interface Gstr1Options { gstin: string; month: string /* YYYY-MM */; grossTurnover?: number; currentGrossTurnover?: number }

const n2 = (v: MoneyInput) => Number(round2(v).toFixed(2));
const dmy = (iso: string) => iso.slice(0, 10).split("-").reverse().join("-");
const rt = (v: MoneyInput) => Number(money(v).toString());

const itmsFull = (tax: Gstr1Tax[]) => tax.map((t, i) => ({ num: i + 1, itm_det: { txval: n2(t.taxable), rt: rt(t.rate), iamt: n2(t.igst), camt: n2(t.cgst), samt: n2(t.sgst), csamt: 0 } }));
const itmsInter = (tax: Gstr1Tax[]) => tax.map((t, i) => ({ num: i + 1, itm_det: { txval: n2(t.taxable), rt: rt(t.rate), iamt: n2(t.igst), csamt: 0 } }));
const sumTax = (tax: Gstr1Tax[], k: "taxable" | "cgst" | "sgst" | "igst") => sum(tax.map((t) => t[k]));

interface Series { prefix: string; nums: { no: string; cancelled: boolean }[] }
function seriesOf(items: { no: string; cancelled: boolean }[]): Series[] {
  const m = new Map<string, Series>();
  for (const it of items) {
    const prefix = it.no.includes("/") ? it.no.slice(0, it.no.lastIndexOf("/")) : "";
    const s = m.get(prefix) ?? { prefix, nums: [] };
    s.nums.push(it); m.set(prefix, s);
  }
  return [...m.values()];
}

export interface Gstr1Result {
  json: Record<string, unknown>;
  warnings: string[];
  summary: {
    b2b: { invoices: number; taxable: string; tax: string };
    b2cl: { invoices: number; taxable: string; tax: string };
    b2cs: { rows: number; taxable: string; tax: string };
    cdnr: { notes: number; taxable: string; tax: string };
    cdnur: { notes: number; taxable: string; tax: string };
    hsn: { rows: number; taxable: string };
    documents: { invoicesIssued: number; invoicesCancelled: number; creditNotes: number };
    netTaxable: string;   // sum over everything above, for reconciliation with the sales register
  };
}

export function buildGstr1(data: Gstr1Data, opt: Gstr1Options): Gstr1Result {
  const gstin = opt.gstin.trim().toUpperCase();
  if (!gstin) throw new Error("Your business GSTIN is required to prepare GSTR-1. Add it in Settings → Business.");
  if (!/^\d{4}-\d{2}$/.test(opt.month)) throw new Error("Choose a filing month.");
  const warnings: string[] = [];
  if (!isValidGstin(gstin)) warnings.push(`Seller GSTIN ${gstin} fails the format/check-digit validation.`);
  const fp = opt.month.slice(5, 7) + opt.month.slice(0, 4);

  // ---------------------------------------------------------------- invoices -> b2b / b2cl / b2cs
  const b2b = new Map<string, Record<string, unknown>[]>();
  const b2cl = new Map<string, Record<string, unknown>[]>();
  const b2cs = new Map<string, { sply_ty: string; pos: string; rt: number; txval: ReturnType<typeof money>; iamt: ReturnType<typeof money>; camt: ReturnType<typeof money>; samt: ReturnType<typeof money> }>();
  const addB2cs = (inv: { supply_type: string; pos: string }, t: Gstr1Tax, sign: 1 | -1) => {
    const sply = inv.supply_type === "inter" ? "INTER" : "INTRA";
    const key = `${sply}|${inv.pos}|${rt(t.rate)}`;
    const cur = b2cs.get(key) ?? { sply_ty: sply, pos: inv.pos, rt: rt(t.rate), txval: money(0), iamt: money(0), camt: money(0), samt: money(0) };
    const s = money(sign);
    cur.txval = cur.txval.plus(money(t.taxable).times(s)); cur.iamt = cur.iamt.plus(money(t.igst).times(s));
    cur.camt = cur.camt.plus(money(t.cgst).times(s)); cur.samt = cur.samt.plus(money(t.sgst).times(s));
    b2cs.set(key, cur);
  };
  const badCtin = new Set<string>();
  const stat = { b2b: { n: 0, tx: money(0), tax: money(0) }, b2cl: { n: 0, tx: money(0), tax: money(0) }, cdnr: { n: 0, tx: money(0), tax: money(0) }, cdnur: { n: 0, tx: money(0), tax: money(0) } };
  const taxAmt = (tax: Gstr1Tax[]) => sumTax(tax, "cgst").plus(sumTax(tax, "sgst")).plus(sumTax(tax, "igst"));
  let net = money(0);

  for (const inv of data.invoices) {
    net = net.plus(sumTax(inv.tax, "taxable"));
    if (inv.ctin) {
      const ctin = inv.ctin.toUpperCase();
      if (!isValidGstin(ctin)) badCtin.add(ctin);
      const list = b2b.get(ctin) ?? [];
      list.push({ inum: inv.no, idt: dmy(inv.date), val: n2(inv.total), pos: inv.pos, rchrg: "N", inv_typ: "R", itms: itmsFull(inv.tax) });
      b2b.set(ctin, list);
      stat.b2b.n++; stat.b2b.tx = stat.b2b.tx.plus(sumTax(inv.tax, "taxable")); stat.b2b.tax = stat.b2b.tax.plus(taxAmt(inv.tax));
    } else if (inv.supply_type === "inter" && money(inv.total).gt(B2CL_THRESHOLD)) {
      const list = b2cl.get(inv.pos) ?? [];
      list.push({ inum: inv.no, idt: dmy(inv.date), val: n2(inv.total), itms: itmsInter(inv.tax) });
      b2cl.set(inv.pos, list);
      stat.b2cl.n++; stat.b2cl.tx = stat.b2cl.tx.plus(sumTax(inv.tax, "taxable")); stat.b2cl.tax = stat.b2cl.tax.plus(taxAmt(inv.tax));
    } else {
      for (const t of inv.tax) addB2cs(inv, t, 1);
    }
  }

  // ---------------------------------------------------------------- credit notes -> cdnr / cdnur / (netted into b2cs)
  const cdnr = new Map<string, Record<string, unknown>[]>();
  const cdnur: Record<string, unknown>[] = [];
  for (const cn of data.credit_notes) {
    net = net.minus(sumTax(cn.tax, "taxable"));
    if (cn.ctin) {
      const ctin = cn.ctin.toUpperCase();
      if (!isValidGstin(ctin)) badCtin.add(ctin);
      const list = cdnr.get(ctin) ?? [];
      list.push({ ntty: "C", nt_num: cn.no, nt_dt: dmy(cn.date), val: n2(cn.total), pos: cn.pos, rchrg: "N", inv_typ: "R", p_gst: "N", itms: itmsFull(cn.tax) });
      cdnr.set(ctin, list);
      stat.cdnr.n++; stat.cdnr.tx = stat.cdnr.tx.plus(sumTax(cn.tax, "taxable")); stat.cdnr.tax = stat.cdnr.tax.plus(taxAmt(cn.tax));
    } else if (cn.supply_type === "inter" && money(cn.total).gt(B2CL_THRESHOLD)) {
      cdnur.push({ typ: "B2CL", ntty: "C", nt_num: cn.no, nt_dt: dmy(cn.date), val: n2(cn.total), pos: cn.pos, p_gst: "N", itms: itmsInter(cn.tax) });
      stat.cdnur.n++; stat.cdnur.tx = stat.cdnur.tx.plus(sumTax(cn.tax, "taxable")); stat.cdnur.tax = stat.cdnur.tax.plus(taxAmt(cn.tax));
    } else {
      for (const t of cn.tax) addB2cs(cn, t, -1); // small unregistered credit notes reduce B2C-small totals
    }
  }
  if (badCtin.size) warnings.push(`${badCtin.size} buyer GSTIN(s) fail validation: ${[...badCtin].slice(0, 5).join(", ")}${badCtin.size > 5 ? "…" : ""}`);

  // ---------------------------------------------------------------- HSN
  const hsnRows = data.hsn.filter((h) => !money(h.qty).isZero() || !money(h.taxable).isZero());
  if (hsnRows.some((h) => !h.hsn)) warnings.push("Some items have no HSN code; they are listed with an empty HSN and the portal will reject them.");
  const hsnData = hsnRows.map((h, i) => ({
    num: i + 1, hsn_sc: h.hsn, desc: "", uqc: DEFAULT_UQC, qty: Number(money(h.qty).toString()), val: n2(h.val), rt: rt(h.rate),
    txval: n2(h.taxable), iamt: n2(h.igst), camt: n2(h.cgst), samt: n2(h.sgst), csamt: 0,
  }));
  warnings.push(`HSN quantities are reported in UQC "${DEFAULT_UQC}" and are net of credit notes — confirm both with your CA.`);

  // ---------------------------------------------------------------- document issue summary
  const docDet: unknown[] = [];
  const mkDocs = (label: string, docNum: number, items: { no: string; cancelled: boolean }[]) => {
    if (!items.length) return;
    const docs = seriesOf(items).map((s, i) => {
      const sorted = [...s.nums].sort((a, b) => a.no.localeCompare(b.no));
      const seq = (x: string) => Number(x.slice(x.lastIndexOf("/") + 1));
      const span = seq(sorted[sorted.length - 1].no) - seq(sorted[0].no) + 1;
      if (Number.isFinite(span) && span !== sorted.length) warnings.push(`${label} series ${s.prefix || "(none)"}: ${span - sorted.length} number(s) missing between ${sorted[0].no} and ${sorted[sorted.length - 1].no} in this month.`);
      const cancel = sorted.filter((x) => x.cancelled).length;
      return { num: i + 1, from: sorted[0].no, to: sorted[sorted.length - 1].no, totnum: sorted.length, cancel, net_issue: sorted.length - cancel };
    });
    docDet.push({ doc_num: docNum, doc_typ: label, docs });
  };
  mkDocs("Invoices for outward supply", 1, data.invoice_numbers.map((x) => ({ no: x.no, cancelled: x.status === "cancelled" })));
  mkDocs("Credit Note", 5, data.credit_note_numbers.map((no) => ({ no, cancelled: false })));

  if (!opt.grossTurnover) warnings.push("Aggregate turnover (gt / cur_gt) was left at 0 — enter your figures before filing.");
  if (!data.invoices.length && !data.credit_notes.length) warnings.push("There are no invoices or credit notes in this period.");

  const json: Record<string, unknown> = {
    gstin, fp, version: GSTR1_SCHEMA_VERSION, hash: "hash",
    gt: n2(opt.grossTurnover ?? 0), cur_gt: n2(opt.currentGrossTurnover ?? 0),
    ...(b2b.size ? { b2b: [...b2b].map(([ctin, inv]) => ({ ctin, inv })) } : {}),
    ...(b2cl.size ? { b2cl: [...b2cl].map(([pos, inv]) => ({ pos, inv })) } : {}),
    ...(b2cs.size ? { b2cs: [...b2cs.values()].filter((r) => !r.txval.isZero() || !r.iamt.isZero() || !r.camt.isZero()).map((r) => ({
      sply_ty: r.sply_ty, rt: r.rt, typ: "OE", pos: r.pos, txval: n2(r.txval), iamt: n2(r.iamt), camt: n2(r.camt), samt: n2(r.samt), csamt: 0 })) } : {}),
    ...(cdnr.size ? { cdnr: [...cdnr].map(([ctin, nt]) => ({ ctin, nt })) } : {}),
    ...(cdnur.length ? { cdnur } : {}),
    ...(hsnData.length ? { hsn: { data: hsnData } } : {}),
    ...(docDet.length ? { doc_issue: { doc_det: docDet } } : {}),
  };

  const b2csRows = [...b2cs.values()];
  const b2csTx = sum(b2csRows.map((r) => r.txval)), b2csTax = sum(b2csRows.flatMap((r) => [r.iamt, r.camt, r.samt]));
  return {
    json, warnings,
    summary: {
      b2b: { invoices: stat.b2b.n, taxable: stat.b2b.tx.toFixed(2), tax: stat.b2b.tax.toFixed(2) },
      b2cl: { invoices: stat.b2cl.n, taxable: stat.b2cl.tx.toFixed(2), tax: stat.b2cl.tax.toFixed(2) },
      b2cs: { rows: b2csRows.length, taxable: b2csTx.toFixed(2), tax: b2csTax.toFixed(2) },
      cdnr: { notes: stat.cdnr.n, taxable: stat.cdnr.tx.toFixed(2), tax: stat.cdnr.tax.toFixed(2) },
      cdnur: { notes: stat.cdnur.n, taxable: stat.cdnur.tx.toFixed(2), tax: stat.cdnur.tax.toFixed(2) },
      hsn: { rows: hsnData.length, taxable: sum(hsnData.map((h) => h.txval)).toFixed(2) },
      documents: { invoicesIssued: data.invoice_numbers.length, invoicesCancelled: data.invoice_numbers.filter((x) => x.status === "cancelled").length, creditNotes: data.credit_note_numbers.length },
      netTaxable: net.toFixed(2),
    },
  };
}
