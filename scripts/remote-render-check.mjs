// Pemeriksaan cepat build mode Supabase: login tampil, validasi, galat kredensial salah (tanpa membuat akun).
import { chromium } from '@playwright/test'
const base = process.argv[2] ?? 'http://localhost:4174'
const b = await chromium.launch()
const p = await b.newPage({ viewport: { width: 1280, height: 800 } })
const errs = []
p.on('console', (m) => m.type() === 'error' && errs.push(m.text()))
p.on('pageerror', (e) => errs.push(String(e)))
await p.goto(base); await p.waitForSelector('text=Masuk ke NEXTPOS', { timeout: 15000 })
console.log('login tampil: OK')
await p.getByRole('button', { name: 'Masuk', exact: true }).click()
console.log('validasi email:', await p.getByText('Format email tidak valid.').isVisible())
console.log('validasi sandi:', await p.getByText('Kata sandi minimal 8 karakter.').isVisible())
await p.getByLabel('Email').fill('tidak.ada@gmail.com'); await p.getByLabel('Kata sandi').fill('salahsalah123')
await p.getByRole('button', { name: 'Masuk', exact: true }).click()
await p.waitForSelector('[role=alert]', { timeout: 15000 })
console.log('galat kredensial:', (await p.locator('[role=alert]').first().textContent())?.trim())
console.log('pendaftaran ditutup (tanpa tombol Daftar):', (await p.getByRole('button', { name: 'Daftar', exact: true }).count()) === 0)
console.log('petunjuk hubungi administrator:', await p.getByText('Hubungi administrator NEXTPOS').isVisible())
await p.goto(`${base}/produk`)
console.log('rute terlindungi tanpa sesi → login:', await p.getByText('Masuk ke NEXTPOS').isVisible())
console.log('localStorage data operasional:', JSON.stringify(await p.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('nextpos:')))))
console.log('error console:', errs.length ? errs : 'tidak ada')
await b.close()
