import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, TEST_PASSWORD } from './fixture.ts';
import type { AuthAccount } from '../../../services/identity/src/modules/iam/authentication/account.ts';

const email = { channel: 'email' as const, email: 'person@example.test' };
const ownerPassword = 'Mailbox owner replacement password 2026!';
const pendingEmail: Partial<AuthAccount> = {
  status: 'pending',
  publicSignup: true,
  emailVerifiedAt: null,
  phoneNumber: null,
  phoneVerifiedAt: null,
};

test('mailbox owner can recover a reserved pending email without knowing the first registrant password', async () => {
  const f = await fixture();
  const registration = f.context();
  const first = await f.service.register(
    { ...email, displayName: 'First registrant', password: TEST_PASSWORD },
    registration,
  );
  const firstCode = await f.code();
  const [before] = await f.repository.transaction('tenant-a', (tx) =>
    tx.list<AuthAccount>('auth_accounts'),
  );
  assert.ok(before);
  const recovery = f.context();
  const challenge = await f.service.forgotPassword(email, recovery);
  const code = await f.code();
  assert.equal(f.messages.length, 2, 'The rightful mailbox owner receives a recovery code.');
  assert.deepEqual(
    await f.repository.transaction('tenant-a', (tx) => tx.get('auth_accounts', before.id)),
    before,
    'An anonymous recovery request must not overwrite any account data.',
  );
  // A recovery OTP is not a registration/login proof, even for the same mailbox.
  await assert.rejects(() =>
    f.service.verifyOtp({ challengeId: challenge.challengeId, code }, recovery),
  );
  await f.service.resetPassword(
    { challengeId: challenge.challengeId, code, password: ownerPassword },
    recovery,
  );
  const changed = await f.repository.transaction('tenant-a', (tx) =>
    tx.get<AuthAccount>('auth_accounts', before.id),
  );
  assert.ok(changed);
  assert.equal(changed.status, 'pending', 'Recovery must not activate the account.');
  assert.equal(changed.emailVerifiedAt, null);
  assert.equal(changed.sessionVersion, before.sessionVersion + 1);
  assert.deepEqual(changed.roles, ['client']);
  assert.equal(changed.clientId, before.clientId);
  assert.equal(await f.passwords.verify(changed.passwordHash, TEST_PASSWORD), false);
  assert.equal(await f.passwords.verify(changed.passwordHash, ownerPassword), true);
  await assert.rejects(() => f.service.completed(recovery));
  assert.equal(
    (await f.repository.transaction('tenant-a', (tx) => tx.list('auth_provisioning_requests')))
      .length,
    0,
  );
  await assert.rejects(() =>
    f.service.verifyOtp({ challengeId: first.challengeId, code: firstCode }, registration),
  );
  await assert.rejects(() =>
    f.service.resetPassword(
      { challengeId: challenge.challengeId, code, password: TEST_PASSWORD },
      recovery,
    ),
  );
  await assert.rejects(() => f.service.login({ ...email, password: TEST_PASSWORD }, f.context()));
  const loginContext = f.context();
  const login = await f.service.login({ ...email, password: ownerPassword }, loginContext);
  await f.service.verifyOtp({ challengeId: login.challengeId, code: await f.code() }, loginContext);
  assert.ok(await f.service.completed(loginContext));
  const active = await f.repository.transaction('tenant-a', (tx) =>
    tx.get<AuthAccount>('auth_accounts', before.id),
  );
  assert.equal(active?.status, 'active');
});

test('pending email recovery rejects wrong codes, other interactions and other tenants without changing credentials', async () => {
  const f = await fixture();
  const account = await f.account(pendingEmail);
  const context = f.context();
  const challenge = await f.service.forgotPassword(email, context);
  const code = await f.code();
  const input = { challengeId: challenge.challengeId, code, password: ownerPassword };
  const wrongCode = code === '000000' ? '111111' : '000000';
  await assert.rejects(() => f.service.resetPassword({ ...input, code: wrongCode }, context));
  await assert.rejects(() => f.service.resetPassword(input, f.context()));
  await assert.rejects(() => f.service.resetPassword(input, { ...context, tenantId: 'tenant-b' }));
  assert.deepEqual(
    await f.repository.transaction('tenant-a', (tx) => tx.get('auth_accounts', account.id)),
    account,
  );
  await f.service.resetPassword(input, context);
});

test('locked pending email accounts are recoverable but remain locked until ownership is proven', async () => {
  const f = await fixture();
  const account = await f.account({
    ...pendingEmail,
    failedLoginAttempts: 5,
    lockedUntil: f.now() + 15 * 60_000,
  });
  const context = f.context();
  const challenge = await f.service.forgotPassword(email, context);
  const code = await f.code();
  assert.deepEqual(
    await f.repository.transaction('tenant-a', (tx) => tx.get('auth_accounts', account.id)),
    account,
  );
  await f.service.resetPassword(
    { challengeId: challenge.challengeId, code, password: ownerPassword },
    context,
  );
  const changed = await f.repository.transaction('tenant-a', (tx) =>
    tx.get<AuthAccount>('auth_accounts', account.id),
  );
  assert.equal(changed?.failedLoginAttempts, 0);
  assert.equal(changed?.lockedUntil, null);
  assert.equal(changed?.status, 'pending');
});

test('pending recovery does not expose or grant recovery to invited, privileged, linked or disabled accounts', async (t) => {
  const cases: Array<[string, Partial<AuthAccount>]> = [
    ['invitation', { initialEmailInvitation: true }],
    ['non-public account', { publicSignup: false }],
    ['admin', { roles: ['admin'], clientId: null }],
    ['mixed roles', { roles: ['client', 'admin'] }],
    ['linked phone', { phoneNumber: '+966501234567' }],
    ['verified phone', { phoneVerifiedAt: 1_800_000_000_000 }],
    ['verified email', { emailVerifiedAt: 1_800_000_000_000 }],
    ['representative profile', { repId: 'existing-representative' }],
    ['missing client profile', { clientId: null }],
    ['disabled', { status: 'disabled' }],
  ];
  for (const [name, overrides] of cases)
    await t.test(name, async () => {
      const f = await fixture();
      const account = await f.account({ ...pendingEmail, ...overrides });
      const response = await f.service.forgotPassword(email, f.context());
      assert.equal(response.otpRequired, true);
      assert.equal(response.channel, 'email');
      await f.dispatcher.tick();
      assert.equal(f.messages.length, 0);
      assert.deepEqual(
        await f.repository.transaction('tenant-a', (tx) => tx.get('auth_accounts', account.id)),
        account,
      );
    });
});

test('pending recovery preserves neutral responses and obeys registration and role policy', async () => {
  const f = await fixture();
  await f.account(pendingEmail);
  const closed = await f.service.forgotPassword(email, {
    ...f.context(),
    allowRegistration: false,
  });
  const wrongRole = await f.service.forgotPassword(email, {
    ...f.context(),
    allowedRoles: ['admin'],
  });
  const unknown = await f.service.forgotPassword(
    { channel: 'email', email: 'unknown@example.test' },
    f.context(),
  );
  for (const response of [closed, wrongRole, unknown]) {
    assert.deepEqual(Object.keys(response).sort(), Object.keys(closed).sort());
    assert.equal(response.otpRequired, true);
    assert.equal(response.channel, 'email');
    assert.equal(response.codeLength, 6);
  }
  await f.dispatcher.tick();
  assert.equal(f.messages.length, 0);
});

test('pending recovery rechecks trusted registration policy at redemption', async () => {
  const f = await fixture();
  const account = await f.account(pendingEmail);
  const context = f.context();
  const challenge = await f.service.forgotPassword(email, context);
  const code = await f.code();
  await assert.rejects(() =>
    f.service.resetPassword(
      { challengeId: challenge.challengeId, code, password: ownerPassword },
      { ...context, allowRegistration: false },
    ),
  );
  assert.deepEqual(
    await f.repository.transaction('tenant-a', (tx) => tx.get('auth_accounts', account.id)),
    account,
  );
});

test('pending recovery rechecks account eligibility after issuance instead of trusting the intent', async () => {
  const f = await fixture();
  const account = await f.account(pendingEmail);
  const context = f.context();
  const challenge = await f.service.forgotPassword(email, context);
  const code = await f.code();
  const privileged = await f.repository.transaction('tenant-a', (tx) =>
    tx.replace<AuthAccount>('auth_accounts', { ...account, roles: ['admin'] }, account.version),
  );
  await assert.rejects(() =>
    f.service.resetPassword(
      { challengeId: challenge.challengeId, code, password: ownerPassword },
      context,
    ),
  );
  assert.deepEqual(
    await f.repository.transaction('tenant-a', (tx) => tx.get('auth_accounts', account.id)),
    privileged,
  );
});

test('expired pending recovery codes cannot replace a password', async () => {
  const f = await fixture();
  const account = await f.account(pendingEmail);
  const context = f.context();
  const challenge = await f.service.forgotPassword(email, context);
  const code = await f.code();
  f.advance(300_000);
  await assert.rejects(() =>
    f.service.resetPassword(
      { challengeId: challenge.challengeId, code, password: ownerPassword },
      context,
    ),
  );
  assert.deepEqual(
    await f.repository.transaction('tenant-a', (tx) => tx.get('auth_accounts', account.id)),
    account,
  );
});
