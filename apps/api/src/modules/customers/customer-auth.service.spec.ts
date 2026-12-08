import type { ConfigService } from '@nestjs/config';
import type { JwtService } from '@nestjs/jwt';
import { Prisma } from '@prisma/client';
import type { PrismaService } from '../../prisma/prisma.service';
import type { AuditService } from '../audit/audit.service';
import type { PasswordService } from '../auth/password.service';
import { hashToken } from '../auth/tokens';
import { CustomerAuthService, parseBirthDate } from './customer-auth.service';
import type { CustomerOtpService } from './customer-otp.service';
import type { CustomerRegisterDto } from './dto/customer.dto';

const source = { actorId: null, scope: 'PUBLIC' as const, ip: '127.0.0.1' };
const future = () => new Date(Date.now() + 60_000);
const past = () => new Date(Date.now() - 60_000);

const registerDto = (overrides: Partial<CustomerRegisterDto> = {}): CustomerRegisterDto => ({
  name: 'Test Customer',
  phoneNumber: '081234567890',
  password: 'long-enough-password',
  birthDate: '1990-05-17',
  address: 'Jl. Contoh No. 1',
  regionCode: '31.71.01.1001',
  postalCode: '10110',
  ...overrides,
});

function setup(overrides: { customer?: unknown; refreshToken?: unknown; region?: unknown; createError?: unknown; consumed?: number } = {}) {
  const created: unknown[] = [];
  const updates: Array<{ where: unknown; data: unknown }> = [];
  const customer = {
    findUnique: jest.fn(async () => overrides.customer ?? null),
    create: jest.fn(async (args: { data: unknown }) => {
      if (overrides.createError) throw overrides.createError;
      created.push(args.data);
      return { id: 'c-new' };
    }),
    update: jest.fn(async () => ({})),
    updateMany: jest.fn(async () => ({ count: 1 })),
  };
  const customerRefreshToken = {
    findUnique: jest.fn(async () => overrides.refreshToken ?? null),
    create: jest.fn(async (args: { data: unknown }) => {
      created.push(args.data);
      return { id: `rt-${created.length}` };
    }),
    update: jest.fn(async () => ({})),
    updateMany: jest.fn(async (args: { where: unknown; data: unknown }) => {
      updates.push(args);
      return { count: overrides.consumed ?? 1 };
    }),
  };
  const region = { findUnique: jest.fn(async () => ('region' in overrides ? overrides.region : { level: 4 })) };
  const prisma = { customer, customerRefreshToken, region } as Record<string, unknown>;
  prisma.$transaction = jest.fn(async (run: (tx: unknown) => unknown) => run(prisma));
  const config = { get: (_key: string, fallback: unknown) => fallback } as unknown as ConfigService;
  const jwt = { signAsync: jest.fn(async () => 'access-token') } as unknown as JwtService;
  const passwords = {
    verify: jest.fn(async (hash: string | null, password: string) => hash === 'hash' && password === 'correct-password'),
    hash: jest.fn(async () => 'new-hash'),
    isLegacy: jest.fn((hash: string | null) => typeof hash === 'string' && hash.startsWith('$2y$')),
  } as unknown as PasswordService;
  const audit = { record: jest.fn(async () => undefined) } as unknown as AuditService;
  const otp = { send: jest.fn(async () => ({ challengeId: 'ch-1', phone: '62812•••••890' })) } as unknown as CustomerOtpService;
  const service = new CustomerAuthService(prisma as unknown as PrismaService, jwt, config, passwords, audit, otp);
  return { service, customer, customerRefreshToken, region, created, updates, jwt, audit, otp, passwords };
}

describe('parseBirthDate', () => {
  const now = new Date('2026-12-08T00:00:00Z');

  it('accepts a real date in the past', () => {
    expect(parseBirthDate('1990-05-17', now).toISOString()).toBe('1990-05-17T00:00:00.000Z');
  });

  it.each(['2024-02-31', '2026-12-08', '2027-01-01', '1890-01-01', '17-05-1990', '1990-5-17', 'not-a-date'])('rejects %s', (value) => {
    expect(() => parseBirthDate(value, now)).toThrow(expect.objectContaining({ code: 'VALIDATION_FAILED' }));
  });
});

describe('CustomerAuthService.register', () => {
  it('stores the normalised phone, signs in, and sends the SMS challenge', async () => {
    const { service, created, otp, jwt } = setup();
    const result = await service.register(registerDto(), source);
    expect(created[0]).toMatchObject({ phone: '6281234567890', passwordHash: 'new-hash', regionCode: '31.71.01.1001', email: null });
    expect(result.customerId).toBe('c-new');
    expect(result.session.accessToken).toBe('access-token');
    expect(otp.send).toHaveBeenCalledWith('c-new', undefined, source);
    expect(jwt.signAsync).toHaveBeenCalledWith({ sub: 'c-new', typ: 'customer-access' }, expect.anything());
  });

  it('answers 409 for a phone number that is already registered', async () => {
    const duplicate = new Prisma.PrismaClientKnownRequestError('unique', { code: 'P2002', clientVersion: 'x', meta: { target: ['phone'] } });
    const { service } = setup({ createError: duplicate });
    await expect(service.register(registerDto(), source)).rejects.toMatchObject({ status: 409, code: 'CUSTOMER_PHONE_TAKEN' });
  });

  it('answers 409 for an email that is already registered', async () => {
    const duplicate = new Prisma.PrismaClientKnownRequestError('unique', { code: 'P2002', clientVersion: 'x', meta: { target: ['email'] } });
    const { service } = setup({ createError: duplicate });
    await expect(service.register(registerDto({ email: 'a@b.test' }), source)).rejects.toMatchObject({ status: 409, code: 'CUSTOMER_EMAIL_TAKEN' });
  });

  it('rejects a region that is missing or not at village level, before writing anything', async () => {
    const missing = setup({ region: null });
    await expect(missing.service.register(registerDto(), source)).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    const province = setup({ region: { level: 1 } });
    await expect(province.service.register(registerDto(), source)).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(missing.customer.create).not.toHaveBeenCalled();
    expect(province.customer.create).not.toHaveBeenCalled();
  });

  it('rejects a phone number that is not an Indonesian mobile number', async () => {
    const { service, customer } = setup();
    await expect(service.register(registerDto({ phoneNumber: '12345' }), source)).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(customer.create).not.toHaveBeenCalled();
  });
});

describe('CustomerAuthService.login', () => {
  it('issues an access token and a hashed refresh token, accepting the +62 form of the number', async () => {
    const { service, created, customer } = setup({ customer: { id: 'c1', passwordHash: 'hash', status: 'ACTIVE' } });
    const session = await service.login('+6281234567890', 'correct-password', source);
    expect(session.accessToken).toBe('access-token');
    expect((created[0] as { tokenHash: string }).tokenHash).toBe(hashToken(session.refreshToken));
    expect(customer.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { phone: '6281234567890' } }));
  });

  it('gives the same error for an unknown number, a wrong password, a suspended account and a malformed number', async () => {
    const unknown = setup();
    const wrong = setup({ customer: { id: 'c1', passwordHash: 'hash', status: 'ACTIVE' } });
    const suspended = setup({ customer: { id: 'c1', passwordHash: 'hash', status: 'SUSPENDED' } });
    const malformed = setup();
    const messages = await Promise.all([
      unknown.service.login('081234567890', 'correct-password', source).catch((error: Error) => error.message),
      wrong.service.login('081234567890', 'wrong-password', source).catch((error: Error) => error.message),
      suspended.service.login('081234567890', 'correct-password', source).catch((error: Error) => error.message),
      malformed.service.login('12345', 'correct-password', source).catch((error: Error) => error.message),
    ]);
    expect(new Set(messages).size).toBe(1);
    expect(malformed.passwords.verify).toHaveBeenCalled();
  });
});

describe('CustomerAuthService.login with an imported Laravel hash', () => {
  it('replaces the bcrypt hash with an Argon2id one after the password was proven right', async () => {
    const { service, customer, passwords } = setup({ customer: { id: 'c1', passwordHash: '$2y$10$legacyhash', status: 'ACTIVE' } });
    (passwords.verify as jest.Mock).mockResolvedValueOnce(true);
    await service.login('081234567890', 'correct-password', source);
    expect(customer.updateMany).toHaveBeenCalledWith({ where: { id: 'c1', passwordHash: '$2y$10$legacyhash' }, data: { passwordHash: 'new-hash' } });
  });

  it('leaves a current hash alone, and a wrong password never touches the hash', async () => {
    const current = setup({ customer: { id: 'c1', passwordHash: 'hash', status: 'ACTIVE' } });
    await current.service.login('081234567890', 'correct-password', source);
    expect(current.customer.updateMany).not.toHaveBeenCalled();
    const wrong = setup({ customer: { id: 'c1', passwordHash: '$2y$10$legacyhash', status: 'ACTIVE' } });
    await expect(wrong.service.login('081234567890', 'wrong-password', source)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(wrong.customer.updateMany).not.toHaveBeenCalled();
  });

  it('still signs in when the upgrade fails', async () => {
    const { service, customer, passwords } = setup({ customer: { id: 'c1', passwordHash: '$2y$10$legacyhash', status: 'ACTIVE' } });
    (passwords.verify as jest.Mock).mockResolvedValueOnce(true);
    customer.updateMany.mockRejectedValueOnce(new Error('db down'));
    await expect(service.login('081234567890', 'correct-password', source)).resolves.toMatchObject({ accessToken: 'access-token' });
  });
});

describe('CustomerAuthService.refresh', () => {
  const stored = (overrides: Record<string, unknown> = {}) => ({
    id: 'rt-old',
    customerId: 'c1',
    familyId: 'fam-1',
    revokedAt: null,
    expiresAt: future(),
    deviceId: null,
    deviceName: null,
    customer: { status: 'ACTIVE' },
    ...overrides,
  });

  it('rotates the token and links the new one', async () => {
    const { service, customerRefreshToken } = setup({ refreshToken: stored() });
    const session = await service.refresh('raw-token', source);
    expect(session.refreshToken).not.toBe('raw-token');
    expect(customerRefreshToken.update).toHaveBeenCalledWith({ where: { id: 'rt-old' }, data: { replacedBy: session.refreshTokenId } });
  });

  it('revokes the whole family when a used token is replayed', async () => {
    const { service, updates, audit } = setup({ refreshToken: stored({ revokedAt: past() }) });
    await expect(service.refresh('raw-token', source)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(updates[0]!.where).toEqual({ familyId: 'fam-1', revokedAt: null });
    expect(audit.record).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ event: 'CUSTOMER_REFRESH_REUSE_DETECTED' }));
  });

  it('rejects an unknown token, an expired token, a suspended customer and a missing token', async () => {
    await expect(setup().service.refresh('x', source)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    await expect(setup({ refreshToken: stored({ expiresAt: past() }) }).service.refresh('x', source)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    await expect(setup({ refreshToken: stored({ customer: { status: 'SUSPENDED' } }) }).service.refresh('x', source)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    await expect(setup().service.refresh(undefined, source)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  });

  it('lets only one of two parallel refreshes win', async () => {
    const { service } = setup({ refreshToken: stored(), consumed: 0 });
    await expect(service.refresh('raw-token', source)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  });
});

describe('CustomerAuthService.logout', () => {
  it('revokes the family, and does nothing for an unknown or missing token', async () => {
    const known = setup({ refreshToken: { id: 'rt', customerId: 'c1', familyId: 'fam-1' } });
    await known.service.logout('raw', source);
    expect(known.updates[0]!.where).toEqual({ familyId: 'fam-1', revokedAt: null });
    const unknown = setup();
    await unknown.service.logout('raw', source);
    await unknown.service.logout(undefined, source);
    expect(unknown.updates).toHaveLength(0);
  });
});
