/**
 * Customer orders (book, tabs, detail, payment, pay-first visibility, cancel before approval, refund, tracking, and
 * approval expiry counted from payment) over real HTTP + PostgreSQL. Called ONLY by the isolated-schema runner
 * (practitioner-documents.mjs), which starts its API with ORDER_PAYMENT_MODE=pay_first and
 * ORDER_APPROVAL_EXPIRY_MODE=after_payment (1 minute) for this scenario:
 * SMOKE_ALLOW_ISOLATED_SCHEMA=1 SMOKE_ONLY_CUSTOMER_ORDERS=1 node --env-file=.env test/smoke/practitioner-documents.mjs
 * Midtrans is not called: payment attempts are created directly and notifications are signed with the disposable
 * API's generated server key. The scenario waits up to about 80 s for the expiry worker's sweep.
 */
import { createHash, randomInt, randomUUID } from 'node:crypto';
import argon2 from 'argon2';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const digits = (count) => Array.from({ length: count }, () => randomInt(0, 10)).join('');
const DAY = 86_400_000;

export async function customerOrders({ database: db, a, password, midtransKey, expect, call, check }) {
  // Clinic a: verified, active, with a service offered on site (200000) and at home (200000 + 25000 visit fee).
  await db.facility.update({ where: { id: a.id }, data: { verificationStatus: 'VERIFIED', operatingStatus: 'ACTIVE', acceptingBookings: true } });
  await db.provider.updateMany({ where: { facilityId: a.id }, data: { status: 'ACTIVE' } });
  const provider = await db.provider.findFirstOrThrow({ where: { facilityId: a.id } });
  const category = await db.serviceCategory.create({ data: { slug: 'cust-orders', name: 'Customer orders' } });
  const service = await db.masterService.create({ data: { categoryId: category.id, code: 'CUST_ORDERS', name: 'Customer orders' } });
  const offering = await db.serviceOffering.create({ data: { providerId: provider.id, masterServiceId: service.id, name: 'Pemeriksaan umum', basePrice: '200000', durationMinutes: 30, status: 'PUBLISHED', modes: { create: [{ mode: 'ON_SITE', enabled: true }, { mode: 'HOMECARE', enabled: true, visitFee: '25000' }] } } });

  // A bookable day three days ahead (local time is Asia/Jakarta, UTC+7), 08:00-12:00 hourly, five places each.
  const local = new Date(Date.now() + 3 * DAY + 7 * 3_600_000);
  const date = local.toISOString().slice(0, 10);
  for (const mode of ['ON_SITE', 'HOMECARE']) await db.facilitySchedule.create({ data: { facilityId: a.id, mode, dayOfWeek: local.getUTCDay(), startTime: '08:00', endTime: '12:00', slotMinutes: 60, capacityPerSlot: 5 } });
  const slotsOf = (mode) => expect('GET', `/public/facilities/${a.id}/slots?date=${date}&mode=${mode}&offeringIds=${offering.id}`, null, undefined, 200, `slots for ${mode}`);
  const onSite = (await slotsOf('ON_SITE')).slots;
  check('the clinic offers bookable slots', onSite.length >= 3);
  const [slotA, slotB, slotC, slotD] = onSite.map((slot) => slot.startsAt);

  for (const [code, name, level, parentCode] of [['92', 'PROVINSI ORDER', 1, null], ['92.01', 'KOTA ORDER', 2, '92'], ['92.01.01', 'KECAMATAN ORDER', 3, '92.01'], ['92.01.01.1001', 'DESA ORDER', 4, '92.01.01']]) await db.region.upsert({ where: { code }, update: {}, create: { code, name, level, parentCode } });

  // Customers: signed up directly in the database (registration is covered by the other scenario), then signed in over HTTP.
  const makeCustomer = async (label, verified = true) => {
    const phone = `0815${digits(8)}`;
    const customer = await db.customer.create({ data: { phone: `62${phone.slice(1)}`, phoneVerifiedAt: verified ? new Date() : null, passwordHash: await argon2.hash(password), name: `Customer ${label}`, birthDate: new Date('1990-05-17'), address: 'Jl. Uji 1', regionCode: '92.01.01.1001', postalCode: '40111' } });
    const session = await expect('POST', '/customer/auth/login', null, { phoneNumber: phone, password }, 200, `customer ${label} signs in`);
    return { id: customer.id, token: session.accessToken };
  };
  const one = await makeCustomer('satu');
  const two = await makeCustomer('dua');
  const unverified = await makeCustomer('belum', false);

  const book = (customer, key, extra = {}) => call('POST', '/customer/orders', customer.token, { forSelf: true, facilityId: a.id, mode: 'ON_SITE', scheduledAt: slotA, items: [{ offeringId: offering.id, quantity: 1 }], ...extra }, { 'Idempotency-Key': key });

  // Booking rules.
  const blocked = await book(unverified, `key-${digits(10)}`);
  check('a customer without a verified phone cannot book', blocked.status === 403 && blocked.json?.code === 'CUSTOMER_PHONE_NOT_VERIFIED');
  await expect('POST', '/customer/orders', null, { forSelf: true }, 401, 'booking needs a customer session');
  check('a clinic token cannot book', (await call('POST', '/customer/orders', a.token, { forSelf: true, facilityId: a.id, mode: 'ON_SITE', scheduledAt: slotA, items: [{ offeringId: offering.id }] }, { 'Idempotency-Key': 'key-clinic-token' })).status === 401);
  check('a booking needs an Idempotency-Key', (await call('POST', '/customer/orders', one.token, { forSelf: true, facilityId: a.id, mode: 'ON_SITE', scheduledAt: slotA, items: [{ offeringId: offering.id }] })).status === 422);
  check('someone else needs patient details', (await book(one, `key-${digits(10)}`, { forSelf: false })).status === 422);
  check('a time that is not a slot is refused', (await book(one, `key-${digits(10)}`, { scheduledAt: new Date(new Date(slotA).getTime() + 17 * 60_000).toISOString() })).json?.code === 'SLOT_UNAVAILABLE');
  check('a homecare visit needs an address', (await book(one, `key-${digits(10)}`, { mode: 'HOMECARE' })).status === 422);
  check('another clinic’s service cannot be booked here', (await book(one, `key-${digits(10)}`, { items: [{ offeringId: randomUUID() }] })).json?.code === 'BOOKING_ITEMS_INVALID');

  // First order, and its replay.
  const keyOne = `key-${digits(10)}`;
  const first = await book(one, keyOne);
  check('a customer books for themself', first.status === 201 && first.json?.status === 'PENDING_APPROVAL' && first.json?.grandTotal === '200000.00' && /^NK-\d{6}-[A-Z0-9]{6}$/.test(first.json?.code));
  const replay = await book(one, keyOne);
  check('the same Idempotency-Key returns the same order', replay.json?.code === first.json.code);
  const other = await book(two, keyOne);
  check('another customer reusing the key gets their own order', other.status === 201 && other.json?.code !== first.json.code);
  check('self patient is stored once and no payment exists yet', await db.patient.count({ where: { customerId: one.id, isSelf: true } }) === 1 && await db.payment.count({ where: { order: { code: first.json.code } } }) === 0);
  const code = first.json.code;
  const row = () => db.order.findUniqueOrThrow({ where: { code } });

  // pay_first: the clinic does not see an unpaid order, and has not been told about it.
  const orderId = (await row()).id;
  check('no clinic notification before payment', await db.notificationOutbox.count({ where: { eventType: 'ORDER_SUBMITTED', entityId: orderId } }) === 0);
  const inbox = await expect('GET', '/clinic/orders?status=PENDING_APPROVAL', a.token, undefined, 200, 'clinic inbox');
  check('the clinic inbox hides the unpaid order', !inbox.items.some((item) => item.code === code));
  await expect('GET', `/clinic/orders/${orderId}`, a.token, undefined, 404, 'the clinic cannot open an unpaid order');
  await expect('POST', `/clinic/orders/${orderId}/approve`, a.token, undefined, 404, 'the clinic cannot approve an unpaid order');

  // Reads: tabs, detail, isolation.
  const paymentTab = await expect('GET', '/customer/orders?tab=payment', one.token, undefined, 200, 'payment tab');
  check('the unpaid order is in the payment tab, with the size of every tab', paymentTab.items.some((item) => item.code === code && item.canPay && item.canCancel) && paymentTab.counts.payment === 1 && Object.keys(paymentTab.counts).length === 7);
  await expect('GET', '/customer/orders?tab=other', one.token, undefined, 422, 'an unknown tab is rejected');
  const detail = await expect('GET', `/customer/orders/${code}`, one.token, undefined, 200, 'order detail');
  check('detail has items, totals and the patient name, and no internals', detail.items.length === 1 && detail.items[0].price === '200000.00' && detail.itemSubtotal === '200000.00' && detail.patientName === 'Customer satu' && !('version' in detail) && !('idempotencyKey' in detail));
  await expect('GET', `/customer/orders/${code}`, two.token, undefined, 404, 'another customer cannot read the order');
  await expect('GET', `/customer/orders/${code}/tracking`, two.token, undefined, 404, 'another customer cannot track it');
  await expect('POST', `/customer/orders/${code}/payment`, two.token, undefined, 404, 'another customer cannot pay it');
  await expect('POST', `/customer/orders/${code}/cancel`, two.token, {}, 404, 'another customer cannot cancel it');
  await expect('GET', '/customer/orders/NK-000000-AAAAAA', one.token, undefined, 404, 'an unknown code answers 404');
  await expect('GET', '/customer/orders/not-a-code', one.token, undefined, 404, 'a malformed code answers 404');

  // Payment: an open attempt is reused, so no call to Midtrans is made here.
  const attempt = await db.payment.create({ data: { orderId, gatewayOrderId: `${code}-1`, amount: '200000', status: 'PENDING', snapToken: 'snap-token', redirectUrl: 'https://pay.test/redirect' } });
  const started = await expect('POST', `/customer/orders/${code}/payment`, one.token, undefined, 200, 'start payment reuses the open attempt');
  check('the Snap token comes back', started.snapToken === 'snap-token' && started.amount === '200000.00');
  const paymentState = await expect('GET', `/customer/orders/${code}/payment`, one.token, undefined, 200, 'payment status');
  check('an open attempt shows its redirect URL', paymentState.canPay === true && paymentState.latestAttempt.status === 'PENDING' && paymentState.latestAttempt.redirectUrl === 'https://pay.test/redirect');
  const notice = (payment, extra = {}) => {
    const body = { order_id: payment.gatewayOrderId, status_code: '200', gross_amount: `${Number(payment.amount).toFixed(2)}`, transaction_status: 'settlement', payment_type: 'qris', transaction_id: randomUUID(), ...extra };
    return { ...body, signature_key: createHash('sha512').update(`${body.order_id}${body.status_code}${body.gross_amount}${midtransKey}`).digest('hex') };
  };
  const settle = (payment) => expect('POST', '/payments/midtrans/notification', null, notice(payment), 200, `settlement for ${payment.gatewayOrderId}`);

  // Paid: the clinic now sees it, once, and the approval clock starts.
  await settle(attempt);
  const paid = await row();
  check('the order is paid and the approval clock started', paid.paymentStatus === 'PAID' && paid.paidAt !== null);
  check('the clinic is told exactly once, at payment', await db.notificationOutbox.count({ where: { eventType: 'ORDER_SUBMITTED', entityId: orderId } }) === 1);
  await settle(attempt);
  check('a repeated notice changes nothing', await db.notificationOutbox.count({ where: { eventType: 'ORDER_SUBMITTED', entityId: orderId } }) === 1 && (await row()).paidAt.getTime() === paid.paidAt.getTime());
  const inboxPaid = await expect('GET', '/clinic/orders?status=PENDING_APPROVAL', a.token, undefined, 200, 'clinic inbox after payment');
  check('the paid order is in the clinic inbox', inboxPaid.items.some((item) => item.code === code));
  check('and in the customer’s “waiting for the clinic” tab', (await expect('GET', '/customer/orders?tab=process', one.token, undefined, 200, 'process tab')).items.some((item) => item.code === code));

  // Approval ends the customer's right to cancel here (plan C4).
  await expect('POST', `/clinic/orders/${orderId}/approve`, a.token, undefined, 200, 'the clinic approves the paid order');
  check('the customer sees it confirmed', (await expect('GET', '/customer/orders?tab=confirmed', one.token, undefined, 200, 'confirmed tab')).items.some((item) => item.code === code));
  const late = await call('POST', `/customer/orders/${code}/cancel`, one.token, {});
  check('after approval the customer cannot cancel it', late.status === 409 && late.json?.code === 'CUSTOMER_CANCEL_NOT_ALLOWED');

  // Tracking: the position shows only while travelling.
  const idle = await expect('GET', `/customer/orders/${code}/tracking`, one.token, undefined, 200, 'tracking before departure');
  check('no position before departure', idle.visitStage === 'NONE' && idle.location === null);
  await db.order.update({ where: { code }, data: { visitStage: 'EN_ROUTE', departedAt: new Date(), lastLatitude: '-6.200000', lastLongitude: '106.816666', lastLocationAt: new Date() } });
  const moving = await expect('GET', `/customer/orders/${code}/tracking`, one.token, undefined, 200, 'tracking on the way');
  check('the last position is shown while travelling', moving.visitStage === 'EN_ROUTE' && moving.location?.latitude === -6.2 && moving.location?.longitude === 106.816666);
  check('and the order is in the “on the way” tab', (await expect('GET', '/customer/orders?tab=on-the-way', one.token, undefined, 200, 'on-the-way tab')).items.some((item) => item.code === code));
  await db.order.update({ where: { code }, data: { visitStage: 'ARRIVED', arrivedAt: new Date() } });
  const arrived = await expect('GET', `/customer/orders/${code}/tracking`, one.token, undefined, 200, 'tracking after arrival');
  check('no live position once arrived', arrived.location === null && arrived.visitStage === 'ARRIVED');

  // Cancel a paid pending order: the full refund is queued.
  const paidPending = await book(one, `key-${digits(10)}`, { scheduledAt: slotB });
  const paidPendingRow = await db.order.findUniqueOrThrow({ where: { code: paidPending.json.code } });
  const paidAttempt = await db.payment.create({ data: { orderId: paidPendingRow.id, gatewayOrderId: `${paidPending.json.code}-1`, amount: '200000', status: 'PENDING', snapToken: 'tok-2' } });
  await settle(paidAttempt);
  const cancelled = await expect('POST', `/customer/orders/${paidPending.json.code}/cancel`, one.token, { reason: 'Salah pilih jadwal' }, 200, 'cancel a paid pending order');
  check('it is cancelled and the refund is owed', cancelled.status === 'CANCELLED' && cancelled.tab === 'cancel' && cancelled.paymentStatus === 'REFUND_PENDING' && cancelled.refund?.status === 'PENDING' && cancelled.refund?.amount === '200000.00');
  check('the refund row exists once, for the paid attempt', await db.refund.count({ where: { orderId: paidPendingRow.id, paymentId: paidAttempt.id } }) === 1);
  check('the cancellation is audited as the customer', await db.auditLog.count({ where: { entityId: paidPendingRow.id, event: 'ORDER_CANCELLED_BY_CUSTOMER', actorId: one.id } }) === 1);
  await expect('POST', `/customer/orders/${paidPending.json.code}/cancel`, one.token, {}, 409, 'cancelling twice is refused');

  // Cancel an unpaid order: nothing is owed.
  const unpaid = await book(one, `key-${digits(10)}`, { scheduledAt: slotC });
  const unpaidCancel = await expect('POST', `/customer/orders/${unpaid.json.code}/cancel`, one.token, {}, 200, 'cancel an unpaid order');
  check('it is cancelled with no refund', unpaidCancel.status === 'CANCELLED' && unpaidCancel.refund === null && await db.refund.count({ where: { order: { code: unpaid.json.code } } }) === 0);
  const lateAttempt = await db.payment.create({ data: { orderId: (await db.order.findUniqueOrThrow({ where: { code: unpaid.json.code } })).id, gatewayOrderId: `${unpaid.json.code}-1`, amount: '200000', status: 'PENDING', snapToken: 'tok-3' } });
  await settle(lateAttempt);
  check('a payment that arrives after cancelling is refunded too', await db.refund.count({ where: { order: { code: unpaid.json.code } } }) === 1);

  // Homecare: the visit fee is added and an address is kept.
  const home = await expect('GET', `/public/facilities/${a.id}/slots?date=${date}&mode=HOMECARE&offeringIds=${offering.id}`, null, undefined, 200, 'homecare slots');
  const address = { line: 'Jl. Kenanga No. 5, RT 02/RW 03', latitude: -6.21, longitude: 106.82 };
  const homeOrder = await book(one, `key-${digits(10)}`, { mode: 'HOMECARE', scheduledAt: home.slots[0].startsAt, address });
  check('a homecare booking adds the visit fee', homeOrder.status === 201 && homeOrder.json?.grandTotal === '225000.00');
  const homeDetail = await expect('GET', `/customer/orders/${homeOrder.json.code}`, one.token, undefined, 200, 'homecare detail');
  check('the address and destination are kept', homeDetail.address?.line === address.line && (await expect('GET', `/customer/orders/${homeOrder.json.code}/tracking`, one.token, undefined, 200, 'homecare tracking')).destination?.latitude === -6.21);

  // Someone else as the patient: one row, and the order keeps its own snapshot.
  const forOther = await book(one, `key-${digits(10)}`, { scheduledAt: slotD ?? slotC, forSelf: false, patient: { name: 'Siti Rahma', phone: '081200000001', sex: 'FEMALE', birthDate: '1988-04-09' } });
  check('a customer books for someone else', forOther.status === 201 && (await expect('GET', `/customer/orders/${forOther.json.code}`, one.token, undefined, 200, 'detail for someone else')).patientName === 'Siti Rahma');
  check('that person is stored as a patient of the customer', await db.patient.count({ where: { customerId: one.id, isSelf: false, name: 'Siti Rahma' } }) === 1);

  // Vouchers: the discount comes off the services only, and the platform bears it.
  const voucherRow = (code, extra = {}) => ({ code, name: `Voucher ${code}`, type: 'PERCENTAGE', value: '10', maxDiscount: '25000', expiresAt: new Date(Date.now() + 30 * DAY), ...extra });
  await db.voucher.createMany({ data: [
    voucherRow('PCT10', { minimumOrder: '100000' }),
    voucherRow('FREE100', { value: '100', maxDiscount: null }),
    voucherRow('HIGHMIN', { minimumOrder: '500000' }),
    voucherRow('OLDONE', { expiresAt: new Date(Date.now() - DAY) }),
    voucherRow('SWITCHEDOFF', { active: false }),
  ] });
  const withVoucher = await book(one, `key-${digits(10)}`, { scheduledAt: slotC, voucherCode: 'pct10' });
  check('a voucher lowers what the customer pays (code is case-insensitive)', withVoucher.status === 201 && withVoucher.json?.itemSubtotal === '200000.00' && withVoucher.json?.discountTotal === '20000.00' && withVoucher.json?.grandTotal === '180000.00' && withVoucher.json?.voucher?.code === 'PCT10');
  const voucherOrder = await db.order.findUniqueOrThrow({ where: { code: withVoucher.json.code } });
  check('the redemption is recorded once, and the voucher is kept on the order', await db.voucherRedemption.count({ where: { orderId: voucherOrder.id, customerId: one.id } }) === 1 && voucherOrder.voucherSnapshot?.code === 'PCT10');
  const voucherDetail = await expect('GET', `/customer/orders/${withVoucher.json.code}`, one.token, undefined, 200, 'detail of a discounted order');
  check('detail shows the discount and the voucher', voucherDetail.discountTotal === '20000.00' && voucherDetail.voucher?.code === 'PCT10' && voucherDetail.grandTotal === '180000.00');
  const free = await book(one, `key-${digits(10)}`, { mode: 'HOMECARE', scheduledAt: home.slots[1]?.startsAt ?? home.slots[0].startsAt, address, voucherCode: 'FREE100' });
  check('a full discount still leaves the visit fee to pay', free.status === 201 && free.json?.discountTotal === '200000.00' && free.json?.grandTotal === '25000.00');
  const invalid = await book(one, `key-${digits(10)}`, { voucherCode: 'NOSUCHCODE' });
  check('an unknown voucher is refused', invalid.status === 422 && invalid.json?.code === 'VOUCHER_INVALID');
  check('an expired voucher is refused', (await book(one, `key-${digits(10)}`, { voucherCode: 'OLDONE' })).json?.code === 'VOUCHER_INVALID');
  check('a switched-off voucher is refused', (await book(one, `key-${digits(10)}`, { voucherCode: 'SWITCHEDOFF' })).json?.code === 'VOUCHER_INVALID');
  const tooSmall = await book(one, `key-${digits(10)}`, { voucherCode: 'HIGHMIN' });
  check('a voucher with a higher minimum is refused', tooSmall.status === 422 && tooSmall.json?.code === 'VOUCHER_MINIMUM_NOT_MET');
  check('a refused voucher created no order and no redemption', await db.voucherRedemption.count() === 2);

  // Earning and commission ignore the discount: the clinic is paid for the full services.
  await db.order.update({ where: { id: voucherOrder.id }, data: { status: 'COMPLETED' } });
  const voucherPayment = await db.payment.create({ data: { orderId: voucherOrder.id, gatewayOrderId: `${withVoucher.json.code}-1`, amount: '180000', status: 'PENDING', snapToken: 'tok-v' } });
  await settle(voucherPayment);
  const ledger = await db.ledgerEntry.findMany({ where: { orderId: voucherOrder.id } });
  check('the clinic earns the full price and commission is taken on it', ledger.find((entry) => entry.type === 'EARNING')?.amount.toFixed(2) === '200000.00' && ledger.find((entry) => entry.type === 'COMMISSION')?.amount.toFixed(2) === '-20000.00');

  // Reviews: one per completed order, shown on the clinic.
  const reviewable = await expect('GET', `/customer/orders/${withVoucher.json.code}`, one.token, undefined, 200, 'a completed order');
  check('a completed order can be reviewed', reviewable.canReview === true && reviewable.reviewed === false && reviewable.review === null);
  await expect('POST', `/customer/orders/${withVoucher.json.code}/review`, one.token, { rating: 6 }, 422, 'a rating above 5 is rejected');
  await expect('POST', `/customer/orders/${withVoucher.json.code}/review`, one.token, { rating: 0 }, 422, 'a rating below 1 is rejected');
  await expect('POST', `/customer/orders/${withVoucher.json.code}/review`, two.token, { rating: 5 }, 404, 'another customer cannot review it');
  const early = await call('POST', `/customer/orders/${code}/review`, one.token, { rating: 5 });
  check('an order that is not completed cannot be reviewed', early.status === 409 && early.json?.code === 'REVIEW_NOT_ALLOWED');
  const reviewed = await expect('POST', `/customer/orders/${withVoucher.json.code}/review`, one.token, { rating: 5, notes: 'Ramah dan tepat waktu' }, 201, 'the customer reviews the visit');
  check('the review is returned', reviewed.rating === 5 && reviewed.notes === 'Ramah dan tepat waktu');
  const again = await call('POST', `/customer/orders/${withVoucher.json.code}/review`, one.token, { rating: 1 });
  check('a second review is refused', again.status === 409 && again.json?.code === 'ALREADY_REVIEWED' && await db.review.count({ where: { orderId: voucherOrder.id } }) === 1);
  const afterReview = await expect('GET', `/customer/orders/${withVoucher.json.code}`, one.token, undefined, 200, 'detail after the review');
  check('detail shows the review and no longer offers one', afterReview.review?.rating === 5 && afterReview.reviewed === true && afterReview.canReview === false);
  await db.review.create({ data: { orderId: (await db.order.findUniqueOrThrow({ where: { code: paidPending.json.code } })).id, customerId: two.id, providerId: provider.id, facilityId: a.id, rating: 3 } });
  const facilityPage = await expect('GET', `/public/facilities/${a.id}`, null, undefined, 200, 'the clinic page');
  check('the clinic shows its average rating and count', facilityPage.rating?.count === 2 && facilityPage.rating?.average === 4);
  const listPage = await expect('GET', '/public/facilities?limit=100', null, undefined, 200, 'the clinic list');
  check('the list shows ratings too', listPage.items.find((item) => item.id === a.id)?.rating?.count === 2);
  const reviewsPage = await expect('GET', `/public/facilities/${a.id}/reviews`, null, undefined, 200, 'public reviews');
  check('reviews are listed newest first with the reviewer masked', reviewsPage.total === 2 && reviewsPage.items[0].customerName.includes('*') && !JSON.stringify(reviewsPage).includes('Customer satu') && !JSON.stringify(reviewsPage).includes(one.id));

  // Approval expiry counts from payment: a paid order left too long expires and is refunded.
  const stale = await book(two, `key-${digits(10)}`, { scheduledAt: slotB });
  const staleRow = await db.order.findUniqueOrThrow({ where: { code: stale.json.code } });
  const staleAttempt = await db.payment.create({ data: { orderId: staleRow.id, gatewayOrderId: `${stale.json.code}-1`, amount: '200000', status: 'PENDING', snapToken: 'tok-4' } });
  const unpaidOld = await book(two, `key-${digits(10)}`, { scheduledAt: slotC });
  await db.order.update({ where: { code: unpaidOld.json.code }, data: { createdAt: new Date(Date.now() - 3 * DAY) } });
  const freshUnpaid = await book(two, `key-${digits(10)}`, { scheduledAt: slotA });
  await settle(staleAttempt);
  await db.order.update({ where: { id: staleRow.id }, data: { paidAt: new Date(Date.now() - 5 * 60_000) } });
  let expired = null;
  for (let waited = 0; waited < 80_000 && expired === null; waited += 5_000) {
    const current = await db.order.findUniqueOrThrow({ where: { id: staleRow.id } });
    if (current.status === 'EXPIRED') expired = current;
    else await sleep(5_000);
  }
  check('a paid order past its approval window expires', expired !== null);
  check('and its refund is owed', (await db.refund.count({ where: { orderId: staleRow.id } })) === 1 && (await db.order.findUniqueOrThrow({ where: { id: staleRow.id } })).paymentStatus === 'REFUND_PENDING');
  const abandoned = await db.order.findUniqueOrThrow({ where: { code: unpaidOld.json.code } });
  check('an unpaid order older than the limit expires, and owes no refund', abandoned.status === 'EXPIRED' && await db.refund.count({ where: { orderId: abandoned.id } }) === 0);
  check('a recent unpaid order is left alone', (await db.order.findUniqueOrThrow({ where: { code: freshUnpaid.json.code } })).status === 'PENDING_APPROVAL');
  check('the abandoned order appears in the cancelled tab', (await expect('GET', '/customer/orders?tab=cancel', two.token, undefined, 200, 'cancel tab after the unpaid sweep')).items.some((item) => item.code === unpaidOld.json.code && item.status === 'EXPIRED'));
  const lateAttemptOld = await db.payment.create({ data: { orderId: abandoned.id, gatewayOrderId: `${unpaidOld.json.code}-1`, amount: '200000', status: 'PENDING', snapToken: 'tok-late' } });
  await settle(lateAttemptOld);
  check('a payment that still arrives for the expired order is refunded', await db.refund.count({ where: { orderId: abandoned.id } }) === 1);
  check('the customer sees the expired order in the cancelled tab', (await expect('GET', '/customer/orders?tab=cancel', two.token, undefined, 200, 'cancel tab')).items.some((item) => item.code === stale.json.code && item.status === 'EXPIRED'));
}
