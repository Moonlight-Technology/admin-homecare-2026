import type { ConfigService } from '@nestjs/config';

export const LOCAL_DEV_ORIGIN = 'http://localhost:3000';

export function isLocalDevOrigin(config: ConfigService, origin?: string): boolean {
  const enabled = config.get<boolean | string>('ALLOW_LOCALHOST_DEV');
  return (enabled === true || enabled === 'true') && origin === LOCAL_DEV_ORIGIN;
}

export function allowedWebOrigins(config: ConfigService): string[] {
  const web = config.getOrThrow<string>('WEB_ORIGIN');
  return isLocalDevOrigin(config, LOCAL_DEV_ORIGIN) && web !== LOCAL_DEV_ORIGIN ? [web, LOCAL_DEV_ORIGIN] : [web];
}
