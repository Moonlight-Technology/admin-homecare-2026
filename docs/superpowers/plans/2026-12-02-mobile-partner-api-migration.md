# Rencana migrasi API app mobile partner (nakes-faskes) dari Laravel ke NestJS

Tanggal: 2026-12-02 · Status: **DRAFT, butuh keputusan di §7 sebelum implementasi**

Progres:
- 2026-12-02: Fase 0 (bug app Flutter) selesai, di luar refresh token.
- 2026-12-03: A1–A4 selesai di NestJS, yaitu `partner/auth/login|refresh|logout` (refresh token di body, sesi `MOBILE`, TTL 30 hari) dan `partner/me`. Flutter sudah punya interceptor refresh + logout revoke, tapi login app **masih ke Laravel** sampai repository login dipindah ke `partner/auth/login`.
- 2026-12-03: Sisa Fase 1 di NestJS selesai (belum diuji ke DB nyata):
  - **P1/P3** `GET|PATCH partner/facility/profile`: profil + media + PIC dalam satu respons. Aturan kunci sama dengan `clinic/profile`.
  - **P4** `FacilityMedia.category` (`MAIN_BUILDING, LOBBY, PRACTICE_ROOM, FEATURED`). Upload dan ubah tetap lewat `clinic/profile/media/*`.
  - **P6** `PUT partner/availability {acceptingBookings}`. Faskes tutup tetap tampil di katalog, slot publik kosong, booking baru ditolak, order lama jalan terus. Permission `schedule:manage`.
  - **`FacilityResponsiblePerson`**: `GET|PUT partner/facility/responsible-person`, plus admin `GET|PUT …/responsible-person` dan `POST …/reveal` (diaudit). NIK/NIP terenkripsi dan selalu ditampilkan masked. Terkunci untuk klinik saat direview dan setelah terverifikasi.
  - **A7–A8** `POST partner/auth/otp/send|verify`. Wajib login, kode di-hash (HMAC), maksimal 5 percobaan, cooldown 60 detik, maksimal 5 per jam, TTL 5 menit. Hasilnya mengisi `User.phone` + `phoneVerifiedAt`. Kode dikirim lewat outbox `PHONE_OTP_REQUESTED`, **tapi pengiriman SMS masih dikunci** oleh `notification.config.ts` sampai kontrak GoSMS dikonfirmasi (worker juga belum punya kanal SMS). `OTP_DEV_ECHO` hanya untuk lokal dan ditolak di production.
  - Kontrak berbeda dari usulan awal: verify OTP memakai `{challengeId, code}`, bukan `{phone, code, purpose}`.
- 2026-12-03: Fase 2 (A5) selesai di NestJS (belum diuji ke DB nyata):
  - `POST partner/register/facility` `{owner, facility, responsiblePerson, deviceId?, deviceName?}` membuat akun + faskes (`DRAFT`) + provider + membership owner + PIC dalam **satu transaksi**, lalu langsung mengembalikan sesi `MOBILE` + `facilityId`.
  - Alur lanjutan memakai endpoint yang sudah ada: OTP nomor owner → `GET clinic/verification` (checklist) → `clinic/documents/upload-init` → PUT signed URL → `complete` → `POST clinic/verification/submit` → masuk antrean review admin-web → approve → faskes `VERIFIED` + `ACTIVE`, `partner/me.canAcceptOrders = true`.
  - Berbeda dari usulan awal: faskes dibuat `DRAFT`, bukan `SUBMITTED`, karena submit butuh dokumen yang baru diupload setelah registrasi.
  - Seed menambah syarat dokumen `KTP_PENANGGUNG_JAWAB` (tidak wajib; operasional bisa mewajibkan di Master Data).
  - Belum dipetakan: nomor dan masa berlaku izin (`no_sio`, `since_date_sio`, `expired_date_sio`). Untuk sekarang dibaca reviewer dari dokumen izin operasional. OTP belum diwajibkan sebelum submit karena SMS masih dikunci.
- 2026-12-03: Fase 3 tidak butuh endpoint baru di NestJS. Mode faskes memakai `clinic/*` dengan token `MOBILE` (akses lewat `RequireFacility`), jadi endpoint `partner/*` versi ini **tidak dibuat** supaya tidak duplikat. Pekerjaan Fase 3 tinggal di Flutter, dengan peta berikut:

  | Laravel (app sekarang) | NestJS | Catatan untuk Flutter |
  |---|---|---|
  | `GET services` + `GET products` | `GET clinic/offerings` | Satu daftar. Jenis layanan = `modes[].mode` (`ON_SITE` / `HOMECARE`), harga = `basePrice` atau `modes[].priceOverride`, string desimal. |
  | `POST services` (kategori + jenis) | — | Tidak ada lagi. Kategori ikut `masterServiceId` dari `GET clinic/offerings/options`. |
  | `POST products {name, price, service_id}` | `POST clinic/offerings {masterServiceId, name, basePrice, durationMinutes, modes[]}` | Form perlu tambah pilihan layanan master dan durasi. `visitFee` opsional per mode. |
  | `PUT products/{id} {…, is_active}` | `PATCH clinic/offerings/{id}` + `POST …/publish` / `…/unpublish` | `is_active` jadi publish/unpublish. Hapus memakai `POST …/archive`. Hanya offering `PUBLISHED` di faskes aktif yang muncul di `public/facilities/{id}/offerings`. |
  | `GET hcf/doctors/{uuid}` | `GET clinic/practitioner-affiliations` | Tidak perlu uuid di path; faskes diambil dari token. |
  | `POST hcf/add/doctor {hospital_id, name, …}` | `POST clinic/practitioners/lookup {strNumber}` lalu `POST clinic/practitioner-affiliations {practitionerId}` atau `{practitioner: {…, credentials: [STR]}}` | Form wajib tambah jenis nakes dan nomor STR. `hospital_id` dihapus (celah keamanan Laravel §6.2). Afiliasi berstatus diajukan sampai diverifikasi admin. |
  | `POST services` tipe `consultation` | — | Menunggu D5 (telekonsultasi). Sampai diputuskan, sembunyikan pilihan Konsultasi di mode faskes. |

  Mode nakes mandiri (`partner/offerings` untuk practitioner) tetap di Fase 6, menunggu D1.
- 2026-12-03: Flutter `nakes-faskes` (branch `feat/nest-backend-migration`) memakai NestJS di balik flag `--dart-define-from-file=env/dev-nest.json`. Repository menerjemahkan JSON NestJS ke model Laravel lama (`nest_adapter.dart`), jadi bloc dan UI tidak berubah. Sudah pindah: login, profil, buka/tutup, logo/galeri, layanan + durasi, tenaga medis (daftar + tambah dengan jenis nakes dan STR), registrasi faskes (akun + PIC → dokumen → submit verifikasi). Capability klinik diisi default `RAWAT_JALAN` karena app belum punya pilihannya.
- 2026-12-04: Fase 4 tanpa keputusan selesai:
  - NestJS: `Order.visitStage` (`NONE → EN_ROUTE → ARRIVED`), `POST partner/orders/:id/depart`, `…/arrival/upload-init` + `…/arrive` (foto bukti wajib, koordinat opsional), `…/location` (posisi terakhir saja, rate limited). `GET clinic/orders` kini mengembalikan `visitStage` dan menerima filter `visitStage` serta `statusIn`.
  - Flutter: daftar konfirmasi/dikonfirmasi/proses/dalam perjalanan/selesai/dibatalkan, approve/tolak, detail, berangkat, foto tiba, dan GPS memakai NestJS. Nomor invoice di app = kode order NestJS.
  - Belum: O6 hasil pemeriksaan (menunggu **D4**, app menampilkan pesan), aturan assign (**D8**, sekarang wajib seperti `start`), keuangan Fase 5.
- 2026-12-03: Fase 1–4 sudah diuji ke PostgreSQL nyata lewat `SMOKE_ONLY_PARTNER=1` (96 cek, schema acak, lihat `apps/api/test/smoke/README.md`). Tidak ada bug backend; belum tercakup: wallet/review (belum ada), MinIO nyata, dan SMS.
- 2026-12-03: Flutter: dialog alasan tolak/batal order (minimal 5 karakter, dikirim sebagai `reason` ke `clinic/orders/{id}/reject`) selesai, dengan widget test.
- 2026-12-03: Fase 5 (payment, wallet, withdraw) selesai di NestJS dan diuji ke PostgreSQL nyata (`SMOKE_ONLY_FINANCE=1`, 95 cek). Keputusan yang dipakai (D2/D3, disetujui pengguna: Midtrans dulu, komisi diatur dari master data):
  - **Payment**: Midtrans Snap. Customer app (server-to-server, `BOOKINGS_API_KEY`) memanggil `POST bookings/:code/payment` untuk token; Midtrans memanggil `POST payments/midtrans/notification` (signature SHA512 + cek nominal). `Order.paymentStatus` hanya jadi `PAID` dari notifikasi itu. Customer membayar **sebelum** partner approve (boleh saat `PENDING_APPROVAL` atau `CONFIRMED`).
  - **Wallet**: `LedgerEntry` bertanda per provider. Order menghasilkan `EARNING` (= `grandTotal`) dan `COMMISSION` (negatif) saat **COMPLETED dan PAID**, urutannya bebas, idempoten (unique order+type), aman terhadap balapan. `GET partner/wallet` (`balance` = `available` + `pendingWithdrawal`), `GET partner/wallet/ledger`. Permission `wallet:read` / `wallet:withdraw` (owner saja, staf tidak).
  - **Komisi**: satu persen untuk faskes dan nakes, default **10%**, diubah lewat `PUT admin/finance/settings` (`finance:manage`; operator hanya `finance:read`). Persen yang dipakai disimpan di entry, jadi perubahan tidak mengubah riwayat. Minimal withdraw default **Rp50.000**.
  - **Withdraw**: `POST partner/withdrawals {amount, bankName, accountHolder, accountNumber}` langsung menahan dana (`WITHDRAWAL_HOLD`); satu request PENDING pada satu waktu. Admin: `GET admin/withdrawals`, `POST …/reveal` (nomor rekening lengkap, diaudit), `…/approve {transferReference}` (transfer manual sudah dilakukan, status `PAID`), `…/reject {reason}` (dana dilepas). Nomor rekening terenkripsi, selalu tampil masked.
  - **Refund** (default yang dipilih, belum dikonfirmasi bisnis): order `PAID` yang jadi `REJECTED` / `CANCELLED` / `EXPIRED` otomatis membuat satu `Refund` penuh berstatus `PENDING` (order jadi `REFUND_PENDING`); termasuk bila pembayaran baru masuk setelah order berakhir. `NO_SHOW` **tidak** direfund. Sistem tidak memanggil API refund Midtrans: finance me-refund di dashboard Midtrans lalu mencatat referensinya lewat `POST admin/refunds/:id/complete` (order jadi `REFUNDED`). Daftar: `GET admin/refunds`. Notifikasi refund/chargeback dari Midtrans tetap hanya dicatat audit. Order yang sudah `COMPLETED` tidak bisa direfund lewat alur ini.
  - **Belum**: (1) refund otomatis via API Midtrans dan kebijakan refund parsial/NO_SHOW. (2) Pembuatan Snap token belum diuji ke Midtrans sandbox sungguhan (butuh server key). (3) (selesai, lihat di bawah). (4) Review (P7) dan wallet nakes mandiri (Fase 6). (5) Notifikasi ke partner saat withdraw dibayar/ditolak.
- 2026-12-03: Flutter `nakes-faskes` memakai wallet NestJS di balik flag `nest`: saldo (yang bisa ditarik, dana tertahan dicatat di bawahnya), daftar pendapatan (satu baris per order, sudah dipotong komisi), ajukan penarikan, dan riwayat penarikan (status Menunggu/Berhasil/Ditolak, rekening masked). Nominal diketik sebagai rupiah penuh. Belum diuji ke server dev karena Fase 5 belum dideploy; pesan error validasi dari API masih berbahasa Inggris.
- 2026-12-03: admin-web punya halaman **Keuangan** (`/admin/finance`, menu butuh `finance:read`; aksi butuh `finance:manage`) dengan tiga tab: Penarikan (antrean, lihat rekening lengkap dengan audit, tandai dibayar + referensi transfer, tolak + alasan), Refund (catat refund + referensi Midtrans) dan Pengaturan (komisi dan minimal penarikan). Diuji di browser dengan fixture (`preview/flow-finance.mjs`, 38 cek di 1440 dan 390 px); belum diuji ke API sungguhan.

Sumber yang dibaca:
- App Flutter `nakes-faskes`: `lib/config/data/network/canonical_path.dart`, `lib/config/repositories/*`, `lib/config/models/*`
- Backend lama Laravel `nakes-backend`: `routes/api.php`, controller/service/resource di `app/`
- Backend baru `Nakes/apps/api`: `prisma/schema.prisma`, `docs/API_ENDPOINTS.md`

Istilah:
- **faskes** = fasilitas kesehatan, di Laravel disebut `hcf`/Hospital, di NestJS `Facility`.
- **nakes** = tenaga kesehatan mandiri, di Laravel `hcp`/Doctor, di NestJS `Practitioner` (`ProviderType.INDEPENDENT_PRACTITIONER`).

---

## 1. Ringkasan

- App partner memakai **36 endpoint Laravel**, belum termasuk Google Maps. Dari jumlah itu, 3 tidak terpakai (dead code) dan 1 dipanggil dengan path yang salah.
- Dari fitur yang dipakai app, NestJS sekarang baru mencakup sekitar **30%**: login (hanya web), profil klinik, offerings, daftar/approve/reject order, dan affiliation tenaga medis.
- **Belum ada di NestJS sama sekali:**
  - Auth untuk mobile
  - Register + OTP lewat SMS
  - Login nakes mandiri
  - Status buka/tutup
  - Tahap kunjungan (berangkat → tiba → selesai)
  - Hasil pemeriksaan
  - Posisi GPS
  - Wallet, income, withdraw
  - Review
  - Model **Customer**. `Order.customerId` belum punya relasi.
- Kontrak Laravel **jangan disalin apa adanya**. Ada celah keamanan dan bug uang yang serius (lihat §6).

**Pendekatan yang direkomendasikan:**
1. Buat namespace baru **`/api/v1/partner/*`** di NestJS dengan konvensi NestJS (§2).
2. Tulis ulang layer `repositories` + `models` di Flutter. Bloc dan UI sebagian besar bisa tetap.
3. App versi lama tetap mengarah ke Laravel sampai cutover dengan *force update*.
4. Tidak membuat lapisan kompatibilitas yang meniru Laravel, karena bentuk response Laravel tidak konsisten dan penuh bug.

---

## 2. Konvensi lintas endpoint (perubahan di NestJS dan Flutter)

| Topik | Laravel / app sekarang | Usulan NestJS `partner/*` | Perubahan di Flutter |
|---|---|---|---|
| Token | JWT HS256, TTL efektif 60 menit, tanpa refresh. App tidak pernah refresh dan mengabaikan `expired_at`. | Access JWT 15 menit + **refresh token opaque di body** (bukan cookie), dirotasi dengan reuse detection. Memakai ulang model `RefreshToken` (family) dengan `clientType=MOBILE` dan `deviceId`. | Tambah interceptor Dio: kirim Bearer, refresh saat 401, simpan token di `flutter_secure_storage` (bukan SharedPreferences). |
| Logout | Hanya `clearAll()` lokal | `POST partner/auth/logout` untuk revoke refresh token | Panggil endpoint saat logout |
| Mode faskes/nakes | Dipilih dari toggle di layar login (client) | Ditentukan **server** dari membership. Response `me` mengembalikan `providerType: FACILITY \| INDEPENDENT_PRACTITIONER` dan `facilityId`/`practitionerId`. | Repository memilih path dari `me`, bukan dari toggle |
| Envelope sukses | `{meta:{message,code,error}, data}`, kecuali OTP | Objek langsung, list `{items,page,limit,total}` (sama seperti admin API) | Ganti parsing `data` |
| Envelope error | `{message,code,error,detail}`, OTP `{error}` | `{code, message, details, requestId}`, validasi `422 VALIDATION_FAILED` + `details.fields` | App sudah membaca top-level `message`, tinggal tambah `code` |
| Kode sukses | App **hanya** menerima `200` | Nest mengembalikan 201 untuk POST | **Ubah bloc** supaya menerima 2xx. Jangan memaksa backend selalu 200. |
| ID | int + `uuid` | UUID string | Semua model Dart: `id` int → String |
| Uang | string/int/decimal campur | `Decimal(14,2)` diserialisasi sebagai **string** `"150000.00"` | Parse ke `num`/`Decimal` di satu tempat |
| Upload file | Multipart langsung, PUT dipalsukan lewat `_method` | Pola yang sudah ada: `upload-init` → PUT signed URL (MinIO) → `complete`. Untuk foto kecil (tiba di lokasi, dokumentasi hasil) boleh multipart langsung ke endpoint partner, maksimal 5 MB. | Helper upload dua langkah |
| Pagination | Tidak ada | `page`/`limit` di semua list | Infinite scroll, atau sementara `limit=100` |
| Method | POST + `_method=PUT` | PATCH/POST asli | Hapus `_method` |

Implikasi di guard NestJS: tambahkan scope membership baru (misalnya `MembershipScope.PRACTITIONER`) atau resolusi provider dari `Practitioner.userId`, supaya nakes mandiri bisa memakai `@RequireProvider(...)`.

---

## 3. Inventaris endpoint

Kolom **NestJS sekarang**:
- ✅ ada dan bisa dipakai
- 🟡 ada tapi perlu penyesuaian
- ❌ belum ada

Endpoint usulan memakai prefix `/api/v1`.

### 3.1 Auth & registrasi

| # | Laravel (dipakai app) | Request | Field response yang dibaca UI | NestJS sekarang | Endpoint usulan |
|---|---|---|---|---|---|
| A1 | `POST hcf/login`, `POST hcp/login` | `{email,password}` | `token, id, name, uuid, account_type` | 🟡 `POST auth/login` (refresh via cookie, untuk web) | `POST partner/auth/login` → `{accessToken, refreshToken, expiresIn, user, provider}` |
| A2 | (tidak ada) | | | ❌ | `POST partner/auth/refresh` `{refreshToken}` |
| A3 | (tidak ada) | | | ❌ | `POST partner/auth/logout` |
| A4 | (tidak ada) | | | 🟡 `GET me` | `GET partner/me` → user + provider + status verifikasi/operasional |
| A5 | `POST hcf/register` (multipart: data faskes + CEO + file ktp/sio/nib/logo) | lihat §4.1 | hanya status 200 | 🟡 `POST clinic-registration` (tanpa data CEO, dokumen lewat alur terpisah) | `POST partner/register/facility` → user + facility `SUBMITTED`. Dokumen lewat `clinic/documents/upload-init/complete`. |
| A6 | `POST hcp/register` (multipart: data nakes, pengalaman, file ktp/sertifikat/str/sip) | lihat §4.1 | hanya status 200 | ❌. Practitioner sekarang hanya dibuat oleh admin atau klinik. | `POST partner/register/practitioner` → user + practitioner `SUBMITTED` + credential STR/SIP |
| A7 | `POST hcf/verify-otp`, `POST hcp/verify-otp` | `{mobile, otp}` | top-level `message` | ❌. GoSMS baru sebatas adapter, OTP belum aktif. | `POST partner/auth/otp/verify` `{phone, code, purpose}` → menandai `phoneVerifiedAt` |
| A8 | `GET hcf/resend-otp?mobile=`. Untuk hcp app **salah memanggil** `GET hcp/verify-otp`. | query `mobile` | `meta.message` | ❌ | `POST partner/auth/otp/send` `{phone, purpose}` dengan rate limit |
| A9 | `GET services/category` | — | `id, name, service_type_id, subcategories[]` | 🟡 `GET public/master-options` (facility types, practitioner types, service categories) | Pakai `public/master-options` |

### 3.2 Akun & profil

| # | Laravel | Request | Field response yang dibaca UI | NestJS sekarang | Endpoint usulan |
|---|---|---|---|---|---|
| P1 | `GET hcf/profile` | — | `name, phone, email, address, no_sio, image_url, images[{type,image_url}], ceo{name,nik,nip,phone,address,last_education}, status_available` | 🟡 `GET clinic/profile`, `GET clinic/profile/media` (tanpa CEO, `status_available`, dan tipe galeri) | `GET partner/facility/profile` (gabungan profil + media + PIC + status) |
| P2 | `GET hcp/profile` | — | `name, phone, email, last_education, college_name, image, status_available` | ❌ | `GET partner/practitioner/profile` |
| P3 | `PUT hcf` (multipart: name, address, no_sio, email, phone, image) | | (diabaikan) | 🟡 `PATCH clinic/profile` | `PATCH partner/facility/profile`. Email dan nomor izin sebaiknya hanya bisa diubah lewat re-verifikasi. |
| P4 | `PUT hcf` dengan `images[i][type,file]` (galeri: `gedung_utama, lobby, praktek, unggulan`) | | | 🟡 `clinic/profile/media/*` (LOGO/PHOTO, tanpa kategori) | Pakai endpoint media + tambah field `category` di `FacilityMedia` |
| P5 | `PUT hcp` (name, phone, last_education, email, image) | | | ❌ | `PATCH partner/practitioner/profile` |
| P6 | `PUT hcf/status-available`, `PUT hcp/status-available` | `{latitude, longitude, status_available:0\|1}` | — | ❌ | `PUT partner/availability` `{available:boolean, latitude?, longitude?}` |
| P7 | `GET reviews` | — | `rating, reviews[{rating, notes, created_at}]` | ❌ | `GET partner/reviews` → `{averageRating, total, items[]}` |

### 3.3 Layanan & produk

Di Laravel ada dua tingkat:
- **service** (jenis: `homecare` / `ots` / `consultation`)
- **product** (item + harga)

Di NestJS satu `ServiceOffering`, dengan `OfferingMode` (`ON_SITE` / `HOMECARE`) dan harga per mode.

| # | Laravel | Request | Field response yang dibaca UI | NestJS sekarang | Endpoint usulan |
|---|---|---|---|---|---|
| S1 | `GET services` | — | `id, name, service_type, is_active, products[]` | 🟡 `GET clinic/offerings` | `GET partner/offerings` (hanya untuk provider yang login, faskes maupun nakes) |
| S2 | `POST services` | `{service_category_id, name, type, product_ids:[]}` | — | 🟡 | Tidak perlu terpisah. Jenis layanan menjadi `modes[]` di offering. |
| S3 | `GET products` | — | `id, name, price, is_active, services[0].services_type` | 🟡 | `GET partner/offerings` (sama dengan S1) |
| S4 | `POST products` | `{name, price, service_id}` | — | 🟡 `POST clinic/offerings` (wajib `masterServiceId`, `durationMinutes`) | `POST partner/offerings` |
| S5 | `PUT products/{id}` | `{name, price, is_active, service_id}` | — | 🟡 `PATCH` + `publish`/`unpublish` | `PATCH partner/offerings/{id}`, `POST .../publish`, `.../unpublish` |

Gap utama: nilai `consultation` (telekonsultasi) **tidak ada** di `FulfillmentMode`. Perlu ditambah `TELECONSULT` atau diputuskan di luar scope (§7).

### 3.4 Tenaga medis (khusus faskes)

| # | Laravel | Request | Field response yang dibaca UI | NestJS sekarang | Endpoint usulan |
|---|---|---|---|---|---|
| M1 | `POST hcf/add/doctor` | `{hospital_id, name, email, phone, address, postal_code, last_education, college_name}` | — | 🟡 `POST clinic/practitioner-affiliations`, yang **wajib** jenis nakes dan STR | `POST partner/facility/practitioners`, versi sederhana dari affiliation. Form app perlu tambah *jenis nakes* dan *nomor STR*. |
| M2 | `GET hcf/doctors/{uuid}` | — | `id, name, email, phone, last_education, college_name` | ✅ `GET clinic/practitioner-affiliations` | Sama, dengan field status verifikasi |

### 3.5 Order dan kunjungan

Alur status di Laravel: `waiting-confirmation → confirmed → on-the-way → on-process → complete`, dengan cabang `cancel`.

Alur di NestJS: `PENDING_APPROVAL → CONFIRMED → IN_PROGRESS → COMPLETED`, dengan cabang `REJECTED` / `CANCELLED` / `NO_SHOW`.

| # | Laravel | Request | Field response yang dibaca UI | NestJS sekarang | Endpoint usulan |
|---|---|---|---|---|---|
| O1 | `GET orders/verifications` | — | `invoice_number, service_type, date_consultation, time_consultation, total_order, complaint, customer.name, patient_name, status` | ✅ `GET clinic/orders?status=PENDING_APPROVAL` | `GET partner/orders?status=PENDING_APPROVAL` |
| O2 | `GET hcf/orders?type=confirmed\|process\|on-the-way\|done`, `GET hcp/orders` | | `customer_name, service_type, date/time, total_order, status, invoice_number, complaint` | 🟡 filter berdasarkan `status` saja | `GET partner/orders?status=&visitStage=`. **Tambah filter dibatalkan** (app sekarang memakai ulang `done` untuk tab "Dibatalkan"). |
| O3 | `PUT orders/update-status/{inv}` | `{status: approve\|cancel}` | — | ✅ `POST clinic/orders/{id}/approve`, `/reject` (wajib alasan) | `POST partner/orders/{id}/approve`, `/reject`. App perlu dialog alasan. |
| O4 | `PUT orders/update-status-process/{inv}` `status=on-the-way` | | — | ❌. Yang ada hanya `start` → `IN_PROGRESS`. | `POST partner/orders/{id}/depart` → `IN_PROGRESS` + `visitStage=EN_ROUTE` |
| O5 | `PUT orders/update-status-process/{inv}` `status=on-process` + foto `file` | | — | ❌ | `POST partner/orders/{id}/arrive` (foto bukti tiba + koordinat) → `visitStage=ARRIVED` |
| O6 | `POST orders/result/{inv}` (multipart: name, executor_name, age, diagnosis, weight, height, complaint, additional_service, blood_pressure, heart_rate, body_temperature, respiration + foto `documentation`) | | — | ❌. Spec §7 melarang data klinis di `OrderItem.performedMeta`. | `POST partner/orders/{id}/result` → buat `VisitReport` lalu `complete`. **Butuh keputusan kebijakan data klinis (§7).** |
| O7 | `GET orders/{inv}` | — | Proses: `status, latitude, longitude, name_patient`. Selesai: `review[]{medic_name, rating, notes, vital signs}`. | 🟡 `GET clinic/orders/{id}` (tanpa koordinat terpisah, hasil, dan review) | `GET partner/orders/{id}`. `addressSnapshot` wajib berisi `lat/lng`, ditambah `visitReport` dan `review`. |
| O8 | `POST position/{inv}` | `{latitude, longitude}` (dikirim terus-menerus selama on-the-way) | `{latitude, longitude}` | ❌ | `POST partner/orders/{id}/location`, throttle di app (misalnya 10 detik / 20 m). Disimpan sebagai *last known* di DB/Redis, TTL selama kunjungan. |
| O9 | `PUT orders/completed-order/{inv}` | | | — tidak dipakai app partner | Digabung ke O6 |
| O10 | `POST orders/{inv}` (`doSetLocation`) | | | **DEAD**: route tidak ada, tidak dipanggil UI | Hapus dari app |
| O11 | `GET customer/orders?type=process` | | | **DEAD**: butuh token customer | Hapus dari app |

Bagian yang tetap memakai fitur NestJS dan perlu dipasang di app:
- **Assignment tenaga medis** (`assignable-practitioners`, `assignments`). Faskes wajib menugaskan nakes sebelum `start`/`depart`. Laravel tidak punya ini, jadi perlu **layar baru** di app atau aturan auto-assign untuk nakes mandiri.
- `reschedule` dan `no-show`, bersifat opsional untuk fase 1.

### 3.6 Keuangan

| # | Laravel | Request | Field response yang dibaca UI | NestJS sekarang | Endpoint usulan |
|---|---|---|---|---|---|
| F1 | `GET wallet` | — | `balance` | ❌ | `GET partner/wallet` → `{balance, pendingWithdrawal, available, currency}` |
| F2 | `GET mitra/income` | — | `invoice_number, service_type, date, total_order, patient_name`. **Endpoint Laravel rusak** (ada `dd()`). | ❌ | `GET partner/wallet/ledger` (kredit/debit per order, komisi, withdraw) |
| F3 | `POST mitra/widthdraw` | `{account_name, account_number, bank_name, total_amount}` | — | ❌ | `POST partner/withdrawals`. Dana **langsung di-hold** di ledger. |
| F4 | `GET hcf/withdraws` (juga dipakai mode nakes) | — | `account_name, account_number, bank_name, total_amount, created_at, status` | ❌ | `GET partner/withdrawals` |
| F5 | (CMS Laravel) approve/reject withdraw | | | ❌ | `GET/POST admin/withdrawals/{id}/approve\|reject` + layar di admin-web |

Laravel tidak memakai `POST wallet` (dan endpoint itu selalu error 500). Wallet dibuat otomatis oleh server.

---

## 4. Detail kontrak yang perlu dipertahankan

### 4.1 Field registrasi yang dikirim app

**Faskes (A5):**
- Akun: `name, email, password, phone`
- Kategori: `account_type` (kategori faskes), `account_type_detail` (subkategori)
- Izin: `no_sio, since_date_sio, expired_date_sio`
- Lokasi: `address, postal_code, latitude, longitude`
- PIC/CEO: `ceo_name, ceo_nik, ceo_nip, ceo_phone, ceo_address, ceo_dob (Y-m-d), ceo_education, ceo_gender (male|female)`
- File: `sio_file, nib_file, ktp_file, image` (logo)

Pemetaan ke NestJS:
- `account_type` → `facilityTypeId`
- `account_type_detail` → `clinicClassId` / capabilities
- Data CEO → **model baru** `FacilityResponsiblePerson`. NIK dan NIP dienkripsi seperti `PractitionerCredential`.
- File → `Document` dengan `DocumentRequirement` kode `SIO`, `NIB`, `KTP_PIC`

**Nakes (A6):**
- Akun: `name, email, password, phone, gender`
- Kategori: `account_type` (jenis nakes)
- Lokasi: `address, latitude, longitude`
- Pendidikan: `last_education, college_name`
- Pengalaman: `company_name, position, length, description`
- Nomor dokumen: `no_ktp, no_certificate, no_str, no_sip` + tanggal SIP (`since_date_sio, expired_date_sio`)
- File: `ktp_file, certificate, str, sip`

Pemetaan ke NestJS:
- `account_type` → `practitionerTypeId`
- STR/SIP → `PractitionerCredential` (sudah ada, terenkripsi)
- Pengalaman → model baru `PractitionerExperience`, atau opsional di fase 1
- Hapus field sampah dari app: `collage_name` (typo), `no_sio="1"`, `postal_code="2"`, `city_id="1"`

Setelah registrasi nakes, app otomatis membuat dua service: "Homecare/Kunjungan" dan "Konsultasi". Di NestJS ini **bukan** tugas client. Offering default dibuat server saat practitioner diverifikasi, atau nakes membuatnya sendiri.

### 4.2 Bentuk response order partner (usulan)

```jsonc
// GET partner/orders/{id}
{
  "id": "uuid", "code": "NKS-2026-000123", "status": "IN_PROGRESS", "visitStage": "EN_ROUTE",
  "mode": "HOMECARE", "scheduledAt": "2026-12-03T02:00:00.000Z", "timezone": "Asia/Jakarta",
  "patient": { "name": "…", "gender": "FEMALE", "birthDate": "1990-01-01", "phone": "…" },  // dari patientSnapshot
  "customer": { "id": "uuid", "name": "…" },
  "address": { "line": "…", "latitude": -6.2, "longitude": 106.8, "note": "…" },          // dari addressSnapshot
  "complaint": "…",
  "items": [{ "id": "uuid", "name": "…", "price": "150000.00", "status": "PENDING" }],
  "itemSubtotal": "150000.00", "feeTotal": "25000.00", "discountTotal": "0.00", "grandTotal": "175000.00",
  "assignments": [{ "practitionerId": "uuid", "name": "…" }],
  "visitReport": null,          // terisi setelah result
  "review": null                // { rating, notes, createdAt }
}
```

Catatan dari app saat ini yang perlu dipenuhi:
- Field `complaint` (keluhan) belum ada di `Order`. Tambah kolom, atau taruh di `patientSnapshot`.
- Laravel memiliki `amount` (setelah diskon) dan `total_order` (sebelum diskon), dengan nama yang terbalik. NestJS memakai `grandTotal` dan `discountTotal` yang eksplisit.
- Koordinat tujuan pasien harus number. Laravel mengirim string, dan pernah menyimpan latitude ke kolom longitude.

### 4.3 Hasil kunjungan (O6)

Field dari app: `name, executor_name, age, diagnosis, weight, height, complaint, additional_service, blood_pressure, heart_rate, body_temperature, respiration`, plus foto `documentation`. Semuanya **data klinis**, jadi sebaiknya:
- disimpan di tabel terpisah `VisitReport`, terenkripsi per kolom atau minimal at-rest,
- hanya bisa dibaca provider pemilik order dan customer pemilik order (admin harus lewat izin khusus + audit),
- tidak masuk `AuditLog` dalam bentuk plaintext.

---

## 5. Gap model data (Prisma)

| Model / perubahan | Keterangan |
|---|---|
| `Customer` (+ `Patient`) | Saat ini `Order.customerId`/`patientId` tidak punya relasi. Wajib ada sebelum app customer ikut pindah. Untuk app partner, minimal ada `customer.name`. |
| `User.phone`, `User.phoneVerifiedAt` | Untuk login/OTP partner |
| `OtpChallenge` | `phoneHash, purpose, codeHash, expiresAt, attempts, consumedAt`. Kode disimpan sebagai **hash**, maksimal 5 percobaan, rate limit kirim. |
| `RefreshToken.clientType`, `deviceId`, `deviceName` | Sesi mobile |
| Membership atau resolusi provider untuk practitioner | Supaya nakes mandiri bisa login dan punya permission |
| `Facility.isAvailable`, `Practitioner.isAvailable` + `lastLatitude/lastLongitude` | Status buka/tutup (P6) |
| `FacilityMedia.category` | `MAIN_BUILDING, LOBBY, PRACTICE_ROOM, FEATURED` |
| `FacilityResponsiblePerson` | Data CEO/PIC (NIK dan NIP terenkripsi) |
| `PractitionerExperience` | Opsional |
| `Order.visitStage` (`NONE, EN_ROUTE, ARRIVED`), `Order.complaint`, `Order.discountTotal`, `arrivalPhotoDocumentId`, `departedAt`, `arrivedAt` | Tahap kunjungan homecare |
| `VisitReport` | Hasil pemeriksaan (§4.3) |
| `OrderLocationPing` atau cache last-known | Tracking GPS; cukup menyimpan posisi terakhir + timestamp |
| `Review` | `orderId (unique), customerId, providerId, rating 1–5, notes`; rata-rata disimpan di `Provider` |
| `Wallet` (per provider) + `WalletLedgerEntry` (append-only) | Saldo = hasil turunan dari ledger, bukan kolom yang diedit. Tipe entri: `ORDER_EARNING`, `PLATFORM_COMMISSION`, `WITHDRAWAL_HOLD`, `WITHDRAWAL_RELEASE`, `WITHDRAWAL_PAID`, `ADJUSTMENT`. Semua `Decimal(14,2)`. |
| `WithdrawalRequest` | `status PENDING/APPROVED/REJECTED/PAID`, rekening tujuan (nomor rekening dienkripsi), `reviewedBy`, alasan |
| `FulfillmentMode.TELECONSULT` | Hanya jika konsultasi masuk scope (§7) |
| `PaymentStatus` diperluas | Ikut keputusan payment. Perlu ada sebelum wallet bisa dikredit, karena uang hanya masuk dari order yang sudah **dibayar**. |

---

## 6. Bug di Laravel yang **tidak boleh** dibawa ke NestJS

1. **Banyak route tanpa middleware auth.** `authUser()` menerima token jenis apa pun, misalnya token customer bisa membaca `hcf/orders`.
2. **Tidak ada pengecekan kepemilikan** di `orders/{inv}`, `orders/result`, `position`, dan `hcf/add/doctor` (`hospital_id` diambil dari body). Siapa pun bisa menyelesaikan order milik orang lain.
3. **`PUT hcp` menyimpan seluruh input mentah** (mass assignment). Nakes bisa mengubah `status` (approve diri sendiri) dan `password` tanpa hash.
4. **`GET reviews` membocorkan hash password.**
5. **Bug uang:**
   - Approve order malah me-refund customer (perbandingan enum vs string).
   - Scheduler me-refund order yang belum dibayar.
   - Komisi dipotong lewat endpoint yang dipanggil client.
   - Ada `dd()` di jalur faskes dan di `mitra/income`.
   - Lookup wallet mengabaikan tipe mitra.
   - `decimal(8,2)` overflow untuk nominal di atas Rp 999.999.
   - Withdraw tidak menahan dana.
6. **Masalah OTP:**
   - Resend hcf error 500.
   - Resend hcp **mengembalikan kode OTP di response**.
   - Verify tidak mengecek purpose dan tidak menandai akun terverifikasi.
7. **Login tidak mengecek status approval admin.** NestJS harus membedakan "boleh login tapi belum aktif" (dengan `verificationStatus` di `me`) dan "tidak boleh menerima order".
8. **Webhook Midtrans tanpa verifikasi signature.**
9. **Posisi GPS disimpan dengan `Cache::remember`**, sehingga posisi pertama tidak pernah terganti selama 10 menit.

---

## 7. Keputusan yang dibutuhkan sebelum implementasi

| # | Pertanyaan | Dampak |
|---|---|---|
| D1 | **Nakes mandiri (hcp)** ikut fase 1, atau faskes dulu? Spec admin web menyebut "independent nakes mobile interface" di luar scope. | Jika ikut: perlu registrasi practitioner, membership practitioner, dan assignment otomatis ke diri sendiri. |
| D2 | **Payment**: tetap Midtrans? Kapan order dianggap lunas? Apakah customer membayar sebelum faskes approve? | Menentukan kapan wallet dikredit; prasyarat F1–F5 |
| D3 | **Komisi platform**: berapa persen, dipotong kapan (saat order selesai)? Apakah sama untuk faskes dan nakes? | Desain ledger |
| D4 | **Hasil pemeriksaan** (diagnosis, tanda vital) boleh disimpan di platform? Siapa yang boleh membaca? | Spec §7 sekarang melarang data klinis. Perlu revisi spec + enkripsi. |
| D5 | **Telekonsultasi**: masuk scope? Chat sekarang memakai Firestore, terpisah dari backend. | `FulfillmentMode` dan alur order konsultasi |
| D6 | **Strategi cutover**: big-bang (customer + partner pindah bersamaan) atau bertahap? | Jika bertahap: order harus disinkronkan dari Laravel ke NestJS. Rekomendasi: **big-bang per kota/wilayah atau saat order sedang sepi**, dengan force update. |
| D7 | **Migrasi data**: akun partner lama dimigrasi (password bcrypt bisa diverifikasi argon2? Rehash saat login pertama) atau semua daftar ulang? Saldo wallet lama harus dibawa. | Script ETL MySQL → PostgreSQL |
| D8 | **Faskes wajib assign nakes** sebelum berangkat (aturan NestJS sekarang)? | Perlu layar baru di app |

---

## 8. Urutan pengerjaan

Setiap fase punya kriteria selesai.

**Fase 0: Persiapan (tidak mengubah perilaku)**
- Perbaiki bug app yang terpisah dari migrasi:
  - resend OTP nakes
  - hapus dead code (`getListProcessTransaction`, `doSetLocation`, `RegisterRepository.doLoginNakes`)
  - terima status 2xx
- Abstraksikan `ServiceNetwork`: interceptor auth, base URL dari `--dart-define` (dev/staging/prod), dan model error tunggal.
- Selesai bila: app tetap jalan di Laravel dan semua test lulus.

**Fase 1: Auth mobile + profil faskes**
- NestJS: A1–A4, A7–A8 (`OtpChallenge` + GoSMS aktif), P1, P3, P4, P6, dan `FacilityResponsiblePerson`.
- Flutter: repository baru untuk login/profil di belakang *feature flag* backend.
- Selesai bila: faskes yang sudah dimigrasi bisa login, refresh token, melihat dan mengubah profil, serta mengubah status buka di staging.

**Fase 2: Registrasi faskes + dokumen**
- NestJS: A5 (memakai ulang clinic-registration + upload dokumen MinIO).
- Selesai bila: registrasi dari app masuk ke antrean review admin-web, dan setelah di-approve, faskes bisa login dan statusnya aktif.

**Fase 3: Offerings + tenaga medis**
- NestJS: S1–S5 (`partner/offerings`), M1–M2.
- Flutter: ubah layar layanan/produk menjadi satu offering dengan mode dan harga.
- Selesai bila: offering yang dibuat dari app muncul di `public/facilities/{id}/offerings`.

**Fase 4: Order dan kunjungan**
- NestJS: O1–O8, `visitStage`, `VisitReport` (setelah D4), lokasi, dan assignment (D8).
- Selesai bila: alur lengkap di staging berjalan: booking (via `POST bookings`) → approve → assign → depart → location → arrive (foto) → result → `COMPLETED`, dengan test e2e di NestJS.

**Fase 5: Payment, wallet, withdraw, review** (setelah D2, D3)
- NestJS: ledger, F1–F5, review, layar approve withdraw di admin-web.
- Selesai bila: setiap order lunas yang selesai menghasilkan entri ledger earning + komisi, withdraw menahan dana, dan approve/reject admin tercatat di audit.

**Fase 6: Nakes mandiri** (jika D1 = ya): A6, P2, P5, mode practitioner di semua endpoint `partner/*`.

**Fase 7: Migrasi data + cutover** (D6, D7)
- Script ETL: hospitals → users + facilities + memberships; doctors → users + practitioners; services/products → offerings; wallets → saldo awal ledger (`ADJUSTMENT` dengan referensi saldo lama); order yang masih berjalan diselesaikan dulu di Laravel.
- Dry-run di staging, cek rekonsiliasi saldo (total saldo Laravel = total ledger NestJS).
- Rilis app versi baru + force update, lalu Laravel diubah menjadi read-only.

---

## 9. Lampiran: masalah di app Flutter yang perlu diperbaiki saat menulis ulang repository

- Hanya status `200` yang dianggap sukses. Status 201/204 membuat UI terus loading.
- Tidak ada refresh token. 401 hanya menampilkan toast, tidak logout.
- Header `Authorization: Bearer null` dikirim saat belum login.
- Token disimpan di SharedPreferences, bukan secure storage.
- `ListServiceResponseModel` memanggil `services.first`, sehingga crash jika list kosong.
- Model konfirmasi crash jika `status` selain `waiting-confirmation` (enum map dengan `!`).
- `total_amount` bertipe String di satu model dan int di model lain. Parsing Dart ketat, jadi beda tipe membuat app crash.
- Update posisi tidak di-throttle dan bisa terkirim dua kali per tick.
- Update produk: `{id}` bisa tertukar dengan id service jika user memilih ulang jenis layanan.
- Tab "Dibatalkan" memakai filter `done`.
- Google Maps API key di-hardcode di `constants.dart`.
