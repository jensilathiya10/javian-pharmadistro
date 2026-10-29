/** What clicking a step label in the Import wizard should do. Pure rules, so they can be tested without a browser. */
export type StepAction = { kind: "stay" } | { kind: "go"; step: number } | { kind: "validate" } | { kind: "hint"; text: string };

export function stepAction(current: number, target: number, requiredMapped: boolean): StepAction {
  if (target === current) return { kind: "stay" };
  if (current === 3) return { kind: "hint", text: "This import is finished. Press “Import another file” to start a new one." };
  if (target < current) return { kind: "go", step: target };                       // going back keeps the file and the column matches
  if (current === 0) return { kind: "hint", text: "Start with step 1: choose the data type, then press “Choose File” and pick your .csv or .xlsx file. Steps 2 to 4 open by themselves after that." };
  if (current === 1) {
    if (target === 2) return requiredMapped ? { kind: "validate" } : { kind: "hint", text: "Match every column marked * first (use the dropdowns), then press “Validate & dry run”." };
    return { kind: "hint", text: "Run the dry run first (step 3). The Commit button appears there." };
  }
  return { kind: "hint", text: "Review the preview, then press the “Commit” button below. Committing is always a deliberate action." };
}
