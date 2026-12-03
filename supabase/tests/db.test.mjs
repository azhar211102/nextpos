// Uji database NEXTPOS pada PostgreSQL lokal (PGlite) dengan migrasi SQL yang sama persis seperti di Supabase.
// Menguji: isolasi RLS, hak peran, checkout atomik, idempotensi, diskon/promo, refund, stok, laporan, storage.
import { PGlite } from '@electric-sql/pglite'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test, { before, after } from 'node:test'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const db = new PGlite()

const U = {
  A: '00000000-0000-4000-8000-00000000000a', // owner org 1
  B: '00000000-0000-4000-8000-00000000000b', // cashier org 1
  C: '00000000-0000-4000-8000-00000000000c', // manager org 1
  D: '00000000-0000-4000-8000-00000000000d', // owner org 2
  E: '00000000-0000-4000-8000-00000000000e', // admin org 1
  F: '00000000-0000-4000-8000-00000000000f', // pengguna tanpa toko
}
const email = (k) => `${k.toLowerCase()}@contoh.id`
let S1, S2 // store id
let P = {} // product ids
let CAT2

async function as(uid, sql, params = []) {
  await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${uid ?? ''}', false)`)
  try { return await db.query(sql, params) } finally { await db.exec('reset role') }
}
const sys = (sql, params = []) => db.query(sql, params)
const rejects = (promise, code) =>
  assert.rejects(promise, (e) => { assert.ok(String(e.message).includes(code), `diharapkan "${code}", dapat "${e.message}"`); return true })
let keyN = 0
const key = () => `idem-key-${String(++keyN).padStart(6, '0')}`
const items = (...pairs) => JSON.stringify(pairs.map(([product_id, quantity, extra]) => ({ product_id, quantity, ...(extra ?? {}) })))
async function checkout(uid, store, itemsJson, payment, opts = {}) {
  const r = await as(uid, 'select public.checkout($1, $2::jsonb, $3::jsonb, $4, $5, $6::jsonb, $7, $8) as r', [
    store, itemsJson, JSON.stringify(payment), opts.customer ?? null, opts.promo ?? null,
    opts.manual ? JSON.stringify(opts.manual) : null, opts.key ?? key(), opts.notes ?? '',
  ])
  return r.rows[0].r
}
const cash = (n) => ({ method: 'cash', amount_paid: n })
const stock = async (id) => Number((await sys('select stock from public.products where id = $1', [id])).rows[0].stock)
const txnCount = async () => Number((await sys('select count(*)::int as n from public.transactions')).rows[0].n)

before(async () => {
  await db.exec(readFileSync(join(here, 'stubs.sql'), 'utf8'))
  const dir = join(here, '..', 'migrations')
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) await db.exec(readFileSync(join(dir, f), 'utf8'))
  for (const [k, id] of Object.entries(U)) {
    await sys('insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, $3::jsonb)', [id, email(k), JSON.stringify({ full_name: `Pengguna ${k}` })])
  }
  S1 = (await as(U.A, `select public.create_organization('Org Satu', 'Toko A') as r`)).rows[0].r.store_id
  S2 = (await as(U.D, `select public.create_organization('Org Dua', 'Toko D') as r`)).rows[0].r.store_id
  await as(U.A, 'select public.add_store_member($1, $2, $3)', [S1, email('B'), 'cashier'])
  await as(U.A, 'select public.add_store_member($1, $2, $3)', [S1, email('C'), 'manager'])
  await as(U.A, 'select public.add_store_member($1, $2, $3)', [S1, email('E'), 'admin'])
  const ins = async (name, sku, cost, price, stockN, active = true) =>
    (await as(U.C, `insert into public.products (store_id, name, sku, cost_price, selling_price, stock, minimum_stock, is_active) values ($1,$2,$3,$4,$5,$6,5,$7) returning id`,
      [S1, name, sku, cost, price, stockN, active])).rows[0].id
  P.indomie = await ins('Indomie Goreng', 'SKU-1', 2800, 3500, 100)
  P.aqua = await ins('Aqua 600ml', 'SKU-2', 2900, 4000, 50)
  P.off = await ins('Produk Nonaktif', 'SKU-3', 1000, 2000, 10, false)
  P.roti = await ins('Roti Cokelat', 'SKU-4', 4800, 6500, 3)
  P.d1 = (await as(U.D, `insert into public.products (store_id, name, sku, cost_price, selling_price, stock) values ($1,'Produk D','D-1',1,2,5) returning id`, [S2])).rows[0].id
  CAT2 = (await as(U.D, `insert into public.categories (store_id, name) values ($1, 'Kategori D') returning id`, [S2])).rows[0].id
})
after(async () => { await db.close() })

// ------------------------------------------------------------------ isolasi & hak
test('RLS: organisasi lain tidak bisa membaca data organisasi ini', async () => {
  for (const t of ['products', 'transactions', 'store_settings', 'store_members', 'stock_movements', 'customers', 'categories', 'promotions', 'inventory_adjustments', 'refunds', 'audit_logs']) {
    // pastikan baris memang ada (diperiksa sebagai superuser), lalu D tidak boleh melihatnya
    const exist = await sys(`select count(*)::int as n from public.${t} where store_id = $1`, [S1])
    const seen = await as(U.D, `select count(*)::int as n from public.${t} where store_id = $1`, [S1])
    assert.equal(seen.rows[0].n, 0, `D melihat baris ${t} milik org 1 (ada ${exist.rows[0].n})`)
  }
  assert.equal((await as(U.D, 'select count(*)::int as n from public.stores where id = $1', [S1])).rows[0].n, 0)
  assert.equal((await as(U.D, 'select count(*)::int as n from public.organizations')).rows[0].n, 1) // hanya org D
  assert.equal((await as(U.D, 'select count(*)::int as n from public.products')).rows[0].n, 1) // hanya produk D
  assert.equal((await as(U.F, 'select count(*)::int as n from public.products')).rows[0].n, 0) // tanpa keanggotaan
  assert.equal((await as(U.D, 'select count(*)::int as n from public.user_profiles where id = $1', [U.B])).rows[0].n, 0) // profil org lain
})

test('RLS: tidak bisa menulis ke toko organisasi lain', async () => {
  await assert.rejects(as(U.D, `insert into public.products (store_id, name, sku, selling_price) values ($1, 'x', 'x', 1)`, [S1]))
  await assert.rejects(as(U.D, `insert into public.customers (store_id, name) values ($1, 'x')`, [S1]))
  await rejects(checkout(U.D, S1, items([P.indomie, 1]), cash(10000)), 'FORBIDDEN')
  await rejects(as(U.D, 'select public.adjust_stock($1, $2, 5, $3)', [P.indomie, 'stock_in', 'x']), 'FORBIDDEN')
  await rejects(as(U.D, 'select public.report_stock($1)', [S1]), 'FORBIDDEN')
})

test('RLS: produk tidak bisa dipindah/diberi kategori lintas toko', async () => {
  await rejects(as(U.C, 'update public.products set category_id = $1 where id = $2', [CAT2, P.indomie]), 'CATEGORY_STORE_MISMATCH')
  await rejects(as(U.C, 'update public.products set store_id = $1 where id = $2', [S2, P.indomie]), 'permission denied')
})

test('Kasir: hanya membaca katalog; tidak bisa ubah harga, stok, atau hapus', async () => {
  assert.ok((await as(U.B, 'select count(*)::int as n from public.products where store_id = $1', [S1])).rows[0].n >= 4)
  const upd = await as(U.B, 'update public.products set selling_price = 1 where id = $1', [P.indomie])
  assert.equal(upd.affectedRows ?? 0, 0)
  assert.equal(Number((await sys('select selling_price from public.products where id = $1', [P.indomie])).rows[0].selling_price), 3500)
  await rejects(as(U.B, 'update public.products set stock = 9999 where id = $1', [P.indomie]), 'permission denied')
  const del = await as(U.B, 'delete from public.products where id = $1', [P.indomie])
  assert.equal(del.affectedRows ?? 0, 0)
  await assert.rejects(as(U.B, `insert into public.products (store_id, name, sku, selling_price) values ($1,'x','x',1)`, [S1]))
  await rejects(as(U.B, 'update public.store_settings set tax_percentage = 0 where store_id = $1', [S1]).then((r) => { if (!r.affectedRows) throw new Error('permission denied (0 baris)'); return r }), 'permission denied')
})

test('Kasir: tidak bisa menulis/menghapus transaksi langsung, dan tidak bisa membaca audit', async () => {
  await rejects(as(U.B, `insert into public.transactions (transaction_number, store_id, cashier_id, subtotal, total, idempotency_key) values ('X', $1, $2, 1, 1, 'abcdefghij')`, [S1, U.B]), 'permission denied')
  await rejects(as(U.B, 'delete from public.transactions'), 'permission denied')
  await rejects(as(U.B, 'update public.transactions set total = 1'), 'permission denied')
  await rejects(as(U.B, 'delete from public.stock_movements'), 'permission denied')
  assert.equal((await as(U.B, 'select count(*)::int as n from public.audit_logs')).rows[0].n, 0)
})

test('Kasir boleh menambah pelanggan tetapi tidak menghapusnya', async () => {
  const c = await as(U.B, `insert into public.customers (store_id, name, phone) values ($1, 'Bu Ani', '0812') returning id`, [S1])
  const del = await as(U.B, 'delete from public.customers where id = $1', [c.rows[0].id])
  assert.equal(del.affectedRows ?? 0, 0)
  assert.equal((await as(U.C, 'delete from public.customers where id = $1', [c.rows[0].id])).affectedRows, 1)
})

test('Manajer boleh ubah harga dan perubahannya tercatat di audit_logs', async () => {
  await as(U.C, 'update public.products set selling_price = 3600 where id = $1', [P.indomie])
  await as(U.C, 'update public.products set selling_price = 3500 where id = $1', [P.indomie])
  const logs = await as(U.A, `select old_data, new_data from public.audit_logs where entity = 'products' and entity_id = $1 and action = 'update' order by created_at`, [P.indomie])
  assert.equal(logs.rows.length, 2)
  assert.equal(Number(logs.rows[0].new_data.selling_price), 3600)
  assert.equal(Number(logs.rows[0].old_data.selling_price), 3500)
  assert.equal((await as(U.C, 'select count(*)::int as n from public.audit_logs')).rows[0].n, 0) // manajer tidak membaca audit
})

test('Stok tidak bisa diubah langsung, dan stok awal tercatat di buku stok', async () => {
  await rejects(as(U.C, 'update public.products set stock = 1 where id = $1', [P.indomie]), 'permission denied')
  const m = await sys(`select quantity, stock_after, movement_type from public.stock_movements where product_id = $1 order by created_at limit 1`, [P.indomie])
  assert.equal(m.rows[0].quantity, 100)
  assert.equal(m.rows[0].movement_type, 'stock_in')
})

// ------------------------------------------------------------------ checkout
test('Checkout tunai: harga dari database, pajak, kembalian, stok, snapshot', async () => {
  const before = { i: await stock(P.indomie), a: await stock(P.aqua) }
  // klien mencoba memanipulasi harga/total — diabaikan
  const r = await checkout(U.B, S1, items([P.indomie, 2, { price: 1, total: 1 }], [P.aqua, 1]), cash(15000))
  const t = r.transaction
  assert.match(t.transaction_number, /^TRX-\d{6}-0001$/)
  assert.equal(Number(t.subtotal), 11000)
  assert.equal(Number(t.tax), 1210)
  assert.equal(Number(t.total), 12210)
  assert.equal(r.payment.payment_method, 'cash')
  assert.equal(Number(r.payment.change_amount), 2790)
  assert.equal(r.replayed, false)
  assert.equal(r.items.length, 2)
  assert.equal(Number(r.items.find((i) => i.sku === 'SKU-1').unit_price), 3500)
  assert.equal(r.cashier_name, 'Pengguna B')
  assert.equal(await stock(P.indomie), before.i - 2)
  assert.equal(await stock(P.aqua), before.a - 1)
  const mv = await sys(`select quantity, stock_before, stock_after from public.stock_movements where reference_id = $1 and movement_type = 'sale' order by quantity`, [t.id])
  assert.equal(mv.rows.length, 2)
  assert.ok(mv.rows.every((x) => x.stock_after === x.stock_before + x.quantity))
  // snapshot tidak berubah ketika harga produk diubah
  await as(U.C, 'update public.products set selling_price = 9999, name = $2 where id = $1', [P.indomie, 'Nama Baru'])
  const snap = await as(U.B, 'select product_name, unit_price from public.transaction_items where transaction_id = $1 and sku = $2', [t.id, 'SKU-1'])
  assert.equal(snap.rows[0].product_name, 'Indomie Goreng')
  assert.equal(Number(snap.rows[0].unit_price), 3500)
  await as(U.C, 'update public.products set selling_price = 3500, name = $2 where id = $1', [P.indomie, 'Indomie Goreng'])
  // nomor berikutnya berurutan
  const r2 = await checkout(U.B, S1, items([P.aqua, 1]), cash(5000))
  assert.match(r2.transaction.transaction_number, /^TRX-\d{6}-0002$/)
})

test('Checkout ditolak tanpa mengubah apa pun: uang kurang, stok kurang, produk nonaktif, item tidak sah', async () => {
  const n0 = await txnCount(); const s0 = await stock(P.indomie)
  await rejects(checkout(U.B, S1, items([P.indomie, 1]), cash(1000)), 'INSUFFICIENT_PAYMENT')
  await rejects(checkout(U.B, S1, items([P.roti, 4]), cash(100000)), 'INSUFFICIENT_STOCK')
  await rejects(checkout(U.B, S1, items([P.off, 1]), cash(100000)), 'PRODUCT_INACTIVE')
  await rejects(checkout(U.B, S1, items([P.d1, 1]), cash(100000)), 'PRODUCT_NOT_FOUND') // produk toko lain
  await rejects(checkout(U.B, S1, JSON.stringify([{ product_id: P.indomie, quantity: -1 }]), cash(100000)), 'INVALID_QUANTITY')
  await rejects(checkout(U.B, S1, JSON.stringify([{ product_id: P.indomie, quantity: 1.5 }]), cash(100000)), 'INVALID_QUANTITY')
  await rejects(checkout(U.B, S1, JSON.stringify([{ product_id: P.indomie, quantity: '2' }]), cash(100000)), 'INVALID_ITEMS')
  await rejects(checkout(U.B, S1, '[]', cash(100000)), 'INVALID_ITEMS')
  await rejects(checkout(U.B, S1, items([P.indomie, 1]), { method: 'bitcoin' }), 'INVALID_PAYMENT_METHOD')
  await rejects(checkout(null, S1, items([P.indomie, 1]), cash(10000)), 'UNAUTHENTICATED')
  await rejects(as(U.B, `select public.checkout($1, $2::jsonb, $3::jsonb, null, null, null, 'pendek', '')`, [S1, items([P.indomie, 1]), JSON.stringify(cash(10000))]), 'IDEMPOTENCY_KEY_REQUIRED')
  assert.equal(await txnCount(), n0)
  assert.equal(await stock(P.indomie), s0)
})

test('Overselling: permintaan berurutan tidak bisa melewati stok (roti stok 3)', async () => {
  await checkout(U.B, S1, items([P.roti, 2]), cash(50000))
  await checkout(U.B, S1, items([P.roti, 1]), cash(50000))
  assert.equal(await stock(P.roti), 0)
  await rejects(checkout(U.B, S1, items([P.roti, 1]), cash(50000)), 'INSUFFICIENT_STOCK')
  assert.equal(await stock(P.roti), 0)
  await as(U.C, 'select public.adjust_stock($1, $2, 3, $3)', [P.roti, 'stock_in', 'isi ulang'])
})

test('Idempotensi: kunci sama tidak membuat transaksi/stock ganda', async () => {
  const k = key(); const s0 = await stock(P.indomie)
  const a = await checkout(U.B, S1, items([P.indomie, 3]), cash(20000), { key: k })
  const b = await checkout(U.B, S1, items([P.indomie, 3]), cash(20000), { key: k })
  assert.equal(a.transaction.id, b.transaction.id)
  assert.equal(b.replayed, true)
  assert.equal(await stock(P.indomie), s0 - 3)
  assert.equal(Number((await sys('select count(*)::int as n from public.transactions where idempotency_key = $1', [k])).rows[0].n), 1)
})

test('Pembayaran non-tunai (simulasi): jumlah = total, referensi SIM-', async () => {
  for (const method of ['qris', 'debit', 'credit']) {
    const r = await checkout(U.B, S1, items([P.indomie, 1]), { method, amount_paid: 1 })
    assert.equal(r.payment.payment_method, method)
    assert.equal(Number(r.payment.amount_paid), Number(r.transaction.total))
    assert.equal(Number(r.payment.change_amount), 0)
    assert.match(r.payment.payment_reference, /^SIM-/)
  }
})

test('Diskon dan promo divalidasi di database', async () => {
  const today = (await sys('select current_date::text as d')).rows[0].d
  const mkPromo = async (name, type, val, min, start, end, all = true, prods = []) => {
    const p = (await as(U.C, `insert into public.promotions (store_id, name, discount_type, discount_value, min_subtotal, starts_on, ends_on, applies_to_all) values ($1,$2,$3,$4,$5,${start},${end},$6) returning id`,
      [S1, name, type, val, min, all])).rows[0].id
    for (const pr of prods) await as(U.C, 'insert into public.promotion_products (promotion_id, product_id) values ($1,$2)', [p, pr])
    return p
  }
  const hemat = await mkPromo('Hemat10', 'percent', 10, 10000, 'current_date - 1', 'current_date + 30')
  const lama = await mkPromo('Lama', 'percent', 50, 0, 'current_date - 40', 'current_date - 10')
  const aquaOnly = await mkPromo('KhususAqua', 'fixed', 1000, 0, 'current_date - 1', 'current_date + 5', false, [P.aqua])
  assert.ok(today)
  // promo persen: 4 x 3.500 = 14.000 → diskon 1.400 → 12.600 → pajak 1.386 → 13.986
  const r = await checkout(U.B, S1, items([P.indomie, 4]), cash(20000), { promo: hemat })
  assert.equal(Number(r.transaction.discount), 1400)
  assert.equal(Number(r.transaction.tax), 1386)
  assert.equal(Number(r.transaction.total), 13986)
  await rejects(checkout(U.B, S1, items([P.indomie, 4]), cash(20000), { promo: lama }), 'PROMO_EXPIRED')
  await rejects(checkout(U.B, S1, items([P.indomie, 1]), cash(20000), { promo: hemat }), 'PROMO_MIN_SUBTOTAL')
  await rejects(checkout(U.B, S1, items([P.indomie, 1]), cash(20000), { promo: aquaOnly }), 'PROMO_NOT_APPLICABLE')
  await rejects(checkout(U.B, S1, items([P.indomie, 4]), cash(20000), { promo: hemat, manual: { type: 'percent', value: 1 } }), 'DISCOUNT_CONFLICT')
  await rejects(checkout(U.D, S1, items([P.indomie, 4]), cash(20000), { promo: hemat }), 'FORBIDDEN')
  // promo hanya produk tertentu: diskon dialokasikan hanya ke baris yang berhak
  const q = await checkout(U.B, S1, items([P.indomie, 1], [P.aqua, 2]), cash(20000), { promo: aquaOnly })
  assert.equal(Number(q.transaction.discount), 1000)
  assert.equal(Number(q.transaction.total), 11655) // (3.500+8.000-1.000)=10.500 + 11%
  assert.equal(Number(q.items.find((i) => i.sku === 'SKU-1').discount), 0)
  assert.equal(Number(q.items.find((i) => i.sku === 'SKU-2').discount), 1000)
  // diskon manual: batas kasir 10%
  await rejects(checkout(U.B, S1, items([P.indomie, 10]), cash(99999), { manual: { type: 'percent', value: 20 } }), 'DISCOUNT_NOT_ALLOWED')
  await rejects(checkout(U.B, S1, items([P.indomie, 1]), cash(99999), { manual: { type: 'fixed', value: 1000 } }), 'DISCOUNT_NOT_ALLOWED')
  await rejects(checkout(U.C, S1, items([P.indomie, 1]), cash(99999), { manual: { type: 'fixed', value: 99999 } }), 'DISCOUNT_TOO_LARGE')
  await rejects(checkout(U.C, S1, items([P.indomie, 1]), cash(99999), { manual: { type: 'percent', value: 101 } }), 'INVALID_DISCOUNT')
  const m = await checkout(U.B, S1, items([P.indomie, 10]), cash(50000), { manual: { type: 'percent', value: 5 } })
  assert.equal(Number(m.transaction.discount), 1750)
  assert.equal(Number(m.transaction.total), 36908) // 33.250 + pajak 3.658 (3.657,5 dibulatkan naik)
  const big = await checkout(U.C, S1, items([P.indomie, 10]), cash(50000), { manual: { type: 'percent', value: 20 } })
  assert.equal(Number(big.transaction.discount), 7000)
  // jumlah diskon per baris selalu sama dengan diskon transaksi
  const sum = await sys('select (select discount from public.transactions where id = $1) - coalesce(sum(discount), 0) as d from public.transaction_items where transaction_id = $1', [big.transaction.id])
  assert.equal(Number(sum.rows[0].d), 0)
})

test('Format nomor transaksi mengikuti pengaturan toko', async () => {
  await as(U.A, `update public.store_settings set transaction_number_format = 'INV/{YYYY}/{SEQ5}' where store_id = $1`, [S1])
  const r = await checkout(U.B, S1, items([P.aqua, 1]), cash(5000))
  assert.match(r.transaction.transaction_number, /^INV\/\d{4}\/00001$/)
  const r2 = await checkout(U.B, S1, items([P.aqua, 1]), cash(5000))
  assert.match(r2.transaction.transaction_number, /^INV\/\d{4}\/00002$/)
  await assert.rejects(as(U.A, `update public.store_settings set transaction_number_format = 'TANPA-URUTAN' where store_id = $1`, [S1]))
  await as(U.A, `update public.store_settings set transaction_number_format = 'TRX-{YYMMDD}-{SEQ4}' where store_id = $1`, [S1])
  assert.equal((await sys(`select count(distinct transaction_number)::int = count(*)::int as ok from public.transactions`)).rows[0].ok, true)
})

// ------------------------------------------------------------------ refund
test('Refund: hanya manajer ke atas, parsial lalu penuh, stok kembali, total pas, idempoten', async () => {
  const t = (await checkout(U.B, S1, items([P.aqua, 4]), cash(20000))).transaction // 16.000 + 1.760 = 17.760
  assert.equal(Number(t.total), 17760)
  const itemId = (await sys('select id from public.transaction_items where transaction_id = $1', [t.id])).rows[0].id
  const s0 = await stock(P.aqua)
  await rejects(as(U.B, 'select public.refund_transaction($1, null, $2, $3)', [t.id, 'x', key()]), 'FORBIDDEN')
  await rejects(as(U.D, 'select public.refund_transaction($1, null, $2, $3)', [t.id, 'x', key()]), 'FORBIDDEN')
  await rejects(as(U.C, 'select public.refund_transaction($1, null, $2, $3)', [t.id, '   ', key()]), 'REASON_REQUIRED')
  await rejects(as(U.C, 'select public.refund_transaction($1, $2::jsonb, $3, $4)', [t.id, JSON.stringify([{ transaction_item_id: itemId, quantity: 5 }]), 'rusak', key()]), 'REFUND_EXCEEDS_PURCHASED')

  const k = key()
  const part = (await as(U.C, 'select public.refund_transaction($1, $2::jsonb, $3, $4) as r', [t.id, JSON.stringify([{ transaction_item_id: itemId, quantity: 1 }]), 'Kemasan rusak', k])).rows[0].r
  assert.equal(Number(part.amount), 4440) // 1/4 × 17.760
  assert.equal(part.receipt.transaction.transaction_status, 'partially_refunded')
  assert.equal(await stock(P.aqua), s0 + 1)
  const again = (await as(U.C, 'select public.refund_transaction($1, $2::jsonb, $3, $4) as r', [t.id, JSON.stringify([{ transaction_item_id: itemId, quantity: 1 }]), 'Kemasan rusak', k])).rows[0].r
  assert.equal(again.replayed, true)
  assert.equal(await stock(P.aqua), s0 + 1) // tidak bertambah dua kali

  await rejects(as(U.C, 'select public.refund_transaction($1, $2::jsonb, $3, $4)', [t.id, JSON.stringify([{ transaction_item_id: itemId, quantity: 4 }]), 'rusak', key()]), 'REFUND_EXCEEDS_PURCHASED')
  const rest = (await as(U.E, 'select public.refund_transaction($1, null, $2, $3) as r', [t.id, 'Batal pembelian', key()])).rows[0].r // admin boleh
  assert.equal(Number(rest.amount), 13320)
  assert.equal(rest.receipt.transaction.transaction_status, 'refunded')
  assert.equal(Number(rest.receipt.transaction.refunded_total), 17760)
  assert.equal(await stock(P.aqua), s0 + 4)
  await rejects(as(U.C, 'select public.refund_transaction($1, null, $2, $3)', [t.id, 'lagi', key()]), 'ALREADY_REFUNDED')
  // transaksi asli tidak terhapus; buku stok memuat return
  assert.equal((await as(U.B, 'select count(*)::int as n from public.transactions where id = $1', [t.id])).rows[0].n, 1)
  assert.equal((await sys(`select count(*)::int as n from public.stock_movements where movement_type = 'return' and product_id = $1`, [P.aqua])).rows[0].n, 2)
  assert.ok((await as(U.A, `select count(*)::int as n from public.audit_logs where action = 'refund' and entity_id = $1`, [t.id])).rows[0].n === 2)
})

test('Produk yang sudah punya riwayat transaksi tidak bisa dihapus', async () => {
  await assert.rejects(as(U.C, 'delete from public.products where id = $1', [P.indomie]), /foreign key|violates/i)
})

// ------------------------------------------------------------------ stok manual
test('Stok manual: masuk, keluar, opname; tidak bisa negatif; kasir ditolak', async () => {
  const s0 = await stock(P.indomie)
  const a = (await as(U.C, 'select public.adjust_stock($1, $2, 10, $3) as r', [P.indomie, 'stock_in', 'barang datang'])).rows[0].r
  assert.equal(a.stock_after, s0 + 10)
  await as(U.C, 'select public.adjust_stock($1, $2, 4, $3)', [P.indomie, 'stock_out', 'rusak'])
  await as(U.C, 'select public.adjust_stock($1, $2, 50, $3)', [P.indomie, 'adjustment', 'stok opname'])
  assert.equal(await stock(P.indomie), 50)
  await rejects(as(U.C, 'select public.adjust_stock($1, $2, 9999, $3)', [P.indomie, 'stock_out', 'x']), 'INSUFFICIENT_STOCK')
  await rejects(as(U.C, 'select public.adjust_stock($1, $2, 50, $3)', [P.indomie, 'adjustment', 'sama']), 'STOCK_UNCHANGED')
  await rejects(as(U.C, 'select public.adjust_stock($1, $2, 0, $3)', [P.indomie, 'stock_in', 'nol']), 'INVALID_QUANTITY')
  await rejects(as(U.C, 'select public.adjust_stock($1, $2, 1, $3)', [P.indomie, 'sale', 'tipe salah']), 'INVALID_MOVEMENT_TYPE')
  await rejects(as(U.B, 'select public.adjust_stock($1, $2, 1, $3)', [P.indomie, 'stock_in', 'x']), 'FORBIDDEN')
  assert.equal(Number((await sys('select count(*)::int as n from public.inventory_adjustments where product_id = $1', [P.indomie])).rows[0].n), 3)
})

test('Invarian: stok setiap produk = jumlah seluruh pergerakan stoknya', async () => {
  const bad = await sys(`select p.name from public.products p where p.stock <> (select coalesce(sum(m.quantity), 0) from public.stock_movements m where m.product_id = p.id)`)
  assert.deepEqual(bad.rows, [])
  assert.equal((await sys('select count(*)::int as n from public.products where stock < 0')).rows[0].n, 0)
})

// ------------------------------------------------------------------ laporan
test('Laporan: angka sama dengan data transaksi, hak akses dijaga', async () => {
  const today = (await sys(`select (now() at time zone 'Asia/Jakarta')::date::text as d`)).rows[0].d
  const rep = (await as(U.C, 'select public.report_summary($1, $2::date, $3::date) as r', [S1, today, today])).rows[0].r
  const exp = (await sys(`select coalesce(sum(total - refunded_total),0) as s, count(*) filter (where transaction_status <> 'refunded')::int as c from public.transactions where store_id = $1`, [S1])).rows[0]
  assert.equal(Number(rep.total_sales), Number(exp.s))
  assert.equal(rep.transaction_count, exp.c)
  assert.ok(rep.top_products.length > 0)
  assert.equal(rep.series.length >= 1, true)
  assert.equal(rep.range.unit, 'hour')
  const pm = rep.payment_methods.reduce((s, x) => s + Number(x.amount), 0)
  assert.equal(pm, Number(rep.total_sales))
  assert.ok(Number(rep.gross_profit) > 0)
  // filter produk
  const one = (await as(U.C, 'select public.report_summary($1, $2::date, $3::date, null, null, $4) as r', [S1, today, today, P.aqua])).rows[0].r
  assert.ok(Number(one.total_sales) > 0 && Number(one.total_sales) < Number(rep.total_sales))
  assert.ok(one.top_products.every((p) => p.product_id === P.aqua))
  // hak akses
  await rejects(as(U.B, 'select public.report_summary($1, $2::date, $3::date)', [S1, today, today]), 'FORBIDDEN')
  await rejects(as(U.D, 'select public.report_summary($1, $2::date, $3::date)', [S1, today, today]), 'FORBIDDEN')
  await rejects(as(U.C, 'select public.report_summary($1, $2::date, $3::date)', [S1, today, '2020-01-01']), 'INVALID_RANGE')
  const st = (await as(U.B, 'select public.report_stock($1) as r', [S1])).rows[0].r
  assert.ok(st.total_products >= 4)
})

// ------------------------------------------------------------------ anggota
test('Manajemen anggota: batas admin, pemilik terakhir, kasir ditolak', async () => {
  await rejects(as(U.E, 'select public.add_store_member($1, $2, $3)', [S1, email('F'), 'owner']), 'FORBIDDEN')
  await rejects(as(U.E, 'select public.add_store_member($1, $2, $3)', [S1, email('F'), 'admin']), 'FORBIDDEN')
  await rejects(as(U.B, 'select public.add_store_member($1, $2, $3)', [S1, email('F'), 'cashier']), 'FORBIDDEN')
  await rejects(as(U.A, 'select public.add_store_member($1, $2, $3)', [S1, 'tidakada@contoh.id', 'cashier']), 'USER_NOT_FOUND')
  const fid = (await as(U.E, 'select public.add_store_member($1, $2, $3) as r', [S1, email('F'), 'cashier'])).rows[0].r
  assert.equal(await as(U.F, 'select public.store_role($1) as r', [S1]).then((r) => r.rows[0].r), 'cashier')
  await rejects(as(U.E, 'select public.set_member_role($1, $2)', [fid, 'admin']), 'FORBIDDEN')
  await as(U.E, 'select public.set_member_active($1, false)', [fid])
  assert.equal(await as(U.F, 'select public.store_role($1) as r', [S1]).then((r) => r.rows[0].r), null)
  await rejects(checkout(U.F, S1, items([P.aqua, 1]), cash(5000)), 'FORBIDDEN') // akun nonaktif
  const ownerMember = (await sys(`select id from public.store_members where user_id = $1 and store_id = $2`, [U.A, S1])).rows[0].id
  await rejects(as(U.A, 'select public.set_member_role($1, $2)', [ownerMember, 'admin']), 'LAST_OWNER')
  await rejects(as(U.A, 'select public.set_member_active($1, false)', [ownerMember]), 'CANNOT_DEACTIVATE_SELF')
  // anggota tidak bisa menulis tabel anggota langsung
  await rejects(as(U.B, `update public.store_members set role = 'owner' where user_id = $1`, [U.B]), 'permission denied')
  await rejects(as(U.A, `insert into public.store_members (user_id, organization_id, store_id, role) values ($1, gen_random_uuid(), $2, 'owner')`, [U.F, S1]), 'permission denied')
})

test('Pemilik organisasi otomatis punya akses ke toko baru dan terisolasi dari organisasi lain', async () => {
  const org = (await sys('select organization_id from public.stores where id = $1', [S1])).rows[0].organization_id
  const s3 = (await as(U.A, `select public.create_store($1, 'Cabang B', 'cabang-b') as r`, [org])).rows[0].r
  assert.equal(await as(U.A, 'select public.store_role($1) as r', [s3]).then((r) => r.rows[0].r), 'owner')
  assert.equal(await as(U.B, 'select public.store_role($1) as r', [s3]).then((r) => r.rows[0].r), null) // kasir toko A tidak otomatis masuk cabang B
  assert.equal(await as(U.D, 'select public.store_role($1) as r', [s3]).then((r) => r.rows[0].r), null)
  await rejects(as(U.D, `select public.create_store($1, 'Curang', 'curang')`, [org]), 'FORBIDDEN')
  await rejects(checkout(U.B, s3, items([P.aqua, 1]), cash(5000)), 'FORBIDDEN')
})

// ------------------------------------------------------------------ storage
test('Storage: kasir tidak bisa unggah; manajer bisa; organisasi lain tidak bisa membaca', async () => {
  await assert.rejects(as(U.B, `insert into storage.objects (bucket_id, name) values ('product-images', $1)`, [`${S1}/a/x.png`]))
  await as(U.C, `insert into storage.objects (bucket_id, name) values ('product-images', $1)`, [`${S1}/a/x.png`])
  await assert.rejects(as(U.C, `insert into storage.objects (bucket_id, name) values ('store-logos', $1)`, [`${S1}/logo.png`])) // logo: owner/admin
  await as(U.E, `insert into storage.objects (bucket_id, name) values ('store-logos', $1)`, [`${S1}/logo.png`])
  await assert.rejects(as(U.C, `insert into storage.objects (bucket_id, name) values ('product-images', $1)`, [`${S2}/a/x.png`]))
  await assert.rejects(as(U.C, `insert into storage.objects (bucket_id, name) values ('product-images', 'bukan-uuid/x.png')`))
  assert.equal((await as(U.B, `select count(*)::int as n from storage.objects where name like $1`, [`${S1}/%`])).rows[0].n, 2) // kasir boleh membaca
  assert.equal((await as(U.D, `select count(*)::int as n from storage.objects where name like $1`, [`${S1}/%`])).rows[0].n, 0)
  const b = (await sys(`select file_size_limit, allowed_mime_types from storage.buckets where id = 'product-images'`)).rows[0]
  assert.equal(Number(b.file_size_limit), 2097152)
  assert.deepEqual(b.allowed_mime_types, ['image/jpeg', 'image/png', 'image/webp'])
})

test('Seluruh tabel publik memakai RLS dan tidak ada policy USING (true)', async () => {
  const noRls = await sys(`select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity`)
  assert.deepEqual(noRls.rows, [])
  const open = await sys(`select tablename, policyname from pg_policies where schemaname = 'public' and (qual = 'true' or with_check = 'true')`)
  assert.deepEqual(open.rows, [])
  const anon = await sys(`select count(*)::int as n from information_schema.role_table_grants where grantee = 'anon' and table_schema = 'public'`)
  assert.equal(anon.rows[0].n, 0)
  const definers = await sys(`select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.prosecdef and not coalesce(p.proconfig::text like '%search_path=%', false)`)
  assert.deepEqual(definers.rows, [])
})

// ------------------------------------------------------------------ jenis usaha
test('Jenis usaha: bawaan toko tanpa layanan; kafe/resto mulai dengan layanan 5%; jenis tidak sah ditolak', async () => {
  const s1 = (await as(U.A, `select business_type, service_percentage from public.store_settings where store_id = $1`, [S1])).rows[0]
  assert.equal(s1.business_type, 'toko')
  assert.equal(Number(s1.service_percentage), 0)
  const kafe = (await as(U.A, `select public.create_organization('Org Kafe', 'Kedai Satu', 'kafe') as r`)).rows[0].r.store_id
  const resto = (await as(U.A, `select public.create_organization('Org Resto', 'Rumah Makan', 'resto') as r`)).rows[0].r.store_id
  const k = (await as(U.A, `select business_type, service_percentage from public.store_settings where store_id = $1`, [kafe])).rows[0]
  assert.equal(k.business_type, 'kafe')
  assert.equal(Number(k.service_percentage), 5)
  assert.equal((await as(U.A, `select business_type from public.store_settings where store_id = $1`, [resto])).rows[0].business_type, 'resto')
  await rejects(as(U.A, `select public.create_organization('X', 'Y', 'bengkel')`), 'INVALID_BUSINESS_TYPE')
  await rejects(as(U.A, `select public.create_organization('X', 'Y', null)`), 'INVALID_BUSINESS_TYPE')
})

test('Jenis usaha: hanya owner/admin yang boleh mengubah; toko memaksa layanan 0', async () => {
  const kafe = (await as(U.A, `select public.create_organization('Org Ubah', 'Kedai Ubah', 'kafe') as r`)).rows[0].r.store_id
  await as(U.A, 'select public.add_store_member($1, $2, $3)', [kafe, email('B'), 'cashier'])
  // kasir tidak bisa mengubah (RLS menyaring baris → 0 baris berubah)
  const denied = await as(U.B, `update public.store_settings set business_type = 'resto' where store_id = $1 returning store_id`, [kafe])
  assert.equal(denied.rows.length, 0)
  // organisasi lain pun tidak
  assert.equal((await as(U.D, `update public.store_settings set business_type = 'resto' where store_id = $1 returning store_id`, [kafe])).rows.length, 0)
  // pemilik bisa ganti ke resto dan menyetel layanan
  await as(U.A, `update public.store_settings set business_type = 'resto', service_percentage = 7 where store_id = $1`, [kafe])
  assert.equal(Number((await as(U.A, `select service_percentage from public.store_settings where store_id = $1`, [kafe])).rows[0].service_percentage), 7)
  // kembali ke toko → layanan otomatis 0 walau klien mengirim nilai lain
  await as(U.A, `update public.store_settings set business_type = 'toko', service_percentage = 9 where store_id = $1`, [kafe])
  assert.equal(Number((await as(U.A, `select service_percentage from public.store_settings where store_id = $1`, [kafe])).rows[0].service_percentage), 0)
  // nilai di luar daftar ditolak oleh constraint
  await assert.rejects(as(U.A, `update public.store_settings set business_type = 'bengkel' where store_id = $1`, [kafe]))
})

test('Produk contoh mengikuti jenis usaha, dan checkout kafe menagih layanan di server', async () => {
  const kafe = (await as(U.F, `select public.create_organization('Org Kafe 2', 'Kopi Senja', 'kafe') as r`)).rows[0].r.store_id
  const resto = (await as(U.F, `select public.create_organization('Org Resto 2', 'Warung Nusantara', 'resto') as r`)).rows[0].r.store_id
  const toko = (await as(U.F, `select public.create_organization('Org Toko 2', 'Toko Sembako', 'toko') as r`)).rows[0].r.store_id
  assert.equal((await as(U.F, 'select public.load_demo_products($1) as n', [kafe])).rows[0].n, 10)
  assert.equal((await as(U.F, 'select public.load_demo_products($1) as n', [resto])).rows[0].n, 10)
  assert.equal((await as(U.F, 'select public.load_demo_products($1) as n', [toko])).rows[0].n, 10)
  const names = async (s) => (await as(U.F, 'select name from public.products where store_id = $1', [s])).rows.map((r) => r.name)
  assert.ok((await names(kafe)).includes('Americano'))
  assert.ok((await names(resto)).includes('Soto Ayam'))
  assert.ok((await names(toko)).includes('Indomie Goreng'))
  // memuat ulang tidak menggandakan
  assert.equal((await as(U.F, 'select public.load_demo_products($1) as n', [kafe])).rows[0].n, 0)
  // kafe: 2 × Americano 18.000 = 36.000; layanan 5% = 1.800; pajak 11% × 37.800 = 4.158
  const americano = (await as(U.F, `select id from public.products where store_id = $1 and name = 'Americano'`, [kafe])).rows[0].id
  const r = await checkout(U.F, kafe, items([americano, 2]), cash(100000))
  assert.equal(Number(r.transaction.service_charge), 1800)
  assert.equal(Number(r.transaction.tax), 4158)
  assert.equal(Number(r.transaction.total), 41958)
  // toko: tanpa layanan
  const indomie = (await as(U.F, `select id from public.products where store_id = $1 and name = 'Indomie Goreng'`, [toko])).rows[0].id
  const t = await checkout(U.F, toko, items([indomie, 2]), cash(20000))
  assert.equal(Number(t.transaction.service_charge), 0)
  assert.equal(Number(t.transaction.total), 7770)
})

// ------------------------------------------------------------------ meja, pesanan, dapur
const newTable = async (uid, store, name, area = 'Utama', seats = 4) =>
  (await as(uid, 'insert into public.restaurant_tables (store_id, name, area, seats) values ($1,$2,$3,$4) returning id', [store, name, area, seats])).rows[0].id
const saveOrder = async (uid, o) => (await as(uid, 'select public.save_order($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8) as r', [
  o.store ?? S1, o.order ?? null, o.type ?? 'dine_in', o.table ?? null, o.customer ?? null, o.items, o.discount ? JSON.stringify(o.discount) : null, o.send ?? false])).rows[0].r
const payOrder = async (uid, order, payment, k = key()) => (await as(uid, 'select public.checkout_order($1,$2::jsonb,$3) as r', [order, JSON.stringify(payment), k])).rows[0].r
const orderRow = async (id) => (await sys('select * from public.orders where id = $1', [id])).rows[0]
let T1, T2

test('Meja: manajer mengelola, kasir hanya membaca, nama unik, organisasi lain terisolasi', async () => {
  T1 = await newTable(U.C, S1, 'Meja 1')
  T2 = await newTable(U.C, S1, 'Meja 2', 'Teras', 2)
  await assert.rejects(newTable(U.B, S1, 'Meja Kasir')) // kasir tidak boleh menulis
  await assert.rejects(newTable(U.C, S1, ' meja 1 ')) // nama ganda (tanpa peduli huruf besar/spasi)
  await assert.rejects(newTable(U.C, S1, 'Meja X', 'Utama', 0)) // kursi tidak sah
  assert.equal((await as(U.B, 'select count(*)::int as n from public.restaurant_tables where store_id = $1', [S1])).rows[0].n, 2) // kasir membaca
  assert.equal((await as(U.D, 'select count(*)::int as n from public.restaurant_tables')).rows[0].n, 0) // org lain tidak melihat
  assert.equal((await as(U.D, `update public.restaurant_tables set name = 'Dibajak' where id = $1 returning id`, [T1])).rows.length, 0)
  assert.equal((await as(U.D, 'delete from public.restaurant_tables where id = $1 returning id', [T1])).rows.length, 0)
})

test('Pesanan: validasi masukan, satu meja satu pesanan terbuka, tulis langsung ditolak', async () => {
  const ok = items([P.indomie, 2], [P.aqua, 1])
  await rejects(saveOrder(U.B, { items: ok, table: null }), 'TABLE_REQUIRED')
  await rejects(saveOrder(U.B, { items: ok, table: P.indomie }), 'TABLE_NOT_FOUND')
  await rejects(saveOrder(U.B, { items: items([P.d1, 1]), table: T1 }), 'PRODUCT_NOT_FOUND') // produk toko lain
  await rejects(saveOrder(U.B, { items: items([P.off, 1]), table: T1 }), 'PRODUCT_NOT_FOUND') // produk nonaktif
  await rejects(saveOrder(U.B, { items: items([P.indomie, 1], [P.indomie, 2]), table: T1 }), 'INVALID_ITEMS')
  await rejects(saveOrder(U.B, { items: items([P.indomie, 0]), table: T1 }), 'INVALID_QUANTITY')
  await rejects(saveOrder(U.B, { items: '[]', table: T1 }), 'INVALID_ITEMS')
  await rejects(saveOrder(U.B, { items: ok, table: T1, type: 'drive_thru' }), 'INVALID_ORDER_TYPE')
  await rejects(saveOrder(U.D, { items: ok, table: T1 }), 'FORBIDDEN') // organisasi lain
  await rejects(saveOrder(U.B, { items: ok, table: T1, discount: { type: 'percent', value: 150 } }), 'DISCOUNT_INVALID')
  const a = await saveOrder(U.B, { items: items([P.indomie, 2, { note: 'Tanpa sambal' }], [P.aqua, 1]), table: T1, send: true })
  assert.match(a.order_number, /^P-\d{3}$/)
  const row = await orderRow(a.order_id)
  assert.equal(row.state, 'open'); assert.equal(row.sent_to_kitchen, true); assert.equal(row.table_id, T1); assert.equal(row.kitchen_status, 'new')
  assert.equal((await sys('select note from public.order_items where order_id = $1 and product_id = $2', [a.order_id, P.indomie])).rows[0].note, 'Tanpa sambal')
  await rejects(saveOrder(U.B, { items: ok, table: T1 }), 'TABLE_BUSY') // meja sudah dipakai
  const b = await saveOrder(U.B, { items: ok, type: 'take_away', table: T1 }) // bawa pulang: meja diabaikan
  assert.equal((await orderRow(b.order_id)).table_id, null)
  assert.notEqual(a.order_number, b.order_number)
  // tidak bisa menulis langsung ke tabel pesanan
  await assert.rejects(as(U.B, `insert into public.orders (store_id, order_number, created_by) values ($1, 'X-1', $2)`, [S1, U.B]))
  await assert.rejects(as(U.B, `update public.orders set state = 'paid' where id = $1`, [a.order_id]))
  await assert.rejects(as(U.A, `delete from public.orders where id = $1`, [a.order_id]))
  await assert.rejects(as(U.A, `insert into public.order_items (order_id, product_id, quantity) values ($1, $2, 1)`, [a.order_id, P.aqua]))
  // organisasi lain tidak melihat pesanan
  assert.equal((await as(U.D, 'select count(*)::int as n from public.orders')).rows[0].n, 0)
  assert.equal((await as(U.D, 'select count(*)::int as n from public.order_items')).rows[0].n, 0)
  await rejects(as(U.D, 'select public.cancel_order($1)', [a.order_id]), 'ORDER_NOT_FOUND')
  await rejects(as(U.D, `select public.set_order_status($1, 'ready')`, [a.order_id]), 'ORDER_NOT_FOUND')
  await as(U.B, 'select public.cancel_order($1)', [b.order_id])
  // meja yang dipakai pesanan terbuka tidak bisa dihapus
  await rejects(as(U.C, 'delete from public.restaurant_tables where id = $1', [T1]), 'TABLE_IN_USE')
  await as(U.B, 'select public.cancel_order($1)', [a.order_id])
})

test('Dapur: status hanya untuk pesanan yang dikirim; tambah item mengembalikan ke Baru; batal membebaskan meja', async () => {
  const hold = await saveOrder(U.B, { items: items([P.indomie, 1]), table: T2 }) // belum dikirim ke dapur
  await rejects(as(U.B, `select public.set_order_status($1, 'preparing')`, [hold.order_id]), 'ORDER_NOT_IN_KITCHEN')
  const o = await saveOrder(U.B, { order: hold.order_id, items: items([P.indomie, 2]), table: T2, send: true }) // sekarang dikirim
  assert.equal(o.order_number, hold.order_number) // nomor tetap
  assert.equal((await orderRow(o.order_id)).sent_to_kitchen, true)
  await rejects(as(U.B, `select public.set_order_status($1, 'basi')`, [o.order_id]), 'INVALID_STATUS')
  await as(U.B, `select public.set_order_status($1, 'preparing')`, [o.order_id])
  assert.equal((await orderRow(o.order_id)).kitchen_status, 'preparing')
  await as(U.B, `select public.set_order_status($1, 'ready')`, [o.order_id])
  await saveOrder(U.B, { order: o.order_id, items: items([P.indomie, 1]), table: T2 }) // jumlah dikurangi: status tetap
  assert.equal((await orderRow(o.order_id)).kitchen_status, 'ready')
  await saveOrder(U.B, { order: o.order_id, items: items([P.indomie, 1], [P.aqua, 1]), table: T2 }) // item baru: kembali Baru
  assert.equal((await orderRow(o.order_id)).kitchen_status, 'new')
  assert.equal((await sys('select count(*)::int as n from public.order_items where order_id = $1', [o.order_id])).rows[0].n, 2)
  // pindah meja: T2 dibebaskan, T1 dipakai
  await saveOrder(U.B, { order: o.order_id, items: items([P.indomie, 1]), table: T1 })
  const other = await saveOrder(U.B, { items: items([P.aqua, 1]), table: T2 })
  assert.equal((await orderRow(other.order_id)).table_id, T2)
  await as(U.B, 'select public.cancel_order($1)', [other.order_id])
  const c = await orderRow(other.order_id)
  assert.equal(c.state, 'cancelled')
  assert.equal((await sys('select count(*)::int as n from public.order_items where order_id = $1', [other.order_id])).rows[0].n, 0)
  await rejects(as(U.B, 'select public.cancel_order($1)', [other.order_id]), 'ORDER_NOT_OPEN')
  await rejects(payOrder(U.B, other.order_id, cash(50000)), 'ORDER_NOT_OPEN')
  await rejects(saveOrder(U.B, { order: other.order_id, items: items([P.aqua, 1]), table: T2 }), 'ORDER_NOT_OPEN')
  const reuse = await saveOrder(U.B, { items: items([P.aqua, 1]), table: T2 }) // meja T2 bisa dipakai lagi
  await as(U.B, 'select public.cancel_order($1)', [reuse.order_id])
  await as(U.B, 'select public.cancel_order($1)', [o.order_id])
})

test('Bayar pesanan: total dari server, snapshot meja/tipe, stok, klik ganda, tidak bisa dibayar dua kali', async () => {
  const before = { i: await stock(P.indomie), a: await stock(P.aqua), n: await txnCount() }
  const o = await saveOrder(U.B, { items: items([P.indomie, 2], [P.aqua, 1]), table: T1, send: true })
  const k = key()
  const r = await payOrder(U.B, o.order_id, cash(20000), k)
  assert.equal(r.replayed, false)
  assert.equal(Number(r.transaction.subtotal), 11000)
  assert.equal(Number(r.transaction.total), 12210) // toko: pajak 11%, tanpa layanan
  assert.equal(r.transaction.order_type, 'dine_in')
  assert.equal(r.transaction.table_name, 'Meja 1')
  assert.equal(r.transaction.order_number, o.order_number)
  assert.equal(await stock(P.indomie), before.i - 2)
  assert.equal(await stock(P.aqua), before.a - 1)
  const row = await orderRow(o.order_id)
  assert.equal(row.state, 'paid'); assert.equal(row.transaction_id, r.transaction.id)
  // klik ganda / coba ulang dengan kunci sama: transaksi yang sama, stok tidak terpotong lagi
  const again = await payOrder(U.B, o.order_id, cash(20000), k)
  assert.equal(again.replayed, true)
  assert.equal(again.transaction.id, r.transaction.id)
  assert.equal(await txnCount(), before.n + 1)
  assert.equal(await stock(P.indomie), before.i - 2)
  // kunci lain pada pesanan yang sudah lunas ditolak
  await rejects(payOrder(U.B, o.order_id, cash(20000)), 'ORDER_NOT_OPEN')
  assert.equal(await txnCount(), before.n + 1)
  // snapshot tetap walau meja diganti nama; meja kembali kosong
  await as(U.C, `update public.restaurant_tables set name = 'Meja Satu' where id = $1`, [T1])
  assert.equal((await sys('select table_name from public.transactions where id = $1', [r.transaction.id])).rows[0].table_name, 'Meja 1')
  const next = await saveOrder(U.B, { items: items([P.aqua, 1]), table: T1 })
  await as(U.B, 'select public.cancel_order($1)', [next.order_id])
  // struk memuat nomor pesanan
  const rc = (await as(U.B, 'select public.get_receipt($1) as r', [r.transaction.id])).rows[0].r
  assert.equal(rc.transaction.order_number, o.order_number)
})

test('Bayar pesanan gagal → rollback penuh dan pesanan tetap terbuka; batas diskon kasir tetap berlaku', async () => {
  const tiny = (await as(U.C, `insert into public.products (store_id, name, sku, cost_price, selling_price, stock, minimum_stock) values ($1,'Stok Tipis','OD-1',1000,5000,2,1) returning id`, [S1])).rows[0].id
  const n0 = await txnCount()
  const o = await saveOrder(U.B, { items: items([tiny, 5]), type: 'take_away' }) // menyimpan tidak memeriksa stok
  await rejects(payOrder(U.B, o.order_id, cash(100000)), 'INSUFFICIENT_STOCK')
  assert.equal((await orderRow(o.order_id)).state, 'open')
  assert.equal(await stock(tiny), 2)
  assert.equal(await txnCount(), n0)
  await saveOrder(U.B, { order: o.order_id, items: items([tiny, 1]), type: 'take_away' }) // dikurangi lalu bisa dibayar
  const ok = await payOrder(U.B, o.order_id, cash(10000))
  assert.equal(ok.transaction.order_type, 'take_away')
  assert.equal(ok.transaction.table_name, null)
  assert.equal(await stock(tiny), 1)
  // diskon manual 50% disimpan di pesanan; kasir tetap ditolak server saat bayar, manajer boleh
  const d = await saveOrder(U.B, { items: items([P.aqua, 2]), type: 'take_away', discount: { type: 'percent', value: 50 } })
  await rejects(payOrder(U.B, d.order_id, cash(50000)), 'DISCOUNT_NOT_ALLOWED')
  assert.equal((await orderRow(d.order_id)).state, 'open')
  const paid = await payOrder(U.C, d.order_id, cash(50000))
  assert.equal(Number(paid.transaction.discount), 4000) // 50% × 8.000
  assert.equal(Number(paid.transaction.total), 4440) // (8.000 − 4.000) × 1,11
  // item dinonaktifkan sebelum dibayar → ditolak, pesanan tetap terbuka
  const g = await saveOrder(U.B, { items: items([tiny, 1]), type: 'take_away' })
  await as(U.C, 'update public.products set is_active = false where id = $1', [tiny])
  await assert.rejects(payOrder(U.B, g.order_id, cash(10000)))
  assert.equal((await orderRow(g.order_id)).state, 'open')
  await as(U.B, 'select public.cancel_order($1)', [g.order_id])
})

test('Kafe: pesanan dikenai biaya layanan server; meja dan produk toko lain ditolak', async () => {
  const kafe = (await as(U.F, `select public.create_organization('Org Pesanan', 'Kedai Pesanan', 'kafe') as r`)).rows[0].r.store_id
  await as(U.F, 'select public.load_demo_products($1)', [kafe])
  const tb = await newTable(U.F, kafe, 'K1')
  const americano = (await as(U.F, `select id from public.products where store_id = $1 and name = 'Americano'`, [kafe])).rows[0].id
  const o = await saveOrder(U.F, { store: kafe, items: items([americano, 2]), table: tb, send: true })
  const r = await payOrder(U.F, o.order_id, cash(100000))
  assert.equal(Number(r.transaction.service_charge), 1800)
  assert.equal(Number(r.transaction.total), 41958)
  assert.equal(r.transaction.table_name, 'K1')
  await rejects(saveOrder(U.F, { store: kafe, items: items([P.aqua, 1]), table: tb }), 'PRODUCT_NOT_FOUND')
  await rejects(saveOrder(U.F, { store: kafe, items: items([americano, 1]), table: T1 }), 'TABLE_NOT_FOUND')
})
