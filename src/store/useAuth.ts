import { create } from 'zustand'
import { REMOTE } from '@/lib/supabase'
import { authService, type Membership } from '@/services/auth.service'
import { explain, memberAsEmployee } from '@/services/mappers'
import type { BusinessType } from '@/types'
import { useStore } from './useStore'

type Status = 'init' | 'signedOut' | 'needsStore' | 'loading' | 'ready' | 'error'
const STORE_KEY = 'nextpos:store' // hanya preferensi toko terakhir, bukan data operasional

interface AuthState {
  status: Status
  error: string
  userId: string | null
  userName: string
  memberships: Membership[]
  activeStoreId: string | null
  init: () => void
  signIn: (email: string, password: string) => Promise<string | null>
  signUp: (email: string, password: string, name: string) => Promise<{ error?: string; needsConfirm?: boolean }>
  signOut: () => Promise<void>
  createStore: (orgName: string, storeName: string, businessType: BusinessType, withDemo: boolean) => Promise<string | null>
  switchStore: (storeId: string) => Promise<void>
  retry: () => Promise<void>
}

let started = false

export const useAuth = create<AuthState>()((set, get) => {
  async function bootstrap(preferred?: string) {
    set({ status: 'loading', error: '' })
    try {
      const session = await authService.session()
      if (!session) { set({ status: 'signedOut', userId: null, memberships: [], activeStoreId: null }); return }
      const userId = session.user.id
      const [name, memberships] = await Promise.all([authService.profileName(userId), authService.memberships()])
      set({ userId, userName: name || session.user.email || '', memberships })
      if (!memberships.length) { set({ status: 'needsStore' }); return }
      let saved: string | null = null
      try { saved = localStorage.getItem(STORE_KEY) } catch { /* diabaikan */ }
      const active = memberships.find((m) => m.storeId === (preferred ?? saved)) ?? memberships[0]
      try { localStorage.setItem(STORE_KEY, active.storeId) } catch { /* diabaikan */ }
      await useStore.getState().loadRemote(active.storeId, memberAsEmployee(userId, name || session.user.email || '', active.role))
      set({ status: 'ready', activeStoreId: active.storeId })
    } catch (e) {
      set({ status: 'error', error: explain(e) })
    }
  }

  return {
    status: REMOTE ? 'init' : 'ready',
    error: '',
    userId: null,
    userName: '',
    memberships: [],
    activeStoreId: null,

    init: () => {
      if (!REMOTE || started) return
      started = true
      void bootstrap()
      authService.onChange((signedIn) => {
        // sesi berakhir/keluar di tab lain → kembali ke halaman masuk
        if (!signedIn && get().status !== 'signedOut') set({ status: 'signedOut', userId: null, memberships: [], activeStoreId: null })
      })
    },

    signIn: async (email, password) => {
      try { await authService.signIn(email, password) } catch (e) { return explain(e) }
      await bootstrap()
      return null
    },

    signUp: async (email, password, name) => {
      try {
        const hasSession = await authService.signUp(email, password, name)
        if (hasSession) await bootstrap()
        return { needsConfirm: !hasSession }
      } catch (e) { return { error: explain(e) } }
    },

    signOut: async () => {
      useStore.getState().stopRemote()
      await authService.signOut()
      useStore.setState({ products: [], customers: [], promotions: [], transactions: [], movements: [], categories: [], categoryRows: [], me: null, activeStoreId: null, cart: [], orders: [], tables: [], activeOrderId: null })
      set({ status: 'signedOut', userId: null, memberships: [], activeStoreId: null })
    },

    createStore: async (orgName, storeName, businessType, withDemo) => {
      try {
        const storeId = await authService.createOrganization(orgName, storeName, businessType)
        if (withDemo) await authService.loadDemoProducts(storeId)
        await bootstrap(storeId)
        return null
      } catch (e) { return explain(e) }
    },

    switchStore: async (storeId) => { await bootstrap(storeId) },
    retry: async () => { await bootstrap() },
  }
})
