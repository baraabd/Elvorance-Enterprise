/** Authentication wire contracts, adapted from the pinned Home Services reference. */
export type AuthOtpChannel = 'email' | 'whatsapp';
export const DEFAULT_AUTH_OTP_CHANNEL: AuthOtpChannel = 'whatsapp';
export interface AuthChannelConfiguration {
  otpChannel: AuthOtpChannel;
  whatsappAvailable: boolean;
  emailAvailable: boolean;
}
export interface OtpChallengeResponse {
  otpRequired: true;
  challengeId: string;
  expiresInSeconds: number;
  codeLength: 6;
  channel: AuthOtpChannel;
  maskedDestination: string;
  resendAfterSeconds: number;
}
export type AuthIdentity =
  | { channel: 'email'; email: string }
  | { channel: 'whatsapp'; phoneNumber: string };
export type LoginRequest = AuthIdentity & { password?: string };
export type RegisterRequest = AuthIdentity & { displayName: string; password: string };
export interface VerifyOtpRequest {
  challengeId: string;
  code: string;
}
export interface ResetPasswordOtpRequest extends VerifyOtpRequest {
  password: string;
}
/** No session tokens are exposed to presentation components. The OIDC bridge owns them. */
export interface AuthenticatedResult {
  authenticated: true;
}
export interface AuthenticationApi {
  configuration(signal: AbortSignal): Promise<AuthChannelConfiguration>;
  login(input: LoginRequest, signal: AbortSignal): Promise<OtpChallengeResponse>;
  register(input: RegisterRequest, signal: AbortSignal): Promise<OtpChallengeResponse>;
  forgotPassword(input: AuthIdentity, signal: AbortSignal): Promise<OtpChallengeResponse>;
  verifyOtp(input: VerifyOtpRequest, signal: AbortSignal): Promise<AuthenticatedResult>;
  resetPassword(input: ResetPasswordOtpRequest, signal: AbortSignal): Promise<{ success: true }>;
  resendOtp(challengeId: string, signal: AbortSignal): Promise<OtpChallengeResponse>;
}

export interface AuthenticationSettings extends AuthChannelConfiguration {
  version: number;
}
export interface AuthenticationSettingsApi {
  configuration(signal: AbortSignal): Promise<AuthenticationSettings>;
  select(
    channel: AuthOtpChannel,
    expectedVersion: number,
    signal: AbortSignal,
  ): Promise<AuthenticationSettings>;
  requestContact(
    input: AuthIdentity & { password: string },
    signal: AbortSignal,
  ): Promise<OtpChallengeResponse>;
  verifyContact(input: VerifyOtpRequest, signal: AbortSignal): Promise<{ success: true }>;
  resendContact(challengeId: string, signal: AbortSignal): Promise<OtpChallengeResponse>;
}
