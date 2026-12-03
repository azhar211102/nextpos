-- NEXTPOS — fungsi bisnis (RPC). Semua SECURITY DEFINER dengan search_path kosong dan pemeriksaan otorisasi eksplisit.
-- Kesalahan memakai errcode P0001; message = kode (mis. INSUFFICIENT_STOCK), detail = informasi tambahan.

-- ---------------------------------------------------------------- nomor transaksi
create or replace function public.next_transaction_number(p_store uuid, p_fmt text, p_tz text)
returns text language plpgsql security definer set search_path = '' as $$
declare
  v_local timestamp := now() at time zone p_tz;
  v_scope date;
  v_n integer;
  v_out text := p_fmt;
  v_digits integer;
begin
  v_scope := case
    when p_fmt ~ '\{(DD|YYMMDD|YYYYMMDD)\}' then v_local::date
    when p_fmt ~ '\{MM\}' then date_trunc('month', v_local)::date
    when p_fmt ~ '\{(YYYY|YY)\}' then date_trunc('year', v_local)::date
    else date '2000-01-01' end;
  insert into public.store_counters as c (store_id, scope, last_number) values (p_store, v_scope, 1)
  on conflict (store_id, scope) do update set last_number = c.last_number + 1
  returning c.last_number into v_n;
  v_out := replace(v_out, '{YYYYMMDD}', to_char(v_local, 'YYYYMMDD'));
  v_out := replace(v_out, '{YYMMDD}', to_char(v_local, 'YYMMDD'));
  v_out := replace(v_out, '{YYYY}', to_char(v_local, 'YYYY'));
  v_out := replace(v_out, '{YY}', to_char(v_local, 'YY'));
  v_out := replace(v_out, '{MM}', to_char(v_local, 'MM'));
  v_out := replace(v_out, '{DD}', to_char(v_local, 'DD'));
  v_digits := coalesce(nullif(substring(v_out from '\{SEQ([0-9])\}'), '')::integer, 1);
  return regexp_replace(v_out, '\{SEQ[0-9]?\}', lpad(v_n::text, v_digits, '0'));
end $$;
revoke all on function public.next_transaction_number(uuid, text, text) from public, anon, authenticated;

-- ---------------------------------------------------------------- struk
create or replace function public.get_receipt(p_transaction_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  t public.transactions%rowtype;
  s public.store_settings%rowtype;
begin
  select * into t from public.transactions where id = p_transaction_id;
  if not found or public.store_role(t.store_id) is null then
    raise exception using errcode = 'P0001', message = 'TRANSACTION_NOT_FOUND';
  end if;
  select * into s from public.store_settings where store_id = t.store_id;
  return jsonb_build_object(
    'transaction', to_jsonb(t) - 'idempotency_key',
    'items', (select coalesce(jsonb_agg(to_jsonb(i) order by i.product_name), '[]'::jsonb) from public.transaction_items i where i.transaction_id = t.id),
    'payment', (select to_jsonb(p) from public.payments p where p.transaction_id = t.id order by p.created_at limit 1),
    'store', jsonb_build_object('name', s.store_name, 'address', s.address, 'phone', s.phone, 'currency', s.currency,
                                'receipt_footer', s.receipt_footer, 'tax_percentage', s.tax_percentage, 'service_percentage', s.service_percentage),
    'cashier_name', (select full_name from public.user_profiles where id = t.cashier_id),
    'customer_name', (select name from public.customers where id = t.customer_id)
  );
end $$;

-- ---------------------------------------------------------------- CHECKOUT (atomik)
create or replace function public.checkout(
  p_store_id uuid,
  p_items jsonb,
  p_payment jsonb,
  p_customer_id uuid default null,
  p_promotion_id uuid default null,
  p_manual_discount jsonb default null,
  p_idempotency_key text default null,
  p_notes text default ''
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_role public.app_role;
  s public.store_settings%rowtype;
  v_existing uuid;
  r record;
  e jsonb;
  prod public.products%rowtype;
  promo public.promotions%rowtype;
  v_lines jsonb := '[]'::jsonb;
  line jsonb;
  v_today date;
  v_subtotal numeric := 0;
  v_eligible numeric := 0;
  v_elig_count integer := 0;
  v_elig_idx integer := 0;
  v_discount numeric := 0;
  v_service numeric;
  v_tax numeric;
  v_total numeric;
  v_dtype text;
  v_dval numeric;
  v_method public.payment_method;
  v_paid numeric;
  v_change numeric := 0;
  v_ref text;
  v_number text;
  v_txn uuid;
  v_remaining numeric;
  v_gross numeric;
  v_ldisc numeric;
  v_qty integer;
  v_is_elig boolean;
begin
  if v_uid is null then raise exception using errcode = 'P0001', message = 'UNAUTHENTICATED'; end if;
  v_role := public.store_role(p_store_id);
  if v_role is null then raise exception using errcode = 'P0001', message = 'FORBIDDEN'; end if;
  if p_idempotency_key is null or length(trim(p_idempotency_key)) < 8 or length(p_idempotency_key) > 100 then
    raise exception using errcode = 'P0001', message = 'IDEMPOTENCY_KEY_REQUIRED';
  end if;

  -- serialkan permintaan dengan kunci yang sama, lalu kembalikan hasil lama bila sudah ada
  perform pg_advisory_xact_lock(hashtextextended(p_store_id::text || ':' || p_idempotency_key, 0));
  select id into v_existing from public.transactions where store_id = p_store_id and idempotency_key = p_idempotency_key;
  if found then return public.get_receipt(v_existing) || jsonb_build_object('replayed', true); end if;

  select * into s from public.store_settings where store_id = p_store_id;
  if not found then raise exception using errcode = 'P0001', message = 'STORE_NOT_CONFIGURED'; end if;
  v_today := (now() at time zone s.timezone)::date;

  -- validasi bentuk item
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 or jsonb_array_length(p_items) > 200 then
    raise exception using errcode = 'P0001', message = 'INVALID_ITEMS';
  end if;
  for e in select value from jsonb_array_elements(p_items) loop
    if jsonb_typeof(e) <> 'object' or coalesce(jsonb_typeof(e -> 'quantity'), '') <> 'number'
       or coalesce(e ->> 'product_id', '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception using errcode = 'P0001', message = 'INVALID_ITEMS';
    end if;
    if (e ->> 'quantity')::numeric <> trunc((e ->> 'quantity')::numeric) or (e ->> 'quantity')::numeric <= 0
       or (e ->> 'quantity')::numeric > 100000 then
      raise exception using errcode = 'P0001', message = 'INVALID_QUANTITY';
    end if;
  end loop;

  if p_customer_id is not null and not exists (
    select 1 from public.customers c where c.id = p_customer_id and c.store_id = p_store_id and c.is_active) then
    raise exception using errcode = 'P0001', message = 'CUSTOMER_NOT_FOUND';
  end if;

  -- kunci produk (urut id agar tidak deadlock) dan ambil HARGA AKTUAL dari database
  for r in
    select (x.value ->> 'product_id')::uuid as pid, sum((x.value ->> 'quantity')::integer) as qty
      from jsonb_array_elements(p_items) x group by 1 order by 1
  loop
    select * into prod from public.products where id = r.pid and store_id = p_store_id for update;
    if not found then raise exception using errcode = 'P0001', message = 'PRODUCT_NOT_FOUND'; end if;
    if not prod.is_active then
      raise exception using errcode = 'P0001', message = 'PRODUCT_INACTIVE', detail = prod.name;
    end if;
    if r.qty > 100000 or prod.stock < r.qty then
      raise exception using errcode = 'P0001', message = 'INSUFFICIENT_STOCK', detail = prod.name;
    end if;
    v_lines := v_lines || jsonb_build_object('product_id', prod.id, 'name', prod.name, 'sku', prod.sku,
      'qty', r.qty, 'price', prod.selling_price, 'cost', prod.cost_price, 'stock', prod.stock, 'eligible', true);
    v_subtotal := v_subtotal + prod.selling_price * r.qty;
  end loop;
  if v_subtotal <= 0 then raise exception using errcode = 'P0001', message = 'INVALID_TOTAL'; end if;

  -- diskon: promo ATAU manual
  if p_promotion_id is not null and p_manual_discount is not null then
    raise exception using errcode = 'P0001', message = 'DISCOUNT_CONFLICT';
  end if;
  v_eligible := v_subtotal;
  if p_promotion_id is not null then
    select * into promo from public.promotions where id = p_promotion_id and store_id = p_store_id;
    if not found or not promo.is_active then raise exception using errcode = 'P0001', message = 'PROMO_INVALID'; end if;
    if v_today < promo.starts_on or v_today > promo.ends_on then
      raise exception using errcode = 'P0001', message = 'PROMO_EXPIRED';
    end if;
    if v_subtotal < promo.min_subtotal then
      raise exception using errcode = 'P0001', message = 'PROMO_MIN_SUBTOTAL', detail = promo.min_subtotal::text;
    end if;
    if not promo.applies_to_all then
      v_eligible := 0;
      v_lines := (
        select coalesce(jsonb_agg(
          l || jsonb_build_object('eligible', exists (
            select 1 from public.promotion_products pp
             where pp.promotion_id = promo.id and pp.product_id = (l ->> 'product_id')::uuid)) order by ord), '[]'::jsonb)
        from jsonb_array_elements(v_lines) with ordinality as t(l, ord));
      select coalesce(sum((l ->> 'price')::numeric * (l ->> 'qty')::integer), 0) into v_eligible
        from jsonb_array_elements(v_lines) l where (l ->> 'eligible')::boolean;
      if v_eligible <= 0 then raise exception using errcode = 'P0001', message = 'PROMO_NOT_APPLICABLE'; end if;
    end if;
    v_discount := case promo.discount_type
      when 'percent' then round(v_eligible * promo.discount_value / 100)
      else least(promo.discount_value, v_eligible) end;
  elsif p_manual_discount is not null then
    begin
      v_dtype := p_manual_discount ->> 'type';
      v_dval := coalesce((p_manual_discount ->> 'value')::numeric, 0);
    exception when others then
      raise exception using errcode = 'P0001', message = 'INVALID_DISCOUNT';
    end;
    if v_dtype not in ('percent', 'fixed') or v_dval < 0 or (v_dtype = 'percent' and v_dval > 100) then
      raise exception using errcode = 'P0001', message = 'INVALID_DISCOUNT';
    end if;
    v_discount := case v_dtype when 'percent' then round(v_subtotal * v_dval / 100) else round(v_dval) end;
    if v_discount > v_subtotal then raise exception using errcode = 'P0001', message = 'DISCOUNT_TOO_LARGE'; end if;
    if v_role = 'cashier' and v_discount > round(v_subtotal * s.cashier_max_discount_percent / 100) then
      raise exception using errcode = 'P0001', message = 'DISCOUNT_NOT_ALLOWED', detail = s.cashier_max_discount_percent::text;
    end if;
  end if;

  v_service := round((v_subtotal - v_discount) * s.service_percentage / 100);
  v_tax := round((v_subtotal - v_discount + v_service) * s.tax_percentage / 100);
  v_total := v_subtotal - v_discount + v_service + v_tax;
  if v_total <= 0 then raise exception using errcode = 'P0001', message = 'INVALID_TOTAL'; end if;

  -- pembayaran (debit/kredit/QRIS = simulasi)
  begin
    v_method := (p_payment ->> 'method')::public.payment_method;
  exception when others then
    raise exception using errcode = 'P0001', message = 'INVALID_PAYMENT_METHOD';
  end;
  if v_method = 'cash' then
    begin
      v_paid := (p_payment ->> 'amount_paid')::numeric;
    exception when others then
      raise exception using errcode = 'P0001', message = 'INVALID_PAYMENT';
    end;
    if v_paid is null or v_paid > 10000000000 then raise exception using errcode = 'P0001', message = 'INVALID_PAYMENT'; end if;
    if v_paid < v_total then
      raise exception using errcode = 'P0001', message = 'INSUFFICIENT_PAYMENT', detail = (v_total - v_paid)::text;
    end if;
    v_change := v_paid - v_total;
    v_ref := null;
  else
    v_paid := v_total;
    v_ref := coalesce(nullif(left(trim(coalesce(p_payment ->> 'reference', '')), 60), ''),
                      'SIM-' || upper(left(replace(gen_random_uuid()::text, '-', ''), 10)));
  end if;

  v_number := public.next_transaction_number(p_store_id, s.transaction_number_format, s.timezone);
  insert into public.transactions (transaction_number, store_id, cashier_id, customer_id, promotion_id, subtotal, discount,
                                   service_charge, tax, total, idempotency_key, notes)
  values (v_number, p_store_id, v_uid, p_customer_id, p_promotion_id, v_subtotal, v_discount, v_service, v_tax, v_total,
          p_idempotency_key, left(coalesce(p_notes, ''), 500))
  returning id into v_txn;

  insert into public.payments (transaction_id, payment_method, amount_paid, change_amount, payment_reference)
  values (v_txn, v_method, v_paid, v_change, v_ref);

  -- baris transaksi (snapshot), alokasi diskon pro-rata pada baris yang berhak, stok dan pergerakan stok
  select count(*) into v_elig_count from jsonb_array_elements(v_lines) l where (l ->> 'eligible')::boolean;
  v_remaining := v_discount;
  for line in select value from jsonb_array_elements(v_lines) loop
    v_qty := (line ->> 'qty')::integer;
    v_gross := (line ->> 'price')::numeric * v_qty;
    v_is_elig := (line ->> 'eligible')::boolean;
    v_ldisc := 0;
    if v_is_elig and v_discount > 0 then
      v_elig_idx := v_elig_idx + 1;
      v_ldisc := case when v_elig_idx = v_elig_count then v_remaining
                      else least(v_remaining, round(v_discount * v_gross / v_eligible)) end;
      v_ldisc := least(v_ldisc, v_gross);
      v_remaining := v_remaining - v_ldisc;
    end if;
    insert into public.transaction_items (transaction_id, product_id, product_name, sku, quantity, unit_price, unit_cost, discount, subtotal)
    values (v_txn, (line ->> 'product_id')::uuid, line ->> 'name', line ->> 'sku', v_qty,
            (line ->> 'price')::numeric, (line ->> 'cost')::numeric, v_ldisc, v_gross - v_ldisc);
    update public.products set stock = stock - v_qty where id = (line ->> 'product_id')::uuid;
    insert into public.stock_movements (store_id, product_id, movement_type, quantity, stock_before, stock_after, reason, reference_id, created_by)
    values (p_store_id, (line ->> 'product_id')::uuid, 'sale', -v_qty, (line ->> 'stock')::integer,
            (line ->> 'stock')::integer - v_qty, v_number, v_txn, v_uid);
  end loop;

  return public.get_receipt(v_txn) || jsonb_build_object('replayed', false);
end $$;

-- ---------------------------------------------------------------- REFUND (atomik, parsial atau penuh)
create or replace function public.refund_transaction(
  p_transaction_id uuid,
  p_items jsonb,
  p_reason text,
  p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  t public.transactions%rowtype;
  v_role public.app_role;
  v_existing uuid;
  e jsonb;
  r record;
  ti public.transaction_items%rowtype;
  v_refund uuid;
  v_sum_net numeric;
  v_amount numeric := 0;
  v_line numeric;
  v_all_done boolean;
  v_prod_stock integer;
begin
  if v_uid is null then raise exception using errcode = 'P0001', message = 'UNAUTHENTICATED'; end if;
  select * into t from public.transactions where id = p_transaction_id for update;
  if not found then raise exception using errcode = 'P0001', message = 'TRANSACTION_NOT_FOUND'; end if;
  v_role := public.store_role(t.store_id);
  if v_role is null or v_role not in ('owner', 'admin', 'manager') then
    raise exception using errcode = 'P0001', message = 'FORBIDDEN';
  end if;
  if p_reason is null or length(trim(p_reason)) = 0 or length(p_reason) > 300 then
    raise exception using errcode = 'P0001', message = 'REASON_REQUIRED';
  end if;
  if p_idempotency_key is null or length(trim(p_idempotency_key)) < 8 or length(p_idempotency_key) > 100 then
    raise exception using errcode = 'P0001', message = 'IDEMPOTENCY_KEY_REQUIRED';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(t.store_id::text || ':refund:' || p_idempotency_key, 0));
  select id into v_existing from public.refunds where store_id = t.store_id and idempotency_key = p_idempotency_key;
  if found then
    return jsonb_build_object('refund_id', v_existing, 'replayed', true, 'receipt', public.get_receipt(t.id));
  end if;
  if t.transaction_status = 'refunded' then
    raise exception using errcode = 'P0001', message = 'ALREADY_REFUNDED';
  end if;

  -- p_items null = refund seluruh sisa
  if p_items is null then
    p_items := (select coalesce(jsonb_agg(jsonb_build_object('transaction_item_id', i.id, 'quantity', i.quantity - i.refunded_quantity)), '[]'::jsonb)
                  from public.transaction_items i where i.transaction_id = t.id and i.quantity > i.refunded_quantity);
  end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception using errcode = 'P0001', message = 'INVALID_ITEMS';
  end if;
  for e in select value from jsonb_array_elements(p_items) loop
    if jsonb_typeof(e) <> 'object' or coalesce(jsonb_typeof(e -> 'quantity'), '') <> 'number'
       or coalesce(e ->> 'transaction_item_id', '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception using errcode = 'P0001', message = 'INVALID_ITEMS';
    end if;
    if (e ->> 'quantity')::numeric <> trunc((e ->> 'quantity')::numeric) or (e ->> 'quantity')::numeric <= 0 then
      raise exception using errcode = 'P0001', message = 'INVALID_QUANTITY';
    end if;
  end loop;

  select sum(subtotal) into v_sum_net from public.transaction_items where transaction_id = t.id;
  insert into public.refunds (transaction_id, store_id, reason, total, idempotency_key, created_by)
  values (t.id, t.store_id, trim(p_reason), 1, p_idempotency_key, v_uid)
  returning id into v_refund;

  for r in
    select (x.value ->> 'transaction_item_id')::uuid as item_id, sum((x.value ->> 'quantity')::integer) as qty
      from jsonb_array_elements(p_items) x group by 1 order by 1
  loop
    select * into ti from public.transaction_items where id = r.item_id and transaction_id = t.id for update;
    if not found then raise exception using errcode = 'P0001', message = 'ITEM_NOT_IN_TRANSACTION'; end if;
    if r.qty > ti.quantity - ti.refunded_quantity then
      raise exception using errcode = 'P0001', message = 'REFUND_EXCEEDS_PURCHASED', detail = ti.product_name;
    end if;
    -- nilai baris = porsi netto baris × (total / netto semua baris), sehingga ikut menanggung pajak dan layanan secara proporsional
    v_line := round(round(ti.subtotal * r.qty / ti.quantity) * t.total / nullif(v_sum_net, 0));
    v_amount := v_amount + v_line;
    insert into public.refund_items (refund_id, transaction_item_id, quantity, amount) values (v_refund, ti.id, r.qty, v_line);
    update public.transaction_items set refunded_quantity = refunded_quantity + r.qty where id = ti.id;
    select stock into v_prod_stock from public.products where id = ti.product_id for update;
    update public.products set stock = stock + r.qty where id = ti.product_id;
    insert into public.stock_movements (store_id, product_id, movement_type, quantity, stock_before, stock_after, reason, reference_id, created_by)
    values (t.store_id, ti.product_id, 'return', r.qty, v_prod_stock, v_prod_stock + r.qty, 'Refund ' || t.transaction_number, v_refund, v_uid);
  end loop;

  select not exists (select 1 from public.transaction_items where transaction_id = t.id and quantity > refunded_quantity) into v_all_done;
  if v_all_done then
    -- refund terakhir menyerap selisih pembulatan agar total refund tepat sama dengan total transaksi
    v_amount := t.total - t.refunded_total;
    update public.refund_items set amount = amount + (v_amount - (select sum(amount) from public.refund_items where refund_id = v_refund))
     where id = (select id from public.refund_items where refund_id = v_refund order by amount desc, id limit 1);
  end if;
  v_amount := least(v_amount, t.total - t.refunded_total);
  if v_amount <= 0 then raise exception using errcode = 'P0001', message = 'NOTHING_TO_REFUND'; end if;

  update public.refunds set total = v_amount where id = v_refund;
  update public.transactions set refunded_total = refunded_total + v_amount,
         transaction_status = case when v_all_done then 'refunded'::public.transaction_status else 'partially_refunded'::public.transaction_status end
   where id = t.id;
  insert into public.audit_logs (organization_id, store_id, actor_id, action, entity, entity_id, new_data)
  values (public.store_org(t.store_id), t.store_id, v_uid, 'refund', 'transactions', t.id,
          jsonb_build_object('refund_id', v_refund, 'amount', v_amount, 'reason', trim(p_reason), 'transaction_number', t.transaction_number));

  return jsonb_build_object('refund_id', v_refund, 'amount', v_amount, 'replayed', false, 'receipt', public.get_receipt(t.id));
end $$;

-- ---------------------------------------------------------------- stok manual
-- stock_in / stock_out: p_quantity > 0 (jumlah). adjustment: p_quantity = stok sebenarnya (stok opname, >= 0).
create or replace function public.adjust_stock(p_product_id uuid, p_type public.movement_type, p_quantity integer, p_reason text default '')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  prod public.products%rowtype;
  v_after integer;
  v_delta integer;
  v_movement uuid;
begin
  if v_uid is null then raise exception using errcode = 'P0001', message = 'UNAUTHENTICATED'; end if;
  select * into prod from public.products where id = p_product_id for update;
  if not found or not public.has_store_role(prod.store_id, array['owner', 'admin', 'manager']::public.app_role[]) then
    raise exception using errcode = 'P0001', message = 'FORBIDDEN';
  end if;
  if p_type not in ('stock_in', 'stock_out', 'adjustment') then
    raise exception using errcode = 'P0001', message = 'INVALID_MOVEMENT_TYPE';
  end if;
  if p_quantity is null or p_quantity < 0 or p_quantity > 10000000 or (p_type <> 'adjustment' and p_quantity = 0) then
    raise exception using errcode = 'P0001', message = 'INVALID_QUANTITY';
  end if;
  v_after := case p_type when 'stock_in' then prod.stock + p_quantity
                         when 'stock_out' then prod.stock - p_quantity
                         else p_quantity end;
  if v_after < 0 then raise exception using errcode = 'P0001', message = 'INSUFFICIENT_STOCK', detail = prod.name; end if;
  v_delta := v_after - prod.stock;
  if v_delta = 0 then raise exception using errcode = 'P0001', message = 'STOCK_UNCHANGED'; end if;

  update public.products set stock = v_after where id = prod.id;
  insert into public.stock_movements (store_id, product_id, movement_type, quantity, stock_before, stock_after, reason, created_by)
  values (prod.store_id, prod.id, p_type, v_delta, prod.stock, v_after, left(coalesce(p_reason, ''), 300), v_uid)
  returning id into v_movement;
  insert into public.inventory_adjustments (store_id, product_id, movement_id, mode, quantity, reason, created_by)
  values (prod.store_id, prod.id, v_movement, p_type, v_delta, left(coalesce(p_reason, ''), 300), v_uid);
  insert into public.audit_logs (organization_id, store_id, actor_id, action, entity, entity_id, old_data, new_data)
  values (public.store_org(prod.store_id), prod.store_id, v_uid, 'stock_adjust', 'products', prod.id,
          jsonb_build_object('stock', prod.stock), jsonb_build_object('stock', v_after, 'type', p_type, 'reason', left(coalesce(p_reason, ''), 300)));
  return jsonb_build_object('product_id', prod.id, 'stock_before', prod.stock, 'stock_after', v_after, 'movement_id', v_movement);
end $$;

-- ---------------------------------------------------------------- organisasi, toko, anggota
create or replace function public.create_organization(p_org_name text, p_store_name text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_org uuid;
  v_store uuid;
begin
  if v_uid is null then raise exception using errcode = 'P0001', message = 'UNAUTHENTICATED'; end if;
  if coalesce(length(trim(p_org_name)), 0) = 0 or coalesce(length(trim(p_store_name)), 0) = 0 then
    raise exception using errcode = 'P0001', message = 'NAME_REQUIRED';
  end if;
  if (select count(*) from public.store_members where user_id = v_uid and role = 'owner') >= 5 then
    raise exception using errcode = 'P0001', message = 'ORGANIZATION_LIMIT';
  end if;
  insert into public.organizations (name) values (trim(p_org_name)) returning id into v_org;
  insert into public.stores (organization_id, name, code) values (v_org, trim(p_store_name), 'utama') returning id into v_store;
  insert into public.store_members (user_id, organization_id, store_id, role) values (v_uid, v_org, v_store, 'owner');
  insert into public.store_settings (store_id, store_name) values (v_store, trim(p_store_name));
  insert into public.categories (store_id, name) values (v_store, 'Umum');
  return jsonb_build_object('organization_id', v_org, 'store_id', v_store);
end $$;

create or replace function public.create_store(p_org uuid, p_name text, p_code text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_store uuid;
begin
  if auth.uid() is null or not public.is_org_owner(p_org) then raise exception using errcode = 'P0001', message = 'FORBIDDEN'; end if;
  if coalesce(length(trim(p_name)), 0) = 0 then raise exception using errcode = 'P0001', message = 'NAME_REQUIRED'; end if;
  insert into public.stores (organization_id, name, code) values (p_org, trim(p_name), p_code) returning id into v_store;
  insert into public.store_settings (store_id, store_name) values (v_store, trim(p_name));
  insert into public.categories (store_id, name) values (v_store, 'Umum');
  return v_store;
end $$;

create or replace function public.add_store_member(p_store uuid, p_email text, p_role public.app_role)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_caller public.app_role := public.store_role(p_store);
  v_user uuid;
  v_id uuid;
begin
  if auth.uid() is null or v_caller is null or v_caller not in ('owner', 'admin') then
    raise exception using errcode = 'P0001', message = 'FORBIDDEN';
  end if;
  if v_caller = 'admin' and p_role in ('owner', 'admin') then
    raise exception using errcode = 'P0001', message = 'FORBIDDEN';
  end if;
  select u.id into v_user from auth.users u where lower(u.email) = lower(trim(p_email)) limit 1;
  if v_user is null then raise exception using errcode = 'P0001', message = 'USER_NOT_FOUND'; end if;
  insert into public.user_profiles (id) values (v_user) on conflict (id) do nothing;
  insert into public.store_members (user_id, organization_id, store_id, role)
  values (v_user, public.store_org(p_store), p_store, p_role)
  on conflict (user_id, store_id) do update set role = excluded.role, is_active = true
  returning id into v_id;
  return v_id;
end $$;

create or replace function public.set_member_role(p_member uuid, p_role public.app_role)
returns void language plpgsql security definer set search_path = '' as $$
declare
  m public.store_members%rowtype;
  v_caller public.app_role;
begin
  select * into m from public.store_members where id = p_member for update;
  if not found then raise exception using errcode = 'P0001', message = 'MEMBER_NOT_FOUND'; end if;
  v_caller := public.store_role(m.store_id);
  if auth.uid() is null or v_caller is null or v_caller not in ('owner', 'admin') then
    raise exception using errcode = 'P0001', message = 'FORBIDDEN';
  end if;
  if v_caller = 'admin' and (m.role in ('owner', 'admin') or p_role in ('owner', 'admin')) then
    raise exception using errcode = 'P0001', message = 'FORBIDDEN';
  end if;
  if m.role = 'owner' and p_role <> 'owner' and not exists (
    select 1 from public.store_members o where o.organization_id = m.organization_id and o.role = 'owner' and o.is_active and o.id <> m.id) then
    raise exception using errcode = 'P0001', message = 'LAST_OWNER';
  end if;
  update public.store_members set role = p_role where id = p_member;
end $$;

create or replace function public.set_member_active(p_member uuid, p_active boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare
  m public.store_members%rowtype;
  v_caller public.app_role;
begin
  select * into m from public.store_members where id = p_member for update;
  if not found then raise exception using errcode = 'P0001', message = 'MEMBER_NOT_FOUND'; end if;
  v_caller := public.store_role(m.store_id);
  if auth.uid() is null or v_caller is null or v_caller not in ('owner', 'admin') then
    raise exception using errcode = 'P0001', message = 'FORBIDDEN';
  end if;
  if v_caller = 'admin' and m.role in ('owner', 'admin') then raise exception using errcode = 'P0001', message = 'FORBIDDEN'; end if;
  if m.user_id = auth.uid() and not p_active then raise exception using errcode = 'P0001', message = 'CANNOT_DEACTIVATE_SELF'; end if;
  if m.role = 'owner' and not p_active and not exists (
    select 1 from public.store_members o where o.organization_id = m.organization_id and o.role = 'owner' and o.is_active and o.id <> m.id) then
    raise exception using errcode = 'P0001', message = 'LAST_OWNER';
  end if;
  update public.store_members set is_active = p_active where id = p_member;
end $$;

-- ---------------------------------------------------------------- laporan
-- Tanggal dihitung pada zona waktu toko. p_from/p_to inklusif.
create or replace function public.report_summary(
  p_store uuid, p_from date, p_to date,
  p_cashier uuid default null, p_category uuid default null, p_product uuid default null
) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  s public.store_settings%rowtype;
  v_from timestamptz;
  v_to timestamptz;
  v_filtered boolean := p_category is not null or p_product is not null;
  v_unit text;
  v_result jsonb;
begin
  if auth.uid() is null or not public.has_store_role(p_store, array['owner', 'admin', 'manager']::public.app_role[]) then
    raise exception using errcode = 'P0001', message = 'FORBIDDEN';
  end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 400 then
    raise exception using errcode = 'P0001', message = 'INVALID_RANGE';
  end if;
  select * into s from public.store_settings where store_id = p_store;
  v_from := p_from::timestamp at time zone s.timezone;
  v_to := (p_to + 1)::timestamp at time zone s.timezone;
  v_unit := case when p_from = p_to then 'hour' else 'day' end;

  with itm as (
    select t.id as txn_id, t.created_at, t.cashier_id, ti.product_id, ti.product_name,
           ti.quantity - ti.refunded_quantity as qty,
           round(ti.subtotal * (ti.quantity - ti.refunded_quantity) / ti.quantity) as net,
           ti.unit_cost * (ti.quantity - ti.refunded_quantity) as cost
      from public.transactions t
      join public.transaction_items ti on ti.transaction_id = t.id
      join public.products p on p.id = ti.product_id
     where t.store_id = p_store and t.created_at >= v_from and t.created_at < v_to
       and (p_cashier is null or t.cashier_id = p_cashier)
       and (p_product is null or ti.product_id = p_product)
       and (p_category is null or p.category_id = p_category)
  ), txn as (
    select t.* from public.transactions t
     where t.store_id = p_store and t.created_at >= v_from and t.created_at < v_to
       and (p_cashier is null or t.cashier_id = p_cashier)
       and (not v_filtered or t.id in (select txn_id from itm))
  ), sales as (
    select case when v_filtered then (select coalesce(sum(net), 0) from itm)
                else (select coalesce(sum(total - refunded_total), 0) from txn) end as v
  ), cnt as (
    select case when v_filtered then (select count(distinct txn_id) from itm where qty > 0)
                else (select count(*) from txn where transaction_status <> 'refunded') end as v
  )
  select jsonb_build_object(
    'range', jsonb_build_object('from', p_from, 'to', p_to, 'unit', v_unit, 'timezone', s.timezone),
    'total_sales', (select v from sales),
    'transaction_count', (select v from cnt),
    'average_transaction', case when (select v from cnt) > 0 then round((select v from sales) / (select v from cnt)) else 0 end,
    'gross_profit', (select coalesce(sum(net - cost), 0) from itm),
    'discount_total', (select coalesce(sum(discount), 0) from txn),
    'tax_total', (select coalesce(sum(tax), 0) from txn),
    'refund_total', (select coalesce(sum(refunded_total), 0) from txn),
    'series', (select coalesce(jsonb_agg(jsonb_build_object('bucket', b, 'sales', v) order by b), '[]'::jsonb) from (
        select to_char(date_trunc(v_unit, x.created_at at time zone s.timezone), case v_unit when 'hour' then 'HH24":00"' else 'YYYY-MM-DD' end) as b,
               sum(x.val) as v
          from (select created_at, case when v_filtered then net else null end as val from itm where v_filtered
                union all
                select created_at, total - refunded_total from txn where not v_filtered) x
         group by 1) q),
    'top_products', (select coalesce(jsonb_agg(to_jsonb(q) order by q.quantity desc, q.revenue desc), '[]'::jsonb) from (
        select product_id, max(product_name) as name, sum(qty) as quantity, sum(net) as revenue
          from itm group by product_id having sum(qty) > 0 order by sum(qty) desc, sum(net) desc limit 10) q),
    'payment_methods', (select coalesce(jsonb_agg(to_jsonb(q) order by q.amount desc), '[]'::jsonb) from (
        select pm.payment_method as method, count(*) as transactions, sum(t.total - t.refunded_total) as amount
          from txn t join public.payments pm on pm.transaction_id = t.id
         where t.transaction_status <> 'refunded' group by pm.payment_method) q),
    'by_cashier', (select coalesce(jsonb_agg(to_jsonb(q) order by q.amount desc), '[]'::jsonb) from (
        select t.cashier_id, coalesce(max(up.full_name), '') as name, count(*) as transactions, sum(t.total - t.refunded_total) as amount
          from txn t join public.user_profiles up on up.id = t.cashier_id
         where t.transaction_status <> 'refunded' group by t.cashier_id) q)
  ) into v_result;
  return v_result;
end $$;

create or replace function public.report_stock(p_store uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or public.store_role(p_store) is null then
    raise exception using errcode = 'P0001', message = 'FORBIDDEN';
  end if;
  return (select jsonb_build_object(
    'total_products', count(*),
    'active_products', count(*) filter (where is_active),
    'total_units', coalesce(sum(stock) filter (where is_active), 0),
    'stock_value_cost', coalesce(sum(stock * cost_price) filter (where is_active), 0),
    'out_of_stock', count(*) filter (where is_active and stock = 0),
    'low_stock', count(*) filter (where is_active and stock > 0 and stock <= minimum_stock),
    'available', count(*) filter (where is_active and stock > minimum_stock))
    from public.products where store_id = p_store);
end $$;

-- ---------------------------------------------------------------- data demo (opsional, hanya owner/admin)
create or replace function public.load_demo_products(p_store uuid)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  v_cat_food uuid; v_cat_drink uuid; v_cat_snack uuid; v_cat_home uuid;
  v_n integer;
begin
  if auth.uid() is null or not public.has_store_role(p_store, array['owner', 'admin']::public.app_role[]) then
    raise exception using errcode = 'P0001', message = 'FORBIDDEN';
  end if;
  insert into public.categories (store_id, name) values (p_store, 'Makanan'), (p_store, 'Minuman'), (p_store, 'Camilan'), (p_store, 'Kebutuhan Harian')
  on conflict do nothing;
  select id into v_cat_food from public.categories where store_id = p_store and lower(name) = 'makanan';
  select id into v_cat_drink from public.categories where store_id = p_store and lower(name) = 'minuman';
  select id into v_cat_snack from public.categories where store_id = p_store and lower(name) = 'camilan';
  select id into v_cat_home from public.categories where store_id = p_store and lower(name) = 'kebutuhan harian';
  with ins as (
    insert into public.products (store_id, category_id, name, sku, barcode, cost_price, selling_price, stock, minimum_stock, is_favorite)
    values
      (p_store, v_cat_food, 'Indomie Goreng', 'DEMO-001', '8991234510000', 2800, 3500, 120, 20, true),
      (p_store, v_cat_food, 'Indomie Soto', 'DEMO-002', '8991234510137', 2650, 3300, 86, 20, false),
      (p_store, v_cat_food, 'Roti Cokelat', 'DEMO-003', '8991234510274', 4800, 6500, 24, 8, false),
      (p_store, v_cat_drink, 'Aqua 600ml', 'DEMO-004', '8991234510411', 2900, 4000, 98, 20, true),
      (p_store, v_cat_drink, 'Teh Pucuk', 'DEMO-006', '8991234510685', 3700, 5000, 64, 12, true),
      (p_store, v_cat_drink, 'Kopi Susu', 'DEMO-007', '8991234510822', 5900, 8500, 8, 12, false),
      (p_store, v_cat_snack, 'Snack Kentang', 'DEMO-010', '8991234511233', 8400, 11000, 36, 10, false),
      (p_store, v_cat_snack, 'Wafer Cokelat', 'DEMO-012', '8991234511507', 1800, 2500, 150, 30, true),
      (p_store, v_cat_home, 'Gula Pasir 1 Kg', 'DEMO-013', '8991234511644', 15200, 17500, 32, 10, false),
      (p_store, v_cat_home, 'Minyak Goreng 1 L', 'DEMO-014', '8991234511781', 16500, 19000, 28, 10, false)
    on conflict do nothing
    returning 1)
  select count(*) into v_n from ins;
  return v_n;
end $$;

-- ---------------------------------------------------------------- hak eksekusi
do $$
declare f text;
begin
  foreach f in array array[
    'get_receipt(uuid)',
    'checkout(uuid,jsonb,jsonb,uuid,uuid,jsonb,text,text)',
    'refund_transaction(uuid,jsonb,text,text)',
    'adjust_stock(uuid,public.movement_type,integer,text)',
    'create_organization(text,text)',
    'create_store(uuid,text,text)',
    'add_store_member(uuid,text,public.app_role)',
    'set_member_role(uuid,public.app_role)',
    'set_member_active(uuid,boolean)',
    'report_summary(uuid,date,date,uuid,uuid,uuid)',
    'report_stock(uuid)',
    'load_demo_products(uuid)']
  loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;
