import { Injectable } from '@nestjs/common';
import { AppError } from '../../common/errors/app-error';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService, type AuditSource } from '../audit/audit.service';
import { maskPhone } from '../auth/otp.service';
import { parseBirthDate } from './customer-auth.service';
import type { CustomerUpdateProfileDto } from './dto/customer.dto';

const VILLAGE_LEVEL = 4;

const profileSelect = {
  id: true,
  name: true,
  username: true,
  email: true,
  phone: true,
  phoneVerifiedAt: true,
  birthDate: true,
  placeOfBirth: true,
  address: true,
  postalCode: true,
  regionCode: true,
  createdAt: true,
} as const;

/** The customer's own profile. The phone number changes only through the SMS check, never through this update. */
@Injectable()
export class CustomerProfileService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async get(customerId: string) {
    const customer = await this.prisma.customer.findUnique({ where: { id: customerId }, select: profileSelect });
    if (!customer) throw AppError.unauthorized();
    return this.present(customer);
  }

  async update(customerId: string, dto: CustomerUpdateProfileDto, source: AuditSource) {
    const birthDate = parseBirthDate(dto.birthDate);
    if (dto.regionCode) {
      const region = await this.prisma.region.findUnique({ where: { code: dto.regionCode }, select: { level: true } });
      if (!region || region.level !== VILLAGE_LEVEL) {
        throw AppError.unprocessable('VALIDATION_FAILED', 'Choose a village from the region list.', { fields: { regionCode: ['must be a level 4 region code'] } });
      }
    }
    const customer = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.customer.update({
        where: { id: customerId },
        data: {
          name: dto.name,
          address: dto.address,
          birthDate,
          placeOfBirth: dto.placeOfBirth ?? null,
          ...(dto.regionCode ? { regionCode: dto.regionCode } : {}),
          ...(dto.postalCode ? { postalCode: dto.postalCode } : {}),
        },
        select: profileSelect,
      });
      await this.audit.record({ ...source, actorId: customerId }, { event: 'CUSTOMER_PROFILE_UPDATED', entityType: 'Customer', entityId: customerId }, tx);
      return updated;
    });
    return this.present(customer);
  }

  private async present(customer: {
    id: string; name: string; username: string | null; email: string | null; phone: string; phoneVerifiedAt: Date | null;
    birthDate: Date; placeOfBirth: string | null; address: string; postalCode: string; regionCode: string | null; createdAt: Date;
  }) {
    const region = await this.regionChain(customer.regionCode);
    return {
      id: customer.id,
      name: customer.name,
      username: customer.username,
      email: customer.email,
      phone: customer.phone,
      phoneMasked: maskPhone(customer.phone),
      phoneVerified: Boolean(customer.phoneVerifiedAt),
      birthDate: customer.birthDate.toISOString().slice(0, 10),
      placeOfBirth: customer.placeOfBirth,
      address: customer.address,
      postalCode: customer.postalCode,
      region,
      createdAt: customer.createdAt,
    };
  }

  /** Village → district → city → province, from the stored deepest code; all empty for an imported customer without a matched region. */
  private async regionChain(code: string | null) {
    const chain: Array<{ code: string; name: string; level: number }> = [];
    let next: string | null = code;
    while (next && chain.length < 4) {
      const region: { code: string; name: string; level: number; parentCode: string | null } | null = await this.prisma.region.findUnique({ where: { code: next }, select: { code: true, name: true, level: true, parentCode: true } });
      if (!region) break;
      chain.push({ code: region.code, name: region.name, level: region.level });
      next = region.parentCode;
    }
    const at = (level: number) => chain.find((region) => region.level === level) ?? null;
    return { province: at(1), city: at(2), district: at(3), village: at(4) };
  }
}
