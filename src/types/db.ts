// Hand-written row types for the tables the UI touches. NUMERIC columns arrive from PostgREST as numbers or
// strings depending on size; always pass them through money()/Decimal, never do float arithmetic on them.
export type AppRole = "owner" | "admin" | "manager" | "billing" | "inventory" | "accounts" | "auditor" | "salesman";
export type Numeric = number | string;

export interface Organization {
  id: string; name: string; gstin: string | null; drug_license_no: string | null; state_code: string; address: string | null;
  phone: string | null; email: string | null; upi_id: string | null; business_type: "distributor" | "pharmacy" | "both"; pos_max_discount_pct: number | string; near_expiry_block_days: number;
  ri_history_days: number; ri_safety_days: number; ri_target_days: number; orders_require_approval: boolean; subscription_status: string; subscription_plan: string; trial_ends_at: string | null;
  expiry_alert_days_1: number; expiry_alert_days_2: number; credit_mode: "warn" | "block"; overdue_block_days?: number | null; require_verified_tax?: boolean; free_goods_approved?: boolean; licence_exceptions_enabled?: boolean; reservation_days?: number;
}
export interface Branch { id: string; org_id: string; name: string; code: string; address: string | null; state_code: string; gstin: string | null }
export interface Membership { id: string; org_id: string; user_id: string; branch_id: string | null; role: AppRole; status: string }

export interface Product {
  id: string; org_id: string; brand_name: string; generic_name: string | null; composition: string | null; strength: string;
  dosage_form: string | null; manufacturer: string | null; hsn_code: string | null; gst_rate: Numeric; pack_size: string; unit: string;
  reorder_level: number; drug_schedule: "H" | "H1" | "X" | null; is_active: boolean;
}
export interface Customer {
  id: string; org_id: string; name: string; gstin: string | null; state_code: string | null; phone: string | null; address: string | null;
  drug_license_no: string | null; drug_license_expiry?: string | null; drug_license_type?: string | null; registration_type?: "registered" | "unregistered" | "unknown"; credit_policy?: "limited" | "unlimited" | "unset"; credit_hold?: boolean; credit_hold_reason?: string | null; credit_limit: Numeric; credit_days: number; is_active: boolean;
}
export interface Supplier { id: string; org_id: string; name: string; gstin: string | null; state_code: string | null; phone: string | null; address: string | null }
export interface Batch {
  id: string; supplier_id?: string | null; branch_id: string; product_id: string; batch_no: string; mfg_date: string | null; expiry_date: string;
  mrp: Numeric; ptr: Numeric; purchase_cost?: Numeric | null; qty_available: number; status?: "available" | "quarantined" | "recalled" | "damaged"; status_reason?: string | null; products?: Pick<Product, "brand_name" | "strength" | "pack_size">;
}
export interface TradeScheme { id: string; product_id: string | null; name: string; buy_qty: number; free_qty: number; is_active: boolean }

export interface ProductHit {
  product_id: string; brand_name: string; generic_name: string | null; composition: string | null; strength: string; dosage_form: string | null;
  manufacturer: string | null; hsn_code: string | null; gst_rate: Numeric; pack_size: string; available_qty: number; nearest_expiry: string | null;
  drug_schedule?: "H" | "H1" | "X" | null;
}
export interface FefoPiece {
  batch_id: string; batch_no: string; expiry_date: string; mrp: Numeric; ptr: Numeric; qty_available: number; alloc_qty: number; shortfall: number;
}

export interface Invoice {
  id: string; org_id: string; branch_id: string; customer_id: string; invoice_no: string; invoice_date: string; status: "final" | "cancelled";
  supply_type: "intra" | "inter"; place_of_supply: string; seller_gstin: string | null; customer_name: string; customer_gstin: string | null;
  gross_total: Numeric; discount_total: Numeric; taxable_total: Numeric; cgst_total: Numeric; sgst_total: Numeric; igst_total: Numeric;
  round_off: Numeric; grand_total: Numeric; paid_amount: Numeric; credited_amount: Numeric; pdf_path: string | null; notes: string | null;
  created_at: string; cancel_reason: string | null;
}
export interface InvoiceItem {
  id: string; line_no: number; product_name: string; hsn_code: string | null; batch_no: string; mfg_date: string | null; expiry_date: string; mrp: Numeric; rate: Numeric;
  qty: number; free_qty: number; discount_pct: Numeric; gross_value: Numeric; discount_value: Numeric; taxable_value: Numeric; gst_rate: Numeric;
  cgst: Numeric; sgst: Numeric; igst: Numeric; line_total: Numeric;
}
/** Any figure the viewer is not permitted to see is null (the server never returns a misleading zero). */
export interface DashboardData {
  sales: Numeric | null; invoice_count: number | null; collections: Numeric | null; outstanding: Numeric | null; overdue: Numeric | null; estimated_margin: Numeric | null;
  inventory_value: Numeric | null; expired_value: Numeric | null; expiring_1_days: number; expiring_2_days: number; expiring_1_count: number;
  expiring_2_count: number; expired_count: number; low_stock_count: number;
  daily_sales: { day: string; sales: Numeric }[] | null; top_retailers: { customer: string; sales: Numeric }[] | null;
  top_medicines: { product: string; qty: number; value: Numeric }[] | null;
  recent_invoices: { id: string; invoice_no: string; customer_name: string; grand_total: Numeric; invoice_date: string; status: string }[] | null;
  recent_payments: { id: string; customer_name: string; amount: Numeric; method: string; payment_date: string; status: string }[] | null;
}
