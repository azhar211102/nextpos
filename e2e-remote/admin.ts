// Pembantu admin untuk uji E2E Supabase. Token dan kunci admin hanya di memori proses; tidak ditulis ke berkas.
import { createClient, type SupabaseClient } from '@supabase/supabase-js'

export const URL_ = process.env.VITE_SUPABASE_URL ?? 'https://zpyfaxnqkblcooschotd.supabase.co'
export const REF = new URL(URL_).hostname.split('.')[0]

export async function adminClient(): Promise<SupabaseClient> {
  const token = process.env.SUPABASE_ACCESS_TOKEN
  if (!token) throw new Error('SUPABASE_ACCESS_TOKEN tidak ada di environment')
  const r = await fetch(`https://api.supabase.com/v1/projects/${REF}/api-keys?reveal=true`, { headers: { Authorization: `Bearer ${token}` } })
  const keys = (await r.json()) as { name?: string; id?: string; api_key?: string }[]
  const svc = keys.find((k) => k.name === 'service_role' || k.id === 'service_role')?.api_key
  if (!svc) throw new Error('kunci service_role tidak ditemukan')
  return createClient(URL_, svc, { auth: { persistSession: false, autoRefreshToken: false } })
}

export async function sql(query: string): Promise<string> {
  const r = await fetch(`https://api.supabase.com/v1/projects/${REF}/database/query`, {
    method: 'POST', headers: { Authorization: `Bearer ${process.env.SUPABASE_ACCESS_TOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ query }),
  })
  return r.text()
}
