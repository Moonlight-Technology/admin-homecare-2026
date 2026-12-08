#!/usr/bin/env bash
# Exports what the NestJS import needs from the Laravel (MySQL) database, one JSON object per line.
# Read-only: SELECT statements only. Use a read-only MySQL account, ideally on a replica or a restored copy.
#
#   MYSQL_HOST=... MYSQL_USER=... MYSQL_PWD=... MYSQL_DB=... ./export-laravel.sh ./export
#
# The files hold personal data (names, phone numbers, password hashes). Keep them off shared drives, do not commit
# them, and delete them once the import is done.
set -euo pipefail

out="${1:?Usage: export-laravel.sh <output folder>}"
: "${MYSQL_HOST:?}" "${MYSQL_USER:?}" "${MYSQL_PWD:?}" "${MYSQL_DB:?}"
mkdir -p "$out"
chmod 700 "$out"

run() { # $1 = file, $2 = SELECT that returns one JSON_OBJECT per row
  mysql --batch --raw --skip-column-names --host="$MYSQL_HOST" --user="$MYSQL_USER" "$MYSQL_DB" -e "$2" > "$out/$1"
  echo "$1: $(wc -l < "$out/$1") rows"
}

run customers.ndjson "
SELECT JSON_OBJECT('id', c.id, 'username', c.username, 'name', c.name, 'email', c.email, 'password', c.password,
  'phone_number', c.phone_number, 'birth_date', c.birth_date, 'place_of_birth', c.place_of_birth, 'address', c.address,
  'postal_code', c.postal_code, 'province', p.name, 'city', ci.name, 'district', d.name, 'subdistrict', s.name, 'created_at', c.created_at)
FROM customers c
LEFT JOIN provinces p ON p.id = c.province_id
LEFT JOIN cities ci ON ci.id = c.city_id
LEFT JOIN districts d ON d.id = c.district_id
LEFT JOIN subdistricts s ON s.id = c.subdistrict_id;"

run orders.ndjson "
SELECT JSON_OBJECT('id', o.id, 'customer_id', o.customer_id, 'invoice_number', o.invoice_number, 'status', o.status,
  'service_type', o.service_type, 'name_patient', o.name_patient, 'date_consultation', o.date_consultation,
  'time_consultation', o.time_consultation, 'latitude', o.latitude, 'longitude', o.longitude, 'total_order', o.total_order,
  'discount', o.discount, 'created_at', o.created_at, 'deleted_at', o.deleted_at,
  'partner_name', CASE WHEN o.orderable_type LIKE '%Hospital' THEN (SELECT h.name FROM hospitals h WHERE h.id = o.orderable_id)
                       ELSE (SELECT dr.name FROM doctors dr WHERE dr.id = o.orderable_id) END)
FROM orders o;"

run order_items.ndjson "
SELECT JSON_OBJECT('order_id', i.order_id, 'name', i.name, 'qty', i.qty, 'price', i.price)
FROM order_items i WHERE i.deleted_at IS NULL;"

run reviews.ndjson "
SELECT JSON_OBJECT('order_id', r.order_id, 'rating', r.rating, 'notes', r.notes) FROM reviews r;"

run vouchers.ndjson "
SELECT JSON_OBJECT('id', v.id, 'name', v.name, 'code', v.code, 'discount', v.discount, 'type', v.type,
  'minimum_order', v.minimum_order, 'expired_at', v.expired_at) FROM vouchers v;"

run wallet_customers.ndjson "
SELECT JSON_OBJECT('customer_id', w.customer_id, 'balance', w.balance) FROM wallet_customers w;"

echo "Done. Next: pnpm --filter @nakes/api etl:laravel -- --dir $out"
