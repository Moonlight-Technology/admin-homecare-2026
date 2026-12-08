# Rencana fase: migrasi app customer `nakes-homecare` ke NestJS

Tanggal: 2026-12-08 · Status: **DRAFT**
Kontrak endpoint, model data, dan keputusan terbuka: [../specs/2026-12-08-customer-app-api-migration-design.md](../specs/2026-12-08-customer-app-api-migration-design.md). ID seperti C1-C7 dan D1/D4/D5 merujuk tabel §7 di spec itu.

Ukuran (S/M/L) adalah **perkiraan kasar relatif**, bukan estimasi waktu. Isi setelah Fase 0.

## Progres

- 2026-12-08: **Fase 1 sisi NestJS ditulis di branch `feat/customer-api-phase1`** (belum commit, belum diuji ke PostgreSQL nyata, belum ada pekerjaan Flutter). `tsc` bersih, 542 test unit lulus (34 suite). Dokumen `API_ENDPOINTS.md` dan `openapi.json` sudah diregenerasi (177 → 186 operasi).
  - Dibuat: model `Customer`, `CustomerRefreshToken`, `CustomerOtpChallenge` (migrasi `20261208000000_customer_identity`, aditif, dihasilkan offline dengan `prisma migrate diff`, belum dijalankan ke database). `customer/auth/register|login|refresh|logout|otp/send|otp/verify`, `customer/me` (GET, PATCH), `public/regions`. Guard baru `@RequireCustomer()`; token customer (`typ: customer-access`) ditolak semua route staff, dan sebaliknya (diuji).
  - **Menyimpang dari spec, sengaja:**

    | Spec | Yang dibuat | Alasan |
    |---|---|---|
    | `Patient` dan `CustomerDevice` di Fase 1 | Ditunda ke Fase 3 dan Fase 4 | Belum dipakai endpoint mana pun; model tanpa pemakai hanya menambah migrasi |
    | Pakai `RefreshToken`/`OtpChallenge` yang ada | Tabel customer terpisah | Tabel lama terikat ke `User`; identitas customer sengaja dipisah agar tak pernah dapat peran atau izin |
    | `regionIds{province,city,district,subdistrict}` | Satu `regionCode` level 4 (desa) | `Region` berhierarki; provinsi sampai kecamatan diturunkan dari induknya |
    | Ganti nomor lewat `PATCH me` | Hanya lewat `otp/send` dengan nomor baru, berlaku setelah verifikasi | Mencegah nomor tak terverifikasi tercatat |
    | Validasi kode pos terhadap wilayah | Hanya 5 digit | Tabel `Region` tidak punya data kode pos; Laravel punya tabel terpisah (`postal_codes`) yang belum diimpor |
    | Email wajib (Laravel) | Opsional | Login memakai nomor telepon. **Perlu konfirmasi bisnis.** |
    | Foto profil di `PATCH me` | Belum | Menunggu alur upload dokumen untuk customer |

  - **Aturan baru yang perlu konfirmasi bisnis:** password customer minimal 8 karakter (staf: 10; Laravel: tanpa batas); customer yang belum verifikasi OTP boleh login dan membaca profil, tetapi `@RequireCustomer({ requireVerifiedPhone: true })` disiapkan untuk route order (Fase 3).
  - **Flutter (`nakes-homecare`, branch `feat/nest-backend-migration`, belum commit):** ditulis tanpa bisa dijalankan, karena **tidak ada Flutter SDK di mesin ini** (`flutter analyze` dan `flutter test` belum pernah jalan). Di balik flag `--dart-define-from-file=env/dev-nest.json`: daftar, OTP, login nomor telepon, refresh token otomatis (interceptor 401, satu refresh pada satu waktu), profil (GET, ubah nama/alamat/tanggal dan tempat lahir), dan wilayah (provinsi sampai kelurahan). Pola sama dengan `nakes-faskes` (`nest_adapter.dart`, `auth_refresh_interceptor.dart`), bloc dan UI tidak berubah kecuali: kode pos jadi isian 5 digit, splash tidak menganggap sesi register sebagai login, dan bloc OTP menampilkan pesan API. Token pindah ke `flutter_secure_storage` (tambah dependency, `pubspec.lock` perlu `flutter pub get`). Test: `test/auth_refresh_interceptor_test.dart` dan `test/nest_adapter_test.dart` (belum dijalankan).
    - Id wilayah: app memakai int, NestJS memakai kode ("31.71.01.1001"). Adapter mengubah kode jadi int dari digitnya (3171011001) dan mengingat kebalikannya selama sesi app. Daftar wilayah harus dimuat dulu sebelum daftar (alur layar sudah begitu).
    - Gender tidak dikirim (NestJS tidak menyimpan). Foto profil dan ganti nomor dari layar profil belum bisa. Tombol keluar belum ada di app; `LoginRepository.doLogout()` disiapkan.
    - Sesi register hanya untuk konfirmasi OTP; setelah verifikasi sesi dibersihkan dan customer login lewat layar login. Customer yang login dengan akun belum terverifikasi diarahkan ke layar OTP: login mengirim kode baru, menandai verifikasi tertunda (splash tidak menganggapnya login), dan layar login membuka layar verifikasi (`PhoneNotVerifiedException`, ditulis 2026-12-08, belum dijalankan).
  - **Smoke test PostgreSQL nyata sudah jalan (2026-12-08):** `SMOKE_ONLY_CUSTOMER=1` lewat runner schema terisolasi, **71 pengecekan lulus**, schema dihapus setelahnya. Migrasi `customer_identity` terbukti bisa diterapkan. Mencakup wilayah publik, register (dan duplikat), login `08…`/`+62…`, OTP, refresh dan reuse, logout, profil, ganti nomor lewat OTP, suspend, dan isolasi token customer/staff/partner. Tiga kegagalan selama pengembangan semuanya salah di skenario (urutan nama, jumlah audit reuse, batas 5 login per menit), bukan di API. Satu hal baru: `PATCH customer/me` dengan field `phone` **ditolak 422** (bukan diabaikan), karena validasi global menolak properti tak dikenal; request Flutter sudah tidak mengirimnya. Percobaan pertama gagal di preflight karena database dev Neon sedang tidur (cold start); percobaan kedua langsung jalan.
  - **Belum:** menjalankan Flutter (analyze, test, uji manual di perangkat) (pola `SMOKE_ONLY_*`), perbaikan ketergantungan di `CustomerOtpService` yang menduplikasi logika `OtpService` (refactor ke satu layanan bersama bisa dilakukan nanti), dan SMS OTP tetap terkunci sampai kontrak GoSMS dikonfirmasi.

- 2026-12-09: **Fase 2 sisi NestJS ditulis di branch `feat/customer-api-phase2`** (bertumpu pada branch Fase 1). `tsc` bersih, 548 test unit lulus, smoke PostgreSQL 81 pengecekan lulus (skenario customer diperluas).
  - Dibuat: `GET public/facilities/{id}/practitioners` (verifikasi dan aktif, afiliasi aktif yang sudah mulai dan belum berakhir, **hanya nama dan jenis**; telepon, email, alamat dan pendidikan yang dikirim Laravel sengaja tidak dipublikasikan), model `Voucher` (migrasi `20261209000000_vouchers`, aditif) dan `GET customer/vouchers` (aktif, sudah mulai, belum kedaluwarsa; uang sebagai string desimal; boleh untuk customer yang belum verifikasi).
  - **Koreksi spec:** filter `near=lat,lng` dan jarak **tidak dibuat**. Laravel mengisi `distance` dengan angka 0 (dummy), jadi tidak ada perilaku yang perlu dipertahankan; jarak sungguhan bisa jadi fitur baru nanti. `rating` per faskes juga belum ada karena review baru datang di Fase 4.
  - **Flutter Fase 2** (`nakes-homecare`, branch `feat/nest-backend-migration`, **belum dijalankan**, tanpa Flutter SDK): kategori, daftar faskes, profil, kategori layanan dan produk, tenaga medis, dan voucher lewat adapter di balik `BACKEND=nest`. Pemetaan: jenis fasilitas = kategori faskes (tanpa subkategori); kategori master layanan = "layanan" yang dipilih sebelum produk; offering = produk, dengan harga sesuai mode (`homecare` atau `ots`); id UUID dipetakan ke int urut per sesi app. Test adapter ditulis (`test/nest_adapter_test.dart`), belum jalan.
  - **Belum:** pengelolaan voucher dari admin-web (sekarang hanya lewat database atau ETL), kuota dan batas per customer (menunggu C3), gambar faskes dan produk (media publik belum diekspos), rating (menunggu review Fase 4), dan tab nakes mandiri (D1).

- 2026-12-09: **Keputusan C1, C2, C4, C5, C6, C7, D1, D5 diambil sesuai rekomendasi** (C3 dan D1 sebagai asumsi kerja); lihat spec §7.
- 2026-12-09: **Fase 3 sisi NestJS ditulis di branch `feat/customer-api-phase3`** (bertumpu pada Fase 2). `tsc` bersih, 575 test unit lulus; smoke PostgreSQL: skenario order customer **91 pengecekan lulus**, dan skenario finance + partner yang sudah ada **207 pengecekan tetap lulus** (tanpa regresi).
  - Dibuat: `POST customer/orders` (verifikasi telepon wajib, `Idempotency-Key`, membungkus `BookingsService`), `GET customer/orders?tab=` (tujuh tab, tiap order tepat di satu tab, plus ukuran tiap tab), `GET customer/orders/{code}`, `POST|GET customer/orders/{code}/payment`, `GET customer/orders/{code}/tracking`, `POST customer/orders/{code}/cancel`. Model `Patient`, kolom `Order.paidAt` (dengan backfill) dan migrasi `20261210000000_customer_orders`.
  - Kebijakan: `ORDER_PAYMENT_MODE=pay_first` (faskes hanya melihat dan menyetujui order lunas, dan baru diberi tahu saat pembayaran lunas) dan `ORDER_APPROVAL_EXPIRY_MODE=after_payment`. Terbukti end-to-end: order lunas yang melewati batas menjadi `EXPIRED` lewat worker sungguhan, dengan refund penuh tercatat; order lama yang belum dibayar tidak disentuh.
  - Terbukti: batal sebelum approve (lunas: refund penuh `PENDING`; belum lunas: tanpa refund; pembayaran yang datang setelah batal tetap di-refund), batal setelah approve ditolak `409 CUSTOMER_CANCEL_NOT_ALLOWED`, order customer lain selalu 404, posisi hanya tampil saat `EN_ROUTE`, biaya kunjungan homecare ditambahkan, dan pasien lain tersimpan satu baris per percobaan.
  - Bug yang hanya terlihat di smoke, bukan di tes unit: `PaymentsService` memakai `import type` untuk `OutboxService`, sehingga metadata DI hilang dan API gagal start. Sudah diperbaiki; pelajaran: parameter constructor yang disuntik harus diimpor sebagai nilai.
  - **Flutter Fase 3** (`nakes-homecare`, branch `feat/nest-backend-migration`, **belum dijalankan**, tanpa Flutter SDK): buat order, tiga daftar order, detail, token pembayaran, batal, dan posisi lewat adapter (`nest_orders.dart`, test di `test/nest_orders_test.dart`). Penyesuaian yang perlu diketahui: (1) form order masih meminta tanggal dan jam bebas, jadi adapter mencocokkannya dengan slot faskes dan, bila tidak cocok, menampilkan jam yang tersedia; pemilih slot di form adalah perbaikan UI berikutnya. (2) Id produk di app mewakili penawaran **dalam satu mode** (`homecare` atau `ots`), supaya order tahu mode yang dipilih. (3) Daftar "Proses" di app menggabungkan tab menunggu faskes, menuju lokasi, dan berjalan; daftar "Pembayaran" menggabungkan menunggu bayar dan terkonfirmasi (Laravel memakai tipe `confirmed` untuk tab itu). (4) `Idempotency-Key` dibuat dari pilihan order dalam jendela 10 menit, jadi ketukan ganda tidak membuat order ganda. (5) Layar detail pembayaran memanggil endpoint pembayaran, yang memakai ulang percobaan yang masih terbuka.
  - **Belum:** voucher saat order (C3, Fase 4), review dan push, pembersihan order lama yang tidak pernah dibayar, kepemilikan pasien tersimpan (daftar dan ubah pasien), foto bukti kedatangan untuk customer, dan sisi Flutter Fase 3. Midtrans Snap tetap belum diuji ke sandbox sungguhan (smoke memakai attempt yang dibuat langsung dan notifikasi bertanda tangan lokal).

- 2026-12-11: **Fase 4 sisi NestJS ditulis di branch `feat/customer-api-phase4`** (bertumpu pada Fase 3). `tsc` bersih, 598 test unit lulus. Smoke PostgreSQL: skenario order customer sekarang **120 pengecekan lulus** (termasuk voucher dan review), dan skenario finance + partner + identitas customer **279 pengecekan tetap lulus** (tanpa regresi).
  - Dibuat: voucher saat order (`voucherCode` di `POST customer/orders`; kode tidak peka huruf besar-kecil; diskon dari harga layanan saja, tidak dari biaya kunjungan; dibulatkan ke rupiah penuh ke bawah dan selalu menyisakan minimal Rp1 untuk dibayar; minimum order dinilai dari layanan saja). Model `VoucherRedemption` mencatat pemakaian per order (belum ada kuota atau batas per customer, menunggu keputusan bisnis). Kode galat: `VOUCHER_INVALID` (tidak ada, kedaluwarsa, atau dimatikan) dan `VOUCHER_MINIMUM_NOT_MET`.
  - **Keputusan C3 berlaku di buku besar:** penghasilan faskes dan komisi dihitung dari layanan + biaya kunjungan **sebelum diskon**; platform menanggung diskon. Tanpa voucher hasilnya sama dengan sebelumnya. Teruji: order Rp200.000 dengan voucher 10% (dibayar Rp180.000) memberi faskes Rp200.000 dan komisi 10% = Rp20.000.
  - Review: model `Review` (satu per order, rating 1 sampai 5 dengan CHECK di database), `POST customer/orders/{code}/review` (hanya order `COMPLETED`; `409 REVIEW_NOT_ALLOWED` sebelumnya dan `409 ALREADY_REVIEWED` untuk yang kedua), `review`, `reviewed`, `canReview` di daftar dan detail order, rata-rata dan jumlah rating di `public/facilities` dan `public/facilities/{id}`, dan `GET public/facilities/{id}/reviews` (nama pengulas disamarkan).
  - **Tidak dibuat, dengan alasan:** push notifikasi. App customer tidak punya `firebase_messaging` dan backend tidak punya kanal FCM, jadi ini fitur baru di dua sisi, bukan migrasi; perlu keputusan lingkup. Saldo wallet lama customer (C2) menunggu angka Q1 dan tahap ETL di Fase 6.
  - **Flutter Fase 4** (`nakes-homecare`, **belum dijalankan**): voucher dikirim sebagai kode saat order, ulasan, rating dan ulasan di halaman faskes, serta pesan galat Bahasa Indonesia. Satu bug Fase 3 ikut diperbaiki: `is_already_review` di model app bertipe `bool`, sebelumnya dikirim angka 0.
  - **Belum:** pengelolaan voucher dan moderasi ulasan dari admin-web, ulasan di sisi faskes (`GET clinic/reviews` untuk app partner), kuota dan batas voucher per customer, dan push.

- 2026-12-12: **Fase 6, bagian impor data, ditulis di branch `feat/customer-etl`** (bertumpu pada Fase 4). `tsc` bersih, 643 test unit lulus. Smoke PostgreSQL skenario impor: **39 pengecekan lulus** (dua percobaan sebelumnya gagal oleh database Neon yang tidak stabil, `P1001` dan 503, bukan oleh kode). Semua uji memakai **data sintetis**; belum pernah dijalankan pada data Laravel sungguhan.
  - Dibuat: skrip ekspor MySQL read-only (`src/etl/export-laravel.sh`), pemuat idempoten (`pnpm --filter @nakes/api etl:laravel -- --dir ./export`) dengan **simulasi sebagai bawaan** dan penolakan `--apply` tanpa `--confirm-host=<host>`, serta laporan berisi hitungan dan id Laravel saja (teruji tidak memuat nama, nomor, email, hash, atau alamat). Panduan lengkap: `apps/api/src/etl/README.md`.
  - Customer masuk dengan nomor telepon dan password lama: hash bcrypt Laravel (`$2y$`) diverifikasi apa adanya dan **diganti ke Argon2id saat login pertama** (teruji ke database nyata; gagal login tidak menyentuh hash). Alamat dicocokkan ke wilayah lewat nama; yang tidak cocok atau ambigu masuk tanpa wilayah (`regionCode` kini boleh kosong) dan dihitung di laporan.
  - **Keputusan C7 diwujudkan sebagai arsip baca-saja, bukan order NestJS:** order Laravel selesai dan batal disimpan di `LegacyOrder` (nama mitra, item, total, tanggal, ulasan) karena faskes dan nakes lama tidak dipetakan satu ke satu ke NestJS. Endpoint `GET customer/orders/archive` dan `.../archive/{code}`; adapter Flutter menggabungkannya ke tab selesai dan batal. Order yang masih berjalan **tidak dipindahkan** dan harus nol sebelum cutover (laporan menghitungnya sebagai `OPEN_ORDER`).
  - Voucher (kode ganda diselesaikan dengan masa berlaku terpanjang) dan saldo wallet (`CustomerLegacyBalance`, `LOCKED`, tidak dikredit lagi; total saldo ada di laporan sehingga menjawab Q1) ikut diimpor.
  - **Keputusan yang saya ambil dan perlu kamu setujui:** (1) nomor hasil impor ditandai **sudah terverifikasi** secara bawaan, karena Laravel tidak menyimpan status verifikasi dan tidak memeriksanya saat login (klaim sebelumnya di draf bahwa OTP wajib di Laravel ternyata keliru dan sudah dikoreksi); `--unverified` membuat tiap customer konfirmasi SMS saat login pertama. (2) Tanggal lahir kosong diisi 1900-01-01 sebagai penanda. (3) Foto profil tidak dipindahkan.
  - **Belum:** alur penarikan saldo lama sekali dengan persetujuan finance, pemetaan nama wilayah manual untuk yang tidak cocok otomatis, uji pada salinan data produksi, dan seluruh sisi operasional cutover (jendela waktu, force update, proxy, rollback). Flutter belum dijalankan.

## Urutan

| Fase | Isi | Bergantung pada | Ukuran (perkiraan) |
|---|---|---|---|
| 0 | Keputusan, kontrak, lingkungan | - | S |
| 1 | Identitas customer: register, login, OTP, profil, wilayah | Fase 0 | M |
| 2 | Katalog dan voucher (baca saja) | Fase 1 | S |
| 3 | Order dan pembayaran | Fase 1, 2; C1, C4, C5 | L |
| 4 | Pasca-order: review, push notifikasi, voucher terpakai, wallet (sesuai C2) | Fase 3; C2, C3 | M |
| 5 | Nakes mandiri dan konsultasi (opsional) | D1, D5; Fase 6 partner | L |
| 6 | Migrasi data dan cutover | Fase 1-4; C6, C7 | L |
| 7 | Pensiunkan Laravel | Fase 6 stabil | S |

Fase 2 dapat jalan paralel dengan akhir Fase 1. Fase 5 tidak menahan cutover bila D1 dan D5 diputuskan "keluar dulu".

## Fase 0: Keputusan, kontrak, lingkungan

Scope
- Putuskan **C1, C2, C4, C5** (menahan Fase 3-4). C3, C6, C7 boleh menyusul sebelum Fase 4/6.
- Putuskan D1 dan D5 secara eksplisit, minimal "keluar dulu".
- Cek apakah layar ganti password (`blocs/change_password`) benar-benar dipakai (tidak ada endpoint-nya di `api.php`).
- Tambah flag `--dart-define-from-file=env/dev-nest.json` di `nakes-homecare` dan kerangka `nest_adapter.dart` (pola `nakes-faskes`).
- Deploy NestJS ke staging dengan PostgreSQL + MinIO; seed wilayah.
- Verifikasi pembuatan Snap token ke **Midtrans sandbox** (belum pernah diuji).

Selesai bila: keputusan tercatat di spec §7; staging hidup; Flutter bisa memanggil `GET /health` NestJS lewat flag.

## Fase 1: Identitas customer

NestJS
- Model `Customer`, `Patient`, `CustomerDevice`; FK `Order.customerId`/`patientId` (migrasi aditif, dijalankan dengan URL langsung non-pooled seperti rilis lain).
- `customer/auth/register|login|refresh|logout`, `otp/send|verify`, `customer/me` (GET, PATCH), upload foto profil via alur bertanda tangan.
- `public/regions` (+ kode pos). Guard `@RequireCustomer()`; pemilik-saja di semua route `customer/*`.
- OTP: pola partner (HMAC, 5 percobaan, cooldown, TTL); kode tidak pernah ada di respons. Pengiriman SMS tetap **terkunci** sampai kontrak GoSMS dikonfirmasi, jadi staging memakai `OTP_DEV_ECHO` (lokal saja).

Flutter
- Repository auth, profil, wilayah lewat adapter; interceptor refresh token; simpan refresh token di penyimpanan aman (sekarang `SharedPreferences`).

Uji: unit + smoke PostgreSQL nyata (schema acak, pola `SMOKE_ONLY_*`); uji bahwa customer A tidak bisa membaca `me` atau order customer B.

Selesai bila: register → OTP → login → ubah profil berjalan di app staging; semua smoke hijau; tidak ada route `customer/*` tanpa deklarasi akses.

## Fase 2: Katalog dan voucher

NestJS: `public/facilities/{id}/practitioners` (baru), filter `type/capability/near` di `public/facilities`, model `Voucher` + `GET customer/vouchers` (hanya yang aktif dan berlaku). Layanan/produk/slot memakai endpoint yang sudah ada.

Flutter: beranda, daftar faskes, detail, layanan, tenaga medis, voucher. Tab nakes mandiri disembunyikan (D1).

Selesai bila: seluruh alur "cari faskes sampai pilih layanan dan slot" memakai NestJS di staging.

## Fase 3: Order dan pembayaran

NestJS
- `customer/orders` (POST dengan `Idempotency-Key`, GET daftar, GET detail), `…/{code}/payment` (GET, POST), `…/{code}/tracking`, `…/{code}/cancel` sesuai C4.
- Pemetaan status §5 untuk filter `tab`.
- Atur `ORDER_APPROVAL_EXPIRY_MODE` sesuai C5; **tinjau backlog order pending sebelum mengaktifkan**, karena order lama bisa langsung kedaluwarsa.
- Notifikasi Midtrans ke `payments/midtrans/notification` diuji dengan sandbox.

Flutter: form order (slot, pasien, alamat, voucher), pembayaran `webview_flutter`, daftar tab, detail, batal, peta pelacakan (polling `tracking`).

Uji: smoke order lengkap (customer → bayar → partner approve → berangkat → tiba → selesai → ledger), retry idempotensi, dua customer berebut slot berkapasitas terakhir, refund otomatis saat reject setelah bayar.

Selesai bila: satu order end-to-end antara app customer staging dan app partner staging, dengan ledger dan refund benar.

## Fase 4: Pasca-order

- `Review` + `POST customer/orders/{code}/review` (hanya `COMPLETED`, satu per order).
- Kanal push FCM di worker notifikasi (sekarang baru email) memakai `CustomerDevice`; event: order dikonfirmasi, ditolak, berangkat, tiba, selesai, refund.
- `VoucherRedemption` dan perhitungan diskon di booking sesuai C3; halaman voucher dan review di admin-web.
- Wallet customer: **jika C2 = hapus**, sembunyikan layar wallet/withdraw dan buat refund tampil sebagai status di detail order. Jika C2 = pertahankan, tambah `CustomerWalletEntry` dengan transaksi + kunci baris + idempotensi.

Selesai bila: review, push, dan voucher berjalan di staging; layar wallet sesuai keputusan C2.

## Fase 5: Nakes mandiri dan konsultasi (opsional)

Hanya bila D1 atau D5 = ikut. Mengikuti Fase 6 rencana partner (practitioner sebagai provider mandiri). Customer: `public/practitioners*`, order ke provider mandiri. Chat Firestore tetap terpisah. Bila D1 dan D5 = keluar, fase ini dilewati dan tab nakes/konsultasi tetap tersembunyi saat rilis.

## Fase 6: Migrasi data dan cutover

ETL MySQL (Laravel) → PostgreSQL (NestJS), idempoten, dengan laporan jumlah baris per tabel dan sampel yang dicocokkan manual.

| Laravel | NestJS | Catatan |
|---|---|---|
| `customers` | `Customer` (+ `Patient` diri sendiri) | Password bcrypt `$2y$`: verifikasi dengan pustaka bcrypt, **rehash ke format NestJS saat login pertama**. Nomor dinormalisasi ke `62...`. Duplikat nomor/email dilaporkan, bukan ditimpa. |
| `orders`, `order_items`, `order_payments` | `Order`, `OrderItem`, `Payment` | Status lewat tabel §5. Order lama ke provider/faskes yang belum dimigrasi: arsip baca-saja (C7). `invoice_number` disimpan sebagai `code` agar nomor di struk lama tetap valid. |
| `vouchers` | `Voucher` | Kuota terpakai dihitung dari order. |
| `reviews` | `Review` | |
| `wallet_customers`, `request_withdraws` (customer) | tergantung C2 | Saldo lama customer harus punya jalur: kredit, refund, atau pengumuman. Jangan dihapus diam-diam. |
| `provinces`...`postal_codes` | `Region` | Sudah di-seed; hanya cocokkan id lama untuk alamat customer. |

Cutover
1. Rilis versi app baru dengan **versi minimum** yang dipaksa (force update); versi lama (`1.1.0+16` dan sebelumnya) tetap memanggil Laravel sampai ditutup.
2. Jendela sepi order: matikan pembuatan order di Laravel, jalankan ETL delta terakhir, arahkan route `customer/*`, `public/*`, `payments/*` di reverse proxy ke NestJS, ubah URL notifikasi Midtrans.
3. Pantau 24 jam: error rate, order baru, notifikasi Midtrans, antrean outbox.
4. **Rollback**: proxy kembali ke Laravel (database MySQL tetap dipertahankan baca-tulis sampai Fase 7). Order yang dibuat di NestJS selama jendela perlu diekspor balik atau ditangani manual; tentukan sebelum cutover.

Selesai bila: tidak ada order baru ke Laravel selama masa pantau yang disepakati, dan saldo customer lama sudah ditangani sesuai C2.

## Fase 7: Pensiunkan Laravel

Mode baca-saja untuk periode retensi yang disepakati, backup MySQL terenkripsi disimpan, lalu matikan. CMS Laravel (`routes/web.php`: faskes, nakes, order, produk, voucher, withdraw) dipastikan sudah punya padanan di admin-web sebelum dimatikan.

## Risiko

| Risiko | Dampak | Mitigasi |
|---|---|---|
| Keputusan C1/C2/C4 terlambat | Fase 3-4 mundur | Selesaikan di Fase 0; jangan mulai order sebelum C1 dan C4 jelas |
| Model slot menggantikan jam bebas | Customer kehilangan fleksibilitas; faskes harus mengisi jadwal | Pastikan faskes aktif punya jadwal sebelum cutover; tampilkan "belum ada slot" dengan jelas |
| SMS OTP belum aktif (GoSMS terkunci) | Register customer tidak bisa verifikasi di produksi | Konfirmasi kontrak GoSMS sebelum Fase 6; tanpa itu cutover tidak boleh jalan |
| Midtrans belum diuji sungguhan | Pembayaran gagal di hari cutover | Uji sandbox di Fase 0 dan Fase 3 |
| Saldo wallet customer lama | Kewajiban uang customer | Putuskan C2 dan hitung total saldo sebelum ETL |
| App lama masih terpasang | Order masuk ke Laravel setelah cutover | Force update + proxy menolak versi lama dengan pesan jelas |
| Password bcrypt tidak terverifikasi | Customer tidak bisa login | Uji sampel akun nyata (data uji, bukan data produksi) di staging; sediakan jalur reset password |
| Spec NestJS melarang data klinis (D4) | Hasil pemeriksaan lama tidak punya tempat | Arsipkan `order_results` baca-saja bila D4 = tidak |

## Keputusan yang diminta sekarang

1. Setujui pendekatan: **namespace `customer/*` baru di NestJS + adapter Flutter bertahap**, bukan menyalin kontrak Laravel.
2. Putuskan C1, C2, C4, C5 (atau minta saya menyusun opsi dan konsekuensinya per item).
3. Konfirmasi D1 dan D5: keluar dulu atau ikut.
4. Setelah itu, mulai Fase 1 (model `Customer`/`Patient`, auth, OTP, profil, wilayah).
