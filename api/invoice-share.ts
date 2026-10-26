import { z } from "zod";
import { adminClient, handler, HttpError, rateLimit, userClient } from "./_lib/server";

const body = z.object({
  invoiceId: z.string().uuid(),
  expiresInHours: z.number().int().min(1).max(72).default(24),
});

/**
 * POST /api/invoice-share  { invoiceId, expiresInHours? }
 * Returns a short-lived signed URL for the invoice PDF. The caller must be a member who can read the invoice
 * (checked through RLS with their own JWT); only then is the service role used to sign the private object.
 */
export default handler(async (req, res) => {
  if (req.method !== "POST") throw new HttpError(405, "Use POST");
  const parsed = body.safeParse(req.body);
  if (!parsed.success) throw new HttpError(400, "Invalid request");
  const { invoiceId, expiresInHours } = parsed.data;

  const { client } = userClient(req);
  const { data: auth, error: authErr } = await client.auth.getUser();
  if (authErr || !auth.user) throw new HttpError(401, "Invalid or expired session");
  rateLimit(`share:${auth.user.id}`);

  // RLS: returns nothing unless this user is a member of the invoice's organization/branch.
  const { data: invoice, error } = await client.from("invoices").select("id, org_id, pdf_path, status").eq("id", invoiceId).maybeSingle();
  if (error) throw new HttpError(500, "Could not load invoice");
  if (!invoice) throw new HttpError(404, "Invoice not found");
  if (!invoice.pdf_path || !invoice.pdf_path.startsWith(`${invoice.org_id}/`)) throw new HttpError(409, "Invoice PDF has not been generated yet");

  const { data: signed, error: signErr } = await adminClient().storage.from("invoices").createSignedUrl(invoice.pdf_path, expiresInHours * 3600);
  if (signErr || !signed) throw new HttpError(500, "Could not create share link");

  res.status(200).json({ url: signed.signedUrl, expiresAt: new Date(Date.now() + expiresInHours * 3600_000).toISOString() });
});
