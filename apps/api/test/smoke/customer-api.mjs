/**
 * Customer app API (register, phone login, SMS check, refresh sessions, profile, regions, token isolation) over real
 * HTTP + PostgreSQL. Called ONLY by the isolated-schema runner (practitioner-documents.mjs), never standalone:
 * SMOKE_ALLOW_ISOLATED_SCHEMA=1 SMOKE_ONLY_CUSTOMER=1 node --env-file=.env test/smoke/practitioner-documents.mjs
 *
 * Login, register and OTP sends are rate limited (5 per minute) and a new SMS code needs a 60 s gap, so the scenario
 * runs in two phases with one pause between them.
 */
import { randomInt } from 'node:crypto';

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const digits = (count) => Array.from({ length: count }, () => randomInt(0, 10)).join('');

export async function customerApi({ database: db, a, admin, password, expect, call, check }) {
  const phone = `0812${digits(8)}`; // typed the way a customer types it
  const normalised = `62${phone.slice(1)}`;
  const otherPhone = `0813${digits(8)}`;
  const otherNormalised = `62${otherPhone.slice(1)}`;
  const email = `customer-${digits(6)}@isolated.test`;

  // Region fixtures: the isolated schema is migrated but not seeded.
  const provinces = [['91', 'PROVINSI UJI', 1, null], ['91.01', 'KOTA UJI', 2, '91'], ['91.01.01', 'KECAMATAN UJI', 3, '91.01'], ['91.01.01.1001', 'DESA UJI SATU', 4, '91.01.01'], ['91.01.01.1002', 'DESA UJI DUA', 4, '91.01.01']];
  for (const [code, name, level, parentCode] of provinces) await db.region.upsert({ where: { code }, update: {}, create: { code, name, level, parentCode } });

  // Public regions.
  const level1 = await expect('GET', '/public/regions?level=1&search=UJI', null, undefined, 200, 'regions are public');
  check('province lookup returns code, name, level and parent only', level1.items.some((r) => r.code === '91' && r.level === 1 && r.parentCode === null) && Object.keys(level1.items[0]).sort().join() === 'code,level,name,parentCode');
  const villages = await expect('GET', '/public/regions?level=4&parentCode=91.01.01', null, undefined, 200, 'villages of one district');
  check('villages are filtered by parent and ordered by name', villages.items.map((r) => r.code).join() === '91.01.01.1002,91.01.01.1001' && villages.total === 2);
  await expect('GET', '/public/regions?level=9', null, undefined, 422, 'unknown level rejected');

  // Registration.
  const body = { name: 'Customer Uji', email, password: 'correct-password-1', phoneNumber: phone, birthDate: '1990-05-17', placeOfBirth: 'Bandung', address: 'Jl. Uji No. 1', regionCode: '91.01.01.1001', postalCode: '40111', deviceId: 'cust-device-1', deviceName: 'Smoke phone' };
  await expect('POST', '/customer/auth/register', null, { ...body, phoneNumber: '12345' }, 422, 'register rejects a non-Indonesian phone number');
  await expect('POST', '/customer/auth/register', null, { ...body, regionCode: '91.01' }, 422, 'register needs a level 4 region');
  check('failed registrations created nothing', await db.customer.count({ where: { phone: normalised } }) === 0);
  const registered = await expect('POST', '/customer/auth/register', null, body, 201, 'customer registers');
  check('register returns a session, the customer id and an SMS challenge', !!registered.accessToken && registered.refreshToken?.length >= 20 && !!registered.customerId && !!registered.otp?.challengeId && /^\d{6}$/.test(registered.otp.devCode));
  const stored = await db.customer.findUniqueOrThrow({ where: { id: registered.customerId } });
  check('phone is stored normalised, unverified, with an argon2 hash', stored.phone === normalised && stored.phoneVerifiedAt === null && stored.passwordHash.startsWith('$argon2') && !JSON.stringify(stored).includes('correct-password-1'));
  check('SMS code is hashed and queued, never delivered', (await db.customerOtpChallenge.findUniqueOrThrow({ where: { id: registered.otp.challengeId } })).codeHash !== registered.otp.devCode && await db.notificationOutbox.count({ where: { entityId: registered.otp.challengeId } }) === 1);
  await expect('POST', '/customer/auth/register', null, body, 409, 'same phone cannot register twice');
  const sameEmail = await call('POST', '/customer/auth/register', null, { ...body, phoneNumber: otherPhone });
  check('same email cannot register twice', sameEmail.status === 409 && sameEmail.json?.code === 'CUSTOMER_EMAIL_TAKEN');
  check('registration is audited', await db.auditLog.count({ where: { entityId: registered.customerId, event: 'CUSTOMER_REGISTERED' } }) === 1);

  // Profile while the phone is still unverified.
  const me = await expect('GET', '/customer/me', registered.accessToken, undefined, 200, 'customer reads own profile');
  check('profile shows an unverified phone, the region chain and no password', me.phoneVerified === false && me.region.province.name === 'PROVINSI UJI' && me.region.village.code === '91.01.01.1001' && me.birthDate === '1990-05-17' && !JSON.stringify(me).includes('argon2'));
  await expect('GET', '/customer/me', null, undefined, 401, 'anonymous cannot read a profile');

  // Token isolation: customers and staff never cross.
  await expect('GET', '/me', registered.accessToken, undefined, 401, 'a customer token is refused on staff routes');
  await expect('GET', '/partner/me', registered.accessToken, undefined, 401, 'a customer token is refused on the partner app');
  await expect('GET', '/customer/me', a.token, undefined, 401, 'a clinic token is refused on customer routes');
  await expect('GET', '/customer/me', admin, undefined, 401, 'an admin token is refused on customer routes');

  // Vouchers: only live ones, for a customer whose phone is still unverified too.
  const day = 86_400_000;
  const voucherData = (code, extra = {}) => ({ code, name: `Voucher ${code}`, type: 'PERCENTAGE', value: '10', maxDiscount: '25000', expiresAt: new Date(Date.now() + 30 * day), ...extra });
  await db.voucher.createMany({ data: [
    voucherData('SMOKELIVE'),
    voucherData('SMOKEAMOUNT', { type: 'AMOUNT', value: '15000', maxDiscount: null, minimumOrder: '100000', expiresAt: new Date(Date.now() + 10 * day) }),
    voucherData('SMOKEEXPIRED', { expiresAt: new Date(Date.now() - day) }),
    voucherData('SMOKEOFF', { active: false }),
    voucherData('SMOKEFUTURE', { validFrom: new Date(Date.now() + 5 * day) }),
  ] });
  await expect('GET', '/customer/vouchers', null, undefined, 401, 'vouchers need a customer session');
  await expect('GET', '/customer/vouchers', a.token, undefined, 401, 'a clinic token cannot list customer vouchers');
  const vouchers = await expect('GET', '/customer/vouchers', registered.accessToken, undefined, 200, 'customer lists vouchers');
  check('only live vouchers are listed, soonest expiry first', vouchers.items.map((v) => v.code).join() === 'SMOKEAMOUNT,SMOKELIVE');
  check('voucher money is a decimal string and no internal fields leak', vouchers.items[0].value === '15000.00' && vouchers.items[0].minimumOrder === '100000.00' && vouchers.items[0].maxDiscount === null && vouchers.items[1].maxDiscount === '25000.00' && !('legacyId' in vouchers.items[0]) && !('active' in vouchers.items[0]));

  // Public practitioners of a clinic: verified, active, with a current affiliation; name and type only.
  await db.facility.update({ where: { id: a.id }, data: { verificationStatus: 'VERIFIED', operatingStatus: 'ACTIVE' } });
  await db.provider.updateMany({ where: { facilityId: a.id }, data: { status: 'ACTIVE' } });
  const type = (await db.practitionerType.findFirst()) ?? (await db.practitionerType.create({ data: { code: 'SMOKE_TYPE', name: 'Dokter Uji' } }));
  const person = (fullName, extra = {}) => db.practitioner.create({ data: { fullName, practitionerTypeId: type.id, phone: '081200000000', email: `${digits(6)}@isolated.test`, verificationStatus: 'VERIFIED', operatingStatus: 'ACTIVE', ...extra } });
  const affiliate = (practitionerId, extra = {}) => db.practitionerAffiliation.create({ data: { facilityId: a.id, practitionerId, status: 'ACTIVE', ...extra } });
  await affiliate((await person('Dr. Budi Uji')).id);
  await affiliate((await person('Dr. Ayu Uji')).id, { startDate: new Date(Date.now() - day) });
  await affiliate((await person('Dr. Belum Mulai')).id, { startDate: new Date(Date.now() + 5 * day) });
  await affiliate((await person('Dr. Sudah Selesai')).id, { endDate: new Date(Date.now() - 5 * day) });
  await affiliate((await person('Dr. Diajukan')).id, { status: 'PROPOSED' });
  await affiliate((await person('Dr. Belum Verifikasi', { verificationStatus: 'SUBMITTED' })).id);
  await affiliate((await person('Dr. Nonaktif', { operatingStatus: 'SUSPENDED' })).id);
  const team = await expect('GET', `/public/facilities/${a.id}/practitioners`, null, undefined, 200, 'practitioners of a clinic are public');
  check('only current, verified, active practitioners, ordered by name', team.items.map((p) => p.fullName).join() === 'Dr. Ayu Uji,Dr. Budi Uji');
  check('only name and type are public', Object.keys(team.items[0]).sort().join() === 'fullName,id,practitionerType' && !JSON.stringify(team).includes('081200000000') && !JSON.stringify(team).includes('isolated.test'));
  await expect('GET', `/public/facilities/${'00000000-0000-4000-8000-000000000000'}/practitioners`, null, undefined, 404, 'an unknown clinic has no practitioner list');
  await expect('GET', '/public/facilities/not-a-uuid/practitioners', null, undefined, 400, 'a malformed clinic id is rejected');

  // SMS check.
  await expect('POST', '/customer/auth/otp/send', null, {}, 401, 'otp send needs a session');
  await expect('POST', '/customer/auth/otp/send', registered.accessToken, {}, 429, 'resend inside the cooldown is refused');
  const wrong = registered.otp.devCode === '000000' ? '111111' : '000000';
  const miss = await call('POST', '/customer/auth/otp/verify', registered.accessToken, { challengeId: registered.otp.challengeId, code: wrong });
  check('wrong code answers OTP_INVALID with remaining attempts', miss.status === 422 && miss.json?.code === 'OTP_INVALID' && miss.json?.details?.remainingAttempts === 4);
  await expect('POST', '/customer/auth/otp/verify', registered.accessToken, { challengeId: registered.otp.challengeId, code: 'abc' }, 422, 'non-numeric code rejected');
  await expect('POST', '/customer/auth/otp/verify', registered.accessToken, { challengeId: registered.otp.challengeId, code: registered.otp.devCode }, 200, 'correct code verifies');
  check('verification time is stored', (await db.customer.findUniqueOrThrow({ where: { id: registered.customerId } })).phoneVerifiedAt !== null);
  await expect('POST', '/customer/auth/otp/verify', registered.accessToken, { challengeId: registered.otp.challengeId, code: registered.otp.devCode }, 422, 'a used code cannot be replayed');
  check('profile now shows a verified phone', (await expect('GET', '/customer/me', registered.accessToken, undefined, 200, 'profile after verification')).phoneVerified === true);

  // Login (phone, in the forms customers type it).
  const unknown = await call('POST', '/customer/auth/login', null, { phoneNumber: `0814${digits(8)}`, password: 'correct-password-1' });
  const wrongPassword = await call('POST', '/customer/auth/login', null, { phoneNumber: phone, password: 'wrong-password-2' });
  check('unknown number and wrong password are both 401 with the same message', unknown.status === 401 && wrongPassword.status === 401 && unknown.json?.message === wrongPassword.json?.message);
  const session = await expect('POST', '/customer/auth/login', null, { phoneNumber: `+${normalised}`, password: 'correct-password-1', deviceId: 'cust-device-2', deviceName: 'Smoke phone 2' }, 200, 'login with the +62 form');
  check('login returns a token pair and records the device', !!session.accessToken && session.refreshToken.length >= 20 && await db.customerRefreshToken.count({ where: { deviceId: 'cust-device-2' } }) === 1);

  // Refresh: single use, reuse signs the device out.
  const refreshed = await expect('POST', '/customer/auth/refresh', null, { refreshToken: session.refreshToken }, 200, 'refresh rotates the session');
  check('refresh issues a different pair', refreshed.refreshToken !== session.refreshToken && !!refreshed.accessToken);
  await expect('POST', '/customer/auth/refresh', null, { refreshToken: session.refreshToken }, 401, 'replayed refresh token rejected');
  await expect('POST', '/customer/auth/refresh', null, { refreshToken: refreshed.refreshToken }, 401, 'reuse signs the whole device out');
  check('reuse is audited', await db.auditLog.count({ where: { entityId: registered.customerId, event: 'CUSTOMER_REFRESH_REUSE_DETECTED' } }) >= 1);
  await expect('POST', '/customer/auth/refresh', null, { refreshToken: registered.refreshToken.slice(0, 25) }, 401, 'a made-up token is rejected');
  const second = await expect('POST', '/customer/auth/login', null, { phoneNumber: phone, password: 'correct-password-1', deviceId: 'cust-device-3' }, 200, 'login again');
  await expect('POST', '/customer/auth/logout', null, { refreshToken: second.refreshToken }, 204, 'logout revokes the session');
  await expect('POST', '/customer/auth/refresh', null, { refreshToken: second.refreshToken }, 401, 'refresh after logout rejected');
  await expect('POST', '/customer/auth/logout', null, { refreshToken: 'x'.repeat(30) }, 204, 'logout with an unknown token still answers 204');
  const token = (await expect('POST', '/customer/auth/login', null, { phoneNumber: phone, password: 'correct-password-1', deviceId: 'cust-device-4' }, 200, 'fresh session')).accessToken;

  // Profile update: the phone is not editable here.
  const profileBody = { name: 'Customer Baru', address: 'Jl. Baru No. 2', birthDate: '1991-06-18', placeOfBirth: 'Jakarta', regionCode: '91.01.01.1002', postalCode: '40112' };
  await expect('PATCH', '/customer/me', token, { ...profileBody, phone: otherPhone }, 422, 'sending a phone number to the profile update is rejected, not ignored');
  const updated = await expect('PATCH', '/customer/me', token, profileBody, 200, 'customer updates own profile');
  check('update persisted and the phone is unchanged', updated.name === 'Customer Baru' && updated.region.village.code === '91.01.01.1002' && updated.postalCode === '40112' && updated.phone === normalised);
  await expect('PATCH', '/customer/me', token, { name: 'X', address: 'Jl. Baru No. 2', birthDate: '2999-01-01' }, 422, 'a future birth date is rejected');
  await expect('PATCH', '/customer/me', token, { name: 'Customer Baru', address: 'Jl. Baru No. 2', birthDate: '1991-02-31' }, 422, 'an impossible date is rejected');
  await expect('PATCH', '/customer/me', null, { name: 'Customer Baru', address: 'Jl. Baru No. 2', birthDate: '1991-06-18' }, 401, 'anonymous cannot update');

  // Phase two, after the rate-limit window and the SMS cooldown.
  await pause(61_000);

  // Changing the number: only after the new number is verified.
  const taken = await db.customer.create({ data: { phone: otherNormalised, passwordHash: 'x', name: 'Pemilik Lain', birthDate: new Date('1980-01-01'), address: 'Jl. Lain', regionCode: '91.01.01.1001', postalCode: '40111' } });
  await expect('POST', '/customer/auth/otp/send', token, { phoneNumber: otherPhone }, 409, 'a number another customer owns cannot be claimed');
  await db.customer.delete({ where: { id: taken.id } });
  const change = await expect('POST', '/customer/auth/otp/send', token, { phoneNumber: otherPhone }, 200, 'code for a new number');
  check('the account number is unchanged until the code is confirmed', (await db.customer.findUniqueOrThrow({ where: { id: registered.customerId } })).phone === normalised);
  await expect('POST', '/customer/auth/otp/verify', token, { challengeId: change.challengeId, code: change.devCode }, 200, 'confirming the code switches the number');
  check('the new number is stored and verified', (await db.customer.findUniqueOrThrow({ where: { id: registered.customerId } })).phone === otherNormalised);
  await expect('POST', '/customer/auth/login', null, { phoneNumber: otherPhone, password: 'correct-password-1' }, 200, 'login with the new number');
  await expect('POST', '/customer/auth/login', null, { phoneNumber: phone, password: 'correct-password-1' }, 401, 'the old number no longer signs in');

  // Suspension takes effect at once.
  const live = await expect('POST', '/customer/auth/login', null, { phoneNumber: otherPhone, password: 'correct-password-1', deviceId: 'cust-device-5' }, 200, 'session before suspension');
  await db.customer.update({ where: { id: registered.customerId }, data: { status: 'SUSPENDED' } });
  await expect('GET', '/customer/me', live.accessToken, undefined, 401, 'a suspended customer is refused with a live token');
  await expect('POST', '/customer/auth/refresh', null, { refreshToken: live.refreshToken }, 401, 'a suspended customer cannot refresh');
  await expect('POST', '/customer/auth/login', null, { phoneNumber: otherPhone, password: 'correct-password-1' }, 401, 'a suspended customer cannot sign in');
}
