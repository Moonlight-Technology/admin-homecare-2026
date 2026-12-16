/** One repeatable demo clinic with a practitioner, a published service, and bookable hours. */
import { PrismaClient } from '@prisma/client';
import * as argon2 from 'argon2';
import { CredentialCipher, maskCredentialNumber } from '../src/common/crypto/credential-cipher';

const prisma = new PrismaClient();
const facilityEmail = 'klinik-demo@nakes.invalid';
const practitionerEmail = 'dr-rina-demo@nakes.invalid';
const credentialNumber = 'STR-DEMO-NAKES-0001';
const customerPhone = '6281299999901';

async function main() {
  if (process.env.DEMO_SEED !== '1' || process.env.NODE_ENV === 'production') {
    throw new Error('Demo seed requires DEMO_SEED=1 and a non-production environment.');
  }
  const adminEmail = process.env.SEED_SUPER_ADMIN_EMAIL?.trim().toLowerCase();
  const secret = process.env.CREDENTIAL_ENCRYPTION_KEY;
  if (!adminEmail || !secret) throw new Error('Set SEED_SUPER_ADMIN_EMAIL and CREDENTIAL_ENCRYPTION_KEY first.');
  const cipher = new CredentialCipher(secret);

  const result = await prisma.$transaction(async (tx) => {
    const owner = await tx.user.findUnique({ where: { email: adminEmail } });
    const ownerRole = await tx.role.findUnique({ where: { code: 'CLINIC_OWNER_ADMIN' } });
    const facilityType = await tx.facilityType.findUnique({ where: { code: 'KLINIK' } });
    const clinicClass = await tx.clinicClass.findUnique({ where: { code: 'PRATAMA' } });
    const practitionerType = await tx.practitionerType.findUnique({ where: { code: 'DOKTER' } });
    const masterService = await tx.masterService.findUnique({ where: { code: 'LAB_GULA_DARAH' } });
    if (!owner || !ownerRole || !facilityType || !clinicClass || !practitionerType || !masterService) {
      throw new Error('Master data or admin user is missing. Run prisma:seed first.');
    }

    const existingFacilities = await tx.facility.findMany({ where: { email: facilityEmail }, select: { id: true } });
    if (existingFacilities.length > 1) throw new Error('Multiple demo clinics found; resolve duplicates before seeding.');
    const facility = existingFacilities[0]
      ? await tx.facility.update({ where: { id: existingFacilities[0].id }, data: { verificationStatus: 'VERIFIED', operatingStatus: 'ACTIVE', acceptingBookings: true, verifiedAt: new Date() } })
      : await tx.facility.create({ data: {
          displayName: 'Klinik Demo Nakes Homecare', legalName: 'Klinik Demo Nakes Homecare (Data Uji)',
          facilityTypeId: facilityType.id, clinicClassId: clinicClass.id, email: facilityEmail,
          addressLine: 'Jl. Contoh No. 1, Jakarta Pusat (data uji)', regionCode: '31.71', postalCode: '10110',
          latitude: -6.175392, longitude: 106.827153, timezone: 'Asia/Jakarta',
          verificationStatus: 'VERIFIED', operatingStatus: 'ACTIVE', acceptingBookings: true,
          verifiedAt: new Date(), registeredVia: 'ADMIN', createdById: owner.id,
        } });

    const provider = await tx.provider.upsert({
      where: { facilityId: facility.id },
      update: { status: 'ACTIVE' },
      create: { type: 'FACILITY', facilityId: facility.id, status: 'ACTIVE' },
    });
    const membership = await tx.membership.findFirst({ where: { userId: owner.id, facilityId: facility.id, roleId: ownerRole.id } });
    if (membership) await tx.membership.update({ where: { id: membership.id }, data: { active: true } });
    else await tx.membership.create({ data: { userId: owner.id, facilityId: facility.id, scopeType: 'FACILITY', roleId: ownerRole.id } });

    const existingPractitioners = await tx.practitioner.findMany({ where: { email: practitionerEmail }, select: { id: true } });
    if (existingPractitioners.length > 1) throw new Error('Multiple demo practitioners found; resolve duplicates before seeding.');
    const practitioner = existingPractitioners[0]
      ? await tx.practitioner.update({ where: { id: existingPractitioners[0].id }, data: { verificationStatus: 'VERIFIED', operatingStatus: 'ACTIVE', verifiedAt: new Date() } })
      : await tx.practitioner.create({ data: {
          fullName: 'dr. Rina Demo', practitionerTypeId: practitionerType.id, email: practitionerEmail,
          verificationStatus: 'VERIFIED', operatingStatus: 'ACTIVE', verifiedAt: new Date(),
          registeredVia: 'ADMIN', createdById: owner.id,
        } });

    const numberHash = cipher.hash(credentialNumber);
    const credential = await tx.practitionerCredential.findUnique({ where: { credentialType_numberHash: { credentialType: 'STR', numberHash } } });
    if (credential && credential.practitionerId !== practitioner.id) throw new Error('Demo STR belongs to another practitioner.');
    if (!credential) await tx.practitionerCredential.create({ data: {
      practitionerId: practitioner.id, credentialType: 'STR', numberEncrypted: cipher.encrypt(credentialNumber),
      numberMasked: maskCredentialNumber(credentialNumber), numberHash, issuingAuthority: 'DATA UJI',
      validUntil: new Date('2099-12-31T00:00:00.000Z'), reviewStatus: 'ACCEPTED',
    } });

    const affiliation = await tx.practitionerAffiliation.findFirst({ where: { facilityId: facility.id, practitionerId: practitioner.id, status: { not: 'ENDED' } } });
    if (affiliation) await tx.practitionerAffiliation.update({ where: { id: affiliation.id }, data: { status: 'ACTIVE', reviewedById: owner.id, reviewedAt: new Date() } });
    else await tx.practitionerAffiliation.create({ data: {
      facilityId: facility.id, practitionerId: practitioner.id, status: 'ACTIVE',
      proposedById: owner.id, reviewedById: owner.id, reviewedAt: new Date(), note: 'Data uji pemesanan',
    } });

    const existingOfferings = await tx.serviceOffering.findMany({ where: { providerId: provider.id, masterServiceId: masterService.id, name: 'Cek Gula Darah (Demo)' }, select: { id: true } });
    if (existingOfferings.length > 1) throw new Error('Multiple demo offerings found; resolve duplicates before seeding.');
    const offering = existingOfferings[0]
      ? await tx.serviceOffering.update({ where: { id: existingOfferings[0].id }, data: { status: 'PUBLISHED', publishedAt: new Date() } })
      : await tx.serviceOffering.create({ data: {
          providerId: provider.id, masterServiceId: masterService.id, name: 'Cek Gula Darah (Demo)',
          description: 'Layanan contoh untuk uji pemesanan.', basePrice: 75000, durationMinutes: 30,
          status: 'PUBLISHED', publishedAt: new Date(),
        } });
    for (const mode of ['ON_SITE', 'HOMECARE'] as const) {
      await tx.offeringMode.upsert({
        where: { offeringId_mode: { offeringId: offering.id, mode } },
        update: { enabled: true, visitFee: mode === 'HOMECARE' ? 25000 : null },
        create: { offeringId: offering.id, mode, enabled: true, visitFee: mode === 'HOMECARE' ? 25000 : null },
      });
      for (let dayOfWeek = 0; dayOfWeek < 7; dayOfWeek += 1) {
        const existing = await tx.facilitySchedule.findFirst({ where: { facilityId: facility.id, mode, dayOfWeek, startTime: '08:00' } });
        if (existing) await tx.facilitySchedule.update({ where: { id: existing.id }, data: { endTime: '17:00', slotMinutes: 60, capacityPerSlot: 2, active: true } });
        else await tx.facilitySchedule.create({ data: { facilityId: facility.id, mode, dayOfWeek, startTime: '08:00', endTime: '17:00', slotMinutes: 60, capacityPerSlot: 2 } });
      }
    }
    const customerPassword = process.env.DEMO_CUSTOMER_PASSWORD;
    if (customerPassword) {
      if (customerPassword.length < 12) throw new Error('DEMO_CUSTOMER_PASSWORD must be at least 12 characters.');
      const existingCustomer = await tx.customer.findUnique({ where: { phone: customerPhone } });
      if (existingCustomer && existingCustomer.email !== 'customer-demo@nakes.invalid') throw new Error('Demo phone belongs to another customer.');
      if (!existingCustomer) {
        const village = await tx.region.findFirst({ where: { level: 4, code: { startsWith: '31.71.' } }, orderBy: { code: 'asc' } });
        if (!village) throw new Error('Jakarta region data is missing. Run prisma:seed first.');
        await tx.customer.create({ data: {
          phone: customerPhone, phoneVerifiedAt: new Date(), email: 'customer-demo@nakes.invalid',
          passwordHash: await argon2.hash(customerPassword, { type: argon2.argon2id }), name: 'Pelanggan Demo',
          birthDate: new Date('1995-01-01T00:00:00.000Z'), address: 'Jl. Contoh No. 1, Jakarta Pusat (data uji)',
          regionCode: village.code, postalCode: '10110', status: 'ACTIVE',
        } });
      }
    }
    return { facilityId: facility.id, practitionerId: practitioner.id, offeringId: offering.id, ownerEmail: owner.email, customerPhone: customerPassword ? customerPhone : undefined };
  }, { maxWait: 30_000, timeout: 120_000 });
  console.log(JSON.stringify(result, null, 2));
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => prisma.$disconnect());
