import { useEffect, useMemo, useState } from 'react'
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { Download } from 'lucide-react'
import { toast } from 'sonner'
import { PageHeader, Panel, SimpleSelect } from '@/components/common'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useMoney } from '@/hooks/useMoney'
import { useReport } from '@/hooks/useReport'
import { downloadCsv } from '@/lib/csv'
import { dayKey, formatDate, formatNumber } from '@/lib/format'
import { kLabel } from '@/lib/stats'
import { REMOTE } from '@/lib/supabase'
import { cn } from '@/lib/utils'
import { dataService } from '@/services/data.service'
import { useStore } from '@/store/useStore'
import { PAYMENT_LABEL } from '@/types'

const PRESETS = [
  { id: 'hari', label: 'Hari Ini' },
  { id: '7', label: '7 Hari' },
  { id: '30', label: '30 Hari' },
  { id: 'bulan', label: 'Bulan Ini' },
] as const

function presetRange(id: string): [string, string] {
  const end = new Date()
  const start = new Date()
  if (id === '7') start.setDate(end.getDate() - 6)
  if (id === '30') start.setDate(end.getDate() - 29)
  if (id === 'bulan') start.setDate(1)
  return [dayKey(start), dayKey(end)]
}
const ALL = '__semua'

export default function Reports() {
  const rp = useMoney()
  const transactions = useStore((s) => s.transactions)
  const products = useStore((s) => s.products)
  const categories = useStore((s) => s.categories)
  const categoryRows = useStore((s) => s.categoryRows)
  const storeId = useStore((s) => s.activeStoreId)
  const [[from, to], setRange] = useState<[string, string]>(() => presetRange('7'))
  const [preset, setPreset] = useState<string>('7')
  const [category, setCategory] = useState(ALL)
  const [product, setProduct] = useState(ALL)
  const [cashier, setCashier] = useState(ALL)
  const [cashiers, setCashiers] = useState<{ value: string; label: string }[]>([])

  // daftar kasir: anggota toko (Supabase) atau nama kasir pada transaksi (demo)
  useEffect(() => {
    let live = true
    if (REMOTE && storeId) {
      void dataService.members(storeId).then((m) => live && setCashiers(m.map((x) => ({ value: x.userId, label: x.name || 'Tanpa nama' }))))
    } else {
      setTimeout(() => live && setCashiers([...new Set(transactions.map((t) => t.cashier))].map((n) => ({ value: n, label: n }))), 0)
    }
    return () => { live = false }
  }, [storeId, transactions])

  const rangeErr = from && to && from > to ? 'Tanggal awal tidak boleh setelah tanggal akhir.' : ''
  const catOptions = REMOTE ? categoryRows.map((c) => ({ value: c.id, label: c.name })) : categories.map((c) => ({ value: c, label: c }))
  const params = rangeErr ? null : {
    from, to,
    categoryId: category === ALL ? undefined : category,
    productId: product === ALL ? undefined : product,
    cashierId: cashier === ALL ? undefined : cashier,
  }
  const { data, loading, error } = useReport(params)
  const days = rangeErr ? 0 : Math.round((new Date(`${to}T00:00`).getTime() - new Date(`${from}T00:00`).getTime()) / 86_400_000) + 1

  const series = useMemo(() => {
    if (!data) return []
    return data.series.map((x) => ({ label: data.unit === 'day' ? new Date(`${x.label}T12:00`).toLocaleDateString('id-ID', { day: 'numeric', month: 'short' }) : x.label, value: x.value }))
  }, [data])

  const refunds = useMemo(
    () => (rangeErr ? [] : transactions.filter((t) => t.status === 'Dikembalikan' && dayKey(t.createdAt) >= from && dayKey(t.createdAt) <= to)),
    [transactions, from, to, rangeErr],
  )

  const exportCsv = () => {
    const rows = transactions.filter((t) => t.status === 'Berhasil' && dayKey(t.createdAt) >= from && dayKey(t.createdAt) <= to)
    if (!rows.length) return toast.error('Tidak ada transaksi pada rentang ini.')
    downloadCsv(`laporan-penjualan-${from}-sd-${to}.csv`, [
      ['No. Transaksi', 'Tanggal', 'Waktu', 'Kasir', 'Pelanggan', 'Metode', 'Item', 'Subtotal', 'Diskon', 'Pajak', 'Total'],
      ...rows.map((t) => [
        t.id, formatDate(t.createdAt), new Date(t.createdAt).toTimeString().slice(0, 5), t.cashier, t.customerName ?? '',
        PAYMENT_LABEL[t.method], t.items.reduce((n, i) => n + i.qty, 0), t.subtotal, t.discount, t.tax, t.total,
      ]),
    ])
    toast.success('Laporan diunduh.')
  }

  const kpis = [
    { label: 'Total Penjualan', value: rp(data?.totalSales ?? 0) },
    { label: 'Jumlah Transaksi', value: formatNumber(data?.transactionCount ?? 0) },
    { label: 'Rata-rata Transaksi', value: rp(data?.averageTransaction ?? 0) },
    { label: 'Estimasi Laba Kotor', value: rp(data?.grossProfit ?? 0), hint: REMOTE ? 'Penjualan bersih dikurangi harga modal saat transaksi' : 'Penjualan bersih dikurangi harga modal saat ini' },
  ]
  const top = data?.topProducts ?? []

  return (
    <div className="mx-auto max-w-[1280px]">
      <PageHeader
        title="Laporan"
        description="Analisis penjualan berdasarkan rentang tanggal."
        actions={<Button variant="outline" className="h-10 gap-2" onClick={exportCsv}><Download className="size-4" aria-hidden /> Unduh CSV</Button>}
      />

      <div className="surface mb-4 flex flex-wrap items-end gap-4 p-4">
        <div role="group" aria-label="Rentang cepat" className="flex rounded-md bg-secondary p-1">
          {PRESETS.map((p) => (
            <button key={p.id} type="button" aria-pressed={preset === p.id} onClick={() => { setPreset(p.id); setRange(presetRange(p.id)) }}
              className={cn('press h-8 rounded px-3.5 text-sm font-medium', preset === p.id ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground')}>{p.label}</button>
          ))}
        </div>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">Dari tanggal
          <Input type="date" value={from} max={to || undefined} onChange={(e) => { setPreset('kustom'); setRange([e.target.value, to]) }} className="h-10 w-[150px]" />
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">Sampai tanggal
          <Input type="date" value={to} min={from || undefined} onChange={(e) => { setPreset('kustom'); setRange([from, e.target.value]) }} className="h-10 w-[150px]" />
        </label>
        <SimpleSelect ariaLabel="Filter kategori" value={category} onChange={(v) => { setCategory(v); setProduct(ALL) }} options={[{ value: ALL, label: 'Semua Kategori' }, ...catOptions]} />
        <SimpleSelect ariaLabel="Filter produk" value={product} onChange={setProduct} options={[{ value: ALL, label: 'Semua Produk' }, ...products.filter((p) => category === ALL || p.categoryId === category || p.category === category).map((p) => ({ value: p.id, label: p.name }))]} />
        <SimpleSelect ariaLabel="Filter kasir" value={cashier} onChange={setCashier} options={[{ value: ALL, label: 'Semua Kasir' }, ...cashiers]} />
        {rangeErr && <p role="alert" className="pb-2 text-sm text-red-700 dark:text-red-400">{rangeErr}</p>}
        {!rangeErr && <p className="pb-2 text-sm text-muted-foreground">{formatDate(`${from}T12:00`)} – {formatDate(`${to}T12:00`)}</p>}
      </div>
      {error && <p role="alert" className="mb-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950/50 dark:text-red-400">{error}</p>}

      <section aria-label="Ringkasan laporan" aria-busy={loading} className="surface grid grid-cols-1 divide-y divide-border sm:grid-cols-2 sm:divide-y-0 xl:grid-cols-4 xl:divide-x">
        {kpis.map((k, i) => (
          <div key={k.label} className={cn('p-5', i % 2 === 1 && 'sm:border-l sm:border-border xl:border-l-0', i >= 2 && 'sm:border-t sm:border-border xl:border-t-0')}>
            <p className="text-[13px] text-muted-foreground">{k.label}</p>
            <p className={cn('num mt-1.5 truncate text-[26px] leading-tight font-bold', loading && 'opacity-50')} data-testid={`kpi-${i}`}>{k.value}</p>
            {k.hint && <p className="mt-1 text-xs text-muted-foreground">{k.hint}</p>}
          </div>
        ))}
      </section>

      <div className="mt-4 grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_340px]">
        <Panel title={days <= 1 ? 'Penjualan per Jam' : 'Penjualan per Hari'} bodyClassName="flex pb-3">
          <div className="relative min-h-[260px] flex-1" role="img" aria-label="Grafik penjualan">
            <div className="absolute inset-0">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={series} margin={{ top: 8, right: 8, left: -8, bottom: 0 }}>
                  <CartesianGrid stroke="var(--border)" vertical={false} />
                  <XAxis dataKey="label" tickLine={false} axisLine={{ stroke: 'var(--input)' }} tick={{ fill: 'var(--muted-foreground)', fontSize: 11 }} interval="preserveStartEnd" minTickGap={14} />
                  <YAxis tickLine={false} axisLine={false} tick={{ fill: 'var(--muted-foreground)', fontSize: 11 }} tickFormatter={kLabel} width={52} />
                  <Tooltip cursor={{ fill: 'var(--secondary)' }} contentStyle={{ background: 'var(--popover)', border: '1px solid var(--border)', borderRadius: 6, fontSize: 13, color: 'var(--popover-foreground)' }} formatter={(v) => [rp(Number(v)), 'Penjualan']} />
                  <Bar dataKey="value" fill="var(--chart-1)" radius={[3, 3, 0, 0]} isAnimationActive={false} maxBarSize={36} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        </Panel>

        <Panel title="Rincian">
          <dl className="num flex flex-col gap-2 text-sm">
            <div className="flex justify-between"><dt className="text-muted-foreground">Penjualan kotor</dt><dd>{rp((data?.totalSales ?? 0) + (data?.discountTotal ?? 0) - (data?.taxTotal ?? 0))}</dd></div>
            <div className="flex justify-between"><dt className="text-muted-foreground">Diskon</dt><dd>- {rp(data?.discountTotal ?? 0)}</dd></div>
            <div className="flex justify-between"><dt className="text-muted-foreground">Pajak</dt><dd>{rp(data?.taxTotal ?? 0)}</dd></div>
            <div className="flex justify-between border-t border-border pt-2 font-bold"><dt>Total penjualan</dt><dd>{rp(data?.totalSales ?? 0)}</dd></div>
            <div className="mt-1 flex justify-between text-red-700 dark:text-red-400"><dt>Refund ({REMOTE ? 'nilai' : `${refunds.length} transaksi`})</dt><dd data-testid="refund-total">- {rp(REMOTE ? data?.refundTotal ?? 0 : refunds.reduce((s, t) => s + t.total, 0))}</dd></div>
          </dl>
        </Panel>
      </div>

      <div className="mt-4 grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_340px]">
        <Panel title="Produk Terlaris" bodyClassName="px-0 pb-1">
          {top.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">Tidak ada penjualan pada rentang ini.</p>
          ) : (
            <div className="relative overflow-x-auto">
              <table className="w-full min-w-[420px] text-sm" data-testid="tabel-terlaris">
                <thead><tr className="border-y border-border bg-secondary/60 text-[13px] text-muted-foreground">
                  <th className="w-12 px-5 py-2.5 text-left font-medium">#</th><th className="px-3 py-2.5 text-left font-medium">Produk</th>
                  <th className="px-3 py-2.5 text-right font-medium">Terjual</th><th className="px-5 py-2.5 text-right font-medium">Pendapatan</th>
                </tr></thead>
                <tbody className="divide-y divide-border">
                  {top.map((p, i) => (
                    <tr key={p.productId} className="hover:bg-secondary/50">
                      <td className="num px-5 py-2.5 text-muted-foreground">{i + 1}</td>
                      <td className="px-3 py-2.5 font-medium">{p.name}</td>
                      <td className="num px-3 py-2.5 text-right">{formatNumber(p.quantity)} pcs</td>
                      <td className="num px-5 py-2.5 text-right font-semibold">{rp(p.revenue)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>

        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-1">
          <Panel title="Metode Pembayaran">
            {(data?.paymentMethods.length ?? 0) === 0 ? <p className="py-4 text-center text-sm text-muted-foreground">Belum ada pembayaran.</p> : (
              <ul className="flex flex-col divide-y divide-border text-sm">
                {data!.paymentMethods.map((m) => (
                  <li key={m.method} className="flex items-center gap-2 py-2.5">
                    <span className="flex-1 font-medium">{m.method}</span>
                    <span className="num text-muted-foreground">{m.transactions} trx</span>
                    <span className="num w-28 text-right font-semibold">{rp(m.amount)}</span>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
          <Panel title="Penjualan per Kasir">
            {(data?.byCashier.length ?? 0) === 0 ? <p className="py-4 text-center text-sm text-muted-foreground">Belum ada data.</p> : (
              <ul className="flex flex-col divide-y divide-border text-sm">
                {data!.byCashier.map((c) => (
                  <li key={c.name} className="flex items-center gap-2 py-2.5">
                    <span className="flex-1 font-medium">{c.name}</span>
                    <span className="num text-muted-foreground">{c.transactions} trx</span>
                    <span className="num w-28 text-right font-semibold">{rp(c.amount)}</span>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>
      </div>
    </div>
  )
}
