import { addOwnedTablesMigration } from '@elvorance/service-kit';
import { authenticationTables } from '../persistence/authentication.repository.ts';
/** Not registered with runtime migrations until the OIDC and delivery bridges are reviewed. */
export const authenticationMigration = addOwnedTablesMigration(
  4,
  'otp_authentication',
  authenticationTables,
  `
CREATE UNIQUE INDEX auth_verified_contact_per_subject ON auth_verified_contacts (tenant_id, (data->>'subject'), (data->>'channel'));
CREATE UNIQUE INDEX auth_verified_contact_owner ON auth_verified_contacts (tenant_id, (data->>'channel'), (data->>'destination'));
CREATE UNIQUE INDEX auth_outstanding_challenges ON auth_verification_tokens (tenant_id, (data->>'subject'), (data->>'purpose')) WHERE data->>'consumedAt' IS NULL;
CREATE UNIQUE INDEX auth_accounts_email ON auth_accounts (tenant_id, (data->>'email')) WHERE data->>'email' IS NOT NULL;
CREATE UNIQUE INDEX auth_accounts_phone ON auth_accounts (tenant_id, (data->>'phoneNumber')) WHERE data->>'phoneNumber' IS NOT NULL;
CREATE INDEX auth_delivery_pending ON auth_delivery_jobs (tenant_id, (data->>'status'), (data->>'nextAttemptAt'));
CREATE INDEX auth_flow_expiration ON auth_flows (tenant_id, (data->>'expiresAt'));
`,
);
