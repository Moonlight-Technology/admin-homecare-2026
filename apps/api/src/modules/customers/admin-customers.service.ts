import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { paginate, skipTake } from '../../common/dto/pagination.dto';
import { PrismaService } from '../../prisma/prisma.service';
import type { AdminCustomersQueryDto } from './admin-customers.controller';

const customerSelect = {
  id: true,
  name: true,
  phone: true,
  email: true,
  status: true,
  phoneVerifiedAt: true,
  createdAt: true,
  lastLoginAt: true,
  legacyId: true,
  otpChallenges: { orderBy: { createdAt: 'desc' as const }, take: 1, select: { createdAt: true } },
} satisfies Prisma.CustomerSelect;

@Injectable()
export class AdminCustomersService {
  constructor(private readonly prisma: PrismaService) {}

  async list(query: AdminCustomersQueryDto) {
    const search = query.search?.trim();
    const phoneSearch = search?.startsWith('08') ? `62${search.slice(1)}` : search?.startsWith('+62') ? search.slice(1) : search;
    const where: Prisma.CustomerWhereInput = {
      ...(query.verification === 'verified' ? { phoneVerifiedAt: { not: null } } : {}),
      ...(query.verification === 'unverified' ? { phoneVerifiedAt: null } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(search ? { OR: [
        { name: { contains: search, mode: 'insensitive' } },
        { phone: { contains: phoneSearch } },
        { email: { contains: search, mode: 'insensitive' } },
      ] } : {}),
    };
    const [customers, total] = await Promise.all([
      this.prisma.customer.findMany({ where, select: customerSelect, orderBy: [{ createdAt: query.sortOrder }, { id: query.sortOrder }], ...skipTake(query) }),
      this.prisma.customer.count({ where }),
    ]);
    return paginate(customers.map(({ otpChallenges, ...customer }) => ({
      ...customer,
      lastOtpRequestedAt: otpChallenges[0]?.createdAt ?? null,
    })), total, query);
  }
}
