import type { JwtService } from '@nestjs/jwt';
import type { PrismaService } from '../../prisma/prisma.service';
import { CustomerContextService } from './customer-context.service';

const activeCustomer = { id: 'c1', phone: '6281234567890', name: 'Customer', status: 'ACTIVE', phoneVerifiedAt: new Date() };

function setup(payload: unknown, customer: unknown = activeCustomer, verifyFails = false) {
  const jwt = {
    verifyAsync: jest.fn(async () => {
      if (verifyFails) throw new Error('bad token');
      return payload;
    }),
  } as unknown as JwtService;
  const prisma = { customer: { findUnique: jest.fn(async () => customer) } };
  return { service: new CustomerContextService(jwt, prisma as unknown as PrismaService), prisma };
}

describe('CustomerContextService', () => {
  it('loads the live customer for a customer access token', async () => {
    const { service } = setup({ sub: 'c1', typ: 'customer-access' });
    await expect(service.fromAccessToken('t')).resolves.toEqual({ customerId: 'c1', phone: '6281234567890', name: 'Customer', phoneVerified: true });
  });

  it('reports an unverified phone', async () => {
    const { service } = setup({ sub: 'c1', typ: 'customer-access' }, { ...activeCustomer, phoneVerifiedAt: null });
    await expect(service.fromAccessToken('t')).resolves.toMatchObject({ phoneVerified: false });
  });

  it('refuses a staff access token, without touching the database', async () => {
    const { service, prisma } = setup({ sub: 'u1', typ: 'access' });
    await expect(service.fromAccessToken('t')).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(prisma.customer.findUnique).not.toHaveBeenCalled();
  });

  it('refuses an invalid or expired token', async () => {
    const { service } = setup(null, undefined, true);
    await expect(service.fromAccessToken('t')).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  });

  it('refuses a suspended or deleted customer at once', async () => {
    await expect(setup({ sub: 'c1', typ: 'customer-access' }, { ...activeCustomer, status: 'SUSPENDED' }).service.fromAccessToken('t')).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    await expect(setup({ sub: 'c1', typ: 'customer-access' }, null).service.fromAccessToken('t')).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  });
});
