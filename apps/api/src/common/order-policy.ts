import type { Prisma } from '@prisma/client';

type ConfigReader = { get: <T = string>(key: string, fallback?: T) => T | undefined };

/**
 * `ORDER_PAYMENT_MODE=pay_first`: the customer pays before the clinic is asked to approve. The clinic then only sees,
 * and can only act on, a pending order once it is paid. The default `any` keeps every order visible.
 */
export const isPayFirst = (config?: ConfigReader) => config?.get<string>('ORDER_PAYMENT_MODE', 'any') === 'pay_first';

/** Orders a clinic may see in `pay_first` mode: anything past approval, or a pending order that is paid. */
export const CLINIC_VISIBLE: Prisma.OrderWhereInput = { OR: [{ status: { not: 'PENDING_APPROVAL' } }, { paymentStatus: 'PAID' }] };
