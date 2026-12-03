import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import type { PrismaService } from '../../prisma/prisma.service';
import type { AuditService } from '../audit/audit.service';
import type { AvailabilityService } from '../availability/availability.service';
import type { OutboxService } from '../notifications/outbox.service';
import { OrderQueryDto } from './dto/order.dto';
import type { LedgerService } from '../finance/ledger.service';
import type { OrderExpiryService } from './order-expiry.service';
import { OrdersService } from './orders.service';

function setup() {
  const findMany = jest.fn(async () => [{ id: 'o1', code: 'NKS-1', status: 'IN_PROGRESS', visitStage: 'EN_ROUTE', patientSnapshot: { name: 'Siti' }, items: [{ nameSnapshot: 'Cek darah', quantity: 1, durationMinutes: 30 }] }]);
  const prisma = { order: { findMany, count: jest.fn(async () => 1), groupBy: jest.fn(async () => []) } };
  const service = new OrdersService(prisma as unknown as PrismaService, {} as AvailabilityService, {} as AuditService, {} as OutboxService, {} as OrderExpiryService, {} as LedgerService);
  return { service, findMany };
}

const query = (input: Record<string, unknown>) => plainToInstance(OrderQueryDto, input);

describe('OrdersService.list filters (partner app)', () => {
  it('filters several statuses at once and by visit stage, and returns the stage', async () => {
    const { service, findMany } = setup();
    const result = await service.list('f1', query({ statusIn: 'REJECTED,CANCELLED', visitStage: 'EN_ROUTE' }));
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ facilityId: 'f1', status: { in: ['REJECTED', 'CANCELLED'] }, visitStage: 'EN_ROUTE' }) }));
    expect(result.items[0]).toMatchObject({ visitStage: 'EN_ROUTE', patientName: 'Siti' });
  });

  it('prefers a single status over statusIn', async () => {
    const { service, findMany } = setup();
    await service.list('f1', query({ status: 'COMPLETED', statusIn: 'REJECTED' }));
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ status: 'COMPLETED' }) }));
  });

  it('rejects unknown statuses and stages', () => {
    expect(validateSync(query({ statusIn: 'REJECTED,NOPE' }))).not.toHaveLength(0);
    expect(validateSync(query({ visitStage: 'FLYING' }))).not.toHaveLength(0);
    expect(validateSync(query({ statusIn: 'REJECTED,NO_SHOW', visitStage: 'ARRIVED' }))).toHaveLength(0);
  });
});
