import { afterEach, describe, expect, it, vi } from "vitest";
import { newIdempotencyKey, randomId } from "../../src/lib/supabase";

const V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
afterEach(() => vi.unstubAllGlobals());

describe("random ids on pages where crypto.randomUUID is disabled (plain http on a phone)", () => {
  it("falls back to getRandomValues and still produces valid, unique version-4 ids", () => {
    vi.stubGlobal("crypto", { getRandomValues: globalThis.crypto.getRandomValues.bind(globalThis.crypto) });   // no randomUUID, as in an insecure context
    const ids = new Set(Array.from({ length: 500 }, () => randomId()));
    expect(ids.size).toBe(500);
    for (const id of ids) expect(id).toMatch(V4);
  });
  it("uses the native function when it exists", () => {
    expect(randomId()).toMatch(V4);
    expect(newIdempotencyKey()).toMatch(V4);
  });
  it("an idempotency key is always long enough for the server (8+ characters)", () => {
    vi.stubGlobal("crypto", { getRandomValues: globalThis.crypto.getRandomValues.bind(globalThis.crypto) });
    expect(newIdempotencyKey().length).toBeGreaterThanOrEqual(8);
  });
});
