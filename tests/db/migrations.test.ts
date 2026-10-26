import { describe, it, expect } from "vitest";
import { createDb } from "./harness";

describe("migrations", () => {
  it("apply cleanly on an empty database", async () => {
    const db = await createDb();
    const r = await db.query<{ n: string }>("select count(*)::text as n from information_schema.tables where table_schema = 'public'");
    expect(Number(r.rows[0].n)).toBeGreaterThan(20);
  });

  it("enables RLS on every public table", async () => {
    const db = await createDb();
    const r = await db.query<{ relname: string }>(
      "select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity",
    );
    expect(r.rows.map((x) => x.relname)).toEqual([]);
  });
});
