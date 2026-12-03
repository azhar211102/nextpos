// Implementasi aksi store untuk mode Supabase. Mengganti aksi LocalStorage di useStore saat REMOTE = true.
// Aturan: setiap perubahan data ditulis ke Supabase dulu; cache UI dimuat ulang dari database setelah sukses.
import type { StoreApi } from 'zustand'
import { authService } from '@/services/auth.service'
import { dataService } from '@/services/data.service'
import { explain, ServiceError } from '@/services/mappers'
import { ordersService } from '@/services/orders.service'
import { transactionsService } from '@/services/transactions.service'
import { sb } from '@/lib/supabase'
import { isFnb, type Employee } from '@/types'
import type { CheckoutResult, SaveResult, State } from './useStore'

const msg = (e: unknown) => (e instanceof ServiceError ? e.message : explain(e))
type Res = { ok: boolean; error?: string }

export function installRemote(store: StoreApi<State>) {
  const S = () => store.getState()
  const sid = () => {
    const id = S().activeStoreId
    if (!id) throw new ServiceError('Toko belum dipilih.')
    return id
  }
  const catId = (name: string) => S().categoryRows.find((c) => c.name === name)?.id
  const guard = async (fn: () => Promise<void>): Promise<Res> => {
    try { await fn(); return { ok: true } } catch (e) { return { ok: false, error: msg(e) } }
  }

  async function refreshCatalog() {
    const c = await dataService.loadCatalog(sid())
    store.setState({
      products: c.products, categoryRows: c.categories, categories: c.categories.map((x) => x.name),
      customers: c.customers, promotions: c.promotions, settings: c.settings, movements: c.movements,
    })
  }
  const bump = () => store.setState({ dataVersion: S().dataVersion + 1 })

  // ---------------------------------------------------------------- meja & pesanan (+ realtime)
  async function refreshOrders() {
    const id = sid()
    const [orders, tables] = await Promise.all([ordersService.listOpen(id, S().promotions), ordersService.listTables(id)])
    if (S().activeStoreId === id) store.setState({ orders, tables }) // abaikan hasil toko lama bila sudah berpindah
  }
  let channel: ReturnType<ReturnType<typeof sb>['channel']> | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  function stopRealtime() {
    clearTimeout(timer)
    if (channel) { void sb().removeChannel(channel); channel = null }
  }
  /** Dapur/meja di perangkat lain terbarui seketika. Bila realtime tidak tersedia, halaman tetap menyegarkan lewat polling. */
  function startRealtime(storeId: string) {
    stopRealtime()
    try {
      const refresh = () => { clearTimeout(timer); timer = setTimeout(() => { void refreshOrders().catch(() => undefined) }, 400) }
      channel = sb().channel(`nextpos-orders-${storeId}`)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'orders', filter: `store_id=eq.${storeId}` }, refresh)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'restaurant_tables', filter: `store_id=eq.${storeId}` }, refresh)
        .subscribe()
    } catch { channel = null }
  }

  // kunci idempotensi: sama selama isi pembayaran sama (aman untuk coba ulang), baru bila isinya berubah
  let attempt: { sig: string; key: string } | null = null
  const keyFor = (sig: string) => {
    if (!attempt || attempt.sig !== sig) attempt = { sig, key: crypto.randomUUID() }
    return attempt.key
  }

  store.setState({
    // ---------------------------------------------------------------- sesi & muat data
    loadRemote: async (storeId: string, me: Employee) => {
      store.setState({ activeStoreId: storeId, me })
      const [c, tx] = await Promise.all([dataService.loadCatalog(storeId), transactionsService.list(storeId, 0, 300)])
      // meja/pesanan: bila migrasi belum diterapkan di database, aplikasi tetap berjalan tanpa fitur itu
      const [orders, tables] = await Promise.all([
        ordersService.listOpen(storeId, c.promotions).catch(() => []),
        ordersService.listTables(storeId).catch(() => []),
      ])
      store.setState({
        products: c.products, categoryRows: c.categories, categories: c.categories.map((x) => x.name), customers: c.customers,
        promotions: c.promotions, settings: c.settings, movements: c.movements, transactions: tx.rows, txTotal: tx.total,
        tables, orders, attendance: [], cart: [], cartCustomerId: null, activeOrderId: null,
      })
      startRealtime(storeId)
      bump()
    },
    refreshOrders,
    stopRemote: stopRealtime,
    refreshRemote: async () => {
      const [, tx] = await Promise.all([refreshCatalog(), transactionsService.list(sid(), 0, Math.max(300, S().transactions.length))])
      store.setState({ transactions: tx.rows, txTotal: tx.total })
      bump()
    },
    loadMoreTransactions: async () => {
      const cur = S().transactions
      const tx = await transactionsService.list(sid(), cur.length, 300)
      store.setState({ transactions: [...cur, ...tx.rows], txTotal: tx.total })
    },

    // ---------------------------------------------------------------- kategori
    addCategory: (name: string) => guard(async () => { await dataService.addCategory(sid(), name); await refreshCatalog() }),
    renameCategory: (oldName: string, newName: string) => guard(async () => {
      const id = catId(oldName); if (!id) throw new ServiceError('Kategori tidak ditemukan.')
      await dataService.renameCategory(id, newName); await refreshCatalog()
    }),
    deleteCategory: (name: string) => guard(async () => {
      const id = catId(name); if (!id) throw new ServiceError('Kategori tidak ditemukan.')
      if (S().products.some((p) => p.category === name)) throw new ServiceError('Masih ada produk di kategori ini. Pindahkan produknya dulu.')
      await dataService.deleteCategory(id); await refreshCatalog()
    }),

    // ---------------------------------------------------------------- produk
    addProduct: (p) => guard(async () => {
      const id = await dataService.createProduct(sid(), { ...p, categoryId: catId(p.category) })
      if (p.image?.startsWith('data:')) {
        const path = await dataService.uploadProductImage(sid(), id, p.image)
        await dataService.updateProduct(id, { imagePath: path })
      }
      await refreshCatalog()
    }),
    updateProduct: (id, patch) => guard(async () => {
      const cur = S().products.find((x) => x.id === id)
      if (!cur) throw new ServiceError('Produk tidak ditemukan.')
      const { stock, image, category, ...rest } = patch
      const upd: Parameters<typeof dataService.updateProduct>[1] = { ...rest }
      if (category !== undefined) upd.categoryId = catId(category)
      if ('image' in patch) {
        if (image?.startsWith('data:')) {
          upd.imagePath = await dataService.uploadProductImage(sid(), id, image)
          if (cur.imagePath) await dataService.removeProductImage(cur.imagePath)
        } else if (!image) {
          upd.imagePath = undefined
          if (cur.imagePath) await dataService.removeProductImage(cur.imagePath)
        }
      }
      await dataService.updateProduct(id, upd)
      // stok hanya lewat fungsi database (tercatat di buku stok)
      if (stock !== undefined && stock !== cur.stock) await dataService.adjustStock(id, 'adjustment', stock, 'Diubah dari formulir produk')
      await refreshCatalog()
      bump()
    }),
    deleteProduct: (id) => guard(async () => {
      const cur = S().products.find((x) => x.id === id)
      await dataService.deleteProduct(id)
      if (cur?.imagePath) await dataService.removeProductImage(cur.imagePath)
      await refreshCatalog()
    }),
    adjustStock: (id, mode, qty, note) => guard(async () => {
      await dataService.adjustStock(id, mode === 'masuk' ? 'stock_in' : mode === 'keluar' ? 'stock_out' : 'adjustment', qty, note.trim())
      await refreshCatalog()
      bump()
    }),

    // ---------------------------------------------------------------- pelanggan
    addCustomer: (c) => guard(async () => { await dataService.createCustomer(sid(), c); await refreshCatalog() }),
    updateCustomer: (id, patch) => guard(async () => { await dataService.updateCustomer(id, patch); await refreshCatalog() }),
    deleteCustomer: (id) => guard(async () => {
      try { await dataService.deleteCustomer(id) } catch (e) {
        // punya riwayat transaksi → nonaktifkan saja
        if (/masih dipakai/i.test(msg(e))) { await dataService.updateCustomer(id, { active: false }) } else throw e
      }
      if (S().cartCustomerId === id) store.setState({ cartCustomerId: null })
      await refreshCatalog()
    }),

    // ---------------------------------------------------------------- promosi
    addPromotion: (p) => guard(async () => { await dataService.savePromotion(sid(), p); await refreshCatalog() }),
    updatePromotion: (id, patch) => guard(async () => {
      const cur = S().promotions.find((x) => x.id === id)
      if (!cur) throw new ServiceError('Promo tidak ditemukan.')
      const keys = Object.keys(patch)
      if (keys.length === 1 && keys[0] === 'active') await dataService.setPromotionActive(id, Boolean(patch.active))
      else await dataService.savePromotion(sid(), { ...cur, ...patch, id })
      if (S().discount.promoId === id) store.setState({ discount: { type: 'persen', value: 0 } })
      await refreshCatalog()
    }),
    deletePromotion: (id) => guard(async () => {
      await dataService.deletePromotion(id)
      if (S().discount.promoId === id) store.setState({ discount: { type: 'persen', value: 0 } })
      await refreshCatalog()
    }),

    // ---------------------------------------------------------------- pengaturan
    updateSettings: (patch) => guard(async () => {
      let p = patch
      if (patch.logoPath && patch.logoPath.startsWith('data:')) p = { ...patch, logoPath: await dataService.uploadLogo(sid(), patch.logoPath) }
      await dataService.updateSettings(sid(), p)
      await refreshCatalog()
    }),
    loadDemoProducts: () => guard(async () => { await authService.loadDemoProducts(sid()); await refreshCatalog() }),

    // ---------------------------------------------------------------- meja
    addTable: async (t) => {
      const r = await guard(async () => { await ordersService.createTable(sid(), t); await refreshOrders() })
      return r
    },
    updateTable: (id, patch) => guard(async () => { await ordersService.updateTable(id, patch); await refreshOrders() }),
    deleteTable: (id) => guard(async () => { await ordersService.deleteTable(id); await refreshOrders() }),

    // ---------------------------------------------------------------- pesanan tersimpan & dapur
    saveOrder: async (): Promise<SaveResult> => {
      const s = S()
      if (s.cart.length === 0) return { ok: false, error: 'Keranjang kosong.' }
      const fnb = isFnb(s.settings.businessType)
      const type = fnb ? s.orderType : 'take-away' // toko: pesanan ditahan, tanpa meja
      if (type === 'dine-in' && !s.tableId) return { ok: false, error: 'Pilih meja untuk pesanan makan di tempat.' }
      try {
        const r = await ordersService.save({
          storeId: sid(), orderId: s.activeOrderId, orderType: type, tableId: type === 'dine-in' ? s.tableId : null,
          customerId: s.cartCustomerId, lines: s.cart, discount: s.discount, sendToKitchen: fnb,
        })
        await refreshOrders()
        const order = S().orders.find((o) => o.id === r.orderId)
        if (!order) return { ok: false, error: 'Pesanan tersimpan, tetapi daftar pesanan belum termuat. Muat ulang halaman.' }
        S().clearCart()
        return { ok: true, order }
      } catch (e) { return { ok: false, error: msg(e) } }
    },
    cancelOrder: (id) => guard(async () => {
      await ordersService.cancel(id)
      if (S().activeOrderId === id) S().clearCart()
      await refreshOrders()
    }),
    setOrderStatus: (id, status) => guard(async () => {
      // tampilkan seketika, lalu selaraskan dengan database (dan dikembalikan bila gagal)
      const before = S().orders
      store.setState({ orders: before.map((o) => (o.id === id ? { ...o, status } : o)) })
      try { await ordersService.setStatus(id, status) } catch (e) { store.setState({ orders: before }); throw e }
      await refreshOrders()
    }),

    // ---------------------------------------------------------------- checkout & refund
    checkout: async (method, received, opts): Promise<CheckoutResult> => {
      const s = S()
      if (s.cart.length === 0) return { ok: false, error: 'Keranjang kosong.' }
      const sig = JSON.stringify([s.cart, s.discount, s.cartCustomerId, method, received, opts?.cardType, s.activeStoreId, s.orderType, s.tableId])
      const fnb = isFnb(s.settings.businessType)
      // Kafe/restoran, dan pesanan yang dibuka dari daftar: bayar lewat pesanan agar tipe/meja/nomor tercatat di transaksi.
      if (fnb || s.activeOrderId) {
        const type = fnb ? s.orderType : 'take-away'
        if (type === 'dine-in' && !s.tableId) return { ok: false, error: 'Pilih meja untuk pesanan makan di tempat.' }
        try {
          let orderId = s.activeOrderId
          try {
            const saved = await ordersService.save({
              storeId: sid(), orderId, orderType: type, tableId: type === 'dine-in' ? s.tableId : null,
              customerId: s.cartCustomerId, lines: s.cart, discount: s.discount, sendToKitchen: false,
            })
            orderId = saved.orderId
            if (!s.activeOrderId) store.setState({ activeOrderId: orderId }) // percobaan ulang memakai pesanan yang sama
          } catch (e) {
            // sudah lunas pada percobaan sebelumnya (jawaban hilang di jaringan): lanjut, server mengembalikan struk yang sama
            if (!(orderId && e instanceof ServiceError && e.code === 'ORDER_NOT_OPEN')) throw e
          }
          const tx = await ordersService.checkout(orderId!, method, opts?.cardType, received, keyFor(sig))
          attempt = null
          const known = S().transactions.some((x) => x.dbId === tx.dbId)
          store.setState({ transactions: [tx, ...S().transactions.filter((x) => x.dbId !== tx.dbId)], txTotal: S().txTotal + (known ? 0 : 1) })
          S().clearCart()
          void Promise.all([refreshCatalog(), refreshOrders()]).then(bump).catch(() => undefined)
          return { ok: true, transaction: tx }
        } catch (e) {
          return { ok: false, error: msg(e) }
        }
      }
      try {
        const tx = await transactionsService.checkout({
          storeId: sid(),
          items: s.cart.map((l) => ({ productId: l.productId, quantity: l.qty })),
          method, cardType: opts?.cardType, amountPaid: received, customerId: s.cartCustomerId,
          promotionId: s.discount.promoId ?? null,
          manualDiscount: s.discount.promoId ? null : { type: s.discount.type, value: s.discount.value },
          idempotencyKey: keyFor(sig),
        })
        attempt = null
        store.setState({ transactions: [tx, ...S().transactions], txTotal: S().txTotal + 1 })
        S().clearCart()
        void refreshCatalog().then(bump)
        return { ok: true, transaction: tx }
      } catch (e) {
        return { ok: false, error: msg(e) }
      }
    },
    refundTransaction: (id, reason) => guard(async () => {
      const t = S().transactions.find((x) => x.id === id)
      if (!t?.dbId) throw new ServiceError('Transaksi tidak ditemukan.')
      const updated = await transactionsService.refund(t.dbId, reason, crypto.randomUUID())
      store.setState({ transactions: S().transactions.map((x) => (x.dbId === t.dbId ? updated : x)) })
      await refreshCatalog()
      bump()
    }),
  })
}
