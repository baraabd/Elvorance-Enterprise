import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { AppError } from '@elvorance/service-kit';
import { createClamAvScanner } from '../../services/delivery/src/infrastructure/clamav-artifact-scanner.ts';
import { scannedArtifactStore } from '../../services/delivery/src/infrastructure/scanned-artifact-store.ts';
import type { Project } from '../../services/delivery/src/domain/model.ts';
import { fixture, pdf, fileBody } from '../backend/delivery-fixture.ts';
import { call } from '../backend/helpers.ts';

// The engine is real; the single locally authored test signature is harmless and
// synthetic. This does not certify fresh production signatures, OIDC or real S3.
const blockedPdf = Buffer.from('%PDF-1.4\n% Elvorance harmless scanner test marker\n%%EOF\n');
const binary = '/usr/sbin/clamd';
const scope = 'loopback-real-clamd-synthetic-signatures-synthetic-identity-memory-storage';

test('real ClamAV daemon exercises the private-file adapter and delivery handlers', async (t) => {
  assert.equal(process.platform, 'linux');
  assert.equal(process.env.CI, 'true');
  assert.equal(process.env.ELVORANCE_DISPOSABLE_SCANNER, 'true');
  assert.equal(process.env.RAILWAY_PROJECT_ID, undefined);
  assert.equal(process.env.VERCEL, undefined);
  assert.match(process.env.GITHUB_SHA ?? '', /^[a-f0-9]{40}$/);
  const version = spawnSync(binary, ['--version'], { encoding: 'utf8', timeout: 5000 });
  assert.equal(version.status, 0, 'A real installed clamd binary is mandatory; no fallback');
  assert.match(version.stdout, /^ClamAV /);
  t.diagnostic('Engine: ' + version.stdout.trim() + '; synthetic local test signatures only.');
  const root = await mkdtemp(join(tmpdir(), 'elvorance-clamd-ci-'));
  assert.match(root, /^[A-Za-z0-9_/.\-]+$/, 'Configuration paths cannot contain directives');
  const db = join(root, 'db'),
    temporary = join(root, 'tmp');
  await mkdir(db, { mode: 0o700 });
  await mkdir(temporary, { mode: 0o700 });
  await writeFile(
    join(db, 'fixture.hsb'),
    `${createHash('sha256').update(blockedPdf).digest('hex')}:${blockedPdf.length}:Elvorance-CI-BlockedPdf\n`,
    { mode: 0o600 },
  );
  const reservation = createServer();
  await new Promise<void>((resolve, reject) => {
    reservation.once('error', reject);
    reservation.listen(0, '127.0.0.1', resolve);
  });
  const address = reservation.address();
  assert.ok(address && typeof address !== 'string');
  await new Promise<void>((resolve, reject) =>
    reservation.close((error) => (error ? reject(error) : resolve())),
  );
  // The daemon must bind this released loopback port itself. A collision fails the
  // fixture; it never terminates another process or changes any installed service.
  const config = join(root, 'clamd.conf');
  await writeFile(
    config,
    [
      'Foreground yes',
      `DatabaseDirectory ${db}`,
      `TemporaryDirectory ${temporary}`,
      `TCPSocket ${address.port}`,
      'TCPAddr 127.0.0.1',
      'MaxThreads 2',
      'MaxQueue 8',
      'StreamMaxLength 524288',
      'ReadTimeout 5',
      'CommandReadTimeout 5',
      'MaxFileSize 524288',
      'MaxScanSize 16777216',
      'MaxRecursion 8',
      'MaxFiles 100',
      'ScanPDF yes',
      'AlertEncrypted yes',
      'AlertExceedsMax yes',
    ].join('\n') + '\n',
    { mode: 0o600 },
  );
  const child = spawn(binary, ['--config-file=' + config], { stdio: ['ignore', 'pipe', 'pipe'] });
  let exited = false;
  let diagnostics = '';
  for (const stream of [child.stdout, child.stderr])
    stream?.on('data', (data: Buffer) => {
      diagnostics = (diagnostics + data.toString()).slice(-8000);
    });
  const closed = new Promise<void>((resolve) =>
    child.once('close', () => {
      exited = true;
      resolve();
    }),
  );
  const stop = async () => {
    if (!exited) child.kill('SIGTERM');
    if (!(await Promise.race([closed.then(() => true), delay(3000, false, { ref: false })])))
      child.kill('SIGKILL');
    assert.ok(
      await Promise.race([closed.then(() => true), delay(3000, false, { ref: false })]),
      'Own disposable scanner must exit',
    );
  };
  t.after(async () => {
    await stop();
    await rm(root, { recursive: true, force: true });
  });
  await once(child, 'spawn');
  const scanner = createClamAvScanner({ host: '127.0.0.1', port: address.port, timeoutMs: 2000 });
  const deadline = performance.now() + 20000;
  for (;;) {
    assert.equal(exited, false, 'Disposable clamd failed to start: ' + diagnostics);
    try {
      await scanner.assertClean(pdf);
      break;
    } catch (error) {
      if (performance.now() >= deadline) throw error;
      await delay(100);
    }
  }
  const checks: string[] = [];
  await t.test('real engine accepts the clean fixture', async () => {
    await scanner.assertClean(pdf);
    checks.push('clean');
  });
  await t.test(
    'real engine detects the harmless local signature and rejects its bytes',
    async () => {
      await assert.rejects(
        scanner.assertClean(blockedPdf),
        (error: unknown) => error instanceof AppError && error.code === 'ARTIFACT_MALWARE_DETECTED',
      );
      checks.push('detected');
    },
  );
  await t.test(
    'real handlers never store a detected file and serve only an owned scanned PDF',
    async () => {
      const { app, store, project } = await fixture(t);
      const protectedStore = scannedArtifactStore(
        {
          put: store.put.bind(store),
          read: store.read.bind(store),
          delete: store.delete.bind(store),
        },
        scanner,
      );
      store.put = (key, bytes) => protectedStore.put(key, bytes, 'application/pdf');
      store.read = protectedStore.read;
      store.delete = protectedStore.delete;
      const path = `/v1/projects/${project.id}/deliverables/d1/file`;
      const rejected = await call(app, 'POST', path, 'admin', {
        ...fileBody(project.version),
        base64: blockedPdf.toString('base64'),
      });
      assert.equal(rejected.status, 422, JSON.stringify(rejected.body));
      assert.equal(store.puts, 0);
      const saved = await call(app, 'POST', path, 'admin', fileBody(project.version), randomUUID());
      assert.equal(saved.status, 200, JSON.stringify(saved.body));
      assert.equal(store.puts, 1);
      assert.equal((saved.body as Project).version, project.version + 1);
      const bytes = await app.inject({
        method: 'GET',
        url: path,
        headers: { authorization: 'Bearer client' },
      });
      assert.equal(bytes.statusCode, 200);
      assert.deepEqual(bytes.rawPayload, pdf);
      assert.equal((await call(app, 'GET', path, 'otherClient')).status, 404);
      checks.push('authorized-http');
    },
  );
  await t.test('a stopped real scanner cannot produce a clean verdict', async () => {
    await stop();
    await assert.rejects(
      scanner.assertClean(pdf),
      (error: unknown) => error instanceof AppError && error.code === 'ARTIFACT_SCAN_UNAVAILABLE',
    );
    checks.push('outage');
  });
  await mkdir('dist/delivery-scanner', { recursive: true });
  await writeFile(
    'dist/delivery-scanner/acceptance.json',
    JSON.stringify(
      {
        schemaVersion: 1,
        passed: checks.length === 4,
        sourceSha: process.env.GITHUB_SHA,
        scope,
        engine: version.stdout.trim(),
        checks,
        hostedOidc: false,
        hostedObjectStorage: false,
        officialSignatureFreshness: false,
      },
      null,
      2,
    ) + '\n',
  );
  assert.equal(checks.length, 4, 'All real scanner scenarios are mandatory');
});
