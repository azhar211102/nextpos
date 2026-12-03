import { toast } from 'sonner'

/**
 * Jalankan aksi store yang bisa sinkron (mode demo) atau asinkron (Supabase).
 * Menampilkan galat sebagai notifikasi; mengembalikan true bila berhasil.
 */
export async function act(result: unknown, success?: string): Promise<boolean> {
  try {
    const r = (await result) as { ok?: boolean; error?: string } | void
    if (r && r.ok === false) {
      toast.error(r.error ?? 'Terjadi kesalahan. Coba lagi.')
      return false
    }
    if (success) toast.success(success)
    return true
  } catch (e) {
    toast.error(e instanceof Error ? e.message : 'Terjadi kesalahan. Coba lagi.')
    return false
  }
}
