import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  backupContext,
  backupEndpoint,
  backupBucket,
  boundedBody,
  decryptBackup,
  encryptBackup,
  encryptionKey,
  maximumObjectBytes,
  objectUrl,
  signedHeaders,
  storeAndReadBack,
} from '../../infra/railway/preproduction/backup-storage.mts';
import {
  assertBackupTarget,
  readBoundedArchive,
  restoreDatabaseName,
} from '../../infra/railway/preproduction/retained-backup.mts';
import { stagingTarget } from '../../infra/railway/staging/target.mts';

const run = '0123456789abcdef01234567';
const env: NodeJS.ProcessEnv = {
  RAILWAY_PROJECT_ID: stagingTarget.projectId,
  RAILWAY_ENVIRONMENT_ID: stagingTarget.environmentId,
  ELVORANCE_ENVIRONMENT: 'staging',
  STAGING_OPERATION: 'retained-backup',
  BACKUP_RESTORE_REHEARSAL: 'new-isolated-databases',
  PGADMIN_URL: 'postgresql://test:test@postgres.railway.internal:5432/railway',
  BACKUP_ENDPOINT: backupEndpoint,
  BACKUP_BUCKET: backupBucket,
  BACKUP_REGION: 'auto',
  BACKUP_ENCRYPTION_KEY: 'a1'.repeat(32),
  BACKUP_ACCESS_KEY_ID: 'synthetic-access-key',
  BACKUP_SECRET_ACCESS_KEY: 'synthetic-secret-for-tests-only',
};

test('retained backup: only the exact staging environment, private database and existing bucket are accepted', () => {
  assert.doesNotThrow(() => assertBackupTarget(env));
  for (const patch of [
    { RAILWAY_PROJECT_ID: 'another-project' },
    { RAILWAY_ENVIRONMENT_ID: 'production' },
    { ELVORANCE_ENVIRONMENT: 'production' },
    { STAGING_OPERATION: 'bootstrap' },
    { BACKUP_RESTORE_REHEARSAL: '' },
    { PGADMIN_URL: 'postgresql://test:test@postgres.railway.internal:5432/customer' },
    { PGADMIN_URL: 'postgresql://test:test@production.railway.internal:5432/railway' },
    {
      PGADMIN_URL: 'postgresql://test:test@postgres.railway.internal:5432/railway?sslmode=disable',
    },
    { PGADMIN_URL: 'https://postgres.railway.internal:5432/railway' },
    { BACKUP_ENDPOINT: 'https://attacker.invalid' },
    { BACKUP_BUCKET: 'another-bucket' },
    { BACKUP_REGION: 'us-east-1' },
    { BACKUP_ENCRYPTION_KEY: 'short' },
  ])
    assert.throws(() => assertBackupTarget({ ...env, ...patch }));
});

test('retained backup: new restore database names can never name a source database', () => {
  assert.equal(restoreDatabaseName(run, 'crm'), 'elvorance_restore_0123456789ab_crm');
  assert.equal(restoreDatabaseName(run, 'keycloak'), 'elvorance_restore_0123456789ab_keycloak');
  for (const name of ['postgres', 'railway', 'crm;drop database railway', '../crm', ''])
    assert.throws(() => restoreDatabaseName(run, name));
  for (const id of ['', 'bad', '../'.repeat(8), 'A'.repeat(24)])
    assert.throws(() => restoreDatabaseName(id, 'crm'));
});

test('retained backup: object paths cannot escape the assigned bucket or expose credentials in a URL', () => {
  const url = objectUrl(`elvorance/staging/${run}/crm.dump.enc`, env);
  assert.equal(url.host, `${backupBucket}.t3.storageapi.dev`);
  assert.equal(url.username + url.password + url.search + url.hash, '');
  for (const key of [
    '../secret',
    `elvorance/production/${run}/crm.dump.enc`,
    `elvorance/staging/${run}/../crm.dump.enc`,
    `elvorance/staging/${run}/crm.dump.enc?x=1`,
  ])
    assert.throws(() => objectUrl(key, env));
});

test('retained backup: AES-256-GCM roundtrip uses fresh nonces and authenticates context', () => {
  const key = encryptionKey(env.BACKUP_ENCRYPTION_KEY);
  const context = backupContext('elvorance_stg_crm', run);
  const source = Buffer.from('synthetic database archive');
  const first = encryptBackup(source, key, context);
  const second = encryptBackup(source, key, context);
  assert.notDeepEqual(first, second);
  assert.deepEqual(decryptBackup(first, key, context), source);
  assert.throws(
    () => decryptBackup(first, key, backupContext('elvorance_stg_sales', run)),
    /AUTHENTICATION_FAILED/,
  );
  assert.throws(() => decryptBackup(first, Buffer.alloc(32, 2), context), /AUTHENTICATION_FAILED/);
  for (const index of [10, 22, first.length - 1]) {
    const changed = Buffer.from(first);
    changed[index] = (changed[index] ?? 0) ^ 1;
    assert.throws(() => decryptBackup(changed, key, context));
  }
  assert.throws(() => decryptBackup(first.subarray(0, 20), key, context));
});

test('retained backup: encryption rejects malformed keys, scopes and oversized archives', () => {
  for (const key of [undefined, '', 'z'.repeat(64), 'aa'.repeat(31), 'aa'.repeat(33)])
    assert.throws(() => encryptionKey(key));
  assert.throws(() => backupContext('production', run));
  assert.throws(() => backupContext('railway', 'wrong'));
  assert.throws(() =>
    encryptBackup(
      Buffer.alloc(maximumObjectBytes + 1),
      Buffer.alloc(32),
      backupContext('railway', run),
    ),
  );
});

test('retained backup: signing matches the published AWS S3 SigV4 GET Object vector', () => {
  // Published AWS test secret, with a synthetic ID (the ID is not in the signed request).
  // This preserves the published signature without introducing an AWS-key-shaped fixture.
  const headers = signedHeaders(
    'GET',
    new URL('https://examplebucket.s3.amazonaws.com/test.txt'),
    new Uint8Array(),
    {
      accessKeyId: 'SYNTHETICEXAMPLE',
      secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
      region: 'us-east-1',
    },
    new Date('2013-05-24T00:00:00.000Z'),
    { range: 'bytes=0-9' },
  );
  assert.equal(
    headers.authorization,
    'AWS4-HMAC-SHA256 Credential=SYNTHETICEXAMPLE/20130524/us-east-1/s3/aws4_request,SignedHeaders=host;range;x-amz-content-sha256;x-amz-date,Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41',
  );
});

test('retained backup: signing refuses redirects-to-credentials shapes and header injection', () => {
  const credentials = {
    accessKeyId: 'test',
    secretAccessKey: 'only-a-test-secret-key',
    region: 'auto',
  };
  for (const url of [
    'http://example.test/a',
    'https://user:pass@example.test/a',
    'https://example.test/a?q=1',
    'https://example.test:444/a',
  ])
    assert.throws(() => signedHeaders('GET', new URL(url), new Uint8Array(), credentials));
  assert.throws(() =>
    signedHeaders(
      'GET',
      new URL('https://example.test/a'),
      new Uint8Array(),
      credentials,
      new Date(),
      { range: 'a\nInjected: yes' },
    ),
  );
});

test('retained backup: response size is enforced with and without Content-Length', async () => {
  assert.deepEqual(
    await boundedBody(new Response('test', { headers: { 'content-length': '4' } }), 4),
    Buffer.from('test'),
  );
  await assert.rejects(
    boundedBody(new Response('test', { headers: { 'content-length': '40' } }), 4),
    /TOO_LARGE/,
  );
  await assert.rejects(boundedBody(new Response('test'), 3), /TOO_LARGE/);
  await assert.rejects(
    boundedBody(new Response('test', { headers: { 'content-length': '5' } }), 5),
    /TRUNCATED/,
  );
});

test('retained backup: uploaded ciphertext must be retrieved byte-identically before restore', async () => {
  const original = globalThis.fetch;
  const encrypted = Buffer.from('ciphertext-test-fixture');
  const calls: string[] = [];
  globalThis.fetch = async (input, init) => {
    assert.equal(new URL(String(input)).hostname, `${backupBucket}.t3.storageapi.dev`);
    assert.equal(init?.redirect, 'error');
    assert.ok(new Headers(init?.headers).get('authorization')?.startsWith('AWS4-HMAC-SHA256 '));
    calls.push(init?.method ?? '');
    return init?.method === 'PUT' ? new Response(null, { status: 200 }) : new Response(encrypted);
  };
  try {
    assert.deepEqual(
      await storeAndReadBack(`elvorance/staging/${run}/crm.dump.enc`, encrypted, env),
      encrypted,
    );
    assert.deepEqual(calls, ['PUT', 'GET']);
    globalThis.fetch = async (_input, init) =>
      init?.method === 'PUT' ? new Response(null, { status: 200 }) : new Response('different');
    await assert.rejects(
      storeAndReadBack(`elvorance/staging/${run}/crm.dump.enc`, encrypted, env),
      /HASH_MISMATCH/,
    );
    globalThis.fetch = async () =>
      new Response('sensitive remote error not propagated', { status: 403 });
    await assert.rejects(
      storeAndReadBack(`elvorance/staging/${run}/crm.dump.enc`, encrypted, env),
      /^Error: BACKUP_UPLOAD_HTTP_403$/,
    );
  } finally {
    globalThis.fetch = original;
  }
});

test('retained backup: archive reads are descriptor-bound and strictly size-limited', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'elvorance-backup-read-test-'));
  const path = join(dir, 'archive.dump');
  try {
    await writeFile(path, 'test');
    assert.deepEqual(await readBoundedArchive(path, 4), Buffer.from('test'));
    await assert.rejects(readBoundedArchive(path, 3), /ARCHIVE_TOO_LARGE/);
    await assert.rejects(readBoundedArchive(path, 0), /ARCHIVE_LIMIT_INVALID/);
    await assert.rejects(readBoundedArchive(path, maximumObjectBytes + 1), /ARCHIVE_LIMIT_INVALID/);
    // A directory cannot be mistaken for an archive; files are closed on refusal.
    await assert.rejects(readBoundedArchive(dir, 4));
    await rm(path);
    await assert.rejects(readBoundedArchive(path, 4), /ENOENT/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
