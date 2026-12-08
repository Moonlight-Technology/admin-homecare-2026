import { Prisma, type OrderStatus, type PaymentStatus } from '@prisma/client';
import type { PrismaService } from '../../prisma/prisma.service';
import type { AuditService } from '../audit/audit.service';
import type { PaymentsService } from '../finance/payments.service';
import type { BookingsService } from '../orders/bookings.service';
import { CustomerOrdersService, TAB_WHERE, tabOf, uuidFrom } from './customer-orders.service';
import { ORDER_TABS } from './dto/customer-order.dto';

const source = { actorId: null, scope: 'PUBLIC' as const };
const KEY = 'attempt-0001';

describe('order tabs', () => {
  const statuses: OrderStatus[] = ['PENDING_APPROVAL', 'CONFIRMED', 'IN_PROGRESS', 'COMPLETED', 'REJECTED', 'CANCELLED', 'EXPIRED', 'NO_SHOW'];
  const payments: PaymentStatus[] = ['NOT_CONFIGURED', 'UNPAID', 'PAID', 'FAILED', 'REFUND_PENDING', 'REFUNDED'];
  const stages = ['NONE', 'EN_ROUTE', 'ARRIVED'];

  it('puts every combination in a tab', () => {
    for (const status of statuses) for (const paymentStatus of payments) for (const visitStage of stages) {
      expect(ORDER_TABS).toContain(tabOf({ status, paymentStatus, visitStage }));
    }
  });

  it('follows the customer’s journey', () => {
    expect(tabOf({ status: 'PENDING_APPROVAL', paymentStatus: 'UNPAID', visitStage: 'NONE' })).toBe('payment');
    expect(tabOf({ status: 'PENDING_APPROVAL', paymentStatus: 'NOT_CONFIGURED', visitStage: 'NONE' })).toBe('payment');
    expect(tabOf({ status: 'PENDING_APPROVAL', paymentStatus: 'PAID', visitStage: 'NONE' })).toBe('process');
    expect(tabOf({ status: 'CONFIRMED', paymentStatus: 'PAID', visitStage: 'NONE' })).toBe('confirmed');
    expect(tabOf({ status: 'CONFIRMED', paymentStatus: 'PAID', visitStage: 'EN_ROUTE' })).toBe('on-the-way');
    expect(tabOf({ status: 'CONFIRMED', paymentStatus: 'PAID', visitStage: 'ARRIVED' })).toBe('on-process');
    expect(tabOf({ status: 'IN_PROGRESS', paymentStatus: 'PAID', visitStage: 'ARRIVED' })).toBe('on-process');
    expect(tabOf({ status: 'COMPLETED', paymentStatus: 'PAID', visitStage: 'ARRIVED' })).toBe('done');
    for (const status of ['REJECTED', 'CANCELLED', 'EXPIRED', 'NO_SHOW'] as const) expect(tabOf({ status, paymentStatus: 'REFUND_PENDING', visitStage: 'NONE' })).toBe('cancel');
  });

  it('has a query for every tab, matching tabOf for the tabs that do not depend on payment', () => {
    expect(Object.keys(TAB_WHERE).sort()).toEqual([...ORDER_TABS].sort());
    expect(TAB_WHERE.done).toEqual({ status: 'COMPLETED' });
    expect(TAB_WHERE.cancel).toEqual({ status: { in: ['REJECTED', 'CANCELLED', 'EXPIRED', 'NO_SHOW'] } });
    expect(TAB_WHERE.payment).toEqual({ status: 'PENDING_APPROVAL', paymentStatus: { in: ['NOT_CONFIGURED', 'UNPAID', 'FAILED'] } });
    expect(TAB_WHERE.process).toEqual({ status: 'PENDING_APPROVAL', paymentStatus: { notIn: ['NOT_CONFIGURED', 'UNPAID', 'FAILED'] } });
  });
});

describe('uuidFrom', () => {
  it('is stable, UUID-shaped and different for different seeds', () => {
    const id = uuidFrom('c1:key:patient');
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(uuidFrom('c1:key:patient')).toBe(id);
    expect(uuidFrom('c1:other:patient')).not.toBe(id);
  });
});

function setup(state: { order?: Record<string, unknown> | null; customer?: unknown; selfPatient?: unknown; paidOrder?: boolean; duplicateReview?: boolean; legacy?: Array<Record<string, unknown>> } = {}) {
  const orderRow = state.order === undefined ? { id: 'o1', code: 'NK-261209-ABC234', status: 'PENDING_APPROVAL', version: 0, paymentStatus: 'UNPAID', facilityId: 'f1', providerId: 'prov-1' } : state.order;
  const writes: Array<[string, unknown]> = [];
  const order = {
    findFirst: jest.fn(async (args: { where: { customerId: string } }) => (orderRow && args.where.customerId === 'c1' ? orderRow : null)),
    findMany: jest.fn(async () => []),
    count: jest.fn(async () => 0),
    updateMany: jest.fn(async () => ({ count: 1 })),
    // Read back by the shared transition to decide whether a refund is owed.
    findUnique: jest.fn(async () => ({ status: 'CANCELLED', paymentStatus: state.paidOrder ? 'PAID' : 'UNPAID' })),
    update: jest.fn(async () => ({})),
  };
  const patient = {
    findFirst: jest.fn(async () => state.selfPatient ?? null),
    create: jest.fn(async (args: unknown) => { writes.push(['patient.create', args]); return { id: 'self-1' }; }),
    upsert: jest.fn(async (args: unknown) => { writes.push(['patient.upsert', args]); return {}; }),
  };
  const prisma = {
    order,
    patient,
    customer: { findUnique: jest.fn(async () => ('customer' in state ? state.customer : { name: 'Customer Uji', phone: '6281234567890', birthDate: new Date('1990-05-17T00:00:00Z') })) },
    payment: { findMany: jest.fn(async () => []), findFirst: jest.fn(async () => ({ id: 'pay-1', amount: new Prisma.Decimal('150000') })) },
    refund: { createMany: jest.fn(async () => ({ count: 1 })) },
    legacyOrder: { findMany: jest.fn(async () => state.legacy ?? []), count: jest.fn(async () => (state.legacy ?? []).length), findFirst: jest.fn(async (args: { where: { customerId: string; code: string } }) => ((state.legacy ?? []).find((row) => row.code === args.where.code && args.where.customerId === 'c1') ?? null)) },
    review: { create: jest.fn(async (args: { data: Record<string, unknown> }) => { if (state.duplicateReview) throw new Prisma.PrismaClientKnownRequestError('unique', { code: 'P2002', clientVersion: 'x' }); writes.push(['review.create', args]); return { rating: args.data.rating, notes: args.data.notes, createdAt: new Date() }; }) },
    orderStatusHistory: { create: jest.fn(async () => ({})) },
  } as Record<string, unknown>;
  prisma.$transaction = jest.fn(async (run: (tx: unknown) => unknown) => run(prisma));
  const bookings = {
    create: jest.fn(async () => ({
      id: 'o1', code: 'NK-261209-ABC234', status: 'PENDING_APPROVAL',
      itemSubtotal: new Prisma.Decimal('200000'), feeTotal: new Prisma.Decimal('25000'), discountTotal: new Prisma.Decimal('0'), voucherSnapshot: null, grandTotal: new Prisma.Decimal('225000'),
      items: [{ id: 'i1', offeringId: 'off-1', nameSnapshot: 'Pemeriksaan', priceSnapshot: new Prisma.Decimal('200000'), quantity: 1, durationMinutes: 30 }],
    })),
  } as unknown as BookingsService;
  const payments = { start: jest.fn(async () => ({ snapToken: 'tok' })) } as unknown as PaymentsService;
  const audit = { record: jest.fn(async () => undefined) } as unknown as AuditService;
  const service = new CustomerOrdersService(prisma as unknown as PrismaService, bookings, payments, audit);
  return { service, prisma, order, patient, bookings, payments, audit, writes, refund: prisma.refund as { createMany: jest.Mock }, reviewTable: prisma.review as { create: jest.Mock } };
}

const body = (overrides: Record<string, unknown> = {}) => ({ forSelf: true, facilityId: 'f1', mode: 'HOMECARE' as const, scheduledAt: '2026-12-20T02:00:00.000Z', items: [{ offeringId: 'off-1', quantity: 1 }], ...overrides });

describe('CustomerOrdersService.create', () => {
  it('books for the customer themself from the profile, creating the self patient once', async () => {
    const { service, patient, bookings } = setup();
    await service.create('c1', body() as never, KEY);
    expect(patient.create).toHaveBeenCalledWith({ data: expect.objectContaining({ customerId: 'c1', isSelf: true, name: 'Customer Uji' }), select: { id: true } });
    expect(bookings.create).toHaveBeenCalledWith(expect.objectContaining({ customerId: 'c1', patient: { id: 'self-1', name: 'Customer Uji', phone: '6281234567890', birthYear: 1990 }, facilityId: 'f1', mode: 'HOMECARE' }), expect.any(String));
  });

  it('answers with money as two-place decimal strings', async () => {
    const { service } = setup();
    await expect(service.create('c1', body() as never, KEY)).resolves.toMatchObject({ code: 'NK-261209-ABC234', itemSubtotal: '200000.00', feeTotal: '25000.00', discountTotal: '0.00', voucher: null, grandTotal: '225000.00', items: [{ priceSnapshot: '200000.00' }] });
  });

  it('reuses an existing self patient', async () => {
    const { service, patient, bookings } = setup({ selfPatient: { id: 'self-9' } });
    await service.create('c1', body() as never, KEY);
    expect(patient.create).not.toHaveBeenCalled();
    expect(bookings.create).toHaveBeenCalledWith(expect.objectContaining({ patient: expect.objectContaining({ id: 'self-9' }) }), expect.any(String));
  });

  it('books for someone else with one patient row per attempt, so a retry does not add another', async () => {
    const { service, patient, bookings } = setup();
    const other = { name: 'Siti Rahma', phone: '081200000001', sex: 'FEMALE' as const, birthDate: '1988-04-09' };
    await service.create('c1', body({ forSelf: false, patient: other }) as never, KEY);
    await service.create('c1', body({ forSelf: false, patient: other }) as never, KEY);
    const ids = patient.upsert.mock.calls.map((call) => (call[0] as { where: { id: string } }).where.id);
    expect(ids[0]).toBe(ids[1]);
    expect(ids[0]).toBe(uuidFrom(`c1:${KEY}:patient`));
    expect(bookings.create).toHaveBeenCalledWith(expect.objectContaining({ patient: expect.objectContaining({ name: 'Siti Rahma', sex: 'FEMALE', birthYear: 1988 }) }), expect.any(String));
  });

  it('rejects a missing or future patient birth date before booking anything', async () => {
    const { service, bookings } = setup();
    await expect(service.create('c1', body({ forSelf: false }) as never, KEY)).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(service.create('c1', body({ forSelf: false, patient: { name: 'Siti', sex: 'FEMALE', birthDate: '2999-01-01' } }) as never, KEY)).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(bookings.create).not.toHaveBeenCalled();
  });

  it('scopes the idempotency key to the customer and keeps it inside the 100-character limit', async () => {
    const { service, bookings } = setup();
    await service.create('c1', body() as never, 'k'.repeat(50));
    const key = (bookings.create as jest.Mock).mock.calls[0]![1] as string;
    expect(key.startsWith('c-c1-')).toBe(true);
    expect(key.length).toBeLessThanOrEqual(100);
  });

  it('refuses a customer that no longer exists', async () => {
    const { service, bookings } = setup({ customer: null });
    await expect(service.create('c1', body() as never, KEY)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(bookings.create).not.toHaveBeenCalled();
  });
});

describe('CustomerOrdersService reads and payment', () => {
  it('lists only the customer’s own orders in the tab, with the size of every tab', async () => {
    const { service, order } = setup();
    const result = await service.list('c1', { tab: 'process', page: 1, limit: 20, sortOrder: 'desc' });
    expect(order.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { customerId: 'c1', ...TAB_WHERE.process } }));
    expect(Object.keys(result.counts).sort()).toEqual([...ORDER_TABS].sort());
  });

  it('answers 404 for another customer’s order on every read and action', async () => {
    const { service, payments } = setup();
    await expect(service.detail('c2', 'NK-261209-ABC234')).rejects.toMatchObject({ status: 404 });
    await expect(service.tracking('c2', 'NK-261209-ABC234')).rejects.toMatchObject({ status: 404 });
    await expect(service.paymentStatus('c2', 'NK-261209-ABC234')).rejects.toMatchObject({ status: 404 });
    await expect(service.startPayment('c2', 'NK-261209-ABC234', source)).rejects.toMatchObject({ status: 404 });
    await expect(service.cancel('c2', 'NK-261209-ABC234', {}, source)).rejects.toMatchObject({ status: 404 });
    expect(payments.start).not.toHaveBeenCalled();
  });

  it('starts the payment for the owner, with the customer as the actor', async () => {
    const { service, payments } = setup();
    await expect(service.startPayment('c1', 'NK-261209-ABC234', source)).resolves.toEqual({ snapToken: 'tok' });
    expect(payments.start).toHaveBeenCalledWith('NK-261209-ABC234', expect.objectContaining({ actorId: 'c1' }));
  });

  it('shows the redirect URL of an attempt only while it is still open', async () => {
    const attempt = (status: string) => ({ status, amount: new Prisma.Decimal('150000'), paymentType: null, paidAt: null, redirectUrl: 'https://pay.test/x', createdAt: new Date() });
    const open = setup();
    (open.prisma.payment as { findMany: jest.Mock }).findMany.mockResolvedValueOnce([attempt('PENDING')]);
    await expect(open.service.paymentStatus('c1', 'NK-261209-ABC234')).resolves.toMatchObject({ canPay: true, latestAttempt: { status: 'PENDING', redirectUrl: 'https://pay.test/x', amount: '150000.00' } });
    const failed = setup();
    (failed.prisma.payment as { findMany: jest.Mock }).findMany.mockResolvedValueOnce([attempt('FAILED')]);
    await expect(failed.service.paymentStatus('c1', 'NK-261209-ABC234')).resolves.toMatchObject({ latestAttempt: { status: 'FAILED', redirectUrl: null } });
  });
});

describe('CustomerOrdersService.cancel (plan C4)', () => {
  it.each(['CONFIRMED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED', 'REJECTED', 'EXPIRED', 'NO_SHOW'])('refuses a %s order and changes nothing', async (status) => {
    const { service, order } = setup({ order: { id: 'o1', code: 'NK-261209-ABC234', status, version: 3, paymentStatus: 'PAID', facilityId: 'f1' } });
    await expect(service.cancel('c1', 'NK-261209-ABC234', {}, source)).rejects.toMatchObject({ status: 409, code: 'CUSTOMER_CANCEL_NOT_ALLOWED' });
    expect(order.updateMany).not.toHaveBeenCalled();
  });

  it('queues the full refund when the cancelled order was already paid, and none when it was not', async () => {
    const paid = setup({ paidOrder: true, order: { id: 'o1', code: 'NK-261209-ABC234', status: 'PENDING_APPROVAL', version: 0, paymentStatus: 'PAID', facilityId: 'f1' } });
    jest.spyOn(paid.service, 'detail').mockResolvedValue({} as never);
    await paid.service.cancel('c1', 'NK-261209-ABC234', {}, source);
    expect(paid.refund.createMany).toHaveBeenCalledWith({ skipDuplicates: true, data: [{ orderId: 'o1', paymentId: 'pay-1', amount: new Prisma.Decimal('150000'), reason: 'CANCELLED' }] });
    expect(paid.order.update).toHaveBeenCalledWith({ where: { id: 'o1' }, data: { paymentStatus: 'REFUND_PENDING' } });
    const unpaid = setup();
    jest.spyOn(unpaid.service, 'detail').mockResolvedValue({} as never);
    await unpaid.service.cancel('c1', 'NK-261209-ABC234', {}, source);
    expect(unpaid.refund.createMany).not.toHaveBeenCalled();
  });

  it('cancels a pending order through the shared transition, audited as the customer', async () => {
    const { service, order, audit, prisma } = setup();
    jest.spyOn(service, 'detail').mockResolvedValue({ status: 'CANCELLED' } as never);
    await service.cancel('c1', 'NK-261209-ABC234', { reason: 'Salah pilih jadwal' }, source);
    expect(order.updateMany).toHaveBeenCalledWith({ where: { id: 'o1', status: 'PENDING_APPROVAL', version: 0 }, data: { status: 'CANCELLED', version: { increment: 1 } } });
    expect((prisma.orderStatusHistory as { create: jest.Mock }).create).toHaveBeenCalledWith({ data: expect.objectContaining({ newStatus: 'CANCELLED', actorId: null, reason: 'Salah pilih jadwal' }) });
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ actorId: 'c1' }), expect.objectContaining({ event: 'ORDER_CANCELLED_BY_CUSTOMER' }), prisma);
  });
});

describe('CustomerOrdersService vouchers and reviews', () => {
  it('passes a voucher code on to the booking, and only when one was sent', async () => {
    const withCode = setup();
    await withCode.service.create('c1', body({ voucherCode: 'HEMAT10' }) as never, KEY);
    expect(withCode.bookings.create).toHaveBeenCalledWith(expect.objectContaining({ voucherCode: 'HEMAT10' }), expect.any(String));
    const without = setup();
    await without.service.create('c1', body() as never, KEY);
    expect((without.bookings.create as jest.Mock).mock.calls[0]![0]).not.toHaveProperty('voucherCode');
  });

  const completed = { id: 'o1', code: 'NK-261209-ABC234', status: 'COMPLETED', version: 5, paymentStatus: 'PAID', facilityId: 'f1', providerId: 'prov-1' };

  it('reviews a completed order once, for the clinic and provider of that order', async () => {
    const { service, writes, audit } = setup({ order: completed });
    await expect(service.review('c1', 'NK-261209-ABC234', { rating: 5, notes: 'Ramah' }, source)).resolves.toMatchObject({ rating: 5, notes: 'Ramah' });
    expect(writes[0]).toEqual(['review.create', { data: { orderId: 'o1', customerId: 'c1', providerId: 'prov-1', facilityId: 'f1', rating: 5, notes: 'Ramah' }, select: expect.any(Object) }]);
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ actorId: 'c1' }), expect.objectContaining({ event: 'ORDER_REVIEWED' }), expect.anything());
  });

  it.each(['PENDING_APPROVAL', 'CONFIRMED', 'IN_PROGRESS', 'CANCELLED', 'REJECTED', 'EXPIRED', 'NO_SHOW'])('refuses to review a %s order', async (status) => {
    const { service, reviewTable } = setup({ order: { ...completed, status } });
    await expect(service.review('c1', 'NK-261209-ABC234', { rating: 4 }, source)).rejects.toMatchObject({ status: 409, code: 'REVIEW_NOT_ALLOWED' });
    expect(reviewTable.create).not.toHaveBeenCalled();
  });

  it('answers 409 the second time, and 404 for another customer’s order', async () => {
    const duplicate = setup({ order: completed, duplicateReview: true });
    await expect(duplicate.service.review('c1', 'NK-261209-ABC234', { rating: 4 }, source)).rejects.toMatchObject({ status: 409, code: 'ALREADY_REVIEWED' });
    const other = setup({ order: completed });
    await expect(other.service.review('c2', 'NK-261209-ABC234', { rating: 4 }, source)).rejects.toMatchObject({ status: 404 });
    expect(other.reviewTable.create).not.toHaveBeenCalled();
  });
});

describe('CustomerOrdersService archive (orders imported from Laravel)', () => {
  const legacy = (overrides: Record<string, unknown> = {}) => ({
    id: 'l1', customerId: 'c1', legacyId: 10, code: '2024NKS00010', legacyStatus: 'complete', serviceType: 'homecare', scheduledAt: new Date('2024-03-05T07:30:00Z'),
    partnerName: 'Klinik Lama', patientName: 'Siti', items: [{ name: 'Vaksin', quantity: 2, price: 100000 }], totalOrder: new Prisma.Decimal('225000'), discount: new Prisma.Decimal('0'),
    latitude: new Prisma.Decimal('-6.2'), longitude: new Prisma.Decimal('106.816666'), reviewRating: 5, reviewNotes: 'Ramah', createdAt: new Date('2024-03-04T02:00:00Z'), importedAt: new Date(), ...overrides,
  });

  it('lists history as read-only items with a tab, a status and a two-place total', async () => {
    const { service } = setup({ legacy: [legacy(), legacy({ id: 'l2', legacyId: 11, code: '2024NKS00011', legacyStatus: 'cancel-by-user' })] });
    const page = await service.archive('c1', { page: 1, limit: 20, sortOrder: 'desc' });
    expect(page.items[0]).toMatchObject({ code: '2024NKS00010', source: 'LARAVEL', tab: 'done', status: 'COMPLETED', totalOrder: '225000.00', itemNames: ['Vaksin'], reviewRating: 5 });
    expect(page.items[1]).toMatchObject({ tab: 'cancel', status: 'CANCELLED', legacyStatus: 'cancel-by-user' });
  });

  it('filters by tab and always by the customer', async () => {
    const { service, prisma } = setup({ legacy: [legacy()] });
    const findMany = (prisma.legacyOrder as { findMany: jest.Mock }).findMany;
    await service.archive('c1', { page: 1, limit: 20, sortOrder: 'desc', tab: 'done' });
    expect(findMany).toHaveBeenLastCalledWith(expect.objectContaining({ where: { customerId: 'c1', legacyStatus: 'complete' } }));
    await service.archive('c1', { page: 1, limit: 20, sortOrder: 'desc', tab: 'cancel' });
    expect(findMany).toHaveBeenLastCalledWith(expect.objectContaining({ where: { customerId: 'c1', legacyStatus: { in: ['cancel', 'cancel-by-user'] } } }));
    await service.archive('c1', { page: 1, limit: 20, sortOrder: 'desc' });
    expect(findMany).toHaveBeenLastCalledWith(expect.objectContaining({ where: { customerId: 'c1' } }));
  });

  it('shows the detail with items, patient, notes and location, and answers 404 for another customer', async () => {
    const { service } = setup({ legacy: [legacy()] });
    await expect(service.archiveDetail('c1', '2024NKS00010')).resolves.toMatchObject({
      code: '2024NKS00010', patientName: 'Siti', reviewNotes: 'Ramah', location: { latitude: -6.2, longitude: 106.816666 }, items: [{ name: 'Vaksin', quantity: 2, price: '100000.00' }],
    });
    await expect(service.archiveDetail('c2', '2024NKS00010')).rejects.toMatchObject({ status: 404 });
    await expect(service.archiveDetail('c1', 'NOPE')).rejects.toMatchObject({ status: 404 });
  });

  it('has no location when the order had no coordinates', async () => {
    const { service } = setup({ legacy: [legacy({ latitude: null, longitude: null })] });
    await expect(service.archiveDetail('c1', '2024NKS00010')).resolves.toMatchObject({ location: null });
  });
});
