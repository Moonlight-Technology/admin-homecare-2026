import { createHash, createHmac, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { AppError } from '../../common/errors/app-error';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService, type AuditSource } from '../audit/audit.service';
import { OutboxService } from '../notifications/outbox.service';
import { maskPhone, normalizePhone, OTP_MAX_ATTEMPTS, OTP_MAX_PER_HOUR, OTP_RESEND_COOLDOWN_MS } from '../auth/otp.service';

const INVALID_CODE = 'The code is wrong or has expired. Request a new code.';
const PURPOSE = 'PHONE_VERIFICATION' as const;

/**
 * SMS codes for a signed-in customer. Same rules as the partner `OtpService`: only a keyed hash is stored, the
 * newest code wins, attempts are counted before comparing, and sends are rate limited per customer. The code
 * travels encrypted through the notification outbox; SMS delivery stays off until the GoSMS contract is confirmed,
 * so outside development the code can only arrive by SMS. The code is never part of a response.
 */
@Injectable()
export class CustomerOtpService {
  private readonly hashKey: Buffer;

  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: OutboxService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
  ) {
    this.hashKey = createHash('sha256').update(`customer-otp-code:${config.getOrThrow<string>('CREDENTIAL_ENCRYPTION_KEY')}`).digest();
  }

  /** `rawPhone` omitted = the number on the account. A different number only takes effect after the code is verified. */
  async send(customerId: string, rawPhone: string | undefined, source: AuditSource, now = new Date()) {
    const customer = await this.prisma.customer.findUnique({ where: { id: customerId }, select: { phone: true } });
    if (!customer) throw AppError.unauthorized();
    const phone = rawPhone ? normalizePhone(rawPhone) : customer.phone;
    if (phone !== customer.phone) {
      const taken = await this.prisma.customer.findUnique({ where: { phone }, select: { id: true } });
      if (taken) throw AppError.conflict('CUSTOMER_PHONE_TAKEN', 'This phone number is already registered.');
    }

    const recent = await this.prisma.customerOtpChallenge.findMany({
      where: { customerId, purpose: PURPOSE, createdAt: { gt: new Date(now.getTime() - 3_600_000) } },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    });
    const resendAt = recent[0] ? new Date(recent[0].createdAt.getTime() + OTP_RESEND_COOLDOWN_MS) : null;
    if (resendAt && resendAt > now) throw AppError.tooManyRequests('OTP_RESEND_TOO_SOON', 'Wait before requesting another code.', { resendAvailableAt: resendAt });
    if (recent.length >= OTP_MAX_PER_HOUR) {
      const hourlyResetAt = new Date(recent[recent.length - 1]!.createdAt.getTime() + 3_600_000);
      throw AppError.tooManyRequests('OTP_LIMIT_REACHED', 'Too many codes requested. Try again later.', { resendAvailableAt: hourlyResetAt });
    }

    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const expiresAt = new Date(now.getTime() + this.config.get<number>('OTP_TTL_SECONDS', 300) * 1000);
    const challenge = await this.prisma.$transaction(async (tx) => {
      await tx.customerOtpChallenge.updateMany({ where: { customerId, purpose: PURPOSE, consumedAt: null }, data: { consumedAt: now } });
      const id = randomUUID();
      const created = await tx.customerOtpChallenge.create({ data: { id, customerId, purpose: PURPOSE, phone, codeHash: this.hash(id, code), expiresAt, createdAt: now }, select: { id: true } });
      await this.outbox.enqueue({ eventType: 'PHONE_OTP_REQUESTED', entityType: 'CustomerOtpChallenge', entityId: created.id, payload: { phone, code, expiresAt: expiresAt.toISOString() } }, tx);
      await this.audit.record({ ...source, actorId: customerId }, { event: 'CUSTOMER_OTP_SENT', entityType: 'Customer', entityId: customerId, after: { purpose: PURPOSE, phone: maskPhone(phone) } }, tx);
      return created;
    });
    return {
      challengeId: challenge.id,
      phone: maskPhone(phone),
      expiresAt,
      resendAvailableAt: new Date(now.getTime() + OTP_RESEND_COOLDOWN_MS),
      // Development only; env validation refuses OTP_DEV_ECHO in production.
      ...(this.config.get<boolean>('OTP_DEV_ECHO', false) ? { devCode: code } : {}),
    };
  }

  /** A correct code consumes the challenge and records the number as the customer's verified phone. */
  async verify(customerId: string, challengeId: string, code: string, source: AuditSource, now = new Date()) {
    const challenge = await this.prisma.customerOtpChallenge.findFirst({ where: { id: challengeId, customerId }, select: { id: true, phone: true, codeHash: true, attempts: true, expiresAt: true, consumedAt: true } });
    if (!challenge || challenge.consumedAt || challenge.expiresAt <= now) throw AppError.unprocessable('OTP_INVALID', INVALID_CODE);
    if (challenge.attempts >= OTP_MAX_ATTEMPTS) throw AppError.unprocessable('OTP_TOO_MANY_ATTEMPTS', 'Too many wrong codes. Request a new code.');

    // Count the attempt before comparing, so parallel guesses cannot exceed the limit.
    const counted = await this.prisma.customerOtpChallenge.updateMany({ where: { id: challenge.id, consumedAt: null, attempts: { lt: OTP_MAX_ATTEMPTS } }, data: { attempts: { increment: 1 } } });
    if (counted.count === 0) throw AppError.unprocessable('OTP_TOO_MANY_ATTEMPTS', 'Too many wrong codes. Request a new code.');
    if (!this.matches(challenge.id, code, challenge.codeHash)) {
      const remainingAttempts = Math.max(0, OTP_MAX_ATTEMPTS - challenge.attempts - 1);
      throw AppError.unprocessable('OTP_INVALID', INVALID_CODE, { remainingAttempts });
    }

    try {
      return await this.prisma.$transaction(async (tx) => {
        const consumed = await tx.customerOtpChallenge.updateMany({ where: { id: challenge.id, consumedAt: null }, data: { consumedAt: now } });
        if (consumed.count === 0) throw AppError.unprocessable('OTP_INVALID', INVALID_CODE);
        const customer = await tx.customer.update({ where: { id: customerId }, data: { phone: challenge.phone, phoneVerifiedAt: now }, select: { phone: true, phoneVerifiedAt: true } });
        await this.audit.record({ ...source, actorId: customerId }, { event: 'CUSTOMER_PHONE_VERIFIED', entityType: 'Customer', entityId: customerId, after: { phone: maskPhone(challenge.phone) } }, tx);
        return { phone: customer.phone, phoneVerifiedAt: customer.phoneVerifiedAt };
      });
    } catch (error) {
      // Someone else verified this number between the send and the check.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') throw AppError.conflict('CUSTOMER_PHONE_TAKEN', 'This phone number is already registered.');
      throw error;
    }
  }

  private hash(challengeId: string, code: string) {
    return createHmac('sha256', this.hashKey).update(`${challengeId}:${code}`).digest('hex');
  }

  private matches(challengeId: string, code: string, stored: string) {
    const actual = Buffer.from(this.hash(challengeId, code), 'hex');
    const expected = Buffer.from(stored, 'hex');
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  }
}
