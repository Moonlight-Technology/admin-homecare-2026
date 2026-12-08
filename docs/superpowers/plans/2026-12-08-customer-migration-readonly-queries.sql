-- Query baca-saja untuk keputusan migrasi customer (spec 2026-12-08, §7).
-- Jalankan di replika atau salinan MySQL Laravel (nakes-backend), dengan akun read-only. Jangan di jalur tulis produksi.
-- Semua hasil agregat (angka); tidak ada nama, nomor telepon, email, atau alamat.
-- Nama kolom disusun dari migrasi di F:\nakes-backend\database\migrations dan belum dijalankan.
-- Cek dulu dengan SHOW CREATE TABLE bila ada error kolom.

-- ============================================================
-- C2: wallet customer
-- ============================================================

-- Q1. Total saldo dan jumlah customer bersaldo
SELECT COUNT(*)      AS customers_with_balance,
       SUM(balance)  AS total_balance_idr,
       MAX(balance)  AS max_single_balance_idr
FROM wallet_customers
WHERE balance > 0;

-- Q2. Penarikan customer yang masih berjalan (status: 0 pending, 1 disetujui, 2 ditolak)
SELECT status, COUNT(*) AS requests, SUM(total_amount) AS total_idr
FROM request_withdraws
WHERE user_type LIKE '%Customer'
GROUP BY status;

-- ============================================================
-- C5: waktu respon faskes/nakes
-- ============================================================
-- orders tidak punya kolom waktu approve. updated_at ikut berubah di tiap perubahan status berikutnya,
-- jadi angka ini MELEBIHKAN waktu respon sebenarnya. Pakai sebagai batas atas, bukan nilai pasti.

-- Q3. Sebaran selisih pembayaran -> updated_at untuk order yang sudah dikonfirmasi atau lebih
SELECT CASE
         WHEN m <= 15  THEN '1. <= 15 menit'
         WHEN m <= 30  THEN '2. <= 30 menit'
         WHEN m <= 60  THEN '3. <= 60 menit'
         WHEN m <= 240 THEN '4. <= 4 jam'
         ELSE               '5. > 4 jam'
       END AS bucket,
       COUNT(*) AS orders
FROM (
  SELECT TIMESTAMPDIFF(MINUTE, p.created_at, o.updated_at) AS m
  FROM orders o
  JOIN order_payments p ON p.order_id = o.id AND p.deleted_at IS NULL
  WHERE o.status IN ('confirmed','in-progress','on-process','on-the-way','complete')
    AND o.created_at >= NOW() - INTERVAL 180 DAY
) t
GROUP BY bucket
ORDER BY bucket;

-- Q4. Berapa order dibatalkan otomatis (waktu tunggu > 1 jam) vs total, 180 hari terakhir
SELECT status, COUNT(*) AS orders
FROM orders
WHERE created_at >= NOW() - INTERVAL 180 DAY
GROUP BY status
ORDER BY orders DESC;

-- Q5. Backlog order pending saat ini (risiko kedaluwarsa massal saat mode expiry dinyalakan)
SELECT status,
       COUNT(*)                                   AS orders,
       MIN(created_at)                            AS oldest_created_at,
       TIMESTAMPDIFF(HOUR, MIN(created_at), NOW()) AS oldest_age_hours
FROM orders
WHERE status IN ('waiting-payment','waiting-confirmation','pending')
GROUP BY status;

-- ============================================================
-- D1: nakes mandiri (hcp, tabel doctors) dan faskes
-- ============================================================

-- Q6. Jumlah nakes mandiri menurut status (doctors.status boolean)
SELECT status, COUNT(*) AS doctors FROM doctors GROUP BY status;

-- Q7. Order ke nakes mandiri vs faskes, 90 hari terakhir. orderable_type berisi nama kelas PHP (tanpa morph map).
SELECT CASE WHEN orderable_type LIKE '%Doctor'   THEN 'nakes_mandiri'
            WHEN orderable_type LIKE '%Hospital' THEN 'faskes'
            ELSE 'lainnya' END AS target,
       status, COUNT(*) AS orders
FROM orders
WHERE created_at >= NOW() - INTERVAL 90 DAY
GROUP BY target, status
ORDER BY target, orders DESC;

-- Q8. Order nakes mandiri yang masih berjalan sekarang
SELECT COUNT(*) AS open_orders_nakes_mandiri
FROM orders
WHERE orderable_type LIKE '%Doctor'
  AND status NOT IN ('complete','cancel','cancel-by-user');

-- ============================================================
-- D5: konsultasi
-- ============================================================

-- Q9. Porsi order per jenis layanan (consultation / homecare / ots), 90 hari terakhir
SELECT service_type, COUNT(*) AS orders
FROM orders
WHERE created_at >= NOW() - INTERVAL 90 DAY
GROUP BY service_type;

-- Q10. Konsultasi yang masih berjalan sekarang
SELECT COUNT(*) AS open_consultation_orders
FROM orders
WHERE service_type = 'consultation'
  AND status NOT IN ('complete','cancel','cancel-by-user');

-- ============================================================
-- ETL customer (Fase 6): kualitas data
-- ============================================================

-- Q11. Jumlah customer dan kelompok nomor telepon/email ganda (hanya hitungan, bukan nilainya)
SELECT (SELECT COUNT(*) FROM customers) AS customers,
       (SELECT COUNT(*) FROM (SELECT phone_number FROM customers GROUP BY phone_number HAVING COUNT(*) > 1) a) AS duplicate_phone_groups,
       (SELECT COUNT(*) FROM (SELECT email FROM customers GROUP BY email HAVING COUNT(*) > 1) b)               AS duplicate_email_groups;

-- Q12. Format awalan nomor telepon (menentukan normalisasi ke 62...)
SELECT LEFT(phone_number, 2) AS prefix, COUNT(*) AS customers
FROM customers
GROUP BY prefix
ORDER BY customers DESC;

-- Q13. Order lama yang menunjuk customer yang sudah tidak ada (orphan)
SELECT COUNT(*) AS orphan_orders
FROM orders o
LEFT JOIN customers c ON c.id = o.customer_id
WHERE c.id IS NULL;
