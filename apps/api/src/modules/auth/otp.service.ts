import { createHash, createHmac, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { OtpPurpose } from '@prisma/client';
import { AppError } from '../../common/errors/app-error';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService, type AuditSource } from '../audit/audit.service';
import { DeliveryError } from '../notifications/gmail-smtp.adapter';
import { normalizeIndonesianPhone } from '../notifications/gosms.adapter';
import { OutboxService } from '../notifications/outbox.service';

export const OTP_MAX_ATTEMPTS = 5;
/** Minimum wait between two codes for the same user and purpose. */
export const OTP_RESEND_COOLDOWN_MS = 60_000;
/** Codes per user and purpose per rolling hour, against SMS pumping. */
export const OTP_MAX_PER_HOUR = 5;

const INVALID_CODE = 'The code is wrong or has expired. Request a new code.';

/**
 * SMS codes for a signed-in partner (plan A7–A8). Only a keyed hash of the code is stored. The code itself travels
 * encrypted through the notification outbox like every other message; SMS delivery stays off until the GoSMS
 * contract is confirmed (see notification.config.ts), so outside development the code can only arrive by SMS.
 */
@Injectable()
export class OtpService {
  private readonly hashKey: Buffer;

  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: OutboxService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
  ) {
    this.hashKey = createHash('sha256').update(`otp-code:${config.getOrThrow<string>('CREDENTIAL_ENCRYPTION_KEY')}`).digest();
  }

  async send(userId: string, rawPhone: string, purpose: OtpPurpose, source: AuditSource, now = new Date()) {
    const phone = normalizePhone(rawPhone);
    const recent = await this.prisma.otpChallenge.findMany({
      where: { userId, purpose, createdAt: { gt: new Date(now.getTime() - 3_600_000) } },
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
      // Only the newest code works.
      await tx.otpChallenge.updateMany({ where: { userId, purpose, consumedAt: null }, data: { consumedAt: now } });
      // The id is part of the hashed input, so the same code never hashes the same way twice.
      const id = randomUUID();
      const created = await tx.otpChallenge.create({ data: { id, userId, purpose, phone, codeHash: this.hash(id, code), expiresAt, createdAt: now }, select: { id: true } });
      await this.outbox.enqueue({ eventType: 'PHONE_OTP_REQUESTED', entityType: 'OtpChallenge', entityId: created.id, payload: { phone, code, expiresAt: expiresAt.toISOString() } }, tx);
      await this.audit.record({ ...source, actorId: userId }, { event: 'OTP_SENT', entityType: 'User', entityId: userId, after: { purpose, phone: maskPhone(phone) } }, tx);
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

  /** A correct code consumes the challenge and records the phone as the user's verified number. */
  async verify(userId: string, challengeId: string, code: string, source: AuditSource, now = new Date()) {
    const challenge = await this.prisma.otpChallenge.findFirst({ where: { id: challengeId, userId }, select: { id: true, purpose: true, phone: true, codeHash: true, attempts: true, expiresAt: true, consumedAt: true } });
    if (!challenge || challenge.consumedAt || challenge.expiresAt <= now) throw AppError.unprocessable('OTP_INVALID', INVALID_CODE);
    if (challenge.attempts >= OTP_MAX_ATTEMPTS) throw AppError.unprocessable('OTP_TOO_MANY_ATTEMPTS', 'Too many wrong codes. Request a new code.');

    // Count the attempt before comparing, so parallel guesses cannot exceed the limit.
    const counted = await this.prisma.otpChallenge.updateMany({ where: { id: challenge.id, consumedAt: null, attempts: { lt: OTP_MAX_ATTEMPTS } }, data: { attempts: { increment: 1 } } });
    if (counted.count === 0) throw AppError.unprocessable('OTP_TOO_MANY_ATTEMPTS', 'Too many wrong codes. Request a new code.');
    if (!this.matches(challenge.id, code, challenge.codeHash)) {
      const remainingAttempts = Math.max(0, OTP_MAX_ATTEMPTS - challenge.attempts - 1);
      throw AppError.unprocessable('OTP_INVALID', INVALID_CODE, { remainingAttempts });
    }

    return this.prisma.$transaction(async (tx) => {
      const consumed = await tx.otpChallenge.updateMany({ where: { id: challenge.id, consumedAt: null }, data: { consumedAt: now } });
      if (consumed.count === 0) throw AppError.unprocessable('OTP_INVALID', INVALID_CODE);
      const user = await tx.user.update({ where: { id: userId }, data: { phone: challenge.phone, phoneVerifiedAt: now }, select: { phone: true, phoneVerifiedAt: true } });
      await this.audit.record({ ...source, actorId: userId }, { event: 'PHONE_VERIFIED', entityType: 'User', entityId: userId, after: { purpose: challenge.purpose, phone: maskPhone(challenge.phone) } }, tx);
      return user;
    });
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

export function normalizePhone(input: string) {
  try {
    return normalizeIndonesianPhone(input);
  } catch (error) {
    if (error instanceof DeliveryError) throw AppError.unprocessable('VALIDATION_FAILED', 'Enter an Indonesian mobile number.', { fields: { phone: ['must be an Indonesian mobile number (08… or +628…)'] } });
    throw error;
  }
}

/** 6281234567890 → 62812•••••890: enough to recognise, not enough to reuse. */
export const maskPhone = (phone: string) => `${phone.slice(0, 5)}${'•'.repeat(Math.max(0, phone.length - 8))}${phone.slice(-3)}`;
