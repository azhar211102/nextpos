import { useEffect } from 'react'
import { REMOTE } from '@/lib/supabase'
import { useStore } from '@/store/useStore'

/**
 * Menjaga meja dan pesanan terbuka tetap segar di layar yang menampilkannya (Pesanan, Meja, Dapur, Kasir).
 * Realtime menyegarkan seketika; polling dan fokus jendela adalah jaring pengaman bila realtime tidak tersedia.
 * Tidak berbuat apa-apa di mode demo.
 */
export function useOrdersSync(intervalMs = 15_000) {
  const refresh = useStore((s) => s.refreshOrders)
  useEffect(() => {
    if (!REMOTE) return
    const run = () => { if (document.visibilityState === 'visible') void refresh().catch(() => undefined) }
    run()
    const t = setInterval(run, intervalMs)
    document.addEventListener('visibilitychange', run)
    window.addEventListener('focus', run)
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', run); window.removeEventListener('focus', run) }
  }, [refresh, intervalMs])
}
