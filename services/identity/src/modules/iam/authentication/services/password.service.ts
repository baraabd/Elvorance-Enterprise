import * as argon2 from 'argon2';
import { randomBytes } from 'node:crypto';
import { AppError } from '@elvorance/service-kit';
const options = { type: argon2.argon2id, memoryCost: 19_456, timeCost: 2, parallelism: 1 };
export class PasswordService {
  private constructor(private readonly dummyHash: string) {}
  static async create(): Promise<PasswordService> {
    return new PasswordService(await argon2.hash(randomBytes(32).toString('base64url'), options));
  }
  assertNew(value: unknown): asserts value is string {
    if (typeof value !== 'string' || value.length < 14 || value.length > 128 || /\0/u.test(value))
      throw new AppError(400, 'PASSWORD_POLICY', 'Use a password of 14 to 128 characters.');
  }
  async hash(value: unknown): Promise<string> {
    this.assertNew(value);
    return argon2.hash(value, options);
  }
  async verify(hash: string | null | undefined, plain: unknown): Promise<boolean> {
    const bounded = typeof plain === 'string' && plain.length <= 128 && !/\0/u.test(plain);
    try {
      const valid = await argon2.verify(
        hash || this.dummyHash,
        bounded ? plain : 'invalid-password',
      );
      return Boolean(valid && hash && bounded);
    } catch {
      return false;
    }
  }
}
