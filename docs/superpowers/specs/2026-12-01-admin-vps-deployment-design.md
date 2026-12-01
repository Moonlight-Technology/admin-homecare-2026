# Deployment admin Nakes pada VPS

## Tujuan

Menjalankan web admin dan API pada VPS yang sama dengan Laravel melalui HTTPS di dev.nakeshomecare.com, serta menyiapkan deploy otomatis dari GitHub. Layanan Laravel dan datanya harus tetap tersedia.

## Pendekatan

- Gunakan pola Laravel: GitHub Actions membangun image di GHCR, kemudian menjalankan skrip deployment yang dibatasi melalui SSH. Pisahkan kredensial dan skrip aplikasi admin dari Laravel.
- Web dan API berjalan sebagai container terpisah, dengan PostgreSQL dan MinIO persisten yang terisolasi. API diekspos melalui /api/v1 pada domain yang sama; seluruh rute lain menuju web.
- Nginx yang sudah menggunakan port 80/443 menjadi pintu masuk bersama. Konfigurasi domain admin harus bertahan ketika image Laravel diperbarui; perubahan diuji dengan nginx -t dan kesehatan kedua aplikasi sebelum dan sesudah reload.
- TLS menggunakan Let's Encrypt dan mekanisme renewal yang sesuai konfigurasi server. DNS domain harus mengarah ke VPS sebelum sertifikat diterbitkan.
- Secrets disimpan di server atau GitHub Actions secrets, bukan di repositori. Migrasi dijalankan sebelum API baru digunakan; seed awal dijalankan secara eksplisit.

Alternatif adalah memindahkan kedua aplikasi ke reverse proxy baru. Itu menambah perubahan pada layanan yang sudah berjalan sehingga pendekatan menggunakan Nginx existing lebih sesuai saat ini. Menjalankan reverse proxy kedua pada port 80/443 tidak dimungkinkan karena port sudah dipakai.

## Pemeriksaan dan batasan

- Verifikasi konfigurasi Nginx dan sertifikat tidak hilang saat Laravel redeploy dan tidak merusak domain Laravel.
- Pisahkan volume database dan MinIO dari data Laravel; tetapkan strategi backup sebelum data penting dipakai.
- Pastikan checkout, GHCR package permissions, SSH forced command dan GitHub secrets tersedia sebelum mengaktifkan auto deploy.
- Bangun kedua image, cek migrasi, akses web, health API, login dan operasi MinIO. Catat langkah rollback dan keterbatasan migrasi database.
- Domain dev belum memiliki DNS publik pada saat pemeriksaan. Kredensial GitHub dan akses paket belum diverifikasi.
