import { Injectable } from '@nestjs/common';
import * as argon2 from 'argon2';
import * as bcrypt from 'bcryptjs';

/** Argon2id with OWASP-recommended parameters (spec §10). */
const OPTIONS = { type: argon2.argon2id, memoryCost: 19_456, timeCost: 2, parallelism: 1 } as const;

export const PASSWORD_MIN_LENGTH = 10;

/** Laravel stores passwords as bcrypt (`$2y$…`); imported customers keep that hash until their first sign-in. */
const BCRYPT = /^\$2[abxy]\$/;

@Injectable()
export class PasswordService {
  /** Hash checked when the email is unknown, so a miss costs the same time as a wrong password. */
  private dummyHash: Promise<string> | null = null;

  hash(password: string) {
    return argon2.hash(password, OPTIONS);
  }

  /** True for a hash that came from Laravel and should be replaced by an Argon2id hash after a successful check. */
  isLegacy(hash: string | null | undefined): hash is string {
    return typeof hash === 'string' && BCRYPT.test(hash);
  }

  async verify(hash: string | null | undefined, password: string): Promise<boolean> {
    if (this.isLegacy(hash)) {
      try {
        // `$2y$` is Laravel's name for the same algorithm as `$2a$`.
        return await bcrypt.compare(password, hash.replace(/^\$2[xy]\$/, '$2a$'));
      } catch {
        return false;
      }
    }
    const target = hash ?? (await (this.dummyHash ??= argon2.hash('nakes-timing-equaliser', OPTIONS)));
    try {
      const valid = await argon2.verify(target, password);
      return Boolean(hash) && valid;
    } catch {
      return false;
    }
  }
}
