import { sb } from '@/lib/supabase'
import { receiptToTransaction, toDbMethod, toTransaction, unwrap } from './mappers'
import type { DiscountType, PaymentMethod, Transaction } from '@/types'

type Row = Record<string, unknown>
const SELECT = '*, transaction_items(*), payments(*), customers(name), user_profiles(full_name)'

export interface CheckoutInput {
  storeId: string
  items: { productId: string; quantity: number }[]
  method: PaymentMethod
  cardType?: 'debit' | 'credit'
  amountPaid: number
  customerId?: string | null
  promotionId?: string | null
  manualDiscount?: { type: DiscountType; value: number } | null
  idempotencyKey: string
}

export const transactionsService = {
  /** Checkout atomik di database. Harga, diskon, pajak, dan total dihitung SERVER; klien hanya mengirim id dan jumlah. */
  async checkout(i: CheckoutInput): Promise<Transaction> {
    const rc = unwrap(await sb().rpc('checkout', {
      p_store_id: i.storeId,
      p_items: i.items.map((x) => ({ product_id: x.productId, quantity: x.quantity })),
      p_payment: { method: toDbMethod(i.method, i.cardType), amount_paid: i.amountPaid },
      p_customer_id: i.customerId ?? null,
      p_promotion_id: i.promotionId ?? null,
      p_manual_discount: i.manualDiscount && i.manualDiscount.value > 0
        ? { type: i.manualDiscount.type === 'persen' ? 'percent' : 'fixed', value: i.manualDiscount.value } : null,
      p_idempotency_key: i.idempotencyKey,
      p_notes: '',
    })) as Row
    return receiptToTransaction(rc)
  },

  /** Daftar transaksi terbaru (dengan item, pembayaran, kasir, pelanggan). */
  async list(storeId: string, from = 0, size = 300): Promise<{ rows: Transaction[]; total: number }> {
    const r = await sb().from('transactions').select(SELECT, { count: 'exact' }).eq('store_id', storeId)
      .order('created_at', { ascending: false }).range(from, from + size - 1)
    const rows = (unwrap(r) as Row[]).map((t) => toTransaction(t as never))
    return { rows, total: r.count ?? rows.length }
  },

  async receipt(dbIdOrNumber: { id?: string; number?: string; storeId: string }): Promise<Transaction | null> {
    let id = dbIdOrNumber.id
    if (!id && dbIdOrNumber.number) {
      const r = await sb().from('transactions').select('id').eq('store_id', dbIdOrNumber.storeId).eq('transaction_number', dbIdOrNumber.number).maybeSingle()
      id = r.data?.id as string | undefined
    }
    if (!id) return null
    const rc = await sb().rpc('get_receipt', { p_transaction_id: id })
    return rc.error ? null : receiptToTransaction(rc.data as Row)
  },

  /** Refund penuh (sisa) transaksi. Hanya manajer ke atas; divalidasi di database. */
  async refund(dbId: string, reason: string, idempotencyKey: string): Promise<Transaction> {
    const r = unwrap(await sb().rpc('refund_transaction', { p_transaction_id: dbId, p_items: null, p_reason: reason, p_idempotency_key: idempotencyKey })) as { receipt: Row }
    return receiptToTransaction(r.receipt)
  },
}
