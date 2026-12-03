import { useState } from 'react'
import { Coffee, LoaderCircle, Store, Utensils } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { BusinessType } from '@/types'
import { Logo } from '@/components/Logo'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { ALLOW_SIGNUP } from '@/lib/supabase'
import { useAuth } from '@/store/useAuth'

const TYPES = [
  { id: 'toko', label: 'Toko / Sembako', hint: 'Barcode, stok barang', Icon: Store },
  { id: 'kafe', label: 'Kafe', hint: 'Menu, biaya layanan', Icon: Coffee },
  { id: 'resto', label: 'Restoran', hint: 'Menu, biaya layanan', Icon: Utensils },
] as const satisfies readonly { id: BusinessType; label: string; hint: string; Icon: unknown }[]
const PLACEHOLDER: Record<BusinessType, { org: string; store: string }> = {
  toko: { org: 'mis. Toko Makmur Jaya', store: 'mis. Cabang Utama' },
  kafe: { org: 'mis. Kopi Senja', store: 'mis. Outlet Braga' },
  resto: { org: 'mis. Rumah Makan Selera', store: 'mis. Outlet Pusat' },
}

function Shell({ title, subtitle, children }: { title: string; subtitle?: string; children: React.ReactNode }) {
  return (
    <div className="grid min-h-dvh place-items-center bg-background px-4 py-10">
      <div className="w-full max-w-[400px]">
        <div className="mx-auto mb-6 w-52"><Logo /></div>
        <div className="surface p-6">
          <h1 className="text-xl font-bold">{title}</h1>
          {subtitle && <p className="mt-1 text-sm text-muted-foreground">{subtitle}</p>}
          <div className="mt-5">{children}</div>
        </div>
      </div>
    </div>
  )
}

function Field({ id, label, error, ...props }: { id: string; label: string; error?: string } & React.ComponentProps<typeof Input>) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} className="h-10" aria-invalid={!!error} aria-describedby={error ? `${id}-err` : undefined} {...props} />
      {error && <p id={`${id}-err`} role="alert" className="text-xs text-red-700 dark:text-red-400">{error}</p>}
    </div>
  )
}

export function LoadingScreen({ text = 'Memuat…' }: { text?: string }) {
  return (
    <div className="grid min-h-dvh place-items-center bg-background" role="status">
      <div className="flex items-center gap-3 text-sm text-muted-foreground"><LoaderCircle className="size-5 animate-spin" aria-hidden />{text}</div>
    </div>
  )
}

export function ErrorScreen() {
  const { error, retry, signOut } = useAuth()
  return (
    <Shell title="Gagal memuat data" subtitle={error || 'Terjadi kesalahan.'}>
      <div className="flex gap-2">
        <Button className="h-10 font-semibold" onClick={() => void retry()}>Coba Lagi</Button>
        <Button variant="outline" className="h-10" onClick={() => void signOut()}>Keluar</Button>
      </div>
    </Shell>
  )
}

export function ConfigMissingScreen() {
  return (
    <Shell title="Supabase belum dikonfigurasi" subtitle="Isi VITE_SUPABASE_URL dan VITE_SUPABASE_PUBLISHABLE_KEY (lihat .env.example), lalu jalankan ulang aplikasi." children={null} />
  )
}

/** Masuk atau daftar akun. */
export function LoginPage() {
  const { signIn, signUp } = useAuth()
  const [mode, setMode] = useState<'masuk' | 'daftar'>('masuk')
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [formError, setFormError] = useState('')
  const [info, setInfo] = useState('')
  const [busy, setBusy] = useState(false)

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (busy) return
    const er: Record<string, string> = {}
    if (mode === 'daftar' && !name.trim()) er.name = 'Nama lengkap wajib diisi.'
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) er.email = 'Format email tidak valid.'
    if (password.length < 8) er.password = 'Kata sandi minimal 8 karakter.'
    setErrors(er); setFormError(''); setInfo('')
    if (Object.keys(er).length) return
    setBusy(true)
    if (mode === 'masuk') {
      const err = await signIn(email, password)
      if (err) setFormError(err)
    } else {
      const r = await signUp(email, password, name)
      if (r.error) setFormError(r.error)
      else if (r.needsConfirm) { setInfo('Akun dibuat. Kami mengirim email konfirmasi; buka tautannya lalu masuk.'); setMode('masuk'); setPassword('') }
    }
    setBusy(false)
  }

  return (
    <Shell title={mode === 'masuk' ? 'Masuk ke NEXTPOS' : 'Daftar akun NEXTPOS'} subtitle={mode === 'masuk' ? (ALLOW_SIGNUP ? 'Gunakan akun yang diberikan pemilik toko atau akun Anda sendiri.' : 'Gunakan akun yang dibuatkan untuk Anda oleh administrator.') : 'Buat akun lalu daftarkan toko Anda.'}>
      <form onSubmit={submit} noValidate className="flex flex-col gap-4">
        {mode === 'daftar' && <Field id="lg-name" label="Nama lengkap" autoComplete="name" value={name} error={errors.name} onChange={(e) => setName(e.target.value)} />}
        <Field id="lg-email" label="Email" type="email" autoComplete="email" value={email} error={errors.email} onChange={(e) => setEmail(e.target.value)} />
        <Field id="lg-password" label="Kata sandi" type="password" autoComplete={mode === 'masuk' ? 'current-password' : 'new-password'} value={password} error={errors.password} onChange={(e) => setPassword(e.target.value)} />
        {formError && <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950/50 dark:text-red-400">{formError}</p>}
        {info && <p role="status" className="rounded-md bg-green-50 px-3 py-2 text-sm text-green-800 dark:bg-green-950/50 dark:text-green-300">{info}</p>}
        <Button type="submit" className="h-11 font-semibold" disabled={busy}>{busy ? 'Memproses…' : mode === 'masuk' ? 'Masuk' : 'Daftar'}</Button>
      </form>
      {ALLOW_SIGNUP ? (
        <p className="mt-4 text-center text-sm text-muted-foreground">
          {mode === 'masuk' ? 'Belum punya akun?' : 'Sudah punya akun?'}{' '}
          <button type="button" className="font-semibold text-sky underline-offset-2 hover:underline" onClick={() => { setMode(mode === 'masuk' ? 'daftar' : 'masuk'); setFormError(''); setInfo(''); setErrors({}) }}>
            {mode === 'masuk' ? 'Daftar' : 'Masuk'}
          </button>
        </p>
      ) : (
        <p className="mt-4 text-center text-sm text-muted-foreground">Belum punya akun? Hubungi administrator NEXTPOS untuk dibuatkan akun.</p>
      )}
    </Shell>
  )
}

/** Pengguna baru yang belum punya toko. */
export function OnboardingPage() {
  const { createStore, signOut, userName } = useAuth()
  const [type, setType] = useState<BusinessType>('toko')
  const [org, setOrg] = useState('')
  const [store, setStore] = useState('')
  const [demo, setDemo] = useState(false)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [formError, setFormError] = useState('')
  const [busy, setBusy] = useState(false)

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (busy) return
    const er: Record<string, string> = {}
    if (!org.trim()) er.org = 'Nama usaha wajib diisi.'
    if (!store.trim()) er.store = 'Nama toko wajib diisi.'
    setErrors(er); setFormError('')
    if (Object.keys(er).length) return
    setBusy(true)
    const err = await createStore(org, store, type, demo)
    if (err) setFormError(err)
    setBusy(false)
  }

  return (
    <Shell title="Siapkan usaha Anda" subtitle={`Halo${userName ? `, ${userName}` : ''}. Anda akan menjadi Pemilik dan bisa menambahkan kasir nanti.`}>
      <form onSubmit={submit} noValidate className="flex flex-col gap-4">
        <div role="radiogroup" aria-label="Jenis usaha" className="flex flex-col gap-2">
          <span className="text-sm font-medium">Jenis usaha</span>
          <div className="grid grid-cols-3 gap-2">
            {TYPES.map(({ id, label, hint, Icon }) => (
              <button key={id} type="button" role="radio" aria-checked={type === id} onClick={() => setType(id)}
                className={cn('press flex flex-col items-start gap-1.5 rounded-lg border p-3 text-left', type === id ? 'border-primary bg-accent ring-1 ring-primary' : 'border-border hover:bg-secondary')}>
                <Icon className={cn('size-5', type === id ? 'text-sky' : 'text-muted-foreground')} aria-hidden />
                <span className="text-[13px] font-semibold leading-tight">{label}</span>
                <span className="text-[11px] leading-snug text-muted-foreground">{hint}</span>
              </button>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">Bisa diubah nanti di Pengaturan.</p>
        </div>
        <Field id="ob-org" label="Nama usaha" placeholder={PLACEHOLDER[type].org} value={org} error={errors.org} onChange={(e) => setOrg(e.target.value)} />
        <Field id="ob-store" label={type === 'toko' ? 'Nama toko / cabang' : 'Nama outlet / cabang'} placeholder={PLACEHOLDER[type].store} value={store} error={errors.store} onChange={(e) => setStore(e.target.value)} />
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-0.5 size-4" checked={demo} onChange={(e) => setDemo(e.target.checked)} />
          <span>Isi dengan 10 produk contoh {type === 'toko' ? 'sembako dan kebutuhan harian' : type === 'kafe' ? 'kopi dan camilan' : 'menu makanan dan minuman'} agar bisa langsung mencoba kasir. Bisa dihapus kapan saja.</span>
        </label>
        {formError && <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950/50 dark:text-red-400">{formError}</p>}
        <Button type="submit" className="h-11 font-semibold" disabled={busy}>{busy ? 'Membuat toko…' : 'Buat Toko'}</Button>
        <button type="button" className="text-sm text-muted-foreground hover:underline" onClick={() => void signOut()}>Keluar</button>
      </form>
    </Shell>
  )
}
