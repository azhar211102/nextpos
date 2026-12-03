# NEXTPOS — Backend Supabase

Status: **skema, keamanan, dan fungsi database selesai dan teruji (24 uji, PostgreSQL lokal)**. Integrasi frontend menunggu project Supabase (lihat "Langkah berikutnya").

## Audit frontend saat ini (sebelum integrasi)

Seluruh data operasional ada di satu store Zustand `src/store/useStore.ts`, disimpan ke LocalStorage (`nextpos:v1`) dan diisi `src/lib/seed.ts`. 16 halaman membaca store itu secara sinkron.

| Fitur frontend | Sumber data sekarang | Tabel Supabase |
|---|---|---|
| Produk, kategori, foto | `products`, `categories` (foto = data URL) | `products`, `categories`, bucket `product-images` |
| Kasir / pembayaran / struk | `cart`, `checkout()` di klien (harga dan total dihitung klien) | RPC `checkout` → `transactions`, `transaction_items`, `payments` |
| Transaksi, refund | `transactions` (status ditandai di klien) | `transactions`, `refunds`, `refund_items`, RPC `refund_transaction` |
| Inventaris | `movements` | `stock_movements`, `inventory_adjustments`, RPC `adjust_stock` |
| Pelanggan | `customers` | `customers` |
| Promosi | `promotions` | `promotions`, `promotion_products` |
| Laporan, Ringkasan | dihitung di klien dari seluruh transaksi | RPC `report_summary`, `report_stock` |
| Pengaturan | `settings` | `store_settings` |
| Karyawan | `employees` + PIN (hash SHA-256 di LocalStorage) | Supabase Auth + `store_members` + `user_profiles` |
| Meja, Pesanan, Dapur, Absensi | `tables`, `orders`, `attendance` | **belum ada tabel** (di luar spesifikasi retail; lihat catatan) |

Catatan: fitur F&B (meja, dapur, pesanan tersimpan) dan absensi tidak ada di spesifikasi database. Keputusan yang perlu Anda ambil: tambahkan tabelnya pada gelombang berikutnya, atau sembunyikan fitur itu pada mode Supabase.

## Skema (supabase/migrations)

| Berkas | Isi |
|---|---|
| `…0001_schema.sql` | enum, 19 tabel, constraint, indeks, UUID, `updated_at` |
| `…0002_security.sql` | fungsi peran, **RLS di semua tabel**, hak kolom, trigger audit, stok awal, pengunci `store_id` |
| `…0003_functions.sql` | `checkout`, `refund_transaction`, `adjust_stock`, anggota, `report_summary`, `report_stock`, `create_organization`, `create_store`, `load_demo_products` |
| `…0004_storage.sql` | bucket `product-images` (2 MB) dan `store-logos` (1 MB), JPEG/PNG/WebP, policy per toko |

## Model keamanan

- Peran dibaca dari `store_members` (`store_role()`), **tidak** dari data kiriman klien. Pemilik organisasi otomatis `owner` di semua tokonya.
- Tabel transaksi, item, pembayaran, stok, refund, audit **tidak bisa ditulis klien** (hak INSERT/UPDATE/DELETE dicabut); hanya lewat fungsi `SECURITY DEFINER` dengan `search_path = ''` dan pemeriksaan otorisasi eksplisit.
- Stok tidak bisa diubah langsung (kolom `stock` tidak punya hak UPDATE).
- Kasir: baca katalog, tambah pelanggan, checkout (diskon manual dibatasi `cashier_max_discount_percent`, default 10%). Tidak bisa ubah harga, hapus, refund, atau membaca audit.
- `anon` tidak punya hak apa pun. Tidak ada policy `USING (true)`. Diverifikasi oleh uji.
- Service role key tidak dipakai di frontend. Mengundang pengguna **baru** (belum punya akun) memerlukan Edge Function dengan service role; saat ini `add_store_member` hanya untuk pengguna yang sudah terdaftar.

## Checkout (satu transaksi database)

Validasi sesi dan akses toko → kunci idempotensi → kunci baris produk (`FOR UPDATE`, berurutan) → harga aktual dari DB → produk aktif → stok cukup → promo/diskon → layanan → pajak → total → pembayaran → nomor unik per toko → simpan transaksi, item (snapshot nama/SKU/harga/modal), pembayaran → kurangi stok → buku stok → struk. Gagal di mana pun = rollback seluruhnya. Kunci idempotensi sama mengembalikan transaksi yang sama tanpa memotong stok lagi.

Pembayaran debit/kredit/QRIS adalah **simulasi** (referensi berawalan `SIM-`); tidak ada payment gateway.

## Pengujian

`npm run test:db` menjalankan migrasi asli pada PostgreSQL (PGlite) dengan stub skema `auth`/`storage`:
RLS antarorganisasi dan antartoko, hak peran, checkout (harga/total tidak bisa dimanipulasi, stok kurang, produk nonaktif, uang kurang), idempotensi, promo dan diskon, refund parsial/penuh/idempoten, invarian "stok = jumlah pergerakan", laporan, anggota, storage, dan audit struktur (RLS aktif di semua tabel).

**Batas pengujian ini:** PGlite satu koneksi, jadi **concurrency nyata** (dua kasir bersamaan) belum teruji; perlindungannya mengandalkan `SELECT … FOR UPDATE` dan advisory lock standar PostgreSQL. Stub `auth`/`storage` meniru Supabase tetapi bukan Supabase sungguhan, sehingga uji pada project asli tetap diperlukan.

## Langkah berikutnya (perlu akses Anda)

1. Project Supabase (URL, publishable key, project ref) dan cara menerapkan migrasi.
2. Integrasi frontend (auth, service layer, halaman) di branch `feat/supabase-backend`.
3. Uji end-to-end Playwright terhadap Supabase, lalu deploy ke Vercel dan push ke `main`.
