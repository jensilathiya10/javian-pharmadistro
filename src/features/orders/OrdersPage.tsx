import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useOrg } from "@/features/auth/AuthProvider";
import { Badge, Button, Card, Empty, ErrorBox, Field, Loading, Modal } from "@/components/ui";
import { must, rpc, supabase } from "@/lib/supabase";

interface Order {
  id: string; order_no: string; status: string; source: string; note: string | null; review_note: string | null; created_at: string; customer_id: string; invoice_id: string | null;
  customers: { name: string; phone: string | null } | null;
  sales_order_lines: { id: string; qty: number; note: string | null; product_id: string; products: { brand_name: string; strength: string } | null }[];
}
const TONE = { draft: "slate", submitted: "amber", approved: "green", rejected: "red", invoiced: "blue", cancelled: "red" } as const;
export const ORDER_DRAFT_KEY = "pd.orderDraft";

interface PReq { id: string; kind: string; message: string; status: string; response: string | null; created_at: string; customers: { name: string; phone: string | null } | null; invoices: { invoice_no: string } | null }

/** Return / correction requests from the retailer portal. Answering one changes no books: staff still create the credit note or fix the invoice themselves. */
function RetailerRequests({ orgId }: { orgId: string }) {
  const qc = useQueryClient();
  const [target, setTarget] = useState<{ r: PReq; status: "accepted" | "rejected" | "closed" } | null>(null);
  const [text, setText] = useState("");
  const list = useQuery({
    queryKey: ["portal-requests", orgId],
    queryFn: async () => must(await supabase.from("portal_requests").select("id,kind,message,status,response,created_at,customers(name,phone),invoices(invoice_no)" as any)
      .eq("org_id", orgId).order("created_at", { ascending: false }).limit(60)) as unknown as PReq[],
  });
  const respond = useMutation({
    mutationFn: () => rpc("respond_portal_request", { p_request: target!.r.id, p_status: target!.status, p_response: text }),
    onSuccess: () => { setTarget(null); setText(""); qc.invalidateQueries({ queryKey: ["portal-requests"] }); },
  });
  const open = (list.data ?? []).filter((r) => r.status === "open").length;
  return (
    <Card title={`Retailer return / correction requests${open ? ` (${open} open)` : ""}`}>
      {list.isLoading ? <Loading /> : list.error ? <ErrorBox error={list.error} /> : (
        <div className="divide-y text-sm">
          {list.data?.map((r) => (
            <div key={r.id} className="py-2">
              <div className="flex flex-wrap items-center gap-2"><b>{r.customers?.name}</b><span>{r.kind} · {r.invoices?.invoice_no}</span><Badge tone={r.status === "open" ? "amber" : r.status === "accepted" ? "green" : "slate"}>{r.status}</Badge>
                {r.status === "open" && <span className="ml-auto flex gap-2"><Button onClick={() => setTarget({ r, status: "accepted" })}>Accept</Button><Button variant="danger" onClick={() => setTarget({ r, status: "rejected" })}>Reject</Button></span>}</div>
              <p className="text-slate-700">{r.message}</p>
              {r.response && <p className="text-xs text-slate-500">Your reply: {r.response}</p>}
            </div>
          ))}
          {list.data?.length === 0 && <Empty>No requests.</Empty>}
        </div>
      )}
      <Modal open={!!target} onClose={() => setTarget(null)} title={`${target?.status === "accepted" ? "Accept" : "Reject"} request from ${target?.r.customers?.name ?? ""}`}>
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); respond.mutate(); }}>
          {target?.status === "accepted" && <p className="text-xs text-slate-600">Accepting only tells the retailer. Create the credit note from Invoices afterwards.</p>}
          <Field label="Reply (shown to the retailer)"><input value={text} onChange={(e) => setText(e.target.value)} /></Field>
          <Button type="submit" disabled={text.trim().length < 3 || respond.isPending}>Send reply</Button>
          {respond.error && <ErrorBox error={respond.error} />}
        </form>
      </Modal>
    </Card>
  );
}

/** Office inbox for orders placed by salespeople (and later retailers). Approving never reserves stock; invoicing re-checks stock and prices on the server. */
export default function OrdersPage() {
  const { org, branch, has } = useOrg();
  const qc = useQueryClient();
  const nav = useNavigate();
  const [status, setStatus] = useState("submitted");
  const [rejecting, setRejecting] = useState<Order | null>(null);
  const [reason, setReason] = useState("");
  const list = useQuery({
    queryKey: ["orders-inbox", org.id, branch.id],
    queryFn: async () => must(await supabase.from("sales_orders").select("id,order_no,status,source,note,review_note,created_at,customer_id,invoice_id,customers(name,phone),sales_order_lines(id,qty,note,product_id,products(brand_name,strength))" as any)
      .eq("org_id", org.id).eq("branch_id", branch.id).neq("status", "draft").order("created_at", { ascending: false }).limit(150)) as unknown as Order[],
  });
  const review = useMutation({
    mutationFn: (v: { id: string; decision: "approved" | "rejected"; note?: string }) => rpc("review_sales_order", { p_order: v.id, p_decision: v.decision, p_note: v.note ?? null }),
    onSuccess: () => { setRejecting(null); setReason(""); qc.invalidateQueries({ queryKey: ["orders-inbox"] }); qc.invalidateQueries({ queryKey: ["suggestions"] }); },
  });
  const cancel = useMutation({ mutationFn: (id: string) => rpc("cancel_sales_order", { p_order: id, p_reason: "cancelled by office" }), onSuccess: () => qc.invalidateQueries({ queryKey: ["orders-inbox"] }) });

  const invoice = (o: Order) => {
    sessionStorage.setItem(ORDER_DRAFT_KEY, JSON.stringify({ orderId: o.id, orderNo: o.order_no, customerId: o.customer_id, lines: o.sales_order_lines.map((l) => ({ productId: l.product_id, name: `${l.products?.brand_name ?? ""} ${l.products?.strength ?? ""}`.trim(), qty: l.qty })) }));
    nav("/billing");
  };
  const rows = (list.data ?? []).filter((o) => !status || o.status === status);
  const counts = (s: string) => (list.data ?? []).filter((o) => o.status === s).length;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="mr-auto text-xl font-semibold">Customer orders</h1>
        <Field label="Show"><select value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="submitted">Waiting for approval ({counts("submitted")})</option><option value="approved">Approved — ready to invoice ({counts("approved")})</option>
          <option value="invoiced">Invoiced</option><option value="rejected">Rejected</option><option value="cancelled">Cancelled</option><option value="">All</option></select></Field>
      </div>
      <p className="text-sm text-slate-600"><b>Approving an order holds its stock</b> for the number of days set in Settings, so nobody else can sell it; approval is refused if that stock is already promised to other orders. Cancelling, rejecting or letting it expire releases the stock. When you create the invoice, the system re-checks batches, expiry, prices and the retailer's credit — it may differ from what was ordered.</p>
      {list.isLoading ? <Loading /> : list.error ? <ErrorBox error={list.error} /> : (
        <div className="space-y-3">
          {rows.map((o) => (
            <Card key={o.id} title={<span>{o.order_no} · {o.customers?.name} <Badge tone={TONE[o.status as keyof typeof TONE]}>{o.status}</Badge> <Badge>{o.source}</Badge></span>}
              actions={<>
                {o.status === "submitted" && has("orders.approve") && <><Button onClick={() => review.mutate({ id: o.id, decision: "approved" })} disabled={review.isPending}>Approve</Button><Button variant="danger" onClick={() => setRejecting(o)}>Reject</Button></>}
                {o.status === "approved" && has("sales.bill") && <Button onClick={() => invoice(o)}>Create invoice</Button>}
                {["submitted", "approved"].includes(o.status) && has("orders.approve") && <Button variant="ghost" onClick={() => cancel.mutate(o.id)}>Cancel</Button>}</>}>
              <ul className="text-sm">{o.sales_order_lines.map((l) => <li key={l.id}>{l.qty} × {l.products?.brand_name} {l.products?.strength}{l.note ? <span className="text-xs text-slate-500"> — {l.note}</span> : null}</li>)}</ul>
              {o.note && <p className="mt-2 text-sm text-slate-600">Note: {o.note}</p>}
              {o.review_note && <p className="mt-1 text-xs text-slate-500">Office note: {o.review_note}</p>}
              <p className="mt-2 text-xs text-slate-400">{new Date(o.created_at).toLocaleString()}{o.customers?.phone ? ` · ${o.customers.phone}` : ""}</p>
            </Card>
          ))}
          {rows.length === 0 && <Empty>No orders here.</Empty>}
        </div>
      )}
      {(review.error || cancel.error) && <ErrorBox error={review.error ?? cancel.error} />}
      {has("sales.return") && <RetailerRequests orgId={org.id} />}
      <Modal open={!!rejecting} onClose={() => setRejecting(null)} title={`Reject ${rejecting?.order_no ?? ""}`}>
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); rejecting && review.mutate({ id: rejecting.id, decision: "rejected", note: reason }); }}>
          <Field label="Reason (shown to the salesperson)"><input value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
          <Button type="submit" variant="danger" disabled={reason.trim().length < 3 || review.isPending}>Reject order</Button>
        </form>
      </Modal>
    </div>
  );
}
