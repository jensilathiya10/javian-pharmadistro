import { describe, expect, it } from "vitest";
import { landingFor } from "../../src/lib/landing";

const all = () => true, none = () => false;
describe("landing page by role", () => {
  it("sends each working role to its own screen", () => {
    expect(landingFor("salesman", "distributor", none)).toBe("/field");
    expect(landingFor("billing", "distributor", all)).toBe("/billing");
    expect(landingFor("billing", "pharmacy", all)).toBe("/pos");
    expect(landingFor("inventory", "both", all)).toBe("/inventory");
    expect(landingFor("accounts", "both", all)).toBe("/collections");
  });
  it("keeps owners, managers and auditors on the dashboard", () => {
    for (const r of ["owner", "admin", "manager", "auditor"]) expect(landingFor(r, "both", all)).toBeNull();
  });
  it("never redirects to a screen the person lacks permission for", () => {
    expect(landingFor("billing", "distributor", none)).toBeNull();
    expect(landingFor("inventory", "both", none)).toBeNull();
    expect(landingFor("accounts", "both", none)).toBeNull();
    expect(landingFor("accounts", "both", (p) => p === "ledger.view")).toBe("/customers");
  });
});
