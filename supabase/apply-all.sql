-- NEXTPOS: seluruh migrasi digabung berurutan. Jalankan SEKALI di Supabase Dashboard -> SQL Editor pada project KOSONG.

-- ===== 20261203000001_schema.sql =====
-- NEXTPOS — skema inti (PostgreSQL / Supabase)
-- Semua tabel memakai UUID. Uang memakai numeric (rupiah, 2 desimal). Tidak ada perubahan destruktif.

create type public.app_role as enum ('owner', 'admin', 'manager', 'cashier');
create type public.movement_type as enum ('stock_in', 'stock_out', 'sale', 'return', 'adjustment');
create type public.payment_method as enum ('cash', 'debit', 'credit', 'qris');
create type public.payment_status as enum ('paid', 'pending', 'failed');
create type public.transaction_status as enum ('completed', 'partially_refunded', 'refunded');
create type public.discount_type as enum ('percent', 'fixed');

create or replace function public.set_updated_at()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end $$;

-- ---------------------------------------------------------------- organisasi & toko
create table public.organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) between 1 and 120),
  created_at timestamptz not null default now()
);

create table public.stores (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete restrict,
  name text not null check (length(trim(name)) between 1 and 120),
  code text not null check (code ~ '^[A-Za-z0-9_-]{2,20}$'),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (organization_id, code)
);
create index stores_org_idx on public.stores (organization_id);

create table public.user_profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  full_name text not null default '' check (length(full_name) <= 120),
  phone text check (phone is null or length(phone) <= 30),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.store_members (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.user_profiles (id) on delete cascade,
  organization_id uuid not null references public.organizations (id) on delete cascade,
  store_id uuid not null references public.stores (id) on delete cascade,
  role public.app_role not null,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (user_id, store_id)
);
create index store_members_user_idx on public.store_members (user_id) where is_active;
create index store_members_store_idx on public.store_members (store_id);

-- ---------------------------------------------------------------- pengaturan toko
create table public.store_settings (
  store_id uuid primary key references public.stores (id) on delete cascade,
  store_name text not null check (length(trim(store_name)) between 1 and 120),
  address text not null default '',
  phone text not null default '',
  logo_path text,
  currency text not null default 'IDR' check (currency in ('IDR', 'USD', 'SGD', 'MYR')),
  tax_percentage numeric(5, 2) not null default 11 check (tax_percentage between 0 and 100),
  service_percentage numeric(5, 2) not null default 0 check (service_percentage between 0 and 100),
  receipt_footer text not null default 'Terima kasih telah berbelanja.',
  -- token: {YYYY} {YY} {MM} {DD} {SEQ} atau {SEQ4} (4 digit nomor urut)
  transaction_number_format text not null default 'TRX-{YYMMDD}-{SEQ4}'
    check (transaction_number_format ~ '\{SEQ[0-9]?\}' and length(transaction_number_format) <= 60),
  minimum_stock_threshold integer not null default 10 check (minimum_stock_threshold >= 0),
  timezone text not null default 'Asia/Jakarta',
  cashier_max_discount_percent numeric(5, 2) not null default 10 check (cashier_max_discount_percent between 0 and 100),
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------- katalog
create table public.categories (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores (id) on delete cascade,
  name text not null check (length(trim(name)) between 1 and 80),
  created_at timestamptz not null default now()
);
create unique index categories_store_name_uq on public.categories (store_id, lower(name));

create table public.products (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores (id) on delete cascade,
  category_id uuid references public.categories (id) on delete set null,
  name text not null check (length(trim(name)) between 1 and 160),
  sku text not null check (length(trim(sku)) between 1 and 60),
  barcode text check (barcode is null or length(barcode) between 1 and 40),
  description text not null default '' check (length(description) <= 1000),
  cost_price numeric(14, 2) not null default 0 check (cost_price >= 0),
  selling_price numeric(14, 2) not null check (selling_price >= 0),
  stock integer not null default 0 check (stock >= 0),
  minimum_stock integer not null default 0 check (minimum_stock >= 0),
  -- path di bucket product-images: {store_id}/{product_id}/{nama-file}
  image_path text,
  is_active boolean not null default true,
  is_favorite boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (store_id, sku)
);
create unique index products_store_barcode_uq on public.products (store_id, barcode) where barcode is not null;
create index products_store_name_idx on public.products (store_id, lower(name));
create index products_store_category_idx on public.products (store_id, category_id);
create trigger products_updated_at before update on public.products for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------- pelanggan & promosi
create table public.customers (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores (id) on delete cascade,
  name text not null check (length(trim(name)) between 1 and 120),
  phone text check (phone is null or length(phone) <= 30),
  email text check (email is null or email ~ '^[^\s@]+@[^\s@]+\.[^\s@]+$'),
  address text not null default '' check (length(address) <= 400),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index customers_store_name_idx on public.customers (store_id, lower(name));
create unique index customers_store_phone_uq on public.customers (store_id, phone) where phone is not null and phone <> '';
create trigger customers_updated_at before update on public.customers for each row execute function public.set_updated_at();

create table public.promotions (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores (id) on delete cascade,
  name text not null check (length(trim(name)) between 1 and 120),
  discount_type public.discount_type not null,
  discount_value numeric(14, 2) not null check (discount_value > 0),
  min_subtotal numeric(14, 2) not null default 0 check (min_subtotal >= 0),
  starts_on date not null,
  ends_on date not null,
  applies_to_all boolean not null default true,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (ends_on >= starts_on),
  check (discount_type <> 'percent' or discount_value <= 100)
);
create index promotions_store_idx on public.promotions (store_id, is_active);
create trigger promotions_updated_at before update on public.promotions for each row execute function public.set_updated_at();

create table public.promotion_products (
  promotion_id uuid not null references public.promotions (id) on delete cascade,
  product_id uuid not null references public.products (id) on delete cascade,
  primary key (promotion_id, product_id)
);

-- ---------------------------------------------------------------- transaksi
create table public.transactions (
  id uuid primary key default gen_random_uuid(),
  transaction_number text not null,
  store_id uuid not null references public.stores (id) on delete restrict,
  cashier_id uuid not null references public.user_profiles (id) on delete restrict,
  customer_id uuid references public.customers (id) on delete restrict,
  promotion_id uuid references public.promotions (id) on delete set null,
  subtotal numeric(14, 2) not null check (subtotal >= 0),
  discount numeric(14, 2) not null default 0 check (discount >= 0),
  service_charge numeric(14, 2) not null default 0 check (service_charge >= 0),
  tax numeric(14, 2) not null default 0 check (tax >= 0),
  total numeric(14, 2) not null check (total > 0),
  refunded_total numeric(14, 2) not null default 0 check (refunded_total >= 0 and refunded_total <= total),
  payment_status public.payment_status not null default 'paid',
  transaction_status public.transaction_status not null default 'completed',
  idempotency_key text not null check (length(idempotency_key) between 8 and 100),
  notes text not null default '' check (length(notes) <= 500),
  created_at timestamptz not null default now(),
  unique (store_id, transaction_number),
  unique (store_id, idempotency_key)
);
create index transactions_store_created_idx on public.transactions (store_id, created_at desc);
create index transactions_cashier_idx on public.transactions (store_id, cashier_id, created_at desc);
create index transactions_customer_idx on public.transactions (customer_id) where customer_id is not null;

create table public.transaction_items (
  id uuid primary key default gen_random_uuid(),
  transaction_id uuid not null references public.transactions (id) on delete cascade,
  product_id uuid not null references public.products (id) on delete restrict,
  -- snapshot: tidak berubah walau produk diubah
  product_name text not null,
  sku text not null,
  quantity integer not null check (quantity > 0),
  unit_price numeric(14, 2) not null check (unit_price >= 0),
  unit_cost numeric(14, 2) not null default 0 check (unit_cost >= 0),
  discount numeric(14, 2) not null default 0 check (discount >= 0),
  -- subtotal baris setelah diskon = quantity * unit_price - discount
  subtotal numeric(14, 2) not null check (subtotal >= 0),
  refunded_quantity integer not null default 0 check (refunded_quantity >= 0 and refunded_quantity <= quantity)
);
create index transaction_items_txn_idx on public.transaction_items (transaction_id);
create index transaction_items_product_idx on public.transaction_items (product_id);

create table public.payments (
  id uuid primary key default gen_random_uuid(),
  transaction_id uuid not null references public.transactions (id) on delete cascade,
  payment_method public.payment_method not null,
  amount_paid numeric(14, 2) not null check (amount_paid >= 0),
  change_amount numeric(14, 2) not null default 0 check (change_amount >= 0),
  -- debit/kredit/QRIS adalah SIMULASI; referensi berawalan SIM-
  payment_reference text,
  payment_status public.payment_status not null default 'paid',
  created_at timestamptz not null default now()
);
create index payments_txn_idx on public.payments (transaction_id);

-- ---------------------------------------------------------------- stok
create table public.stock_movements (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores (id) on delete restrict,
  product_id uuid not null references public.products (id) on delete cascade,
  movement_type public.movement_type not null,
  -- bertanda: positif = masuk, negatif = keluar
  quantity integer not null check (quantity <> 0),
  stock_before integer not null check (stock_before >= 0),
  stock_after integer not null check (stock_after >= 0),
  reason text not null default '' check (length(reason) <= 300),
  reference_id uuid,
  created_by uuid references public.user_profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  check (stock_after = stock_before + quantity)
);
create index stock_movements_product_idx on public.stock_movements (product_id, created_at desc);
create index stock_movements_store_idx on public.stock_movements (store_id, created_at desc);

create table public.inventory_adjustments (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores (id) on delete restrict,
  product_id uuid not null references public.products (id) on delete cascade,
  movement_id uuid references public.stock_movements (id) on delete set null,
  mode public.movement_type not null check (mode in ('stock_in', 'stock_out', 'adjustment')),
  quantity integer not null,
  reason text not null default '' check (length(reason) <= 300),
  created_by uuid references public.user_profiles (id) on delete set null,
  created_at timestamptz not null default now()
);
create index inventory_adjustments_store_idx on public.inventory_adjustments (store_id, created_at desc);

-- ---------------------------------------------------------------- refund
create table public.refunds (
  id uuid primary key default gen_random_uuid(),
  transaction_id uuid not null references public.transactions (id) on delete restrict,
  store_id uuid not null references public.stores (id) on delete restrict,
  reason text not null check (length(trim(reason)) between 1 and 300),
  total numeric(14, 2) not null check (total > 0),
  idempotency_key text not null check (length(idempotency_key) between 8 and 100),
  created_by uuid not null references public.user_profiles (id) on delete restrict,
  created_at timestamptz not null default now(),
  unique (store_id, idempotency_key)
);
create index refunds_txn_idx on public.refunds (transaction_id);

create table public.refund_items (
  id uuid primary key default gen_random_uuid(),
  refund_id uuid not null references public.refunds (id) on delete cascade,
  transaction_item_id uuid not null references public.transaction_items (id) on delete restrict,
  quantity integer not null check (quantity > 0),
  amount numeric(14, 2) not null check (amount >= 0)
);
create index refund_items_refund_idx on public.refund_items (refund_id);

-- ---------------------------------------------------------------- audit & penghitung nomor
create table public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid references public.organizations (id) on delete cascade,
  store_id uuid references public.stores (id) on delete set null,
  actor_id uuid references public.user_profiles (id) on delete set null,
  action text not null,
  entity text not null,
  entity_id uuid,
  old_data jsonb,
  new_data jsonb,
  created_at timestamptz not null default now()
);
create index audit_logs_org_idx on public.audit_logs (organization_id, created_at desc);
create index audit_logs_store_idx on public.audit_logs (store_id, created_at desc);

create table public.store_counters (
  store_id uuid not null references public.stores (id) on delete cascade,
  scope date not null,
  last_number integer not null default 0,
  primary key (store_id, scope)
);

-- ===== 20261203000002_security.sql =====
-- NEXTPOS — fungsi pembantu hak akses, Row Level Security, dan hak tabel.
-- Prinsip: peran SELALU dibaca dari store_members (tepercaya), bukan dari data kiriman klien.
-- Tabel transaksi/stok/refund/audit TIDAK dapat ditulis klien; hanya lewat fungsi SECURITY DEFINER.

-- ---------------------------------------------------------------- fungsi pembantu
-- Peran pengguna aktif pada sebuah toko. Pemilik (owner) suatu organisasi otomatis 'owner' di semua tokonya.
create or replace function public.store_role(p_store uuid)
returns public.app_role
language sql stable security definer set search_path = '' as $$
  select coalesce(
    (select m.role from public.store_members m
      where m.user_id = auth.uid() and m.store_id = p_store and m.is_active),
    (select 'owner'::public.app_role
       from public.stores s
       join public.store_members o on o.organization_id = s.organization_id
      where s.id = p_store and o.user_id = auth.uid() and o.role = 'owner' and o.is_active
      limit 1)
  )
$$;

create or replace function public.has_store_role(p_store uuid, p_roles public.app_role[])
returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(public.store_role(p_store) = any (p_roles), false)
$$;

create or replace function public.is_org_member(p_org uuid)
returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.store_members m
                  where m.user_id = auth.uid() and m.organization_id = p_org and m.is_active)
$$;

create or replace function public.is_org_owner(p_org uuid)
returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.store_members m
                  where m.user_id = auth.uid() and m.organization_id = p_org and m.role = 'owner' and m.is_active)
$$;

create or replace function public.shares_store_with(p_user uuid)
returns boolean
language sql stable security definer set search_path = '' as $$
  select p_user = auth.uid() or exists (
    select 1 from public.store_members a
      join public.store_members b on b.store_id = a.store_id and b.is_active
     where a.user_id = auth.uid() and a.is_active and b.user_id = p_user)
$$;

create or replace function public.store_org(p_store uuid)
returns uuid
language sql stable security definer set search_path = '' as $$
  select organization_id from public.stores where id = p_store
$$;

revoke all on function public.store_role(uuid), public.has_store_role(uuid, public.app_role[]),
  public.is_org_member(uuid), public.is_org_owner(uuid), public.shares_store_with(uuid), public.store_org(uuid) from public, anon;
grant execute on function public.store_role(uuid), public.has_store_role(uuid, public.app_role[]),
  public.is_org_member(uuid), public.is_org_owner(uuid), public.shares_store_with(uuid), public.store_org(uuid) to authenticated;

-- ---------------------------------------------------------------- aktifkan RLS di semua tabel
alter table public.organizations enable row level security;
alter table public.stores enable row level security;
alter table public.user_profiles enable row level security;
alter table public.store_members enable row level security;
alter table public.store_settings enable row level security;
alter table public.categories enable row level security;
alter table public.products enable row level security;
alter table public.customers enable row level security;
alter table public.promotions enable row level security;
alter table public.promotion_products enable row level security;
alter table public.transactions enable row level security;
alter table public.transaction_items enable row level security;
alter table public.payments enable row level security;
alter table public.stock_movements enable row level security;
alter table public.inventory_adjustments enable row level security;
alter table public.refunds enable row level security;
alter table public.refund_items enable row level security;
alter table public.audit_logs enable row level security;
alter table public.store_counters enable row level security;

-- ---------------------------------------------------------------- hak tabel (cabut semua, beri seperlunya)
revoke all on all tables in schema public from anon, authenticated;

grant select on public.organizations, public.stores, public.user_profiles, public.store_members, public.store_settings,
  public.categories, public.products, public.customers, public.promotions, public.promotion_products,
  public.transactions, public.transaction_items, public.payments, public.stock_movements,
  public.inventory_adjustments, public.refunds, public.refund_items, public.audit_logs to authenticated;

grant update (full_name, phone) on public.user_profiles to authenticated;
grant update (store_name, address, phone, logo_path, currency, tax_percentage, service_percentage, receipt_footer,
  transaction_number_format, minimum_stock_threshold, timezone, cashier_max_discount_percent) on public.store_settings to authenticated;
grant update (name, is_active) on public.stores to authenticated;
grant insert, update, delete on public.categories, public.promotion_products to authenticated;
grant insert (store_id, category_id, name, sku, barcode, description, cost_price, selling_price, stock, minimum_stock, image_path, is_active, is_favorite)
  on public.products to authenticated;
-- stok TIDAK ikut: perubahan stok hanya lewat adjust_stock() / checkout() / refund_transaction()
grant update (category_id, name, sku, barcode, description, cost_price, selling_price, minimum_stock, image_path, is_active, is_favorite)
  on public.products to authenticated;
grant delete on public.products to authenticated;
grant insert (store_id, name, phone, email, address) on public.customers to authenticated;
grant update (name, phone, email, address, is_active) on public.customers to authenticated;
grant delete on public.customers to authenticated;
grant insert (store_id, name, discount_type, discount_value, min_subtotal, starts_on, ends_on, applies_to_all, is_active)
  on public.promotions to authenticated;
grant update (name, discount_type, discount_value, min_subtotal, starts_on, ends_on, applies_to_all, is_active)
  on public.promotions to authenticated;
grant delete on public.promotions to authenticated;

-- ---------------------------------------------------------------- policy
-- organizations
create policy organizations_select on public.organizations for select to authenticated
  using (public.is_org_member(id));

-- stores
create policy stores_select on public.stores for select to authenticated
  using (public.store_role(id) is not null);
create policy stores_update on public.stores for update to authenticated
  using (public.has_store_role(id, array['owner', 'admin']::public.app_role[]))
  with check (public.has_store_role(id, array['owner', 'admin']::public.app_role[]));

-- user_profiles
create policy profiles_select on public.user_profiles for select to authenticated
  using (public.shares_store_with(id));
create policy profiles_update on public.user_profiles for update to authenticated
  using (id = auth.uid()) with check (id = auth.uid());

-- store_members (tulis hanya lewat RPC)
create policy members_select on public.store_members for select to authenticated
  using (public.store_role(store_id) is not null);

-- store_settings
create policy settings_select on public.store_settings for select to authenticated
  using (public.store_role(store_id) is not null);
create policy settings_update on public.store_settings for update to authenticated
  using (public.has_store_role(store_id, array['owner', 'admin']::public.app_role[]))
  with check (public.has_store_role(store_id, array['owner', 'admin']::public.app_role[]));

-- categories
create policy categories_select on public.categories for select to authenticated
  using (public.store_role(store_id) is not null);
create policy categories_write on public.categories for all to authenticated
  using (public.has_store_role(store_id, array['owner', 'admin', 'manager']::public.app_role[]))
  with check (public.has_store_role(store_id, array['owner', 'admin', 'manager']::public.app_role[]));

-- products (kasir hanya membaca)
create policy products_select on public.products for select to authenticated
  using (public.store_role(store_id) is not null);
create policy products_insert on public.products for insert to authenticated
  with check (public.has_store_role(store_id, array['owner', 'admin', 'manager']::public.app_role[]));
create policy products_update on public.products for update to authenticated
  using (public.has_store_role(store_id, array['owner', 'admin', 'manager']::public.app_role[]))
  with check (public.has_store_role(store_id, array['owner', 'admin', 'manager']::public.app_role[]));
create policy products_delete on public.products for delete to authenticated
  using (public.has_store_role(store_id, array['owner', 'admin', 'manager']::public.app_role[]));

-- customers (kasir boleh menambah dan mengubah, tidak menghapus)
create policy customers_select on public.customers for select to authenticated
  using (public.store_role(store_id) is not null);
create policy customers_insert on public.customers for insert to authenticated
  with check (public.store_role(store_id) is not null);
create policy customers_update on public.customers for update to authenticated
  using (public.store_role(store_id) is not null)
  with check (public.store_role(store_id) is not null);
create policy customers_delete on public.customers for delete to authenticated
  using (public.has_store_role(store_id, array['owner', 'admin', 'manager']::public.app_role[]));

-- promotions
create policy promotions_select on public.promotions for select to authenticated
  using (public.store_role(store_id) is not null);
create policy promotions_write on public.promotions for all to authenticated
  using (public.has_store_role(store_id, array['owner', 'admin', 'manager']::public.app_role[]))
  with check (public.has_store_role(store_id, array['owner', 'admin', 'manager']::public.app_role[]));

create policy promotion_products_select on public.promotion_products for select to authenticated
  using (exists (select 1 from public.promotions p where p.id = promotion_id and public.store_role(p.store_id) is not null));
create policy promotion_products_write on public.promotion_products for all to authenticated
  using (exists (select 1 from public.promotions p where p.id = promotion_id
                  and public.has_store_role(p.store_id, array['owner', 'admin', 'manager']::public.app_role[])))
  with check (
    exists (select 1 from public.promotions p where p.id = promotion_id
             and public.has_store_role(p.store_id, array['owner', 'admin', 'manager']::public.app_role[]))
    and exists (select 1 from public.products pr join public.promotions p on p.store_id = pr.store_id
                 where pr.id = product_id and p.id = promotion_id));

-- transaksi, item, pembayaran, stok, refund: baca saja untuk anggota toko
create policy transactions_select on public.transactions for select to authenticated
  using (public.store_role(store_id) is not null);
create policy transaction_items_select on public.transaction_items for select to authenticated
  using (exists (select 1 from public.transactions t where t.id = transaction_id and public.store_role(t.store_id) is not null));
create policy payments_select on public.payments for select to authenticated
  using (exists (select 1 from public.transactions t where t.id = transaction_id and public.store_role(t.store_id) is not null));
create policy stock_movements_select on public.stock_movements for select to authenticated
  using (public.store_role(store_id) is not null);
create policy inventory_adjustments_select on public.inventory_adjustments for select to authenticated
  using (public.store_role(store_id) is not null);
create policy refunds_select on public.refunds for select to authenticated
  using (public.store_role(store_id) is not null);
create policy refund_items_select on public.refund_items for select to authenticated
  using (exists (select 1 from public.refunds r where r.id = refund_id and public.store_role(r.store_id) is not null));

-- audit: hanya owner/admin
create policy audit_select on public.audit_logs for select to authenticated
  using (
    (store_id is not null and public.has_store_role(store_id, array['owner', 'admin']::public.app_role[]))
    or (store_id is null and organization_id is not null and public.is_org_owner(organization_id))
  );

-- store_counters: tanpa policy (hanya fungsi SECURITY DEFINER)

-- ---------------------------------------------------------------- trigger
-- Profil otomatis untuk pengguna baru Supabase Auth
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.user_profiles (id, full_name)
  values (new.id, coalesce(left(new.raw_user_meta_data ->> 'full_name', 120), ''))
  on conflict (id) do nothing;
  return new;
end $$;
revoke all on function public.handle_new_user() from public, anon, authenticated;
create trigger on_auth_user_created after insert on auth.users for each row execute function public.handle_new_user();

-- Selisih kolom dua baris jsonb (tanpa updated_at)
create or replace function public.jsonb_diff(p_old jsonb, p_new jsonb)
returns jsonb language sql immutable set search_path = '' as $$
  select coalesce(jsonb_object_agg(n.key, n.value), '{}'::jsonb)
    from jsonb_each(p_new) n
   where n.key <> 'updated_at' and (p_old -> n.key) is distinct from n.value
$$;

-- Audit perubahan penting. Perubahan stok murni tidak dicatat di sini (sudah ada di stock_movements).
create or replace function public.audit_row()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_old jsonb := case when tg_op in ('UPDATE', 'DELETE') then to_jsonb(old) end;
  v_new jsonb := case when tg_op in ('INSERT', 'UPDATE') then to_jsonb(new) end;
  v_row jsonb := coalesce(v_new, v_old);
  v_store uuid := nullif(v_row ->> 'store_id', '')::uuid;
  v_changes jsonb;
begin
  if tg_op = 'UPDATE' then
    v_changes := public.jsonb_diff(v_old, v_new);
    if tg_table_name = 'products' then v_changes := v_changes - 'stock'; end if;
    if v_changes = '{}'::jsonb then return new; end if;
    v_new := v_changes;
    v_old := (select coalesce(jsonb_object_agg(k, v_old -> k), '{}'::jsonb) from jsonb_object_keys(v_changes) k);
  end if;
  insert into public.audit_logs (organization_id, store_id, actor_id, action, entity, entity_id, old_data, new_data)
  values (coalesce(nullif(v_row ->> 'organization_id', '')::uuid, public.store_org(v_store)), v_store, auth.uid(),
          lower(tg_op), tg_table_name, nullif(v_row ->> 'id', '')::uuid, v_old, v_new);
  return coalesce(new, old);
end $$;
revoke all on function public.audit_row() from public, anon, authenticated;

create trigger products_audit after insert or update or delete on public.products for each row execute function public.audit_row();
create trigger categories_audit after insert or update or delete on public.categories for each row execute function public.audit_row();
create trigger promotions_audit after insert or update or delete on public.promotions for each row execute function public.audit_row();
create trigger customers_audit after delete on public.customers for each row execute function public.audit_row();
create trigger store_settings_audit after update on public.store_settings for each row execute function public.audit_row();
create trigger store_members_audit after insert or update or delete on public.store_members for each row execute function public.audit_row();

-- Stok awal pada produk baru tercatat sebagai pergerakan stok
create or replace function public.record_initial_stock()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.stock > 0 then
    insert into public.stock_movements (store_id, product_id, movement_type, quantity, stock_before, stock_after, reason, reference_id, created_by)
    values (new.store_id, new.id, 'stock_in', new.stock, 0, new.stock, 'Stok awal produk baru', new.id, auth.uid());
  end if;
  return new;
end $$;
revoke all on function public.record_initial_stock() from public, anon, authenticated;
create trigger products_initial_stock after insert on public.products for each row execute function public.record_initial_stock();

-- Cegah perubahan lintas toko: kategori produk harus milik toko yang sama
create or replace function public.check_product_category()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.category_id is not null and not exists (
    select 1 from public.categories c where c.id = new.category_id and c.store_id = new.store_id) then
    raise exception 'CATEGORY_STORE_MISMATCH' using errcode = '23514';
  end if;
  return new;
end $$;
revoke all on function public.check_product_category() from public, anon, authenticated;
create trigger products_category_check before insert or update of category_id on public.products
  for each row execute function public.check_product_category();

-- store_id tidak boleh dipindah pada tabel yang punya store_id
create or replace function public.forbid_store_change()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.store_id is distinct from old.store_id then
    raise exception 'STORE_CHANGE_FORBIDDEN' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger products_store_lock before update on public.products for each row execute function public.forbid_store_change();
create trigger customers_store_lock before update on public.customers for each row execute function public.forbid_store_change();
create trigger promotions_store_lock before update on public.promotions for each row execute function public.forbid_store_change();
create trigger categories_store_lock before update on public.categories for each row execute function public.forbid_store_change();

-- ===== 20261203000003_functions.sql =====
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

-- ===== 20261203000004_storage.sql =====
-- NEXTPOS — Supabase Storage: bucket privat + policy per toko.
-- Konvensi path: {store_id}/{...}. Gambar ditampilkan lewat signed URL.

create or replace function public.try_uuid(p text)
returns uuid language plpgsql immutable set search_path = '' as $$
begin
  return p::uuid;
exception when others then
  return null;
end $$;
grant execute on function public.try_uuid(text) to authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('product-images', 'product-images', false, 2097152, array['image/jpeg', 'image/png', 'image/webp']),
  ('store-logos', 'store-logos', false, 1048576, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update
  set public = excluded.public, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- baca: semua anggota toko
create policy nextpos_storage_select on storage.objects for select to authenticated
  using (bucket_id in ('product-images', 'store-logos')
         and public.store_role(public.try_uuid((storage.foldername(name))[1])) is not null);

-- tulis: gambar produk = manager ke atas; logo = owner/admin
create policy nextpos_storage_insert on storage.objects for insert to authenticated
  with check (
    (bucket_id = 'product-images'
       and public.has_store_role(public.try_uuid((storage.foldername(name))[1]), array['owner', 'admin', 'manager']::public.app_role[]))
    or (bucket_id = 'store-logos'
       and public.has_store_role(public.try_uuid((storage.foldername(name))[1]), array['owner', 'admin']::public.app_role[])));

create policy nextpos_storage_update on storage.objects for update to authenticated
  using (
    (bucket_id = 'product-images'
       and public.has_store_role(public.try_uuid((storage.foldername(name))[1]), array['owner', 'admin', 'manager']::public.app_role[]))
    or (bucket_id = 'store-logos'
       and public.has_store_role(public.try_uuid((storage.foldername(name))[1]), array['owner', 'admin']::public.app_role[])));

create policy nextpos_storage_delete on storage.objects for delete to authenticated
  using (
    (bucket_id = 'product-images'
       and public.has_store_role(public.try_uuid((storage.foldername(name))[1]), array['owner', 'admin', 'manager']::public.app_role[]))
    or (bucket_id = 'store-logos'
       and public.has_store_role(public.try_uuid((storage.foldername(name))[1]), array['owner', 'admin']::public.app_role[])));


-- ===== 20261203000005_business_type.sql =====
-- NEXTPOS — jenis usaha per toko (toko/sembako, kafe, restoran).
-- Aman dijalankan pada project yang sudah berisi data: hanya menambah kolom (default 'toko'), trigger, dan memperbarui fungsi.

alter table public.store_settings
  add column if not exists business_type text not null default 'toko'
  check (business_type in ('toko', 'kafe', 'resto'));

-- Hanya owner/admin yang boleh mengubahnya (policy settings_update sudah membatasi baris).
grant update (business_type) on public.store_settings to authenticated;

-- Toko/sembako tidak memakai biaya layanan. Aturan ini dijaga di database agar checkout tidak
-- pernah menagih layanan pada toko, meskipun nilai lama masih tersimpan setelah jenis usaha diganti.
create or replace function public.store_settings_rules()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.business_type = 'toko' then new.service_percentage := 0; end if;
  return new;
end $$;

drop trigger if exists store_settings_rules on public.store_settings;
create trigger store_settings_rules before insert or update on public.store_settings
  for each row execute function public.store_settings_rules();

-- ---------------------------------------------------------------- onboarding: pilih jenis usaha
drop function if exists public.create_organization(text, text);
create or replace function public.create_organization(p_org_name text, p_store_name text, p_business_type text default 'toko')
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
  if p_business_type is null or p_business_type not in ('toko', 'kafe', 'resto') then
    raise exception using errcode = 'P0001', message = 'INVALID_BUSINESS_TYPE';
  end if;
  if (select count(*) from public.store_members where user_id = v_uid and role = 'owner') >= 5 then
    raise exception using errcode = 'P0001', message = 'ORGANIZATION_LIMIT';
  end if;
  insert into public.organizations (name) values (trim(p_org_name)) returning id into v_org;
  insert into public.stores (organization_id, name, code) values (v_org, trim(p_store_name), 'utama') returning id into v_store;
  insert into public.store_members (user_id, organization_id, store_id, role) values (v_uid, v_org, v_store, 'owner');
  insert into public.store_settings (store_id, store_name, business_type, service_percentage)
  values (v_store, trim(p_store_name), p_business_type, case when p_business_type = 'toko' then 0 else 5 end);
  insert into public.categories (store_id, name) values (v_store, 'Umum');
  return jsonb_build_object('organization_id', v_org, 'store_id', v_store);
end $$;

drop function if exists public.create_store(uuid, text, text);
create or replace function public.create_store(p_org uuid, p_name text, p_code text, p_business_type text default 'toko')
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_store uuid;
begin
  if auth.uid() is null or not public.is_org_owner(p_org) then raise exception using errcode = 'P0001', message = 'FORBIDDEN'; end if;
  if coalesce(length(trim(p_name)), 0) = 0 then raise exception using errcode = 'P0001', message = 'NAME_REQUIRED'; end if;
  if p_business_type is null or p_business_type not in ('toko', 'kafe', 'resto') then
    raise exception using errcode = 'P0001', message = 'INVALID_BUSINESS_TYPE';
  end if;
  insert into public.stores (organization_id, name, code) values (p_org, trim(p_name), p_code) returning id into v_store;
  insert into public.store_settings (store_id, store_name, business_type, service_percentage)
  values (v_store, trim(p_name), p_business_type, case when p_business_type = 'toko' then 0 else 5 end);
  insert into public.categories (store_id, name) values (v_store, 'Umum');
  return v_store;
end $$;

-- ---------------------------------------------------------------- produk contoh sesuai jenis usaha
create or replace function public.load_demo_products(p_store uuid)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  v_type text;
  v_a uuid; v_b uuid; v_c uuid; v_d uuid;
  v_n integer;
begin
  if auth.uid() is null or not public.has_store_role(p_store, array['owner', 'admin']::public.app_role[]) then
    raise exception using errcode = 'P0001', message = 'FORBIDDEN';
  end if;
  select business_type into v_type from public.store_settings where store_id = p_store;

  if v_type = 'kafe' then
    insert into public.categories (store_id, name) values (p_store, 'Kopi'), (p_store, 'Non-Kopi'), (p_store, 'Makanan'), (p_store, 'Camilan') on conflict do nothing;
    select id into v_a from public.categories where store_id = p_store and lower(name) = 'kopi';
    select id into v_b from public.categories where store_id = p_store and lower(name) = 'non-kopi';
    select id into v_c from public.categories where store_id = p_store and lower(name) = 'makanan';
    select id into v_d from public.categories where store_id = p_store and lower(name) = 'camilan';
    with ins as (
      insert into public.products (store_id, category_id, name, sku, cost_price, selling_price, stock, minimum_stock, is_favorite)
      values
        (p_store, v_a, 'Americano', 'KAFE-001', 6000, 18000, 100, 15, true),
        (p_store, v_a, 'Kopi Susu Gula Aren', 'KAFE-002', 8000, 22000, 100, 15, true),
        (p_store, v_a, 'Cappuccino', 'KAFE-003', 9000, 25000, 80, 15, false),
        (p_store, v_a, 'Latte', 'KAFE-004', 9500, 26000, 80, 15, false),
        (p_store, v_b, 'Matcha Latte', 'KAFE-005', 10000, 27000, 60, 10, true),
        (p_store, v_b, 'Teh Tarik', 'KAFE-006', 5000, 15000, 60, 10, false),
        (p_store, v_c, 'Nasi Goreng Kampung', 'KAFE-007', 14000, 28000, 40, 8, false),
        (p_store, v_c, 'Croissant Cokelat', 'KAFE-008', 9000, 22000, 30, 8, false),
        (p_store, v_d, 'Kentang Goreng', 'KAFE-009', 6000, 18000, 50, 10, false),
        (p_store, v_d, 'Brownies', 'KAFE-010', 7000, 16000, 24, 6, true)
      on conflict do nothing
      returning 1)
    select count(*) into v_n from ins;
  elsif v_type = 'resto' then
    insert into public.categories (store_id, name) values (p_store, 'Makanan Utama'), (p_store, 'Lauk'), (p_store, 'Minuman'), (p_store, 'Pencuci Mulut') on conflict do nothing;
    select id into v_a from public.categories where store_id = p_store and lower(name) = 'makanan utama';
    select id into v_b from public.categories where store_id = p_store and lower(name) = 'lauk';
    select id into v_c from public.categories where store_id = p_store and lower(name) = 'minuman';
    select id into v_d from public.categories where store_id = p_store and lower(name) = 'pencuci mulut';
    with ins as (
      insert into public.products (store_id, category_id, name, sku, cost_price, selling_price, stock, minimum_stock, is_favorite)
      values
        (p_store, v_a, 'Nasi Goreng Spesial', 'RESTO-001', 14000, 32000, 60, 10, true),
        (p_store, v_a, 'Mie Goreng Seafood', 'RESTO-002', 16000, 35000, 50, 10, false),
        (p_store, v_a, 'Soto Ayam', 'RESTO-003', 12000, 28000, 50, 10, true),
        (p_store, v_a, 'Gado-gado', 'RESTO-004', 10000, 25000, 40, 8, false),
        (p_store, v_b, 'Ayam Bakar', 'RESTO-005', 17000, 38000, 40, 8, true),
        (p_store, v_b, 'Ikan Gurame Goreng', 'RESTO-006', 28000, 55000, 20, 5, false),
        (p_store, v_c, 'Es Teh Manis', 'RESTO-007', 2000, 8000, 120, 20, true),
        (p_store, v_c, 'Jeruk Peras', 'RESTO-008', 5000, 14000, 80, 15, false),
        (p_store, v_d, 'Es Campur', 'RESTO-009', 7000, 18000, 40, 8, false),
        (p_store, v_d, 'Pisang Goreng', 'RESTO-010', 5000, 15000, 40, 8, false)
      on conflict do nothing
      returning 1)
    select count(*) into v_n from ins;
  else
    insert into public.categories (store_id, name) values (p_store, 'Makanan'), (p_store, 'Minuman'), (p_store, 'Camilan'), (p_store, 'Kebutuhan Harian') on conflict do nothing;
    select id into v_a from public.categories where store_id = p_store and lower(name) = 'makanan';
    select id into v_b from public.categories where store_id = p_store and lower(name) = 'minuman';
    select id into v_c from public.categories where store_id = p_store and lower(name) = 'camilan';
    select id into v_d from public.categories where store_id = p_store and lower(name) = 'kebutuhan harian';
    with ins as (
      insert into public.products (store_id, category_id, name, sku, barcode, cost_price, selling_price, stock, minimum_stock, is_favorite)
      values
        (p_store, v_a, 'Indomie Goreng', 'DEMO-001', '8991234510000', 2800, 3500, 120, 20, true),
        (p_store, v_a, 'Indomie Soto', 'DEMO-002', '8991234510137', 2650, 3300, 86, 20, false),
        (p_store, v_a, 'Roti Cokelat', 'DEMO-003', '8991234510274', 4800, 6500, 24, 8, false),
        (p_store, v_b, 'Aqua 600ml', 'DEMO-004', '8991234510411', 2900, 4000, 98, 20, true),
        (p_store, v_b, 'Teh Pucuk', 'DEMO-006', '8991234510685', 3700, 5000, 64, 12, true),
        (p_store, v_b, 'Kopi Susu', 'DEMO-007', '8991234510822', 5900, 8500, 8, 12, false),
        (p_store, v_c, 'Snack Kentang', 'DEMO-010', '8991234511233', 8400, 11000, 36, 10, false),
        (p_store, v_c, 'Wafer Cokelat', 'DEMO-012', '8991234511507', 1800, 2500, 150, 30, true),
        (p_store, v_d, 'Gula Pasir 1 Kg', 'DEMO-013', '8991234511644', 15200, 17500, 32, 10, false),
        (p_store, v_d, 'Minyak Goreng 1 L', 'DEMO-014', '8991234511781', 16500, 19000, 28, 10, false)
      on conflict do nothing
      returning 1)
    select count(*) into v_n from ins;
  end if;
  return v_n;
end $$;

-- ---------------------------------------------------------------- hak eksekusi untuk tanda tangan baru
revoke all on function public.create_organization(text, text, text) from public, anon;
grant execute on function public.create_organization(text, text, text) to authenticated;
revoke all on function public.create_store(uuid, text, text, text) from public, anon;
grant execute on function public.create_store(uuid, text, text, text) to authenticated;
revoke all on function public.load_demo_products(uuid) from public, anon;
grant execute on function public.load_demo_products(uuid) to authenticated;


-- ===== 20261203000006_orders_tables.sql =====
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
