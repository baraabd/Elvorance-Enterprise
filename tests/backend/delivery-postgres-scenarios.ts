import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { TestContext } from 'node:test';
import type { PgRepository } from '@elvorance/service-kit';
import type { Project } from '../../services/delivery/src/domain/model.ts';
import { call } from './helpers.ts';
import { fixture, fileBody } from './delivery-fixture.ts';

/** Runs only inside the existing disposable, forced-RLS PostgreSQL integration fixture. */
export async function verifyDeliveryPostgres(t: TestContext, repository: PgRepository) {
  await t.test(
    'PostgreSQL delivery: text-only approval persists and permits completion',
    async (t) => {
      const { app, project } = await fixture(t, repository);
      const review = await call(
        app,
        'POST',
        `/v1/projects/${project.id}/deliverables/d1/review`,
        'client',
        {
          expectedVersion: project.version,
          revision: 1,
          decision: 'approved',
        },
      );
      assert.equal(review.status, 200, JSON.stringify(review.body));
      const approved = await repository.transaction('tenant-a', (tx) =>
        tx.get<Project>('projects', project.id),
      );
      assert.ok(approved);
      assert.equal(approved.deliverables[0]?.status, 'approved');
      const complete = await call(app, 'POST', `/v1/projects/${project.id}/complete`, 'delivery', {
        expectedVersion: approved.version,
      });
      assert.equal(complete.status, 200, JSON.stringify(complete.body));
      assert.equal(complete.body.status, 'completed');
      assert.equal(
        await repository.transaction('tenant-b', (tx) => tx.get('projects', project.id)),
        undefined,
      );
    },
  );
  await t.test(
    'PostgreSQL delivery: concurrent PDF revision retries are durable, scoped and versioned',
    async (t) => {
      const { app, project, store } = await fixture(t, repository);
      const base = `/v1/projects/${project.id}/deliverables/d1`;
      const initial = await call(
        app,
        'POST',
        base + '/file',
        'delivery',
        fileBody(project.version),
      );
      assert.equal(initial.status, 200, JSON.stringify(initial.body));
      const requested = await call(app, 'POST', base + '/review', 'client', {
        expectedVersion: initial.body.version,
        revision: 1,
        decision: 'changes_requested',
        feedback: 'Please update only the PDF file content.',
      });
      assert.equal(requested.status, 200, JSON.stringify(requested.body));
      const version: unknown = requested.body.version;
      assert.equal(typeof version, 'number');
      assert.ok(typeof version === 'number');
      const input = {
        ...fileBody(version),
        base64: Buffer.from(
          '%PDF-1.4\n% Revised isolated PostgreSQL fixture\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n',
        ).toString('base64'),
      };
      const intent = randomUUID();
      const [first, retry] = await Promise.all([
        call(app, 'POST', base + '/file', 'delivery', input, intent),
        call(app, 'POST', base + '/file', 'delivery', input, intent),
      ]);
      assert.equal(first.status, 200, JSON.stringify(first.body));
      assert.deepEqual(retry, first);
      assert.equal(store.puts, 2, 'initial PDF and exactly one replacement object');
      const saved = await repository.transaction('tenant-a', (tx) =>
        tx.get<Project>('projects', project.id),
      );
      assert.ok(saved);
      const item = saved.deliverables[0];
      assert.ok(item);
      assert.equal(saved.version, version + 1);
      assert.equal(item.revision, 2);
      assert.equal(item.history.length, 1);
      assert.equal(item.content, project.deliverables[0]?.content);
      assert.equal(item.file?.revision, 2);
      assert.equal(item.history[0]?.file?.revision, 1);
      const stale = await call(app, 'POST', base + '/review', 'client', {
        expectedVersion: saved.version,
        revision: 1,
        decision: 'approved',
      });
      assert.equal(stale.status, 409);
      assert.equal(stale.body.error.code, 'REVISION_CONFLICT');
      for (const actor of ['otherClient', 'otherRep', 'outsider']) {
        const denied = await call(app, 'GET', `/v1/projects/${project.id}`, actor);
        assert.ok([403, 404].includes(denied.status));
      }
      const approved = await call(app, 'POST', base + '/review', 'client', {
        expectedVersion: saved.version,
        revision: 2,
        decision: 'approved',
      });
      assert.equal(approved.status, 200, JSON.stringify(approved.body));
      const confirmed = await repository.transaction('tenant-a', (tx) =>
        tx.get<Project>('projects', project.id),
      );
      assert.ok(confirmed);
      assert.equal(confirmed.deliverables[0]?.status, 'approved');
      assert.equal(confirmed.deliverables[0]?.history.length, 1);
    },
  );
}
