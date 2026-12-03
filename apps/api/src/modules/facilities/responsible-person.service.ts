import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Prisma } from '@prisma/client';
import { CredentialCipher, maskCredentialNumber } from '../../common/crypto/credential-cipher';
import { AppError } from '../../common/errors/app-error';
import { PrismaService, type Db } from '../../prisma/prisma.service';
import { AuditService, type AuditSource } from '../audit/audit.service';
import type { ResponsiblePersonDto } from './dto/facility.dto';
import { LOCKED_FOR_REVIEW } from './facilities.service';

/** NIK and NIP are never selected in plain form; the encrypted columns stay in the database. */
const maskedSelect = {
  fullName: true,
  nikMasked: true,
  nipMasked: true,
  phone: true,
  address: true,
  birthDate: true,
  gender: true,
  lastEducation: true,
  updatedAt: true,
} satisfies Prisma.FacilityResponsiblePersonSelect;

type MaskedRow = Prisma.FacilityResponsiblePersonGetPayload<{ select: typeof maskedSelect }>;

/** Date-only column as `YYYY-MM-DD`, the same shape the client sent. */
const present = ({ birthDate, ...row }: MaskedRow) => ({ ...row, birthDate: birthDate ? birthDate.toISOString().slice(0, 10) : null });

/**
 * The clinic's responsible person (penanggung jawab / CEO), collected at registration and checked during
 * verification. The clinic can only change it while the facility is not under review and not yet verified; after
 * that it was part of what the platform verified, so only the platform can change it (same rule as the legal identity).
 */
@Injectable()
export class ResponsiblePersonService {
  private readonly cipher: CredentialCipher;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    config: ConfigService,
  ) {
    this.cipher = new CredentialCipher(config.getOrThrow<string>('CREDENTIAL_ENCRYPTION_KEY'));
  }

  async get(facilityId: string) {
    const row = await this.prisma.facilityResponsiblePerson.findUnique({ where: { facilityId }, select: maskedSelect });
    return row ? present(row) : null;
  }

  async upsert(facilityId: string, dto: ResponsiblePersonDto, source: AuditSource, actor: 'CLINIC' | 'PLATFORM') {
    const facility = await this.prisma.facility.findUnique({ where: { id: facilityId }, select: { verificationStatus: true } });
    if (!facility) throw AppError.notFound();
    if (actor === 'CLINIC') {
      if (LOCKED_FOR_REVIEW.includes(facility.verificationStatus)) throw AppError.conflict('FACILITY_LOCKED_FOR_REVIEW', 'The responsible person cannot be changed while the verification is being reviewed.');
      if (facility.verificationStatus === 'VERIFIED') throw AppError.unprocessable('VERIFIED_FIELDS_LOCKED', 'The verified responsible person can only be changed by the platform.');
    }
    return this.prisma.$transaction((tx) => this.save(tx, facilityId, dto, source));
  }

  /** Writes inside the caller's transaction (e.g. registration); access rules are the caller's job. */
  async save(tx: Db, facilityId: string, dto: ResponsiblePersonDto, source: AuditSource) {
    const nik = dto.nik.replace(/\s+/g, '');
    const nip = dto.nip?.replace(/\s+/g, '') || null;
    const data = {
      fullName: dto.fullName,
      nikEncrypted: this.cipher.encrypt(nik),
      nikMasked: maskCredentialNumber(nik),
      nipEncrypted: nip ? this.cipher.encrypt(nip) : null,
      nipMasked: nip ? maskCredentialNumber(nip) : null,
      phone: dto.phone ?? null,
      address: dto.address ?? null,
      birthDate: dto.birthDate ? new Date(`${dto.birthDate}T00:00:00.000Z`) : null,
      gender: dto.gender ?? null,
      lastEducation: dto.lastEducation ?? null,
    };
    const before = await tx.facilityResponsiblePerson.findUnique({ where: { facilityId }, select: maskedSelect });
    const row = await tx.facilityResponsiblePerson.upsert({ where: { facilityId }, create: { facilityId, ...data }, update: data, select: maskedSelect });
    // Only masked numbers reach the audit trail.
    await this.audit.record(source, { event: 'FACILITY_RESPONSIBLE_PERSON_SAVED', entityType: 'Facility', entityId: facilityId, facilityId, before: before ? present(before) : null, after: present(row) }, tx);
    return present(row);
  }

  /** Full NIK/NIP for a reviewer checking them against the ID card; each reveal is audited. */
  async reveal(facilityId: string, source: AuditSource) {
    const row = await this.prisma.facilityResponsiblePerson.findUnique({ where: { facilityId }, select: { nikEncrypted: true, nipEncrypted: true } });
    if (!row) throw AppError.notFound();
    await this.audit.record(source, { event: 'FACILITY_RESPONSIBLE_PERSON_REVEALED', entityType: 'Facility', entityId: facilityId, facilityId });
    return { nik: this.cipher.decrypt(row.nikEncrypted), nip: row.nipEncrypted ? this.cipher.decrypt(row.nipEncrypted) : null };
  }
}
