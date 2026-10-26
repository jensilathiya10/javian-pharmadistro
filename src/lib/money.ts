import Decimal from "decimal.js";

// Away-from-zero on ties, matching PostgreSQL NUMERIC round(). Money is never a JS float.
const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });
export type Money = Decimal;
export type MoneyInput = string | number | Decimal;

export const money = (v: MoneyInput): Decimal => new D(v);
export const round2 = (v: MoneyInput): Decimal => new D(v).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
export const round0 = (v: MoneyInput): Decimal => new D(v).toDecimalPlaces(0, Decimal.ROUND_HALF_UP);
export const sum = (vs: MoneyInput[]): Decimal => vs.reduce<Decimal>((a, v) => a.plus(v), new D(0));

/** "1,23,456.50" Indian digit grouping, always 2 decimals. */
export function formatINR(v: MoneyInput, withSymbol = true): string {
  const d = round2(v);
  const [int, frac = "00"] = d.abs().toFixed(2).split(".");
  const last3 = int.slice(-3);
  const rest = int.slice(0, -3);
  const grouped = rest ? rest.replace(/\B(?=(\d{2})+(?!\d))/g, ",") + "," + last3 : last3;
  return `${d.isNegative() && !d.isZero() ? "-" : ""}${withSymbol ? "₹" : ""}${grouped}.${frac.padEnd(2, "0")}`;
}
