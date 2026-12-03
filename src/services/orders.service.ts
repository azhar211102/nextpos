// Meja, pesanan tersimpan, dan dapur di Supabase. Semua penulisan pesanan lewat fungsi database (save_order,
// set_order_status, cancel_order, checkout_order); tabel orders hanya bisa dibaca langsung.
import { sb } from '@/lib/supabase'
import type { CartLine, Discount, OpenOrder, OrderStatus, OrderType, PaymentMethod, Promotion, Table, Transaction } from '@/types'
import { orderTypeToDb, receiptToTransaction, statusToDb, toDbMethod, toOrder, toTable, unwrap } from './mappers'

type Row = Record<string, unknown>

export interface SaveOrderInput {
  storeId: string
  orderId?: string | null
  orderType: OrderType
  tableId: string | null
  customerId: string | null
  lines: CartLine[]
  discount: Discount
  sendToKitchen: boolean
}

export const ordersService = {
  // ---------------------------------------------------------------- meja
  async listTables(storeId: string): Promise<Table[]> {
    const r = unwrap(await sb().from('restaurant_tables').select('*').eq('store_id', storeId).order('area').order('name')) as Row[]
    return r.map(toTable)
  },
  async createTable(storeId: string, t: Omit<Table, 'id'>) {
    unwrap(await sb().from('restaurant_tables').insert({ store_id: storeId, name: t.name.trim(), area: t.area.trim() || 'Utama', seats: t.seats }).select('id').single())
  },
  async updateTable(id: string, patch: Partial<Table>) {
    const p: Row = {}
    if (patch.name !== undefined) p.name = patch.name.trim()
    if (patch.area !== undefined) p.area = patch.area.trim() || 'Utama'
    if (patch.seats !== undefined) p.seats = patch.seats
    unwrap(await sb().from('restaurant_tables').update(p).eq('id', id).select('id').single())
  },
  async deleteTable(id: string) {
    unwrap(await sb().from('restaurant_tables').delete().eq('id', id).select('id').single())
  },

  // ---------------------------------------------------------------- pesanan
  async listOpen(storeId: string, promos: Promotion[]): Promise<OpenOrder[]> {
    const r = unwrap(await sb().from('orders').select('*, order_items(*)').eq('store_id', storeId).eq('state', 'open').order('created_at')) as Row[]
    return r.map((o) => toOrder(o, promos))
  },

  async save(i: SaveOrderInput): Promise<{ orderId: string; number: string }> {
    const d = i.discount
    const discount = d.promoId ? { promotion_id: d.promoId }
      : d.value > 0 ? { type: d.type === 'persen' ? 'percent' : 'fixed', value: d.value } : null
    const r = unwrap(await sb().rpc('save_order', {
      p_store: i.storeId,
      p_order: i.orderId ?? null,
      p_order_type: orderTypeToDb(i.orderType),
      p_table: i.tableId,
      p_customer: i.customerId,
      p_items: i.lines.map((l) => ({ product_id: l.productId, quantity: l.qty, note: l.note ?? '' })),
      p_discount: discount,
      p_send_to_kitchen: i.sendToKitchen,
    })) as { order_id: string; order_number: string }
    return { orderId: r.order_id, number: r.order_number }
  },

  async setStatus(orderId: string, status: OrderStatus) {
    unwrap(await sb().rpc('set_order_status', { p_order: orderId, p_status: statusToDb(status) }))
  },
  async cancel(orderId: string) {
    unwrap(await sb().rpc('cancel_order', { p_order: orderId }))
  },

  /** Bayar pesanan: server memakai checkout() yang sama (harga, diskon, layanan, pajak, stok), lalu menandai pesanan lunas. */
  async checkout(orderId: string, method: PaymentMethod, cardType: 'debit' | 'credit' | undefined, amountPaid: number, idempotencyKey: string): Promise<Transaction> {
    const rc = unwrap(await sb().rpc('checkout_order', {
      p_order: orderId,
      p_payment: { method: toDbMethod(method, cardType), amount_paid: amountPaid },
      p_idempotency_key: idempotencyKey,
    })) as Row
    return receiptToTransaction(rc)
  },
}
