import { supabase } from "@/lib/supabase";

let activeOrg: string | null = null;
export const setDeniedLogOrg = (id: string | null) => { activeOrg = id; };

const DENIED = /FORBIDDEN|permission denied|row-level security|42501/i;
let last = 0;

/** Reports a refused action so authorised staff can see it in the audit log. Best effort: failures are ignored and it never blocks the screen. */
export function reportIfDenied(error: unknown) {
  try {
    if (!activeOrg || Date.now() - last < 2000) return;
    const text = typeof error === "string" ? error : JSON.stringify(error, Object.getOwnPropertyNames(error as object));
    if (!DENIED.test(text)) return;
    if (/log_access_denied|audit_events|notifications|notification_reads/i.test(text)) return;     // never loop on our own bookkeeping
    last = Date.now();
    const code = (text.match(/FORBIDDEN|permission denied|row-level security|42501/i)?.[0] ?? "DENIED");
    void supabase.rpc("log_access_denied", { p_org: activeOrg, p_code: code, p_screen: window.location.pathname + window.location.search }).then(() => undefined, () => undefined);
  } catch { /* never let reporting break the app */ }
}
