import { Injectable } from '@nestjs/common';
import { AppError } from '../../common/errors/app-error';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService, type AuditSource } from '../audit/audit.service';
import { DocumentsService } from '../documents/documents.service';
import { OutboxService } from '../notifications/outbox.service';
import { transitionOrder } from './order-state';
import { OrdersService } from './orders.service';

type Source = AuditSource & { actorId: string };
type Coordinates = { latitude?: number; longitude?: number };

const NOT_EN_ROUTE = 'The visit is not on the way. Mark it as departed first.';

/**
 * Homecare travel progress for the partner app (plan O4, O5, O8), inside IN_PROGRESS:
 * NONE → EN_ROUTE (depart) → ARRIVED (arrive, with a proof photo). Departing a CONFIRMED order also starts it, with
 * the same rule as `start`: every service must be assigned first. Visit results (O6) wait for decision D4.
 */
@Injectable()
export class VisitService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly orders: OrdersService,
    private readonly documents: DocumentsService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
  ) {}

  async depart(facilityId: string, id: string, source: Source, now = new Date()) {
    const order = await this.owned(facilityId, id);
    if (order.mode !== 'HOMECARE') throw AppError.unprocessable('VISIT_NOT_HOMECARE', 'Only homecare visits have a journey to track.');
    if (order.status === 'CONFIRMED' && order.assignmentStatus !== 'ASSIGNED') {
      throw AppError.unprocessable('ORDER_NOT_ASSIGNED', 'Assign a practitioner to every service before leaving for the visit.');
    }
    if (!['CONFIRMED', 'IN_PROGRESS'].includes(order.status) || order.visitStage !== 'NONE') {
      throw AppError.conflict('VISIT_STAGE_INVALID', 'This visit has already departed or is not active.');
    }
    await this.prisma.$transaction(async (tx) => {
      if (order.status === 'CONFIRMED') {
        await transitionOrder(tx, order, 'IN_PROGRESS', source.actorId, null);
        await this.outbox.enqueue({ eventType: 'ORDER_STATUS_CHANGED', entityType: 'Order', entityId: id, payload: { code: order.code, customerId: order.customerId, status: 'IN_PROGRESS', reason: null, scheduledAt: order.scheduledAt.toISOString() } }, tx);
      }
      const moved = await tx.order.updateMany({ where: { id, visitStage: 'NONE' }, data: { visitStage: 'EN_ROUTE', departedAt: now } });
      if (moved.count === 0) throw AppError.conflict('ORDER_STATE_CHANGED', 'The order changed in the meantime. Reload to see its latest status.');
      await this.audit.record(source, { event: 'ORDER_VISIT_DEPARTED', entityType: 'Order', entityId: id, facilityId, before: { status: order.status, visitStage: order.visitStage }, after: { status: 'IN_PROGRESS', visitStage: 'EN_ROUTE' } }, tx);
      await this.stageEvent(tx, order, 'EN_ROUTE');
    });
    return this.orders.detail(facilityId, id);
  }

  /** Signed upload for the proof-of-arrival photo (JPG/PNG, max 5 MB); finish with `arrive`. */
  async arrivalUploadInit(facilityId: string, id: string, input: { fileName: string; mimeType: string; sizeBytes: number }, userId: string) {
    const order = await this.owned(facilityId, id);
    this.assertEnRoute(order);
    return this.documents.initImageUpload({ ownerType: 'ORDER_VISIT', ownerId: id }, input, userId);
  }

  async arrive(facilityId: string, id: string, input: Coordinates & { documentId: string }, source: Source, now = new Date()) {
    const order = await this.owned(facilityId, id);
    this.assertEnRoute(order);
    await this.prisma.$transaction(async (tx) => {
      await this.documents.completeUpload({ ownerType: 'ORDER_VISIT', ownerId: id }, input.documentId, source, tx);
      const moved = await tx.order.updateMany({
        where: { id, status: 'IN_PROGRESS', visitStage: 'EN_ROUTE' },
        data: { visitStage: 'ARRIVED', arrivedAt: now, arrivalPhotoDocumentId: input.documentId, arrivalLatitude: input.latitude ?? null, arrivalLongitude: input.longitude ?? null },
      });
      if (moved.count === 0) throw AppError.conflict('ORDER_STATE_CHANGED', 'The order changed in the meantime. Reload to see its latest status.');
      await this.audit.record(source, { event: 'ORDER_VISIT_ARRIVED', entityType: 'Order', entityId: id, facilityId, before: { visitStage: 'EN_ROUTE' }, after: { visitStage: 'ARRIVED', documentId: input.documentId, hasCoordinates: input.latitude != null } }, tx);
      await this.stageEvent(tx, order, 'ARRIVED');
    });
    return this.orders.detail(facilityId, id);
  }

  /**
   * Live position while on the way; only the latest one is kept (not a track history) and nothing is audited per
   * ping. The app throttles; the route is rate limited as well.
   */
  async recordLocation(facilityId: string, id: string, input: Required<Coordinates>, now = new Date()) {
    const moved = await this.prisma.order.updateMany({
      where: { id, facilityId, status: 'IN_PROGRESS', visitStage: 'EN_ROUTE' },
      data: { lastLatitude: input.latitude, lastLongitude: input.longitude, lastLocationAt: now },
    });
    if (moved.count === 0) {
      // Same 404 as every other order route for orders of another clinic.
      await this.owned(facilityId, id);
      throw AppError.conflict('VISIT_NOT_EN_ROUTE', NOT_EN_ROUTE);
    }
    return { latitude: input.latitude, longitude: input.longitude, recordedAt: now };
  }

  private assertEnRoute(order: { status: string; visitStage: string }) {
    if (order.status !== 'IN_PROGRESS' || order.visitStage !== 'EN_ROUTE') throw AppError.conflict('VISIT_NOT_EN_ROUTE', NOT_EN_ROUTE);
  }

  /** Orders of another clinic answer 404, never 403 (AC-ORD-07). */
  private async owned(facilityId: string, id: string) {
    const order = await this.prisma.order.findFirst({
      where: { id, facilityId },
      select: { id: true, code: true, customerId: true, scheduledAt: true, mode: true, status: true, version: true, assignmentStatus: true, visitStage: true },
    });
    if (!order) throw AppError.notFound();
    return order;
  }

  /** Customer-facing travel update as a domain event; delivery is decided with the customer app. */
  private stageEvent(tx: Parameters<OutboxService['enqueue']>[1], order: { id: string; code: string; customerId: string }, visitStage: 'EN_ROUTE' | 'ARRIVED') {
    return this.outbox.enqueue({ eventType: 'ORDER_VISIT_STAGE_CHANGED', entityType: 'Order', entityId: order.id, payload: { code: order.code, customerId: order.customerId, visitStage } }, tx);
  }
}
