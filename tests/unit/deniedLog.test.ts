import { describe, expect, it, vi } from "vitest";

const rpc = vi.fn(() => Promise.resolve({}));
vi.mock("../../src/lib/supabase", () => ({ supabase: { rpc } }));
(globalThis as any).window = { location: { pathname: "/billing", search: "" } };

describe("denied-attempt reporting", () => {
  it("reports permission refusals only, once in a burst, and never its own bookkeeping", async () => {
    const { reportIfDenied, setDeniedLogOrg } = await import("../../src/lib/deniedLog");
    reportIfDenied(new Error("FORBIDDEN"));
    expect(rpc).not.toHaveBeenCalled();                    // no active business yet
    setDeniedLogOrg("org-1");
    reportIfDenied(new Error("network down"));
    expect(rpc).not.toHaveBeenCalled();                    // ordinary failures are not security events
    reportIfDenied(new Error("permission denied for table invoices"));
    expect(rpc).toHaveBeenCalledWith("log_access_denied", { p_org: "org-1", p_code: "permission denied", p_screen: "/billing" });
    reportIfDenied(new Error("FORBIDDEN"));
    expect(rpc).toHaveBeenCalledTimes(1);                  // throttled
  });
});
