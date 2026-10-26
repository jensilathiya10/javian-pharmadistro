/** Where a person should land right after signing in, by what they actually do. Dashboard-type roles return null (they stay on "/"). Menu access is still permission-filtered. */
export function landingFor(role: string, businessType: string | null | undefined, has: (perm: string) => boolean): string | null {
  const retail = businessType === "pharmacy";
  switch (role) {
    case "salesman": return "/field";
    case "billing": return retail && has("pos.sell") ? "/pos" : has("sales.bill") ? "/billing" : has("pos.sell") ? "/pos" : null;
    case "inventory": return has("stock.receive") || has("stock.adjust") ? "/inventory" : null;
    case "accounts": return has("collections.manage") ? "/collections" : has("ledger.view") ? "/customers" : null;
    default: return null;
  }
}
