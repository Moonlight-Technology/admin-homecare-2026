import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AppError } from '../../common/errors/app-error';
import { maskName } from '../../common/mask';
import { paginate, skipTake } from '../../common/dto/pagination.dto';
import { PrismaService } from '../../prisma/prisma.service';
import type { PublicFacilityQueryDto, PublicOfferingQueryDto, PublicReviewsQueryDto } from './dto/offering.dto';

/**
 * Only verified, active clinics with an active provider are public; a suspended clinic disappears with all its
 * offerings at once (spec §5.1 step 7, AC-FAC-05) without touching the offerings themselves.
 */
const PUBLIC_FACILITY: Prisma.FacilityWhereInput = { verificationStatus: 'VERIFIED', operatingStatus: 'ACTIVE', provider: { status: 'ACTIVE' } };

const liveOffering = (mode?: 'ON_SITE' | 'HOMECARE', categoryId?: string): Prisma.ServiceOfferingWhereInput => ({
  status: 'PUBLISHED',
  masterService: { active: true, deletedAt: null, ...(categoryId ? { categoryId } : {}) },
  modes: { some: { enabled: true, ...(mode ? { mode } : {}) } },
});

/** Public fields only: no owner, verification history, internal reasons, or documents. */
const publicFacilitySelect = {
  id: true,
  displayName: true,
  phone: true,
  addressLine: true,
  regionCode: true,
  postalCode: true,
  latitude: true,
  longitude: true,
  timezone: true,
  /** False while the clinic has switched itself to closed; it stays listed but takes no new bookings. */
  acceptingBookings: true,
  facilityType: { select: { id: true, code: true, name: true } },
  clinicClass: { select: { id: true, code: true, name: true } },
  capabilities: { select: { capability: { select: { id: true, code: true, name: true } } } },
} satisfies Prisma.FacilitySelect;

type PublicFacilityRow = Prisma.FacilityGetPayload<{ select: typeof publicFacilitySelect }>;

const presentFacility = ({ capabilities, latitude, longitude, ...facility }: PublicFacilityRow) => ({
  ...facility,
  latitude: latitude === null ? null : Number(latitude),
  longitude: longitude === null ? null : Number(longitude),
  capabilities: capabilities.map((entry) => entry.capability),
});

/** Average and count of the reviews of each clinic, in one query. A clinic without reviews has no average. */
async function ratingsOf(prisma: PrismaService, facilityIds: string[]) {
  if (!facilityIds.length) return new Map<string, { average: number | null; count: number }>();
  const rows = await prisma.review.groupBy({ by: ['facilityId'], where: { facilityId: { in: facilityIds } }, _avg: { rating: true }, _count: { _all: true } });
  return new Map(rows.map((row) => [row.facilityId!, { average: row._avg.rating === null ? null : Math.round(row._avg.rating * 10) / 10, count: row._count._all }]));
}

const NO_RATING = { average: null, count: 0 };

/** Customer-facing discovery contract (spec §8): the mobile app reads this; it never writes. */
@Injectable()
export class PublicCatalogService {
  constructor(private readonly prisma: PrismaService) {}

  async facilities(query: PublicFacilityQueryDto) {
    const where: Prisma.FacilityWhereInput = {
      ...PUBLIC_FACILITY,
      ...(query.facilityTypeId ? { facilityTypeId: query.facilityTypeId } : {}),
      ...(query.clinicClassId ? { clinicClassId: query.clinicClassId } : {}),
      ...(query.capabilityId ? { capabilities: { some: { capabilityId: query.capabilityId } } } : {}),
      ...(query.regionCode ? { regionCode: { startsWith: query.regionCode } } : {}),
      // A clinic is listed once it has something to book, in the requested mode/category when given.
      provider: { status: 'ACTIVE', offerings: { some: liveOffering(query.mode, query.categoryId) } },
      ...(query.search ? { OR: [{ displayName: { contains: query.search, mode: 'insensitive' } }, { addressLine: { contains: query.search, mode: 'insensitive' } }, { provider: { offerings: { some: { ...liveOffering(query.mode), name: { contains: query.search, mode: 'insensitive' } } } } }] } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.facility.findMany({
        where,
        orderBy: { displayName: query.sortOrder === 'desc' ? 'desc' : 'asc' },
        ...skipTake(query),
        select: { ...publicFacilitySelect, provider: { select: { offerings: { where: liveOffering(query.mode), select: { modes: { where: { enabled: true }, select: { mode: true } } } } } } },
      }),
      this.prisma.facility.count({ where }),
    ]);
    const ratings = await ratingsOf(this.prisma, items.map((item) => item.id));
    return paginate(items.map(({ provider, ...facility }) => {
      const offerings = provider?.offerings ?? [];
      return { ...presentFacility(facility), rating: ratings.get(facility.id) ?? NO_RATING, offeringCount: offerings.length, modes: [...new Set(offerings.flatMap((offering) => offering.modes.map((entry) => entry.mode)))].sort() };
    }), total, query);
  }

  async facility(id: string) {
    const facility = await this.prisma.facility.findFirst({ where: { id, ...PUBLIC_FACILITY }, select: publicFacilitySelect });
    if (!facility) throw AppError.notFound();
    const rating = (await ratingsOf(this.prisma, [facility.id])).get(facility.id) ?? NO_RATING;
    return { ...presentFacility(facility), rating };
  }

  /** What customers said about a clinic: rating and note, newest first, with the reviewer's name masked. */
  async reviews(facilityId: string, query: PublicReviewsQueryDto) {
    await this.facility(facilityId);
    const where = { facilityId };
    const [items, total] = await Promise.all([
      this.prisma.review.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], ...skipTake(query), select: { id: true, rating: true, notes: true, createdAt: true, customer: { select: { name: true } } } }),
      this.prisma.review.count({ where }),
    ]);
    return paginate(items.map((review) => ({ id: review.id, rating: review.rating, notes: review.notes, createdAt: review.createdAt, customerName: maskName(review.customer.name) })), total, query);
  }

  /**
   * Practitioners a clinic offers: verified, active, with an active affiliation that has started and not ended.
   * Name and type only; contact details and credentials are never public.
   */
  async practitioners(facilityId: string, now = new Date()) {
    await this.facility(facilityId);
    const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const affiliations = await this.prisma.practitionerAffiliation.findMany({
      where: {
        facilityId,
        status: 'ACTIVE',
        AND: [{ OR: [{ startDate: null }, { startDate: { lte: today } }] }, { OR: [{ endDate: null }, { endDate: { gte: today } }] }],
        practitioner: { verificationStatus: 'VERIFIED', operatingStatus: 'ACTIVE' },
      },
      orderBy: { practitioner: { fullName: 'asc' } },
      select: { practitioner: { select: { id: true, fullName: true, practitionerType: { select: { id: true, code: true, name: true } } } } },
    });
    return { items: affiliations.map((affiliation) => affiliation.practitioner) };
  }

  /** Published offerings with their bookable modes and the price that applies to each mode. */
  async offerings(facilityId: string, query: PublicOfferingQueryDto) {
    await this.facility(facilityId);
    const offerings = await this.prisma.serviceOffering.findMany({
      where: { provider: { facilityId }, ...liveOffering(query.mode) },
      orderBy: [{ masterService: { category: { sortOrder: 'asc' } } }, { name: 'asc' }],
      select: {
        id: true,
        name: true,
        description: true,
        preparationNote: true,
        terms: true,
        basePrice: true,
        currency: true,
        durationMinutes: true,
        masterService: { select: { id: true, code: true, name: true, category: { select: { id: true, slug: true, name: true } } } },
        modes: { where: { enabled: true, ...(query.mode ? { mode: query.mode } : {}) }, orderBy: { mode: 'asc' }, select: { mode: true, priceOverride: true, visitFee: true } },
      },
    });
    return {
      items: offerings.map(({ modes, ...offering }) => ({
        ...offering,
        modes: modes.map((mode) => ({ mode: mode.mode, price: (mode.priceOverride ?? offering.basePrice).toFixed(2), visitFee: mode.visitFee?.toFixed(2) ?? null })),
      })),
    };
  }
}
