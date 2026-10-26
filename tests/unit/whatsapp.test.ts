import { describe, it, expect } from "vitest";
import { buildReminderLink, buildUpiLink, buildWhatsAppInvoiceLink, isValidUpiId, normalizeIndianPhone } from "@/lib/whatsapp";

describe("UPI + reminders", () => {
  it("validates UPI ids", () => {
    expect(isValidUpiId("shop@okbank")).toBe(true);
    expect(isValidUpiId("9876543210@ybl")).toBe(true);
    for (const bad of ["", "shop", "@bank", "a b@bank", "shop@1"]) expect(isValidUpiId(bad)).toBe(false);
  });
  it("builds a UPI link with exact 2-decimal amount", () => {
    const u = buildUpiLink("shop@okbank", "Demo Pharma", "1234.5", "Invoice payment");
    expect(u.startsWith("upi://pay?")).toBe(true);
    const p = new URLSearchParams(u.split("?")[1]);
    expect(p.get("pa")).toBe("shop@okbank");
    expect(p.get("am")).toBe("1234.50");
    expect(p.get("cu")).toBe("INR");
    expect(() => buildUpiLink("bad", "x", 10, "n")).toThrow();
    expect(() => buildUpiLink("shop@okbank", "x", 0, "n")).toThrow();
  });
  it("builds a reminder with invoices, total, UPI id and caps the list at 5", () => {
    const invoices = Array.from({ length: 7 }, (_, i) => ({ invoiceNo: `AHM/2627/0000${i}`, dueDate: "2026-09-01", amount: 100, daysOverdue: 30 + i }));
    const link = buildReminderLink({ phone: "9822222222", retailer: "Shree Ram", businessName: "Demo Pharma", totalDue: 700, upiId: "demo@okbank", invoices });
    expect(link.startsWith("https://wa.me/919822222222?text=")).toBe(true);
    const text = decodeURIComponent(link.split("text=")[1]);
    expect(text).toContain("Total due: ₹700.00");
    expect(text).toContain("…and 2 more");
    expect(text).toContain("Pay by UPI to demo@okbank");
    expect(text).toContain("upi://pay?");
  });
  it("omits UPI section when not configured and rejects bad phones", () => {
    const inv = [{ invoiceNo: "A/1", dueDate: "2026-09-01", amount: 5, daysOverdue: 3 }];
    expect(decodeURIComponent(buildReminderLink({ phone: "9822222222", retailer: "R", businessName: "B", totalDue: 5, invoices: inv }).split("text=")[1])).not.toContain("UPI");
    expect(() => buildReminderLink({ phone: "123", retailer: "R", businessName: "B", totalDue: 5, invoices: inv })).toThrow();
  });
});

describe("normalizeIndianPhone", () => {
  it.each([
    ["9876543210", "919876543210"],
    ["98765 43210", "919876543210"],
    ["09876543210", "919876543210"],
    ["919876543210", "919876543210"],     // already has country code: must NOT become 91 91...
    ["+91 98765-43210", "919876543210"],
    ["0091 9876543210", "919876543210"],
  ])("%s -> %s", (input, out) => expect(normalizeIndianPhone(input)).toBe(out));

  it.each(["", "12345", "5876543210", "98765432", "abcdefghij", "+1 415 555 2671"])("rejects %s", (bad) => {
    expect(() => normalizeIndianPhone(bad)).toThrow(/valid 10-digit/);
  });
});

describe("buildWhatsAppInvoiceLink", () => {
  const url = "https://example.supabase.co/storage/v1/object/sign/invoices/x.pdf?token=abc&x=1";
  it("builds an encoded wa.me link with amount and URL", () => {
    const link = buildWhatsAppInvoiceLink("9876543210", url, "1234.5", "MAIN/2627/00012");
    expect(link.startsWith("https://wa.me/919876543210?text=")).toBe(true);
    const text = decodeURIComponent(link.split("text=")[1]);
    expect(text).toContain("₹1,234.50");
    expect(text).toContain("MAIN/2627/00012");
    expect(text).toContain(url);
  });
  it("refuses missing or non-https URLs and bad numbers", () => {
    expect(() => buildWhatsAppInvoiceLink("9876543210", "", 10)).toThrow();
    expect(() => buildWhatsAppInvoiceLink("9876543210", "http://insecure", 10)).toThrow();
    expect(() => buildWhatsAppInvoiceLink("123", url, 10)).toThrow();
  });
});
