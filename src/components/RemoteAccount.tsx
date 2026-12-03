import { LogOut } from 'lucide-react'
import { SimpleSelect } from '@/components/common'
import { useActiveEmployee } from '@/store/useStore'
import { useAuth } from '@/store/useAuth'

/** Akun pengguna Supabase: peran, pilih toko (bila lebih dari satu), dan keluar. */
export function RemoteAccount({ onDone }: { onDone?: () => void }) {
  const emp = useActiveEmployee()
  const { memberships, activeStoreId, switchStore, signOut } = useAuth()
  return (
    <div className="flex flex-col gap-2">
      {memberships.length > 1 && (
        <SimpleSelect
          ariaLabel="Pilih toko"
          size="sm"
          value={activeStoreId ?? memberships[0].storeId}
          onChange={(v) => { void switchStore(v); onDone?.() }}
          options={memberships.map((m) => ({ value: m.storeId, label: m.storeName }))}
          className="h-9 w-full"
        />
      )}
      <div className="flex items-center gap-3 rounded-md p-2">
        <span className="grid size-8 place-items-center rounded-full bg-secondary text-sm font-bold text-foreground/80">{emp?.name.slice(0, 1).toUpperCase()}</span>
        <span className="min-w-0 flex-1 leading-tight">
          <span className="block truncate text-sm font-semibold text-foreground">{emp?.name}</span>
          <span className="block text-xs text-muted-foreground">{emp?.role}</span>
        </span>
        <button
          type="button"
          onClick={() => void signOut()}
          aria-label="Keluar"
          title="Keluar"
          className="press grid size-8 place-items-center rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground"
        >
          <LogOut className="size-4" aria-hidden />
        </button>
      </div>
    </div>
  )
}
