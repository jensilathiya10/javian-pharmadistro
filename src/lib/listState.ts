/** What a list screen should show. One place decides it, so no screen can fall back to a blank page. */
export type ListView = "denied" | "loading" | "error" | "empty" | "no-match" | "results";
export type ErrorKind = "auth" | "denied" | "network" | "server";

export function classifyError(e: unknown): ErrorKind {
  const raw = (e as { message?: string; status?: number })?.message ?? String(e ?? "");
  const status = (e as { status?: number })?.status;
  if (status === 401 || /JWT|No suitable key|invalid token|token is expired|not authenticated|NOT_AUTHENTICATED/i.test(raw)) return "auth";
  if (status === 403 || /FORBIDDEN|permission denied|row-level security|do not have permission|42501/i.test(raw)) return "denied";
  if (/Failed to fetch|NetworkError|Network error|ERR_NETWORK|timeout/i.test(raw)) return "network";
  return "server";
}

/** Plain-language text for each error kind. Never repeats server text, so internal details cannot leak onto the screen. */
export const ERROR_TEXT: Record<ErrorKind, string> = {
  auth: "Your session has ended. Please sign in again.",
  denied: "You do not have permission to see this. Ask the owner if you need access.",
  network: "Could not reach the server. Check your internet connection and try again.",
  server: "Something went wrong while loading this list. Try again; if it keeps happening, copy the diagnostics from the Help page and send them to support.",
};

export function listView(s: { canView: boolean; isLoading: boolean; error: unknown; rowCount: number; hasFilters: boolean }): ListView {
  if (!s.canView) return "denied";
  if (s.isLoading) return "loading";
  if (s.error) return classifyError(s.error) === "denied" ? "denied" : "error";
  if (s.rowCount === 0) return s.hasFilters ? "no-match" : "empty";
  return "results";
}
