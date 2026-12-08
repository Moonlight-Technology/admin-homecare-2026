import { Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { AppError } from '../errors/app-error';
import { PrismaService } from '../../prisma/prisma.service';
import type { CustomerContext } from './auth-context';

/** `typ` keeps the two identities apart: staff routes require `access`, customer routes require this. */
export type CustomerAccessTokenPayload = { sub: string; typ: 'customer-access' };

export const CUSTOMER_PHONE_NOT_VERIFIED = 'CUSTOMER_PHONE_NOT_VERIFIED';

/** Turns a customer access token into the caller's live identity. A suspended customer is refused at once. */
@Injectable()
export class CustomerContextService {
  constructor(
    private readonly jwt: JwtService,
    private readonly prisma: PrismaService,
  ) {}

  async fromAccessToken(token: string): Promise<CustomerContext> {
    let payload: CustomerAccessTokenPayload;
    try {
      payload = await this.jwt.verifyAsync<CustomerAccessTokenPayload>(token);
    } catch {
      throw AppError.unauthorized('The session has expired. Please sign in again.');
    }
    if (payload.typ !== 'customer-access') throw AppError.unauthorized();
    const customer = await this.prisma.customer.findUnique({ where: { id: payload.sub }, select: { id: true, phone: true, name: true, status: true, phoneVerifiedAt: true } });
    if (!customer || customer.status !== 'ACTIVE') throw AppError.unauthorized();
    return { customerId: customer.id, phone: customer.phone, name: customer.name, phoneVerified: Boolean(customer.phoneVerifiedAt) };
  }
}
