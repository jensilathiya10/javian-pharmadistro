import { describe, it, expect, beforeAll } from "vitest";
import { seedWorld, q, qErr, receive, type World } from "./harness";

let w: World;
beforeAll(async () => {
  w = await seedWorld();
  await receive(w, w.product, "B1", 400, 50);
}, 120000);

describe("tenant isolation (RLS)", () => {
  it("outsider cannot read any of org A's data", async () => {
    for (const t of ["products", "customers", "batches", "suppliers", "stock_movements", "audit_events", "memberships", "branches", "organizations"]) {
      const rows = await q(w.db, w.outsider, `select ${t === "organizations" ? "id" : "org_id"} from ${t} where ${t === "organizations" ? "id" : "org_id"} = $1`, [w.org]);
      expect(rows, t).toHaveLength(0);
    }
  });

  it("outsider sees only their own org", async () => {
    const rows = await q(w.db, w.outsider, "select id from organizations");
    expect(rows.map((r) => r.id)).toEqual([w.otherOrg]);
  });

  it("outsider cannot insert into org A (master data)", async () => {
    const err = await qErr(w.db, w.outsider, "insert into products (org_id, brand_name, gst_rate) values ($1, 'Evil', 12)", [w.org]);
    expect(err).toMatch(/row-level security/i);
    const err2 = await qErr(w.db, w.outsider, "insert into customers (org_id, name) values ($1, 'Evil')", [w.org]);
    expect(err2).toMatch(/row-level security/i);
  });

  it("outsider cannot update or delete org A rows (silently filtered)", async () => {
    await q(w.db, w.outsider, "update products set brand_name = 'Hacked' where org_id = $1", [w.org]);
    await q(w.db, w.outsider, "delete from customers where org_id = $1", [w.org]);
    const rows = await q(w.db, w.owner, "select brand_name from products where id = $1", [w.product]);
    expect(rows[0].brand_name).toBe("Paracip 500");
    expect(await q(w.db, w.owner, "select 1 from customers where id = $1", [w.retailer])).toHaveLength(1);
  });

  it("outsider cannot call financial RPCs against org A", async () => {
    const lines = JSON.stringify([{ product_id: w.product, qty: 1 }]);
    expect(await qErr(w.db, w.outsider, "select finalize_invoice($1,$2,$3::jsonb,'key-outsider-1')", [w.branch, w.retailer, lines])).toMatch(/FORBIDDEN/);
    expect(await qErr(w.db, w.outsider, "select record_payment($1, 10, 'cash', null, null, 'pay-outsider-1')", [w.retailer])).toMatch(/FORBIDDEN/);
    expect(await qErr(w.db, w.outsider, "select receive_stock($1,'opening',null,null,null,'[]'::jsonb)", [w.branch])).toMatch(/FORBIDDEN/);
    expect(await qErr(w.db, w.outsider, "select * from dashboard_summary($1, null, current_date, current_date)", [w.org])).toMatch(/FORBIDDEN/);
  });

  it("outsider cannot use a foreign org's customer in their own invoice", async () => {
    const lines = JSON.stringify([{ product_id: w.product, qty: 1 }]);
    expect(await qErr(w.db, w.outsider, "select finalize_invoice($1,$2,$3::jsonb,'key-outsider-2')", [w.otherBranch, w.retailer, lines])).toMatch(/CUSTOMER_NOT_FOUND/);
  });

  it("anonymous users have no access", async () => {
    expect(await qErr(w.db, null, "select * from products")).toMatch(/permission denied/i);
    expect(await qErr(w.db, null, "select finalize_invoice($1,$2,'[]','k')", [w.branch, w.retailer])).toMatch(/permission denied/i);
  });

  it("internal helpers are not callable through the API", async () => {
    expect(await qErr(w.db, w.owner, "select * from _fefo_plan($1,$2,$3,1)", [w.org, w.branch, w.product])).toMatch(/permission denied/i);
    expect(await qErr(w.db, w.owner, "select write_audit($1,'x','y',null,'{}')", [w.org])).toMatch(/permission denied/i);
  });
});

describe("role authorization inside a tenant", () => {
  it("auditor is read-only", async () => {
    expect(await q(w.db, w.auditor, "select id from products where org_id = $1", [w.org])).toHaveLength(2);
    expect(await qErr(w.db, w.auditor, "insert into customers (org_id, name) values ($1,'x')", [w.org])).toMatch(/row-level security/i);
    const lines = JSON.stringify([{ product_id: w.product, qty: 1 }]);
    expect(await qErr(w.db, w.auditor, "select finalize_invoice($1,$2,$3::jsonb,'key-auditor-1')", [w.branch, w.retailer, lines])).toMatch(/FORBIDDEN/);
    expect(await qErr(w.db, w.auditor, "select record_payment($1, 10, 'cash', null, null, 'pay-auditor-1')", [w.retailer])).toMatch(/FORBIDDEN/);
  });

  it("billing clerk cannot receive stock, adjust stock, cancel invoices, or write products", async () => {
    expect(await qErr(w.db, w.billing, "insert into products (org_id, brand_name, gst_rate) values ($1,'x',12)", [w.org])).toMatch(/row-level security/i);
    expect(await qErr(w.db, w.billing, "select receive_stock($1,'opening',null,null,null,'[]'::jsonb)", [w.branch])).toMatch(/FORBIDDEN/);
    const b = (await q(w.db, w.owner, "select id from batches limit 1"))[0].id;
    expect(await qErr(w.db, w.billing, "select adjust_stock($1,-1,'adjustment','recount')", [b])).toMatch(/FORBIDDEN/);
  });

  it("inventory manager cannot bill or take payments", async () => {
    const lines = JSON.stringify([{ product_id: w.product, qty: 1 }]);
    expect(await qErr(w.db, w.inventory, "select finalize_invoice($1,$2,$3::jsonb,'key-inv-0001')", [w.branch, w.retailer, lines])).toMatch(/FORBIDDEN/);
    expect(await qErr(w.db, w.inventory, "select record_payment($1, 10, 'cash', null, null, 'pay-inv-00001')", [w.retailer])).toMatch(/FORBIDDEN/);
  });

  it("clients cannot write financial tables directly", async () => {
    for (const role of [w.owner, w.billing]) {
      expect(await qErr(w.db, role, "insert into customer_ledger (org_id, customer_id, entry_type, debit) values ($1,$2,'invoice',1)", [w.org, w.retailer])).toMatch(/permission denied/i);
      expect(await qErr(w.db, role, "update batches set qty_available = 9999", [])).toMatch(/permission denied/i);
      expect(await qErr(w.db, role, "insert into invoices (org_id) values ($1)", [w.org])).toMatch(/permission denied/i);
    }
  });

  it("tenants cannot change their own subscription status", async () => {
    expect(await qErr(w.db, w.owner, "update organizations set subscription_status = 'active' where id = $1", [w.org])).toMatch(/permission denied/i);
  });

  it("only an owner can grant admin; unknown users are rejected", async () => {
    expect(await qErr(w.db, w.billing, "select add_member($1,'auditor@a.test','admin')", [w.org])).toMatch(/FORBIDDEN/);
    expect(await qErr(w.db, w.owner, "select add_member($1,'nobody@x.test','billing')", [w.org])).toMatch(/USER_NOT_FOUND/);
  });

  it("append-only records reject edits even for privileged sessions", async () => {
    // direct superuser-level attempt: triggers still block updates/deletes
    await expect(w.db.exec("update stock_movements set qty_delta = 1")).rejects.toThrow(/IMMUTABLE_RECORD/);
    await expect(w.db.exec("delete from audit_events")).rejects.toThrow(/IMMUTABLE_RECORD/);
    await expect(w.db.exec("update customer_ledger set debit = 0")).resolves.toBeDefined(); // no rows yet -> no trigger fired
  });

  it("private storage: only files that belong to a real, visible invoice are reachable (see isolation-deep for the positive cases)", async () => {
    await w.db.exec("reset role");
    await w.db.query("insert into storage.objects (bucket_id, name) values ('invoices', $1), ('invoices', $2)", [`${w.org}/a.pdf`, `${w.otherOrg}/b.pdf`]);   // names that match no invoice
    expect(await q(w.db, w.billing, "select name from storage.objects where bucket_id = 'invoices'")).toEqual([]);
    expect(await q(w.db, w.outsider, "select name from storage.objects where bucket_id = 'invoices'")).toEqual([]);
    expect(await qErr(w.db, w.auditor, "insert into storage.objects (bucket_id, name) values ('invoices', $1)", [`${w.org}/c.pdf`])).toMatch(/row-level security/i);
    expect((await q(w.db, w.owner, "select public from storage.buckets where id = 'invoices'"))[0].public).toBe(false);
  });
});
