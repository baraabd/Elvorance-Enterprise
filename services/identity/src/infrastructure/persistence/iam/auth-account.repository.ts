import type { Transaction } from '@elvorance/service-kit';
import type {
  AuthAccount,
  AuthenticationFlow,
  AuthenticationIntent,
} from '../../../modules/iam/authentication/account.ts';
import type { ContactIdentity } from '../../../modules/iam/authentication/helpers/contact-identity.ts';
export class AuthAccountRepository {
  get(tx: Transaction, id: string): Promise<AuthAccount | undefined> {
    return tx.get<AuthAccount>('auth_accounts', id);
  }
  async byContact(tx: Transaction, contact: ContactIdentity): Promise<AuthAccount | undefined> {
    const field = contact.channel === 'email' ? 'email' : 'phoneNumber';
    return (await tx.list<AuthAccount>('auth_accounts', { [field]: contact.destination }))[0];
  }
  insert(
    tx: Transaction,
    value: Omit<AuthAccount, 'tenantId' | 'version' | 'createdAt' | 'updatedAt'>,
  ): Promise<AuthAccount> {
    return tx.insert<AuthAccount>('auth_accounts', value);
  }
  save(tx: Transaction, account: AuthAccount): Promise<AuthAccount> {
    return tx.replace('auth_accounts', account, account.version);
  }
  intent(tx: Transaction, id: string): Promise<AuthenticationIntent | undefined> {
    return tx.get<AuthenticationIntent>('auth_intents', id);
  }
  flow(tx: Transaction, id: string): Promise<AuthenticationFlow | undefined> {
    return tx.get<AuthenticationFlow>('auth_flows', id);
  }
}
