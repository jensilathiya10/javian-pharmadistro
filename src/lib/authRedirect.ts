/** Where to go after signing in. Only same-site paths are accepted, so a crafted link cannot send someone to another website after login. */
export function safeReturnPath(from: unknown): string {
  if (typeof from !== "string") return "/";
  if (!from.startsWith("/") || from.startsWith("//") || from.includes("\\") || /[\u0000-\u001f]/.test(from)) return "/";
  if (from === "/login" || from.startsWith("/login?") || from.startsWith("/reset-password")) return "/";
  return from;
}
