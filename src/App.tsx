import { landingFor } from "@/lib/landing";
import { lazy, Suspense, useEffect } from "react";
import { Navigate, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { AuthProvider, OrgProvider, useAuth, useOrg } from "@/features/auth/AuthProvider";
import { LoginPage, ResetPasswordPage } from "@/features/auth/AuthPages";
import { NoWorkspace } from "@/features/portal/NoWorkspace";
import { Layout } from "@/components/Layout";
import { Loading } from "@/components/ui";

const Dashboard = lazy(() => import("@/features/dashboard/DashboardPage"));
const Billing = lazy(() => import("@/features/billing/BillingPage"));
const Invoices = lazy(() => import("@/features/invoices/InvoicesPage"));
const Customers = lazy(() => import("@/features/customers/CustomersPage"));
const Products = lazy(() => import("@/features/catalog/ProductsPage"));
const Inventory = lazy(() => import("@/features/inventory/InventoryPage"));
const Purchases = lazy(() => import("@/features/inventory/PurchasesPage"));
const Intelligence = lazy(() => import("@/features/intelligence/IntelligencePage"));
const FieldSales = lazy(() => import("@/features/field/FieldSalesPage"));
const Orders = lazy(() => import("@/features/orders/OrdersPage"));
const Pos = lazy(() => import("@/features/pos/PosPage"));
const Collections = lazy(() => import("@/features/collections/CollectionsPage"));
const Reports = lazy(() => import("@/features/reports/ReportsPage"));
const ImportWizard = lazy(() => import("@/features/import/ImportPage"));
const Health = lazy(() => import("@/features/health/HealthPage"));
const Help = lazy(() => import("@/features/help/HelpPage"));
const Settings = lazy(() => import("@/features/settings/SettingsPage"));

/** Route-level guard: UX only — the database/RPC layer is what actually enforces roles. */
function Guard({ perm, children }: { perm?: string; children: React.ReactNode }) {
  const { has, role } = useOrg();
  if (perm && !has(perm)) return <p className="p-8 text-center text-slate-600">Your account ({role}) does not have permission for this page. Ask the owner if you need it.</p>;
  return <>{children}</>;
}

/** Salespeople land on their own workspace; everyone else on the dashboard. */
function Home() {
  const { role, org, has } = useOrg();
  const { session } = useAuth();
  // Redirect once per sign-in, so the Dashboard menu entry still works afterwards.
  const flag = `pd.landed.${session?.user.id ?? ""}`;
  const target = landingFor(role, org.business_type, has);
  let landed = true;
  try { landed = sessionStorage.getItem(flag) === "1"; } catch { /* storage unavailable: skip the redirect */ }
  if (role === "salesman") return <Navigate to="/field" replace />;
  if (target && !landed) return <LandOnce to={target} flag={flag} />;
  return <Dashboard />;
}

/** Marks the sign-in redirect as used in an effect (not during render, which React may repeat), then moves on. */
function LandOnce({ to, flag }: { to: string; flag: string }) {
  const nav = useNavigate();
  useEffect(() => { try { sessionStorage.setItem(flag, "1"); } catch { /* ignore */ } nav(to, { replace: true }); }, [to, flag, nav]);
  return <Loading />;
}

function Protected() {
  const { session, loading } = useAuth();
  const loc = useLocation();
  if (loading) return <Loading />;
  if (!session) return <Navigate to="/login" replace state={{ from: loc.pathname + loc.search }} />;
  return (
    <OrgProvider fallback={<NoWorkspace />}>
      <Suspense fallback={<Loading />}>
        <Routes>
          <Route element={<Layout />}>
            <Route index element={<Home />} />
            <Route path="field" element={<Guard perm="orders.create"><FieldSales /></Guard>} />
            <Route path="orders" element={<Guard perm="orders.view_all"><Orders /></Guard>} />
            <Route path="intelligence" element={<Guard perm="intelligence.view"><Intelligence /></Guard>} />
            <Route path="pos" element={<Guard perm="pos.sell"><Pos /></Guard>} />
            <Route path="billing" element={<Guard perm="sales.bill"><Billing /></Guard>} />
            <Route path="invoices" element={<Invoices />} />
            <Route path="customers" element={<Customers />} />
            <Route path="products" element={<Products />} />
            <Route path="inventory" element={<Inventory />} />
            <Route path="purchases" element={<Guard perm="stock.receive"><Purchases /></Guard>} />
            <Route path="collections" element={<Guard perm="collections.manage"><Collections /></Guard>} />
            <Route path="reports"element={<Reports />} />
            <Route path="import" element={<Guard perm="import.run"><ImportWizard /></Guard>} />
            <Route path="health" element={<Guard perm="reports.financial"><Health /></Guard>} />
            <Route path="help" element={<Help />} />
            <Route path="settings" element={<Settings />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
        </Routes>
      </Suspense>
    </OrgProvider>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/reset-password" element={<ResetPasswordPage />} />
        <Route path="/*" element={<Protected />} />
      </Routes>
    </AuthProvider>
  );
}
