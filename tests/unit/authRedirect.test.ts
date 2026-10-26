import { describe, expect, it } from "vitest";
import { safeReturnPath } from "../../src/lib/authRedirect";

describe("return path after sign-in", () => {
  it("returns people to the page they were heading to", () => {
    expect(safeReturnPath("/invoices")).toBe("/invoices");
    expect(safeReturnPath("/inventory?tab=expiry")).toBe("/inventory?tab=expiry");
  });
  it("refuses anything that could leave the site or loop", () => {
    for (const bad of ["https://evil.example/x", "//evil.example", "/\\evil.example", "javascript:alert(1)", "invoices", "", null, undefined, 5, "/login", "/login?x=1", "/reset-password", "/a\nb"])
      expect(safeReturnPath(bad), String(bad)).toBe("/");
  });
});
