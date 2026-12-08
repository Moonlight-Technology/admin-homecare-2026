# Spec API: app customer `nakes-homecare` (Flutter) dari Laravel ke NestJS

Tanggal: 2026-12-08 · Status: **DRAFT, butuh keputusan di §7 sebelum implementasi**
Rencana fase: [../plans/2026-12-08-customer-app-api-migration.md](../plans/2026-12-08-customer-app-api-migration.md)

Sumber yang dibaca (semua dari kode, belum ada yang dijalankan):
- App Flutter `F:\nakes-homcare\nakes-homecare`: `lib/config/data/network/canonical_path.dart`, `constants.dart`, `dio_provider.dart`, `pubspec.yaml`
- Laravel `F:\nakes-backend`: `routes/api.php`, `CustomerController`, `OrderController`, `HospitalController`, form request, `OrderService`, `AutoCancelOrder`, migrasi (54 file)
- NestJS `F:\nakes-homcare\Nakes\apps\api`: `prisma/schema.prisma`, `docs/API_ENDPOINTS.md` (177 operasi), rencana migrasi partner 2026-12-02

## 1. Ringkasan

**Jawaban: migrasi customer bisa dikerjakan di atas NestJS yang sudah ada, tapi bukan salin-pindah.** Sisi partner (app `nakes-faskes`) sudah dimigrasi sampai Fase 5. Sisi customer belum punya apa pun di NestJS.

1. **Model domain berbeda.** Laravel: `Order` menunjuk ke `orderable` (Hospital atau Doctor) dengan tanggal+jam bebas. NestJS: `Order` = satu provider, satu pasien, satu kunjungan, satu mode (`ON_SITE`/`HOMECARE`), memakai **slot** berkapasitas. Kontrak app harus berubah, bukan hanya URL.
2. **Tidak ada identitas customer di NestJS.** `Order.customerId` dan `patientId` hanya kolom UUID tanpa tabel. Belum ada register, login, OTP, profil, daftar order, voucher, review, wallet customer.
3. **Booking hanya server-to-server.** `POST /bookings` memakai `BOOKINGS_API_KEY` ("backend app customer"). App mobile tidak boleh memegang key itu, jadi perlu namespace `customer/*` dengan JWT customer yang memanggil `BookingsService` di dalam.
4. **Sebagian besar katalog sudah ada**: `public/facilities`, `/{id}/offerings`, `/{id}/slots`, `public/master-options`, payment Midtrans Snap, notifikasi Midtrans, ledger, refund, auto-expire order, lokasi kunjungan (partner).
5. **Empat keputusan bisnis menahan scope** (§7): nakes mandiri (D1), telekonsultasi/chat (D5), wallet customer, kebijakan batal/refund customer.

Bahasa: dokumen ini Bahasa Indonesia. Istilah: **faskes** = `hcf`/Hospital di Laravel, `Facility` di NestJS. **Nakes** = `hcp`/Doctor di Laravel, `Practitioner` di NestJS.

## 2. Konvensi (ikuti yang sudah dipakai partner)

| Topik | Aturan |
|---|---|
| Base URL | `https://api.nakeshomecare.com/api/v1` (Flutter sudah menambah `/v1` di `version`). Laravel dan NestJS sama-sama `/api/v1`, jadi cutover cukup per route di reverse proxy, bukan ubah base URL. |
| Namespace baru | `/api/v1/customer/*` (JWT customer) dan `/api/v1/public/*` (tanpa token). |
| Auth | Access token JWT 15 menit + refresh token opak di body (sesi `MOBILE`, TTL 30 hari, rotasi tiap pakai, deteksi reuse), sama seperti `partner/auth/*`. Guard baru `@RequireCustomer()`; default deny. |
| Error | `{ code, message, details, requestId }`; validasi `422 VALIDATION_FAILED` dengan `details.fields`. Laravel memakai `{message, data}` dan kadang `{error}`. |
| Uang | String desimal `Decimal(14,2)`, mata uang `IDR`. Laravel mengirim angka bebas. |
| Waktu | ISO-8601 UTC + `timezone` per order. Laravel mengirim `date_consultation` dan `time_consultation` terpisah. |
| Pagination | Semua daftar memakai `?page=&limit=` (Laravel tidak memaginasi). |
| Idempotensi | `POST customer/orders` membutuhkan header `Idempotency-Key` (app membuat UUID per percobaan). |
| Rate limit | Login, OTP, register memakai `@Throttle` seperti partner. |
| Adapter Flutter | Pola yang sama dengan `nakes-faskes/nest_adapter.dart`: repository menerjemahkan JSON NestJS ke model lama di balik flag `--dart-define-from-file=env/dev-nest.json`, sehingga bloc dan UI tidak berubah. |

## 3. Inventaris endpoint: app → NestJS

Status: **Ada** = sudah di NestJS, **Baru** = perlu dibuat, **Tahan** = menunggu keputusan §7.

### 3.1 Auth dan akun

| # | Laravel (dipakai app) | NestJS target | Status | Catatan kontrak |
|---|---|---|---|---|
| A1 | `POST customer/register` | `POST customer/auth/register` | Baru | Body (ditulis 2026-12-08): `name, username?, email? (opsional), password (min 8), phoneNumber, birthDate (YYYY-MM-DD), placeOfBirth?, address, regionCode (level 4), postalCode (5 digit), deviceId?, deviceName?`. Mengembalikan sesi + `otpChallengeId`. Nomor harus `62...` atau `08...` (regex Laravel `^(62\|0[0-9])\d{9,12}$`); simpan dinormalisasi ke `62...`. |
| A2 | `POST customer/login` `{phone_number, password}` | `POST customer/auth/login` `{phoneNumber, password, deviceId?, deviceName?}` | Baru | Login memakai **nomor telepon**, bukan email. Hasil: `accessToken, refreshToken, customer`. |
| A3 | `GET customer/resend-otp?mobile=` | `POST customer/auth/otp/send` | Baru | Pakai pola partner (hash HMAC, 5 percobaan, cooldown 60 dtk, 5/jam, TTL 5 mnt). **Jangan** mengembalikan kode OTP di respons. |
| A4 | `POST customer/verify-otp` `{mobile, otp}` | `POST customer/auth/otp/verify` `{challengeId, code}` | Baru | Mengisi `phoneVerifiedAt`. |
| A5 | (tidak ada) | `POST customer/auth/refresh`, `POST customer/auth/logout` | Baru | Interceptor refresh perlu ditambah di Flutter. |
| A6 | `GET customer/profile` | `GET customer/me` | Baru | |
| A7 | `PUT customer` `{name, address, phone_number, birth_date, place_of_birth?, image?}` | `PATCH customer/me` (multipart untuk `image`, png/jpeg/jpg ≤ 3 MB) | Baru | Ganti nomor telepon wajib verifikasi OTP ulang. Foto lewat alur upload bertanda tangan MinIO yang sudah ada. |
| A8 | (layar ganti password) | `POST customer/auth/change-password`, `POST customer/auth/forgot-password`, `POST customer/auth/reset-password` | Baru | Folder `blocs/change_password` ada di app; endpoint Laravel-nya tidak ada di `api.php`, jadi perlu dicek dulu apakah layarnya benar-benar dipakai. |
| A9 | (tidak ada) | `POST customer/devices` `{fcmToken, platform}`, `DELETE customer/devices/{id}` | Baru, **opsional** | Diverifikasi 2026-12-08: app customer **tidak memakai push**. `firebase_messaging` tidak ada di `pubspec.yaml`, dan Laravel `FcmService` kosong. Push berarti fitur baru di app (tambah paket + izin notifikasi), bukan migrasi. Putuskan apakah masuk scope. |

### 3.2 Data wilayah dan master

| # | Laravel | NestJS target | Status | Catatan |
|---|---|---|---|---|
| M1 | `GET provinces`, `cities`, `districts`, `subdistricts`, `postal_codes` | `GET public/regions?level=&parentCode=&search=&page=&limit=` | **Dibuat 2026-12-08** (kecuali kode pos) | Tabel `Region` berisi 91.599 wilayah sampai desa (seed). Level 1 provinsi, 2 kota, 3 kecamatan, 4 desa. Adapter menerjemahkan ke daftar lama. **Kode pos belum ada**: `Region` tidak menyimpan kode pos, jadi endpoint `postal-codes` belum dibuat dan kode pos customer hanya divalidasi 5 digit. Perlu impor tabel `postal_codes` Laravel atau keputusan untuk memakai input bebas. |
| M2 | `GET services/category` | `GET public/master-options` | Ada | Kategori layanan. |
| M3 | `GET hcf/categories`, `hcf/categories/{slug}` | `GET public/master-options` (jenis fasilitas + kapabilitas) | Ada | Slug lama tidak ada; pakai id/kode. |

### 3.3 Katalog dan pencarian

| # | Laravel | NestJS target | Status | Catatan |
|---|---|---|---|---|
| C1 | `GET hcf?category=` | `GET public/facilities?...` | Ada | Perlu filter `type/capability/near=lat,lng` untuk menggantikan `category`. |
| C2 | `GET hcf/detail/{uuid}` | `GET public/facilities/{id}` | Ada | `uuid` Laravel menjadi UUID Prisma; ETL harus memetakan. |
| C3 | `GET hcf/{uuid}/services`, `/products` | `GET public/facilities/{id}/offerings` | Ada | Services + products Laravel menjadi satu `offering` dengan `modes[]`. |
| C4 | `GET hcf/doctors/{uuid}` | `GET public/facilities/{id}/practitioners` | Baru | Hanya nakes terverifikasi dengan afiliasi aktif. |
| C5 | (jadwal) `GET schedules/*` | `GET public/facilities/{id}/slots` | Ada | Slot terhitung, 60 hari ke depan. Menggantikan `date_consultation` + `time_consultation` bebas. |
| C6 | `GET hcp`, `hcp/categories`, `hcp/detail/{uuid}`, `hcp/{uuid}/services|products` | `GET public/practitioners*` | **Tahan (D1)** | Nakes mandiri belum ada di NestJS. |
| C7 | `GET vouchers` | `GET customer/vouchers` | Baru (§4) | |

### 3.4 Order dan pembayaran

| # | Laravel | NestJS target | Status | Catatan kontrak |
|---|---|---|---|---|
| O1 | `POST orders` | `POST customer/orders` | Baru | Membungkus `BookingsService` (validasi ulang klinik, layanan, slot, harga). Perubahan body di §3.5. |
| O2 | `GET customer/orders?type=` | `GET customer/orders?tab=&page=&limit=` | Baru | Pemetaan `type` → status di §5. |
| O3 | `GET customer/order/{invoice}` | `GET customer/orders/{code}` | Baru | Sertakan item, slot, facility snapshot, pembayaran, `visitStage`, assignment, review milik customer. |
| O4 | `PUT orders/cancel-user/{invoice}` `{reason}` | `POST customer/orders/{code}/cancel` `{reason}` | Baru, **Tahan (C4)** | Kebijakan batal oleh customer masih terbuka di spec NestJS. |
| O5 | `POST orders/pay/{invoice}` | `POST customer/orders/{code}/payment` | Baru | Membungkus `POST bookings/{code}/payment` (Midtrans Snap). Mengembalikan `snapToken` + `redirectUrl` untuk `webview_flutter`. |
| O6 | `GET orders/payment/{invoice}` | `GET customer/orders/{code}/payment` | Baru | Status pembayaran dari notifikasi Midtrans saja. |
| O7 | `GET position/{invoice}` | `GET customer/orders/{code}/tracking` | Baru | `visitStage`, `departedAt`, `arrivedAt`, posisi terakhir. Hanya pemilik order. Polling; posisi terakhir saja, bukan riwayat. |
| O8 | `GET orders/{invoice}` (hasil pemeriksaan, `detailReviewOrder`) | `GET customer/orders/{code}/result` | **Tahan (D4)** | Spec NestJS melarang data klinis sampai D4 diputuskan. |
| O9 | `POST midtrans/callback` | `POST payments/midtrans/notification` | Ada | Cukup ubah URL notifikasi di dashboard Midtrans saat cutover. |

### 3.5 Perubahan body `POST orders` → `POST customer/orders`

| Laravel | NestJS | Alasan |
|---|---|---|
| `ordertype` (`doctor`/`hospital`) + `ordertype_uuid` | `facilityId` (atau `providerId` setelah D1) | Provider eksplisit |
| `products[{id, qty}]` | `items[{offeringId, quantity}]` | Product + service jadi offering |
| `service_id`, `account_order` | `mode` (`ON_SITE`/`HOMECARE`) | Jenis layanan = mode |
| `date_consultation` + `time_consultation` | `slotId` atau `scheduledAt` (UTC) | Kapasitas slot atomik |
| `for_other`, `patient_name`, `dob`, `gender`, `phone_number` | `patient{ name, birthDate, gender, phone, relationship }`; `patientId` jika tersimpan | Model `Patient` baru |
| `latitude`, `longitude` | `address{ street, regionIds, latitude, longitude, notes }` (wajib untuk `HOMECARE`) | Snapshot alamat |
| `doctor_id` (jika faskes) | `practitionerPreferenceId?` (opsional, hanya preferensi) | Assign dilakukan faskes (D8) |
| `voucher_id` | `voucherCode` | Divalidasi server |
| `complaint` | `notes` (maks 1000 karakter) | Bukan data klinis; lihat D4 |
| (tidak ada) | header `Idempotency-Key` | Retry aman |

Respons: `{ code, status, paymentStatus, scheduledAt, grandTotal, items[], expiresAt? }`. `code` menggantikan `invoice_number`.

## 4. Gap model data (Prisma, tambahan; semua aditif)

| Model | Isi utama | Catatan |
|---|---|---|
| `Customer` | `id, phone (unik), email?, passwordHash, name, username?, birthDate, placeOfBirth?, address, provinceId/cityId/districtId/subdistrictId, postalCode, imageDocumentId?, phoneVerifiedAt, status, createdAt` | Sesi memakai `RefreshToken`/`OtpChallenge` yang sudah ada; perlu menambah `User`-independent subject atau tabel sesi customer terpisah (keputusan implementasi di Fase 1). |
| `Patient` | `customerId, name, birthDate, gender, phone, relationship, isSelf` | `Order.patientId` sudah ada tanpa relasi. Snapshot di order tetap jadi sumber kebenaran. |
| FK `Order.customerId`, `Order.patientId` | relasi ke dua tabel di atas | Order dari booking API key lama tetap valid selama ID cocok. |
| `Voucher` | `code, type (PERCENT/FIXED), value, maxDiscount?, minOrder?, quota, perCustomerLimit, validFrom, validUntil, active, fundedBy` | Lihat C3. |
| `VoucherRedemption` | `voucherId, customerId, orderId (unik)` | Cegah pemakaian ganda. |
| `Order.discountTotal`, `Order.voucherSnapshot` | angka + JSON | `grandTotal = itemSubtotal + feeTotal - discountTotal`. |
| `Review` | `orderId (unik), customerId, providerId, rating 1-5, notes, createdAt` | Hanya untuk order `COMPLETED`; satu review per order. |
| `CustomerDevice` | `customerId, fcmToken, platform, lastSeenAt` | Dipakai worker notifikasi (kanal push baru; worker sekarang baru email). |
| `CustomerWalletEntry` | **hanya jika C2 = pertahankan wallet** | Rekomendasi: tidak dibuat. |

## 5. Pemetaan status

Dipakai untuk filter `type` di O2, ETL (Fase 6), dan adapter Flutter.

| Laravel `OrderStatusType` | NestJS `OrderStatus` + `PaymentStatus` | Filter app (`ListFilterOrderStatus`) |
|---|---|---|
| `waiting-payment` | `PENDING_APPROVAL` + `UNPAID` | `payment` |
| `waiting-confirmation` | `PENDING_APPROVAL` + `PAID` | `process` |
| `confirmed` | `CONFIRMED` | `confirmed` |
| `in-progress`, `on-process` | `IN_PROGRESS` + `visitStage NONE/ARRIVED` | `on-process` |
| `on-the-way` | `CONFIRMED`/`IN_PROGRESS` + `visitStage EN_ROUTE` | `on-the-way` |
| `complete` | `COMPLETED` | `done` |
| `cancel`, `cancel-by-user` | `CANCELLED`, `REJECTED`, `EXPIRED` | `cancel` |
| `pending` | `PENDING_APPROVAL` + `NOT_CONFIGURED` | `process` |

Perbedaan alur yang paling berpengaruh ke UI:

| Hal | Laravel | NestJS | Dampak |
|---|---|---|---|
| Urutan bayar vs approve | Bayar dulu, baru `waiting-confirmation` | Order dibuat `PENDING_APPROVAL`; bayar boleh sebelum atau sesudah approve | Layar "menunggu pembayaran" dan "menunggu konfirmasi" perlu dipetakan ulang (C1) |
| Batas respon mitra | Auto-cancel 1 jam setelah pembayaran (cron tiap 5 menit) | `ORDER_APPROVAL_EXPIRY_MODE` (default **off**), `after_creation` atau `at_visit` | Perlu nilai konfigurasi sebelum cutover |
| Order dibatalkan/ditolak setelah bayar | Saldo kembali ke wallet customer | `Refund PENDING` penuh, finance me-refund manual di dashboard Midtrans | Layar wallet customer kehilangan sumber saldo (C2) |

## 6. Bug Laravel yang tidak boleh dibawa

Semua dari pembacaan kode. Poin 1-3 belum diuji; poin 4-5 terlihat langsung.

| # | Temuan | Lokasi | Tindakan di NestJS |
|---|---|---|---|
| 1 | `HospitalService::resendOtp` mengembalikan kode OTP di respons; cek `CustomerService` untuk pola yang sama | `app/Services/HospitalService.php` | OTP tidak pernah dikembalikan; hanya lewat kanal SMS (`OTP_DEV_ECHO` hanya lokal) |
| 2 | Penarikan wallet customer: cek saldo di controller lalu `create` tanpa transaksi | `CustomerController::requestWithdraw` | Jika wallet dipertahankan, pakai transaksi + kunci baris + ledger |
| 3 | Pembatalan menambah saldo wallet tanpa idempotensi | `AutoCancelOrder`, `OrderController::updateStatus` | Refund memakai unique `(orderId, type)` seperti ledger partner |
| 4 | `dd()` tertinggal di `orderCompleted` dan `ListOrderComplate` | `OrderController`, `MitraTransactionController` | Tidak dibawa; sisi partner sudah ditulis ulang |
| 5 | Endpoint melayani siapa pun tanpa cek kepemilikan (mis. `add/doctor` menerima `hospital_id` dari body) | `routes/api.php` | Default deny + `@RequireCustomer()` + cek `order.customerId = token.sub` di tiap route order |

## 7. Keputusan

**2026-12-09: pemilik produk meminta semua rekomendasi diambil.** Dua di antaranya adalah asumsi kerja karena datanya belum ada, ditandai di kolom Status.

| ID | Keputusan | Hasil | Status | Berlaku di |
|---|---|---|---|---|
| C1 | Bayar sebelum atau sesudah faskes approve | **C: bayar dulu, faskes hanya melihat dan menyetujui order yang sudah lunas** (seperti Laravel) | Diputuskan | Fase 3. Dibuat sebagai `ORDER_PAYMENT_MODE=pay_first` (default `any` agar lingkungan lama tidak berubah; nyalakan saat cutover) |
| C2 | Wallet customer dan withdraw | **C: saldo lama dikunci dan bisa ditarik sekali, refund baru ke metode bayar asal (manual via Midtrans)** | Diputuskan, **total saldo lama belum diketahui** (Q1) | Fase 4 dan 6. Wallet customer tidak dibuat di NestJS |
| C3 | Voucher: siapa menanggung diskon | Platform menanggung; komisi dari `itemSubtotal` | **Asumsi kerja**, belum dibahas dengan bisnis | Fase 4 |
| C4 | Batal oleh customer | **Hanya sebelum faskes approve; refund penuh otomatis bila sudah dibayar.** Setelah approve: hubungi faskes | Diputuskan | Fase 3 (`POST customer/orders/{code}/cancel`) |
| C5 | Batas waktu respon faskes | **Mode baru `after_payment`: hitungan dari saat pembayaran lunas**, nilai awal 60 menit (angka Laravel, belum divalidasi) | Diputuskan | Fase 3 (`ORDER_APPROVAL_EXPIRY_MODE=after_payment`, `Order.paidAt`) |
| C6 | Cutover app | **Big-bang dengan force update, jendela sepi order.** Rollback: proxy kembali ke Laravel | Diputuskan | Fase 6 |
| C7 | Riwayat order lama | Dimigrasi, bukan diarsipkan | Diputuskan | Fase 6 |
| D1 | Nakes mandiri (`hcp`) | **Keluar dulu.** Laravel tetap hidup untuk `hcp`, jadi pensiun Laravel tertunda sampai Fase 5 | **Asumsi kerja**: rekomendasinya bersyarat pada angka Q6 dan Q8, yang belum ada. Tinjau ulang saat angkanya masuk | Fase 5, Fase 7 |
| D4 | Hasil pemeriksaan di platform | Belum diputuskan | Terbuka | O8 |
| D5 | Telekonsultasi dan chat Firestore | **Keluar dulu**; menu konsultasi disembunyikan, order konsultasi yang berjalan diselesaikan sebelum cutover | Diputuskan. Catatan di bawah tetap berlaku (ID `customerId` di Firestore, aturan akses) | Fase 5 |

Akibat C1 yang perlu diketahui: order yang belum dibayar tidak punya batas waktu (jam approval baru mulai saat bayar) dan tidak menahan slot (slot baru ditahan saat approve), jadi tidak ada yang perlu dibersihkan. Pembersihan order lama yang tidak pernah dibayar adalah keputusan terpisah dan belum dibuat.

### Temuan verifikasi D5 (2026-12-08, dari kode app)

| Temuan | Dampak |
|---|---|
| Chat = Firestore langsung dari app: koleksi `consultation/consultation-nakes/messages`, satu dokumen per ruang, pesan disimpan sebagai array `chatting`. Tidak lewat backend Laravel. | Backend NestJS tidak perlu menangani chat bila D5 = keluar atau chat tetap di Firestore. |
| `firebase_auth` ada di `pubspec.yaml` tetapi **tidak dipakai** di `lib/`. App tidak login ke Firebase. | Tidak perlu custom token Firebase untuk menjaga chat tetap jalan. Ini mengoreksi kekhawatiran saya sebelumnya. |
| Aturan keamanan Firestore tidak ada di kedua repo (`firestore.rules`, `firebase.json` tidak ditemukan), jadi tidak bisa dinilai dari sini. Karena app tidak login ke Firebase, kemungkinan akses ditentukan aturan di konsol Firebase. | Perlu dicek di konsol Firebase siapa yang boleh baca/tulis. Jika terbuka, isi chat bisa dibaca siapa pun yang punya konfigurasi app. Itu risiko yang sudah ada sekarang, terlepas dari migrasi. |
| Ruang chat dibuat di app saat pembayaran sukses (`web_view_payment_bloc.dart`), dengan `customerId` = ID numerik Laravel, `partnerId` = UUID faskes/nakes Laravel, dan `invoiceId`. Daftar chat memfilter `customerId == userId`. | **Migrasi ID memutus chat lama**: bila customer berpindah ke UUID baru, query `customerId` tidak menemukan ruang lama. Pilihan: simpan ID Laravel sebagai `legacyId` dan tetap dipakai di Firestore, atau migrasikan dokumen Firestore. Juga, `invoiceId` akan menjadi `code` NestJS, dan `partnerId` harus cocok dengan ID yang dipakai app partner. |
| Ruang chat dihapus saat konsultasi selesai (`delete()` pada dokumen). | Riwayat chat tidak tersimpan; tidak ada yang perlu dimigrasi selain ruang yang masih aktif. |

Kesimpulan D5: tidak ada jalur backend yang perlu dibuat untuk chat. Yang perlu diputuskan hanya konsistensi ID (`customerId`, `partnerId`, `invoiceId`) dan keamanan Firestore.

## 8. Di luar scope dokumen ini

- Google Maps/Places (dipanggil langsung dari app, tidak lewat backend).
- Firestore untuk chat (tetap terpisah dari backend).
- Admin web (sudah ada; hanya perlu halaman voucher dan review pada Fase 4).
- Pembuatan Snap token ke Midtrans sandbox sungguhan: belum pernah diuji (butuh server key).
- Klaim sertifikasi atau kepatuhan: tidak ada. Data pribadi customer (nomor telepon, tanggal lahir, alamat) memakai pola enkripsi/masking yang sama dengan data PIC partner, dirancang menuju kesiapan, bukan klaim kepatuhan.
