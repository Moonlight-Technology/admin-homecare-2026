import { createHash, timingSafeEqual } from 'node:crypto';
import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { PaymentAttemptStatus, Prisma } from '@prisma/client';
import { AppError } from '../../common/errors/app-error';
import { toMoney } from '../../common/money';
import { PrismaService } from '../../prisma/prisma.service';
import { isPayFirst } from '../../common/order-policy';
import { AuditService, type AuditSource } from '../audit/audit.service';
import { enqueueOrderSubmitted } from '../notifications/order-events';
import { OutboxService } from '../notifications/outbox.service';
import { LedgerService } from './ledger.service';
import { queueRefundIfNeeded } from './refunds.service';

const SNAP_URL = { sandbox: 'https://app.sandbox.midtrans.com/snap/v1/transactions', production: 'https://app.midtrans.com/snap/v1/transactions' } as const;

export type MidtransNotification = {
  order_id?: string; status_code?: string; gross_amount?: string; signature_key?: string;
  transaction_status?: string; fraud_status?: string; transaction_id?: string; payment_type?: string; transaction_time?: string;
};

/** Only these notification fields are stored; nothing card-related is ever kept. */
const keep = (n: MidtransNotification) => ({ transaction_status: n.transaction_status, fraud_status: n.fraud_status, status_code: n.status_code, gross_amount: n.gross_amount, payment_type: n.payment_type, transaction_id: n.transaction_id, transaction_time: n.transaction_time });

/** Midtrans transaction status → our attempt status. `null` = ignore (refunds are handled by hand, see docs). */
export function attemptStatusOf(n: MidtransNotification): PaymentAttemptStatus | null {
  switch (n.transaction_status) {
    case 'settlement': return 'PAID';
    case 'capture': return n.fraud_status && n.fraud_status !== 'accept' ? 'PENDING' : 'PAID';
    case 'pending': return 'PENDING';
    case 'deny': case 'cancel': case 'failure': return 'FAILED';
    case 'expire': return 'EXPIRED';
    default: return null;
  }
}

/** Midtrans Snap: the customer app's backend starts a payment, Midtrans calls back with a signed notification. */
@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly audit: AuditService,
    private readonly ledger: LedgerService,
    private readonly outbox?: OutboxService,
  ) {}

  private serverKey() {
    const key = this.config.get<string>('MIDTRANS_SERVER_KEY');
    if (!key) throw new AppError(HttpStatus.SERVICE_UNAVAILABLE, 'PAYMENTS_DISABLED', 'Online payment is not enabled on this server.');
    return key;
  }

  /** Returns the Snap token for the order, reusing a still-open attempt so a retry never starts a second charge. */
  async start(orderCode: string, source: AuditSource) {
    const key = this.serverKey();
    const order = await this.prisma.order.findUnique({ where: { code: orderCode }, select: { id: true, code: true, status: true, paymentStatus: true, grandTotal: true, currency: true } });
    if (!order) throw AppError.notFound();
    if (order.paymentStatus === 'PAID') throw AppError.conflict('ORDER_ALREADY_PAID', 'This order is already paid.');
    if (!['PENDING_APPROVAL', 'CONFIRMED'].includes(order.status)) throw AppError.conflict('ORDER_NOT_PAYABLE', 'Only orders waiting for or past approval can be paid.');
    const amount = toMoney(order.grandTotal);
    if (!amount.isInteger() || amount.lte(0)) throw AppError.unprocessable('AMOUNT_NOT_PAYABLE', 'Midtrans needs a positive whole-rupiah amount.');

    const open = await this.prisma.payment.findFirst({ where: { orderId: order.id, status: 'PENDING', snapToken: { not: null } }, orderBy: { createdAt: 'desc' } });
    if (open && open.amount.equals(amount)) return { paymentId: open.id, snapToken: open.snapToken, redirectUrl: open.redirectUrl, amount: amount.toFixed(2), currency: order.currency };

    const attempt = (await this.prisma.payment.count({ where: { orderId: order.id } })) + 1;
    const gatewayOrderId = `${order.code}-${attempt}`;
    const snap = await this.createSnap(key, gatewayOrderId, amount.toNumber());
    const payment = await this.prisma.$transaction(async (tx) => {
      const created = await tx.payment.create({ data: { orderId: order.id, gatewayOrderId, amount, snapToken: snap.token, redirectUrl: snap.redirect_url ?? null } });
      await tx.order.updateMany({ where: { id: order.id, paymentStatus: { in: ['NOT_CONFIGURED', 'FAILED'] } }, data: { paymentStatus: 'UNPAID' } });
      await this.audit.record(source, { event: 'PAYMENT_STARTED', entityType: 'Order', entityId: order.id, after: { gatewayOrderId, amount: amount.toFixed(2) } }, tx);
      return created;
    });
    return { paymentId: payment.id, snapToken: snap.token, redirectUrl: snap.redirect_url ?? null, amount: amount.toFixed(2), currency: order.currency };
  }

  private async createSnap(key: string, orderId: string, grossAmount: number): Promise<{ token: string; redirect_url?: string }> {
    const environment = this.config.get<string>('MIDTRANS_ENV') === 'production' ? 'production' : 'sandbox';
    let response: Response;
    try {
      response = await fetch(SNAP_URL[environment], {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: `Basic ${Buffer.from(`${key}:`).toString('base64')}` },
        body: JSON.stringify({ transaction_details: { order_id: orderId, gross_amount: grossAmount } }),
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new AppError(HttpStatus.BAD_GATEWAY, 'PAYMENT_GATEWAY_UNAVAILABLE', 'The payment provider could not be reached. Try again.');
    }
    const body = (await response.json().catch(() => null)) as { token?: string; redirect_url?: string } | null;
    if (!response.ok || !body?.token) {
      this.logger.warn(`Midtrans Snap refused order ${orderId} (HTTP ${response.status})`);
      throw new AppError(HttpStatus.BAD_GATEWAY, 'PAYMENT_GATEWAY_REJECTED', 'The payment provider did not accept the request.');
    }
    return { token: body.token, redirect_url: body.redirect_url };
  }

  /** SHA512(order_id + status_code + gross_amount + serverKey), compared in constant time. */
  verifySignature(n: MidtransNotification, key: string) {
    if (!n.order_id || !n.status_code || !n.gross_amount || !n.signature_key) return false;
    const expected = createHash('sha512').update(`${n.order_id}${n.status_code}${n.gross_amount}${key}`).digest();
    const given = Buffer.from(n.signature_key, 'hex');
    return given.length === expected.length && timingSafeEqual(given, expected);
  }

  /** pay_first: the order reaches the clinic's inbox now, so this is when the clinic hears about it. */
  private async notifyClinicIfFirstPaid(tx: Prisma.TransactionClient, orderId: string) {
    if (!this.outbox || !isPayFirst(this.config)) return;
    const order = await tx.order.findUnique({ where: { id: orderId }, select: { id: true, code: true, status: true, mode: true, scheduledAt: true, facilityId: true, facility: { select: { displayName: true } } } });
    if (!order || order.status !== 'PENDING_APPROVAL' || !order.facilityId || !order.facility) return;
    const alreadySent = await tx.notificationOutbox.count({ where: { eventType: 'ORDER_SUBMITTED', entityType: 'Order', entityId: order.id } });
    if (alreadySent) return;
    await enqueueOrderSubmitted(tx, this.outbox, { id: order.id, code: order.code, facilityId: order.facilityId, facilityName: order.facility.displayName, scheduledAt: order.scheduledAt, mode: order.mode });
  }

  async handleNotification(n: MidtransNotification, source: AuditSource) {
    const key = this.serverKey();
    if (!this.verifySignature(n, key)) throw AppError.unauthorized('Invalid notification signature.');
    const payment = await this.prisma.payment.findUnique({ where: { gatewayOrderId: n.order_id! } });
    if (!payment) throw AppError.notFound();
    if (!toMoney(n.gross_amount!).equals(payment.amount)) {
      this.logger.error(`Midtrans amount mismatch for ${payment.gatewayOrderId}`);
      throw AppError.unprocessable('PAYMENT_AMOUNT_MISMATCH', 'The notified amount differs from the amount requested.');
    }
    const next = attemptStatusOf(n);
    if (!next) {
      await this.audit.record(source, { event: 'PAYMENT_REVERSAL_REPORTED', entityType: 'Payment', entityId: payment.id, after: { transaction_status: n.transaction_status } });
      return { received: true, status: payment.status };
    }
    await this.prisma.$transaction(async (tx) => {
      // A paid attempt never goes back, and a pending notice never overrides a final status; repeats are no-ops.
      const moved = await tx.payment.updateMany({
        where: { id: payment.id, status: next === 'PENDING' ? 'PENDING' : { not: 'PAID' } },
        data: { status: next, raw: keep(n) as Prisma.InputJsonValue, paymentType: n.payment_type ?? null, transactionId: n.transaction_id ?? null, ...(next === 'PAID' ? { paidAt: new Date() } : {}) },
      });
      if (!moved.count) return;
      if (next === 'PAID') {
        const paidAt = new Date();
        await tx.order.update({ where: { id: payment.orderId }, data: { paymentStatus: 'PAID' } });
        // The first settled payment starts the approval clock; a later paid attempt never moves it.
        await tx.order.updateMany({ where: { id: payment.orderId, paidAt: null }, data: { paidAt } });
        await this.notifyClinicIfFirstPaid(tx, payment.orderId);
        await this.ledger.settleOrder(tx, payment.orderId);
        // The order may have been rejected, cancelled or expired before the money arrived.
        await queueRefundIfNeeded(tx, payment.orderId);
        await this.audit.record(source, { event: 'PAYMENT_PAID', entityType: 'Order', entityId: payment.orderId, after: { gatewayOrderId: payment.gatewayOrderId, amount: payment.amount.toFixed(2) } }, tx);
      } else if (next !== 'PENDING') {
        const stillOpen = await tx.payment.count({ where: { orderId: payment.orderId, status: { in: ['PENDING', 'PAID'] } } });
        if (!stillOpen) await tx.order.updateMany({ where: { id: payment.orderId, paymentStatus: { not: 'PAID' } }, data: { paymentStatus: 'FAILED' } });
        await this.audit.record(source, { event: 'PAYMENT_FAILED', entityType: 'Order', entityId: payment.orderId, after: { gatewayOrderId: payment.gatewayOrderId, status: next } }, tx);
      }
    });
    return { received: true, status: next };
  }
}
