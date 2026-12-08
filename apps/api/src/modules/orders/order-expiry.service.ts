import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma, type Order } from '@prisma/client';
import { AppError } from '../../common/errors/app-error';
import { PrismaService, type Db } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { OutboxService } from '../notifications/outbox.service';
import { transitionOrder } from './order-state';

export type ExpiryPolicy = { mode: 'off' | 'after_creation' | 'after_payment' | 'at_visit'; minutes: number };
type ExpirableOrder = Pick<Order, 'id' | 'code' | 'status' | 'version' | 'createdAt' | 'paidAt' | 'scheduledAt' | 'facilityId' | 'customerId' | 'slotId'>;

/**
 * `after_payment` counts from the moment the payment settled, so a clinic always gets the full window; an order that
 * was never paid has no approval deadline (it is not in the clinic's inbox in `pay_first` mode anyway).
 */
export function approvalDeadline(order: Pick<Order, 'createdAt' | 'paidAt' | 'scheduledAt'>, policy: ExpiryPolicy): Date | null {
  if (policy.mode === 'off') return null;
  if (policy.mode === 'at_visit') return order.scheduledAt;
  if (policy.mode === 'after_payment') return order.paidAt ? new Date(order.paidAt.getTime() + policy.minutes * 60_000) : null;
  return new Date(order.createdAt.getTime() + policy.minutes * 60_000);
}

/** Opt-in expiry, safe across replicas through the existing status/version CAS. No paid/confirmed order is touched. */
@Injectable()
export class OrderExpiryService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('OrderExpiry');
  private timer?: ReturnType<typeof setInterval>;
  private active?: Promise<void>;
  private stopping = false;

  constructor(private readonly prisma: PrismaService, private readonly config: ConfigService, private readonly audit: AuditService, private readonly outbox: OutboxService) {}

  policy(): ExpiryPolicy {
    return { mode: this.config.get<ExpiryPolicy['mode']>('ORDER_APPROVAL_EXPIRY_MODE', 'off'), minutes: this.config.get<number>('ORDER_APPROVAL_EXPIRY_MINUTES', 0) };
  }

  /** Minutes an order may wait for payment before it expires; 0 turns it off. */
  unpaidMinutes() {
    return this.config.get<number>('ORDER_UNPAID_EXPIRY_MINUTES', 0);
  }

  /**
   * An order nobody paid for. It holds no slot and the clinic never saw it (pay_first), so ending it only tidies the
   * customer's list. If a payment settles later anyway, the order is already ended and that payment is refunded.
   */
  async expireUnpaid(tx: Db, order: Pick<Order, 'id' | 'code' | 'status' | 'version' | 'facilityId' | 'customerId' | 'scheduledAt'>, now = new Date()) {
    const current = await tx.order.findUnique({ where: { id: order.id }, select: { status: true, paymentStatus: true } });
    // Paid in the meantime, or no longer pending: leave it to the normal flow.
    if (!current || current.status !== 'PENDING_APPROVAL' || !['NOT_CONFIGURED', 'UNPAID', 'FAILED'].includes(current.paymentStatus)) return false;
    const reason = 'Pembayaran tidak diterima dalam batas waktu.';
    await transitionOrder(tx, order, 'EXPIRED', null, reason);
    await this.audit.record({ actorId: null, scope: 'SYSTEM' }, { event: 'ORDER_EXPIRED_UNPAID', entityType: 'Order', entityId: order.id, facilityId: order.facilityId, before: { status: order.status }, after: { status: 'EXPIRED', reason, minutes: this.unpaidMinutes(), at: now.toISOString() } }, tx);
    await this.outbox.enqueue({ eventType: 'ORDER_STATUS_CHANGED', entityType: 'Order', entityId: order.id, payload: { code: order.code, customerId: order.customerId, status: 'EXPIRED', reason, scheduledAt: order.scheduledAt.toISOString() } }, tx);
    return true;
  }

  isDue(order: ExpirableOrder, now = new Date()) {
    const deadline = approvalDeadline(order, this.policy());
    return order.status === 'PENDING_APPROVAL' && deadline !== null && deadline <= now;
  }

  /** Caller owns the transaction; expiry and all its events either commit together or roll back together. */
  async expire(tx: Db, order: ExpirableOrder, now = new Date()) {
    if (!this.isDue(order, now)) return false;
    if (order.slotId) throw AppError.conflict('PENDING_ORDER_HAS_RESERVATION', 'Pending order has unexpected reserved capacity; administrator review is required.');
    const deadline = approvalDeadline(order, this.policy())!;
    const reason = 'Batas waktu persetujuan order telah berakhir.';
    await transitionOrder(tx, order, 'EXPIRED', null, reason);
    await tx.orderAssignment.updateMany({ where: { orderId: order.id, state: 'ACTIVE' }, data: { state: 'UNASSIGNED', unassignedAt: now } });
    await tx.order.update({ where: { id: order.id }, data: { assignmentStatus: 'UNASSIGNED' } });
    await this.audit.record({ actorId: null, scope: 'SYSTEM' }, { event: 'ORDER_EXPIRED', entityType: 'Order', entityId: order.id, facilityId: order.facilityId, before: { status: order.status }, after: { status: 'EXPIRED', reason, deadline: deadline.toISOString(), policy: this.policy() } }, tx);
    await this.outbox.enqueue({ eventType: 'ORDER_STATUS_CHANGED', entityType: 'Order', entityId: order.id, payload: { code: order.code, customerId: order.customerId, status: 'EXPIRED', reason, scheduledAt: order.scheduledAt.toISOString(), deadline: deadline.toISOString() } }, tx);
    return true;
  }

  async runOnce(now = new Date()) {
    if (this.stopping) return;
    await this.sweep(this.policy().mode === 'off' ? [] : await this.dueForApproval(now), (tx, order) => this.expire(tx, order, now));
    const unpaid = this.unpaidMinutes();
    if (unpaid > 0 && !this.stopping) {
      const cutoff = new Date(now.getTime() - unpaid * 60_000);
      const orders = await this.prisma.order.findMany({ where: { status: 'PENDING_APPROVAL', paymentStatus: { in: ['NOT_CONFIGURED', 'UNPAID', 'FAILED'] }, createdAt: { lte: cutoff } }, orderBy: { createdAt: 'asc' }, take: 25 });
      await this.sweep(orders, (tx, order) => this.expireUnpaid(tx, order, now));
    }
  }

  private async dueForApproval(now: Date) {
    const policy = this.policy();
    const cutoff = new Date(now.getTime() - policy.minutes * 60_000);
    const due = policy.mode === 'at_visit' ? { scheduledAt: { lte: now } } : policy.mode === 'after_payment' ? { paidAt: { lte: cutoff } } : { createdAt: { lte: cutoff } };
    return this.prisma.order.findMany({ where: { status: 'PENDING_APPROVAL', ...due }, orderBy: { createdAt: 'asc' }, take: 25 });
  }

  private async sweep(orders: Order[], work: (tx: Db, order: Order) => Promise<boolean>) {
    for (const order of orders) {
      if (this.stopping) break;
      try { await this.prisma.$transaction((tx) => work(tx, order)); }
      catch (error) {
        if (error instanceof AppError && ['ORDER_STATE_CHANGED', 'ORDER_TRANSITION_NOT_ALLOWED'].includes(error.code)) continue;
        // No patient data, request bodies, SQL or connection details in worker logs.
        this.logger.error({ event: 'ORDER_EXPIRY_FAILED', orderId: order.id, code: error instanceof AppError || error instanceof Prisma.PrismaClientKnownRequestError ? error.code : 'UNEXPECTED_ERROR' });
      }
    }
  }

  private tick() {
    if (this.active || this.stopping) return;
    this.active = this.runOnce().catch(() => this.logger.error({ event: 'ORDER_EXPIRY_SWEEP_FAILED' })).finally(() => { this.active = undefined; });
  }

  onModuleInit() {
    if (this.policy().mode === 'off' && this.unpaidMinutes() === 0) return;
    this.timer = setInterval(() => this.tick(), 60_000);
    this.timer.unref();
    this.tick();
  }

  async onModuleDestroy() {
    this.stopping = true;
    if (this.timer) clearInterval(this.timer);
    await this.active;
  }
}
