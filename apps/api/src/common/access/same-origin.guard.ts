import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import { AppError } from '../errors/app-error';
import { allowedWebOrigins } from './web-origins';

/**
 * CSRF protection for the cookie-authenticated endpoints (refresh, logout): the browser must send an Origin
 * matching an explicitly allowed web origin. The temporary localhost exception is opt-in and dev-server only.
 */
@Injectable()
export class SameOriginGuard implements CanActivate {
  constructor(private readonly config: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const origin = context.switchToHttp().getRequest<Request>().header('origin');
    if (origin && allowedWebOrigins(this.config).includes(origin)) return true;
    throw AppError.forbidden('Cross-origin request rejected.');
  }
}
