import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { parseStatuses, STATUS_RANK, verifySignature } from "../../api/_lib/whatsapp";

const secret = "test-app-secret-not-real";
const sign = (body: string, s = secret) => "sha256=" + createHmac("sha256", s).update(body).digest("hex");
const body = JSON.stringify({ entry: [{ changes: [{ value: { metadata: { phone_number_id: "12345678" }, statuses: [
  { id: "wamid.A", status: "delivered", timestamp: "1760000000" }, { id: "wamid.B", status: "weird" }, { status: "read" }] } }] }] });

describe("webhook signature", () => {
  it("accepts the exact signed body", () => expect(verifySignature(body, sign(body), secret)).toBe(true));
  it("rejects a tampered body, wrong secret, missing/garbled header and missing server secret", () => {
    expect(verifySignature(body + " ", sign(body), secret)).toBe(false);
    expect(verifySignature(body, sign(body, "other"), secret)).toBe(false);
    expect(verifySignature(body, undefined, secret)).toBe(false);
    expect(verifySignature(body, "sha256=zz", secret)).toBe(false);
    expect(verifySignature(body, sign(body), undefined)).toBe(false);
    expect(verifySignature(body, sign(body).replace("sha256=", "sha1="), secret)).toBe(false);
  });
});

describe("status parsing", () => {
  it("keeps only well-formed known statuses", () => {
    const ev = parseStatuses(JSON.parse(body));
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ phoneNumberId: "12345678", messageId: "wamid.A", status: "delivered" });
    expect(ev[0].at.getTime()).toBe(1760000000 * 1000);
  });
  it("survives garbage", () => { for (const g of [null, 5, {}, { entry: "x" }, { entry: [null] }]) expect(parseStatuses(g)).toEqual([]); });
  it("ranks receipts so a late 'sent' never undoes 'read'", () => {
    expect(STATUS_RANK.read).toBeGreaterThan(STATUS_RANK.sent);
    expect(STATUS_RANK.failed).toBeGreaterThan(STATUS_RANK.read);
  });
});
