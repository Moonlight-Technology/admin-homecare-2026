import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';

/** A voucher is offered while it is switched on, has started, and has not expired. */
export const liveVoucher = (now: Date): Prisma.VoucherWhereInput => ({
  active: true,
  expiresAt: { gt: now },
  OR: [{ validFrom: null }, { validFrom: { lte: now } }],
});

const money = (value: { toFixed: (digits: number) => string } | null) => value?.toFixed(2) ?? null;

/**
 * Vouchers a customer can see. Read only: redemption, quotas and who funds a discount arrive with booking
 * (plan Fase 3-4). Amounts are decimal strings, like every other money field.
 */
@Injectable()
export class CustomerVouchersService {
  constructor(private readonly prisma: PrismaService) {}

  async list(now = new Date()) {
    const vouchers = await this.prisma.voucher.findMany({
      where: liveVoucher(now),
      orderBy: [{ expiresAt: 'asc' }, { code: 'asc' }],
      select: { id: true, code: true, name: true, type: true, value: true, maxDiscount: true, minimumOrder: true, validFrom: true, expiresAt: true },
    });
    return {
      // Listed field by field, so a column added to the table later is not public by accident.
      items: vouchers.map((voucher) => ({
        id: voucher.id,
        code: voucher.code,
        name: voucher.name,
        type: voucher.type,
        value: voucher.value.toFixed(2),
        maxDiscount: money(voucher.maxDiscount),
        minimumOrder: money(voucher.minimumOrder),
        validFrom: voucher.validFrom,
        expiresAt: voucher.expiresAt,
      })),
    };
  }
}
