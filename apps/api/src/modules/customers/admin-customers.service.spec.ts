import type { PrismaService } from '../../prisma/prisma.service';
import { AdminCustomersService } from './admin-customers.service';
import type { AdminCustomersQueryDto } from './admin-customers.controller';

it('filters unverified customers and returns only monitoring fields', async () => {
  const findMany = jest.fn(async () => [{
    id: 'c1', name: 'Customer Uji', phone: '6281234567890', email: null,
    status: 'ACTIVE', phoneVerifiedAt: null, createdAt: new Date(), lastLoginAt: null,
    legacyId: null, otpChallenges: [{ createdAt: new Date() }],
  }]);
  const count = jest.fn(async () => 1);
  const prisma = { customer: { findMany, count } } as unknown as PrismaService;
  const query = { page: 1, limit: 20, sortOrder: 'desc', search: 'Uji', verification: 'unverified' } as AdminCustomersQueryDto;
  const result = await new AdminCustomersService(prisma).list(query);
  expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
    where: { phoneVerifiedAt: null, OR: expect.any(Array) },
    select: expect.not.objectContaining({ passwordHash: true }),
    skip: 0, take: 20,
  }));
  expect(result.items[0]).toMatchObject({ id: 'c1', lastOtpRequestedAt: expect.any(Date) });
  expect(result.items[0]).not.toHaveProperty('otpChallenges');
  expect(result.total).toBe(1);
});
