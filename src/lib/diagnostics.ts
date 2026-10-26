/** Last few error codes seen in this browser, for the Help page's "copy diagnostics". Codes and screens only — never names, amounts, tokens or request bodies. */
const recent: { at: string; screen: string; code: string }[] = [];

export function noteError(error: unknown) {
  try {
    const text = typeof error === "string" ? error : (error as { message?: string })?.message ?? "error";
    const code = (text.match(/\b[A-Z][A-Z_]{4,}\b/)?.[0] ?? text.replace(/[^A-Za-z0-9_ .:-]/g, "").slice(0, 40)) || "ERROR";
    recent.push({ at: new Date().toISOString(), screen: window.location.pathname, code });
    if (recent.length > 10) recent.shift();
  } catch { /* diagnostics must never break the app */ }
}
export const recentErrors = () => [...recent];
