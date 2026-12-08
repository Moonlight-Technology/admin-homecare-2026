import { buildRegionIndex, matchRegion, normalizeRegionName, planBalances, planCustomers, planOrders, planVouchers, transformCustomer, type RawCustomer, type RawOrder } from './transform';

const BCRYPT = '$2y$10$abcdefghijklmnopqrstuuabcdefghijklmnopqrstuvwxyz01234';
const regions = [
  { code: '31', name: 'DKI JAKARTA', level: 1, parentCode: null },
  { code: '31.71', name: 'KOTA ADM. JAKARTA PUSAT', level: 2, parentCode: '31' },
  { code: '31.71.01', name: 'GAMBIR', level: 3, parentCode: '31.71' },
  { code: '31.71.01.1001', name: 'GAMBIR', level: 4, parentCode: '31.71.01' },
  { code: '32', name: 'JAWA BARAT', level: 1, parentCode: null },
  { code: '32.73', name: 'KOTA BANDUNG', level: 2, parentCode: '32' },
  { code: '32.73.01', name: 'SUKASARI', level: 3, parentCode: '32.73' },
  { code: '32.73.01.1001', name: 'GEGERKALONG', level: 4, parentCode: '32.73.01' },
  { code: '32.73.01.1002', name: 'GEGERKALONG', level: 4, parentCode: '32.73.01' },
];
const index = buildRegionIndex(regions);

const customer = (overrides: Partial<RawCustomer> = {}): RawCustomer => ({
  id: 1, username: 'siti', name: 'Siti Rahma', email: 'Siti@Example.com', password: BCRYPT, phone_number: '081234567890', birth_date: '1990-05-17',
  place_of_birth: 'Bandung', address: 'Jl. Contoh 1', postal_code: '10110', province: 'DKI JAKARTA', city: 'JAKARTA PUSAT', district: 'GAMBIR', subdistrict: 'GAMBIR',
  created_at: '2023-11-01 10:00:00', ...overrides,
});

describe('region matching', () => {
  it('ignores the kota/kabupaten wording, case and punctuation', () => {
    expect(normalizeRegionName('KOTA ADM. JAKARTA PUSAT')).toBe('JAKARTA PUSAT');
    expect(normalizeRegionName('Kab. Bandung Barat')).toBe('BANDUNG BARAT');
    expect(normalizeRegionName('KABUPATEN  bandung')).toBe('BANDUNG');
    expect(normalizeRegionName('Jakarta   Pusat')).toBe('JAKARTA PUSAT');
  });

  it('finds the village by the four names, and is not fooled by a missing one', () => {
    expect(matchRegion(index, { province: 'DKI JAKARTA', city: 'JAKARTA PUSAT', district: 'GAMBIR', subdistrict: 'GAMBIR' })).toBe('31.71.01.1001');
    expect(matchRegion(index, { province: 'DKI JAKARTA', city: 'Kota Jakarta Pusat', district: 'Gambir', subdistrict: 'Gambir' })).toBe('31.71.01.1001');
    expect(matchRegion(index, { province: 'DKI JAKARTA', city: 'JAKARTA PUSAT', district: 'GAMBIR', subdistrict: null })).toBeNull();
    expect(matchRegion(index, { province: 'DKI JAKARTA', city: 'JAKARTA PUSAT', district: 'GAMBIR', subdistrict: 'TIDAK ADA' })).toBeNull();
  });

  it('leaves an ambiguous address unmatched instead of guessing', () => {
    expect(matchRegion(index, { province: 'JAWA BARAT', city: 'BANDUNG', district: 'SUKASARI', subdistrict: 'GEGERKALONG' })).toBeNull();
  });
});

describe('transformCustomer', () => {
  it('normalises phone and email and keeps the bcrypt hash untouched', () => {
    const result = transformCustomer(customer(), index);
    expect(result).toMatchObject({ ok: true, warnings: [], data: { legacyId: 1, phone: '6281234567890', email: 'siti@example.com', passwordHash: BCRYPT, regionCode: '31.71.01.1001', postalCode: '10110' } });
    expect(result.ok && result.data.birthDate.toISOString()).toBe('1990-05-17T00:00:00.000Z');
  });

  it.each([['+6281234567890'], ['6281234567890'], ['0812-3456-7890']])('accepts the phone form %s', (phone) => {
    expect(transformCustomer(customer({ phone_number: phone }), index)).toMatchObject({ ok: true, data: { phone: '6281234567890' } });
  });

  it('refuses what cannot work in the new system, with a reason', () => {
    expect(transformCustomer(customer({ phone_number: '0215551234' }), index)).toEqual({ ok: false, reason: 'PHONE_INVALID' });
    expect(transformCustomer(customer({ phone_number: null }), index)).toEqual({ ok: false, reason: 'PHONE_INVALID' });
    expect(transformCustomer(customer({ name: '  ' }), index)).toEqual({ ok: false, reason: 'NAME_MISSING' });
    expect(transformCustomer(customer({ password: 'plain-text-password' }), index)).toEqual({ ok: false, reason: 'PASSWORD_NOT_BCRYPT' });
    expect(transformCustomer(customer({ password: null }), index)).toEqual({ ok: false, reason: 'PASSWORD_NOT_BCRYPT' });
  });

  it('imports with a warning when only the address or birth date is unusable', () => {
    const result = transformCustomer(customer({ subdistrict: 'TIDAK ADA', birth_date: '0000-00-00', email: 'not-an-email' }), index);
    expect(result).toMatchObject({ ok: true, warnings: ['BIRTHDATE_MISSING', 'REGION_UNMATCHED'], data: { regionCode: null, email: null } });
    expect(result.ok && result.data.birthDate.toISOString()).toBe('1900-01-01T00:00:00.000Z');
  });
});

describe('planCustomers', () => {
  it('keeps the lowest id for a phone number and blanks a repeated email', () => {
    const plan = planCustomers([
      customer({ id: 7, phone_number: '081200000001', email: 'a@example.com' }),
      customer({ id: 3, phone_number: '081200000001', email: 'b@example.com' }),
      customer({ id: 9, phone_number: '081200000002', email: 'A@example.com' }),
    ], index);
    expect(plan.rows.map((row) => row.legacyId)).toEqual([3, 9]);
    expect(plan.skipped).toEqual({ PHONE_DUPLICATE: 1 });
    expect(plan.skippedIds.PHONE_DUPLICATE).toEqual([7]);
    expect(plan.rows.find((row) => row.legacyId === 9)!.email).toBe('a@example.com');
    const repeated = planCustomers([customer({ id: 1, phone_number: '081200000001', email: 'a@example.com' }), customer({ id: 2, phone_number: '081200000002', email: 'A@example.com' })], index);
    expect(repeated.rows.map((row) => row.email)).toEqual(['a@example.com', null]);
    expect(repeated.warnings.EMAIL_DUPLICATE).toBe(1);
  });

  it('counts every reason and lists at most 20 Laravel ids for each', () => {
    const many = Array.from({ length: 30 }, (_, i) => customer({ id: i + 1, phone_number: '123' }));
    const plan = planCustomers(many, index);
    expect(plan.skipped.PHONE_INVALID).toBe(30);
    expect(plan.skippedIds.PHONE_INVALID).toHaveLength(20);
    expect(plan.rows).toHaveLength(0);
  });
});

describe('planOrders', () => {
  const order = (overrides: Partial<RawOrder> = {}): RawOrder => ({
    id: 10, customer_id: 1, invoice_number: '2024NKS00010', status: 'complete', service_type: 'homecare', partner_name: 'Klinik Uji', name_patient: 'Siti Rahma',
    date_consultation: '2024-03-05', time_consultation: '14:30:00', latitude: '-6.2', longitude: '106.8', total_order: '225000.00', discount: '0.00', created_at: '2024-03-04 09:00:00', ...overrides,
  });
  const customers = new Set([1]);

  it('keeps finished orders, with the schedule read as Jakarta time', () => {
    const plan = planOrders([order()], [{ order_id: 10, name: 'Vaksin', qty: '2', price: '100000' }], [{ order_id: 10, rating: 5, notes: ' Ramah ' }], customers);
    expect(plan.rows).toHaveLength(1);
    const row = plan.rows[0]!;
    expect(row.scheduledAt.toISOString()).toBe('2024-03-05T07:30:00.000Z');
    expect(row).toMatchObject({ code: '2024NKS00010', legacyStatus: 'complete', totalOrder: 225000, items: [{ name: 'Vaksin', quantity: 2, price: 100000 }], reviewRating: 5, reviewNotes: 'Ramah', partnerName: 'Klinik Uji', latitude: -6.2 });
    expect(plan.reviewsAttached).toBe(1);
  });

  it.each([['waiting-payment'], ['waiting-confirmation'], ['confirmed'], ['in-progress'], ['on-process'], ['on-the-way'], ['pending']])('does not import a %s order: it must be drained before cutover', (status) => {
    const plan = planOrders([order({ status })], [], [], customers);
    expect(plan.rows).toHaveLength(0);
    expect(plan.skipped).toEqual({ OPEN_ORDER: 1 });
  });

  it('accepts both kinds of cancelled order', () => {
    const plan = planOrders([order({ id: 1, status: 'cancel' }), order({ id: 2, invoice_number: 'B', status: 'cancel-by-user' })], [], [], customers);
    expect(plan.rows.map((row) => row.legacyStatus)).toEqual(['cancel', 'cancel-by-user']);
  });

  it('skips deleted orders, unknown owners, impossible dates and totals, with reasons', () => {
    const plan = planOrders([
      order({ id: 1, deleted_at: '2024-04-01 00:00:00' }),
      order({ id: 2, customer_id: 99 }),
      order({ id: 3, date_consultation: '0000-00-00' }),
      order({ id: 4, total_order: 'abc' }),
    ], [], [], customers);
    expect(plan.rows).toHaveLength(0);
    expect(plan.skipped).toEqual({ SOFT_DELETED: 1, CUSTOMER_NOT_IMPORTED: 1, SCHEDULE_INVALID: 1, TOTAL_INVALID: 1 });
  });

  it('gives a repeated invoice number a unique code and ignores a rating outside 1 to 5', () => {
    const plan = planOrders([order({ id: 1 }), order({ id: 2 })], [], [{ order_id: 1, rating: 9, notes: null }], customers);
    expect(plan.rows.map((row) => row.code)).toEqual(['2024NKS00010', '2024NKS00010-2']);
    expect(plan.rows[0]!.reviewRating).toBeNull();
  });

  it('keeps missing coordinates empty instead of turning them into zero', () => {
    const plan = planOrders([order({ latitude: null, longitude: '' })], [], [], customers);
    expect(plan.rows[0]).toMatchObject({ latitude: null, longitude: null });
  });

  it('counts reviews whose order was not imported', () => {
    const plan = planOrders([order()], [], [{ order_id: 10, rating: 4 }, { order_id: 55, rating: 3 }], customers);
    expect(plan.reviewsOrphan).toBe(1);
  });
});

describe('planVouchers', () => {
  const voucher = (overrides: Record<string, unknown> = {}) => ({ id: 1, name: 'Hemat', code: 'hemat10', discount: 10, type: 'percentage', minimum_order: 100000, expired_at: '2027-01-31 00:00:00', ...overrides });

  it('maps the types, upper-cases the code and keeps the minimum', () => {
    const plan = planVouchers([voucher(), voucher({ id: 2, code: 'POTONG', type: 'amount', discount: 15000, minimum_order: null })]);
    expect(plan.rows).toMatchObject([{ code: 'HEMAT10', type: 'PERCENTAGE', value: 10, minimumOrder: 100000 }, { code: 'POTONG', type: 'AMOUNT', value: 15000, minimumOrder: null }]);
  });

  it('keeps the longest-lasting of a repeated code and reports the rest', () => {
    const plan = planVouchers([voucher({ id: 1, expired_at: '2026-01-31' }), voucher({ id: 2, expired_at: '2027-06-30' }), voucher({ id: 3, expired_at: '2026-03-01' })]);
    expect(plan.rows).toHaveLength(1);
    expect(plan.rows[0]).toMatchObject({ legacyId: 2 });
    expect(plan.skipped.CODE_DUPLICATE).toBe(2);
  });

  it('refuses vouchers that could not work', () => {
    const plan = planVouchers([voucher({ id: 1, code: 'x' }), voucher({ id: 2, type: 'weird' }), voucher({ id: 3, discount: 0 }), voucher({ id: 4, discount: 150 }), voucher({ id: 5, expired_at: null })]);
    expect(plan.rows).toHaveLength(0);
    expect(plan.skipped).toEqual({ CODE_INVALID: 1, TYPE_UNKNOWN: 1, VALUE_INVALID: 2, EXPIRY_INVALID: 1 });
  });
});

describe('planBalances', () => {
  it('adds up the locked balance of imported customers only', () => {
    const plan = planBalances([{ customer_id: 1, balance: '50000.50' }, { customer_id: 1, balance: 10000 }, { customer_id: 2, balance: 0 }, { customer_id: 99, balance: 5000 }], new Set([1, 2]));
    expect(plan.rows).toEqual([{ legacyCustomerId: 1, amount: 60000.5 }]);
    expect(plan.total).toBe(60000.5);
    expect(plan.skipped).toEqual({ NO_BALANCE: 1, CUSTOMER_NOT_IMPORTED: 1 });
  });
});
