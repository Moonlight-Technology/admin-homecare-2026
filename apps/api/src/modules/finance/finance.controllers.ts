import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CurrentFacility, Public, RequireFacility, RequirePlatform } from '../../common/access/access.decorators';
import type { AuthenticatedRequest, FacilityScope } from '../../common/access/auth-context';
import { PaginationQueryDto } from '../../common/dto/pagination.dto';
import { AppError } from '../../common/errors/app-error';
import { PrismaService } from '../../prisma/prisma.service';
import { auditSource } from '../audit/audit.service';
import { BookingKeyGuard } from '../orders/booking-key.guard';
import { FACILITY_PERMISSIONS as CLINIC, PLATFORM_PERMISSIONS as PLATFORM } from '../users-access/permissions.catalog';
import { ApproveWithdrawalDto, CompleteRefundDto, CreateWithdrawalDto, FinanceSettingsDto, RefundQueryDto, RejectWithdrawalDto, WithdrawalQueryDto } from './dto/finance.dto';
import { FinanceSettingsService } from './finance-settings.service';
import { LedgerService } from './ledger.service';
import { PaymentsService, type MidtransNotification } from './payments.service';
import { RefundsService } from './refunds.service';
import { WithdrawalsService } from './withdrawals.service';

const clinicSource = (request: AuthenticatedRequest) => ({ ...auditSource(request, 'FACILITY'), actorId: request.auth!.userId });
const platformSource = (request: AuthenticatedRequest) => auditSource(request, 'PLATFORM');

/** Wallet of the signed-in clinic's provider (practitioners get the same routes in phase 6). */
@ApiTags('Partner: Wallet')
@ApiBearerAuth()
@Controller('partner')
export class PartnerWalletController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
    private readonly withdrawals: WithdrawalsService,
  ) {}

  private async providerId(scope: FacilityScope) {
    const provider = await this.prisma.provider.findUnique({ where: { facilityId: scope.facilityId }, select: { id: true } });
    if (!provider) throw AppError.notFound();
    return provider.id;
  }

  @Get('wallet')
  @ApiOperation({ summary: 'Wallet balance', description: '`available` can be withdrawn now; `pendingWithdrawal` is held for a request under review; `balance` is both. Amounts are decimal strings.' })
  @RequireFacility(CLINIC.walletRead)
  async wallet(@CurrentFacility() scope: FacilityScope) {
    return this.ledger.summary(await this.providerId(scope));
  }

  @Get('wallet/ledger')
  @ApiOperation({ summary: 'Wallet history', description: 'Earnings and commission per completed, paid order, plus withdrawal holds and releases. Newest first.' })
  @RequireFacility(CLINIC.walletRead)
  async history(@CurrentFacility() scope: FacilityScope, @Query() query: PaginationQueryDto) {
    return this.ledger.list(await this.providerId(scope), query);
  }

  @Get('withdrawals')
  @ApiOperation({ summary: 'My withdrawal requests' })
  @RequireFacility(CLINIC.walletRead)
  async list(@CurrentFacility() scope: FacilityScope, @Query() query: PaginationQueryDto) {
    return this.withdrawals.listForProvider(await this.providerId(scope), query);
  }

  @Post('withdrawals')
  @ApiOperation({
    summary: 'Request a withdrawal',
    description: 'Holds the amount at once. 422 WITHDRAWAL_BELOW_MINIMUM / INSUFFICIENT_BALANCE, 409 WITHDRAWAL_PENDING while another request is under review. The account number is stored encrypted and returned masked.',
  })
  @RequireFacility(CLINIC.walletWithdraw)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  async request(@CurrentFacility() scope: FacilityScope, @Body() body: CreateWithdrawalDto, @Req() request: AuthenticatedRequest) {
    return this.withdrawals.request(await this.providerId(scope), body, clinicSource(request), scope.facilityId);
  }
}

/** Commission settings and payout review for platform finance staff. */
@ApiTags('Admin: Finance')
@ApiBearerAuth()
@Controller('admin')
export class AdminFinanceController {
  constructor(
    private readonly settings: FinanceSettingsService,
    private readonly withdrawals: WithdrawalsService,
    private readonly refunds: RefundsService,
  ) {}

  @Get('finance/settings')
  @ApiOperation({ summary: 'Commission percent and minimum withdrawal' })
  @RequirePlatform(PLATFORM.financeRead)
  getSettings() {
    return this.settings.get();
  }

  @Put('finance/settings')
  @ApiOperation({ summary: 'Change commission and minimum withdrawal', description: 'Applies to orders settled afterwards; earlier ledger entries keep the percent they used.' })
  @RequirePlatform(PLATFORM.financeManage)
  updateSettings(@Body() body: FinanceSettingsDto, @Req() request: AuthenticatedRequest) {
    return this.settings.update(body, platformSource(request));
  }

  @Get('withdrawals')
  @ApiOperation({ summary: 'Withdrawal requests', description: 'Oldest first when filtering PENDING. Account numbers are masked; use reveal to see one.' })
  @RequirePlatform(PLATFORM.financeRead)
  list(@Query() query: WithdrawalQueryDto) {
    return this.withdrawals.listAll(query);
  }

  @Post('withdrawals/:id/reveal')
  @ApiOperation({ summary: 'Show the full bank account number', description: 'Audited. Needed to make the transfer.' })
  @RequirePlatform(PLATFORM.financeManage)
  @HttpCode(HttpStatus.OK)
  reveal(@Param('id', ParseUUIDPipe) id: string, @Req() request: AuthenticatedRequest) {
    return this.withdrawals.reveal(id, platformSource(request));
  }

  @Post('withdrawals/:id/approve')
  @ApiOperation({ summary: 'Mark a withdrawal as paid', description: 'Call after the bank transfer was made; the reference is recorded. 409 WITHDRAWAL_NOT_PENDING when already reviewed.' })
  @RequirePlatform(PLATFORM.financeManage)
  @HttpCode(HttpStatus.OK)
  approve(@Param('id', ParseUUIDPipe) id: string, @Body() body: ApproveWithdrawalDto, @Req() request: AuthenticatedRequest) {
    return this.withdrawals.markPaid(id, body.transferReference, platformSource(request));
  }

  @Post('withdrawals/:id/reject')
  @ApiOperation({ summary: 'Reject a withdrawal', description: 'Releases the held amount back to the wallet.' })
  @RequirePlatform(PLATFORM.financeManage)
  @HttpCode(HttpStatus.OK)
  reject(@Param('id', ParseUUIDPipe) id: string, @Body() body: RejectWithdrawalDto, @Req() request: AuthenticatedRequest) {
    return this.withdrawals.reject(id, body.reason, platformSource(request));
  }

  @Get('refunds')
  @ApiOperation({ summary: 'Refunds owed to customers', description: 'A paid order that was rejected, cancelled or expired queues a full refund (oldest first when filtering PENDING). Refund it in the Midtrans dashboard, then record it here.' })
  @RequirePlatform(PLATFORM.financeRead)
  listRefunds(@Query() query: RefundQueryDto) {
    return this.refunds.list(query);
  }

  @Post('refunds/:id/complete')
  @ApiOperation({ summary: 'Record that a refund was made', description: 'Stores the Midtrans reference and marks the order REFUNDED. 409 REFUND_ALREADY_DONE when repeated.' })
  @RequirePlatform(PLATFORM.financeManage)
  @HttpCode(HttpStatus.OK)
  completeRefund(@Param('id', ParseUUIDPipe) id: string, @Body() body: CompleteRefundDto, @Req() request: AuthenticatedRequest) {
    return this.refunds.complete(id, body.reference, platformSource(request));
  }
}

@ApiTags('Payments')
@Controller()
export class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  @Post('bookings/:code/payment')
  @ApiBearerAuth('bookingKey')
  @ApiOperation({ summary: 'Start a Midtrans Snap payment for an order', description: 'Server-to-server with BOOKINGS_API_KEY. Returns the Snap token to open in the customer app; a retry returns the still-open attempt. 503 PAYMENTS_DISABLED without MIDTRANS_SERVER_KEY.' })
  @Public()
  @UseGuards(BookingKeyGuard)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  start(@Param('code') code: string, @Req() request: AuthenticatedRequest) {
    return this.payments.start(code, auditSource(request, 'PUBLIC'));
  }

  @Post('payments/midtrans/notification')
  @ApiOperation({ summary: 'Midtrans payment notification', description: 'Called by Midtrans. Verified with the SHA512 signature; an order is marked PAID only from here.' })
  @Public()
  @HttpCode(HttpStatus.OK)
  notification(@Body() body: MidtransNotification, @Req() request: AuthenticatedRequest) {
    return this.payments.handleNotification(body ?? {}, auditSource(request, 'PUBLIC'));
  }
}
