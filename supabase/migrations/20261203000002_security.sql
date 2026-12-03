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
