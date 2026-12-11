import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { test, type TestContext } from 'node:test';
import { AppError, type Transaction } from '@elvorance/service-kit';
import { createApp } from '../../services/delivery/src/app.ts';
import type { Project } from '../../services/delivery/src/domain/model.ts';
import { artifactKey } from '../../services/delivery/src/application/artifact-files.ts';
import { auth, call, principals } from './helpers.ts';
import { fixture, fileBody, pdf } from './delivery-fixture.ts';

const replacementPdf = Buffer.from(
  '%PDF-1.4\n% New customer-approved product content\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n',
);
const replacement = (version: number, revision = 1) => ({
  ...fileBody(version, revision),
  base64: replacementPdf.toString('base64'),
});
const successful = (result: Awaited<ReturnType<typeof call>>): Project => {
  assert.equal(result.status, 200, JSON.stringify(result.body));
  return result.body as Project;
};
async function requestedRevision(t: TestContext, withFile = true) {
  const f = await fixture(t);
  const filePath = `/v1/projects/${f.project.id}/deliverables/d1/file`;
  const reviewPath = `/v1/projects/${f.project.id}/deliverables/d1/review`;
  const current = withFile
    ? successful(await call(f.app, 'POST', filePath, 'admin', fileBody(f.project.version)))
    : f.project;
  const requested = successful(
    await call(f.app, 'POST', reviewPath, 'client', {
      expectedVersion: current.version,
      revision: 1,
      decision: 'changes_requested',
      feedback: 'Please update the delivery content.',
    }),
  );
  const saved = () =>
    f.repository.transaction('tenant-a', (tx) => tx.get<Project>('projects', f.project.id));
  return { ...f, current, requested, filePath, reviewPath, saved };
}

test('PDF-only revision preserves text/history and reaches customer approval and project completion', async (t) => {
  const f = await requestedRevision(t);
  const previous = f.requested.deliverables[0];
  assert.ok(previous);
  assert.ok(previous.file);
  const intent = randomUUID();
  const input = replacement(f.requested.version);
  const revised = successful(await call(f.app, 'POST', f.filePath, 'admin', input, intent));
  const next = revised.deliverables[0];
  assert.ok(next);
  assert.equal(revised.version, f.requested.version + 1);
  assert.equal(next.content, previous.content);
  assert.equal(next.title, previous.title);
  assert.equal(next.url, previous.url);
  assert.equal(next.revision, 2);
  assert.equal(next.status, 'pending');
  assert.equal(next.reviewedAt, null);
  assert.equal(next.feedback, '');
  assert.equal(next.file?.revision, 2);
  assert.equal(next.file?.sha256, createHash('sha256').update(replacementPdf).digest('hex'));
  assert.deepEqual(next.history, [
    {
      content: previous.content,
      url: previous.url,
      revision: 1,
      feedback: previous.feedback,
      file: previous.file,
    },
  ]);
  assert.deepEqual(
    successful(await call(f.app, 'POST', f.filePath, 'admin', input, intent)),
    revised,
  );
  assert.equal(f.store.puts, 2, 'idempotent replay must not upload or append history again');
  assert.deepEqual(
    await f.store.read(artifactKey('tenant-a', f.project.id, previous.file.id)),
    new Uint8Array(pdf),
  );
  const downloaded = await f.app.inject({
    method: 'GET',
    url: f.filePath,
    headers: { authorization: 'Bearer client' },
  });
  assert.equal(downloaded.statusCode, 200);
  assert.deepEqual(downloaded.rawPayload, replacementPdf);
  const stale = await call(f.app, 'POST', f.reviewPath, 'client', {
    expectedVersion: revised.version,
    revision: 1,
    decision: 'approved',
  });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.error.code, 'REVISION_CONFLICT');
  const approved = successful(
    await call(f.app, 'POST', f.reviewPath, 'client', {
      expectedVersion: revised.version,
      revision: 2,
      decision: 'approved',
    }),
  );
  assert.equal(
    (await call(f.app, 'POST', f.filePath, 'delivery', replacement(approved.version, 2))).status,
    409,
  );
  const completed = successful(
    await call(f.app, 'POST', `/v1/projects/${f.project.id}/complete`, 'delivery', {
      expectedVersion: approved.version,
    }),
  );
  assert.equal(completed.status, 'completed');
  for (const actor of ['admin', 'rep', 'client']) {
    const visible = successful(await call(f.app, 'GET', `/v1/projects/${f.project.id}`, actor));
    assert.deepEqual(visible, completed);
  }
  assert.equal(f.store.files.size, 2);
});

test('a renamed but byte-identical PDF cannot manufacture a new revision', async (t) => {
  const f = await requestedRevision(t);
  const rejected = await call(f.app, 'POST', f.filePath, 'admin', {
    ...fileBody(f.requested.version),
    filename: 'Renamed-product.pdf',
  });
  assert.equal(rejected.status, 400);
  assert.equal(rejected.body.error.code, 'UNCHANGED_REVISION');
  assert.deepEqual(await f.saved(), f.requested);
  assert.equal(f.store.puts, 1);
});

test('PDF revision rejects stale versions, stale revisions, unauthorized roles and other tenants before storage', async (t) => {
  const f = await requestedRevision(t);
  for (const actor of [
    'rep',
    'client',
    'otherClient',
    'otherRep',
    'finance',
    'support',
    'outsider',
  ]) {
    const result = await call(f.app, 'POST', f.filePath, actor, replacement(f.requested.version));
    assert.ok([403, 404].includes(result.status), `${actor}: ${JSON.stringify(result.body)}`);
  }
  for (const input of [replacement(f.requested.version - 1), replacement(f.requested.version, 2)]) {
    assert.equal((await call(f.app, 'POST', f.filePath, 'delivery', input)).status, 409);
  }
  assert.equal(f.store.puts, 1);
  assert.deepEqual(await f.saved(), f.requested);
});

test('failed replacement storage preserves the requested revision and the same intent can be retried', async (t) => {
  const f = await requestedRevision(t);
  const put = f.store.put.bind(f.store);
  f.store.put = async () => {
    throw new AppError(503, 'TEST_STORAGE_UNAVAILABLE', 'Synthetic storage failure');
  };
  const intent = randomUUID();
  const input = replacement(f.requested.version);
  const failure = await call(f.app, 'POST', f.filePath, 'admin', input, intent);
  assert.equal(failure.status, 503);
  assert.deepEqual(await f.saved(), f.requested);
  assert.equal(f.store.files.size, 1);
  f.store.put = put;
  const retried = successful(await call(f.app, 'POST', f.filePath, 'admin', input, intent));
  assert.equal(retried.deliverables[0]?.revision, 2);
  assert.equal(retried.deliverables[0]?.history.length, 1);
});

test('database replacement failure compensates the new object and preserves the previously reviewed file', async (t) => {
  const f = await requestedRevision(t);
  const repository = new Proxy(f.repository, {
    get(target, property) {
      if (property === 'transaction')
        return <T>(tenantId: string, operation: (tx: Transaction) => Promise<T>) =>
          target.transaction(tenantId, (tx) =>
            operation({
              ...tx,
              replace: async () => {
                throw new AppError(503, 'TEST_DATABASE_UNAVAILABLE', 'Synthetic write failure');
              },
            }),
          );
      const value: unknown = Reflect.get(target, property);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  const failingApp = createApp({ repository, auth, artifactStore: f.store });
  t.after(() => failingApp.close());
  assert.equal(
    (await call(failingApp, 'POST', f.filePath, 'admin', replacement(f.requested.version))).status,
    503,
  );
  assert.deepEqual(await f.saved(), f.requested);
  assert.equal(f.store.puts, 2);
  assert.equal(f.store.files.size, 1, 'new object is compensated; prior immutable object remains');
});

test('concurrent independent PDF replacements publish only one revision', async (t) => {
  const f = await requestedRevision(t);
  const results = await Promise.all([
    call(f.app, 'POST', f.filePath, 'admin', replacement(f.requested.version)),
    call(f.app, 'POST', f.filePath, 'delivery', replacement(f.requested.version)),
  ]);
  assert.deepEqual(results.map((result) => result.status).sort(), [200, 409]);
  assert.equal((await f.saved())?.deliverables[0]?.history.length, 1);
  assert.equal(f.store.puts, 2);
});

test('concurrent retries with one idempotency key return one PDF revision', async (t) => {
  const f = await requestedRevision(t);
  const key = randomUUID();
  const results = await Promise.all([
    call(f.app, 'POST', f.filePath, 'admin', replacement(f.requested.version), key),
    call(f.app, 'POST', f.filePath, 'admin', replacement(f.requested.version), key),
  ]);
  const [first, second] = results;
  assert.ok(first);
  assert.ok(second);
  assert.deepEqual(successful(first), successful(second));
  assert.equal((await f.saved())?.deliverables[0]?.history.length, 1);
  assert.equal(f.store.puts, 2);
});

test('a requested text-only deliverable can receive its first PDF as an explicit new revision', async (t) => {
  const f = await requestedRevision(t, false);
  const revised = successful(
    await call(f.app, 'POST', f.filePath, 'delivery', replacement(f.requested.version)),
  );
  assert.equal(revised.deliverables[0]?.revision, 2);
  assert.equal(revised.deliverables[0]?.content, f.requested.deliverables[0]?.content);
  assert.equal(revised.deliverables[0]?.history[0]?.file, null);
  assert.equal(revised.deliverables[0]?.file?.revision, 2);
  assert.equal(f.store.puts, 1);
});

test('delivery fixture identities stay isolated from the shared lifecycle customer binding', async (t) => {
  const previous = principals.client;
  assert.ok(previous);
  try {
    principals.client = { ...previous, clientId: 'separate-lifecycle-customer' };
    const { app, project } = await fixture(t);
    const reviewed = successful(
      await call(app, 'POST', `/v1/projects/${project.id}/deliverables/d1/review`, 'client', {
        expectedVersion: project.version,
        revision: 1,
        decision: 'approved',
      }),
    );
    assert.equal(reviewed.deliverables[0]?.status, 'approved');
    assert.equal(principals.client.clientId, 'separate-lifecycle-customer');
    const denied = await call(app, 'GET', `/v1/projects/${project.id}`, 'otherClient');
    assert.equal(denied.status, 404);
  } finally {
    principals.client = previous;
  }
});
