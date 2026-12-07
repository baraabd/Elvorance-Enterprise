import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, TEST_PASSWORD } from './fixture.ts';
import {
  accountSubject,
  parseAccountSubject,
  matchesAssurance,
  sessionAssurance,
  type AuthAccount,
} from '../../../services/identity/src/modules/iam/authentication/account.ts';
import type { VerifiedContact } from '../../../services/identity/src/modules/iam/authentication/types.ts';
const email = { channel: 'email' as const, email: 'person@example.test' };
const phone = { channel: 'whatsapp' as const, phoneNumber: '+966501234567' };
test('email login requires password then a one-use OTP before returning a verified flow', async () => {
  const f = await fixture();
  const account = await f.account();
  const context = f.context();
  await assert.rejects(() => f.service.login({ ...email, password: 'wrong-password' }, context), {
    code: 'AUTH_INVALID_CREDENTIALS',
  });
  const challenge = await f.service.login({ ...email, password: TEST_PASSWORD }, context);
  await assert.rejects(() => f.service.completed(context));
  assert.equal(f.messages.length, 0, 'delivery is not performed inside issuance transaction');
  const code = await f.code();
  await f.service.verifyOtp({ challengeId: challenge.challengeId, code }, context);
  const proof = await f.service.completed(context);
  assert.equal(proof.subject, accountSubject(account.tenantId, account.id));
  assert.deepEqual(proof.methods, ['pwd', 'otp']);
  await assert.rejects(() =>
    f.service.verifyOtp({ challengeId: challenge.challengeId, code }, context),
  );
});
test('WhatsApp is passwordless; unknown and pending accounts share the public challenge namespace', async () => {
  const f = await fixture('whatsapp');
  const account = await f.account({
    status: 'pending',
    email: null,
    emailVerifiedAt: null,
    phoneVerifiedAt: null,
    publicSignup: true,
  });
  const context = f.context();
  const pending = await f.service.login(phone, context);
  const unknown = await f.service.login(
    { channel: 'whatsapp', phoneNumber: '+966509999999' },
    f.context(),
  );
  assert.match(pending.challengeId, /^wa_login_[A-Za-z0-9_-]{32}$/);
  assert.match(unknown.challengeId, /^wa_login_[A-Za-z0-9_-]{32}$/);
  const code = await f.code();
  assert.equal(f.messages.length, 1);
  await f.service.verifyOtp({ challengeId: pending.challengeId, code }, context);
  const updated = await f.repository.transaction('tenant-a', (tx) =>
    tx.get<AuthAccount>('auth_accounts', account.id),
  );
  assert.equal(updated?.status, 'active');
  await assert.rejects(() => f.service.login({ ...phone, password: TEST_PASSWORD }, f.context()), {
    code: 'VALIDATION_ERROR',
  });
});
test('public signup never accepts a privileged role or a caller-selected tenant', async () => {
  const f = await fixture();
  for (const injection of [
    { roles: ['admin'] },
    { tenantId: 'tenant-b' },
    { clientId: 'another-customer' },
  ])
    await assert.rejects(() =>
      f.service.register(
        { ...email, displayName: 'New user', password: TEST_PASSWORD, ...injection },
        f.context(),
      ),
    );
  await assert.rejects(
    () =>
      f.service.register(
        { ...email, displayName: 'New user', password: TEST_PASSWORD },
        { ...f.context(), allowedRoles: ['admin'] },
      ),
    { code: 'REGISTRATION_CLOSED' },
  );
  const context = f.context();
  const challenge = await f.service.register(
    { ...email, displayName: 'New user', password: TEST_PASSWORD },
    context,
  );
  let accounts = await f.repository.transaction('tenant-a', (tx) =>
    tx.list<AuthAccount>('auth_accounts'),
  );
  assert.equal(accounts[0]?.status, 'pending');
  assert.deepEqual(accounts[0]?.roles, ['client']);
  const code = await f.code();
  await f.service.verifyOtp({ challengeId: challenge.challengeId, code }, context);
  accounts = await f.repository.transaction('tenant-a', (tx) =>
    tx.list<AuthAccount>('auth_accounts'),
  );
  assert.equal(accounts[0]?.status, 'active');
  const pending = await f.repository.transaction('tenant-a', (tx) =>
    tx.list('auth_provisioning_requests', { state: 'pending' }),
  );
  assert.equal(pending.length, 1);
  const events = await f.repository.transaction('tenant-a', (tx) => tx.list('auth_audit_log'));
  assert.ok(
    events.every(
      (e) => !JSON.stringify(e).includes(TEST_PASSWORD) && !JSON.stringify(e).includes(code),
    ),
  );
});
test('duplicate pending phone registration cannot overwrite the original password or profile', async () => {
  const f = await fixture('whatsapp');
  await f.service.register(
    { ...phone, displayName: 'Original', password: TEST_PASSWORD },
    f.context(),
  );
  await f.service.register(
    { ...phone, displayName: 'Attacker overwrite', password: 'A different password 1234' },
    f.context(),
  );
  const rows = await f.repository.transaction('tenant-a', (tx) =>
    tx.list<AuthAccount>('auth_accounts'),
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.displayName, 'Original');
  assert.equal(await f.passwords.verify(rows[0]?.passwordHash, TEST_PASSWORD), true);
  await f.dispatcher.tick();
  assert.equal(f.messages.length, 1);
});
test('password recovery changes the credential epoch but does not authenticate the recovery flow', async () => {
  const f = await fixture();
  const account = await f.account();
  const loginContext = f.context();
  const login = await f.service.login({ ...email, password: TEST_PASSWORD }, loginContext);
  const loginCode = await f.code();
  await f.service.verifyOtp({ challengeId: login.challengeId, code: loginCode }, loginContext);
  const recovery = f.context();
  const challenge = await f.service.forgotPassword(email, recovery);
  const code = await f.code();
  await f.service.resetPassword(
    { challengeId: challenge.challengeId, code, password: 'New isolated password 2026!' },
    recovery,
  );
  await assert.rejects(() => f.service.completed(recovery));
  await assert.rejects(() => f.service.completed(loginContext));
  const changed = await f.repository.transaction('tenant-a', (tx) =>
    tx.get<AuthAccount>('auth_accounts', account.id),
  );
  assert.ok(changed, 'Expected recovered account');
  assert.equal(changed.sessionVersion, 2);
  assert.equal(matchesAssurance(changed, sessionAssurance(1)), false);
  assert.equal(await f.passwords.verify(changed?.passwordHash, TEST_PASSWORD), false);
  await assert.rejects(() =>
    f.service.resetPassword(
      { challengeId: challenge.challengeId, code, password: TEST_PASSWORD },
      recovery,
    ),
  );
});
test('channel selection is persistent, fail-closed, tenant-bound and requires an active verified administrator', async () => {
  const f = await fixture();
  const admin = await f.account({ roles: ['admin'], clientId: null });
  const principal = f.principal(admin);
  await assert.rejects(
    () =>
      f.repository.transaction('tenant-a', (tx) => f.channels.select(tx, principal, 'whatsapp', 1)),
    { code: 'CONTACT_VERIFICATION_REQUIRED' },
  );
  const { phoneNumber, phoneVerifiedAt } = admin;
  assert.ok(phoneNumber, 'Expected administrator phone number');
  assert.ok(phoneVerifiedAt, 'Expected administrator verification timestamp');
  await f.repository.transaction('tenant-a', (tx) =>
    tx.insert<VerifiedContact>('auth_verified_contacts', {
      id: `${admin.id}:whatsapp`,
      subject: principal.sub,
      channel: 'whatsapp',
      destination: phoneNumber,
      verifiedAt: phoneVerifiedAt,
    }),
  );
  const saved = await f.repository.transaction('tenant-a', (tx) =>
    f.channels.select(tx, principal, 'whatsapp', 1),
  );
  assert.equal(saved.value, 'whatsapp');
  await assert.rejects(
    () =>
      f.repository.transaction('tenant-a', (tx) => f.channels.select(tx, principal, 'whatsapp', 1)),
    { code: 'VERSION_CONFLICT' },
  );
  await assert.rejects(
    () =>
      f.repository.transaction('tenant-b', (tx) => f.channels.select(tx, principal, 'email', 0)),
    { code: 'FORBIDDEN' },
  );
  f.capabilities.whatsapp = false;
  assert.equal(
    (await f.repository.transaction('tenant-a', (tx) => f.channels.getPublicConfig(tx))).otpChannel,
    'whatsapp',
  );
  await assert.rejects(
    () => f.repository.transaction('tenant-a', (tx) => f.channels.getChannel(tx)),
    { code: 'DEPENDENCY_UNAVAILABLE' },
  );
});
test('alternate contact enrollment requires password and OTP, without changing role or credential epoch', async () => {
  const f = await fixture();
  const admin = await f.account({
    roles: ['admin'],
    clientId: null,
    phoneNumber: null,
    phoneVerifiedAt: null,
  });
  const principal = f.principal(admin);
  const context = { ...f.context(), allowedRoles: ['admin'] as const, allowRegistration: false };
  await assert.rejects(
    () => f.service.requestContact({ ...phone, password: 'wrong' }, principal, context),
    { code: 'AUTH_INVALID_CREDENTIALS' },
  );
  const challenge = await f.service.requestContact(
    { ...phone, password: TEST_PASSWORD },
    principal,
    context,
  );
  const code = await f.code();
  await f.service.verifyContact({ challengeId: challenge.challengeId, code }, principal, context);
  const changed = await f.repository.transaction('tenant-a', (tx) =>
    tx.get<AuthAccount>('auth_accounts', admin.id),
  );
  assert.equal(changed?.phoneNumber, phone.phoneNumber);
  assert.equal(changed?.sessionVersion, 1);
  assert.deepEqual(changed?.roles, ['admin']);
  assert.equal(
    (
      await f.repository.transaction('tenant-a', (tx) =>
        f.channels.select(tx, principal, 'whatsapp', 1),
      )
    ).value,
    'whatsapp',
  );
});
test('account status and cross-tenant contexts cannot be used to verify an otherwise valid code', async () => {
  const f = await fixture();
  const account = await f.account();
  const context = f.context();
  const challenge = await f.service.login({ ...email, password: TEST_PASSWORD }, context);
  const code = await f.code();
  await assert.rejects(() =>
    f.service.verifyOtp(
      { challengeId: challenge.challengeId, code },
      { ...context, tenantId: 'tenant-b' },
    ),
  );
  await f.repository.transaction('tenant-a', async (tx) => {
    const current = await tx.get<AuthAccount>('auth_accounts', account.id);
    assert.ok(current, 'Expected account before disabling it');
    return tx.replace<AuthAccount>(
      'auth_accounts',
      { ...current, status: 'disabled' },
      current.version,
    );
  });
  await assert.rejects(() =>
    f.service.verifyOtp({ challengeId: challenge.challengeId, code }, context),
  );
});
test('persistent admission limits commit rejected attempts without storing recipient plaintext', async () => {
  const f = await fixture();
  for (let i = 0; i < 5; i++)
    await f.attempts.admit('tenant-a', '127.0.0.1', 'private@example.test', 'issue');
  await assert.rejects(
    () => f.attempts.admit('tenant-a', '127.0.0.1', 'private@example.test', 'issue'),
    { code: 'RATE_LIMITED' },
  );
  const rows = await f.repository.transaction('tenant-a', (tx) => tx.list('auth_rate_limits'));
  assert.equal(JSON.stringify(rows).includes('private@example.test'), false);
  f.advance(15 * 60_000);
  await f.attempts.admit('tenant-a', '127.0.0.1', 'private@example.test', 'issue');
});

test('account subjects require both validated tenant and account captures', () => {
  const id = '00000000-0000-4000-8000-000000000001';
  assert.deepEqual(parseAccountSubject(accountSubject('tenant-a', id)), {
    tenantId: 'tenant-a',
    id,
  });
  for (const subject of ['', 'tenant-a', `:${id}`, 'tenant-a:', `tenant-a:${id}:suffix`])
    assert.throws(() => parseAccountSubject(subject), { code: 'INVALID_TOKEN' });
});
