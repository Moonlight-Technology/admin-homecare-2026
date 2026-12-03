import { Injectable } from '@nestjs/common';
import type { OperatingStatus, ProviderType, VerificationStatus } from '@prisma/client';
import type { AuthContext } from '../../common/access/auth-context';
import { AppError } from '../../common/errors/app-error';
import { PrismaService } from '../../prisma/prisma.service';
import { PARTNER_ONLY } from '../auth/auth.service';

type ProviderSummary = { id: string; type: ProviderType; status: OperatingStatus };
type Verifiable = { verificationStatus: VerificationStatus; operatingStatus: OperatingStatus };

export type PartnerMe = {
  /** `phone` is only set once verified by SMS code (`/partner/auth/otp/*`). */
  user: { id: string; email: string; name: string; phone: string | null; phoneVerifiedAt: Date | null };
  /** Decided by the server from the account, not by a toggle in the app (plan §2). */
  accountType: 'FACILITY' | 'PRACTITIONER';
  facility: {
    id: string;
    displayName: string;
    verificationStatus: VerificationStatus;
    operatingStatus: OperatingStatus;
    statusReason: string | null;
    /** The clinic's open/closed switch (`PUT /partner/availability`). */
    acceptingBookings: boolean;
    role: string;
    permissions: string[];
  } | null;
  practitioner: {
    id: string;
    fullName: string;
    verificationStatus: VerificationStatus;
    operatingStatus: OperatingStatus;
    statusReason: string | null;
  } | null;
  /** The bookable provider behind the account; null for a practitioner who only works through clinics. */
  provider: ProviderSummary | null;
  /**
   * Same rule as the public catalog and bookings: verified, operating, and the provider is active.
   * A partner can sign in before this is true (e.g. still under review) but must not receive orders.
   */
  canAcceptOrders: boolean;
};

const providerSelect = { select: { id: true, type: true, status: true } } as const;

@Injectable()
export class PartnerMeService {
  constructor(private readonly prisma: PrismaService) {}

  async me(auth: AuthContext): Promise<PartnerMe> {
    const contact = await this.prisma.user.findUnique({ where: { id: auth.userId }, select: { phone: true, phoneVerifiedAt: true } });
    const user = { id: auth.userId, email: auth.email, name: auth.name, phone: contact?.phone ?? null, phoneVerifiedAt: contact?.phoneVerifiedAt ?? null };

    // A clinic member acts for the clinic, even if they also have a practitioner profile.
    if (auth.facility) {
      const facility = await this.prisma.facility.findUnique({
        where: { id: auth.facility.facilityId },
        select: { id: true, displayName: true, verificationStatus: true, operatingStatus: true, statusReason: true, acceptingBookings: true, provider: providerSelect },
      });
      if (!facility) throw AppError.forbidden(PARTNER_ONLY);
      const { provider, ...details } = facility;
      return {
        user,
        accountType: 'FACILITY',
        facility: { ...details, role: auth.facility.roleCode, permissions: [...auth.facility.permissions].sort() },
        practitioner: null,
        provider,
        canAcceptOrders: canAcceptOrders(details, provider),
      };
    }

    const practitioner = await this.prisma.practitioner.findUnique({
      where: { userId: auth.userId },
      select: { id: true, fullName: true, verificationStatus: true, operatingStatus: true, statusReason: true, provider: providerSelect },
    });
    if (!practitioner) throw AppError.forbidden(PARTNER_ONLY);
    const { provider, ...details } = practitioner;
    return {
      user,
      accountType: 'PRACTITIONER',
      facility: null,
      practitioner: details,
      provider,
      canAcceptOrders: canAcceptOrders(details, provider),
    };
  }
}

const canAcceptOrders = (owner: Verifiable, provider: ProviderSummary | null) =>
  owner.verificationStatus === 'VERIFIED' && owner.operatingStatus === 'ACTIVE' && provider?.status === 'ACTIVE';
