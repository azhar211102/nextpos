// Uji asap terhadap project Supabase ASLI memakai publishable key (seperti frontend). Membuat pengguna uji,
// memeriksa isolasi/hak/checkout/refund, lalu (dengan SUPABASE_ACCESS_TOKEN) membersihkan data ujinya.
import { createClient } from '@supabase/supabase-js'
import assert from 'node:assert/strict'

const URL = process.env.VITE_SUPABASE_URL
const KEY = process.env.VITE_SUPABASE_PUBLISHABLE_KEY
const REF = new globalThis.URL(URL).hostname.split('.')[0]
const run = Date.now().toString(36)
const mk = () => createClient(URL, KEY, { auth: { persistSession: false, autoRefreshToken: false } })
const results = []
const check = async (name, fn) => {
  try { await fn(); results.push(['OK ', name]) } catch (e) { results.push(['GAGAL', `${name} → ${String(e.message).slice(0, 220)}`]) }
}
const ok = (r) => { if (r.error) throw new Error(`${r.error.message}${r.error.details ? ` (${r.error.details})` : ''}`); return r.data }
const fails = async (p, code) => { const r = await p; assert.ok(r.error, `diharapkan error ${code}, tetapi berhasil`); assert.ok(`${r.error.message} ${r.error.details ?? ''}`.includes(code), `diharapkan ${code}, dapat: ${r.error.message}`) }

async function signup(tag) {
  const c = mk()
  const email = `nextpos.smoke.${tag}.${run}@gmail.com`
  // Konfirmasi email aktif di project (benar untuk produksi, dan pengirim email dibatasi), jadi pengguna UJI
  // dibuat lewat API admin (sudah terkonfirmasi, tanpa email), lalu login memakai publishable key seperti frontend.
  const a = await getAdmin()
  const created = await a.auth.admin.createUser({ email, password: `Smoke-${run}-pw!`, email_confirm: true, user_metadata: { full_name: `Smoke ${tag}` } })
  if (created.error) throw new Error(`createUser ${tag}: ${created.error.message}`)
  const si = await c.auth.signInWithPassword({ email, password: `Smoke-${run}-pw!` })
  if (si.error) throw new Error(`signIn ${tag}: ${si.error.message}`)
  return { c, email, id: created.data.user.id }
}

// Kunci admin diambil lewat token dan HANYA hidup di memori proses ini (tidak ditulis ke berkas/log).
let admin = null
async function getAdmin() {
  if (admin) return admin
  const token = process.env.SUPABASE_ACCESS_TOKEN
  if (!token) throw new Error('konfirmasi email aktif dan tidak ada SUPABASE_ACCESS_TOKEN')
  const r = await fetch(`https://api.supabase.com/v1/projects/${REF}/api-keys?reveal=true`, { headers: { Authorization: `Bearer ${token}` } })
  const keys = await r.json()
  const svc = keys.find((k) => k.name === 'service_role' || k.id === 'service_role')?.api_key
  if (!svc) throw new Error('kunci service_role tidak ditemukan')
  admin = createClient(URL, svc, { auth: { persistSession: false, autoRefreshToken: false } })
  return admin
}

// ---- anon
const anon = mk()
await check('anon tidak bisa membaca tabel apa pun', async () => {
  for (const t of ['products', 'transactions', 'customers', 'store_members', 'audit_logs', 'organizations']) {
    const r = await anon.from(t).select('*').limit(1)
    assert.ok(r.error || (r.data ?? []).length === 0, `anon membaca ${t}`)
  }
})
await check('anon tidak bisa memanggil RPC checkout', async () => {
  const r = await anon.rpc('checkout', { p_store_id: '00000000-0000-4000-8000-000000000000', p_items: [], p_payment: {}, p_idempotency_key: 'abcdefghijk' })
  assert.ok(r.error)
})

let A, B, C, D
try {
  A = await signup('a'); B = await signup('b'); C = await signup('c'); D = await signup('d')
} catch (e) { console.log('SETUP GAGAL:', e.message); process.exit(1) }

let S1, S2, P = {}
await check('A membuat organisasi + toko (pemilik)', async () => {
  S1 = ok(await A.c.rpc('create_organization', { p_org_name: `SMOKE Org A ${run}`, p_store_name: 'Toko Smoke A' })).store_id
  S2 = ok(await D.c.rpc('create_organization', { p_org_name: `SMOKE Org D ${run}`, p_store_name: 'Toko Smoke D' })).store_id
  assert.ok(S1 && S2)
})
await check('A menambah kasir (B) dan manajer (C)', async () => {
  ok(await A.c.rpc('add_store_member', { p_store: S1, p_email: B.email, p_role: 'cashier' }))
  ok(await A.c.rpc('add_store_member', { p_store: S1, p_email: C.email, p_role: 'manager' }))
})
await check('manajer membuat produk; kasir tidak bisa', async () => {
  const rows = ok(await C.c.from('products').insert([
    { store_id: S1, name: 'Indomie Goreng', sku: 'S-1', cost_price: 2800, selling_price: 3500, stock: 100, minimum_stock: 10 },
    { store_id: S1, name: 'Aqua 600ml', sku: 'S-2', cost_price: 2900, selling_price: 4000, stock: 50, minimum_stock: 10 },
  ]).select('id, sku'))
  for (const r of rows) P[r.sku] = r.id
  const k = await B.c.from('products').insert({ store_id: S1, name: 'x', sku: 'X', selling_price: 1 })
  assert.ok(k.error, 'kasir berhasil membuat produk')
})
await check('kasir tidak bisa ubah harga/stok/hapus produk', async () => {
  const u = await B.c.from('products').update({ selling_price: 1 }).eq('id', P['S-1']).select()
  assert.equal((u.data ?? []).length, 0, 'harga berubah')
  const s = await B.c.from('products').update({ stock: 999 }).eq('id', P['S-1'])
  assert.ok(s.error, 'stok berhasil diubah langsung')
  const d = await B.c.from('products').delete().eq('id', P['S-1']).select()
  assert.equal((d.data ?? []).length, 0)
  const m = ok(await C.c.from('products').select('selling_price, stock').eq('id', P['S-1']).single())
  assert.equal(Number(m.selling_price), 3500); assert.equal(m.stock, 100)
})
await check('organisasi lain (D) tidak melihat data A', async () => {
  for (const t of ['products', 'store_members', 'store_settings', 'stock_movements', 'categories']) {
    const r = ok(await D.c.from(t).select('*').eq('store_id', S1)); assert.equal(r.length, 0, `D membaca ${t}`)
  }
  const ins = await D.c.from('products').insert({ store_id: S1, name: 'x', sku: 'Z', selling_price: 1 }); assert.ok(ins.error)
  await fails(D.c.rpc('checkout', { p_store_id: S1, p_items: [{ product_id: P['S-1'], quantity: 1 }], p_payment: { method: 'cash', amount_paid: 99999 }, p_idempotency_key: `d-${run}-001` }), 'FORBIDDEN')
})
let receipt
await check('kasir checkout tunai: total dihitung server, harga klien diabaikan', async () => {
  receipt = ok(await B.c.rpc('checkout', {
    p_store_id: S1, p_items: [{ product_id: P['S-1'], quantity: 2, price: 1 }, { product_id: P['S-2'], quantity: 1 }],
    p_payment: { method: 'cash', amount_paid: 15000 }, p_idempotency_key: `b-${run}-001`,
  }))
  assert.equal(Number(receipt.transaction.total), 12210)
  assert.equal(Number(receipt.payment.change_amount), 2790)
  assert.match(receipt.transaction.transaction_number, /^TRX-\d{6}-0001$/)
  const st = ok(await C.c.from('products').select('stock').eq('id', P['S-1']).single()); assert.equal(st.stock, 98)
})
await check('kunci idempotensi sama = transaksi sama, stok tidak dobel', async () => {
  const again = ok(await B.c.rpc('checkout', {
    p_store_id: S1, p_items: [{ product_id: P['S-1'], quantity: 2 }, { product_id: P['S-2'], quantity: 1 }],
    p_payment: { method: 'cash', amount_paid: 15000 }, p_idempotency_key: `b-${run}-001`,
  }))
  assert.equal(again.transaction.id, receipt.transaction.id); assert.equal(again.replayed, true)
  const st = ok(await C.c.from('products').select('stock').eq('id', P['S-1']).single()); assert.equal(st.stock, 98)
})
await check('checkout ditolak: uang kurang, stok kurang; stok tak berubah', async () => {
  await fails(B.c.rpc('checkout', { p_store_id: S1, p_items: [{ product_id: P['S-1'], quantity: 1 }], p_payment: { method: 'cash', amount_paid: 100 }, p_idempotency_key: `b-${run}-002` }), 'INSUFFICIENT_PAYMENT')
  await fails(B.c.rpc('checkout', { p_store_id: S1, p_items: [{ product_id: P['S-2'], quantity: 9999 }], p_payment: { method: 'cash', amount_paid: 99999999 }, p_idempotency_key: `b-${run}-003` }), 'INSUFFICIENT_STOCK')
  const st = ok(await C.c.from('products').select('stock').eq('id', P['S-2']).single()); assert.equal(st.stock, 49)
})
await check('kasir tidak bisa menulis/menghapus transaksi, tidak bisa refund, tidak membaca audit', async () => {
  const d = await B.c.from('transactions').delete().eq('id', receipt.transaction.id); assert.ok(d.error)
  const u = await B.c.from('transactions').update({ total: 1 }).eq('id', receipt.transaction.id); assert.ok(u.error)
  await fails(B.c.rpc('refund_transaction', { p_transaction_id: receipt.transaction.id, p_items: null, p_reason: 'x', p_idempotency_key: `b-${run}-r1` }), 'FORBIDDEN')
  assert.equal(ok(await B.c.from('audit_logs').select('id')).length, 0)
})
await check('manajer refund penuh: status, stok kembali, total pas; refund ganda ditolak', async () => {
  const r = ok(await C.c.rpc('refund_transaction', { p_transaction_id: receipt.transaction.id, p_items: null, p_reason: 'Uji smoke', p_idempotency_key: `c-${run}-r1` }))
  assert.equal(Number(r.amount), 12210); assert.equal(r.receipt.transaction.transaction_status, 'refunded')
  const st = ok(await C.c.from('products').select('stock').eq('id', P['S-1']).single()); assert.equal(st.stock, 100)
  await fails(C.c.rpc('refund_transaction', { p_transaction_id: receipt.transaction.id, p_items: null, p_reason: 'lagi', p_idempotency_key: `c-${run}-r2` }), 'ALREADY_REFUNDED')
})
await check('buku stok konsisten dan laporan terbaca manajer (bukan kasir)', async () => {
  const mv = ok(await C.c.from('stock_movements').select('product_id, quantity').eq('store_id', S1))
  const sums = {}; for (const m of mv) sums[m.product_id] = (sums[m.product_id] ?? 0) + m.quantity
  const prods = ok(await C.c.from('products').select('id, stock').eq('store_id', S1))
  for (const p of prods) assert.equal(sums[p.id] ?? 0, p.stock, 'stok ≠ jumlah pergerakan')
  const today = new Date().toISOString().slice(0, 10)
  const rep = ok(await C.c.rpc('report_summary', { p_store: S1, p_from: today, p_to: today }))
  assert.equal(Number(rep.total_sales), 0) // satu-satunya transaksi sudah di-refund
  await fails(B.c.rpc('report_summary', { p_store: S1, p_from: today, p_to: today }), 'FORBIDDEN')
})
await check('audit: owner membaca perubahan, manajer tidak', async () => {
  await C.c.from('products').update({ selling_price: 3600 }).eq('id', P['S-1'])
  const logs = ok(await A.c.from('audit_logs').select('action, entity').eq('store_id', S1))
  assert.ok(logs.some((l) => l.entity === 'products' && l.action === 'update'))
  assert.equal(ok(await C.c.from('audit_logs').select('id')).length, 0)
})
await check('storage: manajer unggah gambar produk, kasir tidak, org lain tidak membaca', async () => {
  const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 31, 21, 196, 137, 0, 0, 0, 10, 73, 68, 65, 84, 120, 156, 99, 0, 1, 0, 0, 5, 0, 1, 13, 10, 45, 180, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130])
  const path = `${S1}/${P['S-1']}/smoke.png`
  ok(await C.c.storage.from('product-images').upload(path, png, { contentType: 'image/png' }))
  assert.ok((await B.c.storage.from('product-images').upload(`${S1}/${P['S-1']}/k.png`, png, { contentType: 'image/png' })).error, 'kasir bisa unggah')
  assert.ok((await C.c.storage.from('product-images').upload(`${S2}/x.png`, png, { contentType: 'image/png' })).error, 'unggah ke toko org lain')
  assert.ok((await C.c.storage.from('product-images').upload(`${S1}/${P['S-1']}/x.txt`, new TextEncoder().encode('halo'), { contentType: 'text/plain' })).error, 'MIME non-gambar diterima')
  const signed = await B.c.storage.from('product-images').createSignedUrl(path, 60); assert.ok(signed.data?.signedUrl, 'kasir tidak dapat signed URL')
  assert.ok((await D.c.storage.from('product-images').createSignedUrl(path, 60)).error, 'org lain dapat signed URL')
  assert.equal((await fetch(signed.data.signedUrl)).status, 200)
  assert.notEqual((await fetch(`${URL}/storage/v1/object/public/product-images/${path}`)).status, 200, 'bucket ternyata publik')
})

console.log('\n=== HASIL UJI TERHADAP PROJECT ASLI ===')
for (const [s, n] of results) console.log(`${s} ${n}`)
const failed = results.filter((r) => r[0] !== 'OK ').length
console.log(`\n${results.length - failed}/${results.length} lulus`)

// ---- bersihkan data uji (hanya jika token tersedia). Penjaga: hanya pengguna 'nextpos.smoke.' yang ada.
const token = process.env.SUPABASE_ACCESS_TOKEN
if (token) {
  const q = async (query) => (await fetch(`https://api.supabase.com/v1/projects/${REF}/database/query`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ query }) })).text()
  const guard = JSON.parse(await q(`select count(*) filter (where email like 'nextpos.smoke.%')::int as smoke, count(*)::int as semua from auth.users`))[0]
  if (guard.smoke === guard.semua) {
    // Supabase melarang menghapus storage.objects lewat SQL: hapus berkas uji lewat Storage API.
    const objs = JSON.parse(await q(`select bucket_id, name from storage.objects where bucket_id in ('product-images','store-logos')`))
    const adm = await getAdmin()
    for (const b of ['product-images', 'store-logos']) {
      const names = objs.filter((o) => o.bucket_id === b).map((o) => o.name)
      if (names.length) console.log(`hapus ${names.length} berkas di ${b}:`, (await adm.storage.from(b).remove(names)).error?.message ?? 'ok')
    }
    const r = await q(`
      truncate public.refund_items, public.refunds, public.payments, public.transaction_items, public.transactions,
        public.stock_movements, public.inventory_adjustments, public.promotion_products, public.promotions, public.customers,
        public.products, public.categories, public.store_counters, public.audit_logs, public.store_settings,
        public.store_members, public.stores, public.organizations cascade;
      delete from auth.users where email like 'nextpos.smoke.%';
      select (select count(*) from auth.users) as users, (select count(*) from public.products) as produk`)
    console.log('PEMBERSIHAN:', r.slice(0, 200))
  } else console.log(`PEMBERSIHAN DILEWATI: ada pengguna non-uji (${guard.semua - guard.smoke}). Hapus data uji manual (organisasi "SMOKE …").`)
} else console.log('Pembersihan dilewati (tanpa SUPABASE_ACCESS_TOKEN). Data uji: organisasi "SMOKE …".')
process.exit(failed ? 1 : 0)
