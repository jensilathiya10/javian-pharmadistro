import { createClient } from "@supabase/supabase-js";

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined;

export const isConfigured = Boolean(url && key);

/** Refuse to boot if someone pasted a privileged key into a VITE_ variable (it would ship to every browser). */
function assertPublicKey(k: string) {
  if (k.startsWith("sb_secret_")) throw new Error("VITE_SUPABASE_PUBLISHABLE_KEY contains a secret key. Use the publishable/anon key only.");
  const parts = k.split(".");
  if (parts.length === 3) {
    try {
      const role = JSON.parse(atob(parts[1].replace(/-/g, "+").replace(/_/g, "/"))).role;
      if (role === "service_role") throw new Error("VITE_SUPABASE_PUBLISHABLE_KEY is a service_role key. Never expose it to the browser.");
    } catch (e) {
      if (e instanceof Error && e.message.includes("service_role")) throw e;
    }
  }
}
if (key) assertPublicKey(key);

export const supabase = createClient(url ?? "http://localhost:54321", key ?? "not-configured", {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
});

const MESSAGES: Record<string, string> = {
  INSUFFICIENT_STOCK: "Not enough unexpired stock",
  CREDIT_LIMIT_EXCEEDED: "Credit limit exceeded for this retailer",
  CREDIT_OVERRIDE_FORBIDDEN: "Only an owner/admin can override the credit limit",
  BATCH_OVERRIDE_FORBIDDEN: "Only an owner/admin can pick a batch manually",
  SCHEME_NOT_APPLICABLE: "That free quantity is not covered by an active trade scheme",
  FORBIDDEN: "You do not have permission to do that",
  NOT_AUTHENTICATED: "Please sign in again",
  REASON_REQUIRED: "A reason is required",
  FREE_GOODS_NOT_APPROVED: "Free quantities (offers such as 10+1) are switched off in live mode until your CA has approved how they are taxed. Remove the free units or ask the owner",
  LICENCE_EXCEPTIONS_DISABLED: "Expired-licence exceptions are switched off for this business until a pharmacist or drug-law adviser confirms they are lawful",
  DEMO_ACCOUNT_BLOCKED: "Demo/test accounts cannot be added to a business in live mode",
  DEMO_ACCOUNTS_ACTIVE: "Live mode cannot be switched on while demo/test accounts (@javian.test) are still active. Deactivate them first",
  TAX_RATE_UNVERIFIED: "This medicine has no verified GST rate yet, so it cannot be billed. Ask the owner or accountant to verify the rate under Settings, GST rates",
  PACK_NOT_DEFINED: "That pack size is not set up for this medicine",
  PACK_QTY_INVALID: "Enter a whole number of packs",
  PACK_FACTOR_INVALID: "A pack must hold at least 2 units",
  QTY_NOT_MULTIPLE: "This medicine can only be sold in whole multiples (for example full boxes)",
  STOCK_RESERVED: "That stock is promised to an approved customer order",
  INSUFFICIENT_UNRESERVED_STOCK: "There is not enough free stock to approve this order. The rest is already promised to other orders",
  ORDER_MISMATCH: "This order does not match the customer or branch of the invoice",
  CREDIT_HOLD: "This retailer is on credit hold. Ask a manager to override with a reason, or clear the hold",
  OVERDUE_BLOCK: "This retailer has an invoice overdue beyond the allowed days. Collect payment first, or ask a manager to override",
  CREDIT_LIMIT_NOT_SET: "No credit limit has been set for this retailer. Set one on the retailer record, or ask a manager to override",
  OVERRIDE_REASON_REQUIRED: "Write the reason for the override (at least 5 characters)",
  CREDIT_LIMIT_REQUIRED: "Enter a credit limit above zero, or choose another credit option",
  GSTIN_INVALID: "That GSTIN is not valid. Check all 15 characters",
  GSTIN_STATE_MISMATCH: "The GSTIN's state does not match the retailer's state",
  GSTIN_REQUIRED: "A registered retailer needs a GSTIN",
  GSTIN_WITH_UNREGISTERED: "An unregistered retailer cannot have a GSTIN",
  EXCEPTION_TOO_LONG: "A licence exception can last at most 30 days",
  NO_DIFFERENCE: "That item no longer shows a difference. Refresh the page",
  BUYER_DRUG_LICENCE_EXPIRED: "This buyer's drug licence has expired. Renew the date on the retailer record after checking the new certificate",
  SECOND_PERSON_REQUIRED: "A different person must verify this rate (the owner may verify their own)",
  TAX_RATE_OVERLAP: "A verified rate for this HSN already covers part of these dates",
  TAX_RATE_NOT_DRAFT: "Only a draft rate can be verified",
  LICENCE_NUMBER_REQUIRED: "Enter the drug licence number first",
  WHATSAPP_INCOMPLETE: "Enter the phone number ID and the invoice template name before enabling WhatsApp",
  IDEMPOTENCY_KEY_REUSED: "That request could not be processed. Please try again",
  INVALID_QTY: "Quantities must be whole numbers between 1 and 100000",
  INVALID_LINES: "Add at least one item (maximum 100)",
  PRODUCT_NOT_FOUND: "One of the medicines is no longer available",
  TOO_MANY_OPEN_ORDERS: "You have too many open orders. Wait for some to be reviewed or cancel them",
  TOO_MANY_OPEN_REQUESTS: "You already have several open requests. Wait for a reply first",
  ORDER_CLOSED: "This order has already been handled and can no longer be changed",
  REQUEST_CLOSED: "This request has already been answered",
  MESSAGE_REQUIRED: "Please describe the problem (at least 5 characters)",
  USER_NOT_FOUND: "No account with that email. Ask them to sign up first",
  OPENING_BALANCE_EXISTS: "An opening balance already exists for this retailer",
  RETURN_QTY_EXCEEDS_SOLD: "Return quantity exceeds what was sold",
  INVOICE_HAS_PAYMENTS: "Reverse the payments on this invoice first",
  INVOICE_HAS_CREDIT_NOTES: "This invoice already has credit notes",
  EXPIRED_BATCH_REJECTED: "Expired batches cannot be received",
  BATCH_EXPIRY_MISMATCH: "This batch number already exists with a different expiry",
  BUYER_DRUG_LICENCE_REQUIRED: "Scheduled drug needs the buyer's drug licence number",
  INVALID_INVITE: "That invite code is not valid, has already been used, or has expired. Ask your distributor for a new one",
  CLAIM_ALREADY_REVIEWED: "That payment note has already been reviewed",
  TOO_MANY_PENDING_CLAIMS: "You already have several payment notes waiting. Please wait for them to be confirmed",
  INVALID_DATE: "Choose a date within the last 90 days (not in the future)",
  SUBSCRIPTION_INACTIVE: "This organization's subscription is inactive",
};

/** Turns Postgres/PostgREST errors into a message that is safe and useful to show. */
export function friendlyError(e: unknown): string {
  const raw = (e as { message?: string })?.message ?? String(e);
  const code = Object.keys(MESSAGES).find((c) => raw.includes(c));
  if (code) {
    const detail = raw.split(code)[1]?.replace(/^[:\s]+/, "");
    return detail ? `${MESSAGES[code]} — ${detail}` : MESSAGES[code];
  }
  if (/duplicate key/i.test(raw)) return "That record already exists";
  if (/row-level security|permission denied/i.test(raw)) return "You do not have permission to do that";
  if (/Failed to fetch|NetworkError/i.test(raw)) return "Network error. Check your connection and try again";
  // Anything we do not recognise may contain table names or SQL; show a neutral message instead (the detail stays in the browser console for support).
  if (typeof console !== "undefined") console.warn("[unmapped error]", raw.slice(0, 300));
  return "Something went wrong. Please try again; if it keeps happening, copy the diagnostics from the Help page.";
}

export async function rpc<T = unknown>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw new Error(friendlyError(error));
  return data as T;
}
/** Unwraps a PostgREST query result, throwing a friendly error. */
export function must<T>(res: { data: T | null; error: { message: string } | null }): T {
  if (res.error) throw new Error(friendlyError(res.error));
  return res.data as T;
}

/** Random v4 id. Browsers disable crypto.randomUUID() on plain http:// pages other than localhost (for example a phone opening the PC's address on the
 *  local network), so fall back to getRandomValues, which is available everywhere. */
export function randomId(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
export const newIdempotencyKey = () => randomId();
