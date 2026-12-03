import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { CredentialCipher, maskCredentialNumber } from '../../common/crypto/credential-cipher';
import { paginate, skipTake, type PaginationQueryDto } from '../../common/dto/pagination.dto';
import { AppError } from '../../common/errors/app-error';
import { CURRENCY, toMoney } from '../../common/money';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService, type AuditSource } from '../audit/audit.service';
import type { CreateWithdrawalDto, WithdrawalQueryDto } from './dto/finance.dto';
import { FinanceSettingsService } from './finance-settings.service';
import { LedgerService } from './ledger.service';

const publicSelect = {
  id: true, providerId: true, amount: true, status: true, bankName: true, accountHolder: true, accountNumberMasked: true,
  reviewedAt: true, transferReference: true, rejectionReason: true, createdAt: true,
} satisfies Prisma.WithdrawalRequestSelect;
type Row = Prisma.WithdrawalRequestGetPayload<{ select: typeof publicSelect }>;
const present = <T extends Row>({ amount, ...row }: T) => ({ ...row, amount: amount.toFixed(2), currency: CURRENCY });

/**
 * Partner payouts. The money is held (negative ledger entry) the moment it is requested so it cannot be spent twice;
 * a finance user then pays it out by bank transfer and records the reference, or rejects it and the hold is released.
 */
@Injectable()
export class WithdrawalsService {
  private readonly cipher: CredentialCipher;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly ledger: LedgerService,
    private readonly settings: FinanceSettingsService,
    config: ConfigService,
  ) {
    this.cipher = new CredentialCipher(config.getOrThrow<string>('CREDENTIAL_ENCRYPTION_KEY'));
  }

  async request(providerId: string, dto: CreateWithdrawalDto, source: AuditSource, facilityId: string | null) {
    const amount = toMoney(dto.amount);
    const minimum = toMoney((await this.settings.get()).minimumWithdrawal);
    if (amount.lte(0) || amount.lt(minimum)) {
      throw AppError.unprocessable('WITHDRAWAL_BELOW_MINIMUM', `The minimum withdrawal is ${minimum.toFixed(2)}.`, { minimum: minimum.toFixed(2) });
    }
    const created = await this.prisma.$transaction(async (tx) => {
      // Touching the provider row serializes concurrent requests, so two of them cannot spend the same balance.
      await tx.provider.update({ where: { id: providerId }, data: { updatedAt: new Date() } });
      if (await tx.withdrawalRequest.count({ where: { providerId, status: 'PENDING' } })) {
        throw AppError.conflict('WITHDRAWAL_PENDING', 'A withdrawal is still waiting for review.');
      }
      const available = await this.ledger.available(tx, providerId);
      if (amount.gt(available)) throw AppError.unprocessable('INSUFFICIENT_BALANCE', 'The amount is more than the available balance.', { available: available.toFixed(2) });
      const request = await tx.withdrawalRequest.create({
        data: {
          providerId, amount, bankName: dto.bankName, accountHolder: dto.accountHolder,
          accountNumberCipher: this.cipher.encrypt(dto.accountNumber), accountNumberMasked: maskCredentialNumber(dto.accountNumber),
          requestedById: source.actorId!,
        },
        select: publicSelect,
      });
      await tx.ledgerEntry.create({ data: { providerId, withdrawalId: request.id, type: 'WITHDRAWAL_HOLD', amount: amount.negated() } });
      await this.audit.record(source, { event: 'WITHDRAWAL_REQUESTED', entityType: 'WithdrawalRequest', entityId: request.id, facilityId, after: { amount: amount.toFixed(2), bankName: dto.bankName, account: request.accountNumberMasked } }, tx);
      return request;
    });
    return present(created);
  }

  async listForProvider(providerId: string, query: PaginationQueryDto) {
    const where = { providerId };
    const [rows, total] = await Promise.all([
      this.prisma.withdrawalRequest.findMany({ where, orderBy: [{ createdAt: query.sortOrder }, { id: 'asc' }], ...skipTake(query), select: publicSelect }),
      this.prisma.withdrawalRequest.count({ where }),
    ]);
    return paginate(rows.map(present), total, query);
  }

  async listAll(query: WithdrawalQueryDto) {
    const where: Prisma.WithdrawalRequestWhereInput = query.status ? { status: query.status } : {};
    const [rows, total] = await Promise.all([
      this.prisma.withdrawalRequest.findMany({
        where, orderBy: [{ createdAt: query.status === 'PENDING' ? 'asc' : query.sortOrder }, { id: 'asc' }], ...skipTake(query),
        select: { ...publicSelect, provider: { select: { type: true, facility: { select: { id: true, displayName: true } }, practitioner: { select: { id: true, fullName: true } } } } },
      }),
      this.prisma.withdrawalRequest.count({ where }),
    ]);
    return paginate(rows.map(present), total, query);
  }

  /** Finance needs the full number to make the transfer; every reveal is audited. */
  async reveal(id: string, source: AuditSource) {
    const row = await this.prisma.withdrawalRequest.findUnique({ where: { id }, select: { accountNumberCipher: true } });
    if (!row) throw AppError.notFound();
    await this.audit.record(source, { event: 'WITHDRAWAL_ACCOUNT_REVEALED', entityType: 'WithdrawalRequest', entityId: id });
    return { accountNumber: this.cipher.decrypt(row.accountNumberCipher) };
  }

  /** The transfer was made outside the system; this records it. The hold simply stays as the payout. */
  async markPaid(id: string, transferReference: string, source: AuditSource) {
    return this.prisma.$transaction(async (tx) => {
      const moved = await tx.withdrawalRequest.updateMany({ where: { id, status: 'PENDING' }, data: { status: 'PAID', transferReference, reviewedById: source.actorId, reviewedAt: new Date() } });
      if (!moved.count) await this.notPending(tx, id);
      await this.audit.record(source, { event: 'WITHDRAWAL_PAID', entityType: 'WithdrawalRequest', entityId: id, before: { status: 'PENDING' }, after: { status: 'PAID', transferReference } }, tx);
      return present(await tx.withdrawalRequest.findUniqueOrThrow({ where: { id }, select: publicSelect }));
    });
  }

  async reject(id: string, reason: string, source: AuditSource) {
    return this.prisma.$transaction(async (tx) => {
      const request = await tx.withdrawalRequest.findUnique({ where: { id }, select: { providerId: true, amount: true } });
      const moved = await tx.withdrawalRequest.updateMany({ where: { id, status: 'PENDING' }, data: { status: 'REJECTED', rejectionReason: reason, reviewedById: source.actorId, reviewedAt: new Date() } });
      if (!moved.count || !request) return this.notPending(tx, id);
      await tx.ledgerEntry.create({ data: { providerId: request.providerId, withdrawalId: id, type: 'WITHDRAWAL_RELEASE', amount: request.amount } });
      await this.audit.record(source, { event: 'WITHDRAWAL_REJECTED', entityType: 'WithdrawalRequest', entityId: id, before: { status: 'PENDING' }, after: { status: 'REJECTED', reason } }, tx);
      return present(await tx.withdrawalRequest.findUniqueOrThrow({ where: { id }, select: publicSelect }));
    });
  }

  private async notPending(tx: Prisma.TransactionClient, id: string): Promise<never> {
    if (!(await tx.withdrawalRequest.count({ where: { id } }))) throw AppError.notFound();
    throw AppError.conflict('WITHDRAWAL_NOT_PENDING', 'This withdrawal was already reviewed.');
  }
}
