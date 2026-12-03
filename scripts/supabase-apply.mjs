// Menerapkan supabase/migrations/*.sql ke sebuah project lewat Management API (berurutan, satu per berkas).
// Token dibaca dari SUPABASE_ACCESS_TOKEN dan tidak dicetak. Berhenti pada kegagalan pertama.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const REF = process.argv[2]
const ONLY = process.argv[3] // opsional: hanya berkas yang namanya memuat teks ini (mis. 000006)
const token = process.env.SUPABASE_ACCESS_TOKEN
if (!REF || !token) { console.log('Pemakaian: SUPABASE_ACCESS_TOKEN=... node scripts/supabase-apply.mjs <project-ref>'); process.exit(2) }
const h = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }
const run = async (query) => {
  const r = await fetch(`https://api.supabase.com/v1/projects/${REF}/database/query`, { method: 'POST', headers: h, body: JSON.stringify({ query }) })
  return { status: r.status, body: await r.text() }
}

const dir = 'supabase/migrations'
for (const f of readdirSync(dir).filter((x) => x.endsWith('.sql') && (!ONLY || x.includes(ONLY))).sort()) {
  const { status, body } = await run(readFileSync(join(dir, f), 'utf8'))
  console.log(`${status >= 200 && status < 300 ? 'OK ' : 'GAGAL'} ${f} (HTTP ${status})`)
  if (status >= 300) { console.log(body.slice(0, 600)); process.exit(1) }
}
const v = await run(`select
  (select count(*) from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE') as tabel,
  (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' and c.relrowsecurity) as tabel_rls,
  (select count(*) from pg_policies where schemaname = 'public') as policy_public,
  (select count(*) from pg_policies where schemaname = 'storage' and policyname like 'nextpos_%') as policy_storage,
  (select count(*) from storage.buckets where id in ('product-images', 'store-logos')) as bucket`)
console.log('VERIFIKASI:', v.body)
