import { AppError, type Transaction } from '@elvorance/service-kit';
import type { AuthOtpChannel, OtpChallengeResponse } from '@elvorance/contracts';
import { AuthenticationRepository } from '../../../../infrastructure/persistence/authentication.repository.ts';
import { contactIdentity, maskDestination } from '../helpers/contact-identity.ts';
import {
  assertOtpChallengeId,
  assertOtpCode,
  generateChallengeId,
  generateNumericCode,
  hashOtpCode,
  sameDigest,
  WHATSAPP_LOGIN_CHALLENGE_PREFIX,
  WHATSAPP_RECOVERY_CHALLENGE_PREFIX,
} from '../helpers/otp-codec.ts';
import { rejectAuthentication, type AuthenticationRejection } from '../helpers/rejection.ts';
import type { IssuedOtp, OtpPurpose, VerificationToken } from '../types.ts';
export const OTP_CODE_LENGTH = 6;
export const OTP_TTL_SECONDS = 300;
export const OTP_MAX_ATTEMPTS = 5;
export const OTP_MAX_RESENDS = 3;
export const OTP_RESEND_COOLDOWN_SECONDS = 60;
export type VerificationOutcome = { consumed: VerificationToken } | AuthenticationRejection;
const rejected = () =>
  new AppError(400, 'AUTH_OTP_INVALID', 'The verification code is invalid or expired.');
/** No session is created here. A trusted identity bridge must consume the result in the SAME transaction. */
export class OtpService {
  constructor(
    private readonly secret: string,
    private readonly repository = new AuthenticationRepository(),
    private readonly now: () => number = Date.now,
  ) {
    if (Buffer.byteLength(secret) < 32)
      throw new Error('OTP secret must contain at least 32 bytes.');
  }
  async issue(
    tx: Transaction,
    input: {
      subject: string;
      purpose: OtpPurpose;
      channel: AuthOtpChannel;
      destination: string;
      binding: string;
      publicLogin?: boolean;
    },
  ): Promise<IssuedOtp> {
    if (!input.subject || !input.binding || input.binding.length > 512)
      throw new Error('Verified subject and request binding are required.');
    const identity = contactIdentity(input.channel, input.destination);
    if (
      (input.purpose === 'PHONE_VERIFICATION_OTP' && input.channel !== 'whatsapp') ||
      (input.purpose === 'EMAIL_CONTACT_OTP' && input.channel !== 'email')
    )
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Contact verification must use the matching channel.',
      );
    const prefix =
      input.channel === 'whatsapp'
        ? input.publicLogin || input.purpose === 'LOGIN_OTP'
          ? WHATSAPP_LOGIN_CHALLENGE_PREFIX
          : input.purpose === 'PASSWORD_RESET_OTP'
            ? WHATSAPP_RECOVERY_CHALLENGE_PREFIX
            : ''
        : '';
    const id = generateChallengeId(prefix);
    const rawCode = generateNumericCode();
    const timestamp = this.now();
    const tokenHash = await hashOtpCode(rawCode, id, this.secret);
    await this.repository.invalidateOutstanding(tx, input.subject, input.purpose, timestamp);
    await this.repository.createChallenge(tx, {
      id,
      subject: input.subject,
      purpose: input.purpose,
      deliveryChannel: identity.channel,
      deliveryTarget: identity.destination,
      tokenHash,
      binding: input.binding,
      issuedAt: timestamp,
      expiresAt: timestamp + OTP_TTL_SECONDS * 1000,
      nextResendAt: timestamp + OTP_RESEND_COOLDOWN_SECONDS * 1000,
      attempts: 0,
      resends: 0,
      consumedAt: null,
    });
    return {
      challengeId: id,
      rawCode,
      expiresAt: timestamp + OTP_TTL_SECONDS * 1000,
      channel: identity.channel,
      destination: identity.destination,
    };
  }
  /** Rejections are values so wrong-attempt bookkeeping is committed rather than rolled back. */
  async verify(
    tx: Transaction,
    challengeId: string,
    rawCode: string,
    binding: string,
    purposes: readonly OtpPurpose[],
  ): Promise<VerificationOutcome> {
    assertOtpChallengeId(challengeId);
    assertOtpCode(rawCode);
    const expected = await hashOtpCode(rawCode, challengeId, this.secret);
    const token = await this.repository.findChallenge(tx, challengeId);
    const timestamp = this.now();
    if (
      !token ||
      token.binding !== binding ||
      !purposes.includes(token.purpose) ||
      token.consumedAt !== null ||
      token.expiresAt <= timestamp ||
      token.attempts >= OTP_MAX_ATTEMPTS
    )
      return rejectAuthentication(rejected());
    if (!sameDigest(token.tokenHash, expected)) {
      await this.repository.saveChallenge(tx, { ...token, attempts: token.attempts + 1 });
      return rejectAuthentication(rejected());
    }
    const consumed = await this.repository.saveChallenge(tx, { ...token, consumedAt: timestamp });
    return { consumed };
  }
  async resend(
    tx: Transaction,
    challengeId: string,
    binding: string,
  ): Promise<IssuedOtp | AuthenticationRejection> {
    assertOtpChallengeId(challengeId);
    const token = await this.repository.findChallenge(tx, challengeId);
    const timestamp = this.now();
    if (
      !token ||
      token.binding !== binding ||
      token.consumedAt !== null ||
      token.expiresAt <= timestamp ||
      token.attempts >= OTP_MAX_ATTEMPTS ||
      token.resends >= OTP_MAX_RESENDS
    )
      return rejectAuthentication(rejected());
    if (timestamp < token.nextResendAt)
      return rejectAuthentication(
        new AppError(429, 'RATE_LIMITED', 'Wait before requesting another verification code.'),
      );
    const rawCode = generateNumericCode();
    const tokenHash = await hashOtpCode(rawCode, challengeId, this.secret);
    const expiresAt = Math.min(timestamp + OTP_TTL_SECONDS * 1000, token.issuedAt + 15 * 60 * 1000);
    await this.repository.saveChallenge(tx, {
      ...token,
      tokenHash,
      expiresAt,
      resends: token.resends + 1,
      nextResendAt: timestamp + OTP_RESEND_COOLDOWN_SECONDS * 1000,
    });
    return {
      challengeId,
      rawCode,
      expiresAt,
      channel: token.deliveryChannel,
      destination: token.deliveryTarget,
    };
  }
  publicChallenge(issued: IssuedOtp): OtpChallengeResponse {
    return {
      otpRequired: true,
      challengeId: issued.challengeId,
      expiresInSeconds: Math.max(0, Math.ceil((issued.expiresAt - this.now()) / 1000)),
      codeLength: 6,
      channel: issued.channel,
      maskedDestination: maskDestination({
        channel: issued.channel,
        destination: issued.destination,
      }),
      resendAfterSeconds: OTP_RESEND_COOLDOWN_SECONDS,
    };
  }
}
