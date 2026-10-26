import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useOrg } from "@/features/auth/AuthProvider";
import { Badge, Button, Card, ErrorBox, Field, Loading } from "@/components/ui";
import { rpc, supabase } from "@/lib/supabase";

interface Row { phone_number_id: string | null; waba_id: string | null; display_phone: string | null; template_invoice: string | null; template_reminder: string | null; enabled: boolean }
interface Status { secrets: Record<"META_APP_SECRET" | "WHATSAPP_VERIFY_TOKEN" | "WHATSAPP_ACCESS_TOKEN", boolean>; lastEventAt: string | null }

/**
 * Setup guide for the official WhatsApp Business Cloud API. Secrets never pass through this screen: they are set as server environment variables.
 * Today invoices and reminders are still sent with manual wa.me links; this panel only prepares the account and shows whether Meta can reach the webhook.
 */
export function WhatsAppPanel() {
  const { org } = useOrg();
  const qc = useQueryClient();
  const saved = useQuery({ queryKey: ["wa-settings", org.id], queryFn: async () => (await supabase.from("whatsapp_settings").select("*").eq("org_id", org.id).maybeSingle()).data as Row | null });
  const status = useQuery({
    queryKey: ["wa-status", org.id], retry: false,
    queryFn: async (): Promise<Status> => {
      const { data } = await supabase.auth.getSession();
      const r = await fetch(`/api/whatsapp-status?org=${org.id}`, { headers: { Authorization: `Bearer ${data.session?.access_token ?? ""}` } });
      if (!(r.headers.get("content-type") ?? "").includes("json")) throw new Error("The server functions (/api) are not running here, so secret and webhook status cannot be checked. This works once deployed.");
      if (!r.ok) throw new Error(r.status === 404 ? "The server functions are not deployed in this environment (/api is unavailable)." : ((await r.json().catch(() => ({}))) as { error?: string }).error ?? "Status check failed");
      return r.json();
    },
  });
  const [f, setF] = useState({ phone_number_id: "", waba_id: "", display_phone: "", template_invoice: "", template_reminder: "", enabled: false });
  useEffect(() => { if (saved.data) setF({ phone_number_id: saved.data.phone_number_id ?? "", waba_id: saved.data.waba_id ?? "", display_phone: saved.data.display_phone ?? "", template_invoice: saved.data.template_invoice ?? "", template_reminder: saved.data.template_reminder ?? "", enabled: saved.data.enabled }); }, [saved.data]);
  const save = useMutation({
    mutationFn: () => rpc("save_whatsapp_settings", { p_org: org.id, p_phone_number_id: f.phone_number_id, p_waba_id: f.waba_id, p_display_phone: f.display_phone, p_template_invoice: f.template_invoice, p_template_reminder: f.template_reminder, p_enabled: f.enabled }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["wa-settings"] }),
  });
  const s = status.data;
  const secretsOk = !!s && Object.values(s.secrets).every(Boolean);
  const connected = secretsOk && !!s?.lastEventAt && !!saved.data?.enabled;
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const step = (done: boolean, text: string) => <li className="flex gap-2"><span aria-hidden>{done ? "✅" : "⬜"}</span><span>{text}</span></li>;
  if (saved.isLoading) return <Loading />;
  return (
    <div className="space-y-4">
      <Card title="Connection status" actions={<Badge tone={connected ? "green" : "amber"}>{connected ? "receiving delivery reports" : "not connected"}</Badge>}>
        <ul className="space-y-1 text-sm">
          {step(!!saved.data?.phone_number_id, "Phone number ID saved (below)")}
          {step(secretsOk, "Server secrets set in the hosting environment: META_APP_SECRET, WHATSAPP_VERIFY_TOKEN, WHATSAPP_ACCESS_TOKEN")}
          {step(!!s?.lastEventAt, s?.lastEventAt ? `Meta delivery report last received ${new Date(s.lastEventAt).toLocaleString()}` : "Meta has not yet delivered a signed webhook event")}
          {step(!!saved.data?.enabled, "Enabled for this business")}
        </ul>
        {status.error && <p className="mt-2 rounded bg-amber-50 p-2 text-xs text-amber-800">{(status.error as Error).message}</p>}
        <p className="mt-3 text-xs text-slate-600"><b>Be aware:</b> sending bills and reminders through the official API is not wired up yet. Invoices and reminders still open WhatsApp with a ready message that a person sends. This page prepares the account and confirms Meta can reach your webhook; nothing is shown as "sent" unless Meta reports it.</p>
      </Card>
      <Card title="1. Your WhatsApp Business account (no secrets here)">
        <form className="grid gap-3 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
          <Field label="Phone number ID"><input inputMode="numeric" value={f.phone_number_id} onChange={(e) => setF({ ...f, phone_number_id: e.target.value })} /></Field>
          <Field label="WhatsApp Business Account ID"><input inputMode="numeric" value={f.waba_id} onChange={(e) => setF({ ...f, waba_id: e.target.value })} /></Field>
          <Field label="Business phone shown to customers"><input value={f.display_phone} onChange={(e) => setF({ ...f, display_phone: e.target.value })} /></Field>
          <Field label="Invoice template name (approved by Meta)"><input value={f.template_invoice} onChange={(e) => setF({ ...f, template_invoice: e.target.value.toLowerCase() })} placeholder="invoice_ready" /></Field>
          <Field label="Payment reminder template name"><input value={f.template_reminder} onChange={(e) => setF({ ...f, template_reminder: e.target.value.toLowerCase() })} placeholder="payment_reminder" /></Field>
          <label className="flex items-center gap-2 self-end text-sm"><input type="checkbox" checked={f.enabled} onChange={(e) => setF({ ...f, enabled: e.target.checked })} />Enable (needs phone number ID and invoice template)</label>
          <div className="sm:col-span-2"><Button type="submit" disabled={save.isPending}>Save</Button></div>
          {save.error && <div className="sm:col-span-2"><ErrorBox error={save.error} /></div>}
          {save.isSuccess && <p role="status" className="text-sm text-emerald-700 sm:col-span-2">Saved.</p>}
        </form>
      </Card>
      <Card title="2. Connect Meta to this app">
        <ol className="list-decimal space-y-2 pl-5 text-sm text-slate-700">
          <li>In Meta for Developers, create an app and add the WhatsApp product. Use your own business account — this software never asks for your Meta password.</li>
          <li>Add these as <b>environment variables on your server</b> (Vercel → Settings → Environment Variables), never in the browser: <code>META_APP_SECRET</code> (App Settings → Basic), <code>WHATSAPP_ACCESS_TOKEN</code> (a permanent system-user token), and <code>WHATSAPP_VERIFY_TOKEN</code> (any long random string you invent).</li>
          <li>In WhatsApp → Configuration → Webhook, set the callback URL to <code className="select-all">{origin}/api/whatsapp-webhook</code> and enter the same verify token. Subscribe to <code>messages</code>.</li>
          <li>Create and submit your message templates in Meta Business Manager; only approved templates can start a conversation. Type their exact names above.</li>
          <li>Come back here and press refresh: the status turns green only after Meta has delivered a correctly signed event.</li>
        </ol>
        <Button className="mt-3" variant="secondary" onClick={() => status.refetch()}>Refresh status</Button>
        <p className="mt-2 text-xs text-slate-500">Requests with a missing or wrong signature are rejected. Messaging is subject to Meta's pricing, opt-in and template rules — you are responsible for having customers' consent.</p>
      </Card>
    </div>
  );
}
