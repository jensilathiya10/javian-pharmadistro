import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { useOrg } from "@/features/auth/AuthProvider";
import { Card, ErrorBox, Loading } from "@/components/ui";
import { rpc } from "@/lib/supabase";

interface Step { n: number; key: string; label: string; done: boolean; link: string }

/** Live checklist for getting a new business ready. Each tick is read from the real data, not typed in. */
export function SetupChecklist() {
  const { org } = useOrg();
  const q = useQuery({ queryKey: ["onboarding", org.id], queryFn: () => rpc<Step[]>("onboarding_status", { p_org: org.id }) });
  const done = q.data?.filter((s) => s.done).length ?? 0;
  return (
    <div className="space-y-4">
      <Card title={`Setup checklist${q.data ? ` — ${done} of ${q.data.length}` : ""}`}>
        {q.isLoading ? <Loading /> : q.error ? <ErrorBox error={q.error} /> : (
          <ol className="divide-y text-sm">
            {q.data?.map((s) => (
              <li key={s.key} className="flex items-center gap-3 py-2">
                <span aria-hidden>{s.done ? "✅" : "⬜"}</span><span className={s.done ? "text-slate-500" : ""}>{s.label}</span>
                {!s.done && <Link className="ml-auto text-xs text-brand-700 underline" to={s.link}>Open</Link>}
              </li>
            ))}
          </ol>
        )}
      </Card>
      <Card title="Not tracked automatically">
        <ul className="list-disc space-y-1 pl-5 text-sm text-slate-700">
          <li>Invoice numbering policy agreed with your CA (see <code>docs/ca-legal-checklist.md</code>)</li>
          <li>A backup restored successfully at least once (see <code>docs/backup-runbook.md</code>)</li>
          <li>Terms of service and privacy policy reviewed by counsel</li>
          <li>Opening stock and balances reconciled against the old system by your accountant</li>
        </ul>
      </Card>
    </div>
  );
}
