import { formatINR } from "./money";

export interface Statement {
  customer: { name: string; gstin: string | null; address: string | null };
  from: string; to: string; opening_balance: number | string; closing_balance: number | string;
  entries: { date: string; type: string; narration: string | null; debit: number | string; credit: number | string }[];
}
const d = (s: string) => s.split("-").reverse().join("/");

export async function buildStatementPdf(s: Statement, orgName: string): Promise<Blob> {
  const [{ jsPDF }, { default: autoTable }] = await Promise.all([import("jspdf"), import("jspdf-autotable")]);
  const doc = new jsPDF({ unit: "mm", format: "a4" });
  doc.setFont("helvetica", "bold").setFontSize(14).text(orgName, 14, 16);
  doc.setFontSize(11).text("Statement of Account", 14, 23);
  doc.setFont("helvetica", "normal").setFontSize(9).text([s.customer.name, s.customer.address ?? "", s.customer.gstin ? `GSTIN: ${s.customer.gstin}` : ""].filter(Boolean), 14, 29);
  doc.text(`Period: ${d(s.from)} to ${d(s.to)}`, 196, 16, { align: "right" });

  let running = Number(s.opening_balance);
  const rows = s.entries.map((e) => {
    running += Number(e.debit) - Number(e.credit);
    return [d(e.date), e.type.replace("_", " "), e.narration ?? "", Number(e.debit) ? formatINR(e.debit, false) : "", Number(e.credit) ? formatINR(e.credit, false) : "", formatINR(running, false)];
  });
  autoTable(doc, {
    startY: 42, styles: { fontSize: 8.5 }, headStyles: { fillColor: [6, 78, 59] },
    columnStyles: { 3: { halign: "right" }, 4: { halign: "right" }, 5: { halign: "right" } },
    head: [["Date", "Type", "Particulars", "Debit", "Credit", "Balance"]],
    body: [["", "", "Opening balance", "", "", formatINR(s.opening_balance, false)], ...rows, ["", "", "Closing balance", "", "", formatINR(s.closing_balance, false)]],
    didParseCell: (h) => { if (h.section === "body" && (h.row.index === 0 || h.row.index === rows.length + 1)) h.cell.styles.fontStyle = "bold"; },
  });
  doc.setFontSize(8).setTextColor(110).text("Positive balance = amount receivable from the retailer. Computer generated statement.", 14, 285);
  return doc.output("blob");
}
