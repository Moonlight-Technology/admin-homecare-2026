import { Body, Controller, HttpCode, HttpStatus, Post, Req } from '@nestjs/common';
import { ApiCreatedResponse, ApiNoContentResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CurrentCustomer, Public, RequireCustomer } from '../../common/access/access.decorators';
import type { AuthenticatedRequest, CustomerContext } from '../../common/access/auth-context';
import { auditSource } from '../audit/audit.service';
import { CustomerAuthService, type CustomerSession } from './customer-auth.service';
import { CustomerOtpService } from './customer-otp.service';
import { CustomerLoginDto, CustomerRefreshDto, CustomerRegisterDto, CustomerSendOtpDto, CustomerSessionResponse, CustomerVerifyOtpDto } from './dto/customer.dto';

/**
 * Sessions for the patient app. Login is by phone number; the refresh token travels in the body (a native app has no
 * cookie jar). Customer tokens are refused by every staff route, and staff tokens by every route here.
 */
@ApiTags('Customer auth')
@Controller('customer/auth')
export class CustomerAuthController {
  constructor(
    private readonly auth: CustomerAuthService,
    private readonly otp: CustomerOtpService,
  ) {}

  @Post('register')
  @ApiOperation({
    summary: 'Create a customer account and sign in',
    description: 'Returns a session and an SMS challenge for the phone number. The number stays unverified until the code is confirmed at otp/verify. 409 CUSTOMER_PHONE_TAKEN / CUSTOMER_EMAIL_TAKEN for duplicates. SMS requires a running notification worker and confirmed GoSMS configuration.',
  })
  @Public()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiCreatedResponse({ type: CustomerSessionResponse })
  async register(@Body() body: CustomerRegisterDto, @Req() request: AuthenticatedRequest) {
    const { session, otp, customerId } = await this.auth.register(body, auditSource(request, 'PUBLIC'));
    return { customerId, ...respond(session), otp };
  }

  @Post('login')
  @ApiOperation({ summary: 'Sign in with phone number and password', description: 'The same 401 for an unknown number, a wrong password and a suspended account.' })
  @Public()
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOkResponse({ type: CustomerSessionResponse })
  async login(@Body() body: CustomerLoginDto, @Req() request: AuthenticatedRequest): Promise<CustomerSessionResponse> {
    return respond(await this.auth.login(body.phoneNumber, body.password, auditSource(request, 'PUBLIC'), { deviceId: body.deviceId, deviceName: body.deviceName }));
  }

  @Post('refresh')
  @ApiOperation({
    summary: 'Refresh the customer session',
    description: 'Single use: the old refresh token stops working. Replaying a used token signs the device out (401). Clients must send one refresh at a time and queue other requests behind it.',
  })
  @Public()
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOkResponse({ type: CustomerSessionResponse })
  async refresh(@Body() body: CustomerRefreshDto, @Req() request: AuthenticatedRequest): Promise<CustomerSessionResponse> {
    return respond(await this.auth.refresh(body.refreshToken, auditSource(request, 'PUBLIC')));
  }

  @Post('logout')
  @ApiOperation({ summary: 'Sign out', description: 'Revokes the session on this device. Always 204, even for an unknown token.' })
  @Public()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiNoContentResponse()
  async logout(@Body() body: CustomerRefreshDto, @Req() request: AuthenticatedRequest) {
    await this.auth.logout(body.refreshToken, auditSource(request, 'PUBLIC'));
  }

  @Post('otp/send')
  @ApiOperation({
    summary: 'Send an SMS code to verify a phone number',
    description: 'Defaults to the number on the account; send `phoneNumber` to change it (effective only after verification). Supersedes earlier codes. 429 OTP_RESEND_TOO_SOON (60 s) or OTP_LIMIT_REACHED (5 per hour) carry details.resendAvailableAt. The code is never returned, only sent by SMS.',
  })
  @RequireCustomer()
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  sendOtp(@Body() body: CustomerSendOtpDto, @CurrentCustomer() customer: CustomerContext, @Req() request: AuthenticatedRequest) {
    return this.otp.send(customer.customerId, body.phoneNumber, auditSource(request, 'PUBLIC'));
  }

  @Post('otp/verify')
  @ApiOperation({
    summary: 'Check an SMS code',
    description: 'A correct code marks the number as the customer’s verified phone. Wrong codes answer 422 OTP_INVALID with details.remainingAttempts; after 5 the code is dead (OTP_TOO_MANY_ATTEMPTS).',
  })
  @RequireCustomer()
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  verifyOtp(@Body() body: CustomerVerifyOtpDto, @CurrentCustomer() customer: CustomerContext, @Req() request: AuthenticatedRequest) {
    return this.otp.verify(customer.customerId, body.challengeId, body.code, auditSource(request, 'PUBLIC'));
  }
}

export const respond = (session: CustomerSession): CustomerSessionResponse => ({
  accessToken: session.accessToken,
  expiresIn: session.expiresIn,
  refreshToken: session.refreshToken,
  refreshExpiresIn: Math.floor(session.refreshMaxAgeMs / 1000),
});
