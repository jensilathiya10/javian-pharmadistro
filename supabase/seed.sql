-- FICTIONAL DEVELOPMENT DATA: every name, phone number and licence number below is invented. No GSTINs are included on purpose (none are fabricated).
-- Fictional development data. Brand names are invented; do NOT load into a production organization.
-- Prerequisite: sign up demo@javian.test through the app (or Supabase Auth dashboard) first, then run this file.
-- It uses the same functions the app uses (receive_stock, finalize_invoice, record_payment...), so the data is internally consistent.
do $$
declare
  v_user uuid; v_org uuid; v_branch uuid; v_sup1 uuid; v_sup2 uuid;
  p_para uuid; p_amox uuid; p_azi uuid; p_ome uuid; p_cet uuid; p_met uuid; p_vit uuid; p_cough uuid;
  c1 uuid; c2 uuid; c3 uuid; c4 uuid; c5 uuid;
begin
  if coalesce(current_setting('app.allow_demo_seed', true), '') <> 'on' then
    raise exception 'DEMO_SEED_BLOCKED: this file creates fictional demo users and data. Never run it on a production project. For a development project run  set app.allow_demo_seed = ''on'';  first.';
  end if;
  select id into v_user from auth.users where lower(email) = 'demo@javian.test';
  if v_user is null then raise notice 'Seed skipped: sign up demo@javian.test first.'; return; end if;
  if exists (select 1 from organizations where name = 'Demo Pharma Distributors') then raise notice 'Seed skipped: already loaded.'; return; end if;

  perform set_config('request.jwt.claims', json_build_object('sub', v_user)::text, true);
  v_org := create_organization('Demo Pharma Distributors', '24', '24AAAAA0000A1Z5', 'GJ-DEMO-WS-0001', 'Ahmedabad Main', 'AHM', 'both');
  select id into v_branch from branches where org_id = v_org;
  update organizations set address = 'Demo Estate, Ahmedabad, Gujarat', phone = '9800000000' where id = v_org;

  insert into suppliers (org_id, name, gstin, state_code, phone) values
    (v_org, 'Demo Pharma Mfg Ltd', '24AAAAB1111B1Z5', '24', '9811111111') returning id into v_sup1;
  insert into suppliers (org_id, name, state_code) values (v_org, 'Sample Healthcare Pvt Ltd', '27') returning id into v_sup2;

  insert into products (org_id, brand_name, generic_name, composition, strength, dosage_form, manufacturer, hsn_code, gst_rate, pack_size, reorder_level) values
    (v_org, 'Febrinil', 'Paracetamol', 'Paracetamol 500mg', '500mg', 'Tablet', 'Demo Pharma Mfg', '30049099', 12, '10 tabs', 200) returning id into p_para;
  insert into products (org_id, brand_name, generic_name, composition, strength, dosage_form, manufacturer, hsn_code, gst_rate, pack_size, reorder_level) values
    (v_org, 'Amoxiplus', 'Amoxicillin', 'Amoxicillin 250mg', '250mg', 'Capsule', 'Sample Healthcare', '30041010', 12, '10 caps', 100) returning id into p_amox;
  insert into products (org_id, brand_name, generic_name, composition, strength, dosage_form, manufacturer, hsn_code, gst_rate, pack_size, reorder_level) values
    (v_org, 'Azithra', 'Azithromycin', 'Azithromycin 500mg', '500mg', 'Tablet', 'Demo Pharma Mfg', '30042019', 12, '3 tabs', 60) returning id into p_azi;
  insert into products (org_id, brand_name, generic_name, composition, strength, dosage_form, manufacturer, hsn_code, gst_rate, pack_size, reorder_level) values
    (v_org, 'Omeprex', 'Omeprazole', 'Omeprazole 20mg', '20mg', 'Capsule', 'Sample Healthcare', '30049099', 12, '15 caps', 100) returning id into p_ome;
  insert into products (org_id, brand_name, generic_name, composition, strength, dosage_form, manufacturer, hsn_code, gst_rate, pack_size, reorder_level) values
    (v_org, 'Cetrizine-D', 'Cetirizine', 'Cetirizine 10mg', '10mg', 'Tablet', 'Demo Pharma Mfg', '30049099', 12, '10 tabs', 150) returning id into p_cet;
  insert into products (org_id, brand_name, generic_name, composition, strength, dosage_form, manufacturer, hsn_code, gst_rate, pack_size, reorder_level) values
    (v_org, 'Metfomin SR', 'Metformin', 'Metformin 500mg', '500mg', 'Tablet', 'Sample Healthcare', '30049099', 5, '10 tabs', 120) returning id into p_met;
  insert into products (org_id, brand_name, generic_name, composition, strength, dosage_form, manufacturer, hsn_code, gst_rate, pack_size, reorder_level) values
    (v_org, 'Vitamax C', 'Vitamin C', 'Ascorbic acid 500mg', '500mg', 'Chewable tablet', 'Demo Pharma Mfg', '21069099', 18, '15 tabs', 80) returning id into p_vit;
  insert into products (org_id, brand_name, generic_name, composition, strength, dosage_form, manufacturer, hsn_code, gst_rate, pack_size, reorder_level) values
    (v_org, 'Coughrelief', 'Dextromethorphan', 'Dextromethorphan 10mg/5ml', '100ml', 'Syrup', 'Sample Healthcare', '30049099', 12, '100 ml', 50) returning id into p_cough;

  update products set drug_schedule = 'H' where id in (p_amox, p_azi);   -- antibiotics: prescription-only (Schedule H)

  insert into product_aliases (org_id, product_id, alias) values (v_org, p_para, 'paracetamol 500'), (v_org, p_para, 'fever tablet');
  insert into product_barcodes (org_id, product_id, barcode) values (v_org, p_para, '8900000000017'), (v_org, p_amox, '8900000000024');

  insert into trade_schemes (org_id, product_id, name, buy_qty, free_qty) values (v_org, p_para, '10+1', 10, 1), (v_org, null, '20+2 (any)', 20, 2);

  insert into customers (org_id, name, phone, gstin, state_code, address, credit_limit, credit_days) values
    (v_org, 'Shree Ram Medical', '9822222222', null, '24', 'Navrangpura, Ahmedabad', 25000, 30) returning id into c1;
  insert into customers (org_id, name, phone, state_code, address, credit_limit, credit_days) values
    (v_org, 'City Care Pharmacy', '9833333333', '24', 'Satellite, Ahmedabad', 10000, 15) returning id into c2;
  insert into customers (org_id, name, phone, state_code, address, credit_limit, credit_days) values
    (v_org, 'Lifeline Chemists', '9844444444', '24', 'Maninagar, Ahmedabad', 0, 30) returning id into c3;
  insert into customers (org_id, name, phone, state_code, address, credit_limit, credit_days) values
    (v_org, 'Mumbai Wellness Stores', '9855555555', '27', 'Andheri, Mumbai', 50000, 45) returning id into c4;
  insert into customers (org_id, name, phone, state_code, address, credit_limit, credit_days) values
    (v_org, 'Tiny Tots Medical', '9866666666', '24', 'Vastrapur, Ahmedabad', 3000, 7) returning id into c5;

  -- fictional drug licence numbers (required to sell Schedule H items)
  update customers set drug_license_no = 'GJ-DEMO-R-' || (1000 + abs(hashtext(name)) % 9000) where org_id = v_org and id <> c5;   -- c5 deliberately has none
  update suppliers set drug_license_no = 'GJ-DEMO-W-0001' where id = v_sup1;

  -- opening stock: a mix of long-dated, soon-to-expire (60/90-day alerts) and already expired lots
  perform receive_stock(v_branch, 'opening', null, null, null, jsonb_build_array(
    jsonb_build_object('product_id', p_para, 'batch_no', 'FB2401', 'expiry_date', current_date + 45,  'mrp', 30,  'ptr', 22,  'cost', 17, 'qty', 300),
    jsonb_build_object('product_id', p_para, 'batch_no', 'FB2503', 'expiry_date', current_date + 400, 'mrp', 32,  'ptr', 23,  'cost', 18, 'qty', 800),
    jsonb_build_object('product_id', p_para, 'batch_no', 'FB2209', 'expiry_date', current_date - 20,  'mrp', 28,  'ptr', 20,  'cost', 15, 'qty', 120),
    jsonb_build_object('product_id', p_amox, 'batch_no', 'AX2502', 'expiry_date', current_date + 80,  'mrp', 95,  'ptr', 70,  'cost', 55, 'qty', 150),
    jsonb_build_object('product_id', p_amox, 'batch_no', 'AX2506', 'expiry_date', current_date + 500, 'mrp', 98,  'ptr', 72,  'cost', 56, 'qty', 400),
    jsonb_build_object('product_id', p_azi,  'batch_no', 'AZ2504', 'expiry_date', current_date + 300, 'mrp', 120, 'ptr', 88,  'cost', 70, 'qty', 90),
    jsonb_build_object('product_id', p_ome,  'batch_no', 'OM2505', 'expiry_date', current_date + 600, 'mrp', 85,  'ptr', 62,  'cost', 48, 'qty', 40),
    jsonb_build_object('product_id', p_cet,  'batch_no', 'CT2501', 'expiry_date', current_date + 250, 'mrp', 45,  'ptr', 33,  'cost', 25, 'qty', 500),
    jsonb_build_object('product_id', p_met,  'batch_no', 'MF2502', 'expiry_date', current_date + 700, 'mrp', 38,  'ptr', 28,  'cost', 21, 'qty', 600),
    jsonb_build_object('product_id', p_vit,  'batch_no', 'VC2503', 'expiry_date', current_date + 55,  'mrp', 60,  'ptr', 44,  'cost', 33, 'qty', 70),
    jsonb_build_object('product_id', p_cough,'batch_no', 'CR2504', 'expiry_date', current_date + 365, 'mrp', 110, 'ptr', 81,  'cost', 62, 'qty', 25)));

  perform set_opening_balance(c1, 4200, current_date - 30);
  perform set_opening_balance(c2, 9500, current_date - 30);   -- close to its 10,000 limit: good for credit-warning demos

  -- a purchase and some sales so the dashboard has data on first load
  perform receive_stock(v_branch, 'purchase', v_sup1, 'DPM/24-25/0042', current_date - 2, jsonb_build_array(
    jsonb_build_object('product_id', p_ome, 'batch_no', 'OM2507', 'expiry_date', current_date + 640, 'mrp', 86, 'ptr', 63, 'cost', 49, 'qty', 200, 'free_qty', 20)));

  perform finalize_invoice(v_branch, c1, jsonb_build_array(
    jsonb_build_object('product_id', p_para, 'qty', 100, 'free_qty', 10), jsonb_build_object('product_id', p_amox, 'qty', 20, 'discount_pct', 5)), 'seed-invoice-0001');
  perform finalize_invoice(v_branch, c4, jsonb_build_array(
    jsonb_build_object('product_id', p_azi, 'qty', 30), jsonb_build_object('product_id', p_met, 'qty', 100)), 'seed-invoice-0002');
  perform finalize_invoice(v_branch, c3, jsonb_build_array(jsonb_build_object('product_id', p_cet, 'qty', 60)), 'seed-invoice-0003');
  -- two counter (retail POS) sales: an OTC item at MRP incl. GST, and a Schedule H item with prescription details
  perform finalize_retail_sale(v_branch, jsonb_build_array(jsonb_build_object('product_id', p_cet, 'qty', 2)),
          jsonb_build_array(jsonb_build_object('method', 'cash', 'amount', 90)), 'seed-retail-0001');
  perform finalize_retail_sale(v_branch, jsonb_build_array(jsonb_build_object('product_id', p_azi, 'qty', 1)),
          jsonb_build_array(jsonb_build_object('method', 'upi', 'amount', 120, 'reference', 'UPI-DEMO-3')), 'seed-retail-0002',
          jsonb_build_object('name', 'Demo Patient', 'age', 41), jsonb_build_object('name', 'Dr Demo Mehta', 'reg_no', 'GMC-DEMO-0001'));
  -- back-dated sales so Inventory Intelligence has real history to work from (and some invoices are overdue for the Collections demo)
  update batches set created_at = now() - interval '90 days' where org_id = v_org;
  perform finalize_invoice(v_branch, c3, jsonb_build_array(jsonb_build_object('product_id', p_cough, 'qty', 12), jsonb_build_object('product_id', p_vit, 'qty', 30)), 'seed-hist-0001', current_date - 40);
  perform finalize_invoice(v_branch, c3, jsonb_build_array(jsonb_build_object('product_id', p_cough, 'qty', 10), jsonb_build_object('product_id', p_vit, 'qty', 25)), 'seed-hist-0002', current_date - 20);
  perform finalize_invoice(v_branch, c4, jsonb_build_array(jsonb_build_object('product_id', p_ome, 'qty', 90), jsonb_build_object('product_id', p_cet, 'qty', 120)), 'seed-hist-0003', current_date - 12);
  update suppliers set lead_time_days = 5 where id = v_sup1;
  update suppliers set lead_time_days = 10 where id = v_sup2;
  update products set preferred_supplier_id = v_sup1 where id in (p_para, p_azi, p_cet, p_vit);
  update products set preferred_supplier_id = v_sup2 where id in (p_amox, p_ome, p_met, p_cough);
  update products set order_multiple = 10 where id in (p_cough, p_vit);
  update products set reorder_level = 40 where id in (p_cough, p_vit);
  perform record_payment(c1, 3000, 'upi', 'UTR-DEMO-1', current_date, 'seed-payment-0001');
  perform record_payment(c4, 2500, 'bank', 'NEFT-DEMO-2', current_date, 'seed-payment-0002');

  raise notice 'Seed complete for organization %', v_org;
end $$;
