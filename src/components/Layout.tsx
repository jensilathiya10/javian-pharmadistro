import { useEffect, useState } from "react";
import { NavLink, Outlet, useLocation } from "react-router-dom";
import clsx from "clsx";
import { useAuth, useOrg } from "@/features/auth/AuthProvider";
import { Badge } from "@/components/ui";
import { setDeniedLogOrg } from "@/lib/deniedLog";
import { NotificationBell } from "@/features/notifications/NotificationBell";

type BizType = "distributor" | "pharmacy" | "both";
interface NavItem { to: string; label: string; perm?: string; types?: BizType[] }
const NAV: NavItem[] = [
  { to: "/", label: "Dashboard" },
  { to: "/pos", label: "Pharmacy counter (POS)", perm: "pos.sell", types: ["pharmacy", "both"] },
  { to: "/billing", label: "Wholesale billing", perm: "sales.bill", types: ["distributor", "both"] },
  { to: "/invoices", label: "Invoices", perm: "sales.view" },
  { to: "/customers", label: "Retailers & Ledger", perm: "ledger.view", types: ["distributor", "both"] },
  { to: "/collections", label: "Collections", perm: "collections.manage", types: ["distributor", "both"] },
  { to: "/orders", label: "Customer orders", perm: "orders.view_all" },
  { to: "/field", label: "Field sales", perm: "orders.create" },
  { to: "/products", label: "Medicines" },
  { to: "/inventory", label: "Stock & Expiry" },
  { to: "/intelligence", label: "Inventory Intelligence", perm: "intelligence.view" },
  { to: "/purchases", label: "Purchases & Suppliers", perm: "stock.receive" },
  { to: "/reports", label: "Reports", perm: "reports.financial" },
  { to: "/import", label: "Import data", perm: "import.run" },
  { to: "/health", label: "Health & reconciliation", perm: "reports.financial" },
  { to: "/settings", label: "Settings & Team" },
  { to: "/help", label: "Help" },
];

export function Layout() {
  const { session, signOut } = useAuth();
  const { org, branch, branches, setBranchId, orgs, setOrgId, role, has } = useOrg();
  const [menu, setMenu] = useState(false); // mobile drawer
  const loc = useLocation();
  useEffect(() => setMenu(false), [loc.pathname]);
  useEffect(() => { setDeniedLogOrg(org.id); return () => setDeniedLogOrg(null); }, [org.id]);
  return (
    <div className="flex h-full">
      {menu && <div className="fixed inset-0 z-30 bg-slate-900/40 md:hidden" onClick={() => setMenu(false)} aria-hidden />}
      <aside className={clsx("fixed inset-y-0 left-0 z-40 flex w-60 shrink-0 flex-col border-r border-slate-200 bg-white transition-transform md:static md:w-56 md:translate-x-0", menu ? "translate-x-0" : "-translate-x-full")}>
        <div className="border-b border-slate-100 px-4 py-4">
          <div className="font-bold text-brand-900">Javian PharmaDistro</div>
          <div className="text-xs text-slate-500">v0.1 · free-tier build</div>
        </div>
        <nav className="flex-1 space-y-0.5 overflow-y-auto p-2" aria-label="Main">
          {NAV.filter((n) => role === "salesman" ? n.to === "/field" || n.to === "/help" : true).filter((n) => (!n.perm || has(n.perm)) && (!n.types || n.types.includes(org.business_type ?? "distributor"))).map((n) => (
            <NavLink key={n.to} to={n.to} end={n.to === "/"}
              className={({ isActive }) => clsx("block rounded-md px-3 py-2.5 text-sm md:py-2", isActive ? "bg-brand-50 font-medium text-brand-900" : "text-slate-700 hover:bg-slate-100")}>
              {n.label}
            </NavLink>
          ))}
        </nav>
        <div className="border-t border-slate-100 p-3 text-xs text-slate-500">
          <div className="truncate">{session?.user.email}</div>
          <button className="mt-1 text-brand-700 underline" onClick={signOut}>Sign out</button>
        </div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex flex-wrap items-center gap-2 border-b border-slate-200 bg-white px-3 py-2.5 md:gap-3 md:px-5">
          <button aria-label="Open menu" aria-expanded={menu} className="rounded border border-slate-300 px-2.5 py-1 text-lg leading-none md:hidden" onClick={() => setMenu(true)}>☰</button>
          {orgs.length > 1 ? (
            <select aria-label="Organization" value={org.id} onChange={(e) => setOrgId(e.target.value)}>
              {orgs.map((o) => <option key={o.org.id} value={o.org.id}>{o.org.name}</option>)}
            </select>
          ) : <span className="max-w-[10rem] truncate font-semibold md:max-w-none">{org.name}</span>}
          {branches.length > 1 ? (
            <select aria-label="Branch" value={branch.id} onChange={(e) => setBranchId(e.target.value)}>
              {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          ) : <span className="hidden text-sm text-slate-500 sm:inline">{branch.name}</span>}
          <div className="ml-auto flex items-center gap-2">
            {role !== "salesman" && <NotificationBell />}
            <Badge tone="blue">{role}</Badge>
            {org.subscription_status !== "active" && <Badge tone={org.subscription_status === "trial" ? "amber" : "red"}>{org.subscription_status}</Badge>}
          </div>
        </header>
        <main className="flex-1 overflow-y-auto p-3 md:p-5"><Outlet /></main>
      </div>
    </div>
  );
}
