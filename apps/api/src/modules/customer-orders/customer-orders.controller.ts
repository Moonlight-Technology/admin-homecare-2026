import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Param, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CurrentCustomer, RequireCustomer } from '../../common/access/access.decorators';
import type { AuthenticatedRequest, CustomerContext } from '../../common/access/auth-context';
import { AppError } from '../../common/errors/app-error';
import { auditSource } from '../audit/audit.service';
import { CustomerOrdersService } from './customer-orders.service';
import { CustomerArchiveQueryDto, CustomerCancelOrderDto, CustomerCreateOrderDto, CustomerOrdersQueryDto, CustomerReviewDto } from './dto/customer-order.dto';

const CODE = /^NK-[0-9]{6}-[A-Z0-9]{6}$/;
const orderCode = (value: string) => {
  if (!CODE.test(value)) throw AppError.notFound();
  return value;
};

@ApiTags('Customer: Orders')
@ApiBearerAuth()
@Controller('customer/orders')
export class CustomerOrdersController {
  constructor(private readonly orders: CustomerOrdersService) {}

  @Post()
  @ApiOperation({
    summary: 'Book a visit',
    description: 'Checks the clinic, services, mode, schedule, capacity and prices again on the server, then creates the order as PENDING_APPROVAL. Requires a verified phone. Reusing an Idempotency-Key with the same payload returns the same order. With ORDER_PAYMENT_MODE=pay_first the clinic only sees the order once it is paid.',
  })
  @RequireCustomer({ requireVerifiedPhone: true })
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ApiHeader({ name: 'Idempotency-Key', required: true, description: '8–50 characters, new per booking attempt; a retry reuses it.' })
  create(@Body() body: CustomerCreateOrderDto, @CurrentCustomer() customer: CustomerContext, @Headers('idempotency-key') idempotencyKey: string | undefined) {
    if (!idempotencyKey || !/^[A-Za-z0-9._:-]{8,50}$/.test(idempotencyKey)) {
      throw AppError.unprocessable('VALIDATION_FAILED', 'An Idempotency-Key header of 8–50 characters is required.', { fields: { 'Idempotency-Key': ['header is required'] } });
    }
    return this.orders.create(customer.customerId, body, idempotencyKey);
  }

  @Get()
  @ApiOperation({ summary: 'The customer’s orders in one tab', description: 'Every order is in exactly one tab; `counts` has the size of each tab.' })
  @RequireCustomer()
  list(@CurrentCustomer() customer: CustomerContext, @Query() query: CustomerOrdersQueryDto) {
    return this.orders.list(customer.customerId, query);
  }

  @Get('archive')
  @ApiOperation({ summary: 'Finished orders imported from Laravel', description: 'Read-only history. Codes are the old invoice numbers. They are not orders of this system: no payment, tracking, cancel or review.' })
  @RequireCustomer()
  archive(@CurrentCustomer() customer: CustomerContext, @Query() query: CustomerArchiveQueryDto) {
    return this.orders.archive(customer.customerId, query);
  }

  @Get('archive/:code')
  @RequireCustomer()
  archiveDetail(@CurrentCustomer() customer: CustomerContext, @Param('code') code: string) {
    return this.orders.archiveDetail(customer.customerId, code.slice(0, 100));
  }

  @Get(':code')
  @RequireCustomer()
  detail(@CurrentCustomer() customer: CustomerContext, @Param('code') code: string) {
    return this.orders.detail(customer.customerId, orderCode(code));
  }

  @Post(':code/payment')
  @ApiOperation({ summary: 'Start or resume the payment', description: 'Returns the Midtrans Snap token and redirect URL. An open attempt is reused, so a retry never starts a second charge. The order is marked paid only by the verified Midtrans notification.' })
  @RequireCustomer({ requireVerifiedPhone: true })
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  pay(@CurrentCustomer() customer: CustomerContext, @Param('code') code: string, @Req() request: AuthenticatedRequest) {
    return this.orders.startPayment(customer.customerId, orderCode(code), auditSource(request, 'PUBLIC'));
  }

  @Get(':code/payment')
  @RequireCustomer()
  payment(@CurrentCustomer() customer: CustomerContext, @Param('code') code: string) {
    return this.orders.paymentStatus(customer.customerId, orderCode(code));
  }

  @Get(':code/tracking')
  @ApiOperation({ summary: 'Visit progress and the practitioner’s last position', description: 'Last reported position only while travelling (EN_ROUTE); no track history. Poll it.' })
  @RequireCustomer()
  tracking(@CurrentCustomer() customer: CustomerContext, @Param('code') code: string) {
    return this.orders.tracking(customer.customerId, orderCode(code));
  }

  @Post(':code/cancel')
  @ApiOperation({ summary: 'Cancel before the clinic approves', description: 'Only while the order is PENDING_APPROVAL. A paid order gets a full refund queued. After approval: 409 CUSTOMER_CANCEL_NOT_ALLOWED, contact the clinic.' })
  @RequireCustomer()
  @HttpCode(HttpStatus.OK)
  cancel(@CurrentCustomer() customer: CustomerContext, @Param('code') code: string, @Body() body: CustomerCancelOrderDto, @Req() request: AuthenticatedRequest) {
    return this.orders.cancel(customer.customerId, orderCode(code), body, auditSource(request, 'PUBLIC'));
  }

  @Post(':code/review')
  @ApiOperation({ summary: 'Rate a completed visit', description: 'One review per completed order, rating 1 to 5 and an optional note. 409 REVIEW_NOT_ALLOWED before the visit is completed, 409 ALREADY_REVIEWED the second time.' })
  @RequireCustomer()
  review(@CurrentCustomer() customer: CustomerContext, @Param('code') code: string, @Body() body: CustomerReviewDto, @Req() request: AuthenticatedRequest) {
    return this.orders.review(customer.customerId, orderCode(code), body, auditSource(request, 'PUBLIC'));
  }
}
