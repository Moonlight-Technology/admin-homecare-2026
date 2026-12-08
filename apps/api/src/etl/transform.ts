import { normalizeIndonesianPhone } from '../modules/notifications/gosms.adapter';

// ─── What the export produces (one JSON object per line, see export-laravel.sh) ───────────────────────────────────

export type RawCustomer = {
  id: number; username?: string | null; name?: string | null; email?: string | null; password?: string | null; phone_number?: string | null;
  birth_date?: string | null; place_of_birth?: string | null; address?: string | null; postal_code?: string | null;
  province?: string | null; city?: string | null; district?: string | null; subdistrict?: string | null; created_at?: string | null;
};
export type RawOrder = {
  id: number; customer_id: number; invoice_number?: string | null; status?: string | null; service_type?: string | null; partner_name?: string | null;
  name_patient?: string | null; date_consultation?: string | null; time_consultation?: string | null; latitude?: string | number | null; longitude?: string | number | null;
  total_order?: string | number | null; discount?: string | number | null; created_at?: string | null; deleted_at?: string | null;
};
export type RawOrderItem = { order_id: number; name?: string | null; qty?: string | number | null; price?: string | number | null };
export type RawReview = { order_id: number; rating?: string | number | null; notes?: string | null };
export type RawVoucher = { id: number; name?: string | null; code?: string | null; discount?: string | number | null; type?: string | null; minimum_order?: string | number | null; expired_at?: string | null };
export type RawBalance = { customer_id: number; balance?: string | number | null };

export type Reasoned = Record<string, number>;
export const tally = (counts: Reasoned, reason: string) => { counts[reason] = (counts[reason] ?? 0) + 1; };

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
/** A number, or null for anything missing or not numeric (an empty value is not zero: no coordinates is not latitude 0). */
const number = (value: unknown) => {
  if (value === null || value === undefined || String(value).trim() === '') return null;
  const parsed = typeof value === 'number' ? value : Number(String(value).trim());
  return Number.isFinite(parsed) ? parsed : null;
};
const date = (value: unknown) => {
  const raw = text(value);
  const parsed = /^\d{4}-\d{2}-\d{2}/.test(raw) ? new Date(raw.includes('T') ? raw : `${raw.slice(0, 10)}T00:00:00Z`) : null;
  return parsed && !Number.isNaN(parsed.getTime()) && parsed.getUTCFullYear() > 1900 ? parsed : null;
};

// ─── Regions ───────────────────────────────────────────────────────────────────────────────────────────────────

/** "KOTA ADM. JAKARTA PUSAT" and "JAKARTA PUSAT" are the same place; so are "KAB. BANDUNG" and "KABUPATEN BANDUNG". */
export function normalizeRegionName(name: string) {
  return name
    .toUpperCase()
    .replace(/\b(KOTA ADMINISTRASI|KOTA ADM\.?|KABUPATEN ADMINISTRASI|KAB\. ADM\.?|KABUPATEN|KAB\.?|KOTA)\b/g, ' ')
    .replace(/[^A-Z0-9 ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export type RegionRow = { code: string; name: string; level: number; parentCode: string | null };

/**
 * Maps "province|city|district|village" (normalised names) to a level 4 region code. A key that fits more than one
 * place is left out, so an ambiguous address is reported instead of guessed.
 */
export function buildRegionIndex(regions: RegionRow[]) {
  const byCode = new Map(regions.map((region) => [region.code, region]));
  const found = new Map<string, string | null>();
  for (const region of regions) {
    if (region.level !== 4) continue;
    const names: string[] = [];
    let node: RegionRow | undefined = region;
    while (node) { names.unshift(normalizeRegionName(node.name)); node = node.parentCode ? byCode.get(node.parentCode) : undefined; }
    if (names.length !== 4) continue;
    const key = names.join('|');
    found.set(key, found.has(key) ? null : region.code);
  }
  return found;
}

export function matchRegion(index: Map<string, string | null>, names: { province?: string | null; city?: string | null; district?: string | null; subdistrict?: string | null }) {
  const parts = [names.province, names.city, names.district, names.subdistrict].map((name) => normalizeRegionName(text(name)));
  if (parts.some((part) => !part)) return null;
  return index.get(parts.join('|')) ?? null;
}

// ─── Customers ─────────────────────────────────────────────────────────────────────────────────────────────────

export type CustomerImport = {
  legacyId: number; phone: string; email: string | null; passwordHash: string; name: string; username: string | null; birthDate: Date;
  placeOfBirth: string | null; address: string; postalCode: string; regionCode: string | null; createdAt: Date | null;
};

export type CustomerResult = { ok: true; data: CustomerImport; warnings: string[] } | { ok: false; reason: string };

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PLACEHOLDER_BIRTH = new Date('1900-01-01T00:00:00Z');

export function transformCustomer(raw: RawCustomer, index: Map<string, string | null>): CustomerResult {
  const name = text(raw.name);
  if (!name) return { ok: false, reason: 'NAME_MISSING' };
  const hash = text(raw.password);
  if (!/^\$2[abxy]\$/.test(hash)) return { ok: false, reason: 'PASSWORD_NOT_BCRYPT' };
  let phone: string;
  try {
    phone = normalizeIndonesianPhone(text(raw.phone_number));
  } catch {
    return { ok: false, reason: 'PHONE_INVALID' };
  }
  const warnings: string[] = [];
  const birthDate = date(raw.birth_date);
  if (!birthDate) warnings.push('BIRTHDATE_MISSING');
  const email = text(raw.email).toLowerCase();
  const regionCode = matchRegion(index, raw);
  if (!regionCode) warnings.push('REGION_UNMATCHED');
  return {
    ok: true,
    warnings,
    data: {
      legacyId: raw.id, phone, email: EMAIL.test(email) ? email : null, passwordHash: hash, name, username: text(raw.username) || null,
      birthDate: birthDate ?? PLACEHOLDER_BIRTH, placeOfBirth: text(raw.place_of_birth) || null, address: text(raw.address) || '-', postalCode: text(raw.postal_code),
      regionCode, createdAt: date(raw.created_at),
    },
  };
}

/**
 * Applies the rules that need the whole list: one account per phone number (the lowest Laravel id keeps it) and one
 * per email (a later duplicate loses its email, keeps its phone login).
 */
export function planCustomers(raws: RawCustomer[], index: Map<string, string | null>) {
  const skipped: Reasoned = {};
  const warnings: Reasoned = {};
  const skippedIds: Record<string, number[]> = {};
  const rows: CustomerImport[] = [];
  const phones = new Set<string>();
  const emails = new Set<string>();
  const skip = (reason: string, id: number) => { tally(skipped, reason); (skippedIds[reason] ??= []).length < 20 && skippedIds[reason]!.push(id); };
  for (const raw of [...raws].sort((a, b) => a.id - b.id)) {
    const result = transformCustomer(raw, index);
    if (!result.ok) { skip(result.reason, raw.id); continue; }
    if (phones.has(result.data.phone)) { skip('PHONE_DUPLICATE', raw.id); continue; }
    phones.add(result.data.phone);
    const notes = [...result.warnings];
    if (result.data.email && emails.has(result.data.email)) { result.data.email = null; notes.push('EMAIL_DUPLICATE'); }
    if (result.data.email) emails.add(result.data.email);
    for (const note of notes) tally(warnings, note);
    rows.push(result.data);
  }
  return { rows, skipped, skippedIds, warnings };
}

// ─── Orders ────────────────────────────────────────────────────────────────────────────────────────────────────

export type OrderItemImport = { name: string; quantity: number; price: number };
export type OrderImport = {
  legacyId: number; legacyCustomerId: number; code: string; legacyStatus: string; serviceType: string | null; scheduledAt: Date; partnerName: string | null;
  patientName: string; items: OrderItemImport[]; totalOrder: number; discount: number; latitude: number | null; longitude: number | null;
  reviewRating: number | null; reviewNotes: string | null; createdAt: Date;
};

/** Only finished orders are history. Anything else is still moving and must be drained before the cutover. */
const FINISHED = new Set(['complete', 'cancel', 'cancel-by-user']);

export function planOrders(raws: RawOrder[], items: RawOrderItem[], reviews: RawReview[], importedCustomers: Set<number>) {
  const skipped: Reasoned = {};
  const skippedIds: Record<string, number[]> = {};
  const skip = (reason: string, id: number) => { tally(skipped, reason); (skippedIds[reason] ??= []).length < 20 && skippedIds[reason]!.push(id); };
  const itemsByOrder = new Map<number, OrderItemImport[]>();
  for (const item of items) {
    const price = number(item.price);
    const list = itemsByOrder.get(item.order_id) ?? [];
    list.push({ name: text(item.name) || 'Layanan', quantity: Math.max(1, Math.round(number(item.qty) ?? 1)), price: price ?? 0 });
    itemsByOrder.set(item.order_id, list);
  }
  const reviewByOrder = new Map<number, RawReview>();
  for (const review of reviews) reviewByOrder.set(review.order_id, review);

  const rows: OrderImport[] = [];
  const codes = new Set<string>();
  const imported = new Set<number>();
  for (const raw of [...raws].sort((a, b) => a.id - b.id)) {
    const status = text(raw.status);
    if (raw.deleted_at) { skip('SOFT_DELETED', raw.id); continue; }
    if (!FINISHED.has(status)) { skip('OPEN_ORDER', raw.id); continue; }
    if (!importedCustomers.has(raw.customer_id)) { skip('CUSTOMER_NOT_IMPORTED', raw.id); continue; }
    const day = text(raw.date_consultation).slice(0, 10);
    const time = text(raw.time_consultation).slice(0, 8) || '00:00:00';
    const scheduledAt = /^\d{4}-\d{2}-\d{2}$/.test(day) ? new Date(`${day}T${time}+07:00`) : null;
    if (!scheduledAt || Number.isNaN(scheduledAt.getTime())) { skip('SCHEDULE_INVALID', raw.id); continue; }
    const total = number(raw.total_order);
    if (total === null || total < 0) { skip('TOTAL_INVALID', raw.id); continue; }
    const base = text(raw.invoice_number) || `LEGACY-${raw.id}`;
    const code = codes.has(base) ? `${base}-${raw.id}` : base;
    codes.add(code);
    const review = reviewByOrder.get(raw.id);
    const rating = review ? number(review.rating) : null;
    imported.add(raw.id);
    rows.push({
      legacyId: raw.id, legacyCustomerId: raw.customer_id, code, legacyStatus: status, serviceType: text(raw.service_type) || null, scheduledAt,
      partnerName: text(raw.partner_name) || null, patientName: text(raw.name_patient) || '-', items: itemsByOrder.get(raw.id) ?? [], totalOrder: total,
      discount: Math.max(0, number(raw.discount) ?? 0), latitude: number(raw.latitude), longitude: number(raw.longitude),
      reviewRating: rating !== null && rating >= 1 && rating <= 5 ? Math.round(rating) : null, reviewNotes: review ? text(review.notes) || null : null,
      createdAt: date(raw.created_at) ?? scheduledAt,
    });
  }
  const reviewsAttached = rows.filter((row) => row.reviewRating !== null).length;
  const reviewsOrphan = reviews.filter((review) => !imported.has(review.order_id)).length;
  return { rows, skipped, skippedIds, reviewsAttached, reviewsOrphan };
}

// ─── Vouchers ──────────────────────────────────────────────────────────────────────────────────────────────────

export type VoucherImport = { legacyId: number; code: string; name: string; type: 'AMOUNT' | 'PERCENTAGE'; value: number; minimumOrder: number | null; expiresAt: Date };

/** Laravel does not keep codes unique; the one that lasts longest wins, the others are reported. */
export function planVouchers(raws: RawVoucher[]) {
  const skipped: Reasoned = {};
  const best = new Map<string, VoucherImport>();
  for (const raw of [...raws].sort((a, b) => a.id - b.id)) {
    const code = text(raw.code).toUpperCase();
    const type = text(raw.type).toLowerCase() === 'percentage' ? 'PERCENTAGE' : text(raw.type).toLowerCase() === 'amount' ? 'AMOUNT' : null;
    const value = number(raw.discount);
    const expiresAt = date(raw.expired_at);
    if (!/^[A-Z0-9_-]{3,30}$/.test(code)) { tally(skipped, 'CODE_INVALID'); continue; }
    if (!type) { tally(skipped, 'TYPE_UNKNOWN'); continue; }
    if (value === null || value <= 0 || (type === 'PERCENTAGE' && value > 100)) { tally(skipped, 'VALUE_INVALID'); continue; }
    if (!expiresAt) { tally(skipped, 'EXPIRY_INVALID'); continue; }
    const candidate: VoucherImport = { legacyId: raw.id, code, name: text(raw.name) || code, type, value, minimumOrder: number(raw.minimum_order) ?? null, expiresAt };
    const current = best.get(code);
    if (current) { tally(skipped, 'CODE_DUPLICATE'); if (candidate.expiresAt > current.expiresAt) best.set(code, candidate); continue; }
    best.set(code, candidate);
  }
  return { rows: [...best.values()], skipped };
}

// ─── Wallet ────────────────────────────────────────────────────────────────────────────────────────────────────

export function planBalances(raws: RawBalance[], importedCustomers: Set<number>) {
  const skipped: Reasoned = {};
  const byCustomer = new Map<number, number>();
  for (const raw of raws) {
    const balance = number(raw.balance);
    if (balance === null || balance <= 0) { tally(skipped, 'NO_BALANCE'); continue; }
    if (!importedCustomers.has(raw.customer_id)) { tally(skipped, 'CUSTOMER_NOT_IMPORTED'); continue; }
    byCustomer.set(raw.customer_id, (byCustomer.get(raw.customer_id) ?? 0) + balance);
  }
  const rows = [...byCustomer.entries()].map(([legacyCustomerId, amount]) => ({ legacyCustomerId, amount: Math.round(amount * 100) / 100 }));
  return { rows, skipped, total: Math.round(rows.reduce((sum, row) => sum + row.amount, 0) * 100) / 100 };
}
