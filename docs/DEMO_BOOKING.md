# Satu alur pemesanan demo

Seed ini membuat satu faskes aktif (`Klinik Demo Nakes Homecare`), satu dokter aktif (`dr. Rina Demo`) yang terafiliasi, dan satu layanan terbit (`Cek Gula Darah (Demo)`). Layanan tersedia untuk on-site (Rp75.000) dan homecare (Rp75.000 + biaya kunjungan Rp25.000), setiap hari pukul 08.00–17.00 WIB. Nomor STR, alamat, dan identitas faskes adalah data uji.

Jalankan dari `apps/api` pada database development yang sudah dimigrasi dan di-seed data master:

```powershell
$env:NODE_OPTIONS='--dns-result-order=ipv4first'
$env:DEMO_SEED='1'
$env:DEMO_CUSTOMER_PASSWORD='<kata-sandi-demo-minimal-12-karakter>'
pnpm demo:seed
```

Perintah aman dijalankan ulang: faskes, nakes, layanan, mode, afiliasi, jadwal, dan akun customer yang sama dipakai kembali. Kata sandi customer hanya dipakai saat akun pertama kali dibuat; menjalankan seed ulang tidak menggantinya. Akun customer demo memakai nomor `6281299999901` dan sudah ditandai terverifikasi untuk uji lokal. Seed juga menghubungkan akun `SEED_SUPER_ADMIN_EMAIL` sebagai admin faskes supaya order dapat disetujui dan dokter dapat ditugaskan.

Untuk mencoba di Android emulator dengan API lokal, jalankan API (`pnpm dev` dari `apps/api`), lalu dari `nakes-homecare`:

```powershell
flutter run --dart-define=BACKEND=nest --dart-define=API_BASE_URL=http://10.0.2.2:4000/api
```

Daftar atau masuk sebagai customer, cari `Klinik Demo Nakes Homecare`, pilih `Cek Gula Darah (Demo)`, mode kunjungan dan slot yang masih tersedia, lalu kirim pesanan. Untuk sisi faskes, jalankan `nakes-faskes` dengan `--dart-define=BACKEND=nest --dart-define=API_BASE_URL=http://10.0.2.2:4000/api`, lalu masuk memakai akun `SEED_SUPER_ADMIN_EMAIL` dan kata sandi yang sudah ada di `.env` API. Akun tersebut telah diberi akses admin faskes untuk menyetujui pesanan dan menugaskan dr. Rina Demo. Pembayaran sungguhan masih memerlukan konfigurasi Midtrans sandbox.

`nakes-homecare/env/dev-nest.json` menunjuk `https://dev.nakeshomecare.com/api`, yaitu server lain. Data yang dibuat di database API lokal tidak otomatis muncul di server tersebut; gunakan override `API_BASE_URL` di atas saat menguji seed ini.
