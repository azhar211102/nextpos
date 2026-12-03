// Pemeta antara baris database Supabase dan tipe UI NEXTPOS, serta terjemahan pesan kesalahan.
import { artFor } from '@/lib/art'
import {
  ROLE_DEFAULTS,
  type CartLine, type Customer, type Discount, type Employee, type MovementType, type OpenOrder, type OrderStatus, type OrderType, type Table, type PaymentMethod, type Permission, type Product, type Promotion,
  type Role, type Settings, type StockMovement, type Transaction,
} from '@/types'

export type DbRole = 'owner' | 'admin' | 'manager' | 'cashier'
export const ROLE_LABEL: Record<DbRole, Role> = { owner: 'Pemilik', admin: 'Admin', manager: 'Manajer', cashier: 'Kasir' }

/** Hak menu di UI (hanya tampilan; penegak sebenarnya adalah RLS dan fungsi database). */
export function permissionsFor(role: DbRole): Permission[] {
  const base = ROLE_DEFAULTS[ROLE_LABEL[role]]
  // fitur yang belum punya tabel di database disembunyikan pada mode Supabase
  return base.filter((p) => !['absensi', 'absensi_kelola'].includes(p))
}

export function memberAsEmployee(userId: string, name: string, role: DbRole): Employee {
  return { id: userId, name: name || 'Pengguna', role: ROLE_LABEL[role], pinHash: '', permissions: permissionsFor(role), active: true }
}

// ---------------------------------------------------------------- kesalahan
interface PgError { message?: string; details?: string | null; hint?: string | null; code?: string }
const rupiah = (n: string | number) => `Rp ${Math.round(Number(n)).toLocaleString('id-ID')}`

/** Terjemahkan kesalahan Supabase/PostgREST/RPC menjadi pesan yang bisa dibaca kasir. */
export function explain(err: unknown): string {
  const e = (err ?? {}) as PgError
  const msg = String(e.message ?? '')
  const detail = e.details ? String(e.details) : ''
  const code = msg.split(':')[0].trim()
  switch (code) {
    case 'UNAUTHENTICATED': return 'Sesi Anda berakhir. Silakan masuk lagi.'
    case 'FORBIDDEN': return 'Anda tidak punya izin untuk tindakan ini.'
    case 'INSUFFICIENT_STOCK': return detail ? `Stok ${detail} tidak mencukupi.` : 'Stok tidak mencukupi.'
    case 'PRODUCT_INACTIVE': return detail ? `${detail} nonaktif dan tidak bisa dijual.` : 'Ada produk nonaktif di keranjang.'
    case 'PRODUCT_NOT_FOUND': return 'Ada produk di keranjang yang sudah tidak tersedia. Muat ulang halaman.'
    case 'INSUFFICIENT_PAYMENT': return detail ? `Uang diterima kurang ${rupiah(detail)}.` : 'Uang diterima kurang.'
    case 'INVALID_PAYMENT': case 'INVALID_PAYMENT_METHOD': return 'Data pembayaran tidak valid.'
    case 'INVALID_ITEMS': case 'INVALID_QUANTITY': return 'Isi keranjang tidak valid.'
    case 'INVALID_TOTAL': return 'Total pembayaran tidak valid.'
    case 'CUSTOMER_NOT_FOUND': return 'Pelanggan tidak ditemukan atau nonaktif.'
    case 'PROMO_INVALID': return 'Promo tidak valid.'
    case 'PROMO_EXPIRED': return 'Promo sudah berakhir atau belum dimulai.'
    case 'PROMO_MIN_SUBTOTAL': return detail ? `Promo butuh belanja minimal ${rupiah(detail)}.` : 'Belanja belum memenuhi minimum promo.'
    case 'PROMO_NOT_APPLICABLE': return 'Promo tidak berlaku untuk produk di keranjang.'
    case 'DISCOUNT_CONFLICT': return 'Pilih promo atau diskon manual, tidak keduanya.'
    case 'DISCOUNT_TOO_LARGE': return 'Diskon melebihi subtotal belanja.'
    case 'DISCOUNT_NOT_ALLOWED': return `Diskon manual untuk kasir maksimal ${Number(detail) || 10}%.`
    case 'INVALID_DISCOUNT': return 'Diskon tidak valid.'
    case 'IDEMPOTENCY_KEY_REQUIRED': return 'Permintaan tidak valid. Muat ulang halaman.'
    case 'ALREADY_REFUNDED': return 'Transaksi ini sudah di-refund.'
    case 'REFUND_EXCEEDS_PURCHASED': return 'Jumlah refund melebihi jumlah yang dibeli.'
    case 'REASON_REQUIRED': return 'Alasan wajib diisi.'
    case 'STOCK_UNCHANGED': return 'Stok tidak berubah.'
    case 'USER_NOT_FOUND': return 'Pengguna dengan email itu belum punya akun. Minta mereka mendaftar dulu.'
    case 'LAST_OWNER': return 'Harus ada minimal satu Pemilik aktif.'
    case 'CANNOT_DEACTIVATE_SELF': return 'Anda tidak bisa menonaktifkan akun sendiri.'
    case 'ORGANIZATION_LIMIT': return 'Batas jumlah organisasi tercapai.'
    case 'INVALID_BUSINESS_TYPE': return 'Jenis usaha tidak dikenal. Pilih Toko / Sembako, Kafe, atau Restoran.'
    case 'CATEGORY_STORE_MISMATCH': return 'Kategori tidak valid untuk toko ini.'
    case 'INVALID_RANGE': return 'Rentang tanggal tidak valid.'
    case 'TABLE_REQUIRED': return 'Pilih meja untuk pesanan makan di tempat.'
    case 'TABLE_NOT_FOUND': return 'Meja tidak ditemukan.'
    case 'TABLE_BUSY': return detail ? `Meja itu sedang dipakai pesanan ${detail}.` : 'Meja itu sedang dipakai pesanan lain.'
    case 'TABLE_IN_USE': return 'Meja sedang dipakai pesanan terbuka.'
    case 'INVALID_ORDER_TYPE': return 'Tipe pesanan tidak valid.'
    case 'INVALID_STATUS': return 'Status pesanan tidak valid.'
    case 'ORDER_NOT_FOUND': return 'Pesanan tidak ditemukan. Muat ulang halaman.'
    case 'ORDER_NOT_OPEN': return 'Pesanan ini sudah dibayar atau dibatalkan.'
    case 'ORDER_NOT_IN_KITCHEN': return 'Pesanan ini belum dikirim ke dapur.'
    case 'DISCOUNT_INVALID': return 'Diskon tidak valid.'
  }
  if (e.code === '23505') {
    if (/restaurant_tables_name/i.test(msg + detail)) return 'Nama meja sudah dipakai.'
    if (/orders_open_table/i.test(msg + detail)) return 'Meja itu sedang dipakai pesanan lain.'
    if (/sku/i.test(msg + detail)) return 'SKU sudah dipakai produk lain.'
    if (/barcode/i.test(msg + detail)) return 'Barcode sudah dipakai produk lain.'
    if (/phone/i.test(msg + detail)) return 'Nomor telepon sudah terdaftar.'
    return 'Data dengan nilai yang sama sudah ada.'
  }
  if (e.code === '23503') return 'Data ini masih dipakai (mis. punya riwayat transaksi), jadi tidak bisa dihapus. Nonaktifkan saja.'
  if (e.code === '42501' || /row-level security|permission denied/i.test(msg)) return 'Anda tidak punya izin untuk tindakan ini.'
  if (/Failed to fetch|NetworkError|network/i.test(msg)) return 'Tidak dapat terhubung ke server. Periksa koneksi internet Anda.'
  if (/Invalid login credentials/i.test(msg)) return 'Email atau kata sandi salah.'
  if (/Email not confirmed/i.test(msg)) return 'Email belum dikonfirmasi. Buka email konfirmasi dari kami lalu coba lagi.'
  if (/User already registered/i.test(msg)) return 'Email ini sudah terdaftar. Silakan masuk.'
  if (/Password should be at least/i.test(msg)) return 'Kata sandi minimal 8 karakter.'
  if (/rate limit/i.test(msg)) return 'Terlalu banyak percobaan. Coba lagi beberapa menit lagi.'
  return msg || 'Terjadi kesalahan. Coba lagi.'
}

export class ServiceError extends Error {
  /** Kode asli dari database (mis. ORDER_NOT_OPEN), bila ada. */
  code?: string
}
/** Lempar ServiceError berpesan Indonesia bila hasil Supabase berisi error. */
export function unwrap<T>(r: { data: T | null; error: unknown }): T {
  if (r.error) {
    const err = new ServiceError(explain(r.error))
    err.code = String((r.error as { message?: string }).message ?? '').split(':')[0].trim()
    throw err
  }
  return r.data as T
}

// ---------------------------------------------------------------- baris database → tipe UI
type Row = Record<string, unknown>
const num = (v: unknown) => Number(v ?? 0)

export function toProduct(r: Row, categoryName: string, imageUrl?: string): Product {
  const art = artFor(categoryName)
  return {
    id: r.id as string,
    name: r.name as string,
    sku: r.sku as string,
    barcode: (r.barcode as string | null) ?? '',
    category: categoryName,
    categoryId: (r.category_id as string | null) ?? undefined,
    price: num(r.selling_price),
    cost: num(r.cost_price),
    stock: num(r.stock),
    minStock: num(r.minimum_stock),
    active: Boolean(r.is_active),
    favorite: Boolean(r.is_favorite),
    imagePath: (r.image_path as string | null) ?? undefined,
    image: imageUrl,
    ...art,
  }
}

export function toCustomer(r: Row): Customer & { active: boolean } {
  return {
    id: r.id as string, name: r.name as string, phone: (r.phone as string | null) ?? '', email: (r.email as string | null) ?? '',
    note: (r.address as string) ?? '', createdAt: r.created_at as string, active: Boolean(r.is_active),
  }
}

export function toPromotion(r: Row): Promotion {
  const links = (r.promotion_products as { product_id: string }[] | undefined) ?? []
  return {
    id: r.id as string, name: r.name as string, type: r.discount_type === 'percent' ? 'persen' : 'nominal',
    value: num(r.discount_value), minSubtotal: num(r.min_subtotal), startDate: r.starts_on as string, endDate: r.ends_on as string,
    active: Boolean(r.is_active), appliesToAll: Boolean(r.applies_to_all), productIds: links.map((l) => l.product_id),
  }
}

export function toSettings(r: Row): Settings {
  return {
    storeName: r.store_name as string, address: (r.address as string) ?? '', phone: (r.phone as string) ?? '',
    currency: r.currency as Settings['currency'], taxRate: num(r.tax_percentage), serviceRate: num(r.service_percentage),
    receiptNote: (r.receipt_footer as string) ?? '', lowStockThreshold: num(r.minimum_stock_threshold),
    businessType: (['toko', 'kafe', 'resto'].includes(r.business_type as string) ? r.business_type : 'toko') as Settings['businessType'], shiftStart: '08:00', shiftEnd: '17:00', lateTolerance: 10, cashierName: '',
    transactionNumberFormat: r.transaction_number_format as string, logoPath: (r.logo_path as string | null) ?? undefined,
    cashierMaxDiscount: num(r.cashier_max_discount_percent),
  }
}

const MOVE: Record<string, MovementType> = {
  stock_in: 'Stok Masuk', stock_out: 'Stok Keluar', sale: 'Penjualan', return: 'Pengembalian', adjustment: 'Penyesuaian',
}
export function toMovement(r: Row): StockMovement {
  const reason = (r.reason as string) ?? ''
  const initial = r.movement_type === 'stock_in' && /^Stok awal/i.test(reason)
  const product = r.products as { name?: string } | null | undefined
  return {
    id: r.id as string, productId: r.product_id as string, productName: product?.name ?? '—', createdAt: r.created_at as string,
    type: initial ? 'Stok awal' : MOVE[r.movement_type as string] ?? 'Penyesuaian', delta: num(r.quantity), before: num(r.stock_before),
    after: num(r.stock_after), note: reason || '—',
  }
}

const METHOD: Record<string, PaymentMethod> = { cash: 'Tunai', qris: 'QRIS', debit: 'Kartu', credit: 'Kartu' }
export const toDbMethod = (m: PaymentMethod, card: 'debit' | 'credit' = 'debit') => (m === 'Tunai' ? 'cash' : m === 'QRIS' ? 'qris' : card)

interface TxnJoined extends Row {
  transaction_items?: Row[]
  payments?: Row[]
  customers?: { name?: string } | null
  user_profiles?: { full_name?: string } | null
}
/** Baris transaksi (dengan item & pembayaran) atau hasil get_receipt → Transaction UI. */
export function toTransaction(t: TxnJoined, cashierName?: string, customerName?: string, discountLabel?: string): Transaction {
  const pay = (t.payments ?? [])[0]
  const subtotal = num(t.subtotal), discount = num(t.discount), service = num(t.service_charge), tax = num(t.tax)
  const base = subtotal - discount + service
  const status = t.transaction_status as string
  return {
    id: t.transaction_number as string,
    dbId: t.id as string,
    createdAt: t.created_at as string,
    items: (t.transaction_items ?? []).map((i) => ({
      productId: i.product_id as string, name: i.product_name as string, sku: i.sku as string, qty: num(i.quantity), price: num(i.unit_price),
    })),
    subtotal, discount, discountLabel: discountLabel ?? (discount > 0 ? 'Diskon' : ''),
    serviceCharge: service, serviceRate: base > 0 ? Math.round((service * 10000) / (subtotal - discount || 1)) / 100 : 0,
    tax, taxRate: base > 0 ? Math.round((tax * 10000) / base) / 100 : 0,
    total: num(t.total), method: METHOD[(pay?.payment_method as string) ?? 'cash'] ?? 'Tunai',
    cardType: pay?.payment_method === 'credit' ? 'credit' : pay?.payment_method === 'debit' ? 'debit' : undefined,
    received: num(pay?.amount_paid ?? t.total), change: num(pay?.change_amount),
    status: status === 'refunded' ? 'Dikembalikan' : 'Berhasil',
    refundedTotal: num(t.refunded_total),
    cashier: cashierName ?? t.user_profiles?.full_name ?? '—',
    customerId: (t.customer_id as string | null) ?? undefined,
    customerName: customerName ?? t.customers?.name ?? undefined,
    orderType: t.order_type ? OT_FROM_DB[t.order_type as string] : undefined,
    tableName: (t.table_name as string | null) ?? undefined,
    orderNumber: (t.order_number as string | null) ?? undefined,
  }
}

// ---------------------------------------------------------------- meja & pesanan
const OT_FROM_DB: Record<string, OrderType> = { dine_in: 'dine-in', take_away: 'take-away', delivery: 'delivery' }
export const orderTypeToDb = (t: OrderType) => t.replace('-', '_')
const ST_FROM_DB: Record<string, OrderStatus> = { new: 'Baru', preparing: 'Diproses', ready: 'Siap', served: 'Disajikan' }
export const statusToDb = (s: OrderStatus) => ({ Baru: 'new', Diproses: 'preparing', Siap: 'ready', Disajikan: 'served' })[s]

export function toTable(r: Row): Table {
  return { id: r.id as string, name: r.name as string, area: (r.area as string) ?? 'Utama', seats: num(r.seats) }
}

/** Pesanan terbuka dari database. promos dipakai untuk memulihkan nilai promo agar total di keranjang sama dengan server. */
export function toOrder(r: Row & { order_items?: Row[] }, promos: Promotion[]): OpenOrder {
  const promo = r.promotion_id ? promos.find((p) => p.id === r.promotion_id) : undefined
  let discount: Discount = { type: 'persen', value: 0 }
  if (promo) discount = { type: promo.type, value: promo.value, promoId: promo.id }
  else if (r.discount_type) discount = { type: r.discount_type === 'percent' ? 'persen' : 'nominal', value: num(r.discount_value) }
  const lines: CartLine[] = (r.order_items ?? []).map((i) => ({ productId: i.product_id as string, qty: num(i.quantity), note: (i.note as string) || undefined }))
  return {
    id: r.id as string, number: r.order_number as string, orderType: OT_FROM_DB[r.order_type as string] ?? 'dine-in',
    tableId: (r.table_id as string | null) ?? null, customerId: (r.customer_id as string | null) ?? null,
    lines, discount, createdAt: r.created_at as string,
    status: ST_FROM_DB[r.kitchen_status as string] ?? 'Baru', sentToKitchen: Boolean(r.sent_to_kitchen),
  }
}

/** Struk dari RPC get_receipt/checkout. */
export function receiptToTransaction(rc: Row): Transaction {
  const t = rc.transaction as Row
  const joined: TxnJoined = { ...t, transaction_items: rc.items as Row[], payments: rc.payment ? [rc.payment as Row] : [] }
  return toTransaction(joined, (rc.cashier_name as string) ?? undefined, (rc.customer_name as string) ?? undefined)
}
