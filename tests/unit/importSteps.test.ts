import { describe, expect, it } from "vitest";
import { stepAction } from "../../src/lib/importSteps";

describe("import wizard step labels", () => {
  it("clicking the current step does nothing", () => { for (let s = 0; s < 4; s++) expect(stepAction(s, s, true)).toEqual({ kind: "stay" }); });
  it("earlier steps can be revisited until the import is committed", () => {
    expect(stepAction(1, 0, true)).toEqual({ kind: "go", step: 0 });
    expect(stepAction(2, 0, true)).toEqual({ kind: "go", step: 0 });
    expect(stepAction(2, 1, true)).toEqual({ kind: "go", step: 1 });
  });
  it("before a file is chosen, every later step explains what to do first (never silent)", () => {
    for (const t of [1, 2, 3]) { const a = stepAction(0, t, false); expect(a.kind).toBe("hint"); expect((a as { text: string }).text).toMatch(/Choose File/); }
  });
  it("from the mapping step, step 3 runs the dry run only when the required columns are matched", () => {
    expect(stepAction(1, 2, true)).toEqual({ kind: "validate" });
    const blocked = stepAction(1, 2, false); expect(blocked.kind).toBe("hint"); expect((blocked as { text: string }).text).toMatch(/\*/);
  });
  it("Commit can never be reached by clicking its label: it needs the explicit button", () => {
    expect(stepAction(1, 3, true).kind).toBe("hint");
    const a = stepAction(2, 3, true); expect(a.kind).toBe("hint"); expect((a as { text: string }).text).toMatch(/deliberate/);
  });
  it("a finished import cannot be reopened from the labels", () => {
    for (const t of [0, 1, 2]) expect(stepAction(3, t, true).kind).toBe("hint");
  });
});
