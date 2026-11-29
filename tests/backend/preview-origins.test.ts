import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  augmentPreviewOrigins,
  parsePreviewOrigins,
  reconcilePreviewOrigins,
} from '../../infra/railway/staging/preview-origins.mts';
import { identityDefinition } from '../../infra/railway/staging/bootstrap.mts';
import type { AdminClient } from '../../infra/identity/admin-client.mts';
const origin = 'https://elvorance-staging-admin-abc123-baraa-abdullatifs-projects.vercel.app';
test('preview identity parser accepts exact role origins and rejects unsafe alternatives', () => {
  assert.deepEqual(parsePreviewOrigins(undefined), {});
  assert.deepEqual(parsePreviewOrigins(JSON.stringify({ admin: [origin] })), { admin: [origin] });
  for (const value of [
    { admin: ['*'] },
    { admin: [origin + '/'] },
    { admin: [origin + '?x=1'] },
    { client: [origin] },
    { admin: [origin, origin] },
    { admin: [] },
    { unknown: [origin] },
    [],
  ])
    assert.throws(() => parsePreviewOrigins(JSON.stringify(value)));
});
test('preview identity additions preserve Railway callbacks and all role/PKCE settings', () => {
  const before = identityDefinition();
  const after = augmentPreviewOrigins(before, { admin: [origin] });
  const client = after.realm.clients.find(
    (item) => item.clientId === 'elvorance-admin-web-staging',
  );
  const old = before.realm.clients.find((item) => item.clientId === 'elvorance-admin-web-staging');
  assert.ok(client && old);
  assert.deepEqual(client.redirectUris, [...old.redirectUris, origin + '/callback']);
  assert.deepEqual(client.protocolMappers, old.protocolMappers);
  assert.deepEqual(client.defaultClientScopes, old.defaultClientScopes);
  assert.deepEqual(client.attributes, old.attributes);
  for (const item of before.realm.clients.filter((item) => item.clientId !== client.clientId))
    assert.deepEqual(
      after.realm.clients.find((candidate) => candidate.clientId === item.clientId),
      item,
    );
});
test('preview identity mutation requires approval and verifies callback-only readback', async () => {
  const before = identityDefinition();
  const old = before.realm.clients.find((item) => item.clientId === 'elvorance-admin-web-staging');
  assert.ok(old);
  let current: Record<string, unknown> = { ...old, id: 'fixture-client-id' };
  const writes: unknown[] = [];
  const admin: AdminClient = {
    async get(path) {
      return path.includes('?clientId=') ? [{ id: 'fixture-client-id' }] : structuredClone(current);
    },
    async exists() {
      return true;
    },
    async write(method, path, body) {
      assert.equal(method, 'PUT');
      assert.ok(path.endsWith('/fixture-client-id'));
      assert.ok(body && typeof body === 'object');
      writes.push(body);
      assert.deepEqual(Object.keys(body).sort(), ['redirectUris', 'webOrigins']);
      current = { ...current, ...body };
    },
    async remove() {
      throw new Error('Deletion is forbidden.');
    },
  };
  const wanted = augmentPreviewOrigins(before, { admin: [origin] });
  await assert.rejects(
    () => reconcilePreviewOrigins(admin, wanted, { admin: [origin] }, false),
    /explicitly authorized/,
  );
  assert.equal(writes.length, 0);
  const result = await reconcilePreviewOrigins(admin, wanted, { admin: [origin] }, true);
  assert.equal(result.passed, true);
  assert.equal(writes.length, 1);
  await reconcilePreviewOrigins(admin, wanted, { admin: [origin] }, false);
  assert.equal(writes.length, 1, 'Idempotent readback must not write again.');
});
test('preview identity reconciliation refuses unsafe client policy before writing', async () => {
  const definition = identityDefinition();
  const old = definition.realm.clients.find(
    (item) => item.clientId === 'elvorance-admin-web-staging',
  );
  assert.ok(old);
  let writes = 0;
  const admin: AdminClient = {
    async get(path) {
      return path.includes('?clientId=') ? [{ id: 'fixture' }] : { ...old, fullScopeAllowed: true };
    },
    async exists() {
      return true;
    },
    async write() {
      writes++;
    },
    async remove() {
      throw new Error('Forbidden');
    },
  };
  await assert.rejects(
    () =>
      reconcilePreviewOrigins(
        admin,
        augmentPreviewOrigins(definition, { admin: [origin] }),
        { admin: [origin] },
        true,
      ),
    /security differs/,
  );
  assert.equal(writes, 0);
});

test('the observed shortened representative hostname remains an exact rep-only identity origin', () => {
  const short = 'https://elvorance-staging-4h1gskanr-baraa-abdullatifs-projects.vercel.app';
  assert.deepEqual(parsePreviewOrigins(JSON.stringify({ rep: [short] })), { rep: [short] });
  for (const role of ['admin', 'client'])
    assert.throws(() => parsePreviewOrigins(JSON.stringify({ [role]: [short] })));
  assert.throws(() => parsePreviewOrigins(JSON.stringify({ rep: [short + '/*'] })));
});
