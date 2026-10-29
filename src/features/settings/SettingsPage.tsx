import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { useOrg } from "@/features/auth/AuthProvider";
import { Badge, Button, Card, Empty, ErrorBox, Field, Loading, Table, Td } from "@/components/ui";
import { must, rpc, supabase } from "@/lib/supabase";
import { INDIAN_STATES, isValidGstin } from "@/lib/gst";
import { isValidUpiId } from "@/lib/whatsapp";
import type { AppRole } from "@/types/db";
import { PermissionsPanel } from "./PermissionsPanel";
import { WhatsAppPanel } from "./WhatsAppPanel";
import { TaxRatesPanel } from "./TaxRatesPanel";
import { SetupChecklist } from "./SetupChecklist";

const ROLES: [AppRole, string][] = [["owner", "Owner"], ["admin", "Administrator"], ["manager", "Manager"], ["billing", "Billing / Counter Staff"], ["inventory", "Warehouse / Godown Staff"],
  ["accounts", "Accountant / CA"], ["auditor", "Read-Only Auditor"], ["salesman", "Field Salesman"]];

export default function SettingsPage() {
  const { has, role } = useOrg();
  const [tab, setTab] = useState<"org" | "team" | "perms" | "audit" | "wa" | "tax" | "setup" | "plan">("org");
  const tabs: [typeof tab, string][] = [["org", "Business"], ["team", "Team & branches"], ["perms", "Permissions"], ["audit", "Audit log"], ["wa", "WhatsApp"], ["tax", "GST rates"], ["setup", "Setup checklist"], ["plan", "Subscription"]];
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold">Settings</h1>
      <div className="flex gap-1 border-b" role="tablist">
        {tabs.filter(([k]) => (k !== "audit" || has("audit.view")) && (k !== "perms" || role === "owner") && (k !== "wa" || has("settings.manage")) && (k !== "tax" || has("tax.manage")) && (k !== "setup" || has("settings.manage"))).map(([k, l]) => (
          <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)}
            className={clsx("-mb-px border-b-2 px-4 py-2 text-sm", tab === k ? "border-brand-600 font-medium text-brand-900" : "border-transparent text-slate-600")}>{l}</button>
        ))}
      </div>
      {tab === "org" && <OrgSettings />}
      {tab === "team" && <Team />}
      {tab === "perms" && <PermissionsPanel />}
      {tab === "audit" && <Audit />}
      {tab === "wa" && <WhatsAppPanel />}
      {tab === "tax" && <TaxRatesPanel />}
      {tab === "setup" && <SetupChecklist />}
      {tab === "plan" && <Plan />}
    </div>
  );
}

function OrgSettings() {
  const { org, has } = useOrg();
  const qc = useQueryClient();
  const editable = has("settings.manage");
  const [f, setF] = useState({
    name: org.name, gstin: org.gstin ?? "", drug_license_no: org.drug_license_no ?? "", state_code: org.state_code, address: org.address ?? "", phone: org.phone ?? "",
    expiry_alert_days_1: org.expiry_alert_days_1, expiry_alert_days_2: org.expiry_alert_days_2, credit_mode: org.credit_mode, overdue_block_days: (org.overdue_block_days ?? null) as number | null, require_verified_tax: !!org.require_verified_tax, free_goods_approved: !!org.free_goods_approved, licence_exceptions_enabled: !!org.licence_exceptions_enabled, reservation_days: org.reservation_days ?? 3, upi_id: org.upi_id ?? "", pos_max_discount_pct: Number(org.pos_max_discount_pct ?? 10), near_expiry_block_days: org.near_expiry_block_days ?? 0,
    ri_history_days: org.ri_history_days ?? 60, ri_safety_days: org.ri_safety_days ?? 3, ri_target_days: org.ri_target_days ?? 30, orders_require_approval: org.orders_require_approval ?? true,
  });
  const gstinBad = f.gstin && !isValidGstin(f.gstin);
  const upiBad = f.upi_id && !isValidUpiId(f.upi_id);
  const save = useMutation({
    mutationFn: async () => must((await supabase.from("organizations").update({ ...f, overdue_block_days: f.overdue_block_days || null, gstin: f.gstin ? f.gstin.toUpperCase() : null, upi_id: f.upi_id.trim() || null }).eq("id", org.id)) as any),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["memberships"] }),
  });
  return (
    <Card>
      <form className="grid max-w-3xl grid-cols-2 gap-3" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <Field label="Business name"><input disabled={!editable} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="GSTIN" error={gstinBad ? "GSTIN is not valid" : undefined}><input className="uppercase" disabled={!editable} value={f.gstin} onChange={(e) => setF({ ...f, gstin: e.target.value })} /></Field>
        <Field label="Drug licence no."><input disabled={!editable} value={f.drug_license_no} onChange={(e) => setF({ ...f, drug_license_no: e.target.value })} /></Field>
        <Field label="State"><select disabled={!editable} value={f.state_code} onChange={(e) => setF({ ...f, state_code: e.target.value })}>{Object.entries(INDIAN_STATES).map(([c, n]) => <option key={c} value={c}>{c} — {n}</option>)}</select></Field>
        <Field label="UPI ID for collections" error={upiBad ? "Enter a valid UPI ID, e.g. shop@okbank" : undefined} hint="Included in WhatsApp payment reminders"><input disabled={!editable} value={f.upi_id} onChange={(e) => setF({ ...f, upi_id: e.target.value })} /></Field>
        <Field label="Phone"><input disabled={!editable} value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
        <Field label="Address"><input disabled={!editable} value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} /></Field>
        <Field label="Expiry alert 1 (days)"><input type="number" min={1} disabled={!editable} value={f.expiry_alert_days_1} onChange={(e) => setF({ ...f, expiry_alert_days_1: Number(e.target.value) })} /></Field>
        <Field label="Expiry alert 2 (days)"><input type="number" min={1} disabled={!editable} value={f.expiry_alert_days_2} onChange={(e) => setF({ ...f, expiry_alert_days_2: Number(e.target.value) })} /></Field>
        <Field label="Don't sell batches expiring within (days)" hint="0 = only block expired stock. Blocked batches still show in expiry alerts so you can return or clear them.">
          <input type="number" min={0} max={365} disabled={!editable} value={f.near_expiry_block_days} onChange={(e) => setF({ ...f, near_expiry_block_days: Number(e.target.value) })} />
        </Field>
        <div className="col-span-2 mt-2 border-t pt-3 text-sm font-semibold">Inventory Intelligence assumptions</div>
        <Field label="Sales history used (days)" hint="Average daily demand = units sold in this window ÷ days. 14–365."><input type="number" min={14} max={365} disabled={!editable} value={f.ri_history_days} onChange={(e) => setF({ ...f, ri_history_days: Number(e.target.value) })} /></Field>
        <Field label="Safety stock (days of demand)" hint="Kept on top of the supplier lead time."><input type="number" min={0} max={60} disabled={!editable} value={f.ri_safety_days} onChange={(e) => setF({ ...f, ri_safety_days: Number(e.target.value) })} /></Field>
        <Field label="Order up to (days of demand)" hint="Target stock when a reorder is suggested."><input type="number" min={7} max={180} disabled={!editable} value={f.ri_target_days} onChange={(e) => setF({ ...f, ri_target_days: Number(e.target.value) })} /></Field>
        <Field label="Customer orders need approval" hint="When on, salesman orders wait for a manager."><select disabled={!editable} value={f.orders_require_approval ? "yes" : "no"} onChange={(e) => setF({ ...f, orders_require_approval: e.target.value === "yes" })}><option value="yes">Yes — a manager approves first</option><option value="no">No — submit approves straight away</option></select></Field>
        <Field label="Credit limit behaviour" hint="Block: invoices over the limit need an owner/admin override">
          <select disabled={!editable} value={f.credit_mode} onChange={(e) => setF({ ...f, credit_mode: e.target.value as "warn" | "block" })}><option value="warn">Warn only</option><option value="block">Block unless overridden</option></select>
        </Field>
        <Field label="Live mode" hint="ON = real-business safeguards: a medicine cannot be billed unless its HSN has a verified, dated GST rate; free quantities (10+1) are refused until approved below; demo accounts cannot be added. Switch ON before real customers use the software (it refuses while demo accounts are active)."><select disabled={!editable} value={f.require_verified_tax ? "on" : "off"} onChange={(e) => setF({ ...f, require_verified_tax: e.target.value === "on" })}><option value="off">Off (development / demo)</option><option value="on">On (required for live use)</option></select></Field>
        <Field label="CA has approved free-goods tax treatment" hint="Tick ONLY after your CA has confirmed in writing how free quantities (10+1 offers) are valued and taxed. Until then live mode refuses invoices with free units."><select disabled={!editable} value={f.free_goods_approved ? "yes" : "no"} onChange={(e) => setF({ ...f, free_goods_approved: e.target.value === "yes" })}><option value="no">No, not approved</option><option value="yes">Yes, approved by my CA</option></select></Field>
        <Field label="Allow expired-licence exceptions" hint="Leave OFF unless a pharmacist or drug-law adviser has confirmed an exception for a buyer's expired licence is lawful. When ON, a manager can grant a short, reasoned, audited exception."><select disabled={!editable} value={f.licence_exceptions_enabled ? "yes" : "no"} onChange={(e) => setF({ ...f, licence_exceptions_enabled: e.target.value === "yes" })}><option value="no">Off (recommended)</option><option value="yes">On, confirmed lawful by my adviser</option></select></Field>
        <Field label="Approved orders hold stock for (days)" hint="Stock promised to an approved order cannot be sold to anyone else until it is invoiced, cancelled or this time runs out."><input type="number" min={1} max={30} disabled={!editable} value={f.reservation_days} onChange={(e) => setF({ ...f, reservation_days: Number(e.target.value) })} /></Field>
        <Field label="Block credit sales when overdue" hint="Blank = never. Otherwise new credit sales stop once any invoice is this many days past due; only an authorised override (with a reason) continues.">
          <input type="number" min={1} max={365} disabled={!editable} placeholder="off" value={f.overdue_block_days ?? ""} onChange={(e) => setF({ ...f, overdue_block_days: e.target.value ? Number(e.target.value) : null })} />
        </Field>
        {org.business_type !== "distributor" && (
          <Field label="Counter discount limit (%)" hint="Billing staff cannot give more than this at the POS; owner/admin can.">
            <input type="number" min={0} max={100} disabled={!editable} value={f.pos_max_discount_pct} onChange={(e) => setF({ ...f, pos_max_discount_pct: Number(e.target.value) })} />
          </Field>
        )}
        {editable && <div className="col-span-2"><Button type="submit" disabled={save.isPending || !!gstinBad || !!upiBad}>Save</Button>{save.isSuccess && <span className="ml-3 text-sm text-emerald-700">Saved</span>}</div>}
        {save.error && <div className="col-span-2"><ErrorBox error={save.error} /></div>}
      </form>
    </Card>
  );
}

function Team() {
  const { org, branches, has, role: myRole } = useOrg();
  const qc = useQueryClient();
  const admin = has("users.manage");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<AppRole>("billing");
  const [branchId, setBranchId] = useState("");
  const [bf, setBf] = useState({ name: "", code: "", state_code: org.state_code });
  const members = useQuery({
    queryKey: ["team", org.id],
    queryFn: async () => must(await supabase.from("memberships").select("id, role, status, branch_id, user_id, profiles:user_id(full_name)" as any).eq("org_id", org.id).order("created_at")) as unknown as
      { id: string; role: AppRole; status: string; branch_id: string | null; user_id: string; profiles: { full_name: string | null } | null }[],
  });
  const add = useMutation({
    mutationFn: () => rpc("add_member", { p_org: org.id, p_email: email, p_role: role, p_branch: branchId || null }),
    onSuccess: () => { setEmail(""); qc.invalidateQueries({ queryKey: ["team"] }); },
  });
  const status = useMutation({ mutationFn: (v: { id: string; s: string }) => rpc("set_member_status", { p_membership: v.id, p_status: v.s }), onSuccess: () => qc.invalidateQueries({ queryKey: ["team"] }) });
  const addBranch = useMutation({
    mutationFn: async () => must((await supabase.from("branches").insert({ org_id: org.id, name: bf.name, code: bf.code.toUpperCase(), state_code: bf.state_code })) as any),
    onSuccess: () => { setBf({ ...bf, name: "", code: "" }); qc.invalidateQueries({ queryKey: ["branches"] }); },
  });
  return (
    <div className="space-y-4">
      <Card title="Team members">
        {members.isLoading ? <Loading /> : (
          <Table head={["Name", "Role", "Branch", "Status", ""]}>
            {members.data?.map((m) => (
              <tr key={m.id}><Td>{m.profiles?.full_name ?? m.user_id.slice(0, 8)}</Td><Td><Badge tone="blue">{ROLES.find((r) => r[0] === m.role)?.[1]}</Badge></Td>
                <Td>{m.branch_id ? branches.find((b) => b.id === m.branch_id)?.name : "All branches"}</Td><Td>{m.status}</Td>
                <Td>{admin && m.role !== "owner" && <Button variant="ghost" onClick={() => status.mutate({ id: m.id, s: m.status === "active" ? "suspended" : "active" })}>{m.status === "active" ? "Suspend" : "Reactivate"}</Button>}</Td></tr>
            ))}
          </Table>
        )}
        {status.error && <ErrorBox error={status.error} />}
        {admin && (
          <form className="mt-4 flex flex-wrap items-end gap-2 border-t pt-4" onSubmit={(e) => { e.preventDefault(); add.mutate(); }}>
            <Field label="Add by email (they must have signed up)"><input type="email" value={email} onChange={(e) => setEmail(e.target.value)} className="w-64" /></Field>
            <Field label="Role"><select value={role} onChange={(e) => setRole(e.target.value as AppRole)}>{ROLES.filter(([v]) => myRole === "owner" || !["owner", "admin", "manager"].includes(v)).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
            <Field label="Branch"><select value={branchId} onChange={(e) => setBranchId(e.target.value)}><option value="">All branches</option>{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></Field>
            <Button type="submit" disabled={!email || add.isPending}>Add member</Button>
            {add.error && <div className="basis-full"><ErrorBox error={add.error} /></div>}
          </form>
        )}
      </Card>
      <Card title="Branches">
        <ul className="mb-3 text-sm">{branches.map((b) => <li key={b.id}>{b.name} <span className="text-slate-500">({b.code} · state {b.state_code})</span></li>)}</ul>
        {admin && (
          <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); addBranch.mutate(); }}>
            <Field label="Name"><input value={bf.name} onChange={(e) => setBf({ ...bf, name: e.target.value })} /></Field>
            <Field label="Code (≤4)" hint="Part of invoice numbers"><input className="w-24 uppercase" maxLength={4} value={bf.code} onChange={(e) => setBf({ ...bf, code: e.target.value })} /></Field>
            <Field label="State"><select value={bf.state_code} onChange={(e) => setBf({ ...bf, state_code: e.target.value })}>{Object.entries(INDIAN_STATES).map(([c, n]) => <option key={c} value={c}>{c} — {n}</option>)}</select></Field>
            <Button type="submit" disabled={!bf.name || !bf.code || addBranch.isPending}>Add branch</Button>
            {addBranch.error && <div className="basis-full"><ErrorBox error={addBranch.error} /></div>}
          </form>
        )}
      </Card>
    </div>
  );
}

function Audit() {
  const { org } = useOrg();
  const q = useQuery({
    queryKey: ["audit", org.id],
    queryFn: async () => must(await supabase.from("audit_events").select("id,action,entity_type,changes,created_at,actor_id").eq("org_id", org.id).order("created_at", { ascending: false }).limit(150)) as
      { id: string; action: string; entity_type: string; changes: unknown; created_at: string; actor_id: string | null }[],
  });
  return (
    <Card title="Audit log (latest 150)">
      {q.isLoading ? <Loading /> : q.error ? <ErrorBox error={q.error} /> : (
        <Table head={["When", "Action", "Entity", "Actor", "Details"]}>
          {q.data?.map((a) => (
            <tr key={a.id} className="align-top"><Td>{new Date(a.created_at).toLocaleString()}</Td><Td className="font-medium">{a.action}</Td><Td>{a.entity_type}</Td><Td>{a.actor_id?.slice(0, 8)}</Td>
              <Td><code className="block max-w-md truncate text-xs text-slate-600" title={JSON.stringify(a.changes)}>{JSON.stringify(a.changes)}</code></Td></tr>
          ))}
        </Table>
      )}
      {q.data?.length === 0 && <Empty>No events yet.</Empty>}
    </Card>
  );
}

function Plan() {
  const { org } = useOrg();
  return (
    <Card title="Subscription">
      <dl className="grid max-w-md grid-cols-2 gap-2 text-sm">
        <dt className="text-slate-500">Status</dt><dd><Badge tone={org.subscription_status === "active" ? "green" : "amber"}>{org.subscription_status}</Badge></dd>
        <dt className="text-slate-500">Plan</dt><dd>{org.subscription_plan}</dd>
        <dt className="text-slate-500">Trial ends</dt><dd>{org.trial_ends_at ? new Date(org.trial_ends_at).toLocaleDateString() : "—"}</dd>
      </dl>
      <p className="mt-3 text-xs text-slate-500">Subscription status is set by the platform operator (service role), not by tenants. No payment provider is integrated in this release.</p>
    </Card>
  );
}
