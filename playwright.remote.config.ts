import { defineConfig, devices } from '@playwright/test'

// Uji E2E terhadap Supabase ASLI (mode Supabase, tanpa NEXTPOS_DEMO). Butuh SUPABASE_ACCESS_TOKEN di environment
// untuk membuat pengguna uji terkonfirmasi dan membersihkannya. Jalankan: npm run test:remote
export default defineConfig({
  testDir: './e2e-remote',
  timeout: 90_000,
  workers: 1,
  fullyParallel: false,
  retries: 0,
  reporter: [['list']],
  globalSetup: './e2e-remote/global-setup.ts',
  globalTeardown: './e2e-remote/global-teardown.ts',
  use: { baseURL: 'http://localhost:4174', trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } }],
  webServer: { command: 'npm run build && npx vite preview --port 4174', url: 'http://localhost:4174', reuseExistingServer: false, timeout: 180_000 },
})
