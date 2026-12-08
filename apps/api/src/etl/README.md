# Impor data customer dari Laravel

Memindahkan customer, riwayat order selesai, voucher, dan saldo wallet dari Laravel (MySQL) ke NestJS (PostgreSQL). Bagian dari Fase 6 rencana migrasi customer.

## Yang dipindahkan dan yang tidak

| Data | Cara | Catatan |
|---|---|---|
| Customer | Dibuat sebagai `Customer` dengan `legacyId` = id Laravel | Login tetap dengan nomor telepon dan password lama. Hash bcrypt Laravel diverifikasi apa adanya dan **diganti ke Argon2id saat login pertama**. Secara default nomor ditandai **sudah terverifikasi**, karena Laravel tidak menyimpan status verifikasi dan tidak memeriksanya saat login, jadi semua akun lama bisa masuk. Risikonya: nomor yang tidak pernah dikonfirmasi ikut dianggap terverifikasi. Dengan `--unverified`, tiap customer diminta konfirmasi SMS saat login pertama (bergantung pada SMS yang sudah aktif). |
| Riwayat order | Disimpan sebagai `LegacyOrder` (baca saja), hanya yang `complete`, `cancel`, `cancel-by-user` | Bukan order NestJS: faskes dan nakes lama tidak dimigrasi satu ke satu, jadi hanya yang dilihat customer yang disimpan (nama mitra, item, total, tanggal, ulasan). Tidak bisa diubah, dibayar, atau dibatalkan. |
| Order yang masih berjalan | **Tidak dipindahkan** | Harus selesai atau dibatalkan sebelum cutover. Laporan menghitungnya sebagai `OPEN_ORDER`. |
| Voucher | `Voucher`; kode ganda diselesaikan dengan yang masa berlakunya terpanjang | Laravel tidak menjaga kode unik. |
| Saldo wallet customer | `CustomerLegacyBalance`, status `LOCKED` | Keputusan C2: tidak dikredit lagi. Alur penarikan sekali belum dibuat. Total saldo ada di laporan. |
| Ulasan | Ikut di `LegacyOrder` (`reviewRating`, `reviewNotes`) | |
| Foto profil | Tidak dipindahkan | |

## Langkah

1. **Siapkan salinan.** Jalankan ekspor pada replika atau salinan hasil restore, bukan pada database tulis produksi.
2. **Ekspor** (hanya SELECT, akun read-only):
   ```bash
   MYSQL_HOST=... MYSQL_USER=... MYSQL_PWD=... MYSQL_DB=... ./src/etl/export-laravel.sh ./export
   ```
   Hasilnya enam berkas `.ndjson`. Isinya data pribadi dan hash password: jangan di-commit, jangan di drive bersama, hapus setelah selesai.
3. **Migrasi database NestJS** (`prisma migrate deploy`) dan pastikan tabel wilayah sudah terisi (`prisma:seed`). Pencocokan alamat customer ke wilayah memakai nama, jadi tabel `regions` harus lengkap.
4. **Latihan tanpa menulis** (default):
   ```bash
   pnpm --filter @nakes/api etl:laravel -- --dir ./export
   ```
   Hasilnya laporan JSON berisi hitungan dan id Laravel, tanpa nama, nomor telepon, atau alamat.
5. **Periksa laporan**, lalu jalankan sungguhan dengan konfirmasi host database:
   ```bash
   pnpm --filter @nakes/api etl:laravel -- --dir ./export --apply --confirm-host=<host yang tercetak>
   ```
   Skrip menolak `--apply` bila host tidak sama dengan yang dicetak. Tambahkan `--unverified` bila customer harus konfirmasi SMS saat login pertama.
6. Aman diulang: baris yang sudah masuk (id Laravel sama) dilewati, tidak ada yang ditimpa atau dihapus. Untuk delta terakhir sebelum cutover, jalankan ekspor dan impor lagi.

## Membaca laporan

| Angka | Arti | Tindakan |
|---|---|---|
| `customers.skipped.PHONE_INVALID` | Nomor bukan seluler Indonesia (08xx, 628xx) | Customer tidak bisa login dengan nomor itu. Tinjau daftar id. |
| `customers.skipped.PHONE_DUPLICATE` | Dua akun Laravel dengan nomor sama | Id terkecil dipertahankan. |
| `customers.skipped.PHONE_TAKEN_IN_NESTJS` | Nomor sudah terdaftar langsung di NestJS | Tidak ditimpa. |
| `customers.skipped.PASSWORD_NOT_BCRYPT` | Hash bukan bcrypt | Customer harus reset password; periksa mengapa. |
| `customers.warnings.REGION_UNMATCHED` | Alamat tidak cocok ke satu wilayah | Customer diimpor tanpa wilayah dan memilihnya saat mengubah profil. Hitungan besar berarti nama wilayah Laravel perlu dipetakan manual. |
| `customers.warnings.BIRTHDATE_MISSING` | Tanggal lahir kosong atau tidak valid | Diisi 1900-01-01 sebagai penanda; customer memperbaikinya di profil. |
| `customers.warnings.EMAIL_DUPLICATE` | Email ganda | Email dikosongkan pada akun yang lebih baru; login tetap dengan nomor. |
| `orders.skipped.OPEN_ORDER` | Order belum selesai | **Harus nol sebelum cutover.** |
| `orders.skipped.CUSTOMER_NOT_IMPORTED` | Pemilik order tidak diimpor | Ikuti alasan di bagian customer. |
| `balances.totalAmount` | Total saldo customer yang dikunci | Dasar keputusan C2 (jawaban Q1). |

## Yang belum

- Alur penarikan saldo lama (sekali, dengan persetujuan finance).
- Pemetaan nama wilayah manual untuk yang tidak cocok otomatis.
- Menampilkan riwayat lama di app (endpoint `customer/orders/archive` ada; adapter Flutter menggabungkannya ke tab selesai dan batal).
- Pengujian pada data produksi sungguhan: semua uji memakai data sintetis.
