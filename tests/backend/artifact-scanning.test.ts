import assert from 'node:assert/strict';
import { createServer, type Socket } from 'node:net';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { AppError } from '@elvorance/service-kit';
import {
  createClamAvScanner,
  scannerFromEnv,
} from '../../services/delivery/src/infrastructure/clamav-artifact-scanner.ts';
import { scannedArtifactStore } from '../../services/delivery/src/infrastructure/scanned-artifact-store.ts';
import { storeFromEnv } from '../../services/delivery/src/infrastructure/s3-artifact-store.ts';
import {
  MAX_DELIVERY_FILE_BYTES,
  artifactKey,
} from '../../services/delivery/src/application/artifact-files.ts';
import type { Project } from '../../services/delivery/src/domain/model.ts';
import { fixture, fileBody, pdf, PrivateObjectStore } from './delivery-fixture.ts';
import { call } from './helpers.ts';

// A protocol peer, not an antivirus engine. The separate real-clamd check must
// prove compatibility; neither test category is a hosted storage acceptance run.
async function peer(t: TestContext, reply: (socket: Socket, bytes: Buffer) => void) {
  const requests: Buffer[] = [];
  const connections = new Set<Socket>();
  const server = createServer((socket) => {
    connections.add(socket);
    socket.on('error', () => {});
    socket.on('close', () => connections.delete(socket));
    let input = Buffer.alloc(0);
    let replied = false;
    socket.on('data', (chunk) => {
      input = Buffer.concat([input, chunk]);
      assert.ok(input.length <= MAX_DELIVERY_FILE_BYTES + 100, 'Protocol input is bounded');
      if (replied || input.length < 10) return;
      assert.equal(input.subarray(0, 10).toString(), 'zINSTREAM\0');
      let offset = 10;
      const chunks: Buffer[] = [];
      while (offset + 4 <= input.length) {
        const size = input.readUInt32BE(offset);
        assert.ok(size <= 64 * 1024, 'Network-order chunk size is bounded');
        offset += 4;
        if (size === 0) {
          assert.equal(offset, input.length, 'No caller path or second command follows the bytes');
          replied = true;
          const bytes = Buffer.concat(chunks);
          requests.push(bytes);
          reply(socket, bytes);
          return;
        }
        if (offset + size > input.length) return;
        chunks.push(input.subarray(offset, offset + size));
        offset += size;
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(async () => {
    for (const socket of connections) socket.destroy();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return {
    requests,
    connections,
    scanner: createClamAvScanner({ host: '127.0.0.1', port: address.port, timeoutMs: 2000 }),
    port: address.port,
  };
}

const hasCode = (code: string) => (error: unknown) =>
  error instanceof AppError && error.code === code;

for (const size of [pdf.length, 64 * 1024 + 7, MAX_DELIVERY_FILE_BYTES]) {
  test(`ClamAV protocol scans exact bounded bytes across network framing: ${size}`, async (t) => {
    const bytes = Buffer.alloc(size, 65);
    const remote = await peer(t, (socket) => {
      socket.write('stream: ');
      setImmediate(() => socket.end('OK\0'));
    });
    await remote.scanner.assertClean(bytes);
    assert.deepEqual(remote.requests, [bytes]);
  });
}

test('ClamAV clean prefix cannot conceal a second verdict or incomplete response', async (t) => {
  for (const reply of [
    'stream: OK',
    'stream: OK\0stream: CI-Synthetic FOUND\0',
    'stream: OK\0trailing',
    'UNKNOWN COMMAND\0',
    'stream: permission denied ERROR\0',
    'stream: OK\n',
    '',
  ]) {
    const remote = await peer(t, (socket) => socket.end(reply));
    await assert.rejects(remote.scanner.assertClean(pdf), hasCode('ARTIFACT_SCAN_UNAVAILABLE'));
  }
});

test('ClamAV detection is rejected without disclosing engine output', async (t) => {
  const remote = await peer(t, (socket) =>
    socket.end('stream: CI-Synthetic-Private-Label FOUND\0'),
  );
  await assert.rejects(remote.scanner.assertClean(pdf), (error: unknown) => {
    assert.ok(error instanceof AppError);
    assert.equal(error.statusCode, 422);
    assert.equal(error.code, 'ARTIFACT_MALWARE_DETECTED');
    assert.doesNotMatch(error.message, /Private-Label|stream:/);
    return true;
  });
});

test('ClamAV oversized replies and connection resets fail closed', async (t) => {
  const oversized = await peer(t, (socket) => socket.end('x'.repeat(4097)));
  await assert.rejects(oversized.scanner.assertClean(pdf), hasCode('ARTIFACT_SCAN_UNAVAILABLE'));
  const reset = await peer(t, (socket) => socket.destroy());
  await assert.rejects(reset.scanner.assertClean(pdf), hasCode('ARTIFACT_SCAN_UNAVAILABLE'));
});

test('ClamAV enforces an absolute deadline even when a peer drips response bytes', async (t) => {
  const remote = await peer(t, (socket) => {
    const timer = setInterval(() => socket.write('s'), 15);
    socket.once('close', () => clearInterval(timer));
  });
  const scanner = createClamAvScanner({ host: '127.0.0.1', port: remote.port, timeoutMs: 100 });
  await assert.rejects(scanner.assertClean(pdf), hasCode('ARTIFACT_SCAN_TIMEOUT'));
  await delay(30);
  assert.equal(remote.connections.size, 0, 'Timeout releases the connection');
});

test('ClamAV honors cancellation before and during scanning and releases capacity', async (t) => {
  const remote = await peer(t, () => {});
  await assert.rejects(
    remote.scanner.assertClean(pdf, AbortSignal.abort()),
    hasCode('ARTIFACT_SCAN_TIMEOUT'),
  );
  assert.equal(remote.requests.length, 0);
  for (let count = 0; count < 5; count++) {
    const controller = new AbortController();
    const scan = remote.scanner.assertClean(pdf, controller.signal);
    controller.abort();
    await assert.rejects(scan, hasCode('ARTIFACT_SCAN_TIMEOUT'));
  }
});

test('ClamAV refuses excess concurrent work without queuing unbounded file bytes', async (t) => {
  const remote = await peer(t, () => {});
  const controllers = Array.from({ length: 4 }, () => new AbortController());
  const operations = controllers.map((controller) =>
    assert.rejects(
      remote.scanner.assertClean(pdf, controller.signal),
      hasCode('ARTIFACT_SCAN_TIMEOUT'),
    ),
  );
  await assert.rejects(remote.scanner.assertClean(pdf), hasCode('ARTIFACT_SCAN_UNAVAILABLE'));
  for (const controller of controllers) controller.abort();
  await Promise.all(operations);
  await assert.rejects(
    remote.scanner.assertClean(pdf, AbortSignal.abort()),
    hasCode('ARTIFACT_SCAN_TIMEOUT'),
  );
});

test('ClamAV configuration rejects public origins, path tricks and mutable redirection', async (t) => {
  for (const host of [
    '',
    'example.com',
    'https://scan.railway.internal',
    'scan.railway.internal.evil.test',
    '127.1',
    'localhost',
    'scan.railway.internal\n',
    '10.0.0.1',
    'user@scan.railway.internal',
  ])
    assert.throws(
      () => createClamAvScanner({ host, port: 3310, timeoutMs: 1000 }),
      hasCode('CONFIGURATION'),
    );
  for (const port of [0, -1, 65536, 1.5, NaN])
    assert.throws(() => createClamAvScanner({ host: '127.0.0.1', port, timeoutMs: 1000 }));
  for (const timeoutMs of [0, 99, 5001, Infinity, 100.5])
    assert.throws(() => createClamAvScanner({ host: '127.0.0.1', port: 3310, timeoutMs }));
  for (const port of ['+3310', '0xcee', '3310\n', '3.3'])
    assert.throws(() =>
      scannerFromEnv({
        DELIVERY_ARTIFACT_SCAN_HOST: 'scanner.railway.internal',
        DELIVERY_ARTIFACT_SCAN_PORT: port,
      }),
    );
  const remote = await peer(t, (socket) => socket.end('stream: OK\0'));
  const options = { host: '127.0.0.1', port: remote.port, timeoutMs: 1000 };
  const scanner = createClamAvScanner(options);
  options.host = 'example.com';
  options.port = 1;
  await scanner.assertClean(pdf);
  assert.deepEqual(remote.requests, [pdf]);
  await assert.rejects(scanner.assertClean(new Uint8Array(0)), hasCode('INVALID_FILE'));
  await assert.rejects(
    scanner.assertClean(new Uint8Array(MAX_DELIVERY_FILE_BYTES + 1)),
    hasCode('INVALID_FILE'),
  );
});

test('configured private S3 storage cannot start without scanning, including production and test environments', () => {
  const env = {
    DELIVERY_ARTIFACT_BUCKET: 'private-test-bucket',
    DELIVERY_ARTIFACT_REGION: 'test',
    DELIVERY_ARTIFACT_ENDPOINT: 'https://objects.example.test',
    DELIVERY_ARTIFACT_ACCESS_KEY_ID: 'not-a-secret',
    DELIVERY_ARTIFACT_SECRET_ACCESS_KEY: 'synthetic-only',
  };
  assert.equal(storeFromEnv({}), undefined);
  for (const NODE_ENV of ['production', 'development', 'test'])
    assert.throws(() => storeFromEnv({ ...env, NODE_ENV }), hasCode('CONFIGURATION'));
  assert.throws(
    () => storeFromEnv({ DELIVERY_ARTIFACT_SCAN_HOST: 'scanner.railway.internal' }),
    hasCode('CONFIGURATION'),
  );
  assert.ok(storeFromEnv({ ...env, DELIVERY_ARTIFACT_SCAN_HOST: 'scanner.railway.internal' }));
});

test('private scanning protects immutable byte snapshots and rejects scanner mutation', async () => {
  const store = new PrivateObjectStore();
  let release: () => void = () => {};
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  const protectedStore = scannedArtifactStore(store, { assertClean: async () => waiting });
  const input = new Uint8Array(pdf);
  const put = protectedStore.put('synthetic-key', input, 'application/pdf');
  input.fill(0);
  release();
  await put;
  assert.deepEqual(Buffer.from(await store.read('synthetic-key')), pdf);
  const mutating = scannedArtifactStore(store, {
    assertClean: async (bytes) => {
      bytes.fill(0);
    },
  });
  await assert.rejects(
    mutating.put('other-key', pdf, 'application/pdf'),
    hasCode('ARTIFACT_INTEGRITY'),
  );
  assert.equal(store.puts, 1);
});

test('private scanner failures neither write nor disclose storage bytes and preserve compensation', async () => {
  const store = new PrivateObjectStore();
  await store.put('existing-key', pdf);
  const protectedStore = scannedArtifactStore(store, {
    assertClean: async () => {
      throw new Error('confidential engine diagnostics');
    },
  });
  await assert.rejects(
    protectedStore.put('new-key', pdf, 'application/pdf'),
    hasCode('ARTIFACT_SCAN_UNAVAILABLE'),
  );
  await assert.rejects(protectedStore.read('existing-key'), (error: unknown) => {
    assert.ok(error instanceof AppError);
    assert.doesNotMatch(error.message, /confidential/);
    return error.code === 'ARTIFACT_SCAN_UNAVAILABLE';
  });
  assert.equal(store.puts, 1);
  await protectedStore.delete('existing-key');
  assert.equal(store.files.size, 0);
});

test('real delivery handlers reject unscanned uploads and downloads without weakening ownership or idempotency', async (t) => {
  const { app, store, project } = await fixture(t);
  let verdict: 'clean' | 'blocked' | 'unavailable' = 'blocked';
  let scans = 0;
  const protectedStore = scannedArtifactStore(
    { put: store.put.bind(store), read: store.read.bind(store), delete: store.delete.bind(store) },
    {
      async assertClean() {
        scans++;
        if (verdict === 'blocked')
          throw new AppError(422, 'ARTIFACT_MALWARE_DETECTED', 'File rejected');
        if (verdict === 'unavailable') throw new Error('private upstream diagnostics');
      },
    },
  );
  store.put = (key, bytes) => protectedStore.put(key, bytes, 'application/pdf');
  store.read = protectedStore.read;
  store.delete = protectedStore.delete;
  const path = `/v1/projects/${project.id}/deliverables/d1/file`;
  const intent = randomUUID();
  const denied = await call(app, 'POST', path, 'client', fileBody(project.version));
  assert.equal(denied.status, 403);
  assert.equal(scans, 0);
  for (const state of ['blocked', 'unavailable'] as const) {
    verdict = state;
    const result = await call(app, 'POST', path, 'admin', fileBody(project.version), intent);
    assert.equal(result.status, state === 'blocked' ? 422 : 503);
    assert.equal(store.puts, 0);
    const unchanged = await call(app, 'GET', `/v1/projects/${project.id}`, 'admin');
    assert.equal((unchanged.body as Project).version, project.version);
    assert.equal((unchanged.body as Project).deliverables[0]?.file, undefined);
  }
  verdict = 'clean';
  const uploaded = await call(app, 'POST', path, 'admin', fileBody(project.version), intent);
  assert.equal(uploaded.status, 200, JSON.stringify(uploaded.body));
  const file = (uploaded.body as Project).deliverables[0]?.file;
  assert.ok(file);
  assert.equal(store.puts, 1);
  const scansAfterUpload = scans;
  const replay = await call(app, 'POST', path, 'admin', fileBody(project.version), intent);
  assert.equal(replay.status, 200);
  assert.equal(store.puts, 1);
  assert.equal(scans, scansAfterUpload);
  for (const actor of ['otherClient', 'otherRep', 'outsider']) {
    assert.equal((await call(app, 'GET', path, actor)).status, 404);
    assert.equal(scans, scansAfterUpload);
  }
  const download = await app.inject({
    method: 'GET',
    url: path,
    headers: { authorization: 'Bearer client' },
  });
  assert.equal(download.statusCode, 200);
  assert.deepEqual(download.rawPayload, pdf);
  verdict = 'blocked';
  const blocked = await app.inject({
    method: 'GET',
    url: path,
    headers: { authorization: 'Bearer client' },
  });
  assert.equal(blocked.statusCode, 422);
  assert.doesNotMatch(blocked.body, /%PDF/);
  assert.ok(
    store.files.has(artifactKey('tenant-a', project.id, file.id)),
    'Read rejection must not delete immutable history',
  );
});
