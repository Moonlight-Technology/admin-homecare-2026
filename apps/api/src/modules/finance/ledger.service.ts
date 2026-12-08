import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { paginate, skipTake, type PaginationQueryDto } from '../../common/dto/pagination.dto';
import { CURRENCY, sumMoney, toMoney } from '../../common/money';
import { PrismaService, type Db } from '../../prisma/prisma.service';
import { commissionFor, FinanceSettingsService } from './finance-settings.service';

/**
 * Wallet bookkeeping per provider. Entries are append-only and signed, so the available balance is their sum.
 * An order earns money once it is both COMPLETED and PAID, in whichever order those happen (plan §3.6).
 */
@Injectable()
export class LedgerService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: FinanceSettingsService,
  ) {}

  /**
   * Credits the provider with the order total and debits the platform commission. Safe to call any number of times
   * and from concurrent requests: the unique (order, type) key makes the second attempt a no-op.
   */
  async settleOrder(db: Db, orderId: string): Promise<boolean> {
    const order = await db.order.findUnique({ where: { id: orderId }, select: { id: true, providerId: true, status: true, paymentStatus: true, itemSubtotal: true, feeTotal: true, grandTotal: true, currency: true } });
    if (!order || order.status !== 'COMPLETED' || order.paymentStatus !== 'PAID') return false;
    if (await db.ledgerEntry.count({ where: { orderId, type: 'EARNING' } })) return false;
    const { commissionPercent } = await this.settings.get(db);
    // A voucher is borne by the platform (plan C3): the clinic earns, and commission is taken on, the services plus the
    // visit fee before any discount. Without a voucher this equals the grand total.
    const gross = toMoney(order.itemSubtotal).plus(toMoney(order.feeTotal));
    const commission = commissionFor(gross, commissionPercent);
    const created = await db.ledgerEntry.createMany({
      skipDuplicates: true,
      data: [
        { providerId: order.providerId, orderId, type: 'EARNING', amount: gross, currency: order.currency, meta: { grandTotal: order.grandTotal.toFixed(2), discount: gross.minus(toMoney(order.grandTotal)).toFixed(2) } },
        { providerId: order.providerId, orderId, type: 'COMMISSION', amount: commission.negated(), currency: order.currency, meta: { commissionPercent } },
      ],
    });
    return created.count > 0;
  }

  /** Money the provider can withdraw right now: every entry, holds included (a hold is a negative entry). */
  async available(db: Db, providerId: string) {
    const total = await db.ledgerEntry.aggregate({ where: { providerId }, _sum: { amount: true } });
    return toMoney(total._sum.amount ?? 0);
  }

  async summary(providerId: string) {
    const [available, pending, earned, commission] = await Promise.all([
      this.available(this.prisma, providerId),
      this.prisma.withdrawalRequest.aggregate({ where: { providerId, status: 'PENDING' }, _sum: { amount: true } }),
      this.prisma.ledgerEntry.aggregate({ where: { providerId, type: 'EARNING' }, _sum: { amount: true } }),
      this.prisma.ledgerEntry.aggregate({ where: { providerId, type: 'COMMISSION' }, _sum: { amount: true } }),
    ]);
    const pendingWithdrawal = toMoney(pending._sum.amount ?? 0);
    return {
      currency: CURRENCY,
      balance: available.plus(pendingWithdrawal).toFixed(2),
      pendingWithdrawal: pendingWithdrawal.toFixed(2),
      available: available.toFixed(2),
      totalEarned: toMoney(earned._sum.amount ?? 0).toFixed(2),
      totalCommission: sumMoney([commission._sum.amount ?? 0]).negated().toFixed(2),
    };
  }

  async list(providerId: string, query: PaginationQueryDto) {
    const where: Prisma.LedgerEntryWhereInput = { providerId };
    const [rows, total] = await Promise.all([
      this.prisma.ledgerEntry.findMany({ where, orderBy: [{ createdAt: query.sortOrder }, { id: 'asc' }], ...skipTake(query), select: { id: true, type: true, amount: true, currency: true, meta: true, createdAt: true, withdrawalId: true, order: { select: { id: true, code: true } } } }),
      this.prisma.ledgerEntry.count({ where }),
    ]);
    return paginate(rows.map(({ amount, order, ...row }) => ({ ...row, amount: amount.toFixed(2), order })), total, query);
  }
}
