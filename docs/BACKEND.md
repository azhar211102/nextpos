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

## Jenis usaha

Migrasi `20261203000005_business_type.sql` menambah `store_settings.business_type` (`toko` | `kafe` | `resto`, bawaan `toko`). Dipilih saat onboarding lewat `create_organization(p_org_name, p_store_name, p_business_type)` dan `create_store(..., p_business_type)`; hanya owner/admin yang bisa mengubahnya (policy `settings_update`). Trigger `store_settings_rules` memaksa `service_percentage = 0` untuk `toko`, sehingga checkout tidak pernah menagih layanan pada toko. `load_demo_products` memilih produk contoh menurut jenis usaha. Migrasi ini aman untuk project yang sudah berisi data.

Absensi dan nominal bebas belum punya tabel; fitur itu tetap disembunyikan di mode Supabase.

## Meja, pesanan tersimpan, dan dapur

Migrasi `20261203000006_orders_tables.sql` menambah `restaurant_tables`, `orders`, `order_items`, `order_counters`, serta kolom snapshot `order_type`, `table_name`, `order_number` pada `transactions`. `checkout()` tidak diubah.

- **Hak:** meja dikelola owner/admin/manager (RLS); kasir hanya membaca. `orders`/`order_items` hanya bisa dibaca langsung; penulisan lewat RPC `save_order`, `set_order_status`, `cancel_order`, `checkout_order` (owner/admin/manager/cashier).
- **Aturan di database:** satu meja satu pesanan terbuka (unique index parsial), nama meja unik per toko, meja dan produk harus milik toko yang sama, produk nonaktif ditolak, meja yang sedang dipakai tidak bisa dihapus.
- **Bayar:** `checkout_order` mengunci baris pesanan lalu memanggil `checkout()` yang sama (harga, diskon, layanan, pajak, stok dihitung server), mengisi snapshot tipe/meja/nomor, dan menandai pesanan lunas dalam satu transaksi. Kunci idempotensi yang sama mengembalikan struk lama; kunci lain pada pesanan lunas ditolak. Batas diskon kasir tetap ditegakkan saat bayar.
- **Dapur:** status `new → preparing → ready → served` disimpan di `orders.kitchen_status`; menambah item pada pesanan yang sudah di dapur mengembalikannya ke `new`. Tabel `orders` dan `restaurant_tables` masuk publikasi `supabase_realtime` (bila ada); klien juga menyegarkan lewat polling.
