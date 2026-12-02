import { chmod, mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { Client } from 'pg';
import { adminUrl, command, snapshot } from '../staging/recovery.mts';
import {
  domains,
  ensure,
  identifier,
  ownedName,
  sourceRevision,
  stagingTarget,
} from '../staging/target.mts';
import {
  backupContext,
  decryptBackup,
  encryptBackup,
  encryptionKey,
  maximumObjectBytes,
  objectUrl,
  sha256,
  storeAndReadBack,
} from './backup-storage.mts';

export function assertBackupTarget(env: NodeJS.ProcessEnv = process.env): void {
  ensure(
    env.RAILWAY_PROJECT_ID === stagingTarget.projectId &&
      env.RAILWAY_ENVIRONMENT_ID === stagingTarget.environmentId,
    'BACKUP_ENVIRONMENT_REJECTED',
  );
  ensure(
    env.ELVORANCE_ENVIRONMENT === 'staging' && env.STAGING_OPERATION === 'retained-backup',
    'BACKUP_OPERATION_REJECTED',
  );
  ensure(
    env.BACKUP_RESTORE_REHEARSAL === 'new-isolated-databases',
    'BACKUP_RESTORE_CONSENT_REQUIRED',
  );
  const url = new URL(env.PGADMIN_URL ?? '');
  ensure(
    ['postgres:', 'postgresql:'].includes(url.protocol) &&
      url.hostname === 'postgres.railway.internal' &&
      url.port === '5432' &&
      !url.search &&
      !url.hash &&
      ['/railway', '/postgres'].includes(url.pathname),
    'BACKUP_DATABASE_TARGET_REJECTED',
  );
  objectUrl(`elvorance/staging/${'0'.repeat(24)}/manifest.json.enc`, env);
  encryptionKey(env.BACKUP_ENCRYPTION_KEY).fill(0);
}

export function restoreDatabaseName(runId: string, service: string): string {
  ensure(
    /^[a-f0-9]{24}$/.test(runId) &&
      ([...domains, 'keycloak'] as readonly string[]).includes(service),
    'BACKUP_RESTORE_NAME_REJECTED',
  );
  return `elvorance_restore_${runId.slice(0, 12)}_${service}`;
}

// Read through one opened descriptor, not a path stat/read pair. The limit is
// enforced while reading as well, so growth cannot turn a small stat into an
// unbounded allocation. Backup paths are inside a private per-run directory.
export async function readBoundedArchive(
  path: string,
  limit: number = maximumObjectBytes,
): Promise<Buffer> {
  ensure(
    Number.isSafeInteger(limit) && limit > 0 && limit <= maximumObjectBytes,
    'BACKUP_ARCHIVE_LIMIT_INVALID',
  );
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const metadata = await file.stat();
    ensure(metadata.isFile(), 'BACKUP_ARCHIVE_NOT_REGULAR');
    ensure(metadata.size <= limit, 'BACKUP_ARCHIVE_TOO_LARGE');
    const chunks: Buffer[] = [];
    const buffer = Buffer.alloc(Math.min(64 * 1024, limit + 1));
    let total = 0;
    while (true) {
      const { bytesRead } = await file.read(buffer, 0, buffer.length, null);
      if (bytesRead === 0) break;
      total += bytesRead;
      ensure(total <= limit, 'BACKUP_ARCHIVE_TOO_LARGE');
      chunks.push(Buffer.from(buffer.subarray(0, bytesRead)));
    }
    return Buffer.concat(chunks, total);
  } finally {
    await file.close();
  }
}

// A snapshot and an advisory lock belong to one PostgreSQL connection. Use a
// dedicated Client, not pool.query: an idle pooled connection may be retired
// while pg_dump or object storage is working, even when the pool has size one.
function databaseSession(url: URL): Client {
  const client = new Client({
    connectionString: url.href,
    connectionTimeoutMillis: 10000,
    statement_timeout: 20000,
  });
  // A lost connection remains failed; there is no silent reconnect or retry.
  // Keep the original error out of logs because it can contain endpoint data.
  client.on('error', () => undefined);
  return client;
}

export async function retainedBackup() {
  assertBackupTarget();
  const startedAt = new Date().toISOString();
  const started = performance.now();
  const source = sourceRevision();
  const runId = randomBytes(12).toString('hex');
  const key = encryptionKey(process.env.BACKUP_ENCRYPTION_KEY);
  const root = databaseSession(adminUrl());
  const directory = await mkdtemp(join(tmpdir(), 'elvorance-retained-backup-'));
  await chmod(directory, 0o700);
  const created: string[] = [];
  const objects: Array<Record<string, unknown>> = [];
  const sourceNames = new Set<string>([...domains.map(ownedName), 'railway', 'postgres']);
  let completed = false;
  let advisoryLocked = false;
  try {
    await root.connect();
    advisoryLocked =
      (await root.query<{ acquired: boolean }>('SELECT pg_try_advisory_lock(74821024) AS acquired'))
        .rows[0]?.acquired === true;
    ensure(advisoryLocked, 'BACKUP_ALREADY_RUNNING');
    const server = (
      await root.query<{ major: number }>(
        "SELECT current_setting('server_version_num')::integer / 10000 AS major",
      )
    ).rows[0];
    ensure(server?.major === 18, 'BACKUP_POSTGRES_VERSION_REJECTED');
    const databases = (
      await root.query<{ name: string; owner: string }>(
        'SELECT datname AS name,pg_get_userbyid(datdba) AS owner FROM pg_database WHERE NOT datistemplate ORDER BY datname',
      )
    ).rows;
    ensure(
      databases.every((item) => sourceNames.has(item.name)),
      'BACKUP_UNEXPECTED_DATABASE_IN_CLUSTER',
    );
    for (const service of domains)
      ensure(
        databases.some(
          (item) => item.name === ownedName(service) && item.owner === ownedName(service),
        ),
        'BACKUP_OWNERSHIP_MISMATCH',
      );
    ensure(
      databases.some((item) => item.name === 'railway'),
      'BACKUP_IDENTITY_DATABASE_MISSING',
    );
    for (const item of databases.filter((item) => item.name !== 'postgres')) {
      const service =
        item.name === 'railway' ? 'keycloak' : item.name.slice('elvorance_stg_'.length);
      const restored = restoreDatabaseName(runId, service);
      const live = databaseSession(adminUrl(item.name));
      const originalFile = join(directory, service + '.dump');
      const recoveredFile = join(directory, service + '.retrieved.dump');
      let before: Awaited<ReturnType<typeof snapshot>>;
      let exportedAt: string;
      const dumpStart = performance.now();
      console.log(
        'ELVORANCE_BACKUP_PHASE ' + JSON.stringify({ runId, service, phase: 'snapshot-and-dump' }),
      );
      try {
        await live.connect();
        await live.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        const size = (
          await live.query<{ bytes: string }>(
            'SELECT pg_database_size(current_database())::text AS bytes',
          )
        ).rows[0];
        ensure(
          size && Number(size.bytes) <= maximumObjectBytes,
          'BACKUP_DATABASE_TOO_LARGE_FOR_BOUNDED_JOB',
        );
        if (service === 'keycloak') {
          const realmTable = (
            await live.query<{ exists: boolean }>(
              "SELECT to_regclass('public.realm') IS NOT NULL AS exists",
            )
          ).rows[0];
          ensure(realmTable?.exists, 'BACKUP_IDENTITY_DATABASE_NOT_CONFIRMED');
        }
        before = await snapshot(live);
        const exported = (
          await live.query<{ snapshot: string }>('SELECT pg_export_snapshot() AS snapshot')
        ).rows[0];
        ensure(exported && /^[a-f0-9-]+$/i.test(exported.snapshot), 'BACKUP_SNAPSHOT_INVALID');
        exportedAt = new Date().toISOString();
        await command(
          'pg_dump',
          ['--format=custom', '--snapshot', exported.snapshot, '--file', originalFile],
          adminUrl(item.name),
        );
        await live.query('COMMIT');
      } finally {
        await live.query('ROLLBACK').catch(() => undefined);
        await live.end();
      }
      await chmod(originalFile, 0o600);
      const plaintext = await readBoundedArchive(originalFile);
      const plainHash = sha256(plaintext);
      const context = backupContext(item.name, runId);
      const encrypted = encryptBackup(plaintext, key, context);
      const objectKey = `elvorance/staging/${runId}/${service}.dump.enc`;
      console.log(
        'ELVORANCE_BACKUP_PHASE ' +
          JSON.stringify({ runId, service, phase: 'encrypted-storage-readback' }),
      );
      const remote = await storeAndReadBack(objectKey, encrypted);
      const recovered = decryptBackup(remote, key, context);
      ensure(sha256(recovered) === plainHash, 'BACKUP_DECRYPTED_HASH_MISMATCH');
      await writeFile(recoveredFile, recovered, { mode: 0o600, flag: 'wx' });
      plaintext.fill(0);
      recovered.fill(0);
      const record = {
        service,
        database: item.name,
        objectKey,
        context,
        exportedAt,
        plaintextSha256: plainHash,
        encryptedSha256: sha256(encrypted),
        encryptedBytes: encrypted.length,
        tables: before,
        restorePassed: false,
        backupMs: Math.round(performance.now() - dumpStart),
        restoreMs: 0,
      };
      objects.push(record);
      // Backup succeeds before any temporary restore mutation. Source databases are never changed.
      await root.query(
        `CREATE DATABASE ${identifier(restored)} OWNER ${identifier(item.owner)} TEMPLATE template0`,
      );
      created.push(restored);
      await root.query(`REVOKE ALL ON DATABASE ${identifier(restored)} FROM PUBLIC`);
      const restoreStart = performance.now();
      console.log(
        'ELVORANCE_BACKUP_PHASE ' + JSON.stringify({ runId, service, phase: 'isolated-restore' }),
      );
      await command(
        'pg_restore',
        ['--exit-on-error', '--no-privileges', recoveredFile],
        adminUrl(restored),
      );
      const restoredPool = databaseSession(adminUrl(restored));
      try {
        await restoredPool.connect();
        const after = await snapshot(restoredPool);
        ensure(
          JSON.stringify(before) === JSON.stringify(after),
          'BACKUP_RESTORED_ROWS_OR_RLS_MISMATCH',
        );
        record.restorePassed = true;
        record.restoreMs = Math.round(performance.now() - restoreStart);
      } finally {
        await restoredPool.end();
      }
      console.log(
        'ELVORANCE_BACKUP_DATABASE ' +
          JSON.stringify({
            runId,
            source,
            service,
            objectKey,
            encryptedSha256: record.encryptedSha256,
            encryptedBytes: record.encryptedBytes,
            restorePassed: record.restorePassed,
            backupMs: record.backupMs,
            restoreMs: record.restoreMs,
            tables: before.length,
          }),
      );
      await rm(originalFile);
      await rm(recoveredFile);
    }
    ensure(
      objects.length === domains.length + 1 && objects.every((item) => item.restorePassed === true),
      'BACKUP_INCOMPLETE',
    );
    const manifest = {
      schemaVersion: 1,
      scope: 'hosted-staging-encrypted-logical-backup-and-isolated-restore',
      projectId: stagingTarget.projectId,
      environmentId: stagingTarget.environmentId,
      source,
      runId,
      startedAt,
      finishedAt: new Date().toISOString(),
      objects,
      limitations: [
        'Per-database snapshots, not an atomic cross-database or broker snapshot',
        'Same-cluster restore rehearsal, not cross-region disaster recovery or PITR',
        'Retention, key escrow and scheduled recovery objectives require separate operational acceptance',
      ],
    };
    const manifestContext = backupContext('railway', runId);
    const encryptedManifest = encryptBackup(
      Buffer.from(JSON.stringify(manifest)),
      key,
      manifestContext,
    );
    const manifestKey = `elvorance/staging/${runId}/manifest.json.enc`;
    const readBack = await storeAndReadBack(manifestKey, encryptedManifest);
    ensure(
      sha256(decryptBackup(readBack, key, manifestContext)) === sha256(JSON.stringify(manifest)),
      'BACKUP_MANIFEST_VERIFICATION_FAILED',
    );
    completed = true;
    return {
      scope: manifest.scope,
      source,
      runId,
      startedAt,
      finishedAt: manifest.finishedAt,
      databases: objects.length,
      allRestoresPassed: true,
      manifestKey,
      manifestContext,
      manifestEncryptedSha256: sha256(encryptedManifest),
      elapsedMs: Math.round(performance.now() - started),
      passed: true,
      releaseApproval: false,
      limitations: manifest.limitations,
    };
  } finally {
    const failures: string[] = [];
    for (const database of [...created].reverse()) {
      try {
        ensure(
          database.startsWith(`elvorance_restore_${runId.slice(0, 12)}_`) &&
            !sourceNames.has(database),
          'BACKUP_CLEANUP_TARGET_REJECTED',
        );
        await root.query(`DROP DATABASE ${identifier(database)}`);
      } catch {
        failures.push(database);
      }
    }
    if (advisoryLocked)
      await root.query('SELECT pg_advisory_unlock(74821024)').catch(() => undefined);
    await root.end();
    await rm(directory, { recursive: true, force: true });
    key.fill(0);
    console.log(
      'ELVORANCE_BACKUP_CLEANUP ' +
        JSON.stringify({
          runId,
          backupCompleted: completed,
          retainedObjects: objects.length,
          temporaryDatabases: created.length,
          cleanupSucceeded: failures.length === 0,
          failedTemporaryDatabases: failures,
        }),
    );
    ensure(failures.length === 0, 'BACKUP_TEMPORARY_DATABASE_CLEANUP_FAILED');
  }
}
