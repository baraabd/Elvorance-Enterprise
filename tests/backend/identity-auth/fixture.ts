import { createHash, randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { MemoryRepository } from '@elvorance/service-kit';
import type { Principal } from '@elvorance/contracts';
import { authenticationTables } from '../../../services/identity/src/infrastructure/persistence/authentication.repository.ts';
import { AuthenticationService } from '../../../services/identity/src/modules/iam/authentication/services/authentication.service.ts';
import { OtpService } from '../../../services/identity/src/modules/iam/authentication/services/otp.service.ts';
import { LoginAttemptService } from '../../../services/identity/src/modules/iam/authentication/services/login-attempt.service.ts';
import { PasswordService } from '../../../services/identity/src/modules/iam/authentication/services/password.service.ts';
import {
  accountSubject,
  type AuthAccount,
  type AuthenticationContext,
} from '../../../services/identity/src/modules/iam/authentication/account.ts';
import { AuthChannelService } from '../../../services/identity/src/infrastructure/auth-channel/auth-channel.service.ts';
import { OtpDispatcher } from '../../../services/identity/src/infrastructure/auth-channel/otp-dispatcher.ts';
import { OtpDeliveryService } from '../../../services/identity/src/infrastructure/auth-channel/otp-delivery.service.ts';
import { SecretBox } from '../../../services/identity/src/infrastructure/auth-channel/secret-box.ts';
import { deliveryConfig } from '../../../services/identity/src/infrastructure/auth-channel/delivery-config.ts';
import { WhatsAppAuthAdapter } from '../../../services/identity/src/infrastructure/auth-channel/whatsapp-auth.adapter.ts';
export const TEST_PASSWORD = 'An isolated test password 2026!';
export const TEST_SECRET = 'test-only-pepper-never-use-in-production-2026';
export async function fixture(channel: 'email' | 'whatsapp' = 'email') {
  let timestamp = 1_800_000_000_000;
  let failure = false;
  const now = () => timestamp;
  const repository = new MemoryRepository('identity', [...authenticationTables, 'user_profiles']);
  const capabilities = { email: true, whatsapp: true };
  const channels = new AuthChannelService({
    email: () => capabilities.email,
    whatsapp: () => capabilities.whatsapp,
  });
  const messages: { channel: string; destination: string; code: string }[] = [];
  const email = {
    isConfigured: () => true,
    sendCode: async (destination: string, code: string) => {
      if (failure) throw new Error('test SMTP provider credential body must not leak');
      messages.push({ channel: 'email', destination, code });
    },
  };
  const config = deliveryConfig({
    WHATSAPP_ACCESS_TOKEN: 'test-token',
    WHATSAPP_PHONE_NUMBER_ID: '12345',
    WHATSAPP_GRAPH_API_VERSION: 'v23.0',
    WHATSAPP_AUTH_TEMPLATE_NAME: 'auth',
    WHATSAPP_AUTH_TEMPLATE_LANGUAGE: 'en',
    WHATSAPP_AUTH_TEMPLATE_APPROVED: true,
  });
  const fetcher: typeof fetch = async (_url, init) => {
    if (failure) throw new Error('test provider token must not leak');
    const body = JSON.parse(String(init?.body)) as {
      to: string;
      template: { components: { parameters: { text: string }[] }[] };
    };
    const code = body.template.components[0]?.parameters[0]?.text;
    assert.ok(code, 'Expected OTP in authentication template');
    messages.push({
      channel: 'whatsapp',
      destination: '+' + body.to,
      code,
    });
    return new Response(JSON.stringify({ messages: [{ id: 'wamid.test-message' }] }), {
      status: 200,
    });
  };
  const whatsapp = new WhatsAppAuthAdapter(config, fetcher);
  const dispatcher = new OtpDispatcher(
    repository,
    new SecretBox(Buffer.alloc(32, 7).toString('base64')),
    email,
    whatsapp,
    ['tenant-a', 'tenant-b'],
    now,
  );
  const passwords = await PasswordService.create();
  const otp = new OtpService(TEST_SECRET, undefined, now);
  const attempts = new LoginAttemptService(repository, TEST_SECRET, now);
  const service = new AuthenticationService(
    repository,
    passwords,
    otp,
    channels,
    new OtpDeliveryService(dispatcher, channels),
    attempts,
    now,
    0,
  );
  await repository.transaction('tenant-a', (tx) =>
    tx.insert('auth_channel_settings', {
      id: 'auth.otpChannel',
      key: 'auth.otpChannel',
      value: channel,
    }),
  );
  function context(seed = randomUUID()): AuthenticationContext {
    return {
      tenantId: 'tenant-a',
      clientId: 'elvorance-client',
      allowedRoles: ['client'],
      allowRegistration: true,
      binding: createHash('sha256').update(seed).digest('hex'),
      expiresAt: timestamp + 15 * 60_000,
      address: '127.0.0.1',
      requestId: randomUUID(),
    };
  }
  async function account(overrides: Partial<AuthAccount> = {}): Promise<AuthAccount> {
    const passwordHash = await passwords.hash(TEST_PASSWORD);
    return repository.transaction('tenant-a', (tx) =>
      tx.insert<AuthAccount>('auth_accounts', {
        id: randomUUID(),
        displayName: 'حساب اختبار',
        status: 'active',
        email: 'person@example.test',
        emailVerifiedAt: timestamp,
        phoneNumber: '+966501234567',
        phoneVerifiedAt: timestamp,
        passwordHash,
        roles: ['client'],
        clientId: randomUUID(),
        repId: null,
        sessionVersion: 1,
        failedLoginAttempts: 0,
        lockedUntil: null,
        initialEmailInvitation: false,
        publicSignup: false,
        ...overrides,
      }),
    );
  }
  function principal(row: AuthAccount): Principal {
    return {
      sub: accountSubject(row.tenantId, row.id),
      tenantId: row.tenantId,
      roles: row.roles,
      clientId: row.clientId ?? undefined,
    } as Principal;
  }
  return {
    repository,
    service,
    passwords,
    otp,
    attempts,
    channels,
    capabilities,
    dispatcher,
    messages,
    context,
    account,
    principal,
    now,
    advance: (ms: number) => {
      timestamp += ms;
    },
    failDelivery: (value: boolean) => {
      failure = value;
    },
    code: async () => {
      await dispatcher.tick();
      const code = messages.at(-1)?.code;
      if (!code) throw new Error('Expected test mailbox delivery');
      return code;
    },
  };
}
