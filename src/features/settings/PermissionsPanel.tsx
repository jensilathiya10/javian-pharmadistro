import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { useOrg } from "@/features/auth/AuthProvider";
import { Badge, Button, Card, ErrorBox, Field, Loading } from "@/components/ui";
import { must, rpc, supabase } from "@/lib/supabase";
import type { AppRole } from "@/types/db";

interface Cat { permission: string; area: string; label: string; sensitive: boolean }
const ROLE_COLUMNS: [AppRole, string][] = [["admin", "Admin"], ["manager", "Manager"], ["billing", "Billing"], ["inventory", "Warehouse"], ["accounts", "Accountant"], ["auditor", "Auditor"], ["salesman", "Salesman"]];

/** Owner-only: decide what each role — and each individual user — may do. Every change is enforced by the database and written to the audit log. */
export function PermissionsPanel() {
  const { org } = useOrg();
  const qc = useQueryClient();
  const [view, setView] = useState<"roles" | "users" | "salesmen">("roles");
  const data = useQuery({
    queryKey: ["perm-data", org.id],
    queryFn: async () => ({
      catalog: must(await supabase.from("permission_catalog").select("*").order("area").order("permission")) as Cat[],
      defaults: must(await supabase.from("default_role_permissions").select("role,permission")) as { role: AppRole; permission: string }[],
      roleOv: must(await supabase.from("role_permissions").select("role,permission,allowed").eq("org_id", org.id)) as { role: AppRole; permission: string; allowed: boolean }[],
      userOv: must(await supabase.from("user_permissions").select("user_id,permission,allowed").eq("org_id", org.id)) as { user_id: string; permission: string; allowed: boolean }[],
      members: must(await supabase.from("memberships").select("user_id,role,status,profiles:user_id(full_name)" as any).eq("org_id", org.id).neq("role", "owner")) as unknown as
        { user_id: string; role: AppRole; status: string; profiles: { full_name: string | null } | null }[],
    }),
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ["perm-data"] });
  const setRole = useMutation({ mutationFn: (v: { role: AppRole; permission: string; allowed: boolean | null }) => rpc("set_role_permission", { p_org: org.id, p_role: v.role, p_permission: v.permission, p_allowed: v.allowed }), onSuccess: refresh });
  const setUser = useMutation({ mutationFn: (v: { user: string; permission: string; allowed: boolean | null }) => rpc("set_user_permission", { p_org: org.id, p_user: v.user, p_permission: v.permission, p_allowed: v.allowed }), onSuccess: refresh });

  const d = data.data;
  const defaults = useMemo(() => new Set((d?.defaults ?? []).map((x) => `${x.role}|${x.permission}`)), [d?.defaults]);
  const roleOv = useMemo(() => new Map((d?.roleOv ?? []).map((x) => [`${x.role}|${x.permission}`, x.allowed])), [d?.roleOv]);
  const areas = useMemo(() => [...new Set((d?.catalog ?? []).map((c) => c.area))], [d?.catalog]);
  if (data.isLoading || !d) return <Loading />;

  const effective = (role: AppRole, p: string) => roleOv.get(`${role}|${p}`) ?? defaults.has(`${role}|${p}`);

  return (
    <div className="space-y-4">
      <div className="flex gap-1">
        {([["roles", "Roles"], ["users", "Individual users"], ["salesmen", "Salesman retailers"]] as const).map(([k, l]) =>
          <button key={k} onClick={() => setView(k)} className={clsx("rounded-md px-3 py-1.5 text-sm", view === k ? "bg-brand-600 text-white" : "border border-slate-300 bg-white")}>{l}</button>)}
      </div>
      {(setRole.error || setUser.error) && <ErrorBox error={setRole.error ?? setUser.error} />}

      {view === "roles" && (
        <Card title="What each role can do in this business">
          <p className="mb-3 text-xs text-slate-600">The owner always has every permission and cannot be restricted. A dot marks a change from the built-in default. Changes apply immediately to everyone with that role.
            <Badge tone="amber"> sensitive</Badge> permissions expose money, cost, profit or control over records — grant them deliberately.</p>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="border-b text-left text-xs uppercase text-slate-500"><th className="py-2">Permission</th>{ROLE_COLUMNS.map(([, l]) => <th key={l} className="px-2 text-center">{l}</th>)}</tr></thead>
              <tbody>
                {areas.map((area) => (
                  <>
                    <tr key={area}><td colSpan={ROLE_COLUMNS.length + 1} className="bg-slate-50 px-2 py-1 text-xs font-semibold uppercase text-slate-600">{area}</td></tr>
                    {d.catalog.filter((c) => c.area === area).map((c) => (
                      <tr key={c.permission} className="border-b border-slate-100">
                        <td className="py-1.5 pr-2">{c.label} {c.sensitive && <Badge tone="amber">sensitive</Badge>}<div className="font-mono text-[10px] text-slate-400">{c.permission}</div></td>
                        {ROLE_COLUMNS.map(([role]) => {
                          const on = effective(role, c.permission);
                          const changed = roleOv.has(`${role}|${c.permission}`);
                          return (
                            <td key={role} className="px-2 text-center">
                              <input type="checkbox" aria-label={`${role} ${c.permission}`} checked={on} disabled={setRole.isPending}
                                onChange={(e) => {
                                  const want = e.target.checked;
                                  setRole.mutate({ role, permission: c.permission, allowed: want === defaults.has(`${role}|${c.permission}`) ? null : want });   // back to default clears the override
                                }} />
                              {changed && <span className="ml-0.5 text-brand-600" title="changed from default">•</span>}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {view === "users" && <UserOverrides d={d} effective={effective} onSet={(v) => setUser.mutate(v)} busy={setUser.isPending} />}
      {view === "salesmen" && <SalesmanAssignments members={d.members.filter((m) => m.role === "salesman")} />}
    </div>
  );
}

function UserOverrides({ d, effective, onSet, busy }: {
  d: { catalog: Cat[]; userOv: { user_id: string; permission: string; allowed: boolean }[]; members: { user_id: string; role: AppRole; status: string; profiles: { full_name: string | null } | null }[] };
  effective: (role: AppRole, p: string) => boolean; onSet: (v: { user: string; permission: string; allowed: boolean | null }) => void; busy: boolean;
}) {
  const [user, setUser] = useState(d.members[0]?.user_id ?? "");
  const member = d.members.find((m) => m.user_id === user);
  const ov = new Map(d.userOv.filter((x) => x.user_id === user).map((x) => [x.permission, x.allowed]));
  if (!d.members.length) return <Card><p className="text-sm text-slate-600">Add team members first (Team &amp; branches tab).</p></Card>;
  return (
    <Card title="Individual exceptions">
      <p className="mb-3 text-xs text-slate-600">Use this when one person needs more or less than their role gives — for example letting one billing clerk see purchase prices. "Role default" follows the role matrix.</p>
      <Field label="Team member"><select value={user} onChange={(e) => setUser(e.target.value)}>{d.members.map((m) => <option key={m.user_id} value={m.user_id}>{m.profiles?.full_name ?? m.user_id.slice(0, 8)} — {m.role}{m.status !== "active" ? " (suspended)" : ""}</option>)}</select></Field>
      {member && (
        <table className="mt-3 w-full text-sm">
          <tbody>
            {d.catalog.map((c) => {
              const roleVal = effective(member.role, c.permission);
              const cur = ov.has(c.permission) ? (ov.get(c.permission) ? "allow" : "deny") : "default";
              return (
                <tr key={c.permission} className={clsx("border-b border-slate-100", cur !== "default" && "bg-amber-50")}>
                  <td className="py-1.5">{c.label} {c.sensitive && <Badge tone="amber">sensitive</Badge>}<div className="text-[10px] text-slate-400">{c.area}</div></td>
                  <td className="w-56 text-right">
                    <select aria-label={`${c.permission} for user`} disabled={busy} value={cur} onChange={(e) => onSet({ user, permission: c.permission, allowed: e.target.value === "default" ? null : e.target.value === "allow" })}>
                      <option value="default">Role default ({roleVal ? "yes" : "no"})</option><option value="allow">Always allow</option><option value="deny">Always deny</option>
                    </select>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </Card>
  );
}

function SalesmanAssignments({ members }: { members: { user_id: string; profiles: { full_name: string | null } | null }[] }) {
  const { org } = useOrg();
  const qc = useQueryClient();
  const [user, setUser] = useState(members[0]?.user_id ?? "");
  const customers = useQuery({ queryKey: ["assign-customers", org.id], queryFn: async () => must(await supabase.from("customers").select("id,name,phone").eq("org_id", org.id).eq("is_walkin", false).order("name")) as { id: string; name: string; phone: string | null }[] });
  const assigned = useQuery({
    queryKey: ["assigned", user], enabled: !!user,
    queryFn: async () => new Set((must(await supabase.from("salesman_assignments").select("customer_id").eq("user_id", user)) as { customer_id: string }[]).map((a) => a.customer_id)),
  });
  const toggle = useMutation({
    mutationFn: (v: { customer: string; on: boolean }) => rpc("set_salesman_assignment", { p_org: org.id, p_user: user, p_customer: v.customer, p_assigned: v.on }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["assigned"] }),
  });
  if (!members.length) return <Card><p className="text-sm text-slate-600">No salesmen yet. Add a team member with the "Field Salesman" role first.</p></Card>;
  return (
    <Card title="Retailers each salesman can see">
      <p className="mb-3 text-xs text-slate-600">A salesman sees only the retailers ticked here — nothing else about your customers, and no balances or invoices unless you grant those separately.</p>
      <Field label="Salesman"><select value={user} onChange={(e) => setUser(e.target.value)}>{members.map((m) => <option key={m.user_id} value={m.user_id}>{m.profiles?.full_name ?? m.user_id.slice(0, 8)}</option>)}</select></Field>
      {toggle.error && <div className="mt-2"><ErrorBox error={toggle.error} /></div>}
      <ul className="mt-3 grid gap-1 sm:grid-cols-2">
        {customers.data?.map((c) => (
          <li key={c.id}><label className="flex items-center gap-2 rounded border border-slate-200 px-3 py-1.5 text-sm"><input type="checkbox" checked={assigned.data?.has(c.id) ?? false} disabled={toggle.isPending} onChange={(e) => toggle.mutate({ customer: c.id, on: e.target.checked })} /> {c.name} <span className="text-xs text-slate-400">{c.phone}</span></label></li>
        ))}
      </ul>
      <div className="mt-3"><Button variant="ghost" onClick={() => qc.invalidateQueries({ queryKey: ["assigned"] })}>Refresh</Button></div>
    </Card>
  );
}
