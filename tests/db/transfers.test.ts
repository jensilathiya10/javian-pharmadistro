import { describe, it, expect, beforeAll } from "vitest";
import { seedWorld, q, qErr, receive, type World } from "./harness";

let w: World;
let branch2: string;
let k = 0;
const key = () => `xfer-key-${++k}-${Math.random().toString(36).slice(2)}`;
const qty = async (branch: string, batchNo = "T1") =>
  Number((await q(w.db, w.owner, "select coalesce(sum(qty_available),0) as s from batches where branch_id=$1 and batch_no=$2", [branch, batchNo]))[0].s);

beforeAll(async () => {
  w = await seedWorld();
  branch2 = (await q(w.db, w.owner, "insert into branches (org_id, name, code, state_code) values ($1,'Surat','SUR','24') returning id", [w.org]))[0].id;
  await receive(w, w.product, "T1", 300, 50);
}, 120000);

describe("branch stock transfer", () => {
  it("moves stock atomically, copies batch details, writes both movements", async () => {
    const src = (await q(w.db, w.owner, "select id from batches where batch_no='T1' and branch_id=$1", [w.branch]))[0].id;
    await q(w.db, w.inventory, "select transfer_stock($1,$2,20,'rebalancing',$3)", [src, branch2, key()]);
    expect(await qty(w.branch)).toBe(30);
    expect(await qty(branch2)).toBe(20);
    const mv = await q(w.db, w.owner, "select movement_type, qty_delta from stock_movements where movement_type in ('transfer_out','transfer_in') order by qty_delta");
    expect(mv.map((m) => [m.movement_type, m.qty_delta])).toEqual([["transfer_out", -20], ["transfer_in", 20]]);
    const d = (await q(w.db, w.owner, "select ptr::float as p from batches where branch_id=$1 and batch_no='T1'", [branch2]))[0];
    expect(d.p).toBe(100);
    const costCopied = await w.db.query<{ c: string }>("select purchase_cost::text as c from batches where branch_id=$1 and batch_no='T1'", [branch2]);   // superuser read
    expect(Number(costCopied.rows[0].c)).toBe(80);
  });

  it("a second transfer adds to the existing destination batch (no duplicate batch rows)", async () => {
    const src = (await q(w.db, w.owner, "select id from batches where batch_no='T1' and branch_id=$1", [w.branch]))[0].id;
    await q(w.db, w.inventory, "select transfer_stock($1,$2,5,null,$3)", [src, branch2, key()]);
    expect(await qty(branch2)).toBe(25);
    expect((await q(w.db, w.owner, "select count(*)::int as n from batches where branch_id=$1 and batch_no='T1'", [branch2]))[0].n).toBe(1);
  });

  it("is idempotent, rejects overdraw, same-branch and foreign-branch destinations", async () => {
    const src = (await q(w.db, w.owner, "select id from batches where batch_no='T1' and branch_id=$1", [w.branch]))[0].id;
    const idem = key();
    await q(w.db, w.inventory, "select transfer_stock($1,$2,1,null,$3)", [src, branch2, idem]);
    const again = (await q(w.db, w.inventory, "select transfer_stock($1,$2,1,null,$3) as r", [src, branch2, idem]))[0].r;
    expect(again.duplicate).toBe(true);
    expect(await qty(w.branch)).toBe(24);
    expect(await qErr(w.db, w.inventory, "select transfer_stock($1,$2,999,null,$3)", [src, branch2, key()])).toMatch(/INSUFFICIENT_STOCK/);
    expect(await qErr(w.db, w.inventory, "select transfer_stock($1,$2,1,null,$3)", [src, w.branch, key()])).toMatch(/INVALID_DESTINATION/);
    expect(await qErr(w.db, w.inventory, "select transfer_stock($1,$2,1,null,$3)", [src, w.otherBranch, key()])).toMatch(/INVALID_DESTINATION/);
  });

  it("only inventory/admin roles, and never expired stock", async () => {
    const src = (await q(w.db, w.owner, "select id from batches where batch_no='T1' and branch_id=$1", [w.branch]))[0].id;
    for (const u of [w.billing, w.auditor, w.outsider]) expect(await qErr(w.db, u, "select transfer_stock($1,$2,1,null,$3)", [src, branch2, key()])).toMatch(/FORBIDDEN/);
    await receive(w, w.product2, "OLD", -3, 10);
    const old = (await q(w.db, w.owner, "select id from batches where batch_no='OLD'"))[0].id;
    expect(await qErr(w.db, w.inventory, "select transfer_stock($1,$2,1,null,$3)", [old, branch2, key()])).toMatch(/EXPIRED_BATCH_REJECTED/);
  });

  it("a branch-restricted user cannot move stock into a branch they can't access", async () => {
    await q(w.db, w.owner, "select add_member($1,'billing@a.test','inventory',$2)", [w.org, w.branch]);   // billing user re-roled to inventory, main branch only
    const src = (await q(w.db, w.owner, "select id from batches where batch_no='T1' and branch_id=$1", [w.branch]))[0].id;
    expect(await qErr(w.db, w.billing, "select transfer_stock($1,$2,1,null,$3)", [src, branch2, key()])).toMatch(/FORBIDDEN/);
  });
});
