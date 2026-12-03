# NEXTPOS — Sistem Kasir & Penjualan

Aplikasi kasir (POS) dan back-office untuk **toko/sembako, kafe, dan restoran**, seluruh antarmuka berbahasa Indonesia. Berjalan dalam dua mode:

- **Mode Supabase** (produksi): login, data multi-toko, stok, transaksi, dan laporan disimpan di Supabase (Auth + Postgres + RLS + Storage). Aktif bila `VITE_SUPABASE_URL` dan `VITE_SUPABASE_PUBLISHABLE_KEY` terisi.
- **Mode demo**: tanpa variabel itu, aplikasi berjalan sepenuhnya di browser (LocalStorage) dengan data contoh.

## Menjalankan

```bash
npm install
npm run dev        # http://localhost:5173
npm run build      # tsc -b && vite build
npm run lint
npx playwright install chromium   # sekali saja
npm test           # 77 uji E2E + aksesibilitas, mode demo (terang dan gelap)
npm run test:db    # 33 uji skema/RLS/RPC (PGlite, tanpa jaringan)
```

### Konfigurasi Supabase

1. Salin `.env.example` ke `.env.local`, isi URL project dan **publishable key** (bukan service role).
2. Terapkan `supabase/migrations/*.sql` berurutan (atau `supabase/apply-all.sql` di SQL Editor).
3. Di Supabase → Authentication → URL Configuration, isi Site URL dan Redirect URLs (domain Vercel dan `http://localhost:5173`).
4. Di Vercel, isi env var yang sama untuk Production dan Preview.
5. **Akun dibuat administrator.** Pendaftaran mandiri dimatikan (tombol Daftar tidak tampil) sampai SMTP sendiri dipasang. Buat akun di Supabase → Authentication → Users → Add user (centang Auto Confirm User), dan matikan "Allow new users to sign up" di Authentication → Sign In / Providers. Untuk membuka pendaftaran mandiri: aktifkan toggle itu, pasang SMTP, dan set `VITE_ALLOW_SIGNUP=true`.

Uji terhadap project Supabase asli (butuh `SUPABASE_ACCESS_TOKEN` hanya di environment proses; data uji dihapus otomatis):
`npx playwright test -c playwright.remote.config.ts`. Detail arsitektur: [docs/BACKEND.md](./docs/BACKEND.md).

## Modul

| Menu | Isi |
|---|---|
| Ringkasan | angka penjualan harian, grafik per jam, produk terlaris, stok perlu perhatian |
| Kasir (POS) | tab Favorit/Katalog/Nominal Bebas, cari/scan barcode, pelanggan, tipe pesanan & meja, catatan item, diskon & promo, layanan, pajak, **Simpan Pesanan**, **Cetak Tagihan** |
| Pembayaran | Tunai (uang cepat, kembalian), Kartu dan QRIS (simulasi), struk 80 mm |
| Pesanan | pesanan tersimpan (di toko: transaksi ditahan); buka lagi, tambah item, bayar, batalkan |
| Meja *(kafe/resto)* | denah per area, status kosong/terisi, kelola meja |
| Dapur *(kafe/resto)* | tiket Baru → Diproses → Siap → Disajikan, dengan catatan item |
| Produk | CRUD, foto, SKU, barcode, favorit, **kelola kategori** |
| Inventaris | Stok Masuk, Stok Keluar, Penyesuaian, riwayat |
| Transaksi | cari, filter, detail, cetak ulang, refund (simulasi) |
| Laporan | rentang tanggal, grafik, rincian, produk terlaris, per metode/kasir, CSV |
| Pelanggan | profil dan riwayat pembelian |
| Promosi | diskon, minimum belanja, periode berlaku |
| Karyawan | akun, PIN, peran, hak akses |
| **Absensi** | absen masuk/pulang dengan PIN, siapa yang bertugas, riwayat, rekap (hadir, jam, terlambat, tidak hadir), koreksi manual, CSV |
| Pengaturan | **jenis usaha** (tombol mode terang/gelap ada di bilah atas), toko, pajak, biaya layanan, jam kerja, struk, data |

PIN contoh: Pemilik 1234 · Kasir 1111 · Manajer 2222 · Staf Gudang 3333.

## Struktur

```
src/
  components/   Cart, Receipt, ProductForm, CategoryManager, SwitchEmployee, ProductArt, common, layout/AppShell, ui/ (shadcn)
  pages/        Dashboard, Pos, Payment, ReceiptPage, Orders, Tables, Kitchen, Products, Inventory, Transactions,
                Reports, Customers, Promotions, Employees, Attendance, SettingsPage
  store/        useStore.ts  (Zustand + persist ke LocalStorage, migrasi versi)
  lib/          calc, attendance, format (id-ID), ids, promo, pin, csv, seed, stats, storage, images
  hooks/        useMoney, useCartTotals, useData, useMediaQuery
e2e/            Playwright: nextpos, redesign, fnb, a11y
```

## Keterbatasan (penting)

**Mode Supabase**

- **Jenis usaha** (Toko / Sembako, Kafe, Restoran) dipilih saat onboarding dan bisa diganti pemilik/admin di Pengaturan. Kafe/restoran mendapat biaya layanan (bawaan 5%, dihitung server saat checkout) dan produk contoh yang sesuai; toko selalu tanpa layanan.
- **Meja, pesanan tersimpan, dan layar dapur** tersedia di Supabase untuk Kafe/Restoran (di Toko, "Simpan Pesanan" menahan transaksi). Stok baru terpotong saat pembayaran. Layar dapur dan denah meja tersinkron antarperangkat lewat Supabase Realtime, dengan polling sebagai cadangan.
- Fitur yang belum punya tabel (absensi, nominal bebas) **disembunyikan**; hanya tersedia di mode demo. Catatan item hanya tampil di tiket dapur, bukan di struk.
- Undangan anggota lewat email membutuhkan Edge Function; saat ini anggota harus sudah punya akun (dibuat administrator), lalu ditambahkan berdasarkan email.
- Konkurensi sungguhan (banyak kasir bersamaan) dijaga kunci baris dan advisory lock di RPC `checkout`, tetapi belum diuji beban.
- Daftar transaksi memuat 300 terbaru; refund di UI hanya penuh (RPC mendukung parsial). Pembayaran kartu/QRIS tetap pencatatan manual, bukan gateway.

**Mode demo**

- Data **hanya** ada di browser dan perangkat ini; tidak tersinkron, tidak ada server/database.
- **Absensi** memakai jam perangkat dan PIN. Tidak ada foto, lokasi, atau verifikasi biometrik, dan perangkat yang jamnya diubah akan mencatat jam yang salah. Cocok untuk satu terminal bersama di toko, bukan sebagai bukti kehadiran yang tahan manipulasi.
- **PIN dan hak akses bukan keamanan sungguhan** (hash PIN ada di LocalStorage).
- **Dapur dan meja hanya bekerja di perangkat yang sama.** Tidak ada layar dapur terpisah di perangkat lain, karena tidak ada server untuk menyinkronkan pesanan antarperangkat. Layar Dapur dibuka di tab/perangkat yang sama dengan kasir.
- Stok dipotong saat **pembayaran**, bukan saat pesanan disimpan, sehingga pesanan terbuka tidak mencadangkan stok.
- Tidak ada: split bill, gabung/pindah meja, modifier berharga (hanya catatan teks), integrasi GoFood/GrabFood, printer ESC/POS atau laci kas, pesanan antar dengan alamat/ongkir.
- Pembayaran Kartu/QRIS dan refund adalah simulasi; tidak ada uang atau data kartu yang diproses.
- Riwayat penjualan 30 hari, pelanggan, karyawan, absensi, dan promo awal adalah **data contoh**; kembalikan/hapus lewat Pengaturan → Data.
- Gambar produk bawaan adalah ilustrasi SVG; unggah foto sendiri di form produk (disimpan di LocalStorage, kuota ±5 MB).
- Pajak dan biaya layanan dihitung eksklusif, dibulatkan ke rupiah penuh.

Dokumen desain: [DESIGN.md](./DESIGN.md).
