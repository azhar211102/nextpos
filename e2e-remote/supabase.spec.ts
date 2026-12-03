// E2E terhadap Supabase ASLI: auth, peran, produk/foto, stok, checkout, refund, laporan, dan isolasi organisasi.
// Dijalankan berurutan; setiap tahap bergantung pada data tahap sebelumnya.
import { expect, test, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'

type U = { email: string; password: string; id: string }
const users = () => JSON.parse(readFileSync(process.env.E2E_USERS_FILE!, 'utf8')) as Record<'owner' | 'cashier' | 'manager' | 'other', U>
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

test.use({ timezoneId: 'Asia/Jakarta', locale: 'id-ID' })
test.describe.configure({ mode: 'serial' })

async function login(page: Page, u: U) {
  await page.goto('/')
  await page.getByLabel('Email').fill(u.email)
  await page.getByLabel('Kata sandi').fill(u.password)
  await page.getByRole('button', { name: 'Masuk', exact: true }).click()
  // tunggu sesi + data selesai dimuat sebelum berpindah halaman
  await expect(page.getByRole('button', { name: 'Keluar' }).first()).toBeVisible({ timeout: 25000 })
}
async function logout(page: Page) {
  await page.getByRole('button', { name: 'Keluar' }).click()
  await expect(page.getByText('Masuk ke NEXTPOS')).toBeVisible()
}
const nav = (page: Page) => page.getByRole('navigation', { name: 'Navigasi utama' })
const tambah = async (page: Page, nama: string, kali = 1) => {
  for (let i = 0; i < kali; i++) await page.getByRole('button', { name: `Tambah ${nama} ke keranjang` }).click()
}

test('akses: halaman terlindungi memaksa masuk; kredensial salah ditolak', async ({ page }) => {
  await page.goto('/produk')
  await expect(page.getByText('Masuk ke NEXTPOS')).toBeVisible()
  await page.getByLabel('Email').fill(users().owner.email)
  await page.getByLabel('Kata sandi').fill('salah-salah-123')
  await page.getByRole('button', { name: 'Masuk', exact: true }).click()
  await expect(page.getByText('Email atau kata sandi salah.')).toBeVisible()
  // pendaftaran mandiri ditutup: akun dibuat administrator
  await expect(page.getByRole('button', { name: 'Daftar', exact: true })).toHaveCount(0)
  await expect(page.getByText('Hubungi administrator NEXTPOS')).toBeVisible()
})

test('pemilik: onboarding membuat toko berisi produk contoh; sesi bertahan setelah refresh', async ({ page }) => {
  await login(page, users().owner)
  await expect(page.getByText('Siapkan usaha Anda')).toBeVisible()
  await page.getByRole('button', { name: 'Buat Toko' }).click()
  await expect(page.getByText('Nama usaha wajib diisi.')).toBeVisible()
  await expect(page.getByRole('radio', { name: /Toko.*Sembako/ })).toHaveAttribute('aria-checked', 'true') // bawaan
  await page.getByLabel('Nama usaha').fill('Toko Uji')
  await page.getByLabel('Nama toko / cabang').fill('Cabang Uji')
  await page.getByLabel(/produk contoh/).check()
  await page.getByRole('button', { name: 'Buat Toko' }).click()
  await expect(page.getByRole('heading', { name: 'Ringkasan', level: 1 })).toBeVisible({ timeout: 20000 })
  await page.goto('/kasir')
  await expect(page.getByTestId('produk-kartu')).toHaveCount(10)
  await page.reload()
  await expect(page.getByTestId('produk-kartu')).toHaveCount(10) // sesi + data bertahan
  expect(await page.evaluate(() => localStorage.getItem('nextpos:v1') ?? '')).not.toContain('Indomie') // data bukan di LocalStorage
})

test('pemilik: menambah kasir dan manajer lewat halaman Karyawan', async ({ page }) => {
  await login(page, users().owner)
  await page.goto('/karyawan')
  await page.getByRole('button', { name: 'Tambah Anggota' }).click()
  await page.getByLabel('Email').fill('tidak.ada.akun@gmail.com')
  await page.getByRole('button', { name: 'Tambah', exact: true }).click()
  await expect(page.getByText('belum punya akun')).toBeVisible()
  await page.getByLabel('Email').fill(users().cashier.email)
  await page.getByRole('button', { name: 'Tambah', exact: true }).click()
  await expect(page.getByTestId('baris-anggota').filter({ hasText: 'Uji cashier' })).toContainText('Kasir')
  await page.getByRole('button', { name: 'Tambah Anggota' }).click()
  await page.getByLabel('Email').fill(users().manager.email)
  await page.locator('#mb-role').click()
  await page.getByRole('option', { name: 'Manajer' }).click()
  await page.getByRole('button', { name: 'Tambah', exact: true }).click()
  await expect(page.getByTestId('baris-anggota').filter({ hasText: 'Uji manager' })).toContainText('Manajer')
})

test('pemilik: produk CRUD, SKU ganda ditolak, foto tersimpan di Storage', async ({ page }) => {
  await login(page, users().owner)
  await page.goto('/produk')
  const isi = async (sku: string) => {
    await page.getByRole('button', { name: 'Tambah Produk' }).click()
    const d = page.getByRole('dialog')
    await d.getByLabel('Nama Produk').fill('Kerupuk Uji')
    await d.getByLabel('SKU', { exact: true }).fill(sku)
    await d.getByLabel('Harga Jual (Rp)').fill('2500')
    await d.getByLabel('Harga Modal (Rp)').fill('1500')
    await d.getByLabel('Jumlah Stok').fill('20')
    await d.getByRole('button', { name: 'Simpan' }).click()
  }
  await isi('DEMO-001') // sudah dipakai produk contoh
  await expect(page.getByText('SKU sudah dipakai produk lain.')).toBeVisible()
  await page.keyboard.press('Escape')
  await isi('UJI-001')
  await expect(page.getByText('Kerupuk Uji berhasil ditambahkan.')).toBeVisible()
  await page.getByLabel('Cari produk').fill('Kerupuk Uji')
  await expect(page.getByTestId('baris-produk')).toHaveCount(1)
  // ubah harga + unggah foto
  await page.getByRole('button', { name: 'Ubah Kerupuk Uji' }).click()
  await page.getByRole('dialog').getByLabel('Harga Jual (Rp)').fill('3000')
  await page.locator('#f-foto').setInputFiles({ name: 'foto.png', mimeType: 'image/png', buffer: PNG })
  await page.getByRole('dialog').getByRole('button', { name: 'Simpan' }).click()
  await expect(page.getByText('Kerupuk Uji berhasil diubah.')).toBeVisible()
  await expect(page.getByTestId('baris-produk').first()).toContainText('Rp 3.000')
  const img = page.locator('img[alt="Kerupuk Uji"]').first()
  await expect(img).toBeVisible()
  expect(await img.getAttribute('src')).toContain('/storage/v1/object/sign/product-images/')
  // foto tampil di katalog kasir
  await page.goto('/kasir')
  await page.getByLabel('Cari produk').fill('Kerupuk Uji')
  await expect(page.locator('img[alt="Kerupuk Uji"]').first()).toBeVisible()
  // hapus produk tanpa riwayat
  await page.goto('/produk')
  await page.getByLabel('Cari produk').fill('Kerupuk Uji')
  await page.getByRole('button', { name: 'Hapus Kerupuk Uji' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Hapus' }).click()
  await expect(page.getByText('Kerupuk Uji dihapus.')).toBeVisible()
  await expect(page.getByText('Tidak ada produk yang cocok')).toBeVisible()
})

test('pemilik: stok masuk tercatat di riwayat dan ada di database setelah muat ulang', async ({ page }) => {
  await login(page, users().owner)
  await page.goto('/inventaris')
  await page.getByLabel('Cari inventaris').fill('Aqua')
  await page.getByRole('button', { name: 'Sesuaikan stok Aqua 600ml' }).click()
  await page.getByRole('radio', { name: 'Stok Masuk' }).click()
  await page.getByLabel('Jumlah', { exact: true }).fill('10')
  await page.getByLabel('Catatan').fill('Barang datang')
  await page.getByRole('button', { name: 'Simpan' }).click()
  await expect(page.getByTestId('baris-inventaris').first()).toContainText('108')
  await page.reload()
  await page.getByLabel('Cari inventaris').fill('Aqua')
  await expect(page.getByTestId('baris-inventaris').first()).toContainText('108')
  await page.getByRole('tab', { name: 'Riwayat Perubahan' }).click()
  await expect(page.getByTestId('baris-riwayat-stok').first()).toContainText('Stok Masuk')
  await expect(page.getByTestId('baris-riwayat-stok').first()).toContainText('Barang datang')
})

test('pemilik: pelanggan, promosi, dan pengaturan toko tersimpan di database', async ({ page }) => {
  await login(page, users().owner)
  await page.goto('/pelanggan')
  await page.getByRole('button', { name: 'Tambah Pelanggan' }).click()
  await page.getByLabel('Nama', { exact: true }).fill('Bu Uji')
  await page.getByLabel('Nomor Telepon').fill('0812-0000-1111')
  await page.getByRole('button', { name: 'Simpan' }).click()
  await expect(page.getByText('Bu Uji berhasil ditambahkan.')).toBeVisible()

  await page.goto('/promosi')
  await page.getByRole('button', { name: 'Tambah Promo' }).click()
  await page.getByLabel('Nama Promo').fill('Promo Uji')
  await page.getByLabel('Nilai Diskon').fill('10')
  await page.getByLabel('Minimum Belanja (Rp)').fill('10000')
  await page.getByLabel('Berakhir').fill('2099-12-31')
  await page.getByRole('button', { name: 'Simpan' }).click()
  await expect(page.getByText('Promo Uji berhasil ditambahkan.')).toBeVisible()
  await expect(page.getByTestId('baris-promo').filter({ hasText: 'Promo Uji' })).toContainText('Berlaku')

  await page.goto('/pengaturan')
  await page.getByLabel('Format Nomor Transaksi').fill('TANPA-URUTAN')
  await page.getByRole('button', { name: 'Simpan' }).click()
  await expect(page.getByText(/Format harus memuat \{SEQ\}/)).toBeVisible()
  await page.getByLabel('Format Nomor Transaksi').fill('TRX-{YYMMDD}-{SEQ4}')
  await page.getByLabel('Nama Toko').fill('Toko Uji Baru')
  await page.getByLabel('Persentase Pajak (%)').fill('10')
  await page.getByRole('button', { name: 'Simpan' }).click()
  await expect(page.getByText('Pengaturan berhasil disimpan.')).toBeVisible()
  await page.reload()
  await expect(page.getByLabel('Nama Toko')).toHaveValue('Toko Uji Baru')
  await expect(page.getByLabel('Persentase Pajak (%)')).toHaveValue('10')
})

test('kasir: akses dibatasi, checkout tunai, struk, diskon dibatasi server, promo, klik ganda', async ({ page }) => {
  await login(page, users().cashier)
  await expect(page.getByRole('button', { name: 'Keluar' })).toBeVisible({ timeout: 20000 })
  for (const hilang of ['Laporan', 'Karyawan', 'Pengaturan', 'Produk', 'Promosi']) await expect(nav(page).getByRole('link', { name: hilang })).toHaveCount(0)
  await page.goto('/laporan')
  await expect(page.getByText('Akses ditolak')).toBeVisible()

  // checkout: 2x Aqua (4.000) + 1x Indomie (3.500) = 11.500 + pajak 10% = 12.650
  await page.goto('/kasir')
  await tambah(page, 'Aqua 600ml', 2)
  await tambah(page, 'Indomie Goreng')
  await expect(page.getByTestId('total')).toHaveText('Rp 12.650')
  await page.getByRole('button', { name: /^Bayar/ }).click()
  await page.getByLabel('Jumlah uang diterima').fill('5000')
  await expect(page.getByTestId('uang-kurang')).toContainText('Uang kurang')
  await page.getByLabel('Jumlah uang diterima').fill('15000')
  await expect(page.getByTestId('kembalian')).toHaveText('Rp 2.350')
  await page.getByRole('button', { name: 'Konfirmasi Pembayaran' }).click()
  await expect(page).toHaveURL(/\/struk\/TRX-/)
  const struk = page.getByTestId('struk')
  await expect(struk).toContainText('Toko Uji Baru')
  await expect(struk).toContainText('Rp 12.650')
  await expect(struk).toContainText('Uji cashier')
  const nomor = (await page.getByText(/^TRX-\d{6}-\d{4}$/).first().textContent())!.trim()
  expect(nomor).toMatch(/-0001$/)
  await page.reload() // struk dimuat dari database
  await expect(page.getByTestId('struk')).toContainText('Rp 12.650')

  // diskon manual kasir > 10% ditolak server; tidak ada transaksi
  await page.goto('/kasir')
  await tambah(page, 'Aqua 600ml', 10)
  await page.getByRole('button', { name: /Diskon & Promo/ }).click()
  await page.getByLabel('Diskon manual').fill('50')
  await page.getByRole('button', { name: 'Selesai' }).click()
  await page.getByRole('button', { name: /^Bayar/ }).click()
  await page.getByRole('button', { name: 'Uang Pas' }).click()
  await page.getByRole('button', { name: 'Konfirmasi Pembayaran' }).click()
  await expect(page.getByText('Diskon manual untuk kasir maksimal 10%.')).toBeVisible()
  await expect(page).toHaveURL(/pembayaran/)
  await page.getByRole('button', { name: 'Kembali ke Kasir' }).click()

  // promo dari database: 40.000 − 10% = 36.000 + pajak 3.600 = 39.600
  await page.getByRole('button', { name: /Diskon & Promo|Diskon manual/ }).click() // diskon 50% sebelumnya masih terpasang
  await page.getByLabel('Diskon manual').fill('')
  await page.locator('#promo-kasir').click()
  await page.getByRole('option', { name: /Promo Uji/ }).click()
  await expect(page.getByTestId('total')).toHaveText('Rp 39.600')
  await page.getByRole('button', { name: 'Selesai' }).click()
  await page.getByRole('button', { name: /^Bayar/ }).click()
  await page.getByRole('button', { name: 'Uang Pas' }).click()
  await page.getByRole('button', { name: 'Konfirmasi Pembayaran' }).click()
  await expect(page).toHaveURL(/\/struk\/TRX-/)
  await expect(page.getByTestId('struk')).toContainText('Rp 39.600')

  // klik ganda pada konfirmasi hanya membuat satu transaksi (Teh Pucuk 5.000 + 10% = 5.500)
  await page.goto('/kasir')
  await tambah(page, 'Teh Pucuk')
  await page.getByRole('button', { name: /^Bayar/ }).click()
  await page.getByRole('button', { name: 'Uang Pas' }).click()
  await page.getByRole('button', { name: 'Konfirmasi Pembayaran' }).dblclick()
  await expect(page).toHaveURL(/\/struk\/TRX-/)

  // kasir tidak punya tombol refund
  await page.goto('/transaksi')
  await expect(page.getByText(/^3 transaksi/)).toBeVisible()
  await page.getByRole('button', { name: `Lihat detail ${nomor}` }).click()
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Cetak Ulang Struk' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Refund', exact: true })).toHaveCount(0)
})

test('manajer: refund divalidasi, stok kembali, status berubah, tercatat di riwayat stok', async ({ page }) => {
  await login(page, users().manager)
  await expect(page.getByRole('button', { name: 'Keluar' })).toBeVisible({ timeout: 20000 })
  await expect(nav(page).getByRole('link', { name: 'Laporan' })).toBeVisible()
  await expect(nav(page).getByRole('link', { name: 'Karyawan' })).toHaveCount(0)
  await page.goto('/produk')
  await page.getByLabel('Cari produk').fill('Aqua')
  await expect(page.getByTestId('baris-produk').first()).toContainText('96') // 108 − 2 − 10

  await page.goto('/transaksi')
  await expect(page.getByText(/^3 transaksi/)).toBeVisible()
  const baris = page.getByTestId('baris-transaksi').filter({ hasText: 'Rp 12.650' })
  await baris.getByRole('button', { name: /Lihat detail/ }).click()
  await page.getByRole('button', { name: 'Refund', exact: true }).click()
  await page.getByRole('button', { name: 'Konfirmasi Refund' }).click()
  await expect(page.getByText('Alasan wajib diisi.')).toBeVisible()
  await page.getByLabel('Alasan refund').fill('Barang rusak')
  await page.getByRole('button', { name: 'Konfirmasi Refund' }).click()
  await expect(page.getByText(/di-refund|Dikembalikan/).first()).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('baris-transaksi').filter({ hasText: 'Rp 12.650' })).toContainText('Dikembalikan')

  await page.goto('/produk')
  await page.getByLabel('Cari produk').fill('Aqua')
  await expect(page.getByTestId('baris-produk').first()).toContainText('98') // 96 + 2 kembali
  await page.goto('/inventaris')
  await page.getByRole('tab', { name: 'Riwayat Perubahan' }).click()
  await expect(page.getByTestId('baris-riwayat-stok').first()).toContainText('Pengembalian')
})

test('pemilik: laporan dan ringkasan memakai data database (refund tidak dihitung sebagai penjualan)', async ({ page }) => {
  await login(page, users().owner)
  await page.goto('/laporan')
  await page.getByRole('button', { name: 'Hari Ini' }).click()
  // penjualan = 39.600 + 5.500; transaksi yang di-refund (12.650) tidak dihitung
  await expect(page.getByTestId('kpi-0')).toHaveText('Rp 45.100')
  await expect(page.getByTestId('kpi-1')).toHaveText('2')
  await expect(page.getByTestId('refund-total')).toHaveText('- Rp 12.650')
  await expect(page.getByText('Tunai').first()).toBeVisible()
  await page.getByRole('combobox', { name: 'Filter produk' }).click()
  await page.getByRole('option', { name: 'Teh Pucuk' }).click()
  await expect(page.getByTestId('kpi-0')).toHaveText('Rp 5.000') // nilai item tanpa pajak
  await expect(page.getByTestId('tabel-terlaris')).toContainText('Teh Pucuk')

  await page.goto('/')
  await expect(page.getByRole('region', { name: 'Ringkasan angka' })).toHaveAttribute('aria-busy', 'false', { timeout: 20000 })
  await expect(page.getByText('Total Penjualan Hari Ini').locator('xpath=following-sibling::p[1]')).toHaveText('Rp 45.100')

  // produk yang sudah punya riwayat tidak bisa dihapus
  await page.goto('/produk')
  await page.getByLabel('Cari produk').fill('Aqua')
  await page.getByRole('button', { name: 'Hapus Aqua 600ml' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Hapus' }).click()
  await expect(page.getByText(/masih dipakai/)).toBeVisible()
  await expect(page.getByTestId('baris-produk').first()).toContainText('Aqua 600ml')
})

test('isolasi: pengguna organisasi lain tidak melihat data toko ini', async ({ page }) => {
  await login(page, users().other)
  await expect(page.getByText('Siapkan usaha Anda')).toBeVisible()
  await page.getByRole('radio', { name: /Kafe/ }).click()
  await expect(page.getByRole('radio', { name: /Kafe/ })).toHaveAttribute('aria-checked', 'true')
  await page.getByLabel('Nama usaha').fill('Usaha Lain')
  await page.getByLabel('Nama outlet / cabang').fill('Toko Lain')
  await page.getByRole('button', { name: 'Buat Toko' }).click()
  await expect(page.getByRole('heading', { name: 'Ringkasan', level: 1 })).toBeVisible({ timeout: 20000 })
  await expect(page.getByText('Kafe', { exact: true }).first()).toBeVisible() // jenis usaha dari onboarding tersimpan
  await page.goto('/pengaturan')
  await expect(page.getByLabel('Biaya Layanan (%)')).toHaveValue('5') // kafe mulai dengan layanan 5%
  await page.goto('/produk')
  await expect(page.getByText('Belum ada produk')).toBeVisible()
  await page.goto('/transaksi')
  await expect(page.getByText('Belum ada transaksi')).toBeVisible()
  await page.goto('/karyawan')
  await expect(page.getByTestId('baris-anggota')).toHaveCount(1) // hanya dirinya
  await page.goto('/kasir')
  await expect(page.getByTestId('produk-kartu')).toHaveCount(0)
  await logout(page)
  await page.goto('/produk')
  await expect(page.getByText('Masuk ke NEXTPOS')).toBeVisible()
})

test('pemilik: ganti jenis usaha di Pengaturan mengubah biaya layanan di kasir dan bertahan setelah muat ulang', async ({ page }) => {
  await login(page, users().owner)
  await page.goto('/pengaturan')
  await expect(page.getByLabel('Biaya Layanan (%)')).toHaveCount(0) // toko: tanpa layanan
  await page.getByRole('radio', { name: /Kafe/ }).click()
  await page.getByRole('button', { name: 'Ganti Jenis Usaha' }).click()
  await expect(page.getByText('Jenis usaha: Kafe.')).toBeVisible()
  await expect(page.getByLabel('Biaya Layanan (%)')).toHaveValue('5')
  await page.goto('/kasir')
  await tambah(page, 'Aqua 600ml')
  await expect(page.getByTestId('layanan')).toBeVisible() // layanan 5% tampil di keranjang
  await page.reload()
  await expect(page.getByTestId('produk-kartu').first()).toBeVisible()
  await page.goto('/pengaturan')
  await expect(page.getByRole('radio', { name: /Kafe/ })).toHaveAttribute('aria-checked', 'true') // tersimpan di database
  // kembali ke toko: layanan hilang
  await page.getByRole('radio', { name: /Toko.*Sembako/ }).click()
  await page.getByRole('button', { name: 'Ganti Jenis Usaha' }).click()
  await expect(page.getByLabel('Biaya Layanan (%)')).toHaveCount(0)
  await page.goto('/kasir')
  await tambah(page, 'Aqua 600ml')
  await expect(page.getByTestId('layanan')).toHaveCount(0)
})

async function pilih(page: Page, trigger: string | RegExp, option: string | RegExp) {
  await page.getByRole('combobox', { name: trigger }).click()
  await page.getByRole('option', { name: option }).click()
}
const tambahMeja = async (page: Page, nama: string) => {
  await page.getByRole('button', { name: 'Tambah Meja' }).click()
  await page.getByLabel('Nama meja').fill(nama)
  await page.getByRole('button', { name: 'Simpan' }).click()
}

test('pemilik: kafe — meja, pesanan ke dapur, bayar lewat pesanan; kasir hanya melihat meja', async ({ page }) => {
  await login(page, users().owner)
  await page.goto('/pengaturan')
  await page.getByRole('radio', { name: /Kafe/ }).click()
  await page.getByRole('button', { name: 'Ganti Jenis Usaha' }).click()
  await expect(page.getByText('Jenis usaha: Kafe.')).toBeVisible()

  // meja
  await page.goto('/meja')
  await expect(page.getByText('Belum ada meja')).toBeVisible()
  await tambahMeja(page, 'Meja 1')
  await expect(page.getByText('Meja ditambahkan.')).toBeVisible()
  await tambahMeja(page, 'Meja 2')
  await expect(page.getByTestId('meja')).toHaveCount(2)
  await tambahMeja(page, ' meja 1 ')
  await expect(page.getByText('Nama meja sudah dipakai.')).toBeVisible() // ditolak database
  await page.getByRole('button', { name: 'Batal' }).click()

  // simpan pesanan: wajib meja untuk makan di tempat; dikirim ke dapur
  await page.goto('/kasir')
  await tambah(page, 'Aqua 600ml', 2)
  await page.getByRole('button', { name: 'Simpan Pesanan' }).click()
  await expect(page.getByText('Pilih meja untuk pesanan makan di tempat.')).toBeVisible()
  await pilih(page, 'Meja', 'Meja 1')
  await page.getByRole('button', { name: 'Simpan Pesanan' }).click()
  await expect(page.getByText(/Pesanan P-\d{3} disimpan dan dikirim ke dapur\./)).toBeVisible()
  await expect(page.getByText('Belum ada item')).toBeVisible()

  // meja terisi tidak bisa dipakai pesanan lain
  await tambah(page, 'Aqua 600ml')
  await pilih(page, 'Meja', /Meja 1 \(terisi\)/)
  await page.getByRole('button', { name: 'Simpan Pesanan' }).click()
  await expect(page.getByText(/Meja itu sedang dipakai pesanan P-\d{3}/)).toBeVisible() // ditegakkan database
  await page.getByRole('button', { name: 'Kosongkan', exact: true }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Kosongkan' }).click()

  await page.goto('/meja')
  await expect(page.locator('[data-testid="meja"][data-status="terisi"]')).toHaveCount(1)

  // dapur: status tersimpan di database dan bertahan setelah muat ulang
  await page.goto('/dapur')
  const tiket = page.getByTestId('tiket-dapur')
  await expect(tiket).toContainText('2× Aqua 600ml')
  const tersimpan = page.waitForResponse((r) => r.url().includes('/rpc/set_order_status') && r.ok()) // UI memperbarui seketika; tunggu database sebelum muat ulang
  await tiket.getByRole('button', { name: 'Mulai Masak' }).click()
  await expect(page.getByRole('region', { name: 'Kolom Diproses' }).getByTestId('tiket-dapur')).toHaveCount(1)
  await tersimpan
  await page.reload()
  await expect(page.getByRole('region', { name: 'Kolom Diproses' }).getByTestId('tiket-dapur')).toHaveCount(1)

  // bayar lewat pesanan: struk memuat tipe, meja, layanan; sekali klik walau diklik dua kali
  await page.goto('/pesanan')
  await expect(page.getByTestId('baris-pesanan')).toHaveCount(1)
  await page.getByRole('button', { name: /Buka pesanan P-/ }).click()
  await expect(page.getByTestId('cart-line')).toHaveCount(1)
  await page.getByRole('button', { name: /^Bayar/ }).click()
  await page.getByRole('button', { name: 'Uang Pas' }).click()
  await page.getByRole('button', { name: 'Konfirmasi Pembayaran' }).dblclick()
  const struk = page.getByTestId('struk')
  await expect(struk).toContainText('Makan di Tempat')
  await expect(struk).toContainText('Meja 1')
  await expect(struk).toContainText('Layanan (5%)')

  // meja kembali kosong, dapur kosong, tepat satu transaksi baru bernomor pesanan
  await page.goto('/meja')
  await expect(page.locator('[data-testid="meja"][data-status="terisi"]')).toHaveCount(0)
  await page.goto('/dapur')
  await expect(page.getByText('Tidak ada pesanan di dapur')).toBeVisible()
  await page.goto('/pesanan')
  await expect(page.getByText('Tidak ada pesanan terbuka')).toBeVisible()

  // kasir: bisa melihat meja tetapi tidak mengelolanya
  await page.goto('/pengaturan')
  await logout(page)
  await login(page, users().cashier)
  await page.goto('/meja')
  await expect(page.getByTestId('meja')).toHaveCount(2)
  await expect(page.getByRole('button', { name: 'Tambah Meja' })).toHaveCount(0)
  await logout(page)

  // kembalikan ke toko agar uji lain tidak terpengaruh
  await login(page, users().owner)
  await page.goto('/pengaturan')
  await page.getByRole('radio', { name: /Toko.*Sembako/ }).click()
  await page.getByRole('button', { name: 'Ganti Jenis Usaha' }).click()
  await expect(page.getByText('Jenis usaha: Toko / Sembako.')).toBeVisible()
})
