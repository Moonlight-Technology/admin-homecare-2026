import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { Prisma, type OrderStatus, type PaymentStatus } from '@prisma/client';
import { AppError } from '../../common/errors/app-error';
import { paginate, skipTake } from '../../common/dto/pagination.dto';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService, type AuditSource } from '../audit/audit.service';
import { PaymentsService } from '../finance/payments.service';
import { BookingsService } from '../orders/bookings.service';
import type { CreateBookingDto } from '../orders/dto/order.dto';
import { transitionOrder } from '../orders/order-state';
import { ORDER_TABS, type CustomerArchiveQueryDto, type CustomerCancelOrderDto, type CustomerCreateOrderDto, type CustomerOrdersQueryDto, type CustomerReviewDto, type OrderTab } from './dto/customer-order.dto';

const UNPAID: PaymentStatus[] = ['NOT_CONFIGURED', 'UNPAID', 'FAILED'];
const ENDED: OrderStatus[] = ['REJECTED', 'CANCELLED', 'EXPIRED', 'NO_SHOW'];

/**
 * The tab each order belongs to. Every order is in exactly one tab, so nothing disappears from the app's list:
 * a visit that has arrived but not started counts as "on-process", one that is travelling as "on-the-way".
 */
export const TAB_WHERE: Record<OrderTab, Prisma.OrderWhereInput> = {
  payment: { status: 'PENDING_APPROVAL', paymentStatus: { in: UNPAID } },
  process: { status: 'PENDING_APPROVAL', paymentStatus: { notIn: UNPAID } },
  confirmed: { status: 'CONFIRMED', visitStage: 'NONE' },
  'on-the-way': { status: { in: ['CONFIRMED', 'IN_PROGRESS'] }, visitStage: 'EN_ROUTE' },
  'on-process': { OR: [{ status: 'IN_PROGRESS', visitStage: { not: 'EN_ROUTE' } }, { status: 'CONFIRMED', visitStage: 'ARRIVED' }] },
  done: { status: 'COMPLETED' },
  cancel: { status: { in: ENDED } },
};

export function tabOf(order: { status: OrderStatus; paymentStatus: PaymentStatus; visitStage: string }): OrderTab {
  if (ENDED.includes(order.status)) return 'cancel';
  if (order.status === 'COMPLETED') return 'done';
  if (order.status === 'PENDING_APPROVAL') return UNPAID.includes(order.paymentStatus) ? 'payment' : 'process';
  if (order.visitStage === 'EN_ROUTE') return 'on-the-way';
  if (order.status === 'IN_PROGRESS' || order.visitStage === 'ARRIVED') return 'on-process';
  return 'confirmed';
}

/** A stable v4-shaped UUID, so a retried request resolves to the same patient row instead of making another. */
export function uuidFrom(seed: string) {
  const hex = createHash('sha256').update(seed).digest('hex');
  const variant = ((parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

const number = (value: { toNumber: () => number } | null) => (value === null ? null : value.toNumber());

const listSelect = {
  id: true, code: true, status: true, paymentStatus: true, visitStage: true, mode: true, scheduledAt: true, timezone: true,
  grandTotal: true, currency: true, createdAt: true, facilityId: true, facilitySnapshot: true,
  items: { select: { nameSnapshot: true, quantity: true } },
  review: { select: { id: true } },
} satisfies Prisma.OrderSelect;

type ListRow = Prisma.OrderGetPayload<{ select: typeof listSelect }>;

const facilityName = (snapshot: Prisma.JsonValue) => (snapshot && typeof snapshot === 'object' && !Array.isArray(snapshot) ? ((snapshot as { displayName?: string }).displayName ?? null) : null);

const present = (order: ListRow) => ({
  code: order.code,
  tab: tabOf(order),
  status: order.status,
  paymentStatus: order.paymentStatus,
  visitStage: order.visitStage,
  mode: order.mode,
  scheduledAt: order.scheduledAt,
  timezone: order.timezone,
  facility: { id: order.facilityId, displayName: facilityName(order.facilitySnapshot) },
  itemNames: order.items.map((item) => item.nameSnapshot),
  grandTotal: order.grandTotal.toFixed(2),
  currency: order.currency,
  createdAt: order.createdAt,
  canPay: canPay(order),
  canCancel: order.status === 'PENDING_APPROVAL',
  reviewed: order.review !== null,
  canReview: order.status === 'COMPLETED' && order.review === null,
});

/** The voucher an order used, as the customer needs to see it. */
const voucherOf = (snapshot: Prisma.JsonValue | null) => (snapshot && typeof snapshot === 'object' && !Array.isArray(snapshot) ? { code: (snapshot as { code?: string }).code ?? null, name: (snapshot as { name?: string }).name ?? null } : null);

type LegacyRow = Prisma.LegacyOrderGetPayload<object>;

const presentArchive = (order: LegacyRow) => ({
  code: order.code,
  source: 'LARAVEL' as const,
  tab: order.legacyStatus === 'complete' ? ('done' as const) : ('cancel' as const),
  status: order.legacyStatus === 'complete' ? 'COMPLETED' : 'CANCELLED',
  legacyStatus: order.legacyStatus,
  serviceType: order.serviceType,
  scheduledAt: order.scheduledAt,
  partnerName: order.partnerName,
  itemNames: Array.isArray(order.items) ? (order.items as Array<{ name?: string }>).map((item) => item.name ?? '') : [],
  totalOrder: order.totalOrder.toFixed(2),
  discount: order.discount.toFixed(2),
  reviewRating: order.reviewRating,
});

/** Payable until it is paid, while the order can still happen. */
const canPay = (order: { status: OrderStatus; paymentStatus: PaymentStatus }) => ['PENDING_APPROVAL', 'CONFIRMED'].includes(order.status) && order.paymentStatus !== 'PAID';

/**
 * A customer's own orders. Every read and action is scoped to the signed-in customer, so another customer's order
 * answers 404. Booking and payment reuse the services the clinic side already trusts; nothing here prices an order.
 */
@Injectable()
export class CustomerOrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly bookings: BookingsService,
    private readonly payments: PaymentsService,
    private readonly audit: AuditService,
  ) {}

  async create(customerId: string, dto: CustomerCreateOrderDto, idempotencyKey: string) {
    const patient = await this.patientFor(customerId, dto, idempotencyKey);
    const booking: CreateBookingDto = {
      customerId,
      patient,
      facilityId: dto.facilityId,
      mode: dto.mode,
      scheduledAt: dto.scheduledAt,
      items: dto.items,
      ...(dto.address ? { address: dto.address } : {}),
      ...(dto.voucherCode ? { voucherCode: dto.voucherCode } : {}),
    };
    // The key is scoped to the customer, so one customer's key can never replay another customer's order.
    const order = await this.bookings.create(booking, `c-${customerId}-${idempotencyKey}`.slice(0, 100));
    // Money leaves as decimal strings with two places, like every other customer response.
    return {
      ...order,
      itemSubtotal: order.itemSubtotal.toFixed(2),
      feeTotal: order.feeTotal.toFixed(2),
      discountTotal: order.discountTotal.toFixed(2),
      voucher: voucherOf(order.voucherSnapshot),
      grandTotal: order.grandTotal.toFixed(2),
      items: order.items.map((item) => ({ ...item, priceSnapshot: item.priceSnapshot.toFixed(2) })),
    };
  }

  async list(customerId: string, query: CustomerOrdersQueryDto) {
    const where: Prisma.OrderWhereInput = { customerId, ...TAB_WHERE[query.tab] };
    const [items, total, counts] = await Promise.all([
      this.prisma.order.findMany({ where, orderBy: { createdAt: 'desc' }, ...skipTake(query), select: listSelect }),
      this.prisma.order.count({ where }),
      Promise.all(ORDER_TABS.map(async (tab) => [tab, await this.prisma.order.count({ where: { customerId, ...TAB_WHERE[tab] } })] as const)),
    ]);
    return { ...paginate(items.map(present), total, query), counts: Object.fromEntries(counts) };
  }

  async detail(customerId: string, code: string) {
    const order = await this.prisma.order.findFirst({
      where: { code, customerId },
      select: {
        ...listSelect,
        itemSubtotal: true, feeTotal: true, discountTotal: true, voucherSnapshot: true, addressSnapshot: true, patientSnapshot: true, rejectionReason: true, paidAt: true,
        items: { orderBy: { createdAt: 'asc' }, select: { id: true, nameSnapshot: true, priceSnapshot: true, quantity: true, durationMinutes: true, status: true } },
        assignments: { where: { state: 'ACTIVE' }, select: { practitioner: { select: { fullName: true, practitionerType: { select: { name: true } } } } } },
        statusHistory: { orderBy: { createdAt: 'asc' }, select: { newStatus: true, reason: true, createdAt: true } },
        refund: { select: { status: true, amount: true, reason: true } },
        review: { select: { id: true, rating: true, notes: true, createdAt: true } },
      },
    });
    if (!order) throw AppError.notFound();
    const patient = order.patientSnapshot as { name?: string } | null;
    return {
      ...present(order),
      itemSubtotal: order.itemSubtotal.toFixed(2),
      feeTotal: order.feeTotal.toFixed(2),
      discountTotal: order.discountTotal.toFixed(2),
      voucher: voucherOf(order.voucherSnapshot),
      review: order.review ? { rating: order.review.rating, notes: order.review.notes, createdAt: order.review.createdAt } : null,
      paidAt: order.paidAt,
      patientName: patient?.name ?? null,
      address: order.addressSnapshot,
      rejectionReason: order.rejectionReason,
      items: order.items.map((item) => ({ id: item.id, name: item.nameSnapshot, price: item.priceSnapshot.toFixed(2), quantity: item.quantity, durationMinutes: item.durationMinutes, status: item.status })),
      practitioners: order.assignments.map((assignment) => ({ fullName: assignment.practitioner.fullName, type: assignment.practitioner.practitionerType.name })),
      history: order.statusHistory.map((entry) => ({ status: entry.newStatus, reason: entry.reason, at: entry.createdAt })),
      refund: order.refund ? { status: order.refund.status, amount: order.refund.amount.toFixed(2) } : null,
    };
  }

  /**
   * History imported from Laravel: finished orders only, read only. They are not NestJS orders (the clinic or doctor
   * they were for was not migrated one to one), so they have no tab counts, payment, tracking or actions.
   */
  async archive(customerId: string, query: CustomerArchiveQueryDto) {
    const where: Prisma.LegacyOrderWhereInput = { customerId, ...(query.tab === 'done' ? { legacyStatus: 'complete' } : query.tab === 'cancel' ? { legacyStatus: { in: ['cancel', 'cancel-by-user'] } } : {}) };
    const [items, total] = await Promise.all([
      this.prisma.legacyOrder.findMany({ where, orderBy: [{ scheduledAt: 'desc' }, { id: 'asc' }], ...skipTake(query) }),
      this.prisma.legacyOrder.count({ where }),
    ]);
    return paginate(items.map(presentArchive), total, query);
  }

  async archiveDetail(customerId: string, code: string) {
    const order = await this.prisma.legacyOrder.findFirst({ where: { code, customerId } });
    if (!order) throw AppError.notFound();
    const items = Array.isArray(order.items) ? (order.items as Array<{ name?: string; quantity?: number; price?: number }>) : [];
    return {
      ...presentArchive(order),
      patientName: order.patientName,
      reviewNotes: order.reviewNotes,
      location: order.latitude !== null && order.longitude !== null ? { latitude: number(order.latitude), longitude: number(order.longitude) } : null,
      items: items.map((item) => ({ name: item.name ?? null, quantity: item.quantity ?? 1, price: (item.price ?? 0).toFixed(2) })),
      createdAt: order.createdAt,
    };
  }

  /** Starts (or resumes) the Midtrans payment for the customer's own order. */
  async startPayment(customerId: string, code: string, source: AuditSource) {
    await this.owned(customerId, code);
    return this.payments.start(code, { ...source, actorId: customerId });
  }

  async paymentStatus(customerId: string, code: string) {
    const order = await this.owned(customerId, code);
    const payments = await this.prisma.payment.findMany({ where: { orderId: order.id }, orderBy: { createdAt: 'desc' }, take: 1, select: { status: true, amount: true, paymentType: true, paidAt: true, redirectUrl: true, createdAt: true } });
    const latest = payments[0];
    return {
      code: order.code,
      paymentStatus: order.paymentStatus,
      canPay: canPay(order),
      latestAttempt: latest ? { status: latest.status, amount: latest.amount.toFixed(2), paymentType: latest.paymentType, paidAt: latest.paidAt, redirectUrl: latest.status === 'PENDING' ? latest.redirectUrl : null, createdAt: latest.createdAt } : null,
    };
  }

  /** Where the visiting practitioner is: the last reported position only (no track history), and only while travelling. */
  async tracking(customerId: string, code: string) {
    const order = await this.prisma.order.findFirst({ where: { code, customerId }, select: { code: true, status: true, mode: true, visitStage: true, departedAt: true, arrivedAt: true, lastLatitude: true, lastLongitude: true, lastLocationAt: true, addressSnapshot: true } });
    if (!order) throw AppError.notFound();
    const destination = order.addressSnapshot as { latitude?: number; longitude?: number } | null;
    const live = order.visitStage === 'EN_ROUTE' && ['CONFIRMED', 'IN_PROGRESS'].includes(order.status);
    return {
      code: order.code,
      mode: order.mode,
      status: order.status,
      visitStage: order.visitStage,
      departedAt: order.departedAt,
      arrivedAt: order.arrivedAt,
      location: live && order.lastLatitude !== null && order.lastLongitude !== null ? { latitude: number(order.lastLatitude), longitude: number(order.lastLongitude), at: order.lastLocationAt } : null,
      destination: destination?.latitude !== undefined && destination?.longitude !== undefined ? { latitude: destination.latitude, longitude: destination.longitude } : null,
    };
  }

  /**
   * Plan C4: a customer can cancel only until the clinic has approved. A paid order then gets its full refund queued
   * by the same transition the clinic's reject uses. After approval the customer contacts the clinic.
   */
  async cancel(customerId: string, code: string, dto: CustomerCancelOrderDto, source: AuditSource) {
    const order = await this.owned(customerId, code);
    if (order.status !== 'PENDING_APPROVAL') {
      throw AppError.conflict('CUSTOMER_CANCEL_NOT_ALLOWED', 'This order can no longer be cancelled here. Contact the clinic.');
    }
    const reason = dto.reason?.trim() || 'Dibatalkan oleh customer.';
    await this.prisma.$transaction(async (tx) => {
      await transitionOrder(tx, order, 'CANCELLED', null, reason);
      await this.audit.record({ ...source, actorId: customerId }, { event: 'ORDER_CANCELLED_BY_CUSTOMER', entityType: 'Order', entityId: order.id, facilityId: order.facilityId, before: { status: order.status, paymentStatus: order.paymentStatus }, after: { status: 'CANCELLED', reason } }, tx);
    });
    return this.detail(customerId, code);
  }

  /** One rating per completed order, by the customer who had the visit. */
  async review(customerId: string, code: string, dto: CustomerReviewDto, source: AuditSource) {
    const order = await this.owned(customerId, code);
    if (order.status !== 'COMPLETED') throw AppError.conflict('REVIEW_NOT_ALLOWED', 'You can review an order once the visit is completed.');
    try {
      return await this.prisma.$transaction(async (tx) => {
        const created = await tx.review.create({ data: { orderId: order.id, customerId, providerId: order.providerId, facilityId: order.facilityId, rating: dto.rating, notes: dto.notes ?? null }, select: { rating: true, notes: true, createdAt: true } });
        await this.audit.record({ ...source, actorId: customerId }, { event: 'ORDER_REVIEWED', entityType: 'Order', entityId: order.id, facilityId: order.facilityId, after: { rating: dto.rating } }, tx);
        return created;
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') throw AppError.conflict('ALREADY_REVIEWED', 'You have already reviewed this order.');
      throw error;
    }
  }

  private async owned(customerId: string, code: string) {
    const order = await this.prisma.order.findFirst({ where: { code, customerId }, select: { id: true, code: true, status: true, version: true, paymentStatus: true, facilityId: true, providerId: true } });
    if (!order) throw AppError.notFound();
    return order;
  }

  /** The customer themself (one row, from the profile) or a person they entered (one row per attempt). */
  private async patientFor(customerId: string, dto: CustomerCreateOrderDto, idempotencyKey: string): Promise<CreateBookingDto['patient']> {
    if (dto.forSelf) {
      const customer = await this.prisma.customer.findUnique({ where: { id: customerId }, select: { name: true, phone: true, birthDate: true } });
      if (!customer) throw AppError.unauthorized();
      const existing = await this.prisma.patient.findFirst({ where: { customerId, isSelf: true }, select: { id: true } });
      const id = existing?.id ?? (await this.prisma.patient.create({ data: { customerId, name: customer.name, phone: customer.phone, birthDate: customer.birthDate, isSelf: true }, select: { id: true } })).id;
      return { id, name: customer.name, phone: customer.phone, birthYear: customer.birthDate.getUTCFullYear() };
    }
    if (!dto.patient) throw AppError.unprocessable('VALIDATION_FAILED', 'Send the patient, or set forSelf to true.', { fields: { patient: ['patient is required when forSelf is false'] } });
    const birthDate = new Date(`${dto.patient.birthDate}T00:00:00Z`);
    if (Number.isNaN(birthDate.getTime()) || birthDate >= new Date()) throw AppError.unprocessable('VALIDATION_FAILED', 'Enter a valid date of birth for the patient.', { fields: { 'patient.birthDate': ['must be a real date in the past (YYYY-MM-DD)'] } });
    const id = uuidFrom(`${customerId}:${idempotencyKey}:patient`);
    await this.prisma.patient.upsert({ where: { id }, update: {}, create: { id, customerId, name: dto.patient.name, phone: dto.patient.phone ?? null, sex: dto.patient.sex, birthDate } });
    return { id, name: dto.patient.name, phone: dto.patient.phone ?? null, sex: dto.patient.sex, birthYear: birthDate.getUTCFullYear() };
  }
}
