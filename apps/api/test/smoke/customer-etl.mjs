/**
 * Import from Laravel (src/etl) against real PostgreSQL, then proof over HTTP that an imported customer can use the
 * app: sign in with the old password, get a new hash, see their old orders and vouchers. Synthetic data only; no real
 * customer data is ever used. Called ONLY by the isolated-schema runner:
 * SMOKE_ALLOW_ISOLATED_SCHEMA=1 SMOKE_ONLY_ETL=1 node --env-file=.env test/smoke/practitioner-documents.mjs
 */
import { createRequire } from 'node:module';
import { randomInt } from 'node:crypto';
import bcrypt from 'bcryptjs';

const require = createRequire(import.meta.url);
const digits = (count) => Array.from({ length: count }, () => randomInt(0, 10)).join('');

export async function customerEtl({ database: db, expect, call, check }) {
  const { runImport } = require('../../dist/etl/load.js');
  for (const [code, name, level, parentCode] of [['93', 'PROVINSI ETL', 1, null], ['93.01', 'KOTA ETL', 2, '93'], ['93.01.01', 'KECAMATAN ETL', 3, '93.01'], ['93.01.01.1001', 'DESA ETL', 4, '93.01.01']]) await db.region.upsert({ where: { code }, update: {}, create: { code, name, level, parentCode } });

  const password = 'Laravel-pass-1';
  // Laravel writes $2y$; the algorithm is the same as $2a$.
  const laravelHash = bcrypt.hashSync(password, 6).replace(/^\$2[ab]\$/, '$2y$');
  const phone = `0816${digits(8)}`;
  const normalised = `62${phone.slice(1)}`;
  const input = {
    customers: [
      { id: 101, username: 'budi', name: 'Budi Uji', email: `budi-${digits(5)}@isolated.test`, password: laravelHash, phone_number: phone, birth_date: '1985-02-03', place_of_birth: 'Bandung', address: 'Jl. Uji 7', postal_code: '40111', province: 'PROVINSI ETL', city: 'KOTA ETL', district: 'KECAMATAN ETL', subdistrict: 'DESA ETL', created_at: '2023-11-01 10:00:00' },
      { id: 102, name: 'Budi Ganda', email: `ganda-${digits(5)}@isolated.test`, password: laravelHash, phone_number: phone, birth_date: '1985-02-03', address: 'Jl. Uji 8', postal_code: '40111' },
      { id: 103, name: 'Nomor Rumah', email: `rumah-${digits(5)}@isolated.test`, password: laravelHash, phone_number: '0215551234', birth_date: '1985-02-03', address: 'Jl. Uji 9', postal_code: '40111' },
    ],
    orders: [
      { id: 1001, customer_id: 101, invoice_number: '2024NKS00101', status: 'complete', service_type: 'homecare', partner_name: 'Klinik Lama', name_patient: 'Budi Uji', date_consultation: '2024-03-05', time_consultation: '14:30:00', latitude: '-6.200000', longitude: '106.816666', total_order: '225000.00', discount: '0.00', created_at: '2024-03-04 09:00:00' },
      { id: 1002, customer_id: 101, invoice_number: '2024NKS00102', status: 'cancel-by-user', service_type: 'ots', partner_name: 'Dr. Lama', name_patient: 'Budi Uji', date_consultation: '2024-04-10', time_consultation: '09:00:00', total_order: '150000.00', created_at: '2024-04-09 09:00:00' },
      { id: 1003, customer_id: 101, invoice_number: '2026NKS00103', status: 'waiting-confirmation', service_type: 'homecare', name_patient: 'Budi Uji', date_consultation: '2026-12-20', time_consultation: '10:00:00', total_order: '100000.00', created_at: '2026-12-08 09:00:00' },
    ],
    orderItems: [{ order_id: 1001, name: 'Vaksin Rabies', qty: '1', price: '225000' }, { order_id: 1002, name: 'Cek Darah', qty: '1', price: '150000' }],
    reviews: [{ order_id: 1001, rating: 5, notes: 'Ramah dan tepat waktu' }],
    vouchers: [{ id: 501, name: 'Lama 10%', code: 'etl10', discount: 10, type: 'percentage', minimum_order: 0, expired_at: new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10) }],
    balances: [{ customer_id: 101, balance: '75000.00' }],
  };

  // Dry run: the same numbers, nothing written.
  const dry = await runImport(db, input, { apply: false });
  check('a dry run reports what it would import', dry.mode === 'dry-run' && dry.customers.importable === 1 && dry.customers.skipped.PHONE_DUPLICATE === 1 && dry.customers.skipped.PHONE_INVALID === 1 && dry.orders.importable === 2 && dry.orders.skipped.OPEN_ORDER === 1 && dry.balances.totalAmount === 75000);
  check('and wrote nothing', await db.customer.count({ where: { legacyId: { not: null } } }) === 0 && await db.legacyOrder.count() === 0 && await db.voucher.count({ where: { legacyId: 501 } }) === 0);

  // Apply.
  const applied = await runImport(db, input, { apply: true });
  check('apply creates the customer, the two finished orders, the voucher and the locked balance', applied.customers.created === 1 && applied.orders.created === 2 && applied.vouchers.created === 1 && applied.balances.created === 1);
  const customer = await db.customer.findFirstOrThrow({ where: { legacyId: 101 } });
  check('the customer keeps the Laravel hash, a normalised phone, a verified phone and a matched region', customer.passwordHash === laravelHash && customer.phone === normalised && customer.phoneVerifiedAt !== null && customer.regionCode === '93.01.01.1001');
  check('the duplicate and the landline were not imported', await db.customer.count({ where: { legacyId: { in: [102, 103] } } }) === 0);
  const legacy = await db.legacyOrder.findMany({ where: { customerId: customer.id }, orderBy: { legacyId: 'asc' } });
  check('the finished orders are kept as history, with the review and the total', legacy.length === 2 && legacy[0].reviewRating === 5 && legacy[0].totalOrder.toFixed(2) === '225000.00' && legacy[1].legacyStatus === 'cancel-by-user');
  check('the schedule is read as Jakarta time', legacy[0].scheduledAt.toISOString() === '2024-03-05T07:30:00.000Z');
  const balance = await db.customerLegacyBalance.findUniqueOrThrow({ where: { customerId: customer.id } });
  check('the old wallet balance is locked, not credited', balance.status === 'LOCKED' && balance.amount.toFixed(2) === '75000.00');

  // Repeat: nothing new.
  const again = await runImport(db, input, { apply: true });
  check('a second run changes nothing', again.customers.created === 0 && again.customers.alreadyImported === 1 && again.orders.created === 0 && again.orders.alreadyImported === 2 && again.vouchers.created === 0 && again.balances.created === 0 && await db.customer.count({ where: { legacyId: 101 } }) === 1);

  // The imported customer signs in with the old password and gets a new hash.
  const signIn = (pass, who = phone) => call('POST', '/customer/auth/login', null, { phoneNumber: who, password: pass });
  const wrong = await signIn('wrong-password-1');
  check('a wrong password is refused and leaves the old hash', wrong.status === 401 && (await db.customer.findUniqueOrThrow({ where: { id: customer.id } })).passwordHash === laravelHash);
  const first = await signIn(password);
  check('the old Laravel password works', first.status === 200 && !!first.json?.accessToken);
  const upgraded = await db.customer.findUniqueOrThrow({ where: { id: customer.id } });
  check('and the hash is now Argon2id', upgraded.passwordHash.startsWith('$argon2id$'));
  check('the new hash works too', (await signIn(password)).status === 200);
  const token = first.json.accessToken;

  const me = await expect('GET', '/customer/me', token, undefined, 200, 'the imported customer reads their profile');
  check('the profile is intact: name, verified phone, birth date and region', me.name === 'Budi Uji' && me.phoneVerified === true && me.birthDate === '1985-02-03' && me.region.village?.name === 'DESA ETL');

  // Old orders and vouchers.
  const archive = await expect('GET', '/customer/orders/archive', token, undefined, 200, 'old orders');
  check('both finished orders are listed, newest first, as history', archive.total === 2 && archive.items[0].code === '2024NKS00102' && archive.items.every((item) => item.source === 'LARAVEL'));
  const done = await expect('GET', '/customer/orders/archive?tab=done', token, undefined, 200, 'old completed orders');
  check('the done tab holds the completed order with its review rating', done.total === 1 && done.items[0].status === 'COMPLETED' && done.items[0].reviewRating === 5 && done.items[0].totalOrder === '225000.00' && done.items[0].partnerName === 'Klinik Lama');
  const cancelled = await expect('GET', '/customer/orders/archive?tab=cancel', token, undefined, 200, 'old cancelled orders');
  check('the cancel tab holds the cancelled order', cancelled.total === 1 && cancelled.items[0].status === 'CANCELLED');
  const detail = await expect('GET', '/customer/orders/archive/2024NKS00101', token, undefined, 200, 'an old order');
  check('its detail has items, patient, notes and location', detail.items[0].name === 'Vaksin Rabies' && detail.items[0].price === '225000.00' && detail.patientName === 'Budi Uji' && detail.reviewNotes === 'Ramah dan tepat waktu' && detail.location?.latitude === -6.2);
  await expect('GET', '/customer/orders/archive/NOT-THERE', token, undefined, 404, 'an unknown old order answers 404');
  check('old orders are not in the new order tabs', (await expect('GET', '/customer/orders?tab=done', token, undefined, 200, 'new done tab')).total === 0);
  const other = await db.customer.create({ data: { phone: `628${digits(9)}`, passwordHash: laravelHash, name: 'Orang Lain', birthDate: new Date('1990-01-01'), address: 'Jl. Lain', postalCode: '40111', phoneVerifiedAt: new Date() } });
  const otherSession = await call('POST', '/customer/auth/login', null, { phoneNumber: `0${other.phone.slice(2)}`, password });
  check('another customer cannot read the old order', otherSession.status === 200 && (await call('GET', '/customer/orders/archive/2024NKS00101', otherSession.json.accessToken)).status === 404);
  await expect('GET', '/customer/orders/archive', null, undefined, 401, 'old orders need a customer session');

  const vouchers = await expect('GET', '/customer/vouchers', token, undefined, 200, 'vouchers after the import');
  check('the imported voucher is offered, with its code in capitals', vouchers.items.some((voucher) => voucher.code === 'ETL10' && voucher.type === 'PERCENTAGE' && voucher.value === '10.00'));
}
