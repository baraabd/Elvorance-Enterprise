import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryRepository } from '@elvorance/service-kit';
import { createApp } from '../../services/identity/src/app.ts';
import { tables } from '../../services/identity/src/infrastructure/migrations/001_initial.ts';
import { auth, call } from './helpers.ts';

test('S10 tenant profile edits persist, validate versions and replay safely without altering OIDC access', async (t) => {
  const repository = new MemoryRepository('identity', tables);
  const app = createApp({ repository, auth });
  t.after(() => app.close());
  const initial = await call(app, 'POST', '/v1/tenant', 'admin', {
    name: 'Elvorance Pilot',
    locale: 'ar',
    currency: 'SAR',
  });
  assert.equal(initial.status, 200);
  assert.equal(initial.body.version, 1);

  const change = {
    expectedVersion: initial.body.version,
    name: 'Elvorance Enterprise',
    locale: 'en',
    currency: 'SAR',
  };
  const idempotencyKey = 'tenant-profile-intent-20261201';
  const changed = await call(app, 'PATCH', '/v1/tenant', 'admin', change, idempotencyKey);
  assert.equal(changed.status, 200, JSON.stringify(changed.body));
  assert.equal(changed.body.name, change.name);
  assert.equal(changed.body.version, 2);
  assert.equal(changed.body.tenantId, 'tenant-a');
  assert.equal(changed.body.id, 'tenant-a');

  const retried = await call(app, 'PATCH', '/v1/tenant', 'admin', change, idempotencyKey);
  assert.equal(retried.status, 200);
  assert.deepEqual(retried.body, changed.body);
  const conflictingReplay = await call(
    app,
    'PATCH',
    '/v1/tenant',
    'admin',
    {
      ...change,
      name: 'Attempt to reuse intent for another change',
    },
    idempotencyKey,
  );
  assert.equal(conflictingReplay.status, 409);

  const stale = await call(app, 'PATCH', '/v1/tenant', 'admin', {
    expectedVersion: 1,
    name: 'Stale overwrite',
  });
  assert.equal(stale.status, 409);
  for (const token of ['rep', 'client', 'finance', 'support', 'delivery']) {
    const unauthorized = await call(app, 'PATCH', '/v1/tenant', token, {
      expectedVersion: 2,
      name: 'Not an administrator',
    });
    assert.equal(unauthorized.status, 403, token);
  }
  const foreign = await call(app, 'PATCH', '/v1/tenant', 'outsider', {
    expectedVersion: 2,
    name: 'Other tenant profile',
  });
  assert.equal(foreign.status, 404);

  for (const body of [
    { expectedVersion: 2, roles: ['admin'] },
    { expectedVersion: 2, name: 'Wrong', oidcIssuer: 'https://evil.example' },
    { expectedVersion: 2, name: '' },
    { expectedVersion: -1, name: 'Invalid version' },
    { expectedVersion: 2 },
    { expectedVersion: 2, name: 'A' },
    { expectedVersion: 2, currency: 'TOOLONG' },
  ]) {
    const rejected = await call(app, 'PATCH', '/v1/tenant', 'admin', body);
    assert.equal(rejected.status, 400, JSON.stringify({ body, response: rejected.body }));
  }

  const reloaded = await call(app, 'GET', '/v1/tenant', 'client');
  assert.equal(reloaded.status, 200);
  assert.deepEqual(reloaded.body.tenant, changed.body);
  assert.equal((await call(app, 'GET', '/v1/me', 'client')).body.principal.roles[0], 'client');
  assert.equal((await call(app, 'GET', '/v1/tenant', 'outsider')).body.tenant, null);
});

test('S10 tenant display profile cannot be updated before an admin creates it', async (t) => {
  const app = createApp({ repository: new MemoryRepository('identity', tables), auth });
  t.after(() => app.close());
  const missing = await call(app, 'PATCH', '/v1/tenant', 'admin', {
    expectedVersion: 1,
    name: 'No existing tenant',
  });
  assert.equal(missing.status, 404);
  assert.equal((await call(app, 'GET', '/v1/tenant', 'admin')).body.tenant, null);
});
