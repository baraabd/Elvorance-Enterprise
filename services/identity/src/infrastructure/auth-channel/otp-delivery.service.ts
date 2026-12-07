import type { AuthOtpChannel } from '@elvorance/contracts';
import { AppError, type Transaction } from '@elvorance/service-kit';
import type { OtpPurpose } from '../../modules/iam/authentication/types.ts';
import { contactIdentity } from '../../modules/iam/authentication/helpers/contact-identity.ts';
import {
  assertOtpCode,
  assertOtpChallengeId,
} from '../../modules/iam/authentication/helpers/otp-codec.ts';
import { AuthChannelService } from './auth-channel.service.ts';
export interface OtpDeliveryInput {
  channel: AuthOtpChannel;
  destination: string;
  subject: string;
  rawCode: string;
  purpose: OtpPurpose;
  expiresAt: number;
  challengeId: string;
  generation: number;
}
export interface MailTicket {
  id: string;
  tenantId: string;
}
/** Enqueue participates in the caller's transaction; network delivery must run only after commit. */
export interface MailPort {
  enqueue(input: OtpDeliveryInput, tx: Transaction): Promise<MailTicket>;
  dispatch(ticket: MailTicket): Promise<void>;
}
export class OtpDeliveryService {
  constructor(
    private readonly messages: MailPort,
    private readonly channels: AuthChannelService,
  ) {}
  enqueue(input: OtpDeliveryInput, tx: Transaction): Promise<MailTicket> {
    contactIdentity(input.channel, input.destination);
    assertOtpCode(input.rawCode);
    assertOtpChallengeId(input.challengeId);
    if (
      !Number.isSafeInteger(input.expiresAt) ||
      !Number.isSafeInteger(input.generation) ||
      input.generation < 0
    )
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid authentication delivery.');
    if (input.purpose === 'EMAIL_CONTACT_OTP' && input.channel !== 'email')
      throw new AppError(400, 'VALIDATION_ERROR', 'Email verification requires email delivery.');
    if (input.purpose === 'PHONE_VERIFICATION_OTP' && input.channel !== 'whatsapp')
      throw new AppError(400, 'VALIDATION_ERROR', 'Phone verification requires WhatsApp delivery.');
    this.channels.assertReady(input.channel);
    return this.messages.enqueue(input, tx);
  }
  dispatch(ticket: MailTicket): Promise<void> {
    return this.messages.dispatch(ticket);
  }
}
