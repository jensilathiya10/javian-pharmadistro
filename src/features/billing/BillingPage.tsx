import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { useAuth, useOrg } from "@/features/auth/AuthProvider";
import { clearDraft, loadDraft, saveDraft, type BillDraft } from "@/lib/localDraft";
import { Badge, Button, Card, ErrorBox, Modal } from "@/components/ui";
import { must, newIdempotencyKey, rpc, supabase, friendlyError } from "@/lib/supabase";
import { calcInvoice, calcLine, schemeFreeQty, supplyType, type LineResult } from "@/lib/gst";
import { formatINR, money } from "@/lib/money";
import { expiryTone, shortfallOf, splitPieces, type Piece } from "@/lib/fefo";
import { BATCH_COLS } from "@/lib/columns";
import { ORDER_DRAFT_KEY } from "@/features/orders/OrdersPage";
import { downloadBlob, printBlob } from "@/lib/invoicePdf";
import { shareOnWhatsApp, storeInvoicePdf } from "@/features/invoices/invoiceService";
import type { Batch, Customer, FefoPiece, ProductHit, TradeScheme } from "@/types/db";

interface Line {
  id: string; product: ProductHit; qty: number; free: number; disc: number; batchId: string | null;
  alloc: FefoPiece[]; pieces: Piece[]; shortfall: number; error?: string;
  entered?: { pack: string; n: number };   // typed in packs (e.g. 2 boxes): sent to the server as packs so IT converts to units with the stored factor
}
interface Saved { id: string; invoice_no: string; grand_total: number; duplicate: boolean; credit_warning?: boolean; credit_notice?: "EXCEEDED" | "NOT_SET" | null }

const safeLike = (s: string) => s.replace(/[,()%*\\]/g, " ").trim();
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const uid = () => Math.random().toString(36).slice(2);

/** Generic keyboard-driven dropdown list. */
function useListNav(count: number, onPick: (i: number) => void, onEsc: () => void) {
  const [active, setActive] = useState(0);
  useEffect(() => setActive(0), [count]);
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => Math.min(a + 1, count - 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
    else if (e.key === "Enter" && count > 0) { e.preventDefault(); onPick(active); }
    else if (e.key === "Escape") { e.stopPropagation(); onEsc(); }
  };
  return { active, onKeyDown };
}

function RetailerPicker({ value, onChange, inputRef, onDone }: {
  value: Customer | null; onChange: (c: Customer | null) => void; inputRef: React.RefObject<HTMLInputElement | null>; onDone: () => void;
}) {
  const { org } = useOrg();
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const results = useQuery({
    queryKey: ["retailer-search", org.id, q],
    enabled: open && q.trim().length > 0,
    placeholderData: (p) => p,
    queryFn: async () => {
      const s = safeLike(q);
      return must(await supabase.from("customers").select("*").eq("org_id", org.id).eq("is_active", true).eq("is_walkin", false)
        .or(`name.ilike.%${s}%,phone.ilike.%${s}%`).order("name").limit(8)) as Customer[];
    },
  });
  const list = results.data ?? [];
  const pick = (i: number) => { onChange(list[i]); setOpen(false); setQ(""); onDone(); };
  const nav = useListNav(open ? list.length : 0, pick, () => setOpen(false));
  if (value) {
    return (
      <div className="flex items-center gap-2">
        <div><div className="font-semibold">{value.name}</div><div className="text-xs text-slate-500">{value.phone} · {value.gstin ?? "Unregistered"}</div></div>
        <Button variant="ghost" className="ml-2" onClick={() => { onChange(null); setTimeout(() => inputRef.current?.focus(), 0); }}>Change <kbd>F2</kbd></Button>
      </div>
    );
  }
  return (
    <div className="relative w-80">
      <input ref={inputRef} className="w-full" placeholder="Retailer name or phone  (F2)" value={q} aria-label="Retailer search"
        onChange={(e) => { setQ(e.target.value); setOpen(true); }} onKeyDown={nav.onKeyDown} onBlur={() => setTimeout(() => setOpen(false), 150)} />
      {open && list.length > 0 && (
        <ul role="listbox" className="absolute z-20 mt-1 max-h-72 w-full overflow-auto rounded-md border bg-white shadow-lg">
          {list.map((c, i) => (
            <li key={c.id} role="option" aria-selected={i === nav.active} onMouseDown={() => pick(i)}
              className={clsx("cursor-pointer px-3 py-1.5 text-sm", i === nav.active && "bg-brand-50")}>
              {c.name} <span className="text-xs text-slate-500">{c.phone}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function MedicinePicker({ onPick, inputRef }: { onPick: (p: ProductHit) => void; inputRef: React.RefObject<HTMLInputElement | null> }) {
  const { org, branch } = useOrg();
  const [q, setQ] = useState("");
  const [debounced, setDebounced] = useState("");
  const [open, setOpen] = useState(false);
  useEffect(() => { const t = setTimeout(() => setDebounced(q.trim()), 120); return () => clearTimeout(t); }, [q]);
  const results = useQuery({
    queryKey: ["med-search", org.id, branch.id, debounced],
    enabled: debounced.length > 0,
    placeholderData: (p) => p,
    queryFn: () => rpc<ProductHit[]>("search_products", { p_org: org.id, p_branch: branch.id, p_q: debounced, p_limit: 10 }),
  });
  const list = results.data ?? [];
  const pick = (i: number) => { onPick(list[i]); setQ(""); setOpen(false); };
  const nav = useListNav(open ? list.length : 0, pick, () => setOpen(false));
  return (
    <div className="relative min-w-72 flex-1">
      <input ref={inputRef} className="w-full" placeholder="Medicine, composition, alias or barcode  (F3)" aria-label="Medicine search" value={q}
        onChange={(e) => { setQ(e.target.value); setOpen(true); }} onKeyDown={nav.onKeyDown} onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 150)} />
      {open && list.length > 0 && (
        <ul role="listbox" className="absolute z-20 mt-1 max-h-80 w-[36rem] overflow-auto rounded-md border bg-white shadow-lg">
          {list.map((p, i) => (
            <li key={p.product_id} role="option" aria-selected={i === nav.active} onMouseDown={() => pick(i)}
              className={clsx("flex cursor-pointer items-center justify-between gap-3 px-3 py-1.5 text-sm", i === nav.active && "bg-brand-50", p.available_qty <= 0 && "opacity-50")}>
              <span><b>{p.brand_name}</b> {p.strength} <span className="text-xs text-slate-500">{p.pack_size} · {p.composition ?? p.generic_name ?? ""}</span></span>
              <span className="whitespace-nowrap text-xs">
                {p.available_qty > 0 ? <Badge tone="green">{p.available_qty} in stock</Badge> : <Badge tone="red">no stock</Badge>}
                {p.nearest_expiry && <span className="ml-2 text-slate-500">exp {p.nearest_expiry.slice(0, 7)}</span>}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export default function BillingPage() {
  const { org, branch, has } = useOrg();
  const qc = useQueryClient();
  const retailerRef = useRef<HTMLInputElement>(null);
  const medRef = useRef<HTMLInputElement>(null);
  const qtyRef = useRef<HTMLInputElement>(null);
  const freeRef = useRef<HTMLInputElement>(null);

  const [customer, setCustomer] = useState<Customer | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [entry, setEntry] = useState<{ product: ProductHit | null; qty: string; free: string; disc: string }>({ product: null, qty: "", free: "", disc: "" });
  const [entryError, setEntryError] = useState<string | null>(null);
  const [schemeOpen, setSchemeOpen] = useState(false);
  const [batchLine, setBatchLine] = useState<Line | null>(null);
  const [override, setOverride] = useState(false);
  const [entryPack, setEntryPack] = useState("");
  const [overrideReason, setOverrideReason] = useState("");
  const [notes, setNotes] = useState("");
  const startedAt = useRef<number | null>(null);        // first item added → saved, measured on this device only
  const [saved, setSaved] = useState<Saved | null>(null);
  const [idemKey, setIdemKey] = useState(newIdempotencyKey);
  const [shareMsg, setShareMsg] = useState<string | null>(null);
  const versions = useRef<Record<string, number>>({});
  const [linkedOrder, setLinkedOrder] = useState<{ orderId: string; orderNo: string } | null>(null);
  const [msgOrder, setMsgOrder] = useState<string | null>(null);

  // ---------------------------------------------------------------- data
  const balance = useQuery({
    queryKey: ["balance", customer?.id],
    enabled: !!customer,
    queryFn: async () => money(await rpc<number | string>("customer_balance", { p_customer: customer!.id })).toString(),
  });
  const schemes = useQuery({
    queryKey: ["schemes", org.id],
    queryFn: async () => must(await supabase.from("trade_schemes").select("*").eq("org_id", org.id).eq("is_active", true)) as TradeScheme[],
  });

  const supply = supplyType(branch.state_code, customer?.state_code);

  const calc = useMemo(() => {
    const results: LineResult[] = [];
    const byRate = new Map<string, { taxable: ReturnType<typeof money>; cgst: ReturnType<typeof money>; sgst: ReturnType<typeof money>; igst: ReturnType<typeof money> }>();
    for (const l of lines) {
      for (const p of l.pieces) {
        const r = calcLine({ qty: p.billed, freeQty: p.free, ptr: p.ptr, discountPct: l.disc, gstRate: l.product.gst_rate }, supply);
        results.push(r);
        const k = String(Number(l.product.gst_rate));
        const g = byRate.get(k) ?? { taxable: money(0), cgst: money(0), sgst: money(0), igst: money(0) };
        byRate.set(k, { taxable: g.taxable.plus(r.taxable), cgst: g.cgst.plus(r.cgst), sgst: g.sgst.plus(r.sgst), igst: g.igst.plus(r.igst) });
      }
    }
    return { totals: calcInvoice(results), byRate: [...byRate.entries()].sort((a, b) => Number(a[0]) - Number(b[0])) };
  }, [lines, supply]);
  const lineTotal = (l: Line) => l.pieces.reduce((a, p) => a.plus(calcLine({ qty: p.billed, ptr: p.ptr, discountPct: l.disc, gstRate: l.product.gst_rate }, supply).total), money(0));

  const grand = money(calc.totals.grandTotal);
  const creditStatus = useQuery({
    queryKey: ["credit-status", customer?.id], enabled: !!customer, staleTime: 5_000,
    queryFn: () => rpc<{ policy: string; limit: number | null; outstanding: number; available: number | null; overdue_amount: number; overdue_days: number; hold: boolean; hold_reason: string | null; would_block: string[]; registration: string; licence_expiry: string | null; licence_exception_until: string | null }>("customer_credit_status", { p_customer: customer!.id }),
  });
  const cs = creditStatus.data;
  const blocks = cs?.would_block ?? [];
  const limit = money(customer?.credit_limit ?? 0);
  const projected = money(balance.data ?? 0).plus(grand);
  const overLimit = !!customer && customer.credit_policy === "limited" && limit.gt(0) && projected.gt(limit);

  // ---------------------------------------------------------------- line management
  const fetchAlloc = useCallback(async (productId: string, total: number, batchId: string | null) => {
    const rows = await rpc<FefoPiece[]>("fefo_suggest", { p_branch: branch.id, p_product: productId, p_qty: total, p_batch: batchId });
    return { rows, shortfall: shortfallOf(rows, total) };
  }, [branch.id]);

  const refreshLine = useCallback(async (id: string, patch: Partial<Pick<Line, "qty" | "free" | "disc" | "batchId">>) => {
    const ver = (versions.current[id] = (versions.current[id] ?? 0) + 1);
    let current: Line | undefined;
    setLines((ls) => ls.map((l) => (l.id === id ? (current = { ...l, ...patch, ...(patch.qty !== undefined ? { entered: undefined } : {}) }) : l)));
    if (!current) return;
    const total = current.qty + current.free;
    if (total <= 0) { setLines((ls) => ls.map((l) => (l.id === id ? { ...l, alloc: [], pieces: [], shortfall: 0, error: "Quantity required" } : l))); return; }
    try {
      const { rows, shortfall } = await fetchAlloc(current.product.product_id, total, current.batchId);
      if (versions.current[id] !== ver) return; // a newer edit superseded this response
      setLines((ls) => ls.map((l) => (l.id === id ? { ...l, alloc: rows, pieces: splitPieces(rows, l.qty), shortfall, error: shortfall > 0 ? `Short by ${shortfall}` : undefined } : l)));
    } catch (e) {
      setLines((ls) => ls.map((l) => (l.id === id ? { ...l, error: friendlyError(e) } : l)));
    }
  }, [fetchAlloc]);

  const packs = useQuery({
    queryKey: ["packs", entry.product?.product_id], enabled: !!entry.product,
    queryFn: async () => must(await supabase.from("product_packs").select("pack_name,units_per_pack").eq("product_id", entry.product!.product_id).eq("is_active", true).order("units_per_pack")) as { pack_name: string; units_per_pack: number }[],
  });
  const addEntry = async () => {
    setEntryError(null);
    const p = entry.product;
    const packDef = entryPack ? packs.data?.find((x) => x.pack_name === entryPack) : undefined;
    if (entryPack && !packDef) { setEntryError("That pack is no longer defined for this medicine"); return; }
    const typed = parseInt(entry.qty, 10);
    const qty = packDef ? typed * packDef.units_per_pack : typed, free = parseInt(entry.free || "0", 10), disc = Number(entry.disc || "0");
    if (!p) { setEntryError("Pick a medicine first (F3)"); medRef.current?.focus(); return; }
    if (!Number.isInteger(qty) || qty < 1) { setEntryError("Enter a quantity of 1 or more"); qtyRef.current?.focus(); return; }
    if (!Number.isInteger(free) || free < 0 || !(disc >= 0 && disc <= 100)) { setEntryError("Free qty must be ≥ 0 and discount 0–100%"); return; }
    try {
      const { rows, shortfall } = await fetchAlloc(p.product_id, qty + free, null);
      if (shortfall > 0) { setEntryError(`Only ${qty + free - shortfall} unexpired units available for ${p.brand_name}`); qtyRef.current?.select(); return; }
      setLines((ls) => [...ls, { id: uid(), product: p, qty, free, disc, batchId: null, alloc: rows, pieces: splitPieces(rows, qty), shortfall: 0, ...(packDef ? { entered: { pack: packDef.pack_name, n: typed } } : {}) }]);
      setEntry({ product: null, qty: "", free: "", disc: "" }); setEntryPack("");
      setTimeout(() => medRef.current?.focus(), 0);
    } catch (e) { setEntryError(friendlyError(e)); }
  };

  const applyScheme = (s: TradeScheme) => {
    setSchemeOpen(false);
    if (entry.product) {
      const free = schemeFreeQty(parseInt(entry.qty || "0", 10), s.buy_qty, s.free_qty);
      setEntry((e) => ({ ...e, free: String(free) }));
      setTimeout(() => qtyRef.current?.focus(), 0);
    } else if (lines.length) {
      const l = lines[lines.length - 1];
      refreshLine(l.id, { free: schemeFreeQty(l.qty, s.buy_qty, s.free_qty) });
    }
  };
  const applicableSchemes = (schemes.data ?? []).filter((s) => {
    const pid = entry.product?.product_id ?? lines[lines.length - 1]?.product.product_id;
    return !s.product_id || s.product_id === pid;
  });

  // ---------------------------------------------------------------- save
  const save = useMutation({
    mutationFn: async () => rpc<Saved>("finalize_invoice", {
      p_branch_id: branch.id, p_customer_id: customer!.id, p_idempotency_key: idemKey, p_invoice_date: today(),
      p_override_credit: override, p_notes: notes || null, p_override_reason: override ? overrideReason : null,
      p_order_id: linkedOrder?.orderId ?? null,
      p_lines: lines.map((l) => ({ product_id: l.product.product_id, ...(l.entered && !l.free ? { pack: l.entered.pack, pack_qty: String(l.entered.n) } : { qty: l.qty, free_qty: l.free }), discount_pct: l.disc, ...(l.batchId ? { batch_id: l.batchId } : {}) })),
    }),
    onError: (e) => { logEvent("billing_error", false, null, e, idemKey); },
    onSuccess: async (r) => {
      logEvent("billing_time", true, startedAt.current ? Math.round(performance.now() - startedAt.current) : null, null, idemKey);
      setSaved(r);
      qc.invalidateQueries({ queryKey: ["balance"] }); qc.invalidateQueries({ queryKey: ["dashboard"] }); qc.invalidateQueries({ queryKey: ["invoices"] });
      if (linkedOrder) { qc.invalidateQueries({ queryKey: ["orders-inbox"] }); setLinkedOrder(null); }      // the server already closed the order inside the invoice transaction
    },
  });

  const canSave = !!customer && lines.length > 0 && lines.every((l) => !l.shortfall && !l.error) && !save.isPending && !saved;
  const trySave = useCallback(() => {
    if (!canSave) return;
    save.mutate();
  }, [canSave, save]);

  const reset = () => {
    startedAt.current = null;
    setCustomer(null); setLines([]); setSaved(null); setOverride(false); setOverrideReason(""); setNotes(""); setShareMsg(null); setLinkedOrder(null); setMsgOrder(null);
    setEntry({ product: null, qty: "", free: "", disc: "" }); setEntryError(null); setIdemKey(newIdempotencyKey()); save.reset();
    setTimeout(() => retailerRef.current?.focus(), 0);
  };

  // ---------------------------------------------------------------- shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "F2") { e.preventDefault(); if (customer) setCustomer(null); setTimeout(() => retailerRef.current?.focus(), 0); }
      else if (e.key === "F3") { e.preventDefault(); medRef.current?.focus(); }
      else if (e.key === "F8") { e.preventDefault(); setSchemeOpen(true); }
      else if (e.key === "F10" || (e.key === "Enter" && (e.ctrlKey || e.metaKey))) { e.preventDefault(); trySave(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [trySave, customer]);
  useEffect(() => { retailerRef.current?.focus(); }, []);

  // Pre-fill from an approved customer order (handed over by the Orders page). Stock, price and credit are all re-checked by the server on save.
  useEffect(() => {
    const raw = sessionStorage.getItem(ORDER_DRAFT_KEY);
    if (!raw) return;
    sessionStorage.removeItem(ORDER_DRAFT_KEY);
    (async () => {
      try {
        const d = JSON.parse(raw) as { orderId: string; orderNo: string; customerId: string; lines: { productId: string; name: string; qty: number }[] };
        const cust = must(await supabase.from("customers").select("*").eq("id", d.customerId).single()) as Customer;
        const built: Line[] = [];
        for (const l of d.lines) {
          const hits = await rpc<ProductHit[]>("search_products", { p_org: org.id, p_branch: branch.id, p_q: l.name.split(" ")[0], p_limit: 30 });
          const p = hits.find((h) => h.product_id === l.productId);
          if (!p) continue;
          const alloc = await rpc<FefoPiece[]>("fefo_suggest", { p_branch: branch.id, p_product: l.productId, p_qty: l.qty, p_batch: null });
          const sf = shortfallOf(alloc, l.qty);
          built.push({ id: uid(), product: p, qty: l.qty, free: 0, disc: 0, batchId: null, alloc, pieces: splitPieces(alloc, l.qty), shortfall: sf, error: sf > 0 ? `Short by ${sf} — only ${l.qty - sf} available` : undefined });
        }
        setCustomer(cust); setLines(built); setLinkedOrder({ orderId: d.orderId, orderNo: d.orderNo });
      } catch (e) { setEntryError(`Could not load the order: ${friendlyError(e)}`); }
    })();
  }, [org.id, branch.id]);

  useEffect(() => { if (lines.length > 0 && startedAt.current === null) startedAt.current = performance.now(); if (lines.length === 0) startedAt.current = null; }, [lines.length]);
  const logEvent = (kind: "billing_time" | "billing_error", ok: boolean, ms: number | null, err: unknown, corr: string) => {
    const code = err ? (String((err as { message?: string })?.message ?? err).match(/[A-Z][A-Z_]{4,}/)?.[0] ?? "ERROR") : null;
    void supabase.rpc("log_app_event", { p_org: org.id, p_kind: kind, p_ok: ok, p_duration_ms: ms, p_code: code, p_correlation: corr }).then(() => undefined, () => undefined);
  };

  // Local draft: survives refresh / lost connection. Holds only customer + product ids + quantities; resuming re-checks everything on the server.
  const { session } = useAuth();
  const uidKey = session?.user.id ?? "";
  const [pending, setPending] = useState<BillDraft | null>(() => (uidKey ? loadDraft(uidKey, branch.id) : null));
  useEffect(() => {
    if (!uidKey || saved) return;
    if (!customer || lines.length === 0) return;
    saveDraft(uidKey, branch.id, { customerId: customer.id, customerName: customer.name, notes, lines: lines.map((l) => ({ productId: l.product.product_id, name: l.product.brand_name, qty: l.qty, free: l.free, disc: l.disc, batchId: l.batchId })) });
    setPending(null);
  }, [uidKey, branch.id, customer, lines, notes, saved]);
  useEffect(() => { if (saved && uidKey) clearDraft(uidKey, branch.id); }, [saved, uidKey, branch.id]);
  const resumeDraft = async () => {
    if (!pending) return;
    const d = pending; setPending(null); setEntryError(null);
    try {
      const cust = must(await supabase.from("customers").select("*").eq("id", d.customerId).single()) as Customer;
      const built: Line[] = []; const dropped: string[] = [];
      for (const l of d.lines) {
        const hits = await rpc<ProductHit[]>("search_products", { p_org: org.id, p_branch: branch.id, p_q: l.name.split(" ")[0], p_limit: 30 });
        const p = hits.find((h) => h.product_id === l.productId);
        if (!p) { dropped.push(l.name); continue; }
        const alloc = await rpc<FefoPiece[]>("fefo_suggest", { p_branch: branch.id, p_product: l.productId, p_qty: l.qty + l.free, p_batch: l.batchId });
        const sf = shortfallOf(alloc, l.qty + l.free);
        built.push({ id: uid(), product: p, qty: l.qty, free: l.free, disc: l.disc, batchId: l.batchId, alloc, pieces: splitPieces(alloc, l.qty), shortfall: sf, error: sf > 0 ? `Short by ${sf} — stock changed since this draft` : undefined });
      }
      setCustomer(cust); setLines(built); setNotes(d.notes);
      if (dropped.length) setEntryError(`No longer available and removed: ${dropped.join(", ")}`);
    } catch (e) { setEntryError(`Could not restore the draft: ${friendlyError(e)}`); }
  };

  const actions = useMutation({
    mutationFn: async (kind: "print" | "download" | "whatsapp") => {
      setShareMsg(null);
      if (kind === "whatsapp") { await shareOnWhatsApp(saved!.id); setShareMsg("WhatsApp opened with a prefilled message. Press send there — nothing is sent automatically."); return; }
      const { blob, bundle } = await storeInvoicePdf(saved!.id);
      if (kind === "print") printBlob(blob); else downloadBlob(blob, `${bundle.invoice.invoice_no.replace(/\//g, "-")}.pdf`);
    },
  });

  // ---------------------------------------------------------------- render
  if (saved) {
    return (
      <div className="mx-auto max-w-xl">
        <Card title="Invoice saved">
          <div className="space-y-3">
            <p className="text-lg"><b>{saved.invoice_no}</b> · {formatINR(saved.grand_total)}</p>
            {saved.duplicate && <p className="rounded bg-amber-50 p-2 text-sm text-amber-800">This submission matched an invoice already saved — no duplicate was created and stock was deducted once.</p>}
            {saved.credit_warning && <p className="rounded bg-amber-50 p-2 text-sm text-amber-800">{saved.credit_notice === "NOT_SET" ? "No credit limit is set for this retailer." : "Credit limit was exceeded"}{override ? " (override recorded in the audit log)" : ""}.</p>}
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => actions.mutate("print")} disabled={actions.isPending}>Print PDF</Button>
              <Button variant="secondary" onClick={() => actions.mutate("download")} disabled={actions.isPending}>Download PDF</Button>
              <Button variant="secondary" onClick={() => actions.mutate("whatsapp")} disabled={actions.isPending}>Share on WhatsApp</Button>
              <Button variant="ghost" onClick={reset} autoFocus>New invoice</Button>
            </div>
            {actions.isPending && <p className="text-sm text-slate-500">Preparing PDF…</p>}
            {actions.error && <ErrorBox error={actions.error} />}
            {shareMsg && <p role="status" className="text-sm text-emerald-700">{shareMsg}</p>}
            <p className="text-xs text-slate-500">WhatsApp sharing opens a prefilled message containing a link that expires in 24 hours. You must press send; the PDF is not attached.</p>
          </div>
        </Card>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col gap-3">
      <Card className="shrink-0">
        <div className="flex flex-wrap items-center gap-6">
          <RetailerPicker value={customer} onChange={setCustomer} inputRef={retailerRef} onDone={() => setTimeout(() => medRef.current?.focus(), 0)} />
          {customer && (
            <div className="flex flex-wrap items-center gap-4 text-sm">
              <div>Outstanding: <b className="tabular-nums">{balance.isLoading ? "…" : formatINR(balance.data ?? 0)}</b></div>
              <div>Credit limit: <b className="tabular-nums">{customer.credit_policy === "unlimited" ? "unlimited" : customer.credit_policy === "limited" ? formatINR(limit) : "not set"}</b></div>
              <div>Terms: {customer.credit_days} days</div>
              <Badge tone={supply === "intra" ? "blue" : "amber"}>{supply === "intra" ? "CGST + SGST" : "IGST (inter-state)"}</Badge>
            </div>
          )}
          <div className="ml-auto text-sm text-slate-500">{today().split("-").reverse().join("/")} · {branch.name}</div>
        </div>
        {lines.some((l) => l.free > 0) && !org.free_goods_approved && (
          <div role="alert" className="mt-3 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
            ⚠ This bill has free units. How free goods are taxed has <b>not been approved by a CA</b>{org.require_verified_tax ? ", so live mode will refuse to save it." : ". Fine for testing; do not use it for real invoices until your CA approves."}
          </div>
        )}
        {cs && (
          <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-1 rounded-md bg-slate-50 px-3 py-2 text-xs text-slate-700" aria-label="Credit status">
            <span>Outstanding <b className="tabular-nums">{formatINR(cs.outstanding)}</b></span>
            <span>Available <b className="tabular-nums">{cs.policy === "unlimited" ? "unlimited" : cs.available == null ? "limit not set" : formatINR(cs.available)}</b></span>
            {cs.overdue_amount > 0 && <span className="text-red-700">Overdue <b className="tabular-nums">{formatINR(cs.overdue_amount)}</b> ({cs.overdue_days} days)</span>}
            {cs.policy === "unset" && <Badge tone="amber">credit limit not set</Badge>}
            {cs.hold && <Badge tone="red">on credit hold{cs.hold_reason ? `: ${cs.hold_reason}` : ""}</Badge>}
            {cs.registration === "unknown" && <Badge tone="amber">GST registration not decided</Badge>}
            {cs.licence_expiry && new Date(cs.licence_expiry) < new Date() && <Badge tone="red">drug licence expired {cs.licence_expiry}{cs.licence_exception_until ? ` (exception until ${cs.licence_exception_until})` : ""}</Badge>}
          </div>
        )}
        {(overLimit || blocks.length > 0) && (
          <div role="alert" className="mt-3 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
            {overLimit && <>⚠ This invoice takes the balance to {formatINR(projected)}, above the {formatINR(limit)} limit.{" "}</>}
            {blocks.includes("CREDIT_HOLD") && <>⛔ This retailer is on credit hold. </>}
            {blocks.includes("OVERDUE_BLOCK") && <>⛔ An invoice is overdue beyond the allowed days. </>}
            {blocks.includes("CREDIT_LIMIT_NOT_SET") && <>⛔ No credit limit has been set for this retailer. </>}
            {(org.credit_mode === "block" || blocks.length > 0) ? "Only someone with override rights can continue." : "Credit mode is warn-only."}
            {(org.credit_mode === "block" || blocks.length > 0) && has("sales.override") && (
              <span className="mt-2 block">
                <label className="inline-flex items-center gap-1"><input type="checkbox" checked={override} onChange={(e) => setOverride(e.target.checked)} /> Override and record in the audit log</label>
                {override && <input aria-label="Reason for override" placeholder="Reason (required, kept permanently)" className="ml-3 w-72" value={overrideReason} onChange={(e) => setOverrideReason(e.target.value)} />}
              </span>
            )}
          </div>
        )}
      </Card>

      {linkedOrder && !saved && <div className="rounded-md border border-brand-600 bg-brand-50 px-3 py-2 text-sm">Invoicing customer order <b>{linkedOrder.orderNo}</b>. Review quantities, then save — the order is closed automatically.</div>}
      {pending && !customer && (
        <div className="flex flex-wrap items-center gap-3 rounded-md border border-sky-300 bg-sky-50 px-3 py-2 text-sm text-sky-900">
          <span>Unsaved bill for <b>{pending.customerName}</b> ({pending.lines.length} item{pending.lines.length > 1 ? "s" : ""}, {new Date(pending.savedAt).toLocaleString()}). Stock and prices are re-checked when you resume.</span>
          <Button variant="secondary" onClick={resumeDraft}>Resume</Button>
          <Button variant="ghost" onClick={() => { clearDraft(uidKey, branch.id); setPending(null); }}>Discard</Button>
        </div>
      )}
      {msgOrder && <div role="alert" className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">{msgOrder}</div>}
      {customer && !customer.drug_license_no && lines.some((l) => l.product.drug_schedule) && (
        <div role="alert" className="rounded-md border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800">
          {customer.name} has no drug licence number on record. Scheduled drugs (H/H1/X) cannot be billed until it is added on the Retailers page.
        </div>
      )}
      <div className="grid min-h-0 flex-1 gap-3 lg:grid-cols-[1fr_20rem]">
        <Card className="flex min-h-0 flex-col" title="Items">
          <form className="mb-3 flex flex-wrap items-start gap-2" onSubmit={(e) => { e.preventDefault(); addEntry(); }}>
            {entry.product ? (
              <div className="flex min-w-72 flex-1 items-center justify-between rounded-md border border-brand-600 bg-brand-50 px-3 py-1.5 text-sm">
                <span><b>{entry.product.brand_name}</b> {entry.product.strength} · GST {Number(entry.product.gst_rate)}% · {entry.product.available_qty} in stock</span>
                <button type="button" className="text-xs underline" onClick={() => { setEntry({ ...entry, product: null }); setTimeout(() => medRef.current?.focus(), 0); }}>change</button>
              </div>
            ) : (
              <MedicinePicker inputRef={medRef} onPick={(p) => { setEntry((e) => ({ ...e, product: p })); setEntryError(null); setTimeout(() => qtyRef.current?.focus(), 0); }} />
            )}
            <input ref={qtyRef} className="w-20" inputMode="numeric" placeholder="Qty" aria-label="Quantity" value={entry.qty} disabled={!entry.product}
              onChange={(e) => setEntry({ ...entry, qty: e.target.value.replace(/\D/g, "") })} />
            {!!packs.data?.length && <select aria-label="Unit" className="w-28" value={entryPack} onChange={(e) => setEntryPack(e.target.value)}><option value="">units</option>{packs.data.map((x) => <option key={x.pack_name} value={x.pack_name}>{x.pack_name} (×{x.units_per_pack})</option>)}</select>}
            <input ref={freeRef} className="w-16" inputMode="numeric" placeholder="Free" aria-label="Free quantity" value={entry.free} disabled={!entry.product}
              onChange={(e) => setEntry({ ...entry, free: e.target.value.replace(/\D/g, "") })} />
            <input className="w-20" inputMode="decimal" placeholder="Disc %" aria-label="Discount percent" value={entry.disc} disabled={!entry.product}
              onChange={(e) => setEntry({ ...entry, disc: e.target.value.replace(/[^\d.]/g, "") })} />
            <Button type="submit" disabled={!entry.product}>Add <kbd>Enter</kbd></Button>
            {entryError && <div role="alert" className="basis-full text-sm text-red-700">{entryError}</div>}
          </form>

          <div className="min-h-0 flex-1 overflow-auto">
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-white">
                <tr className="border-b text-left text-xs uppercase text-slate-500">
                  <th className="px-2 py-1.5">#</th><th>Medicine</th><th>HSN</th><th>Batch / Expiry</th><th className="num">MRP</th><th className="num">PTR</th>
                  <th className="num">Qty</th><th className="num">Free</th><th className="num">Disc%</th><th className="num">GST</th><th className="num">Amount</th><th />
                </tr>
              </thead>
              <tbody className="divide-y">
                {lines.map((l, i) => (
                  <tr key={l.id} className={l.error ? "bg-red-50" : ""}>
                    <td className="px-2 py-1.5 text-slate-500">{i + 1}</td>
                    <td><div className="font-medium">{l.product.brand_name} {l.product.strength} {l.product.drug_schedule && <Badge tone="red">Sch {l.product.drug_schedule}</Badge>}</div>{l.error && <div className="text-xs text-red-700">{l.error}</div>}</td>
                    <td>{l.product.hsn_code}</td>
                    <td>
                      {l.pieces.map((p) => (
                        <div key={p.batchId} className="whitespace-nowrap text-xs">
                          {p.batchNo} · <span className={clsx(expiryTone(p.expiry) === "amber" && "text-amber-700", expiryTone(p.expiry) === "red" && "text-red-700")}>{p.expiry.slice(0, 7)}</span> · {p.billed + p.free}
                        </div>
                      ))}
                      {has("sales.override") && <button className="text-xs text-brand-700 underline" onClick={() => setBatchLine(l)}>{l.batchId ? "manual batch" : "pick batch"}</button>}
                    </td>
                    <td className="num">{l.pieces[0] ? formatINR(l.pieces[0].mrp, false) : ""}</td>
                    <td className="num">{l.pieces[0] ? formatINR(l.pieces[0].ptr, false) : ""}</td>
                    <td className="num"><input className="w-16 text-right" inputMode="numeric" aria-label={`Qty line ${i + 1}`} value={l.qty} onChange={(e) => refreshLine(l.id, { qty: parseInt(e.target.value.replace(/\D/g, "") || "0", 10) })} /></td>
                    <td className="num"><input className="w-14 text-right" inputMode="numeric" aria-label={`Free line ${i + 1}`} value={l.free} onChange={(e) => refreshLine(l.id, { free: parseInt(e.target.value.replace(/\D/g, "") || "0", 10) })} /></td>
                    <td className="num"><input className="w-16 text-right" inputMode="decimal" aria-label={`Discount line ${i + 1}`} value={l.disc} onChange={(e) => refreshLine(l.id, { disc: Math.min(100, Number(e.target.value.replace(/[^\d.]/g, "")) || 0) })} /></td>
                    <td className="num">{Number(l.product.gst_rate)}%</td>
                    <td className="num font-medium">{formatINR(lineTotal(l), false)}</td>
                    <td><button aria-label={`Remove line ${i + 1}`} className="px-2 text-slate-400 hover:text-red-600" onClick={() => setLines((ls) => ls.filter((x) => x.id !== l.id))}>✕</button></td>
                  </tr>
                ))}
                {lines.length === 0 && <tr><td colSpan={12} className="py-10 text-center text-slate-500">Press <kbd>F3</kbd> to search a medicine, type the quantity, then <kbd>Enter</kbd>.</td></tr>}
              </tbody>
            </table>
          </div>
        </Card>

        <div className="flex flex-col gap-3">
          <Card title="Summary">
            <dl className="space-y-1 text-sm tabular-nums">
              <Row k="Gross" v={calc.totals.gross} /><Row k="Discount" v={calc.totals.discount} minus /><Row k="Taxable" v={calc.totals.taxable} />
              {calc.byRate.map(([rate, g]) => (
                <div key={rate} className="rounded bg-slate-50 px-2 py-1 text-xs">
                  <div className="flex justify-between"><span>GST {rate}% on {formatINR(g.taxable.toString(), false)}</span></div>
                  <div className="flex justify-between text-slate-600">
                    {supply === "intra" ? <><span>CGST {formatINR(g.cgst.toString(), false)}</span><span>SGST {formatINR(g.sgst.toString(), false)}</span></> : <span>IGST {formatINR(g.igst.toString(), false)}</span>}
                  </div>
                </div>
              ))}
              <Row k="Round off" v={calc.totals.roundOff} />
              <div className="flex items-baseline justify-between border-t pt-2 text-lg font-bold"><dt>Grand total</dt><dd>{formatINR(calc.totals.grandTotal)}</dd></div>
            </dl>
            <p className="mt-2 text-[11px] text-slate-500">Preview. The server recalculates prices, GST and stock at save and its figures are final.</p>
            <input className="mt-2 w-full" placeholder="Notes (optional)" aria-label="Notes" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={200} />
            <Button className="mt-3 w-full py-2.5 text-base" disabled={!canSave} onClick={trySave}>
              {save.isPending ? "Saving…" : <>Save &amp; finalize <kbd>F10</kbd></>}
            </Button>
            {save.error && <div className="mt-2"><ErrorBox error={save.error} /></div>}
            {!customer && <p className="mt-2 text-xs text-slate-500">Select a retailer (F2) to enable saving.</p>}
          </Card>
          <Card title="Shortcuts">
            <ul className="space-y-1 text-xs text-slate-600">
              <li><kbd>F2</kbd> retailer · <kbd>F3</kbd> medicine · <kbd>F8</kbd> scheme</li>
              <li><kbd>Enter</kbd> accept / add line · <kbd>↑</kbd><kbd>↓</kbd> choose</li>
              <li><kbd>F10</kbd> or <kbd>Ctrl</kbd>+<kbd>Enter</kbd> save · <kbd>Esc</kbd> close</li>
            </ul>
          </Card>
        </div>
      </div>

      <Modal open={schemeOpen} onClose={() => setSchemeOpen(false)} title="Trade scheme (F8)">
        {applicableSchemes.length === 0 ? <p className="text-sm text-slate-600">No active schemes apply{entry.product || lines.length ? " to this medicine" : " — pick a medicine first"}.</p> : (
          <ul className="space-y-1">
            {applicableSchemes.map((s, i) => (
              <li key={s.id}><button autoFocus={i === 0} className="w-full rounded border px-3 py-2 text-left text-sm hover:bg-brand-50 focus:bg-brand-50" onClick={() => applyScheme(s)}>
                <b>{s.name}</b> — buy {s.buy_qty}, get {s.free_qty} free
              </button></li>
            ))}
          </ul>
        )}
        <p className="mt-3 text-xs text-slate-500">Free quantity is validated against active schemes again at save; free units are stock-deducted but not charged.</p>
      </Modal>

      <BatchModal line={batchLine} onClose={() => setBatchLine(null)} onPick={(batchId) => { if (batchLine) refreshLine(batchLine.id, { batchId }); setBatchLine(null); }} />
    </div>
  );
}

const Row = ({ k, v, minus }: { k: string; v: string; minus?: boolean }) => (
  <div className="flex justify-between"><dt className="text-slate-600">{k}</dt><dd>{minus && Number(v) !== 0 ? "− " : ""}{formatINR(v, false)}</dd></div>
);

function BatchModal({ line, onClose, onPick }: { line: Line | null; onClose: () => void; onPick: (batchId: string | null) => void }) {
  const { branch } = useOrg();
  const batches = useQuery({
    queryKey: ["batches-for", line?.product.product_id, branch.id],
    enabled: !!line,
    queryFn: async () => must(await supabase.from("batches").select(BATCH_COLS).eq("product_id", line!.product.product_id).eq("branch_id", branch.id)
      .gt("qty_available", 0).gte("expiry_date", today()).order("expiry_date")) as Batch[],
  });
  return (
    <Modal open={!!line} onClose={onClose} title="Choose batch (owner/admin only)">
      <p className="mb-2 text-xs text-slate-500">Manual selection never bypasses expiry or stock checks; the server re-validates and records who overrode FEFO.</p>
      <button className="mb-2 w-full rounded border px-3 py-2 text-left text-sm hover:bg-brand-50" onClick={() => onPick(null)}>Automatic FEFO (recommended)</button>
      <ul className="space-y-1">
        {batches.data?.map((b) => (
          <li key={b.id}><button className="flex w-full justify-between rounded border px-3 py-2 text-left text-sm hover:bg-brand-50" onClick={() => onPick(b.id)}>
            <span>{b.batch_no} · exp {b.expiry_date.slice(0, 7)}</span><span>{b.qty_available} avail · PTR {formatINR(b.ptr, false)}</span>
          </button></li>
        ))}
      </ul>
    </Modal>
  );
}
