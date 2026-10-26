import type { FefoPiece } from "@/types/db";

export interface Piece { batchId: string; batchNo: string; expiry: string; mrp: string; ptr: string; billed: number; free: number }

/**
 * Splits a FEFO allocation into billed vs free units exactly as finalize_invoice does:
 * billed units consume the earliest-expiry batches first, free units follow.
 */
export function splitPieces(alloc: Pick<FefoPiece, "batch_id" | "batch_no" | "expiry_date" | "mrp" | "ptr" | "alloc_qty">[], qty: number): Piece[] {
  let billedLeft = qty;
  return alloc.map((a) => {
    const billed = Math.min(a.alloc_qty, billedLeft);
    billedLeft -= billed;
    return { batchId: a.batch_id, batchNo: a.batch_no, expiry: a.expiry_date, mrp: String(a.mrp), ptr: String(a.ptr), billed, free: a.alloc_qty - billed };
  });
}

export const shortfallOf = (alloc: { shortfall?: number }[], requested: number): number =>
  alloc.length ? alloc[0].shortfall ?? 0 : requested;

export function expiryTone(expiry: string, today = new Date()): "red" | "amber" | "green" {
  const days = Math.floor((new Date(expiry + "T00:00:00Z").getTime() - Date.UTC(today.getFullYear(), today.getMonth(), today.getDate())) / 86400000);
  return days < 0 ? "red" : days <= 90 ? "amber" : "green";
}
