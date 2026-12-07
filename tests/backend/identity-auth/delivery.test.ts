import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, TEST_PASSWORD } from './fixture.ts';
import type { DeliveryJob } from '../../../services/identity/src/infrastructure/auth-channel/otp-dispatcher.ts';
import { SecretBox } from '../../../services/identity/src/infrastructure/auth-channel/secret-box.ts';
import { deliveryConfig } from '../../../services/identity/src/infrastructure/auth-channel/delivery-config.ts';
import { GreenApiWhatsAppAuthTransport } from '../../../services/identity/src/infrastructure/auth-channel/green-api-whatsapp-auth.transport.ts';
import { MetaWhatsAppAuthTransport } from '../../../services/identity/src/infrastructure/auth-channel/meta-whatsapp-auth.transport.ts';
import { isGreenApiOrigin } from '../../../services/identity/src/infrastructure/auth-channel/green-api.config.ts';
import { SmtpEmailAuthTransport } from '../../../services/identity/src/infrastructure/auth-channel/email-auth.transport.ts';
test('encrypted dispatch jobs bind ciphertext to tenant and clear it after provider acceptance', async () => {
  const f = await fixture();
  await f.account();
  await f.service.login(
    { channel: 'email', email: 'person@example.test', password: TEST_PASSWORD },
    f.context(),
  );
  const jobs = await f.repository.transaction('tenant-a', (tx) =>
    tx.list<DeliveryJob>('auth_delivery_jobs'),
  );
  assert.equal(jobs.length, 1);
  const job = jobs[0];
  assert.ok(job?.sealed, 'Expected encrypted delivery job');
  assert.equal(JSON.stringify(jobs).includes('person@example.test'), false);
  assert.equal(f.messages.length, 0);
  await Promise.all([
    f.dispatcher.dispatch({ id: job.id, tenantId: 'tenant-a' }),
    f.dispatcher.dispatch({ id: job.id, tenantId: 'tenant-a' }),
  ]);
  assert.equal(f.messages.length, 1);
  const done = await f.repository.transaction('tenant-a', (tx) =>
    tx.get<DeliveryJob>('auth_delivery_jobs', job.id),
  );
  assert.equal(done?.sealed, null);
  assert.equal(done?.status, 'sent');
  const box = new SecretBox(Buffer.alloc(32, 9).toString('base64'));
  const sealed = box.seal({ code: '123456' }, 'tenant-a');
  assert.throws(() => box.open(sealed, 'tenant-b'));
  assert.deepEqual(box.open(sealed, 'tenant-a'), { code: '123456' });
});
test('superseded or expired queued codes are discarded, not sent', async () => {
  const f = await fixture();
  await f.account();
  const context = f.context();
  const challenge = await f.service.login(
    { channel: 'email', email: 'person@example.test', password: TEST_PASSWORD },
    context,
  );
  f.advance(60_000);
  await f.service.resendOtp(challenge.challengeId, context);
  await f.dispatcher.tick();
  assert.equal(f.messages.length, 1);
  const statuses = await f.repository.transaction('tenant-a', (tx) =>
    tx.list<DeliveryJob>('auth_delivery_jobs'),
  );
  assert.ok(statuses.some((j) => j.status === 'expired' && j.sealed === null));
  const expiredContext = f.context();
  await f.service.login(
    { channel: 'email', email: 'person@example.test', password: TEST_PASSWORD },
    expiredContext,
  );
  f.advance(300_000);
  await f.dispatcher.tick();
  assert.equal(f.messages.length, 1);
});
test('delivery retries are bounded, secrets purged, and error events contain no provider exception', async () => {
  const f = await fixture();
  await f.account();
  f.failDelivery(true);
  await f.service.login(
    { channel: 'email', email: 'person@example.test', password: TEST_PASSWORD },
    f.context(),
  );
  await f.dispatcher.tick();
  f.advance(10_000);
  await f.dispatcher.tick();
  f.advance(30_000);
  await f.dispatcher.tick();
  const rows = await f.repository.transaction('tenant-a', (tx) =>
    tx.list<DeliveryJob>('auth_delivery_jobs'),
  );
  assert.equal(rows[0]?.attempts, 3);
  assert.equal(rows[0]?.status, 'failed');
  assert.equal(rows[0]?.sealed, null);
  const events = await f.repository.transaction('tenant-a', (tx) =>
    tx.list('auth_audit_log', { action: 'otp_delivery_failed' }),
  );
  assert.equal(events.length, 1);
  assert.equal(JSON.stringify(events).includes('credential body'), false);
});
test('GREEN-API origin allowlist rejects redirect, credential and non-provider endpoints', () => {
  for (const url of [
    'http://api.green-api.com',
    'https://evil.test',
    'https://api.green-api.com.evil.test',
    'https://user:pass@api.green-api.com',
    'https://api.green-api.com/path',
    'https://api.green-api.com?x=1',
    'https://127.0.0.1',
    'https://api.green-api.com:8443',
  ])
    assert.equal(isGreenApiOrigin(url), false, url);
  assert.equal(isGreenApiOrigin('https://7107.api.greenapi.com'), true);
  assert.equal(isGreenApiOrigin('https://api.green-api.com'), true);
});
test('GREEN-API authorization state is shared; transport accepts only a message identifier and redacts exceptions', async () => {
  const config = deliveryConfig({
    WHATSAPP_PROVIDER: 'greenapi',
    GREEN_API_URL: 'https://7107.api.greenapi.com',
    GREEN_API_ID_INSTANCE: '12345',
    GREEN_API_TOKEN: 'private-test-token',
  });
  let states = 0;
  const requests: RequestInit[] = [];
  const fetcher: typeof fetch = async (url, init) => {
    assert.ok(init, 'Expected transport request options');
    requests.push(init);
    if (String(url).includes('getStateInstance')) {
      states++;
      return Response.json({ stateInstance: 'authorized' });
    }
    return Response.json({ idMessage: 'test-message-id' });
  };
  const transport = new GreenApiWhatsAppAuthTransport(config, fetcher);
  await Promise.all([
    transport.sendCode('+966501234567', '123456', new AbortController().signal),
    transport.sendCode('+966501234567', '234567', new AbortController().signal),
  ]);
  assert.equal(states, 1);
  assert.ok(requests.every((r) => r.redirect === 'error'));
  const failing = new GreenApiWhatsAppAuthTransport(config, async () => {
    throw new Error('private-test-token');
  });
  await assert.rejects(
    () => failing.sendCode('+966501234567', '123456', new AbortController().signal),
    (error) =>
      error instanceof Error &&
      !error.message.includes('private-test-token') &&
      error.cause === undefined,
  );
});
test('unconfigured or unapproved Meta and insecure production SMTP fail closed', async () => {
  let called = false;
  const meta = new MetaWhatsAppAuthTransport(deliveryConfig({}), async () => {
    called = true;
    return Response.json({});
  });
  await assert.rejects(() =>
    meta.sendCode('+966501234567', '123456', new AbortController().signal),
  );
  assert.equal(called, false);
  assert.throws(
    () =>
      new SmtpEmailAuthTransport(
        {
          host: '127.0.0.1',
          port: 1025,
          secure: false,
          username: '',
          password: '',
          from: 'test@example.test',
          allowInsecureLocal: true,
        },
        'production',
      ),
  );
  assert.equal(new SmtpEmailAuthTransport(undefined, 'production').isConfigured(), false);
});

test('missing encrypted delivery material fails closed without contacting providers', async () => {
  const f = await fixture();
  await f.account();
  await f.service.login(
    { channel: 'email', email: 'person@example.test', password: TEST_PASSWORD },
    f.context(),
  );
  const id = await f.repository.transaction('tenant-a', async (tx) => {
    const [job] = await tx.list<DeliveryJob>('auth_delivery_jobs');
    assert.ok(job, 'Expected issued delivery job');
    await tx.replace('auth_delivery_jobs', { ...job, sealed: null }, job.version);
    return job.id;
  });
  await f.dispatcher.tick();
  assert.equal(f.messages.length, 0);
  const failed = await f.repository.transaction('tenant-a', (tx) =>
    tx.get<DeliveryJob>('auth_delivery_jobs', id),
  );
  assert.equal(failed?.status, 'failed');
  assert.equal(failed?.sealed, null);
});
test('GREEN-API revalidates the configuration snapshot before any network request', async () => {
  let calls = 0;
  for (const values of [
    {},
    {
      GREEN_API_URL: 'https://evil.test',
      GREEN_API_ID_INSTANCE: '12345',
      GREEN_API_TOKEN: 'test-token',
    },
    {
      GREEN_API_URL: 'https://api.green-api.com',
      GREEN_API_ID_INSTANCE: '12345',
      GREEN_API_TOKEN: '   ',
    },
  ]) {
    const transport = new GreenApiWhatsAppAuthTransport(deliveryConfig(values), async () => {
      calls++;
      return Response.json({ idMessage: 'must-not-be-sent' });
    });
    await assert.rejects(() =>
      transport.sendCode('+966501234567', '123456', new AbortController().signal),
    );
  }
  assert.equal(calls, 0);
});
