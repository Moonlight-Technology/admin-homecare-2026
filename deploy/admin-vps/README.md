# Deployment admin development

Aplikasi admin berjalan terpisah dari Laravel pada VPS yang sama: project Compose `nakes-admin` untuk PostgreSQL, API, dan web, serta project `nakes-storage` untuk MinIO. Data PostgreSQL memakai volume `nakes-admin_postgres-data`; data MinIO memakai `/srv/nakes-admin/minio/data`. Backup dan uji restore keduanya secara konsisten sebelum menyimpan data penting.

Nginx Laravel menangani `dev.nakeshomecare.com`; `/api/v1/` diteruskan ke API dan rute lainnya ke web. Mount `/opt/nakes-admin/nginx-dev.conf` harus dipertahankan pada `/opt/nakes-laravel/docker-compose.prod.yml` agar konfigurasi bertahan saat Laravel diperbarui. Sertifikat berada di volume Certbot yang sama; timer `nakes-certbot-renew.timer` menjalankan renewal dan reload Nginx setiap hari. Setelah mengubah konfigurasi jalankan `docker exec nakes-nginx-1 nginx -t`, reload, lalu uji kedua aplikasi.

Rahasia runtime ada pada `/opt/nakes-admin/secrets`, bukan di Git. Jangan menimpa kredensial atau mengubah `CREDENTIAL_ENCRYPTION_KEY` karena data kredensial yang telah dienkripsi akan menjadi tidak dapat dibaca. Untuk akun admin awal, pemilik server dapat membaca `SEED_SUPER_ADMIN_EMAIL` dan `SEED_SUPER_ADMIN_PASSWORD` dari `api.env` melalui SSH yang aman. Mengubah variabel seed tidak mengubah password akun yang sudah ada.

Workflow `.github/workflows/deploy-admin.yml` membangun kedua image GHCR dengan tag commit SHA; ia dipicu oleh push ke `master` atau secara manual. Workflow membutuhkan secrets `ADMIN_DEPLOY_SSH_KEY`, `ADMIN_DEPLOY_KNOWN_HOSTS` dan variable `ADMIN_DEPLOY_HOST`. Kunci khusus menggunakan forced command `/opt/nakes-admin/deploy.sh`, yang hanya menerima SHA 40 karakter, menarik kedua image untuk SHA itu, menjalankan migrasi, lalu memperbarui service. User deploy harus dapat menarik kedua paket GHCR.

MinIO memakai konfigurasi di `/opt/nakes-admin/minio/compose.yml` dengan environment `/opt/nakes-admin/secrets/minio.env`; init membuat bucket private dan akun aplikasi dengan izin terbatas. Sebelum mengubah atau memperbarui MinIO, simpan backup data dan konfigurasinya. Image MinIO versi awal dibangun dari source dengan `GOMAXPROCS=2 GOFLAGS=-p=2` agar tidak terlalu membebani VPS.

Rollback image dilakukan dengan menjalankan skrip deploy sebagai user deploy menggunakan SHA versi sebelumnya setelah memeriksa kompatibilitas database. Migrasi tidak otomatis dibatalkan; beberapa perubahan schema memerlukan restore dari backup. Jangan menghapus volume atau direktori data sebagai cara memperbaiki deploy.

**Perubahan konfigurasi server:** workflow hanya memperbarui image API dan web. Perubahan pada `compose.yml`, `deploy.sh`, atau `nginx-dev.conf` tidak tersalin otomatis ke VPS. Terapkan file server melalui langkah terkontrol, pertahankan backup, periksa `docker compose config` / `nginx -t`, dan uji ulang layanan sebelum memicu image baru.
