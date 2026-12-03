// Laporan: Supabase memakai RPC report_summary (agregasi di database, per zona waktu toko);
// mode demo menghitung bentuk data yang sama dari transaksi lokal.
import { dayKey } from '@/lib/format'
import { sb, REMOTE } from '@/lib/supabase'
import { useStore } from '@/store/useStore'
import { unwrap } from './mappers'
import type { Product, Transaction } from '@/types'

export interface ReportParams {
  from: string // YYYY-MM-DD (inklusif)
  to: string
  cashierId?: string
  categoryId?: string
  productId?: string
}
export interface ReportData {
  totalSales: number
  transactionCount: number
  averageTransaction: number
  grossProfit: number
  discountTotal: number
  taxTotal: number
  refundTotal: number
  unit: 'hour' | 'day'
  series: { label: string; value: number }[]
  topProducts: { productId: string; name: string; quantity: number; revenue: number }[]
  paymentMethods: { method: string; transactions: number; amount: number }[]
  byCashier: { name: string; transactions: number; amount: number }[]
}

const METHOD_LABEL: Record<string, string> = { cash: 'Tunai', qris: 'QRIS', debit: 'Debit', credit: 'Kredit', Tunai: 'Tunai', QRIS: 'QRIS', Kartu: 'Kartu Debit/Kredit' }
type Row = Record<string, unknown>
const n = (v: unknown) => Number(v ?? 0)

async function remote(storeId: string, p: ReportParams): Promise<ReportData> {
  const r = unwrap(await sb().rpc('report_summary', {
    p_store: storeId, p_from: p.from, p_to: p.to, p_cashier: p.cashierId ?? null, p_category: p.categoryId ?? null, p_product: p.productId ?? null,
  })) as Row
  const range = r.range as { unit: 'hour' | 'day' }
  return {
    totalSales: n(r.total_sales), transactionCount: n(r.transaction_count), averageTransaction: n(r.average_transaction),
    grossProfit: n(r.gross_profit), discountTotal: n(r.discount_total), taxTotal: n(r.tax_total), refundTotal: n(r.refund_total),
    unit: range.unit,
    series: (r.series as Row[]).map((x) => ({ label: String(x.bucket), value: n(x.sales) })),
    topProducts: (r.top_products as Row[]).map((x) => ({ productId: x.product_id as string, name: x.name as string, quantity: n(x.quantity), revenue: n(x.revenue) })),
    paymentMethods: (r.payment_methods as Row[]).map((x) => ({ method: METHOD_LABEL[x.method as string] ?? String(x.method), transactions: n(x.transactions), amount: n(x.amount) })),
    byCashier: (r.by_cashier as Row[]).map((x) => ({ name: (x.name as string) || '—', transactions: n(x.transactions), amount: n(x.amount) })),
  }
}

function local(txs: Transaction[], products: Product[], p: ReportParams): ReportData {
  const byId = new Map(products.map((x) => [x.id, x]))
  const unit: 'hour' | 'day' = p.from === p.to ? 'hour' : 'day'
  const inRange = txs.filter((t) => t.status === 'Berhasil' && dayKey(t.createdAt) >= p.from && dayKey(t.createdAt) <= p.to)
    .filter((t) => !p.cashierId || t.cashier === p.cashierId)
    .filter((t) => (!p.productId && !p.categoryId) || t.items.some((i) => (!p.productId || i.productId === p.productId) && (!p.categoryId || byId.get(i.productId)?.categoryId === p.categoryId || byId.get(i.productId)?.category === p.categoryId)))
  const items = inRange.flatMap((t) => t.items.filter((i) => (!p.productId || i.productId === p.productId) && (!p.categoryId || byId.get(i.productId)?.category === p.categoryId)).map((i) => ({ t, i })))
  const filtered = Boolean(p.productId || p.categoryId)
  const sales = filtered ? items.reduce((s, x) => s + x.i.qty * x.i.price, 0) : inRange.reduce((s, t) => s + t.total, 0)
  const count = inRange.length
  const series = new Map<string, number>()
  for (const t of inRange) {
    const d = new Date(t.createdAt)
    const key = unit === 'hour' ? `${String(d.getHours()).padStart(2, '0')}:00` : dayKey(d)
    series.set(key, (series.get(key) ?? 0) + t.total)
  }
  const top = new Map<string, { productId: string; name: string; quantity: number; revenue: number }>()
  for (const { i } of items) {
    const x = top.get(i.productId) ?? { productId: i.productId, name: i.name, quantity: 0, revenue: 0 }
    x.quantity += i.qty; x.revenue += i.qty * i.price; top.set(i.productId, x)
  }
  const pm = new Map<string, { transactions: number; amount: number }>()
  const cs = new Map<string, { transactions: number; amount: number }>()
  for (const t of inRange) {
    const m = METHOD_LABEL[t.method] ?? t.method
    pm.set(m, { transactions: (pm.get(m)?.transactions ?? 0) + 1, amount: (pm.get(m)?.amount ?? 0) + t.total })
    cs.set(t.cashier, { transactions: (cs.get(t.cashier)?.transactions ?? 0) + 1, amount: (cs.get(t.cashier)?.amount ?? 0) + t.total })
  }
  return {
    totalSales: sales, transactionCount: count, averageTransaction: count ? Math.round(sales / count) : 0,
    grossProfit: items.reduce((s, { i }) => s + i.qty * (i.price - (byId.get(i.productId)?.cost ?? 0)), 0) - inRange.reduce((s, t) => s + t.discount, 0),
    discountTotal: inRange.reduce((s, t) => s + t.discount, 0), taxTotal: inRange.reduce((s, t) => s + t.tax, 0), refundTotal: txs.filter((t) => t.status === 'Dikembalikan' && dayKey(t.createdAt) >= p.from && dayKey(t.createdAt) <= p.to).reduce((s, t) => s + t.total, 0),
    unit, series: [...series.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([label, value]) => ({ label, value })),
    topProducts: [...top.values()].sort((a, b) => b.quantity - a.quantity).slice(0, 10),
    paymentMethods: [...pm.entries()].map(([method, v]) => ({ method, ...v })).sort((a, b) => b.amount - a.amount),
    byCashier: [...cs.entries()].map(([name, v]) => ({ name, ...v })).sort((a, b) => b.amount - a.amount),
  }
}

export async function getReport(p: ReportParams): Promise<ReportData> {
  const s = useStore.getState()
  if (REMOTE) {
    if (!s.activeStoreId) throw new Error('Toko belum dipilih.')
    return remote(s.activeStoreId, p)
  }
  return local(s.transactions, s.products, p)
}
