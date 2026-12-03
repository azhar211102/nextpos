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
