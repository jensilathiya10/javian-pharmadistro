import { formatINR } from "./money";
import type { InvoicePdfData } from "./invoicePdf";

/** 80 mm thermal-style receipt for a retail bill. Uses the persisted server figures only. Built on demand (jsPDF is lazy-loaded). */
export async function buildReceiptPdf(d: InvoicePdfData, payments: { method: string; amount: number | string }[] = []): Promise<Blob> {
  const { jsPDF } = await import("jspdf");
  const { invoice: inv, items, org, branch } = d;
  const W = 80, M = 4;
  const height = 70 + items.length * 11 + payments.length * 4;
  const doc = new jsPDF({ unit: "mm", format: [W, Math.max(height, 100)] });
  let y = 6;
  const center = (t: string, size = 8, bold = false) => { doc.setFont("helvetica", bold ? "bold" : "normal").setFontSize(size).text(t, W / 2, y, { align: "center" }); y += size * 0.5 + 1.2; };
  const row = (l: string, r: string, bold = false) => { doc.setFont("helvetica", bold ? "bold" : "normal").setFontSize(8).text(l, M, y); doc.text(r, W - M, y, { align: "right" }); y += 4; };
  const rule = () => { doc.setDrawColor(150).setLineDashPattern([0.6, 0.6], 0).line(M, y, W - M, y); y += 3; };

  center(org.name, 10, true);
  if (branch.address ?? org.address) center((branch.address ?? org.address)!, 7);
  center(`GSTIN: ${inv.seller_gstin ?? "—"}${org.drug_license_no ? `  DL: ${org.drug_license_no}` : ""}`, 7);
  center("RETAIL INVOICE / CASH MEMO" + (inv.status === "cancelled" ? " (VOID)" : ""), 8, true);
  rule();
  row(`Bill: ${inv.invoice_no}`, inv.invoice_date.split("-").reverse().join("/"));
  if (inv.customer_name && inv.customer_name !== "Walk-in") row(`Patient: ${inv.customer_name}`, "");
  rule();
  for (const it of items) {
    doc.setFont("helvetica", "bold").setFontSize(8).text(it.product_name.slice(0, 34), M, y); y += 3.6;
    doc.setFont("helvetica", "normal").setFontSize(7)
      .text(`B:${it.batch_no}  Exp:${it.expiry_date.slice(5, 7)}/${it.expiry_date.slice(2, 4)}  MRP ${formatINR(it.mrp, false)}`, M, y); y += 3.4;
    doc.setFontSize(8).text(`${it.qty} x ${formatINR(it.mrp, false)}${Number(it.discount_pct) ? `  -${Number(it.discount_pct)}%` : ""}  (GST ${Number(it.gst_rate)}%)`, M, y);
    doc.text(formatINR(it.line_total, false), W - M, y, { align: "right" }); y += 4.2;
  }
  rule();
  if (Number(inv.discount_total) > 0) row("Discount given", formatINR(inv.discount_total, false));
  row("Taxable value", formatINR(inv.taxable_total, false));
  row("CGST", formatINR(inv.cgst_total, false)); row("SGST", formatINR(inv.sgst_total, false));
  if (Number(inv.round_off) !== 0) row("Round off", formatINR(inv.round_off, false));
  row("TOTAL (incl. GST)", formatINR(inv.grand_total), true);
  if (payments.length) { rule(); payments.forEach((p) => row(`Paid ${p.method}`, formatINR(p.amount, false))); }
  rule();
  center("Prices are MRP inclusive of GST. Thank you!", 7);
  center("Medicines once sold are not returnable unless wrong/damaged.", 6.5);
  return doc.output("blob");
}
