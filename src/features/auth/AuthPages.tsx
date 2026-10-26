import { useState } from "react";
import { Navigate, useLocation, useNavigate } from "react-router-dom";
import { safeReturnPath } from "@/lib/authRedirect";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useQueryClient } from "@tanstack/react-query";
import { Button, Card, ErrorBox, Field } from "@/components/ui";
import { friendlyError, isConfigured, rpc, supabase } from "@/lib/supabase";
import { INDIAN_STATES, isValidGstin } from "@/lib/gst";
import { useAuth } from "./AuthProvider";

const credSchema = z.object({
  email: z.string().email("Enter a valid email"),
  password: z.string().min(8, "At least 8 characters"),
  fullName: z.string().optional(),
});
type Cred = z.infer<typeof credSchema>;

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-full items-center justify-center bg-gradient-to-br from-brand-50 to-slate-100 p-4">
      <div className="w-full max-w-md">
        <div className="mb-6 text-center">
          <div className="text-2xl font-bold text-brand-900">Javian PharmaDistro</div>
          <div className="text-sm text-slate-600">Pharmaceutical distribution, billing &amp; inventory</div>
        </div>
        {!isConfigured && (
          <div role="alert" className="mb-4 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
            Supabase is not configured. Copy <code>.env.example</code> to <code>.env</code> and set <code>VITE_SUPABASE_URL</code> and{" "}
            <code>VITE_SUPABASE_PUBLISHABLE_KEY</code>. See <code>docs/deployment.md</code>.
          </div>
        )}
        {children}
      </div>
    </div>
  );
}

export function LoginPage() {
  const { session } = useAuth();
  const loc = useLocation() as { state?: { from?: string } };
  const [mode, setMode] = useState<"signin" | "signup" | "forgot">("signin");
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const { register, handleSubmit, formState: { errors, isSubmitting } } = useForm<Cred>({
    resolver: zodResolver(mode === "forgot" ? credSchema.omit({ password: true }) : credSchema) as any,
  });
  if (session) return <Navigate to={safeReturnPath(loc.state?.from)} replace />;

  const onSubmit = async (v: Cred) => {
    setErr(null); setMsg(null);
    try {
      if (mode === "signin") {
        const { error } = await supabase.auth.signInWithPassword({ email: v.email, password: v.password });
        if (error) throw error;
      } else if (mode === "signup") {
        const { data, error } = await supabase.auth.signUp({
          email: v.email, password: v.password,
          options: { data: { full_name: v.fullName }, emailRedirectTo: window.location.origin },
        });
        if (error) throw error;
        if (!data.session) setMsg("Check your email to confirm your account, then sign in.");
      } else {
        const { error } = await supabase.auth.resetPasswordForEmail(v.email, { redirectTo: `${window.location.origin}/reset-password` });
        if (error) throw error;
        setMsg("If that email has an account, a reset link is on its way.");
      }
    } catch (e) { setErr(friendlyError(e)); }
  };

  return (
    <Shell>
      <Card title={mode === "signin" ? "Sign in" : mode === "signup" ? "Create your account" : "Reset password"}>
        <form onSubmit={handleSubmit(onSubmit)} className="flex flex-col gap-3" noValidate>
          {mode === "signup" && <Field label="Full name"><input {...register("fullName")} autoComplete="name" /></Field>}
          <Field label="Email" error={errors.email?.message}><input type="email" autoComplete="email" autoFocus {...register("email")} /></Field>
          {mode !== "forgot" && (
            <Field label="Password" error={errors.password?.message}>
              <input type="password" autoComplete={mode === "signin" ? "current-password" : "new-password"} {...register("password")} />
            </Field>
          )}
          {err && <ErrorBox error={err} />}
          {msg && <p role="status" className="rounded-md bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{msg}</p>}
          <Button type="submit" disabled={isSubmitting || !isConfigured}>
            {mode === "signin" ? "Sign in" : mode === "signup" ? "Create account" : "Send reset link"}
          </Button>
        </form>
        <div className="mt-3 flex justify-between text-sm text-brand-700">
          {mode !== "signin" && <button className="underline" onClick={() => setMode("signin")}>Back to sign in</button>}
          {mode === "signin" && <button className="underline" onClick={() => setMode("signup")}>Create account</button>}
          {mode === "signin" && <button className="underline" onClick={() => setMode("forgot")}>Forgot password?</button>}
        </div>
      </Card>
    </Shell>
  );
}

export function ResetPasswordPage() {
  const nav = useNavigate();
  const [err, setErr] = useState<string | null>(null);
  const { register, handleSubmit, formState: { errors, isSubmitting } } = useForm<{ password: string }>({
    resolver: zodResolver(z.object({ password: z.string().min(8, "At least 8 characters") })) as any,
  });
  return (
    <Shell>
      <Card title="Choose a new password">
        <form className="flex flex-col gap-3" onSubmit={handleSubmit(async ({ password }) => {
          const { error } = await supabase.auth.updateUser({ password });
          if (error) setErr(friendlyError(error)); else nav("/", { replace: true });
        })}>
          <Field label="New password" error={errors.password?.message}><input type="password" autoComplete="new-password" autoFocus {...register("password")} /></Field>
          {err && <ErrorBox error={err} />}
          <Button type="submit" disabled={isSubmitting}>Update password</Button>
        </form>
      </Card>
    </Shell>
  );
}

const orgSchema = z.object({
  name: z.string().min(2, "Enter the business name"),
  state_code: z.string().regex(/^\d{2}$/, "Choose a state"),
  gstin: z.string().optional().refine((v) => !v || isValidGstin(v), "GSTIN is not valid"),
  drug_license_no: z.string().optional(),
  branch_name: z.string().min(1),
  branch_code: z.string().regex(/^[A-Za-z0-9]{1,4}$/, "1–4 letters/digits"),
  business_type: z.enum(["distributor", "pharmacy", "both"]),
});
type OrgForm = z.infer<typeof orgSchema>;

/** A retailer enters the invite code their distributor gave them to get access to their own account view. */
function RedeemInvite() {
  const qc = useQueryClient();
  const [code, setCode] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <form className="mb-4 rounded-md border border-brand-100 bg-brand-50 p-3" onSubmit={async (e) => {
      e.preventDefault(); setErr(null); setBusy(true);
      try { await rpc("redeem_portal_invite", { p_code: code }); await qc.invalidateQueries({ queryKey: ["portal-me"] }); }
      catch (x) { setErr(friendlyError(x)); } finally { setBusy(false); }
    }}>
      <div className="mb-1 text-sm font-medium text-brand-900">Are you a retailer of a distributor?</div>
      <p className="mb-2 text-xs text-slate-600">Enter the invite code they gave you to see your invoices, balance and statement.</p>
      <div className="flex gap-2">
        <input className="flex-1 uppercase" placeholder="JV-XXXXX-XXXXX" aria-label="Invite code" value={code} onChange={(e) => setCode(e.target.value)} autoComplete="off" />
        <Button type="submit" disabled={code.trim().length < 8 || busy}>Join</Button>
      </div>
      {err && <p role="alert" className="mt-2 text-xs text-red-700">{err}</p>}
    </form>
  );
}

/** First-run: a signed-in user with no organization creates one and becomes its owner. */
export function OnboardingPage() {
  const qc = useQueryClient();
  const { signOut } = useAuth();
  const [err, setErr] = useState<string | null>(null);
  const { register, handleSubmit, formState: { errors, isSubmitting } } = useForm<OrgForm>({
    resolver: zodResolver(orgSchema) as any, defaultValues: { state_code: "24", branch_name: "Main Branch", branch_code: "MAIN", business_type: "distributor" },
  });
  return (
    <Shell>
      <Card title="Welcome" actions={<button className="text-xs underline" onClick={signOut}>Sign out</button>}>
        <RedeemInvite />
        <div className="mb-3 text-sm font-medium">Or set up your own pharmacy / distributor business</div>
        <form className="flex flex-col gap-3" onSubmit={handleSubmit(async (v) => {
          setErr(null);
          try {
            await rpc("create_organization", {
              p_name: v.name, p_state_code: v.state_code, p_gstin: v.gstin || null, p_drug_license_no: v.drug_license_no || null,
              p_branch_name: v.branch_name, p_branch_code: v.branch_code.toUpperCase(), p_business_type: v.business_type,
            });
            await qc.invalidateQueries({ queryKey: ["memberships"] });
          } catch (e) { setErr(friendlyError(e)); }
        })}>
          <Field label="What kind of business is this?" hint="Decides which billing screens you get. You can't change this later without support.">
            <select {...register("business_type")}>
              <option value="distributor">Distributor / wholesaler (bills retailers on credit)</option>
              <option value="pharmacy">Retail pharmacy (counter sales to patients)</option>
              <option value="both">Both wholesale and retail</option>
            </select>
          </Field>
          <Field label="Business name" error={errors.name?.message}><input autoFocus {...register("name")} /></Field>
          <Field label="State" error={errors.state_code?.message} hint="Decides CGST/SGST vs IGST on every invoice.">
            <select {...register("state_code")}>{Object.entries(INDIAN_STATES).map(([c, n]) => <option key={c} value={c}>{c} — {n}</option>)}</select>
          </Field>
          <Field label="GSTIN (optional)" error={errors.gstin?.message}><input className="uppercase" {...register("gstin")} /></Field>
          <Field label="Drug licence no. (optional)"><input {...register("drug_license_no")} /></Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="First branch"><input {...register("branch_name")} /></Field>
            <Field label="Branch code" error={errors.branch_code?.message} hint="Used in invoice numbers"><input className="uppercase" {...register("branch_code")} /></Field>
          </div>
          {err && <ErrorBox error={err} />}
          <Button type="submit" disabled={isSubmitting}>Create business</Button>
          <p className="text-xs text-slate-500">Ask your administrator to add you instead if your business already uses Javian PharmaDistro.</p>
        </form>
      </Card>
    </Shell>
  );
}
