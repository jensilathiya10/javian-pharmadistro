import { describe, it, expect, beforeAll } from "vitest";
import { seedWorld, q, qErr, type World } from "./harness";

let w: World;
beforeAll(async () => { w = await seedWorld(); }, 120000);

const save = (u: string, org: string, phone = "123456789012", tpl = "invoice_ready", on = true) =>
  q(w.db, u, "select save_whatsapp_settings($1,$2,'987654321','+91 98000 00000',$3,null,$4)", [org, phone, tpl, on]);

describe("WhatsApp settings", () => {
  it("only settings.manage holders can save or read them; other tenants cannot", async () => {
    for (const u of [w.billing, w.inventory, w.auditor, w.outsider]) expect(await qErr(w.db, u, "select save_whatsapp_settings($1,'1234567',null,null,null,null,false)", [w.org])).toMatch(/FORBIDDEN/);
    await save(w.owner, w.org);
    expect(await q(w.db, w.owner, "select phone_number_id, enabled from whatsapp_settings")).toEqual([{ phone_number_id: "123456789012", enabled: true }]);
    expect(await q(w.db, w.billing, "select 1 from whatsapp_settings")).toHaveLength(0);
    expect(await q(w.db, w.outsider, "select 1 from whatsapp_settings")).toHaveLength(0);
  });
  it("cannot be enabled without a phone number id and invoice template; rejects malformed identifiers", async () => {
    expect(await qErr(w.db, w.owner, "select save_whatsapp_settings($1,null,null,null,null,null,true)", [w.org])).toMatch(/WHATSAPP_INCOMPLETE/);
    expect(await qErr(w.db, w.owner, "select save_whatsapp_settings($1,'abc',null,null,'t',null,true)", [w.org])).toMatch(/check|violates/i);
    expect(await qErr(w.db, w.owner, "select save_whatsapp_settings($1,'123456',null,null,'Bad Name!',null,true)", [w.org])).toMatch(/check|violates/i);
  });
  it("stores no secrets, cannot be edited directly, and the change is audited", async () => {
    const cols = (await q(w.db, w.owner, "select column_name from information_schema.columns where table_name = 'whatsapp_settings'")).map((r: any) => r.column_name);
    expect(cols.join(",")).not.toMatch(/token|secret|password|key/);
    expect(await qErr(w.db, w.owner, "update whatsapp_settings set enabled = false")).toMatch(/permission denied/i);
    expect(await q(w.db, w.owner, "select 1 from audit_events where action = 'whatsapp.settings'")).not.toHaveLength(0);
  });
  it("delivery receipts table is read-only for users", async () => {
    expect(await qErr(w.db, w.owner, "insert into whatsapp_events (org_id, provider_message_id, status, event_time) values ($1,'x','sent',now())", [w.org])).toMatch(/permission denied|row-level/i);
  });
});
