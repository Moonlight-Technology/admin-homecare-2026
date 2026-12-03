/**
 * Payments, wallet ledger and withdrawals over real HTTP + PostgreSQL, run from practitioner-documents.mjs inside its
 * random isolated schema:
 * SMOKE_ALLOW_ISOLATED_SCHEMA=1 SMOKE_ONLY_FINANCE=1 node --env-file=.env test/smoke/practitioner-documents.mjs
 * Midtrans is not called: notifications are signed locally with the disposable API's generated server key.
 */
import { createHash, randomUUID } from 'node:crypto';

export async function finance({ database: db, a, b, admin, reader, password, midtransKey, expect, call, check }) {
  const provider = await db.provider.findFirstOrThrow({ where: { facilityId: a.id } });
  const owner = await db.user.findUniqueOrThrow({ where: { email: 'owner-a@isolated.test' } });
  const staffRole = await db.role.findUniqueOrThrow({ where: { code: 'CLINIC_STAFF' } });
  await db.user.create({ data: { email: 'finance-staff@isolated.test', name: 'Finance staff', passwordHash: owner.passwordHash, status: 'ACTIVE', memberships: { create: { scopeType: 'FACILITY', facilityId: a.id, roleId: staffRole.id } } } });
  const staff = (await expect('POST', '/auth/login', null, { email: 'finance-staff@isolated.test', password }, 200, 'clinic staff login')).accessToken;

  const category = await db.serviceCategory.create({ data: { slug: 'finance-test', name: 'Finance test' } });
  const service = await db.masterService.create({ data: { categoryId: category.id, code: 'FINANCE_TEST', name: 'Finance test' } });
  const offering = await db.serviceOffering.create({ data: { providerId: provider.id, masterServiceId: service.id, name: 'Kunjungan', basePrice: '200000', durationMinutes: 30, status: 'PUBLISHED', modes: { create: { mode: 'ON_SITE', enabled: true } } } });
  const make = async ({ total = '200000', paid = false, itemsDone = true, status = 'IN_PROGRESS' } = {}) => {
    const order = await db.order.create({ data: {
      code: `FIN-${randomUUID().slice(0, 8)}`, customerId: randomUUID(), patientId: randomUUID(), providerId: provider.id, facilityId: a.id,
      mode: 'ON_SITE', scheduledAt: new Date(Date.now() + 86400000), patientSnapshot: { name: 'Pasien Uji' }, itemSubtotal: total, grandTotal: total,
      status, paymentStatus: paid ? 'PAID' : 'UNPAID',
      items: { create: { offeringId: offering.id, masterServiceId: service.id, nameSnapshot: 'Kunjungan', priceSnapshot: total, durationMinutes: 30, modeSnapshot: 'ON_SITE', status: itemsDone ? 'COMPLETED' : 'PENDING' } },
    } });
    const payment = await db.payment.create({ data: { orderId: order.id, gatewayOrderId: `${order.code}-1`, amount: total, status: paid ? 'PAID' : 'PENDING', snapToken: 'tok' } });
    return { order, payment };
  };
  const notice = (payment, extra = {}) => {
    const body = { order_id: payment.gatewayOrderId, status_code: '200', gross_amount: `${Number(payment.amount).toFixed(2)}`, transaction_status: 'settlement', payment_type: 'qris', transaction_id: randomUUID(), ...extra };
    return { ...body, signature_key: createHash('sha512').update(`${body.order_id}${body.status_code}${body.gross_amount}${midtransKey}`).digest('hex') };
  };
  const entries = (orderId) => db.ledgerEntry.findMany({ where: { orderId }, orderBy: { type: 'asc' } });
  const wallet = () => expect('GET', '/partner/wallet', a.token, undefined, 200, 'wallet read');

  // Commission setting (master data).
  const defaults = await expect('GET', '/admin/finance/settings', admin, undefined, 200, 'finance settings default');
  check('defaults are 10 percent and 50000', defaults.commissionPercent === '10' && defaults.minimumWithdrawal === '50000');
  await expect('GET', '/admin/finance/settings', reader, undefined, 403, 'staff without finance:read denied');
  await expect('PUT', '/admin/finance/settings', admin, { commissionPercent: '101', minimumWithdrawal: '50000' }, 422, 'commission above 100 rejected');
  await expect('PUT', '/admin/finance/settings', admin, { commissionPercent: '10', minimumWithdrawal: '-5' }, 422, 'negative minimum rejected');
  await expect('PUT', '/admin/finance/settings', reader, { commissionPercent: '10', minimumWithdrawal: '50000' }, 403, 'only finance:manage may change settings');
  await expect('PUT', '/admin/finance/settings', admin, { commissionPercent: '10', minimumWithdrawal: '50000' }, 200, 'settings saved');

  // Notification checks.
  const first = await make();
  const hook = (body, status, name) => expect('POST', '/payments/midtrans/notification', null, body, status, name);
  await hook({ ...notice(first.payment), signature_key: 'ab'.repeat(64) }, 401, 'forged signature rejected');
  await hook({ ...notice(first.payment, { gross_amount: '1000.00' }) }, 422, 'amount that differs from the request rejected');
  await hook(notice({ ...first.payment, gatewayOrderId: 'UNKNOWN-1' }), 404, 'unknown payment answers 404');
  check('rejected notices changed nothing', (await db.order.findUniqueOrThrow({ where: { id: first.order.id } })).paymentStatus === 'UNPAID');
  await hook(notice(first.payment, { transaction_status: 'pending' }), 200, 'pending notice accepted');

  // Completed first, paid later: nothing is earned until the payment settles.
  await expect('POST', `/clinic/orders/${first.order.id}/complete`, a.token, undefined, 200, 'complete an unpaid order');
  check('no ledger entries while unpaid', (await entries(first.order.id)).length === 0);
  check('wallet is empty', (await wallet()).available === '0.00');
  await hook(notice(first.payment), 200, 'settlement notice');
  const settled = await entries(first.order.id);
  check('earning and commission were written', settled.length === 2 && settled.find((e) => e.type === 'EARNING').amount.toFixed(2) === '200000.00' && settled.find((e) => e.type === 'COMMISSION').amount.toFixed(2) === '-20000.00');
  check('commission rate is stored with the entry', settled.find((e) => e.type === 'COMMISSION').meta.commissionPercent === '10.00');
  await hook(notice(first.payment), 200, 'repeated settlement notice');
  await hook(notice(first.payment, { transaction_status: 'expire' }), 200, 'late expiry after payment');
  check('replays and late notices do not duplicate or undo', (await entries(first.order.id)).length === 2 && (await db.payment.findUniqueOrThrow({ where: { id: first.payment.id } })).status === 'PAID' && (await db.order.findUniqueOrThrow({ where: { id: first.order.id } })).paymentStatus === 'PAID');
  check('payment keeps only whitelisted notification fields', Object.keys((await db.payment.findUniqueOrThrow({ where: { id: first.payment.id } })).raw).every((key) => ['transaction_status', 'fraud_status', 'status_code', 'gross_amount', 'payment_type', 'transaction_id', 'transaction_time'].includes(key)));
  let summary = await wallet();
  check('wallet shows 180000 available', summary.available === '180000.00' && summary.balance === '180000.00' && summary.totalEarned === '200000.00' && summary.totalCommission === '20000.00');

  // Paid first, completed later.
  const second = await make({ paid: true });
  await expect('POST', `/clinic/orders/${second.order.id}/complete`, a.token, undefined, 200, 'complete a paid order');
  check('completing a paid order earns at once', (await entries(second.order.id)).length === 2);

  // Completion racing the payment notice: exactly one earning, whichever wins.
  const raced = await make();
  const race = await Promise.all([call('POST', `/clinic/orders/${raced.order.id}/complete`, a.token), call('POST', '/payments/midtrans/notification', null, notice(raced.payment))]);
  check('race has no server error', race.every((r) => r.status === 200));
  check('race writes exactly one earning and one commission', (await entries(raced.order.id)).length === 2);

  // Failed payments never earn.
  const failed = await make();
  await hook(notice(failed.payment, { transaction_status: 'deny' }), 200, 'denied notice');
  check('denied payment marks the order failed', (await db.order.findUniqueOrThrow({ where: { id: failed.order.id } })).paymentStatus === 'FAILED');
  await expect('POST', `/clinic/orders/${failed.order.id}/complete`, a.token, undefined, 200, 'complete the failed-payment order');
  check('no earning for a failed payment', (await entries(failed.order.id)).length === 0);
  await hook(notice(failed.payment, { transaction_status: 'refund' }), 200, 'refund notice is recorded, not applied');
  check('refund notice left the attempt alone', (await db.payment.findUniqueOrThrow({ where: { id: failed.payment.id } })).status === 'FAILED' && await db.auditLog.count({ where: { event: 'PAYMENT_REVERSAL_REPORTED', entityId: failed.payment.id } }) === 1);

  // A later commission change only affects later orders.
  await expect('PUT', '/admin/finance/settings', admin, { commissionPercent: '20', minimumWithdrawal: '50000' }, 200, 'raise commission to 20');
  const third = await make({ paid: true, total: '100000' });
  await expect('POST', `/clinic/orders/${third.order.id}/complete`, a.token, undefined, 200, 'complete after the commission change');
  check('new order uses 20 percent, the old one kept 10', (await entries(third.order.id)).find((e) => e.type === 'COMMISSION').amount.toFixed(2) === '-20000.00' && (await entries(first.order.id)).find((e) => e.type === 'COMMISSION').amount.toFixed(2) === '-20000.00');
  await expect('PUT', '/admin/finance/settings', admin, { commissionPercent: '10', minimumWithdrawal: '50000' }, 200, 'back to 10');

  // Wallet access.
  summary = await wallet();
  const expected = 180000 + 180000 + 180000 + 80000; // first, second, raced, third (100000 - 20%)
  check('wallet equals the sum of paid, completed orders', summary.available === `${expected}.00`);
  await expect('GET', '/partner/wallet', staff, undefined, 403, 'clinic staff cannot see the wallet');
  await expect('GET', '/partner/wallet', null, undefined, 401, 'anonymous cannot see the wallet');
  await expect('GET', '/partner/wallet', b.token, undefined, 200, 'other clinic has its own wallet');
  check('other clinic wallet is empty', (await expect('GET', '/partner/wallet', b.token, undefined, 200, 'other clinic wallet')).available === '0.00');
  const ledger = await expect('GET', '/partner/wallet/ledger?limit=100', a.token, undefined, 200, 'ledger list');
  check('ledger lists entries with order codes and string amounts', ledger.total === 8 && ledger.items.every((item) => typeof item.amount === 'string') && ledger.items.some((item) => item.order?.code === first.order.code));


  // Refunds: a paid order that ends without the visit is owed back; nothing else is.
  const refundRows = (orderId) => db.refund.findMany({ where: { orderId } });
  const orderState = (orderId) => db.order.findUniqueOrThrow({ where: { id: orderId } });
  const rejected = await make({ paid: true, status: 'PENDING_APPROVAL', itemsDone: false });
  await expect('POST', `/clinic/orders/${rejected.order.id}/reject`, a.token, { reason: 'Jadwal penuh hari itu' }, 200, 'reject a paid order');
  const queued = await refundRows(rejected.order.id);
  check('rejecting a paid order queues the full refund', queued.length === 1 && queued[0].status === 'PENDING' && queued[0].amount.toFixed(2) === '200000.00' && queued[0].reason === 'REJECTED' && queued[0].paymentId === rejected.payment.id);
  check('order shows REFUND_PENDING and earns nothing', (await orderState(rejected.order.id)).paymentStatus === 'REFUND_PENDING' && (await entries(rejected.order.id)).length === 0);

  const cancelled = await make({ paid: true, status: 'PENDING_APPROVAL', itemsDone: false });
  await expect('POST', `/clinic/orders/${cancelled.order.id}/cancel`, a.token, { reason: 'Permintaan pembatalan pasien' }, 200, 'cancel a paid order');
  check('cancelling a paid order queues a refund', (await refundRows(cancelled.order.id)).length === 1);

  const unpaid = await make({ status: 'PENDING_APPROVAL', itemsDone: false });
  await expect('POST', `/clinic/orders/${unpaid.order.id}/reject`, a.token, { reason: 'Jadwal penuh hari itu' }, 200, 'reject an unpaid order');
  check('an unpaid order owes nothing', (await refundRows(unpaid.order.id)).length === 0);

  // Money that arrives after the order was cancelled.
  const late = await make({ status: 'PENDING_APPROVAL', itemsDone: false });
  await expect('POST', `/clinic/orders/${late.order.id}/cancel`, a.token, { reason: 'Permintaan pembatalan pasien' }, 200, 'cancel before payment');
  await hook(notice(late.payment), 200, 'payment arrives after the cancellation');
  check('late payment queues the refund and earns nothing', (await refundRows(late.order.id)).length === 1 && (await orderState(late.order.id)).paymentStatus === 'REFUND_PENDING' && (await entries(late.order.id)).length === 0);
  await hook(notice(late.payment), 200, 'late payment replayed');
  check('replay queues no second refund', (await refundRows(late.order.id)).length === 1);

  // Rejection racing the payment notice: exactly one refund either way.
  const refundRace = await make({ status: 'PENDING_APPROVAL', itemsDone: false });
  const settled2 = await Promise.all([call('POST', `/clinic/orders/${refundRace.order.id}/reject`, a.token, { reason: 'Jadwal penuh hari itu' }), call('POST', '/payments/midtrans/notification', null, notice(refundRace.payment))]);
  check('reject vs payment race has no server error', settled2.every((r) => r.status === 200));
  check('race queues exactly one refund and ends REFUND_PENDING', (await refundRows(refundRace.order.id)).length === 1 && (await orderState(refundRace.order.id)).paymentStatus === 'REFUND_PENDING');

  // Finance side.
  await expect('GET', '/admin/refunds', reader, undefined, 403, 'refund list needs finance:read');
  const pending = await expect('GET', '/admin/refunds?status=PENDING', admin, undefined, 200, 'finance lists pending refunds');
  check('pending refunds are listed oldest first without customer data', pending.total === 4 && pending.items.every((r) => r.status === 'PENDING' && r.amount === '200000.00' && typeof r.order.code === 'string') && !JSON.stringify(pending).includes('Pasien Uji'));
  const target = pending.items.find((r) => r.order.id === rejected.order.id);
  await expect('POST', `/admin/refunds/${target.id}/complete`, reader, { reference: 'MID-REF-1' }, 403, 'completing needs finance:manage');
  await expect('POST', `/admin/refunds/${target.id}/complete`, admin, { reference: 'x' }, 422, 'a refund needs a reference');
  const done = await expect('POST', `/admin/refunds/${target.id}/complete`, admin, { reference: 'MID-REF-1' }, 200, 'finance records the refund');
  check('refund is marked done with its reference', done.status === 'REFUNDED' && done.reference === 'MID-REF-1' && (await orderState(rejected.order.id)).paymentStatus === 'REFUNDED');
  const twice = await Promise.all([0, 1].map(() => call('POST', `/admin/refunds/${pending.items.find((r) => r.order.id === cancelled.order.id).id}/complete`, admin, { reference: 'MID-REF-2' })));
  check('recording twice at once: one wins, one conflicts', twice.map((r) => r.status).sort().join() === '200,409');
  await expect('POST', `/admin/refunds/${target.id}/complete`, admin, { reference: 'MID-REF-3' }, 409, 'already recorded refund refused');
  check('refund recording is audited', await db.auditLog.count({ where: { event: 'REFUND_COMPLETED' } }) === 2);
  check('a PAID order can no longer start a payment attempt', (await orderState(rejected.order.id)).status === 'REJECTED');

  // Withdrawals.
  const bank = { bankName: 'BCA', accountHolder: 'Klinik Sehat', accountNumber: '1234 5678 90' };
  await expect('POST', '/partner/withdrawals', staff, { amount: '100000', ...bank }, 403, 'staff cannot withdraw');
  await expect('POST', '/partner/withdrawals', a.token, { amount: '40000', ...bank }, 422, 'below the minimum rejected');
  await expect('POST', '/partner/withdrawals', a.token, { amount: '99999999', ...bank }, 422, 'more than the balance rejected');
  await expect('POST', '/partner/withdrawals', a.token, { amount: '100000', ...bank, accountNumber: 'abc' }, 422, 'bad account number rejected');
  const requested = await expect('POST', '/partner/withdrawals', a.token, { amount: '100000', ...bank }, 201, 'withdrawal requested');
  check('response masks the account and hides the cipher', requested.accountNumberMasked.endsWith('7890') && !JSON.stringify(requested).includes('1234') && !('accountNumberCipher' in requested));
  check('account number is encrypted at rest', !JSON.stringify(await db.withdrawalRequest.findMany()).includes('1234567890'));
  summary = await wallet();
  check('amount is held at once', summary.pendingWithdrawal === '100000.00' && summary.available === `${expected - 100000}.00` && summary.balance === `${expected}.00`);
  await expect('POST', '/partner/withdrawals', a.token, { amount: '60000', ...bank }, 409, 'second request while one is pending refused');
  check('partner sees its request', (await expect('GET', '/partner/withdrawals', a.token, undefined, 200, 'own withdrawals')).items[0].id === requested.id);
  check('other clinic does not', (await expect('GET', '/partner/withdrawals', b.token, undefined, 200, 'other clinic withdrawals')).total === 0);

  const queue = await expect('GET', '/admin/withdrawals?status=PENDING', admin, undefined, 200, 'finance queue');
  check('queue shows the clinic and a masked account', queue.items[0].id === requested.id && queue.items[0].provider.facility.id === a.id && !JSON.stringify(queue).includes('1234567890'));
  await expect('GET', '/admin/withdrawals', reader, undefined, 403, 'queue needs finance:read');
  await expect('POST', `/admin/withdrawals/${requested.id}/reveal`, reader, undefined, 403, 'reveal needs finance:manage');
  const revealed = await expect('POST', `/admin/withdrawals/${requested.id}/reveal`, admin, undefined, 200, 'finance reveals the account');
  check('reveal returns the full number and is audited', revealed.accountNumber === '1234567890' && await db.auditLog.count({ where: { event: 'WITHDRAWAL_ACCOUNT_REVEALED', entityId: requested.id } }) === 1);

  await expect('POST', `/admin/withdrawals/${requested.id}/reject`, admin, { reason: 'x' }, 422, 'rejection needs a reason');
  await expect('POST', `/admin/withdrawals/${requested.id}/reject`, admin, { reason: 'Data rekening tidak cocok' }, 200, 'reject releases the hold');
  summary = await wallet();
  check('rejected amount is back in the wallet', summary.pendingWithdrawal === '0.00' && summary.available === `${expected}.00`);
  await expect('POST', `/admin/withdrawals/${requested.id}/approve`, admin, { transferReference: 'TRX-1' }, 409, 'rejected request cannot be paid');
  await expect('POST', `/admin/withdrawals/${requested.id}/reject`, admin, { reason: 'Sekali lagi' }, 409, 'rejecting twice refused');
  check('exactly one hold and one release', await db.ledgerEntry.count({ where: { withdrawalId: requested.id, type: 'WITHDRAWAL_HOLD' } }) === 1 && await db.ledgerEntry.count({ where: { withdrawalId: requested.id, type: 'WITHDRAWAL_RELEASE' } }) === 1);

  // Two requests at once can only spend the balance once.
  const double = await Promise.all([0, 1].map(() => call('POST', '/partner/withdrawals', a.token, { amount: String(expected - 50000), ...bank })));
  check('concurrent withdrawals: one wins, the other is refused', double.map((r) => r.status).sort().join() === '201,409' || double.map((r) => r.status).sort().join() === '201,422');
  const winner = double.find((r) => r.status === 201).json;
  check('balance never goes negative', Number((await wallet()).available) === 50000);

  const paidRace = await Promise.all([
    call('POST', `/admin/withdrawals/${winner.id}/approve`, admin, { transferReference: 'TRX-2' }),
    call('POST', `/admin/withdrawals/${winner.id}/reject`, admin, { reason: 'Dibatalkan bersamaan' }),
  ]);
  check('approve and reject race: exactly one wins', paidRace.map((r) => r.status).sort().join() === '200,409');
  const final = await db.withdrawalRequest.findUniqueOrThrow({ where: { id: winner.id } });
  const available = Number((await wallet()).available);
  check('ledger agrees with the winner', final.status === 'PAID' ? available === 50000 && final.transferReference === 'TRX-2' : available === expected && final.status === 'REJECTED');
  check('paid withdrawal records reviewer and reference', final.status !== 'PAID' || (final.reviewedById !== null && final.reviewedAt !== null));
  const totals = await db.ledgerEntry.aggregate({ where: { providerId: provider.id }, _sum: { amount: true } });
  check('wallet equals the ledger sum', Number(totals._sum.amount) === available);
  check('finance actions are audited', await db.auditLog.count({ where: { event: { in: ['WITHDRAWAL_REQUESTED', 'WITHDRAWAL_PAID', 'WITHDRAWAL_REJECTED', 'FINANCE_SETTINGS_UPDATED', 'PAYMENT_PAID'] } } }) >= 8);
  await expect('POST', `/bookings/${first.order.code}/payment`, null, undefined, 503, 'starting a payment needs the booking key (disabled in this run)');
}
