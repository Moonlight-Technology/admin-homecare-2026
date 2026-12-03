import type { AuthenticatedRequest, FacilityScope } from '../../common/access/auth-context';
import type { FacilitiesService } from '../facilities/facilities.service';
import type { FacilityMediaService } from '../facilities/facility-media.service';
import type { ResponsiblePersonService } from '../facilities/responsible-person.service';
import { PartnerFacilityController } from './partner-facility.controller';

const scope: FacilityScope = { facilityId: 'f1', membershipId: 'm1', roleCode: 'CLINIC_OWNER_ADMIN', permissions: new Set() };
const request = { auth: { userId: 'owner-1' }, header: () => undefined, ip: '127.0.0.1' } as unknown as AuthenticatedRequest;

function setup() {
  const facilities = {
    detail: jest.fn(async () => ({ id: 'f1', displayName: 'Klinik Sehat', acceptingBookings: true })),
    updateProfile: jest.fn(async () => ({})),
    setAcceptingBookings: jest.fn(async () => ({ acceptingBookings: false })),
  };
  const media = { list: jest.fn(async () => ({ maxPhotos: 8, items: [] })) };
  const responsiblePerson = { get: jest.fn(async () => ({ fullName: 'Dr. Budi', nikMasked: '••••0001' })), upsert: jest.fn() };
  const controller = new PartnerFacilityController(
    facilities as unknown as FacilitiesService,
    media as unknown as FacilityMediaService,
    responsiblePerson as unknown as ResponsiblePersonService,
  );
  return { controller, facilities, media, responsiblePerson };
}

describe('PartnerFacilityController', () => {
  it('returns the clinic, its media, and the masked responsible person in one call, for the caller’s own clinic', async () => {
    const { controller, facilities, media, responsiblePerson } = setup();
    await expect(controller.profile(scope)).resolves.toEqual({
      id: 'f1',
      displayName: 'Klinik Sehat',
      acceptingBookings: true,
      media: { maxPhotos: 8, items: [] },
      responsiblePerson: { fullName: 'Dr. Budi', nikMasked: '••••0001' },
    });
    for (const call of [facilities.detail, media.list, responsiblePerson.get]) expect(call).toHaveBeenCalledWith('f1');
  });

  it('updates with clinic rules and answers with the full partner profile', async () => {
    const { controller, facilities } = setup();
    const result = await controller.updateProfile(scope, { phone: '0215550999' }, request);
    expect(facilities.updateProfile).toHaveBeenCalledWith('f1', { phone: '0215550999' }, expect.objectContaining({ actorId: 'owner-1', scope: 'FACILITY' }), 'CLINIC');
    expect(result).toHaveProperty('media');
    expect(result).toHaveProperty('responsiblePerson');
  });

  it('opens and closes the caller’s own clinic', async () => {
    const { controller, facilities } = setup();
    await controller.availability(scope, { acceptingBookings: false }, request);
    expect(facilities.setAcceptingBookings).toHaveBeenCalledWith('f1', false, expect.objectContaining({ actorId: 'owner-1' }));
  });
});
