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
