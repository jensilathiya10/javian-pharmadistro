// Explicit column lists. Cost columns (batches.purchase_cost, invoice_items.cost, …) are withheld from the API role at the database level,
// so `select *` on those tables fails by design. Authorised users read costs through permission-checked functions (batch_costs, dashboard_summary).
export const BATCH_COLS = "id,branch_id,product_id,supplier_id,batch_no,mfg_date,expiry_date,mrp,ptr,qty_available,status,status_reason";
export const INVOICE_ITEM_COLS =
  "id,line_no,product_id,batch_id,product_name,hsn_code,drug_schedule,batch_no,mfg_date,expiry_date,mrp,rate,qty,free_qty,discount_pct,gross_value,discount_value,taxable_value,gst_rate,cgst,sgst,igst,line_total";
