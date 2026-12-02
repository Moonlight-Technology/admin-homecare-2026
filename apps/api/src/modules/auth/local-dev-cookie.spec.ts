import { ConfigService } from '@nestjs/config';
import type { Response } from 'express';
import type { AuthenticatedRequest } from '../../common/access/auth-context';
import { AuthController } from './auth.controller';
import type { AuthService } from './auth.service';
import type { AccountTokensService } from './account-tokens.service';

const session = { accessToken: 'access', expiresIn: 900, refreshToken: 'refresh', refreshMaxAgeMs: 1000 };
const request = (origin: string, cookies: Record<string, string> = {}) => ({ header: () => origin, cookies }) as unknown as AuthenticatedRequest;

describe('local development refresh cookie', () => {
  it('isolates localhost and hosted sessions during login, refresh and logout', async () => {
    const auth = { login: jest.fn().mockResolvedValue(session), refresh: jest.fn().mockResolvedValue(session), logout: jest.fn().mockResolvedValue(undefined) };
    const config = new ConfigService({ ALLOW_LOCALHOST_DEV: true, COOKIE_SECURE: true });
    const controller = new AuthController(auth as unknown as AuthService, {} as AccountTokensService, config);
    const res = { cookie: jest.fn(), clearCookie: jest.fn() } as unknown as Response;
    const local = request('http://localhost:3000', { nakes_rt_local: 'local-token', nakes_rt: 'hosted-token' });
    const hosted = request('https://dev.nakeshomecare.com', { nakes_rt_local: 'local-token', nakes_rt: 'hosted-token' });
    await controller.login({ email: 'a@example.com', password: 'test-password' }, local, res);
    expect(res.cookie).toHaveBeenLastCalledWith('nakes_rt_local', 'refresh', expect.objectContaining({ sameSite: 'none', secure: true, httpOnly: true, partitioned: true }));
    await controller.refresh(local, res);
    expect(auth.refresh).toHaveBeenLastCalledWith('local-token', expect.anything());
    await controller.logout(local, res);
    expect(auth.logout).toHaveBeenLastCalledWith('local-token', expect.anything());
    expect(res.clearCookie).toHaveBeenLastCalledWith('nakes_rt_local', expect.objectContaining({ sameSite: 'none' }));
    await controller.login({ email: 'a@example.com', password: 'test-password' }, hosted, res);
    expect(res.cookie).toHaveBeenLastCalledWith('nakes_rt', 'refresh', expect.objectContaining({ sameSite: 'strict' }));
    await controller.refresh(hosted, res);
    expect(auth.refresh).toHaveBeenLastCalledWith('hosted-token', expect.anything());
  });
});
