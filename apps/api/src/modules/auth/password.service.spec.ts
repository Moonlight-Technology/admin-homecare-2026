import * as bcrypt from 'bcryptjs';
import { PasswordService } from './password.service';

describe('PasswordService with Laravel hashes', () => {
  const service = new PasswordService();

  it('verifies a Laravel $2y$ bcrypt hash and rejects a wrong password', async () => {
    const laravel = bcrypt.hashSync('Laravel-pass-1', 4).replace(/^\$2[ab]\$/, '$2y$');
    expect(laravel.startsWith('$2y$')).toBe(true);
    await expect(service.verify(laravel, 'Laravel-pass-1')).resolves.toBe(true);
    await expect(service.verify(laravel, 'wrong')).resolves.toBe(false);
  });

  it('recognises legacy hashes only', async () => {
    const argon = await service.hash('Some-password-1');
    expect(service.isLegacy(argon)).toBe(false);
    expect(service.isLegacy('$2y$10$abcdefghijklmnopqrstuuabcdefghijklmnopqrstuvwxyz01234')).toBe(true);
    expect(service.isLegacy(null)).toBe(false);
    await expect(service.verify(argon, 'Some-password-1')).resolves.toBe(true);
  });

  it('treats a malformed legacy hash as a failed check, not an error', async () => {
    await expect(service.verify('$2y$10$short', 'x')).resolves.toBe(false);
  });

  it('still answers false for an unknown account', async () => {
    await expect(service.verify(null, 'x')).resolves.toBe(false);
  });
});
