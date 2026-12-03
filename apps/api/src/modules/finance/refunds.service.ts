import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { paginate, skipTake } from '../../common/dto/pagination.dto';
import { AppError } from '../../common/errors/app-error';
import { CURRENCY } from '../../common/money';
import { PrismaService, type Db } from '../../prisma/prisma.service';
import { AuditService, type AuditSource } from '../audit/audit.service';
import type { RefundQueryDto } from './dto/finance.dto';

/** An order that ended without the visit happening. NO_SHOW is not here: the slot was held for the customer. */
const UNFULFILLED = ['REJECTED', 'CANCELLED', 'EXPIRED'];

/**
 * Queues the full refund of a paid order that ended unfulfilled (one per order). Called inside the transaction that
 * ends the order and inside the one that records a late payment, so whichever happens last queues it. Safe to repeat.
 */
export async function queueRefundIfNeeded(db: Db, orderId: string): Promise<boolean> {
  const order = await db.order.findUnique({ where: { id: orderId }, select: { status: true, paymentStatus: true } });
  if (!order || order.paymentStatus !== 'PAID' || !UNFULFILLED.includes(order.status)) return false;
  const payment = await db.payment.findFirst({ where: { orderId, status: 'PAID' }, orderBy: { paidAt: 'desc' }, select: { id: true, amount: true } });
  if (!payment) return false;
  const created = await db.refund.createMany({ skipDuplicates: true, data: [{ orderId, paymentId: payment.id, amount: payment.amount, reason: order.status }] });
  if (created.count) await db.order.update({ where: { id: orderId }, data: { paymentStatus: 'REFUND_PENDING' } });
  return created.count > 0;
}

const select = {
  id: true, amount: true, reason: true, status: true, reference: true, processedAt: true, createdAt: true,
  order: { select: { id: true, code: true, patientSnapshot: true } },
  payment: { select: { gatewayOrderId: true, paymentType: true, transactionId: true } },
} satisfies Prisma.RefundSelect;

/** Finance view of refunds. The money moves in the Midtrans dashboard; this records that it did. */
@Injectable()
export class RefundsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async list(query: RefundQueryDto) {
    const where: Prisma.RefundWhereInput = query.status ? { status: query.status } : {};
    const [rows, total] = await Promise.all([
      this.prisma.refund.findMany({ where, orderBy: [{ createdAt: query.status === 'PENDING' ? 'asc' : query.sortOrder }, { id: 'asc' }], ...skipTake(query), select }),
      this.prisma.refund.count({ where }),
    ]);
    return paginate(rows.map(({ amount, order, ...row }) => ({ ...row, amount: amount.toFixed(2), currency: CURRENCY, order: { id: order.id, code: order.code } })), total, query);
  }

  async complete(id: string, reference: string, source: AuditSource) {
    return this.prisma.$transaction(async (tx) => {
      const refund = await tx.refund.findUnique({ where: { id }, select: { orderId: true } });
      if (!refund) throw AppError.notFound();
      const moved = await tx.refund.updateMany({ where: { id, status: 'PENDING' }, data: { status: 'REFUNDED', reference, processedById: source.actorId, processedAt: new Date() } });
      if (!moved.count) throw AppError.conflict('REFUND_ALREADY_DONE', 'This refund was already recorded.');
      await tx.order.update({ where: { id: refund.orderId }, data: { paymentStatus: 'REFUNDED' } });
      await this.audit.record(source, { event: 'REFUND_COMPLETED', entityType: 'Refund', entityId: id, before: { status: 'PENDING' }, after: { status: 'REFUNDED', reference } }, tx);
      const { amount, order, ...row } = await tx.refund.findUniqueOrThrow({ where: { id }, select });
      return { ...row, amount: amount.toFixed(2), currency: CURRENCY, order: { id: order.id, code: order.code } };
    });
  }
}
