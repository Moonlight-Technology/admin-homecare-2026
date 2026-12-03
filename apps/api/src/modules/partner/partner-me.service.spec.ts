import type { AuthContext } from '../../common/access/auth-context';
import type { PrismaService } from '../../prisma/prisma.service';
import { PartnerMeService } from './partner-me.service';

const baseAuth: AuthContext = {
  userId: 'u1',
  email: 'owner@clinic.test',
  name: 'Owner',
  platformRoles: [],
  platformPermissions: new Set(),
  facilityMemberships: [],
  facility: null,
};
const clinicAuth: AuthContext = {
  ...baseAuth,
  facility: { facilityId: 'f1', membershipId: 'm1', roleCode: 'CLINIC_OWNER', permissions: new Set(['orders.read', 'clinic.profile.read']) },
};
const activeProvider = { id: 'prov-1', type: 'FACILITY', status: 'ACTIVE' };
const verifiedFacility = { id: 'f1', displayName: 'Klinik Sehat', verificationStatus: 'VERIFIED', operatingStatus: 'ACTIVE', statusReason: null, acceptingBookings: true, provider: activeProvider };

function setup({ facility = null as unknown, practitioner = null as unknown } = {}) {
  const prisma = {
    user: { findUnique: jest.fn(async () => ({ phone: '6281234567890', phoneVerifiedAt: new Date('2026-12-03T00:00:00Z') })) },
    facility: { findUnique: jest.fn(async () => facility) },
    practitioner: { findUnique: jest.fn(async () => practitioner) },
  };
  return { service: new PartnerMeService(prisma as unknown as PrismaService), prisma };
}

describe('PartnerMeService', () => {
  it('describes a clinic member with the clinic, their role, and sorted permissions', async () => {
    const { service, prisma } = setup({ facility: verifiedFacility });
    const me = await service.me(clinicAuth);
    expect(me).toMatchObject({
      accountType: 'FACILITY',
      user: { id: 'u1', email: 'owner@clinic.test', name: 'Owner', phone: '6281234567890', phoneVerifiedAt: expect.any(Date) },
      facility: { id: 'f1', displayName: 'Klinik Sehat', role: 'CLINIC_OWNER', permissions: ['clinic.profile.read', 'orders.read'] },
      practitioner: null,
      provider: activeProvider,
      canAcceptOrders: true,
    });
    expect(me.facility).not.toHaveProperty('provider');
    expect(prisma.practitioner.findUnique).not.toHaveBeenCalled();
  });

  it.each([
    ['under review', { verificationStatus: 'UNDER_REVIEW' }],
    ['suspended', { operatingStatus: 'SUSPENDED' }],
    ['with an inactive provider', { provider: { ...activeProvider, status: 'INACTIVE' } }],
    ['without a provider', { provider: null }],
  ])('lets a clinic %s sign in but not take orders', async (_label, patch) => {
    const { service } = setup({ facility: { ...verifiedFacility, ...patch } });
    const me = await service.me(clinicAuth);
    expect(me.accountType).toBe('FACILITY');
    expect(me.canAcceptOrders).toBe(false);
  });

  it('describes an independent practitioner', async () => {
    const practitioner = { id: 'p1', fullName: 'Ns. Rina', verificationStatus: 'VERIFIED', operatingStatus: 'ACTIVE', statusReason: null, provider: { id: 'prov-2', type: 'INDEPENDENT_PRACTITIONER', status: 'ACTIVE' } };
    const { service } = setup({ practitioner });
    const me = await service.me(baseAuth);
    expect(me).toMatchObject({ accountType: 'PRACTITIONER', facility: null, practitioner: { id: 'p1', fullName: 'Ns. Rina' }, provider: { type: 'INDEPENDENT_PRACTITIONER' }, canAcceptOrders: true });
  });

  it('cannot take orders as a practitioner who only works through clinics', async () => {
    const practitioner = { id: 'p1', fullName: 'Ns. Rina', verificationStatus: 'VERIFIED', operatingStatus: 'ACTIVE', statusReason: null, provider: null };
    const me = await setup({ practitioner }).service.me(baseAuth);
    expect(me.provider).toBeNull();
    expect(me.canAcceptOrders).toBe(false);
  });

  it('rejects accounts that are neither clinic members nor practitioners', async () => {
    await expect(setup().service.me(baseAuth)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});
