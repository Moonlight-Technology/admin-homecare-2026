import type { PrismaClient } from '@prisma/client';
import {
  buildRegionIndex, planBalances, planCustomers, planOrders, planVouchers, tally,
  type RawBalance, type RawCustomer, type RawOrder, type RawOrderItem, type RawReview, type RawVoucher, type Reasoned,
} from './transform';

export type ImportInput = { customers: RawCustomer[]; orders: RawOrder[]; orderItems: RawOrderItem[]; reviews: RawReview[]; vouchers: RawVoucher[]; balances: RawBalance[] };

export type ImportReport = {
  mode: 'dry-run' | 'apply';
  customers: { read: number; importable: number; alreadyImported: number; created: number; skipped: Reasoned; skippedLaravelIds: Record<string, number[]>; warnings: Reasoned };
  orders: { read: number; importable: number; alreadyImported: number; created: number; skipped: Reasoned; skippedLaravelIds: Record<string, number[]>; reviewsAttached: number; reviewsWithoutOrder: number };
  vouchers: { read: number; importable: number; created: number; skipped: Reasoned };
  balances: { customersWithBalance: number; totalAmount: number; created: number; skipped: Reasoned };
};

const chunks = <T>(items: T[], size: number) => Array.from({ length: Math.ceil(items.length / size) }, (_, index) => items.slice(index * size, (index + 1) * size));

/**
 * Loads a Laravel export into the NestJS database. Safe to repeat: rows already imported (same Laravel id) are left
 * alone, and nothing is ever overwritten or deleted. With `apply: false` it reads the database but writes nothing and
 * returns the same report, so the numbers can be checked before the real run. The report holds counts and Laravel ids
 * only, never a name, phone number or address.
 */
export async function runImport(prisma: PrismaClient, input: ImportInput, options: { apply: boolean; chunkSize?: number; markPhoneVerified?: boolean }): Promise<ImportReport> {
  const size = options.chunkSize ?? 500;
  const { apply } = options;
  // Laravel kept no verification status, so every imported number counts as verified unless the caller asks otherwise.
  const markVerified = options.markPhoneVerified ?? true;

  // ── Customers ──
  const regions = await prisma.region.findMany({ select: { code: true, name: true, level: true, parentCode: true } });
  const plan = planCustomers(input.customers, buildRegionIndex(regions));
  const existingByLegacy = new Set<number>();
  const takenPhones = new Set<string>();
  const takenEmails = new Set<string>();
  for (const part of chunks(plan.rows, size)) {
    const found = await prisma.customer.findMany({ where: { OR: [{ legacyId: { in: part.map((row) => row.legacyId) } }, { phone: { in: part.map((row) => row.phone) } }, { email: { in: part.flatMap((row) => (row.email ? [row.email] : [])) } }] }, select: { legacyId: true, phone: true, email: true } });
    for (const customer of found) {
      if (customer.legacyId !== null) existingByLegacy.add(customer.legacyId);
      takenPhones.add(customer.phone);
      if (customer.email) takenEmails.add(customer.email);
    }
  }
  const customerSkipped: Reasoned = { ...plan.skipped };
  const customerWarnings: Reasoned = { ...plan.warnings };
  const toCreate = [];
  for (const row of plan.rows) {
    if (existingByLegacy.has(row.legacyId)) continue;
    if (takenPhones.has(row.phone)) { tally(customerSkipped, 'PHONE_TAKEN_IN_NESTJS'); continue; }
    if (row.email && takenEmails.has(row.email)) { row.email = null; tally(customerWarnings, 'EMAIL_TAKEN_IN_NESTJS'); }
    toCreate.push(row);
  }
  let customersCreated = 0;
  if (apply) {
    for (const part of chunks(toCreate, size)) {
      const result = await prisma.customer.createMany({
        skipDuplicates: true,
        data: part.map((row) => ({
          legacyId: row.legacyId, phone: row.phone, phoneVerifiedAt: markVerified ? (row.createdAt ?? new Date()) : null, email: row.email, passwordHash: row.passwordHash, name: row.name,
          username: row.username, birthDate: row.birthDate, placeOfBirth: row.placeOfBirth, address: row.address, postalCode: row.postalCode, regionCode: row.regionCode,
          ...(row.createdAt ? { createdAt: row.createdAt } : {}),
        })),
      });
      customersCreated += result.count;
    }
  }
  // Everyone whose history can be attached: already imported, or about to be.
  const importedLegacy = new Set<number>([...existingByLegacy, ...toCreate.map((row) => row.legacyId)]);
  const idByLegacy = new Map<number, string>();
  if (importedLegacy.size) {
    for (const part of chunks([...importedLegacy], size)) {
      for (const customer of await prisma.customer.findMany({ where: { legacyId: { in: part } }, select: { id: true, legacyId: true } })) idByLegacy.set(customer.legacyId!, customer.id);
    }
  }

  // ── Orders (history only) ──
  const orderPlan = planOrders(input.orders, input.orderItems, input.reviews, importedLegacy);
  const existingOrders = new Set<number>();
  for (const part of chunks(orderPlan.rows, size)) {
    for (const order of await prisma.legacyOrder.findMany({ where: { legacyId: { in: part.map((row) => row.legacyId) } }, select: { legacyId: true } })) existingOrders.add(order.legacyId);
  }
  const ordersToCreate = orderPlan.rows.filter((row) => !existingOrders.has(row.legacyId));
  let ordersCreated = 0;
  if (apply) {
    for (const part of chunks(ordersToCreate.filter((row) => idByLegacy.has(row.legacyCustomerId)), size)) {
      const result = await prisma.legacyOrder.createMany({
        skipDuplicates: true,
        data: part.map((row) => ({
          customerId: idByLegacy.get(row.legacyCustomerId)!, legacyId: row.legacyId, code: row.code, legacyStatus: row.legacyStatus, serviceType: row.serviceType,
          scheduledAt: row.scheduledAt, partnerName: row.partnerName, patientName: row.patientName, items: row.items, totalOrder: row.totalOrder, discount: row.discount,
          latitude: row.latitude, longitude: row.longitude, reviewRating: row.reviewRating, reviewNotes: row.reviewNotes, createdAt: row.createdAt,
        })),
      });
      ordersCreated += result.count;
    }
  }

  // ── Vouchers ──
  const voucherPlan = planVouchers(input.vouchers);
  let vouchersCreated = 0;
  if (apply) {
    for (const part of chunks(voucherPlan.rows, size)) {
      const result = await prisma.voucher.createMany({
        skipDuplicates: true,
        data: part.map((row) => ({ legacyId: row.legacyId, code: row.code, name: row.name, type: row.type, value: row.value, minimumOrder: row.minimumOrder, expiresAt: row.expiresAt })),
      });
      vouchersCreated += result.count;
    }
  }

  // ── Wallet balances (plan C2: locked, never credited again) ──
  const balancePlan = planBalances(input.balances, importedLegacy);
  let balancesCreated = 0;
  if (apply) {
    for (const part of chunks(balancePlan.rows.filter((row) => idByLegacy.has(row.legacyCustomerId)), size)) {
      const result = await prisma.customerLegacyBalance.createMany({ skipDuplicates: true, data: part.map((row) => ({ customerId: idByLegacy.get(row.legacyCustomerId)!, amount: row.amount })) });
      balancesCreated += result.count;
    }
  }

  return {
    mode: apply ? 'apply' : 'dry-run',
    customers: { read: input.customers.length, importable: plan.rows.length, alreadyImported: existingByLegacy.size, created: apply ? customersCreated : toCreate.length, skipped: customerSkipped, skippedLaravelIds: plan.skippedIds, warnings: customerWarnings },
    orders: { read: input.orders.length, importable: orderPlan.rows.length, alreadyImported: existingOrders.size, created: apply ? ordersCreated : ordersToCreate.length, skipped: orderPlan.skipped, skippedLaravelIds: orderPlan.skippedIds, reviewsAttached: orderPlan.reviewsAttached, reviewsWithoutOrder: orderPlan.reviewsOrphan },
    vouchers: { read: input.vouchers.length, importable: voucherPlan.rows.length, created: apply ? vouchersCreated : voucherPlan.rows.length, skipped: voucherPlan.skipped },
    balances: { customersWithBalance: balancePlan.rows.length, totalAmount: balancePlan.total, created: apply ? balancesCreated : balancePlan.rows.length, skipped: balancePlan.skipped },
  };
}
