import { ConfigService } from '@nestjs/config';
import type { ExecutionContext } from '@nestjs/common';
import { SameOriginGuard } from './same-origin.guard';
import { allowedWebOrigins } from './web-origins';
import { refreshCookieOptions } from '../../modules/auth/tokens';
import { validateEnv } from '../../config/env.validation';

const web = 'https://dev.nakeshomecare.com';
const base = { DATABASE_URL: 'postgresql://test', WEB_ORIGIN: web, API_PUBLIC_URL: 'https://dev.nakeshomecare.com/api/v1', JWT_ACCESS_SECRET: 'a'.repeat(32), STORAGE_SIGNING_SECRET: 'b'.repeat(32), CREDENTIAL_ENCRYPTION_KEY: 'c'.repeat(32), COOKIE_SECURE: 'true', NODE_ENV: 'production', STORAGE_DRIVER: 'minio', S3_ENDPOINT: 'http://minio:9000', S3_BUCKET: 'test', S3_ACCESS_KEY_ID: 'test', S3_SECRET_ACCESS_KEY: 'test' };
const context = (origin?: string) => ({ switchToHttp: () => ({ getRequest: () => ({ header: () => origin }) }) }) as unknown as ExecutionContext;

describe('optional localhost browser access', () => {
  it('keeps localhost disabled by default', () => {
    const config = new ConfigService(base);
    expect(allowedWebOrigins(config)).toEqual([web]);
    expect(() => new SameOriginGuard(config).canActivate(context('http://localhost:3000'))).toThrow();
    expect(refreshCookieOptions(true, 1000).sameSite).toBe('strict');
  });
  it('only allows the exact opt-in localhost origin for CORS and refresh guard', () => {
    const config = new ConfigService({ ...base, ALLOW_LOCALHOST_DEV: 'true' });
    expect(allowedWebOrigins(config)).toEqual([web, 'http://localhost:3000']);
    expect(new SameOriginGuard(config).canActivate(context(web))).toBe(true);
    expect(new SameOriginGuard(config).canActivate(context('http://localhost:3000'))).toBe(true);
    for (const origin of ['http://localhost:3001', 'http://localhost:3000.evil.test', 'https://evil.test', undefined]) {
      expect(() => new SameOriginGuard(config).canActivate(context(origin))).toThrow();
    }
  });
  it('enables cross-site cookies only when requested, with secure cookies required', () => {
    expect(refreshCookieOptions(true, 1000, true)).toMatchObject({ sameSite: 'none', secure: true, httpOnly: true, partitioned: true });
    expect(() => validateEnv({ ...base, ALLOW_LOCALHOST_DEV: 'true', COOKIE_SECURE: 'false', NODE_ENV: 'development' })).toThrow();
    expect(() => validateEnv({ ...base, ALLOW_LOCALHOST_DEV: 'yes' })).toThrow();
    expect(() => validateEnv({ ...base, WEB_ORIGIN: 'https://admin.nakeshomecare.com', ALLOW_LOCALHOST_DEV: 'true' })).toThrow();
    expect(() => validateEnv({ ...base, API_PUBLIC_URL: 'https://api.nakeshomecare.com/api/v1', ALLOW_LOCALHOST_DEV: 'true' })).toThrow();
    expect(validateEnv({ ...base, ALLOW_LOCALHOST_DEV: 'true' }).ALLOW_LOCALHOST_DEV).toBe(true);
  });
});
