import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { adminClient } from './admin'

export const USERS_FILE = join(tmpdir(), 'nextpos-e2e-users.json')

export default async function globalSetup() {
  // Uji hanya membuat dan menghapus akun/organisasi miliknya sendiri (nextpos.e2e.*); data nyata tidak disentuh (lihat global-teardown).
  const admin = await adminClient()
  const run = Date.now().toString(36)
  const users: Record<string, { email: string; password: string; id: string }> = {}
  for (const tag of ['owner', 'cashier', 'manager', 'other']) {
    const email = `nextpos.e2e.${tag}.${run}@gmail.com`
    const password = `E2e-${run}-pw!`
    const r = await admin.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name: `Uji ${tag}` } })
    if (r.error) throw new Error(`createUser ${tag}: ${r.error.message}`)
    users[tag] = { email, password, id: r.data.user.id }
  }
  writeFileSync(USERS_FILE, JSON.stringify(users))
  process.env.E2E_USERS_FILE = USERS_FILE
}
