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
