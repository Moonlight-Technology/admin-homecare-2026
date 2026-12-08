# Go-live: API customer di NestJS

Daftar periksa untuk menayangkan API customer (`customer/*`, `public/*`) dan app `nakes-homecare` di atas NestJS. Disusun 2026-12-12 dari kode, bukan dari server yang berjalan. Rencana dan keputusan ada di `docs/superpowers/plans/2026-12-08-customer-app-api-migration.md`.

## 1. Penghalang: harus selesai sebelum customer bisa mendaftar

| # | Penghalang | Kenapa | Pilihan |
|---|---|---|---|
| B1 | **OTP SMS tidak terkirim.** Worker notifikasi hanya punya kanal email. Event `PHONE_OTP_REQUESTED` dijawab `BLOCKED: EVENT_NOT_SUPPORTED`, dan adapter GoSMS dikunci sampai kontrak dikonfirmasi (`GO_SMS_CONTRACT`). | Customer baru dan penggantian nomor tidak bisa diverifikasi. `OTP_DEV_ECHO` ditolak di produksi. | (a) Konfirmasi kontrak GoSMS, lalu tambah kanal SMS di worker (routing, template, kuota, pelacakan pengiriman). Ini pekerjaan nyata, belum dibuat. (b) Putuskan daftar tanpa verifikasi SMS untuk sementara: itu keputusan keamanan dan perlu persetujuan bisnis; saat ini belum ada sakelarnya. |
| B2 | **Midtrans Snap belum pernah diuji ke sandbox.** Smoke memakai percobaan pembayaran buatan dan notifikasi bertanda tangan lokal. | Pembuatan token ke Midtrans sungguhan belum terbukti. | Isi `MIDTRANS_SERVER_KEY` sandbox di staging, bayar satu order, dan pastikan notifikasi mencapai `<API_PUBLIC_URL>/payments/midtrans/notification`. |
| B3 | **Flutter belum pernah dijalankan** (`analyze`, `test`, perangkat). | Lima fase kode app ditulis tanpa SDK. | Jalankan di mesin yang ada Flutter 3.38.5, lihat §5. |

## 2. Konfigurasi server

| Variabel | Nilai go-live | Catatan |
|---|---|---|
| `NODE_ENV` | `production` | `STORAGE_DRIVER=local` dan `OTP_DEV_ECHO=true` ditolak. |
| `ORDER_PAYMENT_MODE` | `pay_first` | Keputusan C1. Bawaannya `any`. |
| `ORDER_APPROVAL_EXPIRY_MODE` / `_MINUTES` | `after_payment` / `60` | Keputusan C5. Angka 60 berasal dari kebiasaan lama dan belum divalidasi; tinjau dengan data waktu respon faskes. |
| `ORDER_UNPAID_EXPIRY_MINUTES` | angka bisnis, mis. `1440` | Order yang tak dibayar menjadi `EXPIRED` tanpa refund; pembayaran yang datang terlambat tetap di-refund. `0` = tidak pernah. |
| `MIDTRANS_SERVER_KEY`, `MIDTRANS_ENV` | kunci produksi, `production` | Atur URL notifikasi di dasbor Midtrans. |
| `BOOKINGS_API_KEY` | kosong | App customer tidak memakainya lagi (`customer/orders`). Kosong = endpoint `bookings` mati. |
| `OTP_DEV_ECHO` | `false` | |
| `JWT_ACCESS_SECRET`, `STORAGE_SIGNING_SECRET`, `CREDENTIAL_ENCRYPTION_KEY` | tiga nilai acak berbeda, minimal 32 karakter | `CREDENTIAL_ENCRYPTION_KEY` juga mengunci hash OTP: mengubahnya membatalkan kode yang beredar. |
| `MOBILE_REFRESH_TOKEN_TTL_DAYS` | `30` | Berlaku juga untuk app customer. |
| `DATABASE_URL`, `DIRECT_DATABASE_URL` | URL pooler dan URL langsung | Migrasi hanya lewat URL langsung. |

Setelah mengubah salah satu pengaturan order, mulai ulang API. Order pending yang sudah menunggu ikut terhitung saat kedaluwarsa dinyalakan, jadi tinjau antreannya dulu.

## 3. Urutan rilis server

1. Cadangkan database.
2. `pnpm --filter @nakes/api prisma:deploy` (URL langsung). Migrasi baru untuk customer, semuanya aditif:
   `20261208000000_customer_identity`, `20261209000000_vouchers`, `20261210000000_customer_orders`, `20261211000000_vouchers_and_reviews`, `20261212000000_legacy_import`.
3. `pnpm --filter @nakes/api prisma:seed` bila wilayah belum terisi (91.599 baris; dilewati bila sudah lengkap). Pendaftaran customer butuh tabel `regions`.
4. Buat voucher awal bila diperlukan (belum ada halaman admin; lewat database).
5. Jalankan API, cek `GET /api/v1/health`, lalu jalankan smoke terhadap staging (§4).
6. Uji satu order sungguhan end-to-end di staging: daftar, verifikasi, pilih faskes, pesan, bayar (sandbox), faskes menyetujui, kunjungan selesai, ulasan.

## 4. Smoke yang harus hijau di staging

Semua memakai schema sementara acak dan membersihkannya sendiri. Jalankan dari `apps/api` setelah `nest build`, dengan `SMOKE_ALLOW_ISOLATED_SCHEMA=1`:

| Skenario | Variabel | Terakhir lulus |
|---|---|---|
| Identitas customer, wilayah, voucher, tenaga medis publik | `SMOKE_ONLY_CUSTOMER=1` | 81 pengecekan (2026-12-09) |
| Order, bayar-dulu, batal, refund, kedaluwarsa, voucher, ulasan | `SMOKE_ONLY_CUSTOMER_ORDERS=1` | 120 pengecekan (2026-12-11); sapuan order tak terbayar ditambahkan 2026-12-12, lihat rencana |
| Finance dan partner (regresi) | `SMOKE_ONLY_FINANCE=1 SMOKE_INCLUDE_PARTNER=1` | 279 bersama identitas (2026-12-11) |
| Impor data lama (opsional) | `SMOKE_ONLY_ETL=1` | 39 pengecekan (2026-12-12) |

Database dev yang tidur bisa membuat run gagal dengan `P1001`, `P2024` atau 503 di tahap fixture; ulangi dan, bila perlu, tambahkan `connect_timeout=40&pool_timeout=90` ke URL.

## 5. Rilis app Flutter

1. Di mesin dengan Flutter 3.38.5: `flutter pub get` (menambah `flutter_secure_storage`, `pubspec.lock` ikut berubah), `flutter analyze`, `flutter test`.
2. Uji manual dengan `flutter run --dart-define-from-file=env/dev-nest.json` pada akun baru: daftar, OTP, masuk, telusur faskes, pesan homecare dan on-site, bayar, lihat daftar dan detail, batal sebelum approve, posisi, ulasan.
3. Perbaikan UI yang disarankan sebelum rilis luas: **pemilih slot** di form order (sekarang jam diketik dan dicocokkan ke slot), dan tombol keluar (belum ada; `LoginRepository.doLogout()` sudah siap).
4. Saat NestJS menjadi satu-satunya backend: jadikan `BACKEND=nest` nilai bawaan di `constants.dart` dan arahkan `API_BASE_URL` ke produksi. Layar nakes mandiri dan konsultasi masih memanggil path lama (keputusan D1 dan D5: keluar dulu); sembunyikan menunya pada rilis itu.
5. Naikkan `--build-number` di atas versionCode tertinggi di Play Console, dan pakai upload key yang sama.
6. Tentukan versi minimum yang dipaksa agar versi lama tidak terus memanggil backend yang lama.

## 6. Setelah tayang: yang dipantau

| Hal | Tanda masalah |
|---|---|
| Antrean `NotificationOutbox` | Banyak baris `ORDER_SUBMITTED` dan `PHONE_OTP_REQUESTED` yang menumpuk tak terkirim. |
| `Refund` berstatus `PENDING` | Refund wajib diproses manual di dasbor Midtrans lalu dicatat lewat halaman Keuangan admin-web. Pantau umur baris tertua. |
| Order `PENDING_APPROVAL` dan sudah `PAID` yang lama | Faskes tidak merespons; kedaluwarsa dari waktu bayar akan menutupnya dan me-refund. |
| Notifikasi Midtrans gagal (401 tanda tangan, 422 nominal) | Salah kunci server atau salah URL. |
| Error rate login customer (429) | Batas 5 per menit per IP; app di balik NAT yang sama bisa terkena. |

## 7. Yang belum ada (jangan diasumsikan)

Push notifikasi (app tidak punya `firebase_messaging`), pengelolaan voucher dan moderasi ulasan di admin-web, review di sisi faskes, kuota dan batas voucher per customer, foto profil customer, penggantian kata sandi dan lupa kata sandi untuk customer (layar ganti password ada di app, endpoint-nya belum), nakes mandiri dan konsultasi, serta refund otomatis lewat API Midtrans.
