import type { ConfigService } from '@nestjs/config';
import type { PrismaService } from '../../prisma/prisma.service';
import type { AuditService } from '../audit/audit.service';
import { OTP_MAX_ATTEMPTS, OTP_MAX_PER_HOUR, OTP_RESEND_COOLDOWN_MS } from '../auth/otp.service';
import type { OutboxService } from '../notifications/outbox.service';
import { CustomerOtpService } from './customer-otp.service';

const source = { actorId: null, scope: 'PUBLIC' as const };
const now = new Date('2026-12-08T10:00:00Z');

type Challenge = { id: string; phone: string; codeHash: string; attempts: number; expiresAt: Date; consumedAt: Date | null };

function setup(options: { devEcho?: boolean; customer?: unknown; phoneOwner?: unknown; recent?: Date[]; challenge?: Challenge | null } = {}) {
  const outbox: Array<{ eventType: string; entityType: string; payload: { code: string } }> = [];
  const challenges: Array<Record<string, unknown>> = [];
  const customer = {
    findUnique: jest.fn(async (args: { where: { id?: string; phone?: string } }) => {
      if (args.where.phone) return options.phoneOwner ?? null;
      return 'customer' in options ? options.customer : { phone: '6281234567890' };
    }),
    update: jest.fn(async () => ({ phone: '6281234567890', phoneVerifiedAt: now })),
  };
  const customerOtpChallenge = {
    findMany: jest.fn(async () => (options.recent ?? []).map((createdAt) => ({ createdAt }))),
    updateMany: jest.fn(async () => ({ count: 1 })),
    create: jest.fn(async (args: { data: Record<string, unknown> }) => {
      challenges.push(args.data);
      return { id: args.data.id };
    }),
    findFirst: jest.fn(async () => options.challenge ?? null),
  };
  const prisma = { customer, customerOtpChallenge } as Record<string, unknown>;
  prisma.$transaction = jest.fn(async (run: (tx: unknown) => unknown) => run(prisma));
  const config = {
    get: (key: string, fallback: unknown) => (key === 'OTP_DEV_ECHO' ? options.devEcho ?? false : fallback),
    getOrThrow: () => 'test-encryption-key-32-bytes-long!!',
  } as unknown as ConfigService;
  const outboxService = { enqueue: jest.fn(async (event: (typeof outbox)[number]) => { outbox.push(event); }) } as unknown as OutboxService;
  const audit = { record: jest.fn(async () => undefined) } as unknown as AuditService;
  const service = new CustomerOtpService(prisma as unknown as PrismaService, outboxService, audit, config);
  return { service, outbox, challenges, customer };
}

describe('CustomerOtpService.send', () => {
  it('queues the code for SMS and never returns it', async () => {
    const { service, outbox, challenges } = setup();
    const result = await service.send('c1', undefined, source, now);
    const code = outbox[0]!.payload.code;
    expect(result).not.toHaveProperty('devCode');
    expect(JSON.stringify(result)).not.toContain(code);
    expect(outbox[0]).toMatchObject({ eventType: 'PHONE_OTP_REQUESTED', entityType: 'CustomerOtpChallenge' });
    expect(code).toMatch(/^\d{6}$/);
    expect(JSON.stringify(challenges[0])).not.toContain(code);
  });

  it('returns the code only when OTP_DEV_ECHO is on', async () => {
    const { service } = setup({ devEcho: true });
    await expect(service.send('c1', undefined, source, now)).resolves.toHaveProperty('devCode');
  });

  it('refuses to resend inside the cooldown and past the hourly limit', async () => {
    const soon = setup({ recent: [new Date(now.getTime() - 10_000)] });
    await expect(soon.service.send('c1', undefined, source, now)).rejects.toMatchObject({ status: 429, code: 'OTP_RESEND_TOO_SOON' });
    const recent = Array.from({ length: OTP_MAX_PER_HOUR }, (_, index) => new Date(now.getTime() - OTP_RESEND_COOLDOWN_MS * (index + 2)));
    const limited = setup({ recent });
    await expect(limited.service.send('c1', undefined, source, now)).rejects.toMatchObject({ status: 429, code: 'OTP_LIMIT_REACHED' });
  });

  it('refuses a new number that another customer already owns', async () => {
    const { service } = setup({ phoneOwner: { id: 'c2' } });
    await expect(service.send('c1', '081999999999', source, now)).rejects.toMatchObject({ status: 409, code: 'CUSTOMER_PHONE_TAKEN' });
  });

  it('sends nothing for a customer that no longer exists', async () => {
    const { service, outbox } = setup({ customer: null });
    await expect(service.send('c1', undefined, source, now)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(outbox).toHaveLength(0);
  });
});

describe('CustomerOtpService.verify', () => {
  /** Sends a real code (dev echo on), then verifies against a service that finds that same challenge row. */
  async function issued() {
    const sender = setup({ devEcho: true });
    const sent = (await sender.service.send('c1', undefined, source, now)) as { challengeId: string; devCode: string };
    const row = sender.challenges[0]!;
    const challenge: Challenge = { id: sent.challengeId, phone: String(row.phone), codeHash: String(row.codeHash), attempts: 0, expiresAt: row.expiresAt as Date, consumedAt: null };
    const verifier = setup({ devEcho: true, challenge });
    return { service: verifier.service, customer: verifier.customer, code: sent.devCode, challengeId: sent.challengeId };
  }

  it('marks the phone verified for the right code', async () => {
    const { service, code, challengeId, customer } = await issued();
    await expect(service.verify('c1', challengeId, code, source, now)).resolves.toMatchObject({ phone: '6281234567890' });
    expect(customer.update).toHaveBeenCalledWith(expect.objectContaining({ data: { phone: '6281234567890', phoneVerifiedAt: now } }));
  });

  it('answers 422 with the remaining attempts for a wrong code and does not verify', async () => {
    const { service, challengeId, customer } = await issued();
    await expect(service.verify('c1', challengeId, '000000', source, now)).rejects.toMatchObject({ status: 422, code: 'OTP_INVALID', details: { remainingAttempts: OTP_MAX_ATTEMPTS - 1 } });
    expect(customer.update).not.toHaveBeenCalled();
  });

  it('refuses an unknown, consumed or expired challenge', async () => {
    const unknown = setup();
    await expect(unknown.service.verify('c1', 'x', '123456', source, now)).rejects.toMatchObject({ code: 'OTP_INVALID' });
    const live = { id: 'x', phone: 'p', codeHash: 'h', attempts: 0, expiresAt: new Date(now.getTime() + 60_000), consumedAt: null };
    const expired = setup({ challenge: { ...live, expiresAt: new Date(now.getTime() - 1) } });
    await expect(expired.service.verify('c1', 'x', '123456', source, now)).rejects.toMatchObject({ code: 'OTP_INVALID' });
    const consumed = setup({ challenge: { ...live, consumedAt: now } });
    await expect(consumed.service.verify('c1', 'x', '123456', source, now)).rejects.toMatchObject({ code: 'OTP_INVALID' });
  });

  it('kills a challenge after too many attempts', async () => {
    const exhausted = setup({ challenge: { id: 'x', phone: 'p', codeHash: 'h', attempts: OTP_MAX_ATTEMPTS, expiresAt: new Date(now.getTime() + 60_000), consumedAt: null } });
    await expect(exhausted.service.verify('c1', 'x', '123456', source, now)).rejects.toMatchObject({ code: 'OTP_TOO_MANY_ATTEMPTS' });
  });
});
