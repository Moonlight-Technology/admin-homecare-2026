import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { commissionFor, DEFAULT_FINANCE_SETTINGS, FinanceSettingsService } from './finance-settings.service';
import { LedgerService } from './ledger.service';
import { attemptStatusOf, PaymentsService, type MidtransNotification } from './payments.service';
import { queueRefundIfNeeded, RefundsService } from './refunds.service';
import { WithdrawalsService } from './withdrawals.service';

const KEY = 'SB-Mid-server-test-key';
const sign = (n: MidtransNotification, key = KEY) => createHash('sha512').update(`${n.order_id}${n.status_code}${n.gross_amount}${key}`).digest('hex');
const config = (values: Record<string, string>) => ({ get: (key: string) => values[key], getOrThrow: (key: string) => values[key] });

describe('commission', () => {
  it('rounds to the sen and uses the percent given', () => {
    expect(commissionFor('150000.00', '10').toFixed(2)).toBe('15000.00');
    expect(commissionFor('99999.99', '12.5').toFixed(2)).toBe('12500.00');
    expect(commissionFor('100000', '0').toFixed(2)).toBe('0.00');
  });

  it('defaults to 10 percent and 50000 minimum until the platform saves its own', async () => {
    const service = new FinanceSettingsService({ platformSetting: { findUnique: jest.fn(async () => null) } } as never, {} as never);
    expect(await service.get()).toEqual(DEFAULT_FINANCE_SETTINGS);
    const partial = new FinanceSettingsService({ platformSetting: { findUnique: jest.fn(async () => ({ value: { commissionPercent: '7.50' } })) } } as never, {} as never);
    expect(await partial.get()).toEqual({ commissionPercent: '7.50', minimumWithdrawal: '50000' });
  });
});

describe('Midtrans status mapping', () => {
  it.each([
    [{ transaction_status: 'settlement' }, 'PAID'],
    [{ transaction_status: 'capture', fraud_status: 'accept' }, 'PAID'],
    [{ transaction_status: 'capture', fraud_status: 'challenge' }, 'PENDING'],
    [{ transaction_status: 'pending' }, 'PENDING'],
    [{ transaction_status: 'deny' }, 'FAILED'],
    [{ transaction_status: 'cancel' }, 'FAILED'],
    [{ transaction_status: 'expire' }, 'EXPIRED'],
    [{ transaction_status: 'refund' }, null],
    [{ transaction_status: 'chargeback' }, null],
  ])('%j → %s', (input, expected) => expect(attemptStatusOf(input)).toBe(expected));
});

describe('payment notifications', () => {
  const source = { actorId: null, scope: 'PUBLIC' as const };
  const base: MidtransNotification = { order_id: 'NKS-1-1', status_code: '200', gross_amount: '150000.00', transaction_status: 'settlement', payment_type: 'qris', transaction_id: 't1' };

  function setup(payment: Record<string, unknown> | null = { id: 'p1', orderId: 'o1', gatewayOrderId: 'NKS-1-1', amount: new Prisma.Decimal(150000), status: 'PENDING' }, updated = 1, orderStatus = 'IN_PROGRESS') {
    const tx = {
      payment: { updateMany: jest.fn(async () => ({ count: updated })), count: jest.fn(async () => 0), findFirst: jest.fn(async () => ({ id: 'p1', amount: new Prisma.Decimal(150000) })) },
      order: { update: jest.fn(), updateMany: jest.fn(), findUnique: jest.fn(async () => ({ status: orderStatus, paymentStatus: 'PAID' })) },
      refund: { createMany: jest.fn(async () => ({ count: 1 })) },
    };
    const prisma = { payment: { findUnique: jest.fn(async () => payment) }, $transaction: jest.fn(async (run: (t: unknown) => unknown) => run(tx)) };
    const ledger = { settleOrder: jest.fn(async () => true) };
    const audit = { record: jest.fn() };
    const service = new PaymentsService(prisma as never, config({ MIDTRANS_SERVER_KEY: KEY }) as never, audit as never, ledger as never);
    return { service, tx, ledger, audit, prisma };
  }

  it('accepts only the exact signature', () => {
    const { service } = setup();
    expect(service.verifySignature({ ...base, signature_key: sign(base) }, KEY)).toBe(true);
    expect(service.verifySignature({ ...base, signature_key: sign(base, 'other-key') }, KEY)).toBe(false);
    expect(service.verifySignature({ ...base, signature_key: 'zz' }, KEY)).toBe(false);
    expect(service.verifySignature({ ...base, gross_amount: '1.00', signature_key: sign(base) }, KEY)).toBe(false);
    expect(service.verifySignature({ ...base }, KEY)).toBe(false);
  });

  it('rejects a bad signature before touching the database', async () => {
    const { service, prisma } = setup();
    await expect(service.handleNotification({ ...base, signature_key: 'bad' }, source)).rejects.toMatchObject({ status: 401 });
    expect(prisma.payment.findUnique).not.toHaveBeenCalled();
  });

  it('refuses a notice whose amount differs from the one requested', async () => {
    const { service, tx } = setup();
    const forged = { ...base, gross_amount: '1000.00' };
    await expect(service.handleNotification({ ...forged, signature_key: sign(forged) }, source)).rejects.toMatchObject({ code: 'PAYMENT_AMOUNT_MISMATCH' });
    expect(tx.order.update).not.toHaveBeenCalled();
  });

  it('marks the order paid and settles the ledger in the same transaction', async () => {
    const { service, tx, ledger } = setup();
    await expect(service.handleNotification({ ...base, signature_key: sign(base) }, source)).resolves.toEqual({ received: true, status: 'PAID' });
    expect(tx.order.update).toHaveBeenCalledWith({ where: { id: 'o1' }, data: { paymentStatus: 'PAID' } });
    expect(ledger.settleOrder).toHaveBeenCalledWith(tx, 'o1');
  });

  it('queues a refund when the money arrives after the order was cancelled', async () => {
    const { service, tx } = setup(undefined, 1, 'CANCELLED');
    await service.handleNotification({ ...base, signature_key: sign(base) }, source);
    expect(tx.refund.createMany).toHaveBeenCalledWith({ skipDuplicates: true, data: [{ orderId: 'o1', paymentId: 'p1', amount: new Prisma.Decimal(150000), reason: 'CANCELLED' }] });
    expect(tx.order.update).toHaveBeenLastCalledWith({ where: { id: 'o1' }, data: { paymentStatus: 'REFUND_PENDING' } });
  });

  it('queues no refund for an order that is still alive', async () => {
    const { service, tx } = setup();
    await service.handleNotification({ ...base, signature_key: sign(base) }, source);
    expect(tx.refund.createMany).not.toHaveBeenCalled();
  });

  it('does nothing for a repeated notice', async () => {
    const { service, tx, ledger } = setup(undefined, 0);
    await service.handleNotification({ ...base, signature_key: sign(base) }, source);
    expect(tx.order.update).not.toHaveBeenCalled();
    expect(ledger.settleOrder).not.toHaveBeenCalled();
  });

  it('marks the order failed only when no other attempt is open', async () => {
    const { service, tx } = setup();
    const expired = { ...base, transaction_status: 'expire' };
    await service.handleNotification({ ...expired, signature_key: sign(expired) }, source);
    expect(tx.order.updateMany).toHaveBeenCalledWith({ where: { id: 'o1', paymentStatus: { not: 'PAID' } }, data: { paymentStatus: 'FAILED' } });
    expect(tx.order.update).not.toHaveBeenCalled();
  });

  it('answers 404 for an unknown payment and 503 when payments are off', async () => {
    const { service } = setup(null);
    await expect(service.handleNotification({ ...base, signature_key: sign(base) }, source)).rejects.toMatchObject({ status: 404 });
    const off = new PaymentsService({} as never, config({}) as never, {} as never, {} as never);
    await expect(off.handleNotification(base, source)).rejects.toMatchObject({ code: 'PAYMENTS_DISABLED' });
  });
});

describe('settling an order', () => {
  const order = { id: 'o1', providerId: 'pr1', status: 'COMPLETED', paymentStatus: 'PAID', itemSubtotal: new Prisma.Decimal('200000.00'), feeTotal: new Prisma.Decimal('0.00'), grandTotal: new Prisma.Decimal('200000.00'), currency: 'IDR' };

  function setup(overrides: Record<string, unknown> = {}, earned = 0) {
    const db = {
      order: { findUnique: jest.fn(async () => ({ ...order, ...overrides })) },
      ledgerEntry: { count: jest.fn(async () => earned), createMany: jest.fn(async () => ({ count: 2 })) },
      platformSetting: { findUnique: jest.fn(async () => ({ value: { commissionPercent: '12.50' } })) },
    };
    const ledger = new LedgerService({} as never, new FinanceSettingsService({} as never, {} as never));
    return { db, ledger };
  }

  it('credits and charges commission on the services and visit fee before a voucher (the platform bears the discount)', async () => {
    const { db, ledger } = setup({ itemSubtotal: new Prisma.Decimal('200000.00'), feeTotal: new Prisma.Decimal('25000.00'), grandTotal: new Prisma.Decimal('205000.00') });
    await expect(ledger.settleOrder(db as never, 'o1')).resolves.toBe(true);
    const calls = db.ledgerEntry.createMany.mock.calls as unknown as Array<[{ data: Array<{ type: string; amount: Prisma.Decimal; meta: Record<string, string> }> }]>;
    const { data } = calls[0]![0];
    expect(data.find((entry) => entry.type === 'EARNING')!.amount.toFixed(2)).toBe('225000.00');
    expect(data.find((entry) => entry.type === 'COMMISSION')!.amount.toFixed(2)).toBe('-28125.00');
    expect(data.find((entry) => entry.type === 'EARNING')!.meta).toMatchObject({ grandTotal: '205000.00', discount: '20000.00' });
  });

  it('writes the earning and the negative commission once the order is completed and paid', async () => {
    const { db, ledger } = setup();
    await expect(ledger.settleOrder(db as never, 'o1')).resolves.toBe(true);
    const [{ data, skipDuplicates }] = db.ledgerEntry.createMany.mock.calls[0] as unknown as [{ data: Array<{ type: string; amount: Prisma.Decimal; meta: unknown }>; skipDuplicates: boolean }];
    expect(skipDuplicates).toBe(true);
    expect(data.map((entry) => [entry.type, entry.amount.toFixed(2)])).toEqual([['EARNING', '200000.00'], ['COMMISSION', '-25000.00']]);
    expect(data[1]!.meta).toEqual({ commissionPercent: '12.50' });
  });

  it.each([
    ['unpaid', { paymentStatus: 'UNPAID' }],
    ['not completed', { status: 'IN_PROGRESS' }],
    ['cancelled', { status: 'CANCELLED' }],
  ])('writes nothing for an order that is %s', async (_name, overrides) => {
    const { db, ledger } = setup(overrides);
    await expect(ledger.settleOrder(db as never, 'o1')).resolves.toBe(false);
    expect(db.ledgerEntry.createMany).not.toHaveBeenCalled();
  });

  it('does not credit twice', async () => {
    const { db, ledger } = setup({}, 1);
    await expect(ledger.settleOrder(db as never, 'o1')).resolves.toBe(false);
    expect(db.ledgerEntry.createMany).not.toHaveBeenCalled();
  });
});

describe('withdrawal rules', () => {
  const source = { actorId: 'u1', scope: 'FACILITY' as const };
  const dto = { amount: '100000', bankName: 'BCA', accountHolder: 'Klinik Sehat', accountNumber: '1234567890' };

  function setup({ pending = 0, available = '500000', minimum = '50000' } = {}) {
    const tx = {
      provider: { update: jest.fn() },
      withdrawalRequest: { count: jest.fn(async () => pending), create: jest.fn(async ({ data, select }: { data: Record<string, unknown>; select: Record<string, true> }) => {
          const row: Record<string, unknown> = { id: 'w1', ...data, status: 'PENDING' };
          // Like Prisma, return only the selected columns.
          return Object.fromEntries(Object.keys(select).map((key) => [key, row[key]]));
        }) },
      ledgerEntry: { create: jest.fn() },
    };
    const prisma = { $transaction: jest.fn(async (run: (t: unknown) => unknown) => run(tx)) };
    const ledger = { available: jest.fn(async () => new Prisma.Decimal(available)) };
    const settings = { get: jest.fn(async () => ({ commissionPercent: '10', minimumWithdrawal: minimum })) };
    const audit = { record: jest.fn() };
    const service = new WithdrawalsService(prisma as never, audit as never, ledger as never, settings as never, config({ CREDENTIAL_ENCRYPTION_KEY: 'k'.repeat(40) }) as never);
    return { service, tx, audit };
  }

  it('holds the amount and never returns the full account number', async () => {
    const { service, tx } = setup();
    const result = await service.request('pr1', dto, source, 'f1');
    expect(tx.ledgerEntry.create).toHaveBeenCalledWith({ data: { providerId: 'pr1', withdrawalId: 'w1', type: 'WITHDRAWAL_HOLD', amount: new Prisma.Decimal(-100000) } });
    expect(JSON.stringify(result)).not.toContain('1234567890');
    expect(JSON.stringify(result)).not.toContain('Cipher');
    expect(result.accountNumberMasked.endsWith('7890')).toBe(true);
  });

  it('refuses amounts below the minimum, above the balance, or while another request is pending', async () => {
    await expect(setup().service.request('pr1', { ...dto, amount: '40000' }, source, 'f1')).rejects.toMatchObject({ code: 'WITHDRAWAL_BELOW_MINIMUM' });
    await expect(setup().service.request('pr1', { ...dto, amount: '0' }, source, 'f1')).rejects.toMatchObject({ code: 'WITHDRAWAL_BELOW_MINIMUM' });
    await expect(setup({ available: '99999.99' }).service.request('pr1', dto, source, 'f1')).rejects.toMatchObject({ code: 'INSUFFICIENT_BALANCE' });
    const blocked = setup({ pending: 1 });
    await expect(blocked.service.request('pr1', dto, source, 'f1')).rejects.toMatchObject({ code: 'WITHDRAWAL_PENDING' });
    expect(blocked.tx.ledgerEntry.create).not.toHaveBeenCalled();
  });
});

describe('refunds', () => {
  const db = (order: Record<string, unknown> | null, payment: Record<string, unknown> | null = { id: 'p1', amount: new Prisma.Decimal(150000) }, created = 1) => ({
    order: { findUnique: jest.fn(async () => order), update: jest.fn() },
    payment: { findFirst: jest.fn(async () => payment) },
    refund: { createMany: jest.fn(async () => ({ count: created })) },
  });

  it.each(['REJECTED', 'CANCELLED', 'EXPIRED'])('queues the full amount when a paid order is %s', async (status) => {
    const tx = db({ status, paymentStatus: 'PAID' });
    await expect(queueRefundIfNeeded(tx as never, 'o1')).resolves.toBe(true);
    expect(tx.refund.createMany).toHaveBeenCalledWith({ skipDuplicates: true, data: [{ orderId: 'o1', paymentId: 'p1', amount: new Prisma.Decimal(150000), reason: status }] });
    expect(tx.order.update).toHaveBeenCalledWith({ where: { id: 'o1' }, data: { paymentStatus: 'REFUND_PENDING' } });
  });

  it.each([
    ['unpaid', { status: 'CANCELLED', paymentStatus: 'UNPAID' }],
    ['already queued', { status: 'CANCELLED', paymentStatus: 'REFUND_PENDING' }],
    ['no-show', { status: 'NO_SHOW', paymentStatus: 'PAID' }],
    ['completed', { status: 'COMPLETED', paymentStatus: 'PAID' }],
    ['confirmed', { status: 'CONFIRMED', paymentStatus: 'PAID' }],
  ])('queues nothing for an order that is %s', async (_name, order) => {
    const tx = db(order);
    await expect(queueRefundIfNeeded(tx as never, 'o1')).resolves.toBe(false);
    expect(tx.refund.createMany).not.toHaveBeenCalled();
  });

  it('is a no-op when the refund already exists or no paid attempt is found', async () => {
    const dup = db({ status: 'CANCELLED', paymentStatus: 'PAID' }, undefined, 0);
    await expect(queueRefundIfNeeded(dup as never, 'o1')).resolves.toBe(false);
    expect(dup.order.update).not.toHaveBeenCalled();
    await expect(queueRefundIfNeeded(db({ status: 'CANCELLED', paymentStatus: 'PAID' }, null) as never, 'o1')).resolves.toBe(false);
  });

  it('records a refund once and refuses a second time', async () => {
    const tx = {
      refund: {
        findUnique: jest.fn(async () => ({ orderId: 'o1' })),
        updateMany: jest.fn().mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 }),
        findUniqueOrThrow: jest.fn(async () => ({ id: 'r1', amount: new Prisma.Decimal(150000), reason: 'CANCELLED', status: 'REFUNDED', reference: 'MID-1', processedAt: null, createdAt: new Date(), order: { id: 'o1', code: 'NKS-1', patientSnapshot: {} }, payment: {} })),
      },
      order: { update: jest.fn() },
    };
    const prisma = { $transaction: jest.fn(async (run: (t: unknown) => unknown) => run(tx)) };
    const service = new RefundsService(prisma as never, { record: jest.fn() } as never);
    const done = await service.complete('r1', 'MID-1', { actorId: 'admin', scope: 'PLATFORM' });
    expect(done).toMatchObject({ status: 'REFUNDED', amount: '150000.00', order: { code: 'NKS-1' } });
    expect(JSON.stringify(done)).not.toContain('patientSnapshot');
    expect(tx.order.update).toHaveBeenCalledWith({ where: { id: 'o1' }, data: { paymentStatus: 'REFUNDED' } });
    await expect(service.complete('r1', 'MID-2', { actorId: 'admin', scope: 'PLATFORM' })).rejects.toMatchObject({ code: 'REFUND_ALREADY_DONE' });
  });
});
