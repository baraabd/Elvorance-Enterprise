import { randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import * as argon2 from 'argon2';
import { AppError } from '@elvorance/service-kit';
export const OTP_HASH_PREFIX = 'otp-v4:';
export const WHATSAPP_LOGIN_CHALLENGE_PREFIX = 'wa_login_';
export const WHATSAPP_RECOVERY_CHALLENGE_PREFIX = 'wa_reset_';
export function assertOtpChallengeId(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{16,256}$/u.test(value))
    throw new AppError(400, 'AUTH_OTP_INVALID', 'The verification code is invalid or expired.');
}
export function assertOtpCode(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !/^[0-9]{6}$/u.test(value))
    throw new AppError(400, 'AUTH_OTP_INVALID', 'The verification code is invalid or expired.');
}
export function isAnonymousWhatsAppChallenge(value: string): boolean {
  return /^(?:wa_login_|wa_reset_)[A-Za-z0-9_-]{32}$/u.test(value);
}
export function generateChallengeId(prefix = ''): string {
  return prefix + randomBytes(24).toString('base64url');
}
export function generateNumericCode(): string {
  return randomInt(1_000_000).toString().padStart(6, '0');
}
/** The pinned reference's Argon2id profile, with an Elvorance domain separator. */
export async function hashOtpCode(code: string, id: string, secret: string): Promise<string> {
  assertOtpChallengeId(id);
  assertOtpCode(code);
  if (typeof secret !== 'string' || Buffer.byteLength(secret) < 32)
    throw new Error('OTP hashing requires a server secret of at least 32 bytes.');
  return (
    OTP_HASH_PREFIX +
    (await argon2.hash(`elvorance:otp:v4\0${code}`, {
      type: argon2.argon2id,
      memoryCost: 19_456,
      timeCost: 2,
      parallelism: 1,
      hashLength: 32,
      salt: Buffer.from(id),
      secret: Buffer.from(secret),
    }))
  );
}
export function sameDigest(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}
