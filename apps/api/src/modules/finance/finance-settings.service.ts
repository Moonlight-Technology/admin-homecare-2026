import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { toMoney } from '../../common/money';
import { PrismaService, type Db } from '../../prisma/prisma.service';
import { AuditService, type AuditSource } from '../audit/audit.service';

export type FinanceSettings = { commissionPercent: string; minimumWithdrawal: string };

/** Used until the platform saves its own values from master data. */
export const DEFAULT_FINANCE_SETTINGS: FinanceSettings = { commissionPercent: '10', minimumWithdrawal: '50000' };

const KEY = 'finance';

/** Platform commission and withdrawal minimum; edited by the platform, read when an order is settled. */
@Injectable()
export class FinanceSettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async get(db: Db = this.prisma): Promise<FinanceSettings> {
    const row = await db.platformSetting.findUnique({ where: { key: KEY } });
    const stored = row && typeof row.value === 'object' && row.value && !Array.isArray(row.value) ? (row.value as Partial<FinanceSettings>) : {};
    return { ...DEFAULT_FINANCE_SETTINGS, ...stored };
  }

  async update(input: FinanceSettings, source: AuditSource): Promise<FinanceSettings> {
    const value = { commissionPercent: new Prisma.Decimal(input.commissionPercent).toFixed(2), minimumWithdrawal: toMoney(input.minimumWithdrawal).toFixed(2) };
    return this.prisma.$transaction(async (tx) => {
      const before = await this.get(tx);
      await tx.platformSetting.upsert({ where: { key: KEY }, create: { key: KEY, value, updatedById: source.actorId }, update: { value, updatedById: source.actorId } });
      await this.audit.record(source, { event: 'FINANCE_SETTINGS_UPDATED', entityType: 'PlatformSetting', entityId: KEY, before, after: value }, tx);
      return value;
    });
  }
}

/** Commission for one order, rounded to the sen; the earning minus this is what the partner keeps. */
export const commissionFor = (grandTotal: Prisma.Decimal.Value, percent: Prisma.Decimal.Value) => toMoney(new Prisma.Decimal(grandTotal).mul(percent).div(100));
