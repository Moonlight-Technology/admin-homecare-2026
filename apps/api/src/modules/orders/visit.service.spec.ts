import type { PrismaService } from '../../prisma/prisma.service';
import type { AuditService } from '../audit/audit.service';
import type { DocumentsService } from '../documents/documents.service';
import type { OutboxService } from '../notifications/outbox.service';
import type { OrdersService } from './orders.service';
import { VisitService } from './visit.service';

const source = { actorId: 'owner-1', scope: 'FACILITY' as const };
const NOW = new Date('2026-12-04T03:00:00.000Z');
const base = { id: 'o1', code: 'NKS-1', customerId: 'c1', scheduledAt: NOW, mode: 'HOMECARE', status: 'CONFIRMED', version: 3, assignmentStatus: 'ASSIGNED', visitStage: 'NONE' };

function setup(order: Record<string, unknown> | null = base, { moved = 1 } = {}) {
  const updates: Array<{ where: unknown; data: unknown }> = [];
  const events: Array<{ eventType: string; payload: unknown }> = [];
  const audits: Array<{ event: string }> = [];
  const prisma: Record<string, unknown> = {
    order: {
      findFirst: jest.fn(async () => order),
      updateMany: jest.fn(async (args: { where: unknown; data: unknown }) => { updates.push(args); return { count: moved }; }),
    },
    orderStatusHistory: { create: jest.fn(async () => ({})) },
  };
  prisma.$transaction = jest.fn(async (run: (tx: unknown) => unknown) => run(prisma));
  const orders = { detail: jest.fn(async () => ({ id: 'o1' })) } as unknown as OrdersService;
  const documents = { initImageUpload: jest.fn(async () => ({ document: { id: 'doc-1' } })), completeUpload: jest.fn(async () => undefined) };
  const audit = { record: jest.fn(async (_s: unknown, entry: { event: string }) => { audits.push(entry); }) } as unknown as AuditService;
  const outbox = { enqueue: jest.fn(async (event: { eventType: string; payload: unknown }) => { events.push(event); }) } as unknown as OutboxService;
  const service = new VisitService(prisma as unknown as PrismaService, orders, documents as unknown as DocumentsService, audit, outbox);
  return { service, updates, events, audits, documents };
}

describe('VisitService.depart', () => {
  it('starts a confirmed homecare order and puts it on the way', async () => {
    const { service, updates, events, audits } = setup();
    await service.depart('f1', 'o1', source, NOW);
    expect(updates[0]).toMatchObject({ where: { id: 'o1', status: 'CONFIRMED', version: 3 }, data: { status: 'IN_PROGRESS' } });
    expect(updates[1]).toMatchObject({ where: { id: 'o1', visitStage: 'NONE' }, data: { visitStage: 'EN_ROUTE', departedAt: NOW } });
    expect(events.map((e) => e.eventType)).toEqual(['ORDER_STATUS_CHANGED', 'ORDER_VISIT_STAGE_CHANGED']);
    expect(audits.map((a) => a.event)).toEqual(['ORDER_VISIT_DEPARTED']);
  });

  it('only changes the stage of an order the clinic already started', async () => {
    const { service, updates, events } = setup({ ...base, status: 'IN_PROGRESS' });
    await service.depart('f1', 'o1', source, NOW);
    expect(updates).toHaveLength(1);
    expect(events.map((e) => e.eventType)).toEqual(['ORDER_VISIT_STAGE_CHANGED']);
  });

  it('needs every service assigned, a homecare order, and a visit that has not left yet', async () => {
    await expect(setup({ ...base, assignmentStatus: 'PARTIALLY_ASSIGNED' }).service.depart('f1', 'o1', source)).rejects.toMatchObject({ code: 'ORDER_NOT_ASSIGNED' });
    await expect(setup({ ...base, mode: 'ON_SITE' }).service.depart('f1', 'o1', source)).rejects.toMatchObject({ code: 'VISIT_NOT_HOMECARE' });
    await expect(setup({ ...base, status: 'IN_PROGRESS', visitStage: 'EN_ROUTE' }).service.depart('f1', 'o1', source)).rejects.toMatchObject({ code: 'VISIT_STAGE_INVALID' });
    await expect(setup({ ...base, status: 'PENDING_APPROVAL' }).service.depart('f1', 'o1', source)).rejects.toMatchObject({ code: 'VISIT_STAGE_INVALID' });
  });

  it('answers 404 for an order of another clinic', async () => {
    await expect(setup(null).service.depart('f1', 'o1', source)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('VisitService.arrive', () => {
  const enRoute = { ...base, status: 'IN_PROGRESS', visitStage: 'EN_ROUTE' };

  it('uploads the photo for this order only while on the way', async () => {
    const { service, documents } = setup(enRoute);
    const file = { fileName: 'tiba.jpg', mimeType: 'image/jpeg', sizeBytes: 1000 };
    await service.arrivalUploadInit('f1', 'o1', file, 'owner-1');
    expect(documents.initImageUpload).toHaveBeenCalledWith({ ownerType: 'ORDER_VISIT', ownerId: 'o1' }, file, 'owner-1');
    await expect(setup(base).service.arrivalUploadInit('f1', 'o1', file, 'owner-1')).rejects.toMatchObject({ code: 'VISIT_NOT_EN_ROUTE' });
  });

  it('attaches the photo and coordinates and marks the visit as arrived', async () => {
    const { service, updates, documents, events } = setup(enRoute);
    await service.arrive('f1', 'o1', { documentId: 'doc-1', latitude: -6.2, longitude: 106.8 }, source, NOW);
    expect(documents.completeUpload).toHaveBeenCalledWith({ ownerType: 'ORDER_VISIT', ownerId: 'o1' }, 'doc-1', source, expect.anything());
    expect(updates[0]).toMatchObject({ where: { id: 'o1', status: 'IN_PROGRESS', visitStage: 'EN_ROUTE' }, data: { visitStage: 'ARRIVED', arrivedAt: NOW, arrivalPhotoDocumentId: 'doc-1', arrivalLatitude: -6.2, arrivalLongitude: 106.8 } });
    expect(events.map((e) => e.payload)).toEqual([expect.objectContaining({ visitStage: 'ARRIVED' })]);
  });

  it('refuses to arrive before departing', async () => {
    await expect(setup(base).service.arrive('f1', 'o1', { documentId: 'doc-1' }, source)).rejects.toMatchObject({ code: 'VISIT_NOT_EN_ROUTE' });
  });
});

describe('VisitService.recordLocation', () => {
  it('keeps only the latest position while on the way', async () => {
    const { service, updates } = setup();
    await expect(service.recordLocation('f1', 'o1', { latitude: -6.2, longitude: 106.8 }, NOW)).resolves.toEqual({ latitude: -6.2, longitude: 106.8, recordedAt: NOW });
    expect(updates[0]).toMatchObject({ where: { id: 'o1', facilityId: 'f1', status: 'IN_PROGRESS', visitStage: 'EN_ROUTE' }, data: { lastLatitude: -6.2, lastLongitude: 106.8, lastLocationAt: NOW } });
  });

  it('answers 409 when not on the way and 404 for another clinic', async () => {
    await expect(setup(base, { moved: 0 }).service.recordLocation('f1', 'o1', { latitude: 0, longitude: 0 })).rejects.toMatchObject({ code: 'VISIT_NOT_EN_ROUTE' });
    await expect(setup(null, { moved: 0 }).service.recordLocation('f1', 'o1', { latitude: 0, longitude: 0 })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
