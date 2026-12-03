import { rmSync } from 'node:fs'
import { adminClient, sql } from './admin'
import { USERS_FILE } from './global-setup'

/** Hapus seluruh data uji. Penjaga: hanya jalan bila semua pengguna adalah pengguna uji. */
export default async function globalTeardown() {
  const guard = JSON.parse(await sql(`select count(*) filter (where email like 'nextpos.e2e.%')::int as uji, count(*)::int as semua from auth.users`))[0]
  if (guard.semua !== guard.uji) { console.log('PEMBERSIHAN DILEWATI: ada pengguna non-uji.'); return }
  const admin = await adminClient()
  const objs = JSON.parse(await sql(`select bucket_id, name from storage.objects where bucket_id in ('product-images','store-logos')`)) as { bucket_id: string; name: string }[]
  for (const b of ['product-images', 'store-logos']) {
    const names = objs.filter((o) => o.bucket_id === b).map((o) => o.name)
    if (names.length) await admin.storage.from(b).remove(names)
  }
  await sql(`
    truncate public.order_items, public.orders, public.order_counters, public.restaurant_tables, public.refund_items, public.refunds, public.payments, public.transaction_items, public.transactions,
      public.stock_movements, public.inventory_adjustments, public.promotion_products, public.promotions, public.customers,
      public.products, public.categories, public.store_counters, public.audit_logs, public.store_settings,
      public.store_members, public.stores, public.organizations cascade;
    delete from auth.users where email like 'nextpos.e2e.%';`)
  const left = await sql(`select (select count(*) from auth.users) as users, (select count(*) from public.products) as produk, (select count(*) from storage.objects) as berkas`)
  console.log('PEMBERSIHAN E2E:', left)
  try { rmSync(USERS_FILE) } catch { /* diabaikan */ }
}
