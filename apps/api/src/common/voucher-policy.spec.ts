import { Prisma } from '@prisma/client';
import { computeDiscount, liveVoucher } from './voucher-policy';

const D = (value: string) => new Prisma.Decimal(value);
const terms = (overrides: Record<string, unknown> = {}) => ({ type: 'PERCENTAGE' as const, value: D('10'), maxDiscount: null, minimumOrder: null, ...overrides });
const discountOf = (voucher: ReturnType<typeof terms>, subtotal: string, fee = '0') => {
  const result = computeDiscount(voucher, D(subtotal), D(fee));
  if (!result.ok) throw new Error(`not ok: ${result.reason}`);
  return result.discount.toFixed(2);
};

describe('liveVoucher', () => {
  it('needs a voucher that is on, not expired, and already started (or without a start)', () => {
    const now = new Date('2026-12-11T10:00:00Z');
    expect(liveVoucher(now)).toEqual({ active: true, expiresAt: { gt: now }, OR: [{ validFrom: null }, { validFrom: { lte: now } }] });
  });
});

describe('computeDiscount', () => {
  it('takes a percent of the services', () => {
    expect(discountOf(terms(), '200000')).toBe('20000.00');
  });

  it('caps a percentage at maxDiscount', () => {
    expect(discountOf(terms({ value: D('50'), maxDiscount: D('25000') }), '200000')).toBe('25000.00');
  });

  it('takes a fixed amount, never more than the services', () => {
    expect(discountOf(terms({ type: 'AMOUNT', value: D('15000') }), '200000')).toBe('15000.00');
    expect(discountOf(terms({ type: 'AMOUNT', value: D('500000') }), '200000', '25000')).toBe('200000.00');
  });

  it('never discounts the visit fee and always leaves at least Rp1 to pay', () => {
    // 100% off 200000 with a 25000 fee: the fee stays, so 25000 is payable.
    expect(discountOf(terms({ value: D('100') }), '200000', '25000')).toBe('200000.00');
    // No fee: Rp1 is left to pay.
    expect(discountOf(terms({ value: D('100') }), '200000', '0')).toBe('199999.00');
    expect(discountOf(terms({ type: 'AMOUNT', value: D('200000') }), '200000')).toBe('199999.00');
  });

  it('rounds down to whole rupiah', () => {
    expect(discountOf(terms({ value: D('15') }), '99999')).toBe('14999.00');
  });

  it('judges the minimum order on the services alone, not the fee', () => {
    const voucher = terms({ minimumOrder: D('100000') });
    expect(computeDiscount(voucher, D('99999'), D('50000'))).toEqual({ ok: false, reason: 'MINIMUM_NOT_MET', minimumOrder: D('100000') });
    expect(computeDiscount(voucher, D('100000'), D('0')).ok).toBe(true);
  });

  it('gives nothing for a zero-value voucher', () => {
    expect(discountOf(terms({ value: D('0') }), '200000')).toBe('0.00');
  });
});
