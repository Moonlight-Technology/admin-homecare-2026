import type { ConfigService } from '@nestjs/config';
import type { PrismaService } from '../../prisma/prisma.service';
import type { AuditService } from '../audit/audit.service';
import type { OutboxService } from '../notifications/outbox.service';
import { maskPhone, OTP_MAX_ATTEMPTS, OTP_MAX_PER_HOUR, OtpService } from './otp.service';

type Challenge = { id: string; userId: string; purpose: string; phone: string; codeHash: string; attempts: number; expiresAt: Date; consumedAt: Date | null; createdAt: Date };
const source = { actorId: null, scope: 'PUBLIC' as const };
const T0 = new Date('2026-12-03T03:00:00.000Z');
const later = (ms: number) => new Date(T0.getTime() + ms);

/** In-memory otp_challenges table and a recording outbox. */
function setup({ devEcho = false } = {}) {
  const rows = new Map<string, Challenge>();
  const sent: Array<{ eventType: string; payload: { code: string; phone: string } }> = [];
  const audits: unknown[] = [];
  const userUpdates: unknown[] = [];
  const where = (row: Challenge, filter: Record<string, unknown>) =>
    Object.entries(filter).every(([key, value]) => {
      const field = row[key as keyof Challenge];
      if (value && typeof value === 'object' && !(value instanceof Date)) {
        const op = value as { gt?: Date; lt?: number };
        if (op.gt) return (field as Date) > op.gt;
        if (op.lt !== undefined) return (field as number) < op.lt;
      }
      return field === value;
    });
  const otpChallenge = {
    findMany: jest.fn(async ({ where: filter }: { where: Record<string, unknown> }) => [...rows.values()].filter((row) => where(row, filter)).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())),
    // Copies, like Prisma: a later update must not change a row the service already read.
    findFirst: jest.fn(async ({ where: filter }: { where: Record<string, unknown> }) => { const row = [...rows.values()].find((candidate) => where(candidate, filter)); return row ? { ...row } : null; }),
    create: jest.fn(async ({ data }: { data: Omit<Challenge, 'attempts' | 'consumedAt'> }) => { rows.set(data.id, { ...data, attempts: 0, consumedAt: null }); return { id: data.id }; }),
    updateMany: jest.fn(async ({ where: filter, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
      const matched = [...rows.values()].filter((row) => where(row, filter));
      for (const row of matched) {
        if (data.attempts) row.attempts += 1;
        if (data.consumedAt) row.consumedAt = data.consumedAt as Date;
      }
      return { count: matched.length };
    }),
  };
  const prisma: Record<string, unknown> = {
    otpChallenge,
    user: { update: jest.fn(async (args: { data: { phone: string; phoneVerifiedAt: Date } }) => { userUpdates.push(args); return args.data; }) },
  };
  prisma.$transaction = jest.fn(async (run: (tx: unknown) => unknown) => run(prisma));
  const outbox = { enqueue: jest.fn(async (event: (typeof sent)[number]) => { sent.push(event); }) } as unknown as OutboxService;
  const audit = { record: jest.fn(async (_source: unknown, entry: unknown) => { audits.push(entry); }) } as unknown as AuditService;
  const config = {
    getOrThrow: () => 'test-credential-key-at-least-32-characters-long',
    get: (key: string, fallback: unknown) => (key === 'OTP_DEV_ECHO' ? devEcho : fallback),
  } as unknown as ConfigService;
  const service = new OtpService(prisma as unknown as PrismaService, outbox, audit, config);
  const codeOf = (index = sent.length - 1) => sent[index]!.payload.code;
  return { service, rows, sent, audits, userUpdates, codeOf };
}

describe('OtpService.send', () => {
  it('stores only a hash, sends the code through the outbox, and never returns it', async () => {
    const { service, rows, sent, audits } = setup();
    const result = await service.send('u1', '0812-3456-7890', 'PHONE_VERIFICATION', source, T0);
    const code = sent[0]!.payload.code;
    expect(code).toMatch(/^\d{6}$/);
    expect(sent[0]).toMatchObject({ eventType: 'PHONE_OTP_REQUESTED', payload: { phone: '6281234567890' } });
    expect(rows.get(result.challengeId)!.codeHash).not.toContain(code);
    expect(result).toMatchObject({ phone: maskPhone('6281234567890'), expiresAt: later(300_000), resendAvailableAt: later(60_000) });
    expect(result).not.toHaveProperty('devCode');
    expect(JSON.stringify(audits)).not.toContain('6281234567890');
  });

  it('returns the code only with the development echo switched on', async () => {
    const { service, codeOf } = setup({ devEcho: true });
    const result = await service.send('u1', '081234567890', 'PHONE_VERIFICATION', source, T0);
    expect(result.devCode).toBe(codeOf());
  });

  it('rejects numbers that are not Indonesian mobiles', async () => {
    await expect(setup().service.send('u1', '0215550123', 'PHONE_VERIFICATION', source, T0)).rejects.toMatchObject({ code: 'VALIDATION_FAILED', details: { fields: { phone: expect.any(Array) } } });
  });

  it('enforces a 60 second cooldown and a per-hour cap', async () => {
    const { service } = setup();
    await service.send('u1', '081234567890', 'PHONE_VERIFICATION', source, T0);
    await expect(service.send('u1', '081234567890', 'PHONE_VERIFICATION', source, later(30_000))).rejects.toMatchObject({ status: 429, code: 'OTP_RESEND_TOO_SOON', details: { resendAvailableAt: later(60_000) } });
    for (let i = 1; i < OTP_MAX_PER_HOUR; i++) await service.send('u1', '081234567890', 'PHONE_VERIFICATION', source, later(i * 61_000));
    await expect(service.send('u1', '081234567890', 'PHONE_VERIFICATION', source, later(OTP_MAX_PER_HOUR * 61_000))).rejects.toMatchObject({ status: 429, code: 'OTP_LIMIT_REACHED', details: { resendAvailableAt: later(3_600_000) } });
  });

  it('makes earlier codes stop working', async () => {
    const { service, codeOf } = setup();
    const first = await service.send('u1', '081234567890', 'PHONE_VERIFICATION', source, T0);
    const firstCode = codeOf();
    await service.send('u1', '081234567890', 'PHONE_VERIFICATION', source, later(61_000));
    await expect(service.verify('u1', first.challengeId, firstCode, source, later(62_000))).rejects.toMatchObject({ code: 'OTP_INVALID' });
  });
});

describe('OtpService.verify', () => {
  it('accepts the right code once and stores the phone as verified', async () => {
    const { service, codeOf, userUpdates, rows } = setup();
    const { challengeId } = await service.send('u1', '081234567890', 'PHONE_VERIFICATION', source, T0);
    await expect(service.verify('u1', challengeId, codeOf(), source, later(10_000))).resolves.toMatchObject({ phone: '6281234567890' });
    expect(userUpdates[0]).toMatchObject({ where: { id: 'u1' }, data: { phone: '6281234567890', phoneVerifiedAt: later(10_000) } });
    expect(rows.get(challengeId)!.consumedAt).toEqual(later(10_000));
    await expect(service.verify('u1', challengeId, codeOf(), source, later(11_000))).rejects.toMatchObject({ code: 'OTP_INVALID' });
  });

  it('counts wrong codes and kills the challenge after the limit, even for the right code', async () => {
    const { service, codeOf } = setup();
    const { challengeId } = await service.send('u1', '081234567890', 'PHONE_VERIFICATION', source, T0);
    const wrong = codeOf() === '000000' ? '111111' : '000000';
    for (let i = 1; i <= OTP_MAX_ATTEMPTS; i++) {
      await expect(service.verify('u1', challengeId, wrong, source, later(1000))).rejects.toMatchObject({ code: 'OTP_INVALID', details: { remainingAttempts: OTP_MAX_ATTEMPTS - i } });
    }
    await expect(service.verify('u1', challengeId, codeOf(), source, later(1000))).rejects.toMatchObject({ code: 'OTP_TOO_MANY_ATTEMPTS' });
  });

  it('rejects expired codes and codes of another user', async () => {
    const { service, codeOf } = setup();
    const { challengeId } = await service.send('u1', '081234567890', 'PHONE_VERIFICATION', source, T0);
    await expect(service.verify('u2', challengeId, codeOf(), source, later(1000))).rejects.toMatchObject({ code: 'OTP_INVALID' });
    await expect(service.verify('u1', challengeId, codeOf(), source, later(300_000))).rejects.toMatchObject({ code: 'OTP_INVALID' });
  });
});
