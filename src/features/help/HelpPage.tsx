import { useState } from "react";
import { useAuth, useOrg } from "@/features/auth/AuthProvider";
import { Button, Card } from "@/components/ui";
import { recentErrors } from "@/lib/diagnostics";

const KEYS: [string, string][] = [
  ["F2", "Wholesale billing: choose / change the retailer"], ["F3", "Jump to the medicine search"], ["F8", "Open trade schemes"],
  ["F10 or Ctrl+Enter", "Save the invoice"], ["Enter", "Add the line / move to the next field"], ["Esc", "Close a dialog"],
];
const ERRORS: [string, string][] = [
  ["Short by N", "Not enough unexpired, available stock. Check batches (Stock & Expiry): they may be expired, quarantined or already sold."],
  ["Credit limit exceeded", "The retailer would owe more than their limit. Collect a payment first, or ask a manager with override permission."],
  ["Licence expired / required", "Schedule drugs can only be sold to a buyer with a valid drug licence on record. Update the retailer's licence date after checking the certificate."],
  ["Forbidden / permission denied", "Your role is not allowed to do this. Ask the owner to change your permissions if you need it."],
  ["Batch near expiry", "The batch is inside the 'do not sell' window set by your business. A manager can change the window in Settings."],
  ["No suitable key / session error", "Sign out, then sign in again."],
  ["Duplicate", "That item already exists (same name, strength, pack and maker). Search for it instead of adding it again."],
];

export default function HelpPage() {
  const { session } = useAuth();
  const { org, role, branch } = useOrg();
  const [copied, setCopied] = useState(false);
  const diag = () => JSON.stringify({
    app: "Javian PharmaDistro", time: new Date().toISOString(), business: org.id, branch: branch.id, role, user: session?.user.id,
    screen: window.location.pathname, browser: navigator.userAgent, online: navigator.onLine, recent_errors: recentErrors(),
  }, null, 2);
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <h1 className="text-xl font-semibold">Help</h1>
      <Card title="Keyboard shortcuts (billing counter)">
        <table className="w-full text-sm"><tbody>{KEYS.map(([k, d]) => <tr key={k} className="border-b last:border-0"><td className="w-44 py-1.5 font-mono text-xs">{k}</td><td>{d}</td></tr>)}</tbody></table>
      </Card>
      <Card title="Common messages">
        <dl className="space-y-2 text-sm">{ERRORS.map(([t, d]) => <div key={t}><dt className="font-medium">{t}</dt><dd className="text-slate-600">{d}</dd></div>)}</dl>
      </Card>
      <Card title="Basics">
        <ul className="list-disc space-y-1 pl-5 text-sm text-slate-700">
          <li><b>Batches:</b> stock is sold earliest-expiry-first automatically. Choose a specific batch only when you must.</li>
          <li><b>Returns:</b> open the invoice → raise a credit note. A saved invoice is never edited or deleted; it is cancelled or credited, and that is recorded.</li>
          <li><b>Payments:</b> record against the retailer; they are applied to the oldest invoices first. A wrong payment is reversed, not deleted.</li>
          <li><b>Lost connection while billing:</b> your lines are kept on this computer. Reopen Wholesale billing and press Resume. An invoice only exists once the screen says "Invoice saved".</li>
        </ul>
      </Card>
      <Card title="Contact support">
        <p className="mb-2 text-sm text-slate-600">Copy the details below and send them with your question. They contain no passwords, tokens, customer names or amounts.</p>
        <Button variant="secondary" onClick={async () => { try { await navigator.clipboard.writeText(diag()); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { /* clipboard blocked */ } }}>{copied ? "Copied" : "Copy diagnostics"}</Button>
        <pre className="mt-2 max-h-48 overflow-auto rounded bg-slate-50 p-2 text-[11px]">{diag()}</pre>
      </Card>
    </div>
  );
}
