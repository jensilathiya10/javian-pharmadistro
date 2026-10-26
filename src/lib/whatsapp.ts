import { formatINR, round2, type MoneyInput } from "./money";

/**
 * Normalises an Indian mobile number to E.164 digits without '+' (e.g. "919876543210").
 * Accepts: 9876543210, 09876543210, 919876543210, +91 98765-43210, 0091 9876543210.
 * Never blindly prepends 91 — a number that already carries the country code is left alone.
 */
export function normalizeIndianPhone(input: string): string {
  let d = (input ?? "").replace(/\D/g, "");
  if (d.startsWith("0091")) d = d.slice(2);
  if (d.length === 12 && d.startsWith("91")) d = d.slice(2);
  else if (d.length === 11 && d.startsWith("0")) d = d.slice(1);
  if (!/^[6-9][0-9]{9}$/.test(d)) throw new Error("Enter a valid 10-digit Indian mobile number.");
  return "91" + d;
}

/**
 * Builds a wa.me link with a prefilled message. This only OPENS WhatsApp: the user must press send,
 * and no PDF is attached — the recipient gets a link, so it must be a short-lived signed URL.
 */
export function buildWhatsAppInvoiceLink(phone: string, invoiceUrl: string, totalAmount: MoneyInput, invoiceNo?: string): string {
  // https only; plain http is tolerated for loopback hosts so the local dev stack can be exercised (not reachable by a recipient anyway)
  if (!invoiceUrl || !/^(https:\/\/|http:\/\/(localhost|127\.0\.0\.1)[:/])/.test(invoiceUrl)) throw new Error("A valid https invoice URL is required.");
  const digits = normalizeIndianPhone(phone);
  const message =
    `Hello! Your invoice${invoiceNo ? ` ${invoiceNo}` : ""} of ${formatINR(totalAmount)} is ready.\n` +
    `View PDF (link expires soon): ${invoiceUrl}`;
  return `https://wa.me/${digits}?text=${encodeURIComponent(message)}`;
}

export const isValidUpiId = (v: string) => /^[A-Za-z0-9._-]{2,}@[A-Za-z]{2,}$/.test(v.trim());

/** UPI deep link (works when opened on a phone with a UPI app). Amount is a fixed 2-decimal string, never a float. */
export function buildUpiLink(upiId: string, payeeName: string, amount: MoneyInput, note: string): string {
  if (!isValidUpiId(upiId)) throw new Error("Enter a valid UPI ID (for example shop@okbank).");
  const am = round2(amount);
  if (am.lte(0)) throw new Error("Amount must be greater than zero.");
  const q = new URLSearchParams({ pa: upiId.trim(), pn: payeeName, am: am.toFixed(2), cu: "INR", tn: note });
  return `upi://pay?${q.toString()}`;
}

export interface ReminderInput {
  phone: string; retailer: string; businessName: string; totalDue: MoneyInput; upiId?: string | null;
  invoices: { invoiceNo: string; dueDate: string; amount: MoneyInput; daysOverdue: number }[];
}
/**
 * Polite overdue reminder as a prefilled WhatsApp message (manual send). Lists up to 5 invoices; includes the UPI ID in plain text
 * (WhatsApp often won't make upi:// links tappable) plus the deep link when a UPI ID is configured.
 */
export function buildReminderLink(r: ReminderInput): string {
  const digits = normalizeIndianPhone(r.phone);
  const lines = r.invoices.slice(0, 5).map((i) => `• ${i.invoiceNo} — ${formatINR(i.amount)} (due ${i.dueDate}, ${i.daysOverdue} days overdue)`);
  if (r.invoices.length > 5) lines.push(`• …and ${r.invoices.length - 5} more`);
  let msg = `Hello ${r.retailer},\nThis is a gentle reminder from ${r.businessName}. The following invoices are pending:\n${lines.join("\n")}\nTotal due: ${formatINR(r.totalDue)}\n`;
  if (r.upiId) msg += `\nPay by UPI to ${r.upiId}\n${buildUpiLink(r.upiId, r.businessName, r.totalDue, "Invoice payment")}\n`;
  msg += "\nPlease ignore this message if you have already paid. Thank you!";
  return `https://wa.me/${digits}?text=${encodeURIComponent(msg)}`;
}

/** Future adapter seam for the official WhatsApp Business API (paid, needs credentials). Not used by default. */
export interface WhatsAppProvider {
  readonly kind: "manual-link" | "business-api";
  send(args: { phone: string; invoiceUrl: string; totalAmount: string; invoiceNo: string }): Promise<{ status: "prepared" | "sent"; url?: string }>;
}
export const manualLinkProvider: WhatsAppProvider = {
  kind: "manual-link",
  async send({ phone, invoiceUrl, totalAmount, invoiceNo }) {
    return { status: "prepared", url: buildWhatsAppInvoiceLink(phone, invoiceUrl, totalAmount, invoiceNo) };
  },
};
