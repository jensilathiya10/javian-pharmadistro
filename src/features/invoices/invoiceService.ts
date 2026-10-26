import { buildInvoicePdf, type InvoicePdfData } from "@/lib/invoicePdf";
import { buildWhatsAppInvoiceLink } from "@/lib/whatsapp";
import { must, rpc, supabase } from "@/lib/supabase";
import { INVOICE_ITEM_COLS } from "@/lib/columns";
import type { Branch, Invoice, InvoiceItem, Organization } from "@/types/db";

export const SHARE_LINK_HOURS = 24; // long enough for a retailer to open it the same/next day, short enough to limit exposure

export async function loadInvoiceBundle(invoiceId: string): Promise<InvoicePdfData & { customerPhone: string | null }> {
  const invoice = must(await supabase.from("invoices").select("*").eq("id", invoiceId).single()) as Invoice;
  const [items, org, branch, customer] = await Promise.all([
    supabase.from("invoice_items").select(INVOICE_ITEM_COLS).eq("invoice_id", invoiceId).order("line_no").then((r) => must(r) as InvoiceItem[]),
    supabase.from("organizations").select("*").eq("id", invoice.org_id).single().then((r) => must(r) as Organization),
    supabase.from("branches").select("*").eq("id", invoice.branch_id).single().then((r) => must(r) as Branch),
    supabase.from("customers").select("name,address,gstin,phone,drug_license_no").eq("id", invoice.customer_id).single()
      .then((r) => must(r) as { name: string; address: string | null; gstin: string | null; phone: string | null; drug_license_no: string | null }),
  ]);
  return { invoice, items, org, branch, customer, customerPhone: customer.phone };
}

export async function renderInvoicePdf(invoiceId: string) {
  const bundle = await loadInvoiceBundle(invoiceId);
  return { blob: await buildInvoicePdf(bundle), bundle };
}

/** Generates the PDF, stores it in the private bucket (upsert = regeneration), and records its path. */
export async function storeInvoicePdf(invoiceId: string): Promise<{ path: string; bundle: Awaited<ReturnType<typeof loadInvoiceBundle>>; blob: Blob }> {
  const { blob, bundle } = await renderInvoicePdf(invoiceId);
  const path = `${bundle.invoice.org_id}/${invoiceId}.pdf`;
  const up = await supabase.storage.from("invoices").upload(path, blob, { contentType: "application/pdf", upsert: true });
  if (up.error) throw new Error(`Could not store the PDF: ${up.error.message}`);
  await rpc("set_invoice_pdf", { p_invoice: invoiceId, p_path: path });
  return { path, bundle, blob };
}

/** Short-lived signed URL. Prefers the serverless endpoint (server-side membership check + logging); falls back to the user's own session. */
export async function createShareUrl(invoiceId: string, path: string, hours = SHARE_LINK_HOURS): Promise<string> {
  const { data: sess } = await supabase.auth.getSession();
  try {
    const res = await fetch("/api/invoice-share", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${sess.session?.access_token ?? ""}` },
      body: JSON.stringify({ invoiceId, expiresInHours: hours }),
    });
    const isJson = res.headers.get("content-type")?.includes("application/json");
    if (isJson && res.ok) return (await res.json()).url as string;
    if (isJson) throw new Error((await res.json().catch(() => ({}))).error ?? `Share endpoint failed (${res.status})`);
    // non-JSON (e.g. Vite dev server has no /api): fall through to client-side signing
  } catch (e) {
    if (!(e instanceof TypeError)) throw e; // network error => fall through to client-side signing
  }
  const signed = await supabase.storage.from("invoices").createSignedUrl(path, hours * 3600);
  if (signed.error || !signed.data) throw new Error("Could not create a share link");
  return signed.data.signedUrl;
}

/** Prepares (does NOT send) a WhatsApp message and opens it. The user still has to press send. */
export async function shareOnWhatsApp(invoiceId: string): Promise<void> {
  const { path, bundle } = await storeInvoicePdf(invoiceId);
  if (!bundle.customerPhone) throw new Error("This retailer has no phone number. Add one on the Retailers page.");
  const url = await createShareUrl(invoiceId, path);
  const link = buildWhatsAppInvoiceLink(bundle.customerPhone, url, bundle.invoice.grand_total, bundle.invoice.invoice_no);
  await supabase.from("notification_logs").insert({
    org_id: bundle.invoice.org_id, channel: "whatsapp_link", recipient: bundle.customerPhone, ref_type: "invoice", ref_id: invoiceId, status: "prepared",
  });
  window.open(link, "_blank", "noopener,noreferrer");
}
