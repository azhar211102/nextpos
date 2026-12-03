import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { adminClient, sql } from './admin'

export const USERS_FILE = join(tmpdir(), 'nextpos-e2e-users.json')

export default async function globalSetup() {
  // Penjaga: project harus bersih dari pengguna non-uji agar pembersihan di akhir aman.
  const guard = JSON.parse(await sql(`select count(*) filter (where email like 'nextpos.e2e.%')::int as uji, count(*)::int as semua from auth.users`))[0]
  if (guard.semua !== guard.uji) throw new Error(`Project berisi ${guard.semua - guard.uji} pengguna non-uji; uji E2E dibatalkan agar tidak menyentuh data nyata.`)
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
