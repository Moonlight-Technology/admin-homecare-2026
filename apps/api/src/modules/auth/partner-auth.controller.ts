import { Body, Controller, HttpCode, HttpStatus, Post, Req } from '@nestjs/common';
import { ApiNoContentResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Authenticated, CurrentAuth, Public } from '../../common/access/access.decorators';
import type { AuthContext, AuthenticatedRequest } from '../../common/access/auth-context';
import { auditSource } from '../audit/audit.service';
import { AuthService, type IssuedSession } from './auth.service';
import { PartnerLoginDto, PartnerRefreshDto, PartnerSessionResponse, SendOtpDto, VerifyOtpDto } from './dto/auth.dto';
import { OtpService } from './otp.service';

/**
 * Sessions for the partner mobile app (clinics and practitioners). A native app has no cookie jar or Origin, so
 * the refresh token travels in the body instead of the web's HTTP-only cookie. Rotation and reuse detection are
 * the same as the web; MOBILE tokens are rejected by /auth/refresh and WEB tokens by this controller.
 */
@ApiTags('Partner auth')
@Controller('partner/auth')
export class PartnerAuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly otp: OtpService,
  ) {}

  @Post('login')
  @ApiOperation({ summary: 'Sign in to the partner app', description: 'Only accounts with an active clinic membership or a practitioner profile. Returns 403 FORBIDDEN for other valid accounts.' })
  @Public()
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOkResponse({ type: PartnerSessionResponse })
  async login(@Body() body: PartnerLoginDto, @Req() request: AuthenticatedRequest): Promise<PartnerSessionResponse> {
    const device = { deviceId: body.deviceId, deviceName: body.deviceName };
    return respond(await this.auth.login(body.email, body.password, auditSource(request, 'PUBLIC'), 'MOBILE', device));
  }

  @Post('refresh')
  @ApiOperation({
    summary: 'Refresh the partner session',
    description: 'Single use: the old refresh token stops working. Replaying a used token signs the device out (401). Clients must send one refresh at a time and queue other requests behind it.',
  })
  @Public()
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOkResponse({ type: PartnerSessionResponse })
  async refresh(@Body() body: PartnerRefreshDto, @Req() request: AuthenticatedRequest): Promise<PartnerSessionResponse> {
    return respond(await this.auth.refresh(body.refreshToken, auditSource(request, 'PUBLIC'), 'MOBILE'));
  }

  @Post('otp/send')
  @ApiOperation({
    summary: 'Send an SMS code to verify a phone number',
    description: 'Signed-in partners only. Supersedes earlier codes. 429 OTP_RESEND_TOO_SOON (60 s) or OTP_LIMIT_REACHED (5 per hour) carry details.resendAvailableAt. The code is sent by SMS when the notification worker and confirmed GoSMS configuration are enabled.',
  })
  @Authenticated()
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  sendOtp(@Body() body: SendOtpDto, @CurrentAuth() auth: AuthContext, @Req() request: AuthenticatedRequest) {
    return this.otp.send(auth.userId, body.phone, body.purpose, auditSource(request, 'PUBLIC'));
  }

  @Post('otp/verify')
  @ApiOperation({
    summary: 'Check an SMS code',
    description: 'A correct code marks the number as the account’s verified phone. Wrong codes answer 422 OTP_INVALID with details.remainingAttempts; after 5 the code is dead (OTP_TOO_MANY_ATTEMPTS).',
  })
  @Authenticated()
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  verifyOtp(@Body() body: VerifyOtpDto, @CurrentAuth() auth: AuthContext, @Req() request: AuthenticatedRequest) {
    return this.otp.verify(auth.userId, body.challengeId, body.code, auditSource(request, 'PUBLIC'));
  }

  @Post('logout')
  @ApiOperation({ summary: 'Sign out of the partner app', description: 'Revokes the session on this device. Always 204, even for an unknown token.' })
  @Public()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiNoContentResponse()
  async logout(@Body() body: PartnerRefreshDto, @Req() request: AuthenticatedRequest) {
    await this.auth.logout(body.refreshToken, auditSource(request, 'PUBLIC'), 'MOBILE');
  }
}

export const respond = (session: IssuedSession): PartnerSessionResponse => ({
  accessToken: session.accessToken,
  expiresIn: session.expiresIn,
  refreshToken: session.refreshToken,
  refreshExpiresIn: Math.floor(session.refreshMaxAgeMs / 1000),
});
