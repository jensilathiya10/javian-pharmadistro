import { useQuery } from "@tanstack/react-query";
import { Loading } from "@/components/ui";
import { OnboardingPage } from "@/features/auth/AuthPages";
import { rpc } from "@/lib/supabase";
import PortalApp, { type PortalLink } from "./PortalApp";

/**
 * Shown to a signed-in user who is not staff of any business.
 * If they are a retailer with portal access they get the portal; otherwise they can enter an invite code or create a business.
 */
export function NoWorkspace() {
  const me = useQuery({ queryKey: ["portal-me"], queryFn: () => rpc<PortalLink[]>("portal_me") });
  if (me.isLoading) return <Loading />;
  if (me.data && me.data.length > 0) return <PortalApp links={me.data} />;
  return <OnboardingPage />;
}
