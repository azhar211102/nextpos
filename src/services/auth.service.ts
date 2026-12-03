import { sb } from '@/lib/supabase'
import type { BusinessType } from '@/types'
import { unwrap, type DbRole } from './mappers'

export interface Membership {
  storeId: string
  storeName: string
  organizationId: string
  role: DbRole
}

export const authService = {
  async signIn(email: string, password: string) {
    unwrap(await sb().auth.signInWithPassword({ email: email.trim(), password }) as never)
  },

  /** Mengembalikan true bila sesi langsung aktif; false bila email perlu dikonfirmasi dulu. */
  async signUp(email: string, password: string, fullName: string): Promise<boolean> {
    const r = await sb().auth.signUp({
      email: email.trim(), password,
      options: { data: { full_name: fullName.trim() }, emailRedirectTo: window.location.origin },
    })
    if (r.error) unwrap({ data: null, error: r.error })
    return Boolean(r.data.session)
  },

  async signOut() {
    await sb().auth.signOut()
  },

  async session() {
    return (await sb().auth.getSession()).data.session
  },

  onChange(cb: (signedIn: boolean) => void) {
    const { data } = sb().auth.onAuthStateChange((_e, s) => cb(Boolean(s)))
    return () => data.subscription.unsubscribe()
  },

  async profileName(userId: string): Promise<string> {
    const r = await sb().from('user_profiles').select('full_name').eq('id', userId).maybeSingle()
    return (r.data?.full_name as string | undefined) ?? ''
  },

  /** Toko yang bisa diakses pengguna beserta perannya (peran dibaca dari database, bukan dari klien). */
  async memberships(): Promise<Membership[]> {
    const stores = unwrap(await sb().from('stores').select('id, name, organization_id, is_active').eq('is_active', true).order('name'))
    const out: Membership[] = []
    for (const s of stores as { id: string; name: string; organization_id: string }[]) {
      const role = unwrap(await sb().rpc('store_role', { p_store: s.id })) as DbRole | null
      if (role) out.push({ storeId: s.id, storeName: s.name, organizationId: s.organization_id, role })
    }
    return out
  },

  async createOrganization(orgName: string, storeName: string, businessType: BusinessType): Promise<string> {
    const r = unwrap(await sb().rpc('create_organization', { p_org_name: orgName, p_store_name: storeName, p_business_type: businessType })) as { store_id: string }
    return r.store_id
  },

  async loadDemoProducts(storeId: string): Promise<number> {
    return unwrap(await sb().rpc('load_demo_products', { p_store: storeId })) as number
  },
}
