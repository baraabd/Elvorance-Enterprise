import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, TEST_SECRET } from './fixture.ts';
import {
  hashOtpCode,
  generateChallengeId,
  generateNumericCode,
  sameDigest,
} from '../../../services/identity/src/modules/iam/authentication/helpers/otp-codec.ts';
import type { VerificationToken } from '../../../services/identity/src/modules/iam/authentication/types.ts';
const input = {
  subject: 'verified-subject',
  purpose: 'LOGIN_OTP' as const,
  channel: 'email' as const,
  destination: ' USER@example.test ',
  binding: 'trusted-flow-a',
};
test('OTP uses six digits, opaque random challenge IDs, Argon2id and challenge/pepper binding', async () => {
  const ids = new Set(Array.from({ length: 100 }, () => generateChallengeId()));
  assert.equal(ids.size, 100);
  for (let i = 0; i < 100; i++) assert.match(generateNumericCode(), /^\d{6}$/);
  const id = generateChallengeId();
  const digest = await hashOtpCode('003456', id, TEST_SECRET);
  assert.match(digest, /^otp-v4:\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
  assert.equal(sameDigest(digest, await hashOtpCode('003456', id, TEST_SECRET)), true);
  assert.notEqual(digest, await hashOtpCode('003456', generateChallengeId(), TEST_SECRET));
  assert.notEqual(digest, await hashOtpCode('003456', id, TEST_SECRET + '-rotated'));
  await assert.rejects(() => hashOtpCode('12345', id, TEST_SECRET));
  await assert.rejects(() => hashOtpCode('123456', id, 'short'));
});
test('OTP never persists plaintext; normalizes contact and has a non-secret response envelope', async () => {
  const f = await fixture();
  const issued = await f.repository.transaction('tenant-a', (tx) => f.otp.issue(tx, input));
  const stored = await f.repository.transaction('tenant-a', (tx) =>
    tx.get<VerificationToken>('auth_verification_tokens', issued.challengeId),
  );
  assert.ok(stored, 'Expected persisted verification challenge');
  assert.equal(stored.deliveryTarget, 'user@example.test');
  assert.equal('rawCode' in stored, false);
  assert.equal(JSON.stringify(stored).includes(issued.rawCode), false);
  const publicValue = f.otp.publicChallenge(issued);
  assert.equal('rawCode' in publicValue, false);
  assert.equal(publicValue.expiresInSeconds, 300);
  assert.notEqual(publicValue.maskedDestination, stored?.deliveryTarget);
});
test('wrong attempt counter survives transaction commit and blocks the correct sixth attempt', async () => {
  const f = await fixture();
  const issued = await f.repository.transaction('tenant-a', (tx) => f.otp.issue(tx, input));
  const wrong = issued.rawCode === '000000' ? '000001' : '000000';
  for (let i = 0; i < 5; i++)
    assert.ok(
      'rejection' in
        (await f.repository.transaction('tenant-a', (tx) =>
          f.otp.verify(tx, issued.challengeId, wrong, input.binding, ['LOGIN_OTP']),
        )),
    );
  const stored = await f.repository.transaction('tenant-a', (tx) =>
    tx.get<VerificationToken>('auth_verification_tokens', issued.challengeId),
  );
  assert.equal(stored?.attempts, 5);
  assert.ok(
    'rejection' in
      (await f.repository.transaction('tenant-a', (tx) =>
        f.otp.verify(tx, issued.challengeId, issued.rawCode, input.binding, ['LOGIN_OTP']),
      )),
  );
});
test('purpose, interaction and tenant binding reject misuse without consuming the valid code', async () => {
  const f = await fixture();
  const issued = await f.repository.transaction('tenant-a', (tx) => f.otp.issue(tx, input));
  for (const [tenant, binding, purpose] of [
    ['tenant-b', input.binding, 'LOGIN_OTP'],
    ['tenant-a', 'wrong-flow', 'LOGIN_OTP'],
    ['tenant-a', input.binding, 'PASSWORD_RESET_OTP'],
  ] as const)
    assert.ok(
      'rejection' in
        (await f.repository.transaction(tenant, (tx) =>
          f.otp.verify(tx, issued.challengeId, issued.rawCode, binding, [purpose]),
        )),
    );
  assert.ok(
    'consumed' in
      (await f.repository.transaction('tenant-a', (tx) =>
        f.otp.verify(tx, issued.challengeId, issued.rawCode, input.binding, ['LOGIN_OTP']),
      )),
  );
});
test('concurrent verification consumes exactly once in the transactional test adapter', async () => {
  const f = await fixture();
  const issued = await f.repository.transaction('tenant-a', (tx) => f.otp.issue(tx, input));
  const results = await Promise.all(
    Array.from({ length: 4 }, () =>
      f.repository.transaction('tenant-a', (tx) =>
        f.otp.verify(tx, issued.challengeId, issued.rawCode, input.binding, ['LOGIN_OTP']),
      ),
    ),
  );
  assert.equal(results.filter((r) => 'consumed' in r).length, 1);
});
test('resend enforces cooldown/cap, rotates old code, retains attempts and the original channel', async () => {
  const f = await fixture();
  const issued = await f.repository.transaction('tenant-a', (tx) => f.otp.issue(tx, input));
  assert.ok(
    'rejection' in
      (await f.repository.transaction('tenant-a', (tx) =>
        f.otp.resend(tx, issued.challengeId, input.binding),
      )),
  );
  const wrong = issued.rawCode === '000000' ? '000001' : '000000';
  await f.repository.transaction('tenant-a', (tx) =>
    f.otp.verify(tx, issued.challengeId, wrong, input.binding, ['LOGIN_OTP']),
  );
  await f.repository.transaction('tenant-a', async (tx) => {
    const setting = await tx.get('auth_channel_settings', 'auth.otpChannel');
    assert.ok(setting, 'Expected saved authentication channel');
    await tx.replace('auth_channel_settings', { ...setting, value: 'whatsapp' }, setting.version);
  });
  let latest = issued;
  for (let i = 0; i < 3; i++) {
    f.advance(60_000);
    const result = await f.repository.transaction('tenant-a', (tx) =>
      f.otp.resend(tx, issued.challengeId, input.binding),
    );
    assert.ok(!('rejection' in result));
    latest = result;
    assert.equal(latest.channel, 'email');
  }
  f.advance(60_000);
  assert.ok(
    'rejection' in
      (await f.repository.transaction('tenant-a', (tx) =>
        f.otp.resend(tx, issued.challengeId, input.binding),
      )),
  );
  const stored = await f.repository.transaction('tenant-a', (tx) =>
    tx.get<VerificationToken>('auth_verification_tokens', issued.challengeId),
  );
  assert.equal(stored?.attempts, 1);
  assert.equal(stored?.resends, 3);
  assert.ok(
    'consumed' in
      (await f.repository.transaction('tenant-a', (tx) =>
        f.otp.verify(tx, latest.challengeId, latest.rawCode, input.binding, ['LOGIN_OTP']),
      )),
  );
});
test('expiration, replacement and rollback invalidate or discard challenges as intended', async () => {
  const f = await fixture();
  const old = await f.repository.transaction('tenant-a', (tx) => f.otp.issue(tx, input));
  const current = await f.repository.transaction('tenant-a', (tx) => f.otp.issue(tx, input));
  assert.ok(
    'rejection' in
      (await f.repository.transaction('tenant-a', (tx) =>
        f.otp.verify(tx, old.challengeId, old.rawCode, input.binding, ['LOGIN_OTP']),
      )),
  );
  f.advance(300_000);
  assert.ok(
    'rejection' in
      (await f.repository.transaction('tenant-a', (tx) =>
        f.otp.verify(tx, current.challengeId, current.rawCode, input.binding, ['LOGIN_OTP']),
      )),
  );
  await assert.rejects(() =>
    f.repository.transaction('tenant-a', async (tx) => {
      await f.otp.issue(tx, { ...input, subject: 'rollback' });
      throw new Error('rollback');
    }),
  );
  const rows = await f.repository.transaction('tenant-a', (tx) =>
    tx.list('auth_verification_tokens', { subject: 'rollback' }),
  );
  assert.equal(rows.length, 0);
});
