import { Prisma } from '@prisma/client';

/** A voucher is offered while it is switched on, has started, and has not expired. */
export const liveVoucher = (now: Date): Prisma.VoucherWhereInput => ({
  active: true,
  expiresAt: { gt: now },
  OR: [{ validFrom: null }, { validFrom: { lte: now } }],
});

type VoucherTerms = { type: 'AMOUNT' | 'PERCENTAGE'; value: Prisma.Decimal; maxDiscount: Prisma.Decimal | null; minimumOrder: Prisma.Decimal | null };

export type DiscountResult = { ok: true; discount: Prisma.Decimal } | { ok: false; reason: 'MINIMUM_NOT_MET'; minimumOrder: Prisma.Decimal };

/**
 * What a voucher takes off an order (plan C3: the platform bears it, so the clinic's earning does not change).
 * - AMOUNT is rupiah; PERCENTAGE is a percent of the services, capped by `maxDiscount`.
 * - The visit fee is never discounted, and the minimum order is judged on the services alone.
 * - The result is whole rupiah (rounded down, as Midtrans needs a whole amount) and always leaves at least Rp1 to pay.
 */
export function computeDiscount(voucher: VoucherTerms, itemSubtotal: Prisma.Decimal, feeTotal: Prisma.Decimal): DiscountResult {
  if (voucher.minimumOrder && itemSubtotal.lessThan(voucher.minimumOrder)) return { ok: false, reason: 'MINIMUM_NOT_MET', minimumOrder: voucher.minimumOrder };
  let discount = voucher.type === 'AMOUNT' ? voucher.value : itemSubtotal.times(voucher.value).dividedBy(100);
  if (voucher.type === 'PERCENTAGE' && voucher.maxDiscount && discount.greaterThan(voucher.maxDiscount)) discount = voucher.maxDiscount;
  if (discount.greaterThan(itemSubtotal)) discount = itemSubtotal;
  const payableFloor = itemSubtotal.plus(feeTotal).minus(1);
  if (discount.greaterThan(payableFloor)) discount = payableFloor;
  return { ok: true, discount: Prisma.Decimal.max(discount, 0).toDecimalPlaces(0, Prisma.Decimal.ROUND_DOWN) };
}
