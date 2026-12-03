// Menjalankan uji E2E mode demo (LocalStorage, tanpa Supabase): build dipaksa demo lewat NEXTPOS_DEMO=1.
import { spawnSync } from 'node:child_process'

const r = spawnSync('npx', ['playwright', 'test', ...process.argv.slice(2)], {
  stdio: 'inherit', shell: true, env: { ...process.env, NEXTPOS_DEMO: '1' },
})
process.exit(r.status ?? 1)
