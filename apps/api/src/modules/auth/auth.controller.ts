import { Body, Controller, HttpCode, HttpStatus, Post, Req, Res, UseGuards } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiCookieAuth, ApiHeader, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { Public } from '../../common/access/access.decorators';
import type { AuthenticatedRequest } from '../../common/access/auth-context';
import { SameOriginGuard } from '../../common/access/same-origin.guard';
import { isLocalDevOrigin } from '../../common/access/web-origins';
import { auditSource } from '../audit/audit.service';
import { AccountTokensService } from './account-tokens.service';
import { AuthService, type IssuedSession } from './auth.service';
import { AcceptInvitationDto, AccessTokenResponse, ForgotPasswordDto, LoginDto, ResetPasswordDto } from './dto/auth.dto';
import { LOCAL_REFRESH_COOKIE, REFRESH_COOKIE, refreshCookieOptions } from './tokens';

/**
 * The access token is returned in the body and kept in browser memory; the refresh token only ever travels
 * as an HTTP-only cookie scoped to /api/v1/auth. The hosted session is SameSite=Strict; opt-in localhost uses a separate partitioned cookie.
 */
@ApiTags('Auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly accountTokens: AccountTokensService,
    private readonly config: ConfigService,
  ) {}

  @Post('login')
  @ApiOperation({ summary: 'Sign in', description: 'Returns an access JWT and sets the HTTP-only nakes_rt refresh cookie. Keep the access token in memory; send it as Authorization: Bearer <accessToken> on protected requests.' })
  @Public()
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOkResponse({ type: AccessTokenResponse })
  async login(@Body() body: LoginDto, @Req() request: AuthenticatedRequest, @Res({ passthrough: true }) response: Response): Promise<AccessTokenResponse> {
    return this.respond(response, await this.auth.login(body.email, body.password, auditSource(request, 'PUBLIC')), request);
  }

  @Post('refresh')
  @ApiOperation({ summary: 'Refresh the session', description: 'Rotates the nakes_rt cookie and returns a new access JWT. The Origin header must exactly match WEB_ORIGIN. Browser clients must include credentials.' })
  @ApiCookieAuth('refreshCookie')
  @ApiHeader({ name: 'Origin', required: true, description: 'Must exactly match WEB_ORIGIN.' })
  @Public()
  @UseGuards(SameOriginGuard)
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOkResponse({ type: AccessTokenResponse })
  async refresh(@Req() request: AuthenticatedRequest, @Res({ passthrough: true }) response: Response): Promise<AccessTokenResponse> {
    try {
      return this.respond(response, await this.auth.refresh(request.cookies?.[this.cookieName(request)], auditSource(request, 'PUBLIC')), request);
    } catch (error) {
      this.clearCookie(response, request);
      throw error;
    }
  }

  @Post('logout')
  @ApiOperation({ summary: 'Sign out', description: 'Revokes the refresh session and clears its cookie. No response body.' })
  @ApiCookieAuth('refreshCookie')
  @ApiHeader({ name: 'Origin', required: true, description: 'Must exactly match WEB_ORIGIN.' })
  @Public()
  @UseGuards(SameOriginGuard)
  @HttpCode(HttpStatus.NO_CONTENT)
  async logout(@Req() request: AuthenticatedRequest, @Res({ passthrough: true }) response: Response) {
    await this.auth.logout(request.cookies?.[this.cookieName(request)], auditSource(request, 'PUBLIC'));
    this.clearCookie(response, request);
  }

  @Post('forgot-password')
  @Public()
  @HttpCode(HttpStatus.ACCEPTED)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  async forgotPassword(@Body() body: ForgotPasswordDto, @Req() request: AuthenticatedRequest) {
    await this.auth.forgotPassword(body.email, auditSource(request, 'PUBLIC'));
    return { message: 'If the email is registered, a reset link has been sent.' };
  }

  @Post('reset-password')
  @Public()
  @HttpCode(HttpStatus.NO_CONTENT)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  async resetPassword(@Body() body: ResetPasswordDto, @Req() request: AuthenticatedRequest) {
    await this.auth.resetPassword(body.token, body.password, auditSource(request, 'PUBLIC'));
  }

  /** Owner of an admin-created clinic sets their password from the one-time invitation link (spec §5.2). */
  @Post('accept-invitation')
  @Public()
  @HttpCode(HttpStatus.NO_CONTENT)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  async acceptInvitation(@Body() body: AcceptInvitationDto, @Req() request: AuthenticatedRequest) {
    await this.accountTokens.acceptInvitation(body.token, body.password, auditSource(request, 'PUBLIC'));
  }

  private respond(response: Response, session: IssuedSession, request: AuthenticatedRequest): AccessTokenResponse {
    const local = this.isLocal(request);
    response.cookie(this.cookieName(request), session.refreshToken, refreshCookieOptions(this.secureCookies(), session.refreshMaxAgeMs, local));
    return { accessToken: session.accessToken, expiresIn: session.expiresIn };
  }

  private clearCookie(response: Response, request: AuthenticatedRequest) {
    const { maxAge: _maxAge, ...options } = refreshCookieOptions(this.secureCookies(), 0, this.isLocal(request));
    response.clearCookie(this.cookieName(request), options);
  }

  private isLocal(request: AuthenticatedRequest) {
    return isLocalDevOrigin(this.config, request.header('origin'));
  }

  private cookieName(request: AuthenticatedRequest) {
    return this.isLocal(request) ? LOCAL_REFRESH_COOKIE : REFRESH_COOKIE;
  }

  private secureCookies() {
    return this.config.get<boolean>('COOKIE_SECURE', false);
  }
}
