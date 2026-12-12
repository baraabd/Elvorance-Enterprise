import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const { JSDOM } = createRequire(import.meta.url)('jsdom') as typeof import('jsdom');
import { mountLiveWorkspace } from '../../packages/api-client/src/live-workspace.ts';
import { deliveryControls } from '../../packages/api-client/src/live-delivery.ts';
import { fixture } from '../backend/delivery-fixture.ts';
import { call, principals } from '../backend/helpers.ts';
import type { Project } from '../../services/delivery/src/domain/model.ts';

async function until(check: () => boolean): Promise<void> {
  const end = Date.now() + 5000;
  while (!check()) {
    if (Date.now() > end) throw new Error('Expected delivery UI state did not render');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

test('text-only deliverable: live client UI calls owning HTTP service, persists consented approval and permits completion', async (t) => {
  const { app, project, repository } = await fixture(t);
  const dom = new JSDOM('<main id="root"></main>', { url: 'https://staging.example/' });
  t.after(() => dom.window.close());
  const root = dom.window.document.querySelector<HTMLElement>('#root');
  assert.ok(root);
  const commands: Array<Record<string, unknown>> = [];
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    assert.equal(headers.get('authorization'), 'Bearer client');
    if (url.pathname === '/v1/identity/me')
      return Response.json({
        principal: principals.client,
        profile: null,
        identitySource: 'test-auth-only',
      });
    if (url.pathname === '/v1/billing/invoices')
      return Response.json({ items: [], nextCursor: null });
    assert.ok(
      url.pathname.startsWith('/v1/delivery/'),
      'only the owning delivery service handles the tested journey',
    );
    const body =
      init?.body == null ? undefined : (JSON.parse(String(init.body)) as Record<string, unknown>);
    if (body) commands.push(body);
    const response = await app.inject({
      method: init?.method === 'POST' ? 'POST' : 'GET',
      url: url.pathname.replace('/v1/delivery/', '/v1/') + url.search,
      headers: Object.fromEntries(headers),
      ...(body ? { payload: body } : {}),
    });
    return new Response(response.body, {
      status: response.statusCode,
      headers: { 'content-type': 'application/json' },
    });
  };
  const cleanup = await mountLiveWorkspace({
    root,
    role: 'client',
    baseUrl: 'https://gateway.staging.example',
    accessToken: async () => 'client',
    fetch: fetcher,
  });
  t.after(cleanup);
  const projectsButton = root.querySelector<HTMLButtonElement>('[data-live-section="projects"]');
  assert.ok(projectsButton);
  projectsButton.click();
  await until(() => Boolean(root.querySelector('[data-live-form="deliverable-review"]')));
  const deliverable = project.deliverables[0];
  assert.ok(deliverable);
  assert.ok(root.textContent?.includes(deliverable.content));
  assert.equal(root.querySelector('[data-live-file-project]'), null);
  const form = root.querySelector<HTMLFormElement>('[data-live-form="deliverable-review"]');
  assert.ok(form);
  form.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(commands.length, 0, 'unconfirmed text review is blocked, just like file review');
  const consent = form.querySelector<HTMLInputElement>('[name="consent"]');
  assert.ok(consent);
  consent.checked = true;
  form.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
  await until(
    () => commands.length === 1 && !root.querySelector('[data-live-form="deliverable-review"]'),
  );
  assert.deepEqual(commands[0], {
    expectedVersion: project.version,
    revision: 1,
    decision: 'approved',
    feedback: '',
  });
  const saved = await repository.transaction('tenant-a', (tx) =>
    tx.get<Project>('projects', project.id),
  );
  assert.ok(saved);
  assert.equal(saved.deliverables[0]?.status, 'approved');
  const completed = await call(app, 'POST', `/v1/projects/${project.id}/complete`, 'delivery', {
    expectedVersion: saved.version,
  });
  assert.equal(completed.status, 200, JSON.stringify(completed.body));
  assert.equal(completed.body.status, 'completed');
  for (const actor of ['admin', 'rep', 'client'])
    assert.equal(
      (await call(app, 'GET', `/v1/projects/${project.id}`, actor)).body.status,
      'completed',
    );
  for (const actor of ['otherClient', 'outsider'])
    assert.ok(
      [403, 404].includes((await call(app, 'GET', `/v1/projects/${project.id}`, actor)).status),
    );
});

test('delivery rendering escapes review content and fails closed on malformed or mismatched file metadata', async (t) => {
  const { project } = await fixture(t);
  const base = project.deliverables[0];
  assert.ok(base);
  const value = {
    ...project,
    deliverables: [
      {
        ...base,
        title: '<img src=x onerror=alert(1)>',
        content: '<script>dangerous()</script> customer text that must remain inert',
        url: 'javascript:alert(1)',
        feedback: '<svg onload=alert(1)>',
      },
    ],
  };
  const markup = deliveryControls(value, 'client');
  const dom = new JSDOM(markup);
  t.after(() => dom.window.close());
  assert.equal(dom.window.document.querySelector('img,script,svg,a'), null);
  assert.ok(dom.window.document.querySelector('[data-live-form="deliverable-review"]'));
  assert.ok(dom.window.document.body.textContent?.includes('<script>dangerous()</script>'));
  for (const file of [
    {},
    {
      filename: 'Bad.pdf',
      sha256: 'a'.repeat(64),
      contentType: 'application/pdf',
      byteLength: 50,
      revision: 2,
    },
    'invalid',
  ]) {
    const html = deliveryControls({ ...project, deliverables: [{ ...base, file }] }, 'client');
    assert.doesNotMatch(html, /data-live-form="deliverable-review"|data-live-file-project/);
    assert.match(html, /بيانات الملف غير صالحة/);
  }
  for (const role of ['rep', 'admin'] as const)
    assert.doesNotMatch(deliveryControls(value, role), /data-live-form="deliverable-review"/);
  assert.doesNotMatch(
    deliveryControls({ ...value, status: 'completed' }, 'client'),
    /data-live-form="deliverable-review"/,
  );
  assert.doesNotMatch(
    deliveryControls({ ...project, deliverables: [{ ...base, content: '' }] }, 'client'),
    /data-live-form="deliverable-review"/,
  );
});
