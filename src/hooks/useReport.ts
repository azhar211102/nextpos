import { useEffect, useState } from 'react'
import { REMOTE } from '@/lib/supabase'
import { explain } from '@/services/mappers'
import { getReport, type ReportData, type ReportParams } from '@/services/reports.service'
import { useStore } from '@/store/useStore'

interface Result { key: string; data: ReportData | null; error: string }

/** Ambil laporan (RPC Supabase atau hitung lokal). Memuat ulang saat parameter atau data transaksi berubah. */
export function useReport(p: ReportParams | null) {
  const version = useStore((s) => s.dataVersion)
  const local = useStore((s) => (REMOTE ? null : s.transactions))
  const key = p ? JSON.stringify([p, version]) : ''
  const [result, setResult] = useState<Result>({ key: '', data: null, error: '' })

  useEffect(() => {
    if (!p) return
    let live = true
    getReport(p)
      .then((data) => live && setResult({ key, data, error: '' }))
      .catch((e) => live && setResult({ key, data: null, error: explain(e) }))
    return () => { live = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, local])

  const loading = Boolean(p) && result.key !== key
  return { data: result.data, loading, error: loading ? '' : result.error }
}
