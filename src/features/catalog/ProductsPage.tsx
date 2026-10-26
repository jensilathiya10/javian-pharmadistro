import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useOrg } from "@/features/auth/AuthProvider";
import { Badge, Button, Card, Empty, ErrorBox, Field, Loading, Modal, Table, Td } from "@/components/ui";
import { must, rpc, supabase } from "@/lib/supabase";
import { VALID_GST_RATES } from "@/lib/gst";
import type { Product, TradeScheme } from "@/types/db";

const schema = z.object({
  brand_name: z.string().trim().min(1, "Brand name is required"),
  generic_name: z.string().optional(), composition: z.string().optional(), strength: z.string().optional(),
  dosage_form: z.string().optional(), manufacturer: z.string().optional(),
  hsn_code: z.string().trim().optional().refine((v) => !v || /^\d{4,8}$/.test(v), "HSN must be 4–8 digits"),
  gst_rate: z.preprocess((v) => (v === "" || v === undefined || v === null ? Number.NaN : v), z.coerce.number().refine((v) => (VALID_GST_RATES as readonly number[]).includes(v), "Choose the GST rate (confirm it with your CA)")),
  min_sale_units: z.coerce.number().int().min(1).max(10000),
  pack_size: z.string().optional(), unit: z.string().min(1), reorder_level: z.coerce.number().int().min(0),
  drug_schedule: z.enum(["", "H", "H1", "X"]),
  preferred_supplier_id: z.string().optional(),
  order_multiple: z.coerce.number().int().min(1, "At least 1").max(10000),
});
type Form = z.infer<typeof schema>;

export default function ProductsPage() {
  const { org, has } = useOrg();
  const [search, setSearch] = useState("");
  const [edit, setEdit] = useState<Product | "new" | null>(null);
  const canWrite = has("master.products");
  const list = useQuery({
    queryKey: ["products", org.id, search],
    queryFn: async () => {
      let q = supabase.from("products").select("*").eq("org_id", org.id).order("brand_name").limit(200);
      const s = search.replace(/[,()%*\\]/g, " ").trim();
      if (s) q = q.or(`brand_name.ilike.%${s}%,generic_name.ilike.%${s}%,composition.ilike.%${s}%`);
      return must(await q) as Product[];
    },
  });
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <h1 className="mr-auto text-xl font-semibold">Medicines</h1>
        <input aria-label="Search medicines" placeholder="Brand, generic or composition" className="w-72" value={search} onChange={(e) => setSearch(e.target.value)} />
        {canWrite && <Button onClick={() => setEdit("new")}>Add medicine</Button>}
      </div>
      {list.error && <ErrorBox error={list.error} />}
      <Card>
        {list.isLoading ? <Loading /> : (
          <Table head={["Brand", "Composition", "Pack", "Manufacturer", "HSN", "GST", "Reorder", ""]}>
            {list.data?.map((p) => (
              <tr key={p.id} className="hover:bg-slate-50">
                <Td className="font-medium">{p.brand_name} {p.strength} {p.drug_schedule && <Badge tone="red">Sch {p.drug_schedule}</Badge>} {!p.is_active && <Badge>inactive</Badge>}</Td><Td>{p.composition ?? p.generic_name}</Td><Td>{p.pack_size}</Td>
                <Td>{p.manufacturer}</Td><Td>{p.hsn_code}</Td><Td>{Number(p.gst_rate)}%</Td><Td num>{p.reorder_level}</Td>
                <Td>{canWrite && <Button variant="ghost" onClick={() => setEdit(p)}>Edit</Button>}</Td>
              </tr>
            ))}
          </Table>
        )}
        {list.data?.length === 0 && <Empty>No medicines yet. Add one or use Import data.</Empty>}
      </Card>
      {has("schemes.manage") && <Schemes />}
      {edit && <ProductForm product={edit === "new" ? null : edit} onClose={() => setEdit(null)} />}
    </div>
  );
}

function ProductForm({ product, onClose }: { product: Product | null; onClose: () => void }) {
  const { org } = useOrg();
  const suppliers = useQuery({ queryKey: ["suppliers-lite", org.id], queryFn: async () => must(await supabase.from("suppliers").select("id,name").eq("org_id", org.id).order("name")) as { id: string; name: string }[] });
  const qc = useQueryClient();
  const { register, handleSubmit, formState: { errors } } = useForm<Form>({
    resolver: zodResolver(schema) as any,
    defaultValues: product
      ? {
          brand_name: product.brand_name, generic_name: product.generic_name ?? "", composition: product.composition ?? "", strength: product.strength,
          dosage_form: product.dosage_form ?? "", manufacturer: product.manufacturer ?? "", hsn_code: product.hsn_code ?? "", gst_rate: Number(product.gst_rate),
          pack_size: product.pack_size, unit: product.unit, reorder_level: product.reorder_level, drug_schedule: product.drug_schedule ?? "",
          preferred_supplier_id: (product as Product & { preferred_supplier_id?: string | null }).preferred_supplier_id ?? "", order_multiple: (product as Product & { order_multiple?: number }).order_multiple ?? 1, min_sale_units: (product as Product & { min_sale_units?: number }).min_sale_units ?? 1,
        }
      : { gst_rate: "" as unknown as number, min_sale_units: 1, unit: "strip", reorder_level: 0, drug_schedule: "", preferred_supplier_id: "", order_multiple: 1 },
  });
  const save = useMutation({
    mutationFn: async (v: Form) => {
      const row = { ...v, drug_schedule: v.drug_schedule || null, preferred_supplier_id: v.preferred_supplier_id || null };
      const res = product ? await supabase.from("products").update(row).eq("id", product.id) : await supabase.from("products").insert({ ...row, org_id: org.id });
      must(res as any);
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["products"] }); if (!product) onClose(); },
  });
  return (
    <Modal open onClose={onClose} title={product ? "Edit medicine" : "Add medicine"} wide>
      <form className="grid grid-cols-2 gap-3" onSubmit={handleSubmit((v) => save.mutate(v as unknown as Form))}>
        <Field label="Brand name" error={errors.brand_name?.message}><input autoFocus {...register("brand_name")} /></Field>
        <Field label="Strength"><input placeholder="500mg" {...register("strength")} /></Field>
        <Field label="Generic name"><input {...register("generic_name")} /></Field>
        <Field label="Composition / salt"><input {...register("composition")} /></Field>
        <Field label="Dosage form"><input placeholder="Tablet" {...register("dosage_form")} /></Field>
        <Field label="Manufacturer"><input {...register("manufacturer")} /></Field>
        <Field label="HSN code" error={errors.hsn_code?.message} hint="Chapter 30 (pharmaceuticals). Suggestions only — confirm the exact HSN and rate with your CA.">
          <input inputMode="numeric" list="hsn-suggestions" {...register("hsn_code")} />
          <datalist id="hsn-suggestions"><option value="3004">3004 — Medicaments, measured doses / retail packs</option><option value="30049099">30049099 — Other medicaments</option></datalist>
        </Field>
        <Field label="GST rate" error={errors.gst_rate?.message} hint="Applied per medicine — confirm with your CA">
          <select {...register("gst_rate")}><option value="">Choose…</option>{VALID_GST_RATES.map((r) => <option key={r} value={r}>{r}%</option>)}</select>
        </Field>
        <Field label="Pack size"><input placeholder="10 tabs" {...register("pack_size")} /></Field>
        <Field label="Unit"><input {...register("unit")} /></Field>
        <Field label="Reorder level (units)" error={errors.reorder_level?.message}><input inputMode="numeric" {...register("reorder_level")} /></Field>
        <Field label="Preferred supplier" hint="Used by reorder suggestions"><select {...register("preferred_supplier_id")}><option value="">— none (use last supplier) —</option>{suppliers.data?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>
        <Field label="Smallest quantity sold (units)" error={errors.min_sale_units?.message} hint="1 = can be split freely. 10 = only whole boxes of 10 can be sold."><input inputMode="numeric" {...register("min_sale_units")} /></Field>
        <Field label="Order in multiples of" error={errors.order_multiple?.message} hint="e.g. carton size"><input inputMode="numeric" {...register("order_multiple")} /></Field>
        <Field label="Drug schedule" hint="Scheduled drugs can only be billed to retailers with a drug licence no. and appear in the Schedule register.">
          <select {...register("drug_schedule")}><option value="">Not scheduled</option><option value="H">Schedule H</option><option value="H1">Schedule H1</option><option value="X">Schedule X</option></select>
        </Field>
        {save.error && <div className="col-span-2"><ErrorBox error={save.error} /></div>}
        {save.isSuccess && product && <p className="col-span-2 text-sm text-emerald-700">Saved.</p>}
        <div className="col-span-2 flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>Close</Button><Button type="submit" disabled={save.isPending}>Save</Button></div>
      </form>
      {product && <PackSizes productId={product.id} unit={product.unit} />}
      {product && <AliasesBarcodes productId={product.id} />}
    </Modal>
  );
}

/** Packs are only a way to ENTER a quantity (e.g. 5 boxes). Stock and invoices are always kept in the base unit, converted with the factor below. */
function PackSizes({ productId, unit }: { productId: string; unit: string }) {
  const qc = useQueryClient();
  const [name, setName] = useState("box");
  const [units, setUnits] = useState("");
  const list = useQuery({ queryKey: ["product-packs", productId], queryFn: async () => must(await supabase.from("product_packs").select("pack_name,units_per_pack,is_active").eq("product_id", productId).order("units_per_pack")) as { pack_name: string; units_per_pack: number; is_active: boolean }[] });
  const save = useMutation({
    mutationFn: (v: { pack: string; n: number; active: boolean }) => rpc("set_product_pack", { p_product: productId, p_pack: v.pack, p_units: v.n, p_active: v.active }),
    onSuccess: () => { setUnits(""); qc.invalidateQueries({ queryKey: ["product-packs"] }); qc.invalidateQueries({ queryKey: ["packs"] }); },
  });
  return (
    <div className="mt-4 border-t pt-3">
      <h3 className="mb-1 text-sm font-semibold">Pack sizes</h3>
      <p className="mb-2 text-xs text-slate-500">Stock is counted in <b>{unit}</b>s. Add a pack (for example a box of 10) so staff can type quantities in boxes; the server converts them. Changing a pack later never changes past invoices or stock.</p>
      <ul className="mb-2 divide-y text-sm">
        {list.data?.map((p) => <li key={p.pack_name} className="flex items-center gap-3 py-1"><b>{p.pack_name}</b><span>= {p.units_per_pack} {unit}s</span>{!p.is_active && <Badge tone="amber">off</Badge>}
          <button className="ml-auto text-xs text-brand-700 underline" onClick={() => save.mutate({ pack: p.pack_name, n: p.units_per_pack, active: !p.is_active })}>{p.is_active ? "turn off" : "turn on"}</button></li>)}
      </ul>
      <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); save.mutate({ pack: name, n: Number(units), active: true }); }}>
        <Field label="Pack name"><input className="w-28" value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label={`${unit}s in one pack`}><input className="w-28" inputMode="numeric" value={units} onChange={(e) => setUnits(e.target.value.replace(/\D/g, ""))} /></Field>
        <Button type="submit" variant="secondary" disabled={!name.trim() || Number(units) < 2 || save.isPending}>Add / update pack</Button>
      </form>
      {save.error && <ErrorBox error={save.error} />}
    </div>
  );
}

function AliasesBarcodes({ productId }: { productId: string }) {
  const { org } = useOrg();
  const qc = useQueryClient();
  const [alias, setAlias] = useState("");
  const [barcode, setBarcode] = useState("");
  const data = useQuery({
    queryKey: ["alias-barcode", productId],
    queryFn: async () => ({
      aliases: must(await supabase.from("product_aliases").select("id,alias").eq("product_id", productId)) as { id: string; alias: string }[],
      barcodes: must(await supabase.from("product_barcodes").select("id,barcode").eq("product_id", productId)) as { id: string; barcode: string }[],
    }),
  });
  const add = useMutation({
    mutationFn: async (kind: "alias" | "barcode") => {
      const res = kind === "alias"
        ? await supabase.from("product_aliases").insert({ org_id: org.id, product_id: productId, alias: alias.trim() })
        : await supabase.from("product_barcodes").insert({ org_id: org.id, product_id: productId, barcode: barcode.trim() });
      must(res as any);
    },
    onSuccess: () => { setAlias(""); setBarcode(""); qc.invalidateQueries({ queryKey: ["alias-barcode", productId] }); },
  });
  const del = useMutation({
    mutationFn: async ({ table, id }: { table: "product_aliases" | "product_barcodes"; id: string }) => must((await supabase.from(table).delete().eq("id", id)) as any),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["alias-barcode", productId] }),
  });
  return (
    <div className="mt-4 grid grid-cols-2 gap-4 border-t pt-3 text-sm">
      <div>
        <b>Aliases</b> <span className="text-xs text-slate-500">(searchable alternate names)</span>
        <ul className="my-1">{data.data?.aliases.map((a) => <li key={a.id} className="flex justify-between">{a.alias}<button aria-label={`Remove ${a.alias}`} className="text-slate-400 hover:text-red-600" onClick={() => del.mutate({ table: "product_aliases", id: a.id })}>✕</button></li>)}</ul>
        <div className="flex gap-1"><input value={alias} onChange={(e) => setAlias(e.target.value)} aria-label="New alias" className="w-full" /><Button variant="secondary" disabled={!alias.trim()} onClick={() => add.mutate("alias")}>Add</Button></div>
      </div>
      <div>
        <b>Barcodes</b>
        <ul className="my-1">{data.data?.barcodes.map((a) => <li key={a.id} className="flex justify-between">{a.barcode}<button aria-label={`Remove ${a.barcode}`} className="text-slate-400 hover:text-red-600" onClick={() => del.mutate({ table: "product_barcodes", id: a.id })}>✕</button></li>)}</ul>
        <div className="flex gap-1"><input value={barcode} onChange={(e) => setBarcode(e.target.value)} aria-label="New barcode" className="w-full" /><Button variant="secondary" disabled={!barcode.trim()} onClick={() => add.mutate("barcode")}>Add</Button></div>
      </div>
      {(add.error || del.error) && <div className="col-span-2"><ErrorBox error={add.error ?? del.error} /></div>}
    </div>
  );
}

function Schemes() {
  const { org } = useOrg();
  const qc = useQueryClient();
  const [f, setF] = useState({ name: "", buy: "10", free: "1", product: "" });
  const schemes = useQuery({ queryKey: ["schemes-admin", org.id], queryFn: async () => must(await supabase.from("trade_schemes").select("*").eq("org_id", org.id).order("created_at")) as TradeScheme[] });
  const products = useQuery({ queryKey: ["products-lite", org.id], queryFn: async () => must(await supabase.from("products").select("id,brand_name,strength").eq("org_id", org.id).order("brand_name")) as { id: string; brand_name: string; strength: string }[] });
  const add = useMutation({
    mutationFn: async () => must((await supabase.from("trade_schemes").insert({ org_id: org.id, name: f.name || `${f.buy}+${f.free}`, buy_qty: Number(f.buy), free_qty: Number(f.free), product_id: f.product || null })) as any),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["schemes-admin"] }); qc.invalidateQueries({ queryKey: ["schemes"] }); },
  });
  const toggle = useMutation({
    mutationFn: async (s: TradeScheme) => must((await supabase.from("trade_schemes").update({ is_active: !s.is_active }).eq("id", s.id)) as any),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["schemes-admin"] }); qc.invalidateQueries({ queryKey: ["schemes"] }); },
  });
  return (
    <Card title="Trade schemes (F8 at billing)">
      <div className="flex flex-wrap items-end gap-2">
        <Field label="Name"><input placeholder="10+1" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Buy"><input className="w-20" value={f.buy} onChange={(e) => setF({ ...f, buy: e.target.value.replace(/\D/g, "") })} /></Field>
        <Field label="Free"><input className="w-20" value={f.free} onChange={(e) => setF({ ...f, free: e.target.value.replace(/\D/g, "") })} /></Field>
        <Field label="Applies to"><select value={f.product} onChange={(e) => setF({ ...f, product: e.target.value })}><option value="">All medicines</option>{products.data?.map((p) => <option key={p.id} value={p.id}>{p.brand_name} {p.strength}</option>)}</select></Field>
        <Button disabled={!Number(f.buy) || !Number(f.free) || add.isPending} onClick={() => add.mutate()}>Add scheme</Button>
      </div>
      {add.error && <div className="mt-2"><ErrorBox error={add.error} /></div>}
      <ul className="mt-3 divide-y text-sm">
        {schemes.data?.map((s) => (
          <li key={s.id} className="flex items-center justify-between py-1.5">
            <span>{s.name} — buy {s.buy_qty} get {s.free_qty} · {s.product_id ? products.data?.find((p) => p.id === s.product_id)?.brand_name : "all medicines"}</span>
            <Button variant="ghost" onClick={() => toggle.mutate(s)}>{s.is_active ? "Disable" : "Enable"}</Button>
          </li>
        ))}
      </ul>
    </Card>
  );
}
