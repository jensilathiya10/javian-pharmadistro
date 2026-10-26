/**
 * Local bill drafts. A draft keeps only what the clerk typed (customer + product ids + quantities) — never prices, stock or invoice numbers.
 * Resuming re-runs every server check, and the invoice number is assigned only when the server saves it, so an old draft can never produce a stale bill.
 * Drafts are removed on sign-out and expire after 3 days.
 */
const PREFIX = "pd.draft.";
const MAX_AGE_MS = 3 * 24 * 3600 * 1000;

export interface DraftLine { productId: string; name: string; qty: number; free: number; disc: number; batchId: string | null }
export interface BillDraft { customerId: string; customerName: string; notes: string; lines: DraftLine[]; savedAt: number }

const key = (userId: string, branchId: string) => `${PREFIX}${userId}.${branchId}`;
const safe = <T>(f: () => T, fallback: T): T => { try { return f(); } catch { return fallback; } };

export function saveDraft(userId: string, branchId: string, d: Omit<BillDraft, "savedAt">) {
  safe(() => localStorage.setItem(key(userId, branchId), JSON.stringify({ ...d, savedAt: Date.now() })), undefined);
}
export function loadDraft(userId: string, branchId: string): BillDraft | null {
  return safe(() => {
    const raw = localStorage.getItem(key(userId, branchId));
    if (!raw) return null;
    const d = JSON.parse(raw) as BillDraft;
    if (!d.customerId || !Array.isArray(d.lines) || !d.lines.length || Date.now() - d.savedAt > MAX_AGE_MS) { clearDraft(userId, branchId); return null; }
    return d;
  }, null);
}
export function clearDraft(userId: string, branchId: string) { safe(() => localStorage.removeItem(key(userId, branchId)), undefined); }
export function clearAllDrafts() {
  safe(() => { for (const k of Object.keys(localStorage)) if (k.startsWith(PREFIX)) localStorage.removeItem(k); }, undefined);
}
