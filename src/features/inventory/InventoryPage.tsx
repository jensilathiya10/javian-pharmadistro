import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { useOrg } from "@/features/auth/AuthProvider";
import { Badge, Button, Card, Empty, ErrorBox, Field, Loading, Modal, Table, Td } from "@/components/ui";
import { must, newIdempotencyKey, rpc, supabase } from "@/lib/supabase";
import { formatINR, money } from "@/lib/money";
import { BATCH_COLS } from "@/lib/columns";
import type { Batch } from "@/types/db";

type Tab = "stock" | "expiry" | "low" | "movements";
interface ExpRow { batch_id: string; brand_name: string; batch_no: string; expiry_date: string; days_left: number; qty_available: number; stock_value: number | null; is_expired: boolean }

export default function InventoryPage() {
  const { org, branch, branches, has } = useOrg();
  const [params, setParams] = useSearchParams();
  const tab = (params.get("tab") as Tab) || "stock";
  const [days, setDays] = useState(org.expiry_alert_days_1);
  const [adjust, setAdjust] = useState<Batch | null>(null);
  const [returning, setReturning] = useState<Batch | null>(null);
  const [transfer, setTransfer] = useState<Batch | null>(null);
  const [statusFor, setStatusFor] = useState<Batch | null>(null);
  const canAdjust = has("stock.adjust");

  const stock = useQuery({
    queryKey: ["stock", branch.id], enabled: tab === "stock",
    queryFn: async () => must(await supabase.from("batches").select(`${BATCH_COLS}, products(brand_name,strength,pack_size)`).eq("branch_id", branch.id).gt("qty_available", 0).order("expiry_date").limit(500)) as unknown as Batch[],
  });
  // purchase prices come only from a permission-checked function; users without 'cost.view' never see this column
  const showCost = has("cost.view");
  const costs = useQuery({
    queryKey: ["batch-costs", branch.id], enabled: tab === "stock" && showCost,
    queryFn: async () => new Map((await rpc<{ batch_id: string; purchase_cost: number | string }[]>("batch_costs", { p_org: org.id, p_branch: branch.id })).map((c) => [c.batch_id, c.purchase_cost])),
  });
  const expiry = useQuery({
    queryKey: ["expiry", branch.id, days], enabled: tab === "expiry",
    queryFn: () => rpc<ExpRow[]>("expiring_batches", { p_org: org.id, p_branch: branch.id, p_days: days }),
  });
  const low = useQuery({
    queryKey: ["low-stock", branch.id], enabled: tab === "low",
    queryFn: () => rpc<{ product_id: string; brand_name: string; reorder_level: number; available_qty: number }[]>("low_stock", { p_org: org.id, p_branch: branch.id }),
  });
  const moves = useQuery({
    queryKey: ["movements", branch.id], enabled: tab === "movements",
    queryFn: async () => must(await supabase.from("stock_movements").select("id,movement_type,qty_delta,reason,created_at,actor_id,batches(batch_no),products:product_id(brand_name)" as any).eq("branch_id", branch.id).order("created_at", { ascending: false }).limit(100)) as unknown as
      { id: string; movement_type: string; qty_delta: number; reason: string | null; created_at: string; batches: { batch_no: string }; products: { brand_name: string } }[],
  });

  const tabs: [Tab, string][] = [["stock", "Batch stock"], ["expiry", "Expiry alerts"], ["low", "Low stock"], ["movements", "Stock ledger"]];
  const expTone = (r: ExpRow) => (r.is_expired ? "red" : r.days_left <= org.expiry_alert_days_1 ? "amber" : "blue") as "red" | "amber" | "blue";

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3"><h1 className="mr-auto text-xl font-semibold">Stock &amp; expiry — {branch.name}</h1></div>
      <div className="flex gap-1 border-b" role="tablist">
        {tabs.map(([k, l]) => (
          <button key={k} role="tab" aria-selected={tab === k} onClick={() => setParams({ tab: k })}
            className={clsx("-mb-px border-b-2 px-4 py-2 text-sm", tab === k ? "border-brand-600 font-medium text-brand-900" : "border-transparent text-slate-600 hover:text-slate-900")}>{l}</button>
        ))}
      </div>

      {tab === "stock" && (
        <Card>{stock.isLoading ? <Loading /> : stock.error ? <ErrorBox error={stock.error} /> : (
          <Table head={["Medicine", "Batch", "Expiry", "Qty", "MRP", "PTR", ...(showCost ? ["Cost"] : []), ""]}>
            {stock.data?.map((b) => {
              const expired = b.expiry_date < new Date().toISOString().slice(0, 10);
              return (
                <tr key={b.id} className={expired ? "bg-red-50" : ""}>
                  <Td className="font-medium">{b.products?.brand_name} {b.products?.strength}</Td><Td>{b.batch_no}</Td>
                  <Td>{b.expiry_date} {expired && <Badge tone="red">expired</Badge>} {b.status && b.status !== "available" && <Badge tone="amber"><span title={b.status_reason ?? ""}>{b.status}</span></Badge>}</Td><Td num>{b.qty_available}</Td>
                  <Td num>{formatINR(b.mrp, false)}</Td><Td num>{formatINR(b.ptr, false)}</Td>{showCost && <Td num>{costs.data?.has(b.id) ? formatINR(costs.data.get(b.id)!, false) : "…"}</Td>}
                  <Td>{canAdjust && <span className="flex gap-1"><Button variant="ghost" onClick={() => setAdjust(b)}>Adjust / write-off</Button>
                    <Button variant="ghost" onClick={() => setStatusFor(b)}>Status</Button>
                    <Button variant="ghost" onClick={() => setReturning(b)}>Return to supplier</Button>
                    {branches.length > 1 && <Button variant="ghost" onClick={() => setTransfer(b)}>Transfer</Button>}</span>}</Td>
                </tr>
              );
            })}
          </Table>
        )}{stock.data?.length === 0 && <Empty>No stock in this branch. Receive purchases or import opening stock.</Empty>}</Card>
      )}

      {tab === "expiry" && (
        <Card title="Batches expiring or already expired" actions={
          <div className="flex gap-1">{[org.expiry_alert_days_1, org.expiry_alert_days_2].map((d) => <Button key={d} variant={days === d ? "primary" : "secondary"} onClick={() => setDays(d)}>≤ {d} days</Button>)}</div>}>
          {expiry.isLoading ? <Loading /> : expiry.error ? <ErrorBox error={expiry.error} /> : (
            <Table head={["Medicine", "Batch", "Expiry", "Days left", "Qty", "Value at cost", "Status"]}>
              {expiry.data?.map((r) => (
                <tr key={r.batch_id}><Td className="font-medium">{r.brand_name}</Td><Td>{r.batch_no}</Td><Td>{r.expiry_date}</Td>
                  <Td num>{r.days_left}</Td><Td num>{r.qty_available}</Td><Td num>{r.stock_value === null ? "—" : formatINR(r.stock_value, false)}</Td>
                  <Td><Badge tone={expTone(r)}>{r.is_expired ? "EXPIRED — unsellable" : "expiring"}</Badge></Td></tr>
              ))}
            </Table>
          )}
          {expiry.data?.length === 0 && <Empty>Nothing expires within {days} days.</Empty>}
          <p className="mt-2 text-xs text-slate-500">Expired batches are excluded from FEFO and can never be billed. Write them off from the Batch stock tab.</p>
        </Card>
      )}

      {tab === "low" && (
        <Card>{low.isLoading ? <Loading /> : low.error ? <ErrorBox error={low.error} /> : (
          <Table head={["Medicine", "Available (unexpired)", "Reorder level"]}>
            {low.data?.map((r) => <tr key={r.product_id}><Td className="font-medium">{r.brand_name}</Td><Td num className={r.available_qty === 0 ? "font-semibold text-red-700" : ""}>{r.available_qty}</Td><Td num>{r.reorder_level}</Td></tr>)}
          </Table>
        )}{low.data?.length === 0 && <Empty>No medicines at or below their reorder level. Set reorder levels on the Medicines page.</Empty>}</Card>
      )}

      {tab === "movements" && (
        <Card title="Latest stock movements (append-only ledger)">{moves.isLoading ? <Loading /> : moves.error ? <ErrorBox error={moves.error} /> : (
          <Table head={["When", "Medicine", "Batch", "Type", "Δ Qty", "Reason"]}>
            {moves.data?.map((m) => (
              <tr key={m.id}><Td>{new Date(m.created_at).toLocaleString()}</Td><Td>{m.products?.brand_name}</Td><Td>{m.batches?.batch_no}</Td><Td>{m.movement_type.replace("_", " ")}</Td>
                <Td num className={m.qty_delta < 0 ? "text-red-700" : "text-emerald-700"}>{m.qty_delta > 0 ? "+" : ""}{m.qty_delta}</Td><Td>{m.reason}</Td></tr>
            ))}
          </Table>
        )}</Card>
      )}
      {adjust && <AdjustModal batch={adjust} onClose={() => setAdjust(null)} />}
      {returning && <ReturnModal batch={returning} onClose={() => setReturning(null)} />}
      {transfer && <TransferModal batch={transfer} onClose={() => setTransfer(null)} />}
      {statusFor && <StatusModal batch={statusFor} onClose={() => setStatusFor(null)} />}
    </div>
  );
}

function StatusModal({ batch, onClose }: { batch: Batch; onClose: () => void }) {
  const qc = useQueryClient();
  const [status, setStatus] = useState<string>(batch.status ?? "available");
  const [reason, setReason] = useState(batch.status_reason ?? "");
  const save = useMutation({ mutationFn: () => rpc("set_batch_status", { p_batch: batch.id, p_status: status, p_reason: reason }), onSuccess: () => { qc.invalidateQueries(); onClose(); } });
  return (
    <Modal open onClose={onClose} title={`Batch status — ${batch.products?.brand_name} · ${batch.batch_no}`}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <p className="text-sm text-slate-600">Anything other than "available" stops this batch being sold at the counter, in wholesale billing or in manual batch choice. The stock stays on the books so it can be returned to the supplier or written off.</p>
        <Field label="Status"><select value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="available">Available</option><option value="quarantined">Quarantined (awaiting QC / investigation)</option><option value="recalled">Recalled</option><option value="damaged">Damaged</option></select></Field>
        {status !== "available" && <Field label="Reason (required)"><input value={reason} onChange={(e) => setReason(e.target.value)} /></Field>}
        {save.error && <ErrorBox error={save.error} />}
        <Button type="submit" disabled={save.isPending || (status !== "available" && reason.trim().length < 3) || status === (batch.status ?? "available")}>Save status</Button>
      </form>
    </Modal>
  );
}

function TransferModal({ batch, onClose }: { batch: Batch; onClose: () => void }) {
  const { branches } = useOrg();
  const qc = useQueryClient();
  const targets = branches.filter((b) => b.id !== batch.branch_id);
  const [to, setTo] = useState(targets[0]?.id ?? "");
  const [qty, setQty] = useState("");
  const [reason, setReason] = useState("");
  const [idem] = useState(() => newIdempotencyKey());
  const n = parseInt(qty || "0", 10) || 0;
  const save = useMutation({
    mutationFn: () => rpc("transfer_stock", { p_batch: batch.id, p_to_branch: to, p_qty: n, p_reason: reason || null, p_idempotency_key: idem }),
    onSuccess: () => { qc.invalidateQueries(); onClose(); },
  });
  return (
    <Modal open onClose={onClose} title={`Transfer ${batch.products?.brand_name} · batch ${batch.batch_no}`}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <p className="text-sm">On hand: <b>{batch.qty_available}</b> · expiry {batch.expiry_date}. The transfer is immediate and keeps the same batch, expiry and prices.</p>
        <Field label="To branch"><select value={to} onChange={(e) => setTo(e.target.value)}>{targets.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></Field>
        <Field label="Quantity"><input autoFocus inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value.replace(/\D/g, ""))} /></Field>
        <Field label="Note (optional)"><input value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        {save.error && <ErrorBox error={save.error} />}
        <Button type="submit" disabled={!to || n < 1 || n > batch.qty_available || save.isPending}>Transfer stock</Button>
      </form>
    </Modal>
  );
}

function ReturnModal({ batch, onClose }: { batch: Batch; onClose: () => void }) {
  const { org } = useOrg();
  const qc = useQueryClient();
  const suppliers = useQuery({ queryKey: ["suppliers", org.id], queryFn: async () => must(await supabase.from("suppliers").select("id,name").eq("org_id", org.id).order("name")) as { id: string; name: string }[] });
  const [supplier, setSupplier] = useState("");
  const [qty, setQty] = useState("");
  const [reason, setReason] = useState("");
  const [idem] = useState(() => newIdempotencyKey());
  const n = parseInt(qty || "0", 10) || 0;
  const save = useMutation({
    mutationFn: () => rpc("create_purchase_return", { p_batch: batch.id, p_supplier: supplier || batch.supplier_id, p_qty: n, p_reason: reason, p_idempotency_key: idem }),
    onSuccess: () => { qc.invalidateQueries(); onClose(); },
  });
  const chosen = supplier || batch.supplier_id || "";
  return (
    <Modal open onClose={onClose} title={`Return ${batch.products?.brand_name} · batch ${batch.batch_no}`}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <p className="text-sm">On hand: <b>{batch.qty_available}</b>. The supplier's payable is reduced at this batch's recorded purchase cost.</p>
        <Field label="Supplier"><select value={chosen} onChange={(e) => setSupplier(e.target.value)}><option value="">Select…</option>{suppliers.data?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>
        <Field label="Quantity"><input autoFocus inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value.replace(/\D/g, ""))} /></Field>
        <Field label="Reason (required)"><input value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        {save.error && <ErrorBox error={save.error} />}
        <Button type="submit" disabled={!chosen || n < 1 || n > batch.qty_available || reason.trim().length < 3 || save.isPending}>Return stock &amp; reduce payable</Button>
      </form>
    </Modal>
  );
}

function AdjustModal({ batch, onClose }: { batch: Batch; onClose: () => void }) {
  const qc = useQueryClient();
  const [type, setType] = useState<"write_off" | "adjustment">("write_off");
  const [qty, setQty] = useState("");
  const [sign, setSign] = useState<"-" | "+">("-");
  const [reason, setReason] = useState("");
  const delta = (type === "write_off" || sign === "-" ? -1 : 1) * (parseInt(qty || "0", 10) || 0);
  const save = useMutation({
    mutationFn: () => rpc("adjust_stock", { p_batch: batch.id, p_delta: delta, p_type: type, p_reason: reason }),
    onSuccess: () => { qc.invalidateQueries(); onClose(); },
  });
  return (
    <Modal open onClose={onClose} title={`Adjust ${batch.products?.brand_name} · batch ${batch.batch_no}`}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <p className="text-sm">On hand: <b>{batch.qty_available}</b>. Financially significant — a reason is mandatory and the change is logged against your user.</p>
        <Field label="Type"><select value={type} onChange={(e) => setType(e.target.value as any)}><option value="write_off">Write-off (damaged / expired)</option><option value="adjustment">Stock count adjustment</option></select></Field>
        <div className="flex gap-2">
          {type === "adjustment" && <Field label="Direction"><select value={sign} onChange={(e) => setSign(e.target.value as any)}><option value="-">Decrease</option><option value="+">Increase</option></select></Field>}
          <Field label="Quantity"><input autoFocus inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value.replace(/\D/g, ""))} /></Field>
        </div>
        <Field label="Reason (required)"><input value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        {save.error && <ErrorBox error={save.error} />}
        <Button type="submit" disabled={!delta || reason.trim().length < 3 || save.isPending}>Apply</Button>
      </form>
    </Modal>
  );
}
