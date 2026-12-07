import type { AuthOtpChannel, Entity } from '@elvorance/contracts';
export type OtpPurpose =
  | 'REGISTRATION_OTP'
  | 'LOGIN_OTP'
  | 'PASSWORD_RESET_OTP'
  | 'PHONE_VERIFICATION_OTP'
  | 'EMAIL_CONTACT_OTP';
export interface VerificationToken extends Entity {
  subject: string;
  purpose: OtpPurpose;
  deliveryChannel: AuthOtpChannel;
  deliveryTarget: string;
  tokenHash: string;
  binding: string;
  expiresAt: number;
  issuedAt: number;
  nextResendAt: number;
  attempts: number;
  resends: number;
  consumedAt: number | null;
}
export interface VerifiedContact extends Entity {
  subject: string;
  channel: AuthOtpChannel;
  destination: string;
  verifiedAt: number;
}
export interface AuthChannelSetting extends Entity {
  key: 'auth.otpChannel';
  value: AuthOtpChannel;
}
/** Delivered material exists only in process memory until a concrete durable delivery port is integrated. */
export interface IssuedOtp {
  challengeId: string;
  rawCode: string;
  expiresAt: number;
  channel: AuthOtpChannel;
  destination: string;
}
