import { rmSync } from 'node:fs'
import { adminClient, sql } from './admin'
import { USERS_FILE } from './global-setup'

/**
 * Hapus data uji SAJA. Cakupannya dibatasi: hanya toko milik organisasi yang SELURUH anggotanya akun uji
 * (email nextpos.e2e.*), lalu akun ujinya. Organisasi/toko/produk/transaksi nyata tidak tersentuh.
 */
const SCOPE = `
  create temp table _t_users on commit drop as select id from auth.users where email like 'nextpos.e2e.%';
  create temp table _t_orgs on commit drop as
    select organization_id as id from public.store_members group by organization_id
    having bool_and(user_id in (select id from _t_users));
  create temp table _t_stores on commit drop as select id from public.stores where organization_id in (select id from _t_orgs);
`

export default async function globalTeardown() {
  const admin = await adminClient()
  // berkas Storage milik toko uji
  const objs = JSON.parse(await sql(`
    with t_users as (select id from auth.users where email like 'nextpos.e2e.%'),
         t_orgs as (select organization_id as id from public.store_members group by organization_id having bool_and(user_id in (select id from t_users))),
         t_stores as (select id from public.stores where organization_id in (select id from t_orgs))
    select bucket_id, name from storage.objects
     where bucket_id in ('product-images','store-logos') and split_part(name, '/', 1) in (select id::text from t_stores)`)) as { bucket_id: string; name: string }[]
  for (const b of ['product-images', 'store-logos']) {
    const names = objs.filter((o) => o.bucket_id === b).map((o) => o.name)
    if (names.length) await admin.storage.from(b).remove(names)
  }
  const out = await sql(`begin;
    ${SCOPE}
    delete from public.refund_items where refund_id in (select id from public.refunds where store_id in (select id from _t_stores));
    delete from public.refunds where store_id in (select id from _t_stores);
    delete from public.transactions where store_id in (select id from _t_stores);
    delete from public.orders where store_id in (select id from _t_stores);
    delete from public.stock_movements where store_id in (select id from _t_stores);
    delete from public.inventory_adjustments where store_id in (select id from _t_stores);
    -- baris anak yang punya trigger audit dihapus dulu selagi toko masih ada (jejak audit baru menunjuk toko itu)
    delete from public.products where store_id in (select id from _t_stores);
    delete from public.categories where store_id in (select id from _t_stores);
    delete from public.promotions where store_id in (select id from _t_stores);
    delete from public.customers where store_id in (select id from _t_stores);
    delete from public.restaurant_tables where store_id in (select id from _t_stores);
    delete from public.store_settings where store_id in (select id from _t_stores);
    delete from public.store_members where store_id in (select id from _t_stores);
    delete from public.audit_logs where store_id in (select id from _t_stores) or organization_id in (select id from _t_orgs);
    delete from public.stores where id in (select id from _t_stores);
    delete from public.organizations where id in (select id from _t_orgs);
    delete from auth.users where id in (select id from _t_users);
    commit;
    select (select count(*) from auth.users where email like 'nextpos.e2e.%') as sisa_pengguna_uji,
           (select count(*) from auth.users) as pengguna_total, (select count(*) from public.stores) as toko_total,
           (select count(*) from public.products) as produk_total, (select count(*) from public.transactions) as transaksi_total`)
  console.log('PEMBERSIHAN E2E (hanya data uji):', out)
  try { rmSync(USERS_FILE) } catch { /* diabaikan */ }
}
