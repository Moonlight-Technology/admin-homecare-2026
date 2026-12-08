import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Prisma } from '@prisma/client';
import { AppError } from '../../common/errors/app-error';
import type { CustomerAccessTokenPayload } from '../../common/access/customer-context.service';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService, type AuditSource } from '../audit/audit.service';
import { normalizePhone } from '../auth/otp.service';
import { PasswordService } from '../auth/password.service';
import { hashToken, newOpaqueToken } from '../auth/tokens';
import { CustomerOtpService } from './customer-otp.service';
import type { CustomerRegisterDto } from './dto/customer.dto';

export type CustomerSession = { accessToken: string; expiresIn: number; refreshToken: string; refreshTokenId: string; refreshMaxAgeMs: number };
export type CustomerDevice = { deviceId?: string | null; deviceName?: string | null };

const INVALID_LOGIN = 'Phone number or password is incorrect.';
const SESSION_INVALID = 'The session is no longer valid. Please sign in again.';
const MAX_AGE_YEARS = 120;
const VILLAGE_LEVEL = 4;

/** Parses YYYY-MM-DD strictly (no JS date rollover such as 2024-02-31) and checks it is a plausible birth date. */
export function parseBirthDate(value: string, now = new Date()): Date {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  const fail = () => AppError.unprocessable('VALIDATION_FAILED', 'Enter a valid date of birth.', { fields: { birthDate: ['must be a real date in the past (YYYY-MM-DD)'] } });
  if (!match) throw fail();
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) throw fail();
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  if (date >= today || year < now.getUTCFullYear() - MAX_AGE_YEARS) throw fail();
  return date;
}

/**
 * Customer accounts and sessions for the patient app. Login is by phone number. Sessions mirror the partner
 * mobile app: short access token, opaque refresh token in the body, rotation with reuse detection. A customer
 * token carries `typ: customer-access`, which every staff route refuses.
 */
@Injectable()
export class CustomerAuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
    private readonly passwords: PasswordService,
    private readonly audit: AuditService,
    private readonly otp: CustomerOtpService,
  ) {}

  /** Creates the account and a session. The phone is unverified until the SMS code is confirmed. */
  async register(dto: CustomerRegisterDto, source: AuditSource) {
    const phone = normalizePhone(dto.phoneNumber);
    const birthDate = parseBirthDate(dto.birthDate);
    const region = await this.prisma.region.findUnique({ where: { code: dto.regionCode }, select: { level: true } });
    if (!region || region.level !== VILLAGE_LEVEL) {
      throw AppError.unprocessable('VALIDATION_FAILED', 'Choose a village from the region list.', { fields: { regionCode: ['must be a level 4 region code'] } });
    }
    const passwordHash = await this.passwords.hash(dto.password);

    let customer: { id: string };
    try {
      customer = await this.prisma.$transaction(async (tx) => {
        const created = await tx.customer.create({
          data: {
            phone,
            email: dto.email ?? null,
            passwordHash,
            name: dto.name,
            username: dto.username ?? null,
            birthDate,
            placeOfBirth: dto.placeOfBirth ?? null,
            address: dto.address,
            regionCode: dto.regionCode,
            postalCode: dto.postalCode,
          },
          select: { id: true },
        });
        await this.audit.record({ ...source, actorId: created.id }, { event: 'CUSTOMER_REGISTERED', entityType: 'Customer', entityId: created.id }, tx);
        return created;
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const target = String((error.meta as { target?: unknown } | undefined)?.target ?? '');
        if (target.includes('email')) throw AppError.conflict('CUSTOMER_EMAIL_TAKEN', 'This email is already registered.');
        throw AppError.conflict('CUSTOMER_PHONE_TAKEN', 'This phone number is already registered.');
      }
      throw error;
    }

    const session = await this.startSession(customer.id, source, { deviceId: dto.deviceId, deviceName: dto.deviceName });
    const otp = await this.otp.send(customer.id, undefined, source);
    return { session, otp, customerId: customer.id };
  }

  /** Same message and timing for an unknown number, a wrong password and a suspended account (no enumeration). */
  async login(rawPhone: string, password: string, source: AuditSource, device: CustomerDevice = {}): Promise<CustomerSession> {
    let phone: string | null = null;
    try {
      phone = normalizePhone(rawPhone);
    } catch {
      phone = null;
    }
    const customer = phone ? await this.prisma.customer.findUnique({ where: { phone }, select: { id: true, passwordHash: true, status: true } }) : null;
    const valid = await this.passwords.verify(customer?.passwordHash, password);
    if (!customer || !valid || customer.status !== 'ACTIVE') throw AppError.unauthorized(INVALID_LOGIN);
    await this.upgradeLegacyHash(customer.id, customer.passwordHash, password);
    return this.startSession(customer.id, source, device);
  }

  /**
   * A customer imported from Laravel still has a bcrypt hash. The password was just proven right, so replace it with
   * Argon2id now. Best effort: a failure here must not stop the customer from signing in.
   */
  private async upgradeLegacyHash(customerId: string, hash: string, password: string) {
    if (!this.passwords.isLegacy(hash)) return;
    try {
      await this.prisma.customer.updateMany({ where: { id: customerId, passwordHash: hash }, data: { passwordHash: await this.passwords.hash(password) } });
    } catch {
      // The next successful sign-in tries again.
    }
  }

  /**
   * Rotates the refresh token. A token that was already rotated or revoked means it was stolen or replayed,
   * so the whole session family is revoked and the customer must sign in again.
   */
  async refresh(rawToken: string | undefined, source: AuditSource): Promise<CustomerSession> {
    if (!rawToken) throw AppError.unauthorized();
    const stored = await this.prisma.customerRefreshToken.findUnique({
      where: { tokenHash: hashToken(rawToken) },
      include: { customer: { select: { status: true } } },
    });
    if (!stored) throw AppError.unauthorized();
    if (stored.revokedAt) {
      await this.revokeFamily(stored.familyId);
      await this.audit.record({ ...source, actorId: stored.customerId }, { event: 'CUSTOMER_REFRESH_REUSE_DETECTED', entityType: 'Customer', entityId: stored.customerId });
      throw AppError.unauthorized(SESSION_INVALID);
    }
    if (stored.expiresAt <= new Date() || stored.customer.status !== 'ACTIVE') {
      await this.revokeFamily(stored.familyId);
      throw AppError.unauthorized('The session has expired. Please sign in again.');
    }

    // Only one concurrent refresh can consume the token; a parallel one sees count 0 and is rejected.
    const consumed = await this.prisma.customerRefreshToken.updateMany({ where: { id: stored.id, revokedAt: null }, data: { revokedAt: new Date() } });
    if (consumed.count === 0) throw AppError.unauthorized(SESSION_INVALID);
    const session = await this.issue(stored.customerId, stored.familyId, source, stored);
    await this.prisma.customerRefreshToken.update({ where: { id: stored.id }, data: { replacedBy: session.refreshTokenId } });
    return session;
  }

  async logout(rawToken: string | undefined, source: AuditSource) {
    if (!rawToken) return;
    const stored = await this.prisma.customerRefreshToken.findUnique({ where: { tokenHash: hashToken(rawToken) } });
    if (!stored) return;
    await this.revokeFamily(stored.familyId);
    await this.audit.record({ ...source, actorId: stored.customerId }, { event: 'CUSTOMER_LOGOUT', entityType: 'Customer', entityId: stored.customerId });
  }

  private async startSession(customerId: string, source: AuditSource, device: CustomerDevice = {}): Promise<CustomerSession> {
    const session = await this.issue(customerId, randomUUID(), source, device);
    await this.prisma.customer.update({ where: { id: customerId }, data: { lastLoginAt: new Date() } });
    await this.audit.record({ ...source, actorId: customerId }, { event: 'CUSTOMER_LOGIN', entityType: 'Customer', entityId: customerId });
    return session;
  }

  private async issue(customerId: string, familyId: string, source: AuditSource, device: CustomerDevice = {}): Promise<CustomerSession> {
    const expiresIn = this.config.get<number>('JWT_ACCESS_TTL_SECONDS', 900);
    // Each refresh restarts the window, so an app used at least once per window stays signed in.
    const refreshMaxAgeMs = this.config.get<number>('MOBILE_REFRESH_TOKEN_TTL_DAYS', 30) * 86_400_000;
    const refreshToken = newOpaqueToken();
    const { id: refreshTokenId } = await this.prisma.customerRefreshToken.create({
      select: { id: true },
      data: {
        customerId,
        familyId,
        deviceId: device.deviceId ?? null,
        deviceName: device.deviceName ?? null,
        tokenHash: hashToken(refreshToken),
        expiresAt: new Date(Date.now() + refreshMaxAgeMs),
        userAgent: source.userAgent ?? null,
        ip: source.ip ?? null,
      },
    });
    const accessToken = await this.jwt.signAsync({ sub: customerId, typ: 'customer-access' } satisfies CustomerAccessTokenPayload, { expiresIn });
    return { accessToken, expiresIn, refreshToken, refreshTokenId, refreshMaxAgeMs };
  }

  private revokeFamily(familyId: string) {
    return this.prisma.customerRefreshToken.updateMany({ where: { familyId, revokedAt: null }, data: { revokedAt: new Date() } });
  }
}
