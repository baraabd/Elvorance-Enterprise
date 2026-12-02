import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { MemoryRepository } from '@elvorance/service-kit';
import { createApp } from '../../services/delivery/src/app.ts';
import { tables } from '../../services/delivery/src/infrastructure/migrations/001_initial.ts';
import {
  artifactKey,
  parsePdfAttachment,
  type ArtifactStore,
} from '../../services/delivery/src/application/artifact-files.ts';
import { storeFromEnv } from '../../services/delivery/src/infrastructure/s3-artifact-store.ts';
import type { Project } from '../../services/delivery/src/domain/model.ts';
import { auth, call } from './helpers.ts';

const pdf = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n');
const filename = 'Customer-product.pdf';
const fileBody = (expectedVersion: number, revision = 1) => ({
  filename,
  contentType: 'application/pdf',
  base64: pdf.toString('base64'),
  expectedVersion,
  revision,
});
class PrivateObjectStore implements ArtifactStore {
  readonly files = new Map<string, Uint8Array>();
  puts = 0;
  async put(key: string, bytes: Uint8Array) {
    this.puts++;
    this.files.set(key, new Uint8Array(bytes));
  }
  async read(key: string, _signal?: AbortSignal) {
    const found = this.files.get(key);
    if (!found) throw new Error('Missing fixture object');
    return found;
  }
  async delete(key: string) {
    this.files.delete(key);
  }
}
async function fixture(t: { after: (fn: () => Promise<void>) => void }) {
  const repository = new MemoryRepository('delivery', tables);
  const store = new PrivateObjectStore();
  const app = createApp({ repository, auth, artifactStore: store });
  t.after(() => app.close());
  const project = await repository.transaction('tenant-a', (tx) =>
    tx.insert<Project>('projects', {
      contractId: randomUUID(),
      clientId: 'client-a',
      repId: 'rep-a',
      title: 'Real protected file acceptance',
      status: 'active',
      progress: 95,
      contractSnapshot: {
        contractId: 'c',
        quoteId: 'q',
        visitId: 'v',
        clientId: 'client-a',
        repId: 'rep-a',
        customerName: 'Test customer',
        currency: 'SAR',
        totalMinor: 10000,
        terms: 'Synthetic agreement',
        items: [],
        paymentPlan: [],
        approvedAt: new Date().toISOString(),
      },
      milestones: [
        {
          id: 'm1',
          title: 'Delivery',
          status: 'done',
          dueOn: null,
          completedAt: new Date().toISOString(),
        },
      ],
      deliverables: [
        {
          id: 'd1',
          milestoneId: 'm1',
          title: 'Completed document',
          content: 'A real PDF is attached for review',
          url: null,
          status: 'pending',
          revision: 1,
          submittedAt: new Date().toISOString(),
          reviewedAt: null,
          feedback: '',
          history: [],
        },
      ],
      startedAt: new Date().toISOString(),
      completedAt: null,
    }),
  );
  return { app, repository, store, project };
}

test('authorized real PDF upload, authenticated download, checksum, revision history and idempotent retry', async (t) => {
  const { app, store, project, repository } = await fixture(t);
  const path = `/v1/projects/${project.id}/deliverables/d1/file`;
  const intent = randomUUID();
  const uploaded = await call(app, 'POST', path, 'admin', fileBody(project.version), intent);
  assert.equal(uploaded.status, 200, JSON.stringify(uploaded.body));
  const saved = (uploaded.body as Project).deliverables[0]?.file;
  assert.ok(saved && saved.revision === 1);
  assert.equal(saved.sha256, createHash('sha256').update(pdf).digest('hex'));
  assert.equal(saved.byteLength, pdf.length);
  assert.equal(saved.filename, filename);
  assert.equal(store.puts, 1);
  assert.equal(store.files.size, 1);

  const again = await call(app, 'POST', path, 'admin', fileBody(project.version), intent);
  assert.equal(again.status, 200, JSON.stringify(again.body));
  assert.equal((again.body as Project).version, (uploaded.body as Project).version);
  assert.equal(store.puts, 1, 'cached idempotency result must not duplicate object');
  const denied = await call(app, 'POST', path, 'client', fileBody(project.version));
  assert.equal(denied.status, 403);
  const otherTenant = await call(app, 'POST', path, 'outsider', fileBody(project.version));
  assert.equal(otherTenant.status, 404);
  const stale = await call(app, 'POST', path, 'admin', fileBody(project.version));
  assert.equal(stale.status, 409);
  assert.equal(store.puts, 1);

  for (const [actor, code] of [
    ['client', 200],
    ['admin', 200],
    ['rep', 200],
    ['otherClient', 404],
    ['otherRep', 404],
    ['outsider', 404],
    ['support', 403],
  ] as const) {
    const response = await app.inject({
      method: 'GET',
      url: path,
      headers: { authorization: `Bearer ${actor}` },
    });
    assert.equal(response.statusCode, code, actor + ' ' + response.body);
    if (code === 200) {
      assert.deepEqual(response.rawPayload, pdf);
      assert.equal(response.headers['content-type'], 'application/pdf');
      assert.match(String(response.headers['content-disposition']), /^attachment;/);
      assert.equal(response.headers['x-content-sha256'], saved.sha256);
      assert.equal(response.headers['cache-control'], 'no-store');
    }
  }

  const request = await call(
    app,
    'POST',
    `/v1/projects/${project.id}/deliverables/d1/review`,
    'client',
    {
      expectedVersion: (uploaded.body as Project).version,
      revision: 1,
      decision: 'changes_requested',
      feedback: 'Please update the document.',
    },
  );
  assert.equal(request.status, 200, JSON.stringify(request.body));
  const revised = await call(
    app,
    'POST',
    `/v1/projects/${project.id}/deliverables/d1/revise`,
    'admin',
    {
      expectedVersion: (request.body as Project).version,
      title: 'Revised document',
      content: 'Revised product release with updated content',
      url: null,
    },
  );
  assert.equal(revised.status, 200, JSON.stringify(revised.body));
  const item = (revised.body as Project).deliverables[0];
  assert.ok(item);
  assert.equal(item.revision, 2);
  assert.equal(item.file, null, 'a previous revision PDF must not be approved as a new revision');
  assert.equal(item.history[0]?.file?.sha256, saved.sha256);
  const missing = await app.inject({
    method: 'GET',
    url: path,
    headers: { authorization: 'Bearer client' },
  });
  assert.equal(missing.statusCode, 404);
  const republished = await call(
    app,
    'POST',
    path,
    'delivery',
    fileBody((revised.body as Project).version, 2),
  );
  assert.equal(republished.status, 200, JSON.stringify(republished.body));
  assert.equal((republished.body as Project).deliverables[0]?.file?.revision, 2);
  assert.equal(store.files.size, 2, 'old revisions remain immutable for audit');
});

test('reject invalid, oversized, renamed or forged PDF without writing private objects', async (t) => {
  const { app, store, project } = await fixture(t);
  const path = `/v1/projects/${project.id}/deliverables/d1/file`;
  const payloads = [
    { ...fileBody(project.version), filename: '../evil.pdf' },
    { ...fileBody(project.version), filename: 'invoice.pdf\r\nX-Injected: 1' },
    { ...fileBody(project.version), filename: 'invoice.html' },
    { ...fileBody(project.version), contentType: 'text/html' },
    {
      ...fileBody(project.version),
      base64: Buffer.from('<script>alert(1)</script>').toString('base64'),
    },
    { ...fileBody(project.version), base64: 'abcd===' },
    { ...fileBody(project.version), revision: 4 },
  ];
  for (const item of payloads) {
    const response = await call(app, 'POST', path, 'admin', item);
    assert.ok(response.status >= 400 && response.status < 500, JSON.stringify(response.body));
  }
  assert.equal(store.puts, 0);
  assert.throws(() =>
    parsePdfAttachment({
      filename,
      contentType: 'application/pdf',
      base64: Buffer.alloc(513 * 1024, 1).toString('base64'),
    }),
  );
});

test('private storage fails closed and verifies data corruption before any bytes are delivered', async (t) => {
  assert.equal(storeFromEnv({}), undefined);
  for (const bad of [
    { DELIVERY_ARTIFACT_BUCKET: 'bucket' },
    {
      DELIVERY_ARTIFACT_BUCKET: 'private-bucket',
      DELIVERY_ARTIFACT_REGION: 'sin',
      DELIVERY_ARTIFACT_ENDPOINT: 'http://example.test/',
      DELIVERY_ARTIFACT_ACCESS_KEY_ID: 'test',
      DELIVERY_ARTIFACT_SECRET_ACCESS_KEY: 'test',
    },
  ])
    assert.throws(() => storeFromEnv(bad));

  const { app, store, project } = await fixture(t);
  const path = `/v1/projects/${project.id}/deliverables/d1/file`;
  const uploaded = await call(app, 'POST', path, 'admin', fileBody(project.version));
  assert.equal(uploaded.status, 200, JSON.stringify(uploaded.body));
  const id = (uploaded.body as Project).deliverables[0]?.file?.id;
  assert.ok(id);
  store.files.set(artifactKey('tenant-a', project.id, id), Buffer.from('tampered'));
  const invalid = await app.inject({
    method: 'GET',
    url: path,
    headers: { authorization: 'Bearer client' },
  });
  assert.equal(invalid.statusCode, 502);
  assert.match(invalid.body, /ARTIFACT_INTEGRITY/);

  const { repository: emptyStoreRepo, project: pendingProject } = await fixture(t);
  const missingStoreApp = createApp({ repository: emptyStoreRepo, auth });
  t.after(() => missingStoreApp.close());
  const unavailable = await missingStoreApp.inject({
    method: 'POST',
    url: `/v1/projects/${pendingProject.id}/deliverables/d1/file`,
    headers: { authorization: 'Bearer admin', 'idempotency-key': randomUUID() },
    payload: fileBody(pendingProject.version),
  });
  assert.equal(unavailable.statusCode, 503);
});

test('private object GET executes after the tenant transaction is released', async (t) => {
  const { repository, store, project } = await fixture(t);
  let insideTransaction = 0;
  const tracked = new Proxy(repository, {
    get(target, property) {
      if (property === 'transaction') {
        return <T>(
          tenantId: string,
          operation: (tx: Parameters<Parameters<typeof target.transaction>[1]>[0]) => Promise<T>,
        ) =>
          target.transaction(tenantId, async (tx) => {
            insideTransaction++;
            try {
              return await operation(tx);
            } finally {
              insideTransaction--;
            }
          });
      }
      const value: unknown = Reflect.get(target, property);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  const app = createApp({ repository: tracked, auth, artifactStore: store });
  t.after(() => app.close());
  const path = `/v1/projects/${project.id}/deliverables/d1/file`;
  const upload = await call(app, 'POST', path, 'admin', fileBody(project.version));
  assert.equal(upload.status, 200, JSON.stringify(upload.body));
  const read = store.read.bind(store);
  store.read = async (key, signal) => {
    assert.equal(
      insideTransaction,
      0,
      'External object storage must not block a tenant DB transaction',
    );
    assert.ok(signal, 'A remote object read must have an explicit abort deadline');
    return read(key);
  };
  const response = await app.inject({
    method: 'GET',
    url: path,
    headers: { authorization: 'Bearer client' },
  });
  assert.equal(response.statusCode, 200, response.body);
  assert.deepEqual(response.rawPayload, pdf);
  assert.equal(insideTransaction, 0);
});
