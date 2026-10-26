import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import type { Session } from "@supabase/supabase-js";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { must, supabase } from "@/lib/supabase";
import { clearAllDrafts } from "@/lib/localDraft";
import type { AppRole, Branch, Organization } from "@/types/db";

interface AuthCtx { session: Session | null; loading: boolean; signOut: () => Promise<void> }
const AuthContext = createContext<AuthCtx>({ session: null, loading: true, signOut: async () => {} });
export const useAuth = () => useContext(AuthContext);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  const qc = useQueryClient();
  useEffect(() => {
    supabase.auth.getSession().then(async ({ data }) => {
      // Validate the stored token with the auth server; a stale/foreign token (e.g. after a key change) is discarded instead of breaking every request.
      if (data.session) {
        const { error } = await supabase.auth.getUser();
        if (error) { await supabase.auth.signOut({ scope: "local" }); setSession(null); setLoading(false); return; }
      }
      setSession(data.session); setLoading(false);
    });
    const { data } = supabase.auth.onAuthStateChange((_e, s) => { setSession(s); qc.clear(); });
    return () => data.subscription.unsubscribe();
  }, [qc]);
  const value = useMemo(() => ({ session, loading, signOut: async () => { clearAllDrafts(); await supabase.auth.signOut(); } }), [session, loading]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

// ------------------------------------------------------------------ organization context
interface OrgCtx {
  org: Organization; branch: Branch; branches: Branch[]; role: AppRole; setBranchId: (id: string) => void;
  orgs: { org: Organization; role: AppRole }[]; setOrgId: (id: string) => void;
  /** Permissions the server says this user holds in this business. UX only — the database enforces every permission regardless. */
  perms: Set<string>;
  /** true if the user holds ALL the given permissions */
  has: (...perms: string[]) => boolean;
}
const OrgContext = createContext<OrgCtx | null>(null);
export const useOrg = () => {
  const v = useContext(OrgContext);
  if (!v) throw new Error("useOrg outside OrgProvider");
  return v;
};

const store = {
  get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* storage unavailable */ } },
};

export function OrgProvider({ children, fallback }: { children: ReactNode; fallback: ReactNode }) {
  const { session } = useAuth();
  const uid = session?.user.id;
  const [orgId, setOrgIdState] = useState<string | null>(() => store.get("pd.org"));
  const [branchId, setBranchIdState] = useState<string | null>(() => store.get("pd.branch"));

  const memberships = useQuery({
    queryKey: ["memberships", uid],
    enabled: !!uid,
    queryFn: async () =>
      must(await supabase.from("memberships").select("role, branch_id, organizations(*)").eq("user_id", uid!).eq("status", "active")) as unknown as
        { role: AppRole; branch_id: string | null; organizations: Organization }[],
  });
  const current = memberships.data?.find((m) => m.organizations.id === orgId) ?? memberships.data?.[0];
  const branches = useQuery({
    queryKey: ["branches", current?.organizations.id],
    enabled: !!current,
    queryFn: async () => must(await supabase.from("branches").select("*").eq("org_id", current!.organizations.id).order("name")) as Branch[],
  });

  const myPerms = useQuery({
    queryKey: ["my-permissions", current?.organizations.id, uid],
    enabled: !!current,
    queryFn: async () => new Set<string>(must(await supabase.rpc("my_permissions", { p_org: current!.organizations.id })) as string[]),
  });

  if (memberships.isLoading || (current && (branches.isLoading || myPerms.isLoading))) return <div className="p-10 text-center text-slate-500">Loading workspace…</div>;
  if (memberships.error) return <div className="p-10 text-center text-red-700">{(memberships.error as Error).message}</div>;
  if (!current || !branches.data?.length) return <>{fallback}</>;

  const allowed = current.branch_id ? branches.data.filter((b) => b.id === current.branch_id) : branches.data;
  const branch = allowed.find((b) => b.id === branchId) ?? allowed[0];
  const role = current.role;
  const value: OrgCtx = {
    org: current.organizations, branch, branches: allowed, role,
    setBranchId: (id) => { setBranchIdState(id); store.set("pd.branch", id); },
    orgs: memberships.data!.map((m) => ({ org: m.organizations, role: m.role })),
    setOrgId: (id) => { setOrgIdState(id); store.set("pd.org", id); },
    perms: myPerms.data ?? new Set<string>(),
    has: (...p) => p.every((x) => (myPerms.data ?? new Set<string>()).has(x)),
  };
  return <OrgContext.Provider value={value}>{children}</OrgContext.Provider>;
}
