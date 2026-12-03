-- NEXTPOS — meja, pesanan tersimpan (open order), dan antrean dapur.
-- Aman dijalankan pada project yang sudah berisi data: hanya menambah tabel/kolom/fungsi. Tidak mengubah checkout().
--
-- Alur: save_order (keranjang → pesanan terbuka, opsional dikirim ke dapur) → set_order_status (dapur)
--       → checkout_order (bayar; memanggil checkout() yang sama, lalu menandai pesanan lunas) atau cancel_order.
-- Stok dipotong saat pembayaran (checkout), bukan saat pesanan disimpan.

-- ---------------------------------------------------------------- meja
create table public.restaurant_tables (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores (id) on delete cascade,
  name text not null check (length(trim(name)) between 1 and 40),
  area text not null default 'Utama' check (length(trim(area)) between 1 and 40),
  seats integer not null default 4 check (seats between 1 and 50),
  created_at timestamptz not null default now()
);
create unique index restaurant_tables_name_uq on public.restaurant_tables (store_id, lower(trim(name)));

-- ---------------------------------------------------------------- pesanan
create table public.orders (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores (id) on delete cascade,
  order_number text not null check (length(order_number) between 1 and 20),
  order_type text not null default 'dine_in' check (order_type in ('dine_in', 'take_away', 'delivery')),
  table_id uuid references public.restaurant_tables (id) on delete set null,
  customer_id uuid references public.customers (id) on delete set null,
  state text not null default 'open' check (state in ('open', 'paid', 'cancelled')),
  kitchen_status text not null default 'new' check (kitchen_status in ('new', 'preparing', 'ready', 'served')),
  sent_to_kitchen boolean not null default false,
  discount_type text check (discount_type in ('percent', 'fixed')),
  discount_value numeric(14, 2) not null default 0 check (discount_value >= 0),
  promotion_id uuid references public.promotions (id) on delete set null,
  transaction_id uuid references public.transactions (id) on delete set null,
  created_by uuid not null references public.user_profiles (id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- satu meja hanya boleh punya satu pesanan terbuka; nomor tidak ganda di antara pesanan terbuka
create unique index orders_open_table_uq on public.orders (table_id) where state = 'open' and table_id is not null;
create unique index orders_open_number_uq on public.orders (store_id, order_number) where state = 'open';
create index orders_store_state_idx on public.orders (store_id, state, created_at);

create table public.order_items (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders (id) on delete cascade,
  product_id uuid not null references public.products (id) on delete restrict,
  quantity integer not null check (quantity between 1 and 100000),
  note text not null default '' check (length(note) <= 200),
  unique (order_id, product_id)
);

create table public.order_counters (
  store_id uuid not null references public.stores (id) on delete cascade,
  scope date not null,
  last_number integer not null default 0,
  primary key (store_id, scope)
);

-- snapshot pada transaksi (tidak berubah walau meja diganti nama/dihapus)
alter table public.transactions
  add column order_type text check (order_type in ('dine_in', 'take_away', 'delivery')),
  add column table_name text,
  add column order_number text;

-- ---------------------------------------------------------------- keamanan
alter table public.restaurant_tables enable row level security;
alter table public.orders enable row level security;
alter table public.order_items enable row level security;
alter table public.order_counters enable row level security; -- tanpa policy: hanya fungsi SECURITY DEFINER

-- Supabase memberi hak bawaan pada tabel baru di schema public; cabut dulu, lalu beri seperlunya.
revoke all on public.restaurant_tables, public.orders, public.order_items, public.order_counters from anon, authenticated;
grant select on public.restaurant_tables, public.orders, public.order_items to authenticated;
grant insert (store_id, name, area, seats) on public.restaurant_tables to authenticated;
grant update (name, area, seats) on public.restaurant_tables to authenticated;
grant delete on public.restaurant_tables to authenticated;
-- orders & order_items: TIDAK ada hak tulis langsung; semua lewat fungsi di bawah.

create policy tables_select on public.restaurant_tables for select to authenticated
  using (public.store_role(store_id) is not null);
create policy tables_write on public.restaurant_tables for all to authenticated
  using (public.has_store_role(store_id, array['owner', 'admin', 'manager']::public.app_role[]))
  with check (public.has_store_role(store_id, array['owner', 'admin', 'manager']::public.app_role[]));
create policy orders_select on public.orders for select to authenticated
  using (public.store_role(store_id) is not null);
create policy order_items_select on public.order_items for select to authenticated
  using (exists (select 1 from public.orders o where o.id = order_id and public.store_role(o.store_id) is not null));

create trigger restaurant_tables_store_lock before update on public.restaurant_tables
  for each row execute function public.forbid_store_change();
create trigger restaurant_tables_audit after insert or update or delete on public.restaurant_tables
  for each row execute function public.audit_row();

-- meja yang sedang dipakai pesanan terbuka tidak boleh dihapus
create or replace function public.guard_table_delete()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.orders o where o.table_id = old.id and o.state = 'open') then
    raise exception using errcode = 'P0001', message = 'TABLE_IN_USE';
  end if;
  return old;
end $$;
revoke all on function public.guard_table_delete() from public, anon, authenticated;
create trigger restaurant_tables_guard before delete on public.restaurant_tables
  for each row execute function public.guard_table_delete();

-- ---------------------------------------------------------------- simpan / ubah pesanan terbuka
create or replace function public.save_order(
  p_store uuid,
  p_order uuid,
  p_order_type text,
  p_table uuid,
  p_customer uuid,
  p_items jsonb,
  p_discount jsonb default null,
  p_send_to_kitchen boolean default false
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  s public.store_settings%rowtype;
  o public.orders%rowtype;
  e jsonb;
  v_busy text;
  v_n integer;
  v_num text;
  v_id uuid;
  v_dtype text;
  v_dval numeric := 0;
  v_promo uuid;
  v_grew boolean := false;
  v_count integer;
  v_valid integer;
begin
  if v_uid is null then raise exception using errcode = 'P0001', message = 'UNAUTHENTICATED'; end if;
  if not public.has_store_role(p_store, array['owner', 'admin', 'manager', 'cashier']::public.app_role[]) then
    raise exception using errcode = 'P0001', message = 'FORBIDDEN';
  end if;
  if p_order_type is null or p_order_type not in ('dine_in', 'take_away', 'delivery') then
    raise exception using errcode = 'P0001', message = 'INVALID_ORDER_TYPE';
  end if;
  select * into s from public.store_settings where store_id = p_store;
  if not found then raise exception using errcode = 'P0001', message = 'STORE_NOT_CONFIGURED'; end if;

  -- item: array 1..200, product_id unik, jumlah bulat > 0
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
    if length(coalesce(e ->> 'note', '')) > 200 then raise exception using errcode = 'P0001', message = 'INVALID_ITEMS'; end if;
  end loop;
  select count(*), count(distinct (value ->> 'product_id')) into v_count, v_valid from jsonb_array_elements(p_items);
  if v_count <> v_valid then raise exception using errcode = 'P0001', message = 'INVALID_ITEMS'; end if; -- produk ganda
  select count(*) into v_valid from public.products p
   where p.store_id = p_store and p.is_active
     and p.id in (select (value ->> 'product_id')::uuid from jsonb_array_elements(p_items));
  if v_valid <> v_count then raise exception using errcode = 'P0001', message = 'PRODUCT_NOT_FOUND'; end if;

  -- meja
  if p_order_type = 'dine_in' then
    if p_table is null then raise exception using errcode = 'P0001', message = 'TABLE_REQUIRED'; end if;
    if not exists (select 1 from public.restaurant_tables t where t.id = p_table and t.store_id = p_store) then
      raise exception using errcode = 'P0001', message = 'TABLE_NOT_FOUND';
    end if;
    select x.order_number into v_busy from public.orders x
     where x.table_id = p_table and x.state = 'open' and x.id is distinct from p_order limit 1;
    if v_busy is not null then raise exception using errcode = 'P0001', message = 'TABLE_BUSY', detail = v_busy; end if;
  else
    p_table := null;
  end if;

  if p_customer is not null and not exists (
    select 1 from public.customers c where c.id = p_customer and c.store_id = p_store and c.is_active) then
    raise exception using errcode = 'P0001', message = 'CUSTOMER_NOT_FOUND';
  end if;

  -- diskon: promo ATAU manual (validasi kelayakan dilakukan checkout saat pembayaran)
  if p_discount is not null and jsonb_typeof(p_discount) = 'object' then
    if p_discount ->> 'promotion_id' is not null then
      v_promo := (p_discount ->> 'promotion_id')::uuid;
      if not exists (select 1 from public.promotions pr where pr.id = v_promo and pr.store_id = p_store) then
        raise exception using errcode = 'P0001', message = 'PROMO_INVALID';
      end if;
    elsif p_discount ->> 'type' is not null then
      v_dtype := p_discount ->> 'type';
      v_dval := coalesce((p_discount ->> 'value')::numeric, 0);
      if v_dtype not in ('percent', 'fixed') or v_dval < 0 or (v_dtype = 'percent' and v_dval > 100) then
        raise exception using errcode = 'P0001', message = 'DISCOUNT_INVALID';
      end if;
      if v_dval = 0 then v_dtype := null; end if;
    end if;
  end if;

  if p_order is null then
    -- nomor pendek per hari (zona waktu toko); lewati nomor yang masih dipakai pesanan terbuka
    loop
      insert into public.order_counters as c (store_id, scope, last_number)
      values (p_store, (now() at time zone s.timezone)::date, 1)
      on conflict (store_id, scope) do update set last_number = c.last_number + 1
      returning c.last_number into v_n;
      v_num := 'P-' || lpad(v_n::text, 3, '0');
      exit when not exists (select 1 from public.orders x where x.store_id = p_store and x.order_number = v_num and x.state = 'open');
    end loop;
    insert into public.orders (store_id, order_number, order_type, table_id, customer_id, sent_to_kitchen,
                               discount_type, discount_value, promotion_id, created_by)
    values (p_store, v_num, p_order_type, p_table, p_customer, coalesce(p_send_to_kitchen, false),
            v_dtype, v_dval, v_promo, v_uid)
    returning id into v_id;
  else
    select * into o from public.orders where id = p_order and store_id = p_store for update;
    if not found then raise exception using errcode = 'P0001', message = 'ORDER_NOT_FOUND'; end if;
    if o.state <> 'open' then raise exception using errcode = 'P0001', message = 'ORDER_NOT_OPEN'; end if;
    v_id := o.id; v_num := o.order_number;
    -- item bertambah/baru pada pesanan yang sudah di dapur → kembali ke "baru"
    select exists (
      select 1 from jsonb_array_elements(p_items) n
       where (n.value ->> 'quantity')::integer > coalesce((select oi.quantity from public.order_items oi where oi.order_id = o.id and oi.product_id = (n.value ->> 'product_id')::uuid), 0)
    ) into v_grew;
    update public.orders set
      order_type = p_order_type, table_id = p_table, customer_id = p_customer,
      sent_to_kitchen = o.sent_to_kitchen or coalesce(p_send_to_kitchen, false),
      kitchen_status = case when v_grew and (o.sent_to_kitchen or coalesce(p_send_to_kitchen, false)) then 'new' else o.kitchen_status end,
      discount_type = v_dtype, discount_value = v_dval, promotion_id = v_promo, updated_at = now()
     where id = o.id;
    delete from public.order_items where order_id = o.id;
  end if;

  insert into public.order_items (order_id, product_id, quantity, note)
  select v_id, (value ->> 'product_id')::uuid, (value ->> 'quantity')::integer, left(coalesce(value ->> 'note', ''), 200)
    from jsonb_array_elements(p_items);

  return jsonb_build_object('order_id', v_id, 'order_number', v_num);
end $$;

-- ---------------------------------------------------------------- status dapur
create or replace function public.set_order_status(p_order uuid, p_status text)
returns void language plpgsql security definer set search_path = '' as $$
declare o public.orders%rowtype;
begin
  if auth.uid() is null then raise exception using errcode = 'P0001', message = 'UNAUTHENTICATED'; end if;
  if p_status is null or p_status not in ('new', 'preparing', 'ready', 'served') then
    raise exception using errcode = 'P0001', message = 'INVALID_STATUS';
  end if;
  select * into o from public.orders where id = p_order for update;
  if not found or not public.has_store_role(o.store_id, array['owner', 'admin', 'manager', 'cashier']::public.app_role[]) then
    raise exception using errcode = 'P0001', message = 'ORDER_NOT_FOUND';
  end if;
  if o.state <> 'open' then raise exception using errcode = 'P0001', message = 'ORDER_NOT_OPEN'; end if;
  if not o.sent_to_kitchen then raise exception using errcode = 'P0001', message = 'ORDER_NOT_IN_KITCHEN'; end if;
  update public.orders set kitchen_status = p_status, updated_at = now() where id = o.id;
end $$;

-- ---------------------------------------------------------------- batalkan pesanan
create or replace function public.cancel_order(p_order uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare o public.orders%rowtype;
begin
  if auth.uid() is null then raise exception using errcode = 'P0001', message = 'UNAUTHENTICATED'; end if;
  select * into o from public.orders where id = p_order for update;
  if not found or not public.has_store_role(o.store_id, array['owner', 'admin', 'manager', 'cashier']::public.app_role[]) then
    raise exception using errcode = 'P0001', message = 'ORDER_NOT_FOUND';
  end if;
  if o.state <> 'open' then raise exception using errcode = 'P0001', message = 'ORDER_NOT_OPEN'; end if;
  delete from public.order_items where order_id = o.id;
  update public.orders set state = 'cancelled', updated_at = now() where id = o.id;
  insert into public.audit_logs (organization_id, store_id, actor_id, action, entity, entity_id, old_data, new_data)
  values (public.store_org(o.store_id), o.store_id, auth.uid(), 'cancel_order', 'orders', o.id,
          jsonb_build_object('order_number', o.order_number), jsonb_build_object('state', 'cancelled'));
end $$;

-- ---------------------------------------------------------------- bayar pesanan (memakai checkout() yang sama)
create or replace function public.checkout_order(p_order uuid, p_payment jsonb, p_idempotency_key text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  o public.orders%rowtype;
  v_items jsonb;
  v_manual jsonb := null;
  r jsonb;
  v_txn uuid;
begin
  if auth.uid() is null then raise exception using errcode = 'P0001', message = 'UNAUTHENTICATED'; end if;
  if p_idempotency_key is null or length(trim(p_idempotency_key)) < 8 or length(p_idempotency_key) > 100 then
    raise exception using errcode = 'P0001', message = 'IDEMPOTENCY_KEY_REQUIRED';
  end if;
  select * into o from public.orders where id = p_order for update;
  if not found or public.store_role(o.store_id) is null then
    raise exception using errcode = 'P0001', message = 'ORDER_NOT_FOUND';
  end if;

  if o.state = 'paid' then
    -- klik ganda / coba ulang dengan kunci yang sama → kembalikan hasil lama; selain itu tolak
    if o.transaction_id is not null and exists (
      select 1 from public.transactions t where t.id = o.transaction_id and t.idempotency_key = p_idempotency_key) then
      return public.get_receipt(o.transaction_id) || jsonb_build_object('replayed', true);
    end if;
    raise exception using errcode = 'P0001', message = 'ORDER_NOT_OPEN';
  end if;
  if o.state <> 'open' then raise exception using errcode = 'P0001', message = 'ORDER_NOT_OPEN'; end if;

  select coalesce(jsonb_agg(jsonb_build_object('product_id', i.product_id, 'quantity', i.quantity)), '[]'::jsonb)
    into v_items from public.order_items i where i.order_id = o.id;
  if o.promotion_id is null and o.discount_type is not null and o.discount_value > 0 then
    v_manual := jsonb_build_object('type', o.discount_type, 'value', o.discount_value);
  end if;

  r := public.checkout(o.store_id, v_items, p_payment, o.customer_id, o.promotion_id, v_manual, p_idempotency_key, '');
  v_txn := (r -> 'transaction' ->> 'id')::uuid;

  update public.transactions set
    order_type = o.order_type,
    table_name = (select t.name from public.restaurant_tables t where t.id = o.table_id),
    order_number = o.order_number
   where id = v_txn;
  update public.orders set state = 'paid', transaction_id = v_txn, updated_at = now() where id = o.id;

  return public.get_receipt(v_txn) || jsonb_build_object('replayed', coalesce((r ->> 'replayed')::boolean, false));
end $$;

-- ---------------------------------------------------------------- realtime (jika tersedia) agar dapur di perangkat lain langsung terbarui
do $$
declare t text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach t in array array['orders', 'restaurant_tables'] loop
      if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
        execute format('alter publication supabase_realtime add table public.%I', t);
      end if;
    end loop;
  end if;
end $$;

-- ---------------------------------------------------------------- hak eksekusi
do $$
declare f text;
begin
  foreach f in array array[
    'save_order(uuid,uuid,text,uuid,uuid,jsonb,jsonb,boolean)',
    'set_order_status(uuid,text)',
    'cancel_order(uuid)',
    'checkout_order(uuid,jsonb,text)']
  loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;
