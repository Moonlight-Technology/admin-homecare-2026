/**
 * Partner mobile API (auth, registration, profile, availability, OTP, homecare visit steps) over real HTTP + PostgreSQL.
 * Called ONLY by the isolated-schema runner (practitioner-documents.mjs), never standalone:
 * SMOKE_ALLOW_ISOLATED_SCHEMA=1 SMOKE_ONLY_PARTNER=1 node --env-file=.env test/smoke/practitioner-documents.mjs
 */
import { randomBytes, randomUUID } from 'node:crypto';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=', 'base64');

export async function partnerApi({ database: db, a, b, admin, password, facilityTypeId, capabilityId, expect, call, check }) {
  const nik = '3174010101800001';
  const registration = (label) => ({
    owner: { name: `Partner ${label}`, email: `partner-${label}@isolated.test`, password },
    facility: { displayName: `Partner Clinic ${label}`, legalName: `PT Partner ${label}`, facilityTypeId, capabilityIds: [capabilityId], phone: '0215550124', addressLine: 'Jl. Partner Test 20' },
    responsiblePerson: { fullName: 'Dr. Penanggung Jawab', nik, phone: '081234567890' },
    deviceId: `device-${label}`, deviceName: 'Smoke phone',
  });

  // Registration: account + clinic + responsible person in one commit, signed in straight away.
  const input = registration('c');
  await expect('POST', '/partner/register/facility', null, { ...input, responsiblePerson: { ...input.responsiblePerson, nik: '123' } }, 422, 'registration rejects a short NIK');
  check('failed registration created nothing', await db.user.count({ where: { email: input.owner.email } }) === 0);
  const registered = await expect('POST', '/partner/register/facility', null, input, 201, 'partner registers a clinic from the app');
  check('registration returns a mobile session and the clinic id', !!registered.accessToken && registered.refreshToken?.length >= 20 && !!registered.facilityId);
  await expect('POST', '/partner/register/facility', null, input, 409, 'same email cannot register twice');
  const facility = await db.facility.findUniqueOrThrow({ where: { id: registered.facilityId } });
  check('new clinic is a DRAFT that cannot accept orders yet', facility.verificationStatus === 'DRAFT');
  const draftMe = await expect('GET', '/partner/me', registered.accessToken, undefined, 200, 'me before verification');
  check('draft clinic cannot accept orders', draftMe.accountType === 'FACILITY' && draftMe.canAcceptOrders === false && draftMe.facility.id === registered.facilityId);
  check('mobile session is stored for the device', await db.refreshToken.count({ where: { client: 'MOBILE', deviceId: 'device-c' } }) >= 1);

  // Responsible person: masked on reads, never stored as the raw NIK.
  const pic = await expect('GET', '/partner/facility/responsible-person', registered.accessToken, undefined, 200, 'read responsible person');
  check('NIK is masked in the response', !JSON.stringify(pic).includes(nik));
  const rawRows = await db.facilityResponsiblePerson.findMany();
  check('NIK is not stored in plain text', rawRows.length >= 1 && !JSON.stringify(rawRows).includes(nik));
  await expect('PUT', '/partner/facility/responsible-person', registered.accessToken, { fullName: 'Dr. Baru', nik, phone: '081234567891' }, 200, 'draft clinic can change its responsible person');
  await expect('GET', '/partner/facility/responsible-person', null, undefined, 401, 'anonymous cannot read the responsible person');

  // Fixture eligibility only, in the isolated schema (a real reviewer approval is covered by the other scenarios).
  await db.facility.update({ where: { id: registered.facilityId }, data: { verificationStatus: 'VERIFIED', operatingStatus: 'ACTIVE' } });
  await db.provider.updateMany({ where: { facilityId: registered.facilityId }, data: { status: 'ACTIVE' } });
  await expect('PUT', '/partner/facility/responsible-person', registered.accessToken, { fullName: 'Dr. Lain', nik, phone: '081234567891' }, 422, 'verified clinic locks its responsible person');

  // Sessions: login, single-use refresh with reuse detection, logout.
  await expect('POST', '/partner/auth/login', null, { email: 'admin@isolated.test', password }, 403, 'platform admin cannot use the partner app');
  await expect('POST', '/partner/auth/login', null, { email: input.owner.email, password: 'wrong-password-123' }, 401, 'wrong password rejected');
  const session = await expect('POST', '/partner/auth/login', null, { email: input.owner.email, password, deviceId: 'device-c2', deviceName: 'Smoke phone 2' }, 200, 'partner login');
  const me = await expect('GET', '/partner/me', session.accessToken, undefined, 200, 'me after verification');
  check('verified, active clinic can accept orders', me.canAcceptOrders === true && me.facility.role === 'CLINIC_OWNER_ADMIN' && me.facility.permissions.includes('order:progress'));
  const refreshed = await expect('POST', '/partner/auth/refresh', null, { refreshToken: session.refreshToken }, 200, 'refresh rotates the session');
  check('refresh issues a different token pair', refreshed.refreshToken !== session.refreshToken && !!refreshed.accessToken);
  await expect('POST', '/partner/auth/refresh', null, { refreshToken: session.refreshToken }, 401, 'replayed refresh token rejected');
  await expect('POST', '/partner/auth/refresh', null, { refreshToken: refreshed.refreshToken }, 401, 'reuse signs the whole device out');
  const second = await expect('POST', '/partner/auth/login', null, { email: input.owner.email, password, deviceId: 'device-c3' }, 200, 'login again after reuse');
  await expect('POST', '/partner/auth/logout', null, { refreshToken: second.refreshToken }, 204, 'logout revokes the session');
  await expect('POST', '/partner/auth/refresh', null, { refreshToken: second.refreshToken }, 401, 'refresh after logout rejected');
  await expect('POST', '/partner/auth/logout', null, { refreshToken: 'x'.repeat(30) }, 204, 'logout with an unknown token still answers 204');
  const token = (await expect('POST', '/partner/auth/login', null, { email: input.owner.email, password, deviceId: 'device-c4' }, 200, 'fresh partner session')).accessToken;

  // Profile and opening hours switch.
  const profile = await expect('GET', '/partner/facility/profile', token, undefined, 200, 'partner profile');
  check('profile bundles clinic, media and responsible person', profile.id === registered.facilityId && Array.isArray(profile.media?.items) && profile.responsiblePerson?.fullName === 'Dr. Baru');
  await expect('PATCH', '/partner/facility/profile', token, { phone: '0215550999' }, 200, 'patch phone');
  check('patch persisted', (await db.facility.findUniqueOrThrow({ where: { id: registered.facilityId } })).phone === '0215550999');
  await expect('GET', '/partner/facility/profile', null, undefined, 401, 'anonymous cannot read profile');
  await expect('GET', '/partner/facility/profile', admin, undefined, 403, 'platform admin has no clinic profile');
  const closed = await expect('PUT', '/partner/availability', token, { acceptingBookings: false }, 200, 'close the clinic for bookings');
  check('closing is stored with a timestamp', closed.acceptingBookings === false && (await db.facility.findUniqueOrThrow({ where: { id: registered.facilityId } })).acceptingBookingsChangedAt !== null);
  await expect('PUT', '/partner/availability', token, { acceptingBookings: 'no' }, 422, 'availability must be boolean');
  await expect('PUT', '/partner/availability', token, { acceptingBookings: true }, 200, 'reopen');
  check('availability changes are audited', await db.auditLog.count({ where: { facilityId: registered.facilityId, event: { in: ['FACILITY_BOOKINGS_CLOSED', 'FACILITY_BOOKINGS_OPENED'] } } }) === 2);

  // OTP: dev echo is enabled only for this disposable API.
  await expect('POST', '/partner/auth/otp/send', null, { phone: '081234567890', purpose: 'PHONE_VERIFICATION' }, 401, 'otp send needs a session');
  await expect('POST', '/partner/auth/otp/send', token, { phone: '12', purpose: 'PHONE_VERIFICATION' }, 422, 'invalid phone rejected');
  const sent = await expect('POST', '/partner/auth/otp/send', token, { phone: '081234567890', purpose: 'PHONE_VERIFICATION' }, 200, 'otp sent');
  check('otp response has a challenge, masked phone and dev code', !!sent.challengeId && /^\d{6}$/.test(sent.devCode) && !sent.phone.includes('1234567'));
  check('code is hashed in the database', (await db.otpChallenge.findUniqueOrThrow({ where: { id: sent.challengeId } })).codeHash !== sent.devCode);
  check('sms request is queued, not delivered', await db.notificationOutbox.count({ where: { entityId: sent.challengeId } }) === 1);
  await expect('POST', '/partner/auth/otp/send', token, { phone: '081234567890', purpose: 'PHONE_VERIFICATION' }, 429, 'resend inside the cooldown is refused');
  const wrong = sent.devCode === '000000' ? '111111' : '000000';
  const miss = await call('POST', '/partner/auth/otp/verify', token, { challengeId: sent.challengeId, code: wrong });
  check('wrong code answers OTP_INVALID with remaining attempts', miss.status === 422 && miss.json?.code === 'OTP_INVALID' && miss.json?.details?.remainingAttempts === 4);
  await expect('POST', '/partner/auth/otp/verify', token, { challengeId: sent.challengeId, code: 'abc' }, 422, 'non-numeric code rejected');
  await expect('POST', '/partner/auth/otp/verify', b.token, { challengeId: sent.challengeId, code: sent.devCode }, 422, "another user's code cannot verify this challenge");
  await expect('POST', '/partner/auth/otp/verify', token, { challengeId: sent.challengeId, code: sent.devCode }, 200, 'correct code verifies');
  const verified = await db.user.findUniqueOrThrow({ where: { email: input.owner.email } });
  check('phone and verification time are stored on the account', !!verified.phone && verified.phoneVerifiedAt !== null);
  await expect('POST', '/partner/auth/otp/verify', token, { challengeId: sent.challengeId, code: sent.devCode }, 422, 'a used code cannot be replayed');

  // Homecare visit: depart -> location -> arrival photo -> arrive, on clinic A (owner A token from the runner).
  const provider = await db.provider.findFirstOrThrow({ where: { facilityId: a.id } });
  const category = await db.serviceCategory.create({ data: { slug: 'partner-visit', name: 'Partner visit' } });
  const service = await db.masterService.create({ data: { categoryId: category.id, code: 'PARTNER_VISIT', name: 'Partner visit' } });
  const offering = await db.serviceOffering.create({ data: { providerId: provider.id, masterServiceId: service.id, name: 'Kunjungan rumah', basePrice: '75000', durationMinutes: 45, status: 'PUBLISHED', modes: { create: { mode: 'HOMECARE', enabled: true } } } });
  const make = (extra = {}) => db.order.create({ data: {
    code: `PV-${randomUUID()}`, customerId: randomUUID(), patientId: randomUUID(), providerId: provider.id, facilityId: a.id,
    mode: 'HOMECARE', scheduledAt: new Date(Date.now() + 86400000), patientSnapshot: { name: 'Pasien Uji' }, itemSubtotal: '75000', grandTotal: '75000',
    status: 'CONFIRMED', assignmentStatus: 'UNASSIGNED', ...extra,
    items: { create: { offeringId: offering.id, masterServiceId: service.id, nameSnapshot: 'Kunjungan rumah', priceSnapshot: '75000', durationMinutes: 45, modeSnapshot: 'HOMECARE' } },
  } });
  const visit = await make();
  const path = (id, action) => `/partner/orders/${id}/${action}`;
  await expect('POST', path(visit.id, 'depart'), null, undefined, 401, 'anonymous cannot depart');
  await expect('POST', path(visit.id, 'depart'), b.token, undefined, 404, 'another clinic cannot depart');
  await expect('POST', path(visit.id, 'depart'), a.token, undefined, 422, 'unassigned order cannot depart');
  check('rejected departure changed nothing', (await db.order.findUniqueOrThrow({ where: { id: visit.id } })).visitStage === 'NONE');
  await db.order.update({ where: { id: visit.id }, data: { assignmentStatus: 'ASSIGNED' } });
  await expect('POST', path(visit.id, 'location'), a.token, { latitude: -6.2, longitude: 106.8 }, 409, 'location before departing is refused');
  await expect('POST', path(visit.id, 'arrival/upload-init'), a.token, { fileName: 'tiba.png', mimeType: 'image/png', sizeBytes: PNG.length }, 409, 'arrival photo before departing is refused');
  const race = await Promise.all([0, 1].map(() => call('POST', path(visit.id, 'depart'), a.token)));
  check('concurrent departures commit exactly once', race.map((r) => r.status).sort().join() === '200,409');
  const departed = await db.order.findUniqueOrThrow({ where: { id: visit.id } });
  check('departing starts the order and records the stage', departed.status === 'IN_PROGRESS' && departed.visitStage === 'EN_ROUTE' && departed.departedAt !== null);
  check('one departure audit and stage event', await db.auditLog.count({ where: { entityId: visit.id, event: 'ORDER_VISIT_DEPARTED' } }) === 1 && await db.notificationOutbox.count({ where: { entityId: visit.id, eventType: 'ORDER_VISIT_STAGE_CHANGED' } }) === 1);
  await expect('POST', path(visit.id, 'location'), a.token, { latitude: 91, longitude: 106.8 }, 422, 'latitude out of range rejected');
  await expect('POST', path(visit.id, 'location'), a.token, { latitude: -6.2, longitude: 106.8 }, 200, 'location accepted while on the way');
  await expect('POST', path(visit.id, 'location'), b.token, { latitude: -6.2, longitude: 106.8 }, 404, 'another clinic cannot send a location');
  const moved = await db.order.findUniqueOrThrow({ where: { id: visit.id } });
  check('only the latest position is kept', Number(moved.lastLatitude) === -6.2 && Number(moved.lastLongitude) === 106.8);
  const enRoute = await expect('GET', '/clinic/orders?visitStage=EN_ROUTE', a.token, undefined, 200, 'order list filters by visit stage');
  check('list returns the on-the-way order with its stage', enRoute.items.some((item) => item.id === visit.id && item.visitStage === 'EN_ROUTE'));
  const several = await expect('GET', '/clinic/orders?statusIn=CONFIRMED,IN_PROGRESS', a.token, undefined, 200, 'order list filters by several statuses');
  check('statusIn keeps only the requested statuses', several.items.length >= 1 && several.items.every((item) => ['CONFIRMED', 'IN_PROGRESS'].includes(item.status)));
  await expect('GET', '/clinic/orders?statusIn=BOGUS', a.token, undefined, 422, 'unknown status rejected');
  await expect('POST', path(visit.id, 'arrive'), a.token, { documentId: randomUUID() }, 404, 'arriving with an unknown photo is refused');
  await expect('POST', path(visit.id, 'arrival/upload-init'), a.token, { fileName: 'tiba.pdf', mimeType: 'application/pdf', sizeBytes: 100 }, 422, 'PDF arrival proof rejected');
  await expect('POST', path(visit.id, 'arrival/upload-init'), a.token, { fileName: 'tiba.png', mimeType: 'image/png', sizeBytes: 5 * 1024 * 1024 + 1 }, 422, 'photo over 5 MB rejected');
  const init = await expect('POST', path(visit.id, 'arrival/upload-init'), a.token, { fileName: 'tiba.png', mimeType: 'image/png', sizeBytes: PNG.length }, 201, 'arrival photo upload started');
  await expect('POST', path(visit.id, 'arrive'), a.token, { documentId: init.document.id }, 422, 'arriving before the bytes are uploaded is refused');
  check('still on the way after the failed arrival', (await db.order.findUniqueOrThrow({ where: { id: visit.id } })).visitStage === 'EN_ROUTE');
  const put = await fetch(init.upload.url, { method: 'PUT', headers: init.upload.headers, body: PNG, signal: AbortSignal.timeout(45_000) });
  await put.arrayBuffer();
  check(`photo bytes accepted (HTTP ${put.status})`, put.status === 204);
  await expect('POST', path(visit.id, 'arrive'), b.token, { documentId: init.document.id }, 404, 'another clinic cannot attach the photo');
  const arrived = await expect('POST', path(visit.id, 'arrive'), a.token, { documentId: init.document.id, latitude: -6.2001, longitude: 106.8001 }, 200, 'arrive with photo and coordinates');
  check('response shows the arrived stage', arrived.visitStage === 'ARRIVED');
  const done = await db.order.findUniqueOrThrow({ where: { id: visit.id } });
  check('arrival stored photo, time and coordinates', done.arrivalPhotoDocumentId === init.document.id && done.arrivedAt !== null && Number(done.arrivalLatitude) === -6.2001);
  await expect('POST', path(visit.id, 'arrive'), a.token, { documentId: init.document.id }, 409, 'arriving twice is refused');
  await expect('POST', path(visit.id, 'location'), a.token, { latitude: -6.2, longitude: 106.8 }, 409, 'no location pings after arriving');
  await expect('POST', path(visit.id, 'depart'), a.token, undefined, 409, 'cannot depart again after arriving');
  check('arrival audit written once', await db.auditLog.count({ where: { entityId: visit.id, event: 'ORDER_VISIT_ARRIVED' } }) === 1);

  const onSite = await make({ mode: 'ON_SITE', assignmentStatus: 'ASSIGNED' });
  await expect('POST', path(onSite.id, 'depart'), a.token, undefined, 422, 'on-site orders have no journey');
}
