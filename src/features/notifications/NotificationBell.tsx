import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth, useOrg } from "@/features/auth/AuthProvider";
import { rpc, supabase } from "@/lib/supabase";

interface Note { id: string; kind: string; title: string; body: string | null; link: string | null; created_at: string }

/**
 * Persisted notification centre. Every minute the server re-evaluates the conditions (expiry, low stock, licences, orders waiting…) and the list is read back
 * through row-level security, so each person sees only what their permissions allow. Updates are by polling — there is no push channel.
 */
export function NotificationBell() {
  const { org } = useOrg();
  const { session } = useAuth();
  const qc = useQueryClient();
  const nav = useNavigate();
  const [open, setOpen] = useState(false);
  const uid = session?.user.id ?? "";
  const data = useQuery({
    queryKey: ["notifications", org.id, uid], refetchInterval: 60_000, refetchOnWindowFocus: true,
    queryFn: async () => {
      await rpc("refresh_notifications", { p_org: org.id });
      const { data: notes, error } = await supabase.from("notifications").select("id,kind,title,body,link,created_at").eq("org_id", org.id).is("resolved_at", null).order("created_at", { ascending: false }).limit(50);
      if (error) throw error;
      const { data: reads } = await supabase.from("notification_reads").select("notification_id").eq("user_id", uid);
      const read = new Set((reads ?? []).map((r: { notification_id: string }) => r.notification_id));
      return (notes as Note[]).map((n) => ({ ...n, read: read.has(n.id) }));
    },
  });
  const mark = useMutation({ mutationFn: (ids: string[] | null) => rpc("mark_notifications_read", { p_org: org.id, p_ids: ids }), onSuccess: () => qc.invalidateQueries({ queryKey: ["notifications"] }) });
  const unread = (data.data ?? []).filter((n) => !n.read).length;
  if (data.isError && !data.data) return null;      // e.g. a retailer or a deployment without the migration: show nothing rather than an error
  return (
    <div className="relative">
      <button aria-label={`Notifications${unread ? `, ${unread} unread` : ""}`} aria-expanded={open} className="relative rounded border border-slate-300 px-2.5 py-1 text-base leading-none" onClick={() => setOpen(!open)}>
        🔔{unread > 0 && <span className="absolute -right-1.5 -top-1.5 min-w-[1.1rem] rounded-full bg-red-600 px-1 text-[10px] font-semibold leading-4 text-white">{unread > 99 ? "99+" : unread}</span>}
      </button>
      {open && (
        <div role="dialog" aria-label="Notifications" className="absolute right-0 z-50 mt-2 w-80 max-w-[90vw] rounded-md border border-slate-200 bg-white shadow-lg">
          <div className="flex items-center justify-between border-b px-3 py-2 text-sm"><b>Notifications</b>
            <button className="text-xs text-brand-700 underline disabled:opacity-40" disabled={!unread || mark.isPending} onClick={() => mark.mutate(null)}>Mark all read</button></div>
          <ul className="max-h-96 divide-y overflow-y-auto text-sm">
            {data.data?.map((n) => (
              <li key={n.id}>
                <button className={`block w-full px-3 py-2 text-left hover:bg-slate-50 ${n.read ? "text-slate-500" : "font-medium"}`}
                  onClick={() => { mark.mutate([n.id]); setOpen(false); if (n.link) nav(n.link); }}>
                  <div>{n.title}</div>{n.body && <div className="text-xs font-normal text-slate-500">{n.body}</div>}
                </button>
              </li>
            ))}
            {data.data?.length === 0 && <li className="px-3 py-4 text-center text-xs text-slate-500">Nothing needs attention.</li>}
          </ul>
        </div>
      )}
    </div>
  );
}
