// Menghapus HANYA pengguna uji 'nextpos.smoke.*' yang tersisa dari percobaan uji yang gagal. Tidak menyentuh data lain.
const REF = process.argv[2]
const token = process.env.SUPABASE_ACCESS_TOKEN
const q = async (query) => (await fetch(`https://api.supabase.com/v1/projects/${REF}/database/query`, {
  method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ query }),
})).text()
console.log('sebelum:', await q(`select count(*) filter (where email like 'nextpos.smoke.%')::int as uji, count(*)::int as semua from auth.users`))
console.log('hapus:', await q(`delete from auth.users where email like 'nextpos.smoke.%' returning email`))
console.log('sesudah:', await q(`select (select count(*) from auth.users)::int as users, (select count(*) from public.organizations)::int as org, (select count(*) from public.products)::int as produk`))
