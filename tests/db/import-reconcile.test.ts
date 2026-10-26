import { readFileSync } from "node:fs";
import { describe, it, expect, beforeAll } from "vitest";
import { seedWorld, q, type World } from "./harness";
import { autoMap, parseCsvText, toServerRows, validateRows, type ImportKind } from "../../src/lib/importer";
import { buildImportReport } from "../../src/lib/importReport";

/**
 * Marg- and Tally-STYLE exports written by hand with invented names (tests/fixtures/*.csv). They follow the conventions the presets were written for
 * (title lines above the headings, MM/YY expiry, "12 %" rates, "Dr/Cr" balances, total lines, duplicate and broken rows).
 * They are NOT real exports: passing here does not prove compatibility with real Marg or Tally output.
 */
let w: World;
const fx = (n: string) => readFileSync(`tests/fixtures/${n}`, "utf8");

async function run(kind: ImportKind, file: string, preset: "marg" | "tally") {
  const parsed = parseCsvText(fx(file), { kind, preset });
  const mapping = autoMap(parsed.headers, kind, preset);
  const v = validateRows(kind, parsed.rows, mapping);
  const dry = (await q(w.db, w.owner, "select import_commit($1,$2,$3::jsonb,$4,true,$5) as r", [w.org, kind, JSON.stringify(toServerRows(v.valid)), file, kind === "batches" ? w.branch : null]))[0].r;
  const done = (await q(w.db, w.owner, "select import_commit($1,$2,$3::jsonb,$4,false,$5) as r", [w.org, kind, JSON.stringify(toServerRows(v.valid)), file, kind === "batches" ? w.branch : null]))[0].r;
  return { parsed, mapping, v, dry, done, report: buildImportReport(kind, v, done) };
}

beforeAll(async () => { w = await seedWorld(); }, 120000);

describe("Marg-style product list", () => {
  it("skips title/total/blank lines, rejects the bad rate, flags the in-file duplicate, and imports the rest", async () => {
    const before = Number((await q(w.db, w.owner, "select count(*) n from products"))[0].n);
    const r = await run("products", "marg_products.csv", "marg");
    expect(r.v.ignored).toBeGreaterThanOrEqual(1);                                   // the "Total" line (fully blank lines are dropped while reading the file)
    expect(r.v.issues.map((i) => i.level).sort()).toEqual(["duplicate", "error"]);
    expect(r.v.issues.find((i) => i.level === "error")?.message).toMatch(/rate|gst|number/i);
    expect(r.dry.ok).toBe(3);                                                        // dry run reports the same numbers and writes nothing new
    expect(r.done.ok).toBe(3);
    expect(Number((await q(w.db, w.owner, "select count(*) n from products"))[0].n)).toBe(before + 3);
    expect(r.report.balanced, r.report.unresolved.join(" ")).toBe(true);
    expect(r.report.lines.find((l) => l.item === "Rows in file")?.value).toBe(parseCsvText(fx("marg_products.csv"), { kind: "products", preset: "marg" }).rows.length);
  });
  it("the dry run writes nothing", async () => {
    const parsed = parseCsvText(fx("marg_products.csv"), { kind: "products", preset: "marg" });
    const v = validateRows("products", parsed.rows, autoMap(parsed.headers, "products", "marg"));
    const before = Number((await q(w.db, w.owner, "select count(*) n from import_jobs"))[0].n);
    await q(w.db, w.owner, "select import_commit($1,'products',$2::jsonb,'x.csv',true,null)", [w.org, JSON.stringify(toServerRows(v.valid))]);
    expect(Number((await q(w.db, w.owner, "select count(*) n from import_jobs"))[0].n)).toBe(before);
  });
  it("re-importing the same file changes nothing and says why", async () => {
    const again = await run("products", "marg_products.csv", "marg");
    expect(again.done.ok).toBe(0);
    expect(again.done.skipped).toBe(3);
    expect(again.report.lines.find((l) => l.item.startsWith("Already existed"))?.value).toBe(3);
  });
});

describe("Marg-style stock (batches)", () => {
  it("imports valid batches; bad month, negative quantity and unknown product are reported, and the already-expired lot is imported but WARNED about", async () => {
    const r = await run("batches", "marg_batches.csv", "marg");
    const fileIssues = r.v.issues.map((i) => i.message.toLowerCase()).join(" | ");
    expect(fileIssues).toMatch(/expiry date must be a valid date/);                    // 13/28
    expect(fileIssues).toMatch(/quantity must be at least 1/);                         // -5
    expect(JSON.stringify(r.done.errors)).toMatch(/PRODUCT_NOT_FOUND/);                // NOSUCH ITEM, reported by the database with its row
    expect(r.done.ok).toBe(4);                                                         // B101, A201, C301 and the old A202 lot
    expect(r.report.warnings.join(" ")).toMatch(/already expired \(40 units\)/);
    expect(r.report.balanced, r.report.unresolved.join(" ")).toBe(true);
    const sellable = await q(w.db, w.billing, "select * from fefo_suggest($1,(select id from products where brand_name ilike 'AMOXIPLUS%' limit 1),150,null)", [w.branch]);
    expect(sellable.every((p: any) => p.batch_no !== "A202" || Number(p.alloc_qty) === 0)).toBe(true);   // the expired lot is never offered for sale
  });
  it("source totals equal database totals (units and stock value), so the difference is zero", async () => {
    const parsed = parseCsvText(fx("marg_batches.csv"), { kind: "batches", preset: "marg" });
    const v = validateRows("batches", parsed.rows, autoMap(parsed.headers, "batches", "marg"));
    const res = { ok: 4, skipped: 0, errors_count: 1, errors: [] as { row: number; level: string; message: string }[] };
    // take the server's own account of what it rejected, from the job it recorded
    const job = (await q(w.db, w.owner, "select errors, ok_rows from import_jobs where kind='batches' order by created_at desc limit 1"))[0];
    res.ok = job.ok_rows; res.errors = job.errors; res.errors_count = job.errors.length;
    res.skipped = 0;
    const report = buildImportReport("batches", v, res);
    const db = (await w.db.query<any>("select sum(qty_available)::int units, sum(qty_available * purchase_cost)::numeric(14,2) cost_value, sum(qty_available * ptr)::numeric(14,2) ptr_value from batches")).rows[0];   // superuser read: cost columns are hidden from app users
    const exp = Object.fromEntries(report.expectedTotals.map((t) => [t.label, t.value]));
    expect(Number(db.units)).toBe(exp["Total units in imported rows"]);
    expect(Number(db.cost_value)).toBe(exp["Stock value at cost in imported rows (₹)"]);
    expect(Number(db.ptr_value)).toBe(exp["Stock value at trade price in imported rows (₹)"]);
    expect(Number(db.units)).toBe(570);                              // 300 + 150 + 80 + 40 (the expired lot): worked out by hand from the fixture
  });
  it("stock and money reconcile after the import", async () => {
    expect(await q(w.db, w.owner, "select * from stock_discrepancies($1)", [w.org])).toEqual([]);
  });
});

describe("Tally-style retailers and balances", () => {
  it("imports retailers; the invalid GSTIN is caught in the file stage, and the in-file duplicate is flagged", async () => {
    const r = await run("customers", "tally_customers.csv", "tally");
    expect(r.v.issues.some((i) => i.level === "duplicate")).toBe(true);
    expect(r.v.issues.map((i) => i.message).join(" ")).toMatch(/GSTIN is not valid/);
    expect(r.done.ok).toBe(2);
    expect(r.report.balanced, r.report.unresolved.join(" ")).toBe(true);
    expect((await q(w.db, w.owner, "select gstin, registration_type from customers where name='Sample Chemist Two'"))[0]).toEqual({ gstin: "27AAPFU0939F1ZV", registration_type: "registered" });
    expect((await q(w.db, w.owner, "select registration_type from customers where name='Sample Chemist One'"))[0].registration_type).toBe("unknown");   // never guessed
  });
  it("a hostile client that skips the file checks is still stopped by the database, row by row", async () => {
    const rows = [{ name: "Hostile One", phone: "9000000777", gstin: "27AAPFU0939F1ZW", state_code: "27" }, { name: "Hostile Two", phone: "9000000778", gstin: "27AAPFU0939F1ZV", state_code: "24" }, { name: "Fine Co", phone: "9000000779" }];
    const res = (await q(w.db, w.owner, "select import_commit($1,'customers',$2::jsonb,'raw.csv',false,null) as r", [w.org, JSON.stringify(rows)]))[0].r;
    expect(res.ok).toBe(1);
    expect(JSON.stringify(res.errors)).toMatch(/GSTIN_INVALID/);
    expect(JSON.stringify(res.errors)).toMatch(/GSTIN_STATE_MISMATCH/);
    expect(await q(w.db, w.owner, "select 1 from customers where name like 'Hostile%'")).toHaveLength(0);
  });
  it("opening balances: Dr adds, Cr subtracts, unknown party is reported, and the ledger total equals the report's expected total", async () => {
    const r = await run("opening_balances", "tally_balances.csv", "tally");
    const rejected = JSON.stringify(r.done.errors) + JSON.stringify(r.v.issues);
    expect(rejected).toMatch(/CUSTOMER_NOT_FOUND/);
    const exp = r.report.expectedTotals[0].value;
    expect(exp).toBe(9500.5);                                         // 12,500.50 Dr − 3,000.00 Cr (the unknown party is not imported)
    const ledger = Number((await q(w.db, w.owner, "select coalesce(sum(debit - credit),0) s from customer_ledger where entry_type='opening'"))[0].s);
    expect(ledger).toBe(exp);
    expect(r.report.balanced, r.report.unresolved.join(" ")).toBe(true);
  });
});

describe("hostile or broken files", () => {
  it("a file with a missing required column imports nothing and says which column", async () => {
    const parsed = parseCsvText("Name,Mobile\nA,9000000999\n", { kind: "products", preset: "generic" });
    const v = validateRows("products", parsed.rows, autoMap(parsed.headers, "products", "generic"));
    expect(v.valid).toHaveLength(0);
    expect(v.issues[0].message).toMatch(/map required column/i);
  });
  it("non-UTF8 / odd characters, spreadsheet formulas and very long cells cannot break or inject", async () => {
    const parsed = parseCsvText('Item Name,GST %,Pack\n"=cmd|\' /C calc\'!A0",12,10\n"' + "x".repeat(5000) + '",12,10\nCafé Tab ₹,12,10\n', { kind: "products", preset: "generic" });
    const v = validateRows("products", parsed.rows, autoMap(parsed.headers, "products", "generic"));
    const res = (await q(w.db, w.owner, "select import_commit($1,'products',$2::jsonb,'odd.csv',true,null) as r", [w.org, JSON.stringify(toServerRows(v.valid))]))[0].r;
    expect(res.dry_run).toBe(true);
    expect(res.ok + res.skipped + res.errors_count).toBe(v.valid.length);               // every sent row accounted for
  });
});
