import { beforeEach, describe, expect, it } from "vitest";
import { clearAllDrafts, clearDraft, loadDraft, saveDraft } from "../../src/lib/localDraft";

const store = new Map<string, string>();
beforeEach(() => {
  store.clear();
  (globalThis as any).localStorage = {
    getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k),
  };
  Object.defineProperty(globalThis.localStorage, "length", { get: () => store.size });
  (globalThis.localStorage as any)[Symbol.iterator] = undefined;
});
// Object.keys(localStorage) is what clearAllDrafts uses; emulate Storage by exposing entries as own keys.
const withKeys = () => { for (const k of store.keys()) (globalThis.localStorage as any)[k] = store.get(k); };

const draft = { customerId: "c1", customerName: "City Medical", notes: "", lines: [{ productId: "p1", name: "Para", qty: 5, free: 0, disc: 0, batchId: null }] };

describe("local bill drafts", () => {
  it("round-trips per user and branch, never mixing users", () => {
    saveDraft("u1", "b1", draft);
    expect(loadDraft("u1", "b1")?.lines[0].qty).toBe(5);
    expect(loadDraft("u2", "b1")).toBeNull();
    expect(loadDraft("u1", "b2")).toBeNull();
  });
  it("stores no prices, stock or invoice numbers", () => {
    saveDraft("u1", "b1", draft);
    expect([...store.values()][0]).not.toMatch(/price|ptr|mrp|invoice|total|cost/i);
  });
  it("expires after 3 days and ignores empty or corrupt drafts", () => {
    saveDraft("u1", "b1", draft);
    const k = [...store.keys()][0];
    store.set(k, JSON.stringify({ ...JSON.parse(store.get(k)!), savedAt: Date.now() - 4 * 24 * 3600 * 1000 }));
    expect(loadDraft("u1", "b1")).toBeNull();
    expect(store.size).toBe(0);
    store.set("pd.draft.u1.b1", "{not json");
    expect(loadDraft("u1", "b1")).toBeNull();
    saveDraft("u1", "b1", { ...draft, lines: [] });
    expect(loadDraft("u1", "b1")).toBeNull();
  });
  it("sign-out removes every draft but nothing else", () => {
    saveDraft("u1", "b1", draft); saveDraft("u2", "b9", draft); store.set("unrelated", "x");
    withKeys();
    clearAllDrafts();
    expect([...store.keys()]).toEqual(["unrelated"]);
    saveDraft("u1", "b1", draft); clearDraft("u1", "b1");
    expect(loadDraft("u1", "b1")).toBeNull();
  });
});
