import type { AuthenticatedRequest } from '../../common/access/auth-context';
import type { AuthService } from '../auth/auth.service';
import type { FacilitiesService } from '../facilities/facilities.service';
import type { ResponsiblePersonService } from '../facilities/responsible-person.service';
import type { PartnerFacilityRegistrationDto } from './dto/partner.dto';
import { PartnerRegistrationController } from './partner-registration.controller';

const request = { header: () => 'PartnerApp/1.0', ip: '10.0.0.1' } as unknown as AuthenticatedRequest;
const body: PartnerFacilityRegistrationDto = {
  owner: { name: 'Owner', email: 'owner@klinik.test', password: 'very-strong-password' },
  facility: { displayName: 'Klinik Sehat', legalName: 'PT Sehat', facilityTypeId: 'type-1', capabilityIds: ['cap-1'], phone: '0215550123', addressLine: 'Jl. Melati 10' },
  responsiblePerson: { fullName: 'Dr. Budi', nik: '3273010101800001' },
  deviceId: 'install-1',
  deviceName: 'Pixel 8',
};

function setup({ saveFails = false } = {}) {
  const tx = { marker: 'tx' };
  const facilities = {
    // Runs the hook inside the "transaction" like the real service; a failing hook fails the whole registration.
    register: jest.fn(async (_dto: unknown, _source: unknown, hook?: (db: unknown, created: { userId: string; facilityId: string }) => Promise<void>) => {
      await hook?.(tx, { userId: 'u1', facilityId: 'f1' });
      return { facilityId: 'f1', userId: 'u1' };
    }),
  };
  const responsiblePerson = { save: jest.fn(async () => { if (saveFails) throw new Error('boom'); return {}; }) };
  const auth = { startSession: jest.fn(async () => ({ accessToken: 'access', expiresIn: 900, refreshToken: 'refresh', refreshTokenId: 'rt1', refreshMaxAgeMs: 30 * 86_400_000 })) };
  const controller = new PartnerRegistrationController(facilities as unknown as FacilitiesService, responsiblePerson as unknown as ResponsiblePersonService, auth as unknown as AuthService);
  return { controller, facilities, responsiblePerson, auth, tx };
}

describe('PartnerRegistrationController', () => {
  it('registers the clinic, saves the responsible person in the same transaction, and signs the app in', async () => {
    const { controller, facilities, responsiblePerson, auth, tx } = setup();
    const result = await controller.facility(body, request);
    expect(facilities.register).toHaveBeenCalledWith({ owner: body.owner, facility: body.facility }, expect.objectContaining({ scope: 'PUBLIC' }), expect.any(Function));
    expect(responsiblePerson.save).toHaveBeenCalledWith(tx, 'f1', body.responsiblePerson, expect.objectContaining({ actorId: 'u1' }));
    expect(auth.startSession).toHaveBeenCalledWith('u1', expect.objectContaining({ actorId: 'u1' }), 'MOBILE', { deviceId: 'install-1', deviceName: 'Pixel 8' });
    expect(result).toEqual({ facilityId: 'f1', accessToken: 'access', expiresIn: 900, refreshToken: 'refresh', refreshExpiresIn: 30 * 86_400 });
  });

  it('does not sign in when the registration fails', async () => {
    const { controller, auth } = setup({ saveFails: true });
    await expect(controller.facility(body, request)).rejects.toThrow('boom');
    expect(auth.startSession).not.toHaveBeenCalled();
  });
});
