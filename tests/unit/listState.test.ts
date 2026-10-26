import { describe, expect, it } from "vitest";
import { classifyError, ERROR_TEXT, listView } from "../../src/lib/listState";

const base = { canView: true, isLoading: false, error: null, rowCount: 3, hasFilters: false };

describe("list view state", () => {
  it("never leaves a blank page: every combination maps to a defined state", () => {
    const states = new Set<string>();
    for (const canView of [true, false]) for (const isLoading of [true, false]) for (const error of [null, new Error("x"), new Error("FORBIDDEN")])
      for (const rowCount of [0, 5]) for (const hasFilters of [true, false]) states.add(listView({ canView, isLoading, error, rowCount, hasFilters }));
    expect([...states].sort()).toEqual(["denied", "empty", "error", "loading", "no-match", "results"]);
  });
  it("distinguishes 'no invoices yet' from 'nothing matches your filters'", () => {
    expect(listView({ ...base, rowCount: 0, hasFilters: false })).toBe("empty");
    expect(listView({ ...base, rowCount: 0, hasFilters: true })).toBe("no-match");
  });
  it("shows permission-denied instead of an empty list, before and after a request", () => {
    expect(listView({ ...base, canView: false, rowCount: 0 })).toBe("denied");
    expect(listView({ ...base, error: new Error("permission denied for table invoices"), rowCount: 0 })).toBe("denied");
  });
  it("a failed request is an error, never an empty list", () => {
    expect(listView({ ...base, error: new Error("boom"), rowCount: 0 })).toBe("error");
  });
});

describe("error classification", () => {
  it.each([
    [{ message: "JWT expired" }, "auth"], [{ message: "No suitable key or wrong key type" }, "auth"], [{ status: 401, message: "x" }, "auth"],
    [{ message: "FORBIDDEN" }, "denied"], [{ message: 'new row violates row-level security policy for table "x"' }, "denied"],
    [{ message: "Failed to fetch" }, "network"], [{ message: "NetworkError when attempting to fetch resource" }, "network"],
    [{ message: "relation \"secret_table\" does not exist" }, "server"],
  ])("%j → %s", (e, kind) => expect(classifyError(e)).toBe(kind));
  it("user-facing text never contains server details", () => {
    for (const t of Object.values(ERROR_TEXT)) expect(t).not.toMatch(/relation|sql|postgres|stack|supabase|token|key/i);
  });
});
