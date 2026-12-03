import { createClient, type SupabaseClient } from '@supabase/supabase-js'

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined

/** true = data dan login memakai Supabase. false = mode demo lokal (LocalStorage), tanpa backend. */
export const REMOTE = Boolean(url && key)

/** Pendaftaran mandiri dari halaman login. Mati secara bawaan: akun dibuat administrator. Aktifkan dengan VITE_ALLOW_SIGNUP=true. */
export const ALLOW_SIGNUP = import.meta.env.VITE_ALLOW_SIGNUP === 'true'

let client: SupabaseClient | null = null

/** Klien Supabase (hanya publishable key; service role key TIDAK PERNAH ada di frontend). */
export function sb(): SupabaseClient {
  if (!REMOTE) throw new Error('Supabase belum dikonfigurasi (VITE_SUPABASE_URL / VITE_SUPABASE_PUBLISHABLE_KEY).')
  client ??= createClient(url!, key!, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } })
  return client
}
