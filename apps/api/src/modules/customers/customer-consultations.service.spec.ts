import type { ConfigService } from '@nestjs/config';
import type { PrismaService } from '../../prisma/prisma.service';
import { CustomerConsultationsService } from './customer-consultations.service';

function setup(owner: string | number = '42') {
  const room = { customerId: owner, customerName: 'A', partnerId: 'p1', partnerName: 'Clinic', updatedDate: { toDate: () => new Date('2026-12-17T00:00:00Z') }, chatting: [] };
  const snapshot = { exists: true, get: (key: string) => key === 'customerId' ? owner : null, data: () => room };
  const ref = { get: jest.fn(async () => snapshot) };
  const query = { orderBy: jest.fn(), limit: jest.fn(), get: jest.fn(async () => ({ docs: [{ id: 'room-1', data: () => room }] })) };
  query.orderBy.mockReturnValue(query);
  query.limit.mockReturnValue(query);
  const collection = { doc: jest.fn(() => ref), where: jest.fn(() => query) };
  const transaction = { get: jest.fn(async () => snapshot), update: jest.fn(), delete: jest.fn() };
  const db = { collection: jest.fn(() => collection), runTransaction: jest.fn(async (run: (tx: typeof transaction) => unknown) => run(transaction)) };
  const prisma = { customer: { findUnique: jest.fn(async () => ({ legacyId: 42 })) } };
  const service = new CustomerConsultationsService(prisma as unknown as PrismaService, {} as ConfigService);
  Object.assign(service, { db });
  return { service, collection, transaction, query };
}

describe('CustomerConsultationsService', () => {
  it('lists rooms belonging to the customer UUID or old Laravel id', async () => {
    const { service, collection } = setup();
    await service.list('customer-uuid');
    expect(collection.where).toHaveBeenCalledWith('customerId', '==', 'customer-uuid');
    expect(collection.where).toHaveBeenCalledWith('customerId', '==', '42');
    expect(collection.where).toHaveBeenCalledWith('customerId', '==', 42);
  });

  it('refuses to read or write a room owned by someone else', async () => {
    const { service, transaction } = setup('other-customer');
    await expect(service.get('customer-uuid', 'room-1')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(service.send('customer-uuid', 'room-1', 'Hello')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(service.finish('customer-uuid', 'room-1')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(transaction.update).not.toHaveBeenCalled();
    expect(transaction.delete).not.toHaveBeenCalled();
  });

  it('writes a customer message only in an owned room', async () => {
    const { service, transaction } = setup('42');
    await service.send('customer-uuid', 'room-1', 'Hello');
    expect(transaction.update).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ chatting: expect.anything(), updatedDate: expect.anything() }));
  });
});
