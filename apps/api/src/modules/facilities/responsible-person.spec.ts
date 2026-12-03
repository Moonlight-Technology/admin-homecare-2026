import type { ConfigService } from '@nestjs/config';
import { CredentialCipher } from '../../common/crypto/credential-cipher';
import type { PrismaService } from '../../prisma/prisma.service';
import type { AuditService } from '../audit/audit.service';
import { ResponsiblePersonService } from './responsible-person.service';

const KEY = 'test-credential-key-at-least-32-characters-long';
const clinic = { actorId: 'owner-1', scope: 'FACILITY' as const };
const platform = { actorId: 'admin-1', scope: 'PLATFORM' as const };
const dto = { fullName: 'Dr. Budi', nik: '3273010101800001', nip: '198001012010011001', phone: '08123456789', birthDate: '1980-01-01', gender: 'MALE' as const };

function setup({ verificationStatus = 'DRAFT', stored = null as Record<string, unknown> | null } = {}) {
  const upserts: Array<{ create: Record<string, unknown>; update: Record<string, unknown> }> = [];
  const audits: unknown[] = [];
  const masked = (data: Record<string, unknown>) => ({ fullName: data.fullName, nikMasked: data.nikMasked, nipMasked: data.nipMasked, phone: data.phone, address: data.address, birthDate: data.birthDate, gender: data.gender, lastEducation: data.lastEducation, updatedAt: new Date() });
  const prisma: Record<string, unknown> = {
    facility: { findUnique: jest.fn(async () => (verificationStatus ? { verificationStatus } : null)) },
    facilityResponsiblePerson: {
      findUnique: jest.fn(async () => stored),
      upsert: jest.fn(async (args: { create: Record<string, unknown>; update: Record<string, unknown> }) => { upserts.push(args); return masked(args.update); }),
    },
  };
  prisma.$transaction = jest.fn(async (run: (tx: unknown) => unknown) => run(prisma));
  const audit = { record: jest.fn(async (_source: unknown, entry: unknown) => { audits.push(entry); }) } as unknown as AuditService;
  const config = { getOrThrow: () => KEY } as unknown as ConfigService;
  return { service: new ResponsiblePersonService(prisma as unknown as PrismaService, audit, config), upserts, audits };
}

describe('ResponsiblePersonService', () => {
  it('stores NIK/NIP encrypted and only returns and audits masked numbers', async () => {
    const { service, upserts, audits } = setup();
    const saved = await service.upsert('f1', dto, clinic, 'CLINIC');
    const data = upserts[0]!.update;
    expect(new CredentialCipher(KEY).decrypt(data.nikEncrypted as string)).toBe(dto.nik);
    expect(new CredentialCipher(KEY).decrypt(data.nipEncrypted as string)).toBe(dto.nip);
    expect(saved).toMatchObject({ nikMasked: '••••••••••••0001', birthDate: '1980-01-01', gender: 'MALE' });
    expect(JSON.stringify(saved)).not.toContain(dto.nik);
    expect(JSON.stringify(audits)).not.toContain(dto.nik);
    expect(JSON.stringify(audits)).not.toContain(dto.nip);
  });

  it('keeps NIP optional', async () => {
    const { service, upserts } = setup();
    await service.upsert('f1', { fullName: 'Dr. Budi', nik: dto.nik }, clinic, 'CLINIC');
    expect(upserts[0]!.update).toMatchObject({ nipEncrypted: null, nipMasked: null, birthDate: null });
  });

  it('locks the clinic out while under review and after verification, but not the platform', async () => {
    await expect(setup({ verificationStatus: 'UNDER_REVIEW' }).service.upsert('f1', dto, clinic, 'CLINIC')).rejects.toMatchObject({ code: 'FACILITY_LOCKED_FOR_REVIEW' });
    await expect(setup({ verificationStatus: 'SUBMITTED' }).service.upsert('f1', dto, clinic, 'CLINIC')).rejects.toMatchObject({ code: 'FACILITY_LOCKED_FOR_REVIEW' });
    await expect(setup({ verificationStatus: 'VERIFIED' }).service.upsert('f1', dto, clinic, 'CLINIC')).rejects.toMatchObject({ code: 'VERIFIED_FIELDS_LOCKED' });
    await expect(setup({ verificationStatus: 'VERIFIED' }).service.upsert('f1', dto, platform, 'PLATFORM')).resolves.toMatchObject({ fullName: 'Dr. Budi' });
    await expect(setup({ verificationStatus: 'REVISION_REQUIRED' }).service.upsert('f1', dto, clinic, 'CLINIC')).resolves.toBeTruthy();
  });

  it('reveals the full numbers to a reviewer and audits it', async () => {
    const cipher = new CredentialCipher(KEY);
    const { service, audits } = setup({ stored: { nikEncrypted: cipher.encrypt(dto.nik), nipEncrypted: null } });
    await expect(service.reveal('f1', platform)).resolves.toEqual({ nik: dto.nik, nip: null });
    expect(audits).toEqual([expect.objectContaining({ event: 'FACILITY_RESPONSIBLE_PERSON_REVEALED' })]);
  });

  it('answers 404 for an unknown facility or a missing record', async () => {
    await expect(setup({ verificationStatus: '' }).service.upsert('nope', dto, clinic, 'CLINIC')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(setup().service.reveal('f1', platform)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
