// Akses data katalog, pelanggan, promosi, pengaturan, stok, anggota, dan gambar (Supabase).
import { sb } from '@/lib/supabase'
import {
  toCustomer, toMovement, toProduct, toPromotion, toSettings, unwrap, type DbRole,
} from './mappers'
import type { Customer, Product, Promotion, Settings, StockMovement } from '@/types'

const PAGE = 1000
type Row = Record<string, unknown>

export interface Catalog {
  settings: Settings
  categories: { id: string; name: string }[]
  products: Product[]
  customers: Customer[]
  promotions: Promotion[]
  movements: StockMovement[]
}

async function signedUrls(paths: string[]): Promise<Record<string, string>> {
  const unique = [...new Set(paths)]
  if (!unique.length) return {}
  const r = await sb().storage.from('product-images').createSignedUrls(unique, 3600)
  const out: Record<string, string> = {}
  for (const x of r.data ?? []) if (x.path && x.signedUrl) out[x.path] = x.signedUrl
  return out
}

export const dataService = {
  /** Muat seluruh data katalog toko. Query berjalan paralel dan dibatasi 1.000 baris per tabel. */
  async loadCatalog(storeId: string): Promise<Catalog> {
    const c = sb()
    const [st, cats, prods, custs, promos, moves] = await Promise.all([
      c.from('store_settings').select('*').eq('store_id', storeId).single(),
      c.from('categories').select('id, name').eq('store_id', storeId).order('name'),
      c.from('products').select('*').eq('store_id', storeId).order('name').range(0, PAGE - 1),
      c.from('customers').select('*').eq('store_id', storeId).order('name').range(0, PAGE - 1),
      c.from('promotions').select('*, promotion_products(product_id)').eq('store_id', storeId).order('starts_on', { ascending: false }),
      c.from('stock_movements').select('*, products(name)').eq('store_id', storeId).order('created_at', { ascending: false }).limit(500),
    ])
    const categories = unwrap(cats) as { id: string; name: string }[]
    const catName = new Map(categories.map((x) => [x.id, x.name]))
    const prodRows = unwrap(prods) as Row[]
    const urls = await signedUrls(prodRows.map((p) => p.image_path as string | null).filter((x): x is string => !!x))
    return {
      settings: toSettings(unwrap(st) as Row),
      categories,
      products: prodRows.map((p) => toProduct(p, catName.get(p.category_id as string) ?? 'Tanpa kategori', urls[p.image_path as string])),
      customers: (unwrap(custs) as Row[]).map(toCustomer),
      promotions: (unwrap(promos) as Row[]).map(toPromotion),
      movements: (unwrap(moves) as Row[]).map(toMovement),
    }
  },

  // ---------------------------------------------------------------- kategori
  async addCategory(storeId: string, name: string) {
    return unwrap(await sb().from('categories').insert({ store_id: storeId, name: name.trim() }).select('id, name').single()) as { id: string; name: string }
  },
  async renameCategory(id: string, name: string) {
    unwrap(await sb().from('categories').update({ name: name.trim() }).eq('id', id).select('id').single())
  },
  async deleteCategory(id: string) {
    unwrap(await sb().from('categories').delete().eq('id', id).select('id').single())
  },

  // ---------------------------------------------------------------- produk
  async createProduct(storeId: string, p: Omit<Product, 'id' | 'art' | 'color' | 'accent'>): Promise<string> {
    const row = unwrap(await sb().from('products').insert({
      store_id: storeId, category_id: p.categoryId ?? null, name: p.name.trim(), sku: p.sku.trim(), barcode: p.barcode.trim() || null,
      cost_price: p.cost, selling_price: p.price, stock: p.stock, minimum_stock: p.minStock, is_active: p.active, is_favorite: !!p.favorite,
    }).select('id').single()) as { id: string }
    return row.id
  },
  async updateProduct(id: string, p: Partial<Product>) {
    const patch: Row = {}
    if (p.name !== undefined) patch.name = p.name.trim()
    if (p.sku !== undefined) patch.sku = p.sku.trim()
    if (p.barcode !== undefined) patch.barcode = p.barcode.trim() || null
    if (p.categoryId !== undefined) patch.category_id = p.categoryId
    if (p.price !== undefined) patch.selling_price = p.price
    if (p.cost !== undefined) patch.cost_price = p.cost
    if (p.minStock !== undefined) patch.minimum_stock = p.minStock
    if (p.active !== undefined) patch.is_active = p.active
    if (p.favorite !== undefined) patch.is_favorite = p.favorite
    if ('imagePath' in p) patch.image_path = p.imagePath ?? null
    if (Object.keys(patch).length) unwrap(await sb().from('products').update(patch).eq('id', id).select('id').single())
  },
  async deleteProduct(id: string) {
    unwrap(await sb().from('products').delete().eq('id', id).select('id').single())
  },
  /** Unggah gambar produk (data URL hasil perkecil) ke bucket privat; kembalikan path-nya. */
  async uploadProductImage(storeId: string, productId: string, dataUrl: string): Promise<string> {
    const blob = await (await fetch(dataUrl)).blob()
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(blob.type)) throw new Error('Format gambar harus JPG, PNG, atau WebP.')
    if (blob.size > 2 * 1024 * 1024) throw new Error('Ukuran gambar maksimal 2 MB.')
    const ext = blob.type === 'image/png' ? 'png' : blob.type === 'image/webp' ? 'webp' : 'jpg'
    const path = `${storeId}/${productId}/${crypto.randomUUID()}.${ext}`
    unwrap(await sb().storage.from('product-images').upload(path, blob, { contentType: blob.type, upsert: false }) as never)
    return path
  },
  async removeProductImage(path: string) {
    await sb().storage.from('product-images').remove([path])
  },
  async signedUrl(path: string): Promise<string | undefined> {
    return (await signedUrls([path]))[path]
  },

  // ---------------------------------------------------------------- stok
  async adjustStock(productId: string, type: 'stock_in' | 'stock_out' | 'adjustment', quantity: number, reason: string) {
    unwrap(await sb().rpc('adjust_stock', { p_product_id: productId, p_type: type, p_quantity: quantity, p_reason: reason }))
  },
  async movements(storeId: string): Promise<StockMovement[]> {
    const r = await sb().from('stock_movements').select('*, products(name)').eq('store_id', storeId).order('created_at', { ascending: false }).limit(500)
    return (unwrap(r) as Row[]).map(toMovement)
  },

  // ---------------------------------------------------------------- pelanggan
  async createCustomer(storeId: string, c: { name: string; phone: string; email: string; note: string }): Promise<Customer> {
    const r = await sb().from('customers').insert({
      store_id: storeId, name: c.name.trim(), phone: c.phone.trim() || null, email: c.email.trim() || null, address: c.note.trim(),
    }).select('*').single()
    return toCustomer(unwrap(r) as Row)
  },
  async updateCustomer(id: string, c: Partial<Customer>) {
    const patch: Row = {}
    if (c.name !== undefined) patch.name = c.name.trim()
    if (c.phone !== undefined) patch.phone = c.phone.trim() || null
    if (c.email !== undefined) patch.email = c.email.trim() || null
    if (c.note !== undefined) patch.address = c.note.trim()
    if (c.active !== undefined) patch.is_active = c.active
    unwrap(await sb().from('customers').update(patch).eq('id', id).select('id').single())
  },
  async deleteCustomer(id: string) {
    unwrap(await sb().from('customers').delete().eq('id', id).select('id').single())
  },

  // ---------------------------------------------------------------- promosi
  async savePromotion(storeId: string, p: Omit<Promotion, 'id'> & { id?: string }): Promise<void> {
    const row = {
      name: p.name.trim(), discount_type: p.type === 'persen' ? 'percent' : 'fixed', discount_value: p.value, min_subtotal: p.minSubtotal,
      starts_on: p.startDate, ends_on: p.endDate, applies_to_all: p.appliesToAll !== false, is_active: p.active,
    }
    let id = p.id
    if (id) unwrap(await sb().from('promotions').update(row).eq('id', id).select('id').single())
    else id = (unwrap(await sb().from('promotions').insert({ ...row, store_id: storeId }).select('id').single()) as { id: string }).id
    // sinkronkan daftar produk promosi
    unwrap(await sb().from('promotion_products').delete().eq('promotion_id', id).select() as never)
    if (p.appliesToAll === false && p.productIds?.length) {
      unwrap(await sb().from('promotion_products').insert(p.productIds.map((product_id) => ({ promotion_id: id, product_id }))).select() as never)
    }
  },
  async setPromotionActive(id: string, active: boolean) {
    unwrap(await sb().from('promotions').update({ is_active: active }).eq('id', id).select('id').single())
  },
  async deletePromotion(id: string) {
    unwrap(await sb().from('promotions').delete().eq('id', id).select('id').single())
  },

  // ---------------------------------------------------------------- pengaturan
  async updateSettings(storeId: string, s: Partial<Settings>) {
    const patch: Row = {}
    if (s.storeName !== undefined) patch.store_name = s.storeName.trim()
    if (s.address !== undefined) patch.address = s.address.trim()
    if (s.phone !== undefined) patch.phone = s.phone.trim()
    if (s.currency !== undefined) patch.currency = s.currency
    if (s.taxRate !== undefined) patch.tax_percentage = s.taxRate
    if (s.serviceRate !== undefined) patch.service_percentage = s.serviceRate
    if (s.businessType !== undefined) patch.business_type = s.businessType
    if (s.receiptNote !== undefined) patch.receipt_footer = s.receiptNote.trim()
    if (s.lowStockThreshold !== undefined) patch.minimum_stock_threshold = s.lowStockThreshold
    if (s.transactionNumberFormat !== undefined) patch.transaction_number_format = s.transactionNumberFormat.trim()
    if ('logoPath' in s) patch.logo_path = s.logoPath ?? null
    if (Object.keys(patch).length) unwrap(await sb().from('store_settings').update(patch).eq('store_id', storeId).select('store_id').single())
    if (s.storeName !== undefined) await sb().from('stores').update({ name: s.storeName.trim() }).eq('id', storeId)
  },
  async uploadLogo(storeId: string, dataUrl: string): Promise<string> {
    const blob = await (await fetch(dataUrl)).blob()
    const path = `${storeId}/logo-${crypto.randomUUID()}.${blob.type === 'image/png' ? 'png' : 'jpg'}`
    unwrap(await sb().storage.from('store-logos').upload(path, blob, { contentType: blob.type }) as never)
    return path
  },
  async logoUrl(path: string) {
    return (await sb().storage.from('store-logos').createSignedUrl(path, 3600)).data?.signedUrl
  },

  // ---------------------------------------------------------------- anggota
  async members(storeId: string) {
    const r = await sb().from('store_members').select('id, user_id, role, is_active, created_at, user_profiles(full_name)').eq('store_id', storeId).order('created_at')
    return (unwrap(r) as unknown as { id: string; user_id: string; role: DbRole; is_active: boolean; created_at: string; user_profiles: { full_name: string } | null }[])
      .map((m) => ({ id: m.id, userId: m.user_id, role: m.role, active: m.is_active, name: m.user_profiles?.full_name ?? '', createdAt: m.created_at }))
  },
  async addMember(storeId: string, email: string, role: DbRole) {
    unwrap(await sb().rpc('add_store_member', { p_store: storeId, p_email: email.trim(), p_role: role }))
  },
  async setMemberRole(memberId: string, role: DbRole) {
    unwrap(await sb().rpc('set_member_role', { p_member: memberId, p_role: role }))
  },
  async setMemberActive(memberId: string, active: boolean) {
    unwrap(await sb().rpc('set_member_active', { p_member: memberId, p_active: active }))
  },
}
