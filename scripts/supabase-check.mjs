// Pemeriksaan pra-migrasi: token terbaca, project benar, dan skema public masih kosong.
// Token dibaca dari environment variable dan TIDAK pernah dicetak.
const REF = process.argv[2]
const token = process.env.SUPABASE_ACCESS_TOKEN
if (!token) { console.log('TOKEN: tidak ditemukan di environment proses ini'); process.exit(2) }
console.log(`TOKEN: ada (panjang ${token.length}, awalan ${token.slice(0, 4)})`)
const h = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }
const p = await fetch(`https://api.supabase.com/v1/projects/${REF}`, { headers: h })
console.log('PROJECT:', p.status, p.ok ? JSON.stringify(Object.fromEntries(Object.entries(await p.json()).filter(([k]) => ['name', 'region', 'status', 'organization_id'].includes(k)))) : (await p.text()).slice(0, 200))
const q = await fetch(`https://api.supabase.com/v1/projects/${REF}/database/query`, {
  method: 'POST', headers: h,
  body: JSON.stringify({ query: "select (select count(*) from information_schema.tables where table_schema='public') as public_tables, (select count(*) from auth.users) as auth_users, version() as pg" }),
})
console.log('QUERY:', q.status, (await q.text()).slice(0, 300))
