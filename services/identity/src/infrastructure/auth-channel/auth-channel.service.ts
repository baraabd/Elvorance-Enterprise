import { AppError, requireRole, type Transaction } from '@elvorance/service-kit';
import {
  DEFAULT_AUTH_OTP_CHANNEL,
  type AuthChannelConfiguration,
  type AuthOtpChannel,
  type Principal,
} from '@elvorance/contracts';
import { AuthenticationRepository } from '../persistence/authentication.repository.ts';
import { AuthAccountRepository } from '../persistence/iam/auth-account.repository.ts';
import { parseAccountSubject } from '../../modules/iam/authentication/account.ts';
import type { AuthChannelSetting } from '../../modules/iam/authentication/types.ts';
export const AUTH_OTP_CHANNEL_SETTING = 'auth.otpChannel';
export interface AuthChannelCapabilities {
  email: () => boolean;
  whatsapp: () => boolean;
}
/** Mirrors the reference's persisted selector; capability failures never silently select another method. */
export class AuthChannelService {
  constructor(
    private readonly capabilities: AuthChannelCapabilities,
    private readonly repository = new AuthenticationRepository(),
  ) {}
  async getPublicConfig(tx: Transaction): Promise<AuthChannelConfiguration> {
    const setting = await this.repository.getChannel(tx);
    const selected = setting?.value ?? DEFAULT_AUTH_OTP_CHANNEL;
    if (selected !== 'email' && selected !== 'whatsapp')
      throw new AppError(
        503,
        'DEPENDENCY_UNAVAILABLE',
        'Authentication configuration is unavailable.',
      );
    return {
      otpChannel: selected,
      emailAvailable: this.capabilities.email(),
      whatsappAvailable: this.capabilities.whatsapp(),
    };
  }
  async getChannel(tx: Transaction): Promise<AuthOtpChannel> {
    const config = await this.getPublicConfig(tx);
    this.assertReady(config.otpChannel);
    return config.otpChannel;
  }
  assertReady(channel: AuthOtpChannel): void {
    if (!this.capabilities[channel]())
      throw new AppError(
        503,
        'DEPENDENCY_UNAVAILABLE',
        'The selected authentication channel is not configured.',
      );
  }
  async select(
    tx: Transaction,
    principal: Principal,
    channel: unknown,
    expectedVersion: number,
  ): Promise<AuthChannelSetting> {
    requireRole(principal, 'admin');
    if (principal.tenantId !== tx.tenantId)
      throw new AppError(403, 'FORBIDDEN', 'Tenant mismatch.');
    if (channel !== 'email' && channel !== 'whatsapp')
      throw new AppError(400, 'VALIDATION_ERROR', 'Unsupported authentication channel.');
    if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0)
      throw new AppError(400, 'VALIDATION_ERROR', 'A valid settings version is required.');
    this.assertReady(channel);
    const identity = parseAccountSubject(principal.sub);
    const account =
      identity.tenantId === tx.tenantId
        ? await new AuthAccountRepository().get(tx, identity.id)
        : undefined;
    if (!account || account.status !== 'active' || !account.roles.includes('admin'))
      throw new AppError(403, 'FORBIDDEN', 'An active administrator account is required.');
    const contact = await this.repository.verifiedContact(tx, principal.sub, channel);
    const verifiedAt = channel === 'email' ? account.emailVerifiedAt : account.phoneVerifiedAt;
    const destination = channel === 'email' ? account.email : account.phoneNumber;
    if (
      !contact ||
      verifiedAt === null ||
      contact.verifiedAt !== verifiedAt ||
      contact.destination !== destination
    )
      throw new AppError(
        400,
        'CONTACT_VERIFICATION_REQUIRED',
        'Verify your own contact before switching authentication channels.',
      );
    const previous = await this.repository.getChannel(tx);
    if ((previous?.version ?? 0) !== expectedVersion)
      throw new AppError(
        409,
        'VERSION_CONFLICT',
        'Authentication settings changed. Reload before saving.',
      );
    const setting = previous
      ? await tx.replace<AuthChannelSetting>(
          'auth_channel_settings',
          { ...previous, value: channel },
          expectedVersion,
        )
      : await tx.insert<AuthChannelSetting>('auth_channel_settings', {
          id: AUTH_OTP_CHANNEL_SETTING,
          key: AUTH_OTP_CHANNEL_SETTING,
          value: channel,
        });
    await tx.insert('auth_audit_log', {
      action: 'channel_changed',
      resourceId: setting.id,
      settingsVersion: setting.version,
      actorId: principal.sub,
      previousChannel: previous?.value ?? DEFAULT_AUTH_OTP_CHANNEL,
      channel,
    });
    return setting;
  }
}
