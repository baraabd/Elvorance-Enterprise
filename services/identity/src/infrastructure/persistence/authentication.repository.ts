import type { Transaction } from '@elvorance/service-kit';
import type {
  VerificationToken,
  VerifiedContact,
  AuthChannelSetting,
} from '../../modules/iam/authentication/types.ts';
export const authenticationTables = [
  'auth_verification_tokens',
  'auth_verified_contacts',
  'auth_channel_settings',
  'auth_accounts',
  'auth_intents',
  'auth_flows',
  'auth_rate_limits',
  'auth_delivery_jobs',
  'auth_audit_log',
  'auth_provisioning_requests',
] as const;
/** The caller owns the transaction. PostgreSQL's tenant advisory lock serializes verification and consumption. */
export class AuthenticationRepository {
  findChallenge(tx: Transaction, id: string): Promise<VerificationToken | undefined> {
    return tx.get<VerificationToken>('auth_verification_tokens', id);
  }
  async invalidateOutstanding(
    tx: Transaction,
    subject: string,
    purpose: VerificationToken['purpose'],
    timestamp: number,
  ): Promise<void> {
    for (;;) {
      const outstanding = await tx.list<VerificationToken>('auth_verification_tokens', {
        subject,
        purpose,
        consumedAt: null,
      });
      if (!outstanding.length) return;
      for (const token of outstanding)
        await tx.replace(
          'auth_verification_tokens',
          { ...token, consumedAt: timestamp },
          token.version,
        );
    }
  }
  createChallenge(
    tx: Transaction,
    data: Omit<VerificationToken, 'tenantId' | 'version' | 'createdAt' | 'updatedAt'>,
  ): Promise<VerificationToken> {
    return tx.insert<VerificationToken>('auth_verification_tokens', data);
  }
  saveChallenge(tx: Transaction, token: VerificationToken): Promise<VerificationToken> {
    return tx.replace('auth_verification_tokens', token, token.version);
  }
  async getChannel(tx: Transaction): Promise<AuthChannelSetting | undefined> {
    return tx.get<AuthChannelSetting>('auth_channel_settings', 'auth.otpChannel');
  }
  async verifiedContact(
    tx: Transaction,
    subject: string,
    channel: VerifiedContact['channel'],
  ): Promise<VerifiedContact | undefined> {
    return (await tx.list<VerifiedContact>('auth_verified_contacts', { subject, channel }))[0];
  }
}
