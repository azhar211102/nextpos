import { useCallback, useEffect, useState } from 'react'
import { UserPlus } from 'lucide-react'
import { toast } from 'sonner'
import { PageHeader, Pill, SimpleSelect } from '@/components/common'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { act } from '@/lib/act'
import { dataService } from '@/services/data.service'
import { explain, ROLE_LABEL, type DbRole } from '@/services/mappers'
import { useActiveEmployee, useStore } from '@/store/useStore'
import { useAuth } from '@/store/useAuth'

type Member = Awaited<ReturnType<typeof dataService.members>>[number]
const ROLE_OPTIONS: { value: DbRole; label: string }[] = [
  { value: 'owner', label: 'Pemilik' }, { value: 'admin', label: 'Admin' }, { value: 'manager', label: 'Manajer' }, { value: 'cashier', label: 'Kasir' },
]
const DESC: Record<DbRole, string> = {
  owner: 'Akses penuh ke seluruh organisasi.',
  admin: 'Mengelola operasional, anggota (manajer/kasir), dan pengaturan.',
  manager: 'Produk, stok, promosi, laporan, dan refund.',
  cashier: 'Kasir, riwayat transaksi, dan pelanggan.',
}

/** Anggota toko (Supabase Auth + store_members). Hak akses ditegakkan database, bukan hanya tampilan. */
export default function Members() {
  const me = useActiveEmployee()
  const storeId = useStore((s) => s.activeStoreId)
  const myId = useAuth((s) => s.userId)
  const myRole = useAuth((s) => s.memberships.find((m) => m.storeId === s.activeStoreId)?.role)
  const canManage = myRole === 'owner' || myRole === 'admin'
  const [members, setMembers] = useState<Member[] | null>(null)
  const [error, setError] = useState('')
  const [adding, setAdding] = useState(false)
  const [email, setEmail] = useState('')
  const [role, setRole] = useState<DbRole>('cashier')
  const [formErr, setFormErr] = useState('')
  const [busy, setBusy] = useState(false)

  const [reloadKey, setReloadKey] = useState(0)
  const load = useCallback(() => setReloadKey((k) => k + 1), [])
  useEffect(() => {
    if (!storeId) return
    let live = true
    dataService.members(storeId).then((m) => { if (live) { setMembers(m); setError('') } }).catch((e) => live && setError(explain(e)))
    return () => { live = false }
  }, [storeId, reloadKey])

  const roleOptions = ROLE_OPTIONS.filter((o) => myRole === 'owner' || (o.value !== 'owner' && o.value !== 'admin'))

  const add = async (e: React.FormEvent) => {
    e.preventDefault()
    if (busy || !storeId) return
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) return setFormErr('Format email tidak valid.')
    setBusy(true)
    try {
      await dataService.addMember(storeId, email, role)
      toast.success('Anggota ditambahkan.')
      setAdding(false); setEmail(''); setFormErr('')
      load()
    } catch (er) { setFormErr(er instanceof Error ? er.message : explain(er)) }
    setBusy(false)
  }

  return (
    <div className="mx-auto max-w-[1100px]">
      <PageHeader title="Karyawan" description="Anggota toko ini dan perannya. Hak akses dijaga oleh database."
        actions={canManage ? <Button className="h-10 gap-2 px-4 font-semibold" onClick={() => { setAdding(true); setFormErr('') }}><UserPlus className="size-4" aria-hidden /> Tambah Anggota</Button> : undefined} />
      <p className="mb-4 rounded-md border border-border bg-card px-4 py-3 text-sm text-muted-foreground">
        Anggota baru harus sudah punya akun NEXTPOS sebelum ditambahkan dengan email mereka. Minta administrator NEXTPOS membuatkan akunnya. Login memakai email dan kata sandi masing-masing.
      </p>
      {error && <p role="alert" className="mb-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950/50 dark:text-red-400">{error}</p>}
      <div className="surface">
        <div className="relative overflow-x-auto">
          <table className="w-full min-w-[640px] text-sm" data-testid="tabel-anggota">
            <thead><tr className="text-left text-[13px] text-muted-foreground">
              <th className="px-5 py-3 font-medium">Nama</th><th className="px-3 py-3 font-medium">Peran</th><th className="px-3 py-3 font-medium">Akses</th><th className="px-3 py-3 font-medium">Status</th>
            </tr></thead>
            <tbody className="divide-y divide-border">
              {(members ?? []).map((m) => {
                const protectedRow = myRole === 'admin' && (m.role === 'owner' || m.role === 'admin')
                const editable = canManage && !protectedRow
                return (
                  <tr key={m.id} data-testid="baris-anggota">
                    <td className="px-5 py-3 font-semibold whitespace-nowrap">{m.name || 'Tanpa nama'}{m.userId === myId && <span className="ml-2 text-xs font-normal text-muted-foreground">(Anda)</span>}</td>
                    <td className="px-3 py-3">
                      {editable ? (
                        <SimpleSelect<DbRole> ariaLabel={`Peran ${m.name}`} size="sm" value={m.role} className="h-9 min-w-32"
                          options={roleOptions.some((o) => o.value === m.role) ? roleOptions : [...ROLE_OPTIONS.filter((o) => o.value === m.role), ...roleOptions]}
                          onChange={(v) => void act(dataService.setMemberRole(m.id, v).then(() => load()), `Peran ${m.name} diubah.`)} />
                      ) : ROLE_LABEL[m.role]}
                    </td>
                    <td className="px-3 py-3 text-muted-foreground">{DESC[m.role]}</td>
                    <td className="px-3 py-3">
                      <div className="flex items-center gap-2">
                        {m.active ? <Pill tone="green">Aktif</Pill> : <Pill tone="slate">Nonaktif</Pill>}
                        {editable && <Switch checked={m.active} aria-label={`Aktifkan ${m.name}`} onCheckedChange={(v) => void act(dataService.setMemberActive(m.id, v).then(() => load()), v ? `${m.name} diaktifkan.` : `${m.name} dinonaktifkan.`)} />}
                      </div>
                    </td>
                  </tr>
                )
              })}
              {members === null && !error && <tr><td colSpan={4} className="px-5 py-8 text-center text-muted-foreground" role="status">Memuat…</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
      {!canManage && <p className="mt-3 text-sm text-muted-foreground">Hanya Pemilik dan Admin yang dapat mengubah anggota. Peran Anda: {me?.role}.</p>}

      <Dialog open={adding} onOpenChange={setAdding}>
        <DialogContent className="sm:max-w-md">
          <form onSubmit={add} noValidate className="flex flex-col gap-4">
            <DialogHeader><DialogTitle>Tambah Anggota</DialogTitle><DialogDescription>Masukkan email akun NEXTPOS orang tersebut.</DialogDescription></DialogHeader>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="mb-email">Email</Label>
              <Input id="mb-email" type="email" autoFocus value={email} onChange={(e) => { setEmail(e.target.value); setFormErr('') }} aria-invalid={!!formErr} aria-describedby={formErr ? 'mb-err' : undefined} className="h-10" />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="mb-role">Peran</Label>
              <SimpleSelect<DbRole> id="mb-role" value={role} onChange={setRole} options={roleOptions} className="h-10 w-full" />
              <p className="text-xs text-muted-foreground">{DESC[role]}</p>
            </div>
            {formErr && <p id="mb-err" role="alert" className="text-xs text-red-700 dark:text-red-400">{formErr}</p>}
            <DialogFooter>
              <Button type="button" variant="outline" className="h-10" onClick={() => setAdding(false)}>Batal</Button>
              <Button type="submit" className="h-10 px-5 font-semibold" disabled={busy}>Tambah</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  )
}
