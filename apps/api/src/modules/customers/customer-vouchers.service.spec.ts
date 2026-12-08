import { Prisma } from '@prisma/client';
import type { PrismaService } from '../../prisma/prisma.service';
import { CustomerVouchersService, liveVoucher } from './customer-vouchers.service';

const now = new Date('2026-12-09T10:00:00Z');

describe('liveVoucher', () => {
  it('needs a voucher that is on, not expired, and already started (or without a start)', () => {
    expect(liveVoucher(now)).toEqual({
      active: true,
      expiresAt: { gt: now },
      OR: [{ validFrom: null }, { validFrom: { lte: now } }],
    });
  });
});

describe('CustomerVouchersService.list', () => {
  const row = (overrides: Record<string, unknown> = {}) => ({
    id: 'v1',
    code: 'HEMAT10',
    name: 'Hemat 10%',
    type: 'PERCENTAGE',
    value: new Prisma.Decimal('10'),
    maxDiscount: new Prisma.Decimal('25000'),
    minimumOrder: null,
    validFrom: null,
    expiresAt: new Date('2027-01-31T00:00:00Z'),
    ...overrides,
  });

  function setup(rows: unknown[]) {
    const voucher = { findMany: jest.fn(async () => rows) };
    return { service: new CustomerVouchersService({ voucher } as unknown as PrismaService), voucher };
  }

  it('asks only for live vouchers, soonest expiry first', async () => {
    const { service, voucher } = setup([]);
    await service.list(now);
    expect(voucher.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: liveVoucher(now), orderBy: [{ expiresAt: 'asc' }, { code: 'asc' }] }));
  });

  it('presents money as decimal strings and keeps missing limits null', async () => {
    const { service } = setup([row(), row({ id: 'v2', code: 'POTONG', type: 'AMOUNT', value: new Prisma.Decimal('15000'), maxDiscount: null, minimumOrder: new Prisma.Decimal('100000') })]);
    const { items } = await service.list(now);
    expect(items[0]).toMatchObject({ code: 'HEMAT10', type: 'PERCENTAGE', value: '10.00', maxDiscount: '25000.00', minimumOrder: null });
    expect(items[1]).toMatchObject({ code: 'POTONG', type: 'AMOUNT', value: '15000.00', maxDiscount: null, minimumOrder: '100000.00' });
  });

  it('never exposes internal fields', async () => {
    const { service } = setup([row({ legacyId: 7, active: true })]);
    const { items } = await service.list(now);
    expect(Object.keys(items[0]!).sort()).toEqual(['code', 'expiresAt', 'id', 'maxDiscount', 'minimumOrder', 'name', 'type', 'validFrom', 'value']);
  });
});
