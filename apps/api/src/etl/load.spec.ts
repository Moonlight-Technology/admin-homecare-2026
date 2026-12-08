import type { PrismaClient } from '@prisma/client';
import { runImport, type ImportInput } from './load';

const BCRYPT = '$2y$10$abcdefghijklmnopqrstuuabcdefghijklmnopqrstuvwxyz01234';
const regions = [
  { code: '31', name: 'DKI JAKARTA', level: 1, parentCode: null },
  { code: '31.71', name: 'KOTA ADM. JAKARTA PUSAT', level: 2, parentCode: '31' },
  { code: '31.71.01', name: 'GAMBIR', level: 3, parentCode: '31.71' },
  { code: '31.71.01.1001', name: 'GAMBIR', level: 4, parentCode: '31.71.01' },
];

const input = (): ImportInput => ({
  customers: [
    { id: 1, name: 'Siti Rahma', email: 'siti@example.com', password: BCRYPT, phone_number: '081200000001', birth_date: '1990-05-17', address: 'Jl. 1', postal_code: '10110', province: 'DKI JAKARTA', city: 'JAKARTA PUSAT', district: 'GAMBIR', subdistrict: 'GAMBIR', created_at: '2023-11-01 10:00:00' },
    { id: 2, name: 'Budi', email: 'budi@example.com', password: BCRYPT, phone_number: '081200000002', birth_date: '1985-01-01', address: 'Jl. 2', postal_code: '10110' },
    { id: 3, name: 'Tanpa Nomor', email: 'x@example.com', password: BCRYPT, phone_number: '021555', birth_date: '1985-01-01', address: 'Jl. 3', postal_code: '10110' },
  ],
  orders: [
    { id: 10, customer_id: 1, invoice_number: 'INV-10', status: 'complete', service_type: 'homecare', date_consultation: '2024-03-05', time_consultation: '14:30:00', total_order: '225000', name_patient: 'Siti' },
    { id: 11, customer_id: 1, invoice_number: 'INV-11', status: 'waiting-confirmation', date_consultation: '2026-12-20', time_consultation: '10:00:00', total_order: '100000', name_patient: 'Siti' },
    { id: 12, customer_id: 3, invoice_number: 'INV-12', status: 'complete', date_consultation: '2024-03-05', time_consultation: '14:30:00', total_order: '100000', name_patient: 'Tanpa' },
  ],
  orderItems: [{ order_id: 10, name: 'Vaksin', qty: '1', price: '225000' }],
  reviews: [{ order_id: 10, rating: 5, notes: 'Ramah' }],
  vouchers: [{ id: 1, name: 'Hemat', code: 'hemat10', discount: 10, type: 'percentage', expired_at: '2027-01-31' }],
  balances: [{ customer_id: 1, balance: '50000' }, { customer_id: 3, balance: '9999' }],
});

/** A Prisma double that remembers what was written and answers lookups from `existing`. */
function database(existing: { customers?: Array<{ legacyId: number | null; phone: string; email: string | null }>; orders?: number[] } = {}) {
  const created: Record<string, unknown[]> = {};
  const record = (table: string) => jest.fn(async (args: { data: unknown[] }) => { (created[table] ??= []).push(...args.data); return { count: args.data.length }; });
  const customers: Array<{ id: string; legacyId: number | null; phone: string; email: string | null }> = (existing.customers ?? []).map((row, index) => ({ id: `existing-${index}`, ...row }));
  const prisma = {
    region: { findMany: jest.fn(async () => regions) },
    customer: {
      findMany: jest.fn(async (args: { where: { OR?: unknown; legacyId?: { in: number[] } } }) => {
        if (args.where.legacyId) return customers.filter((row) => row.legacyId !== null && args.where.legacyId!.in.includes(row.legacyId)).map((row) => ({ id: row.id, legacyId: row.legacyId }));
        return customers;
      }),
      createMany: jest.fn(async (args: { data: Array<{ legacyId: number; phone: string; email: string | null }> }) => {
        for (const row of args.data) customers.push({ id: `new-${row.legacyId}`, legacyId: row.legacyId, phone: row.phone, email: row.email });
        (created.customers ??= []).push(...args.data);
        return { count: args.data.length };
      }),
    },
    legacyOrder: { findMany: jest.fn(async () => (existing.orders ?? []).map((legacyId) => ({ legacyId }))), createMany: record('orders') },
    voucher: { createMany: record('vouchers') },
    customerLegacyBalance: { createMany: record('balances') },
  };
  return { prisma: prisma as unknown as PrismaClient, created };
}

describe('runImport', () => {
  it('a dry run reads the database, writes nothing and reports what it would do', async () => {
    const { prisma, created } = database();
    const report = await runImport(prisma, input(), { apply: false });
    expect(created).toEqual({});
    expect(report.mode).toBe('dry-run');
    expect(report.customers).toMatchObject({ read: 3, importable: 2, created: 2, alreadyImported: 0, skipped: { PHONE_INVALID: 1 }, warnings: { REGION_UNMATCHED: 1 } });
    expect(report.orders).toMatchObject({ read: 3, importable: 1, created: 1, skipped: { OPEN_ORDER: 1, CUSTOMER_NOT_IMPORTED: 1 }, reviewsAttached: 1 });
    expect(report.vouchers).toMatchObject({ importable: 1, created: 1 });
    expect(report.balances).toMatchObject({ customersWithBalance: 1, totalAmount: 50000 });
  });

  it('apply writes customers, finished orders, vouchers and the locked balance, linked to the new customer ids', async () => {
    const { prisma, created } = database();
    const report = await runImport(prisma, input(), { apply: true });
    expect(report.mode).toBe('apply');
    expect(created.customers).toHaveLength(2);
    expect(created.customers![0]).toMatchObject({ legacyId: 1, phone: '6281200000001', email: 'siti@example.com', passwordHash: BCRYPT, regionCode: '31.71.01.1001' });
    expect(created.customers![0]).toHaveProperty('phoneVerifiedAt');
    expect((created.customers![0] as { phoneVerifiedAt: Date | null }).phoneVerifiedAt).toBeInstanceOf(Date);
    expect(created.orders).toEqual([expect.objectContaining({ customerId: 'new-1', legacyId: 10, code: 'INV-10', legacyStatus: 'complete', reviewRating: 5 })]);
    expect(created.vouchers).toEqual([expect.objectContaining({ code: 'HEMAT10', type: 'PERCENTAGE' })]);
    expect(created.balances).toEqual([{ customerId: 'new-1', amount: 50000 }]);
    expect(report.customers.created).toBe(2);
  });

  it('can import numbers as unverified', async () => {
    const { prisma, created } = database();
    await runImport(prisma, input(), { apply: true, markPhoneVerified: false });
    expect((created.customers![0] as { phoneVerified?: unknown; phoneVerifiedAt: unknown }).phoneVerifiedAt).toBeNull();
  });

  it('repeating the import leaves what is already there alone', async () => {
    const { prisma, created } = database({ customers: [{ legacyId: 1, phone: '6281200000001', email: 'siti@example.com' }, { legacyId: 2, phone: '6281200000002', email: 'budi@example.com' }], orders: [10] });
    const report = await runImport(prisma, input(), { apply: true });
    expect(created.customers).toBeUndefined();
    expect(created.orders).toBeUndefined();
    expect(report.customers).toMatchObject({ alreadyImported: 2, created: 0 });
    expect(report.orders).toMatchObject({ alreadyImported: 1, created: 0 });
  });

  it('never overwrites a customer who already registered in NestJS with the same number, and drops a taken email', async () => {
    const { prisma, created } = database({ customers: [{ legacyId: null, phone: '6281200000001', email: null }, { legacyId: null, phone: '6281999999999', email: 'budi@example.com' }] });
    const report = await runImport(prisma, input(), { apply: true });
    expect(report.customers.skipped.PHONE_TAKEN_IN_NESTJS).toBe(1);
    expect(report.customers.warnings.EMAIL_TAKEN_IN_NESTJS).toBe(1);
    expect(created.customers).toEqual([expect.objectContaining({ legacyId: 2, email: null })]);
  });

  it('the report holds counts and Laravel ids only, never personal data', async () => {
    const { prisma } = database();
    const text = JSON.stringify(await runImport(prisma, input(), { apply: false }));
    for (const secret of ['Siti', '081200000001', '6281200000001', 'siti@example.com', BCRYPT, 'Jl. 1', 'Ramah']) expect(text).not.toContain(secret);
  });
});
