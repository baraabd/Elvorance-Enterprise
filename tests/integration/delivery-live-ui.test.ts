import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
const { JSDOM } = createRequire(import.meta.url)('jsdom') as typeof import('jsdom');
import { mountLiveWorkspace } from '../../packages/api-client/src/live-workspace.ts';
import { createApiClient } from '../../packages/api-client/src/index.ts';

const projectId = randomUUID();
const deliverableId = randomUUID();
const pdf = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n');
const sha = createHash('sha256').update(pdf).digest('hex');
const now = new Date().toISOString();
let version = 4;
let status = 'pending';
const project = () => ({
  id: projectId,
  tenantId: 'tenant-a',
  version,
  createdAt: now,
  updatedAt: now,
  title: 'Release project',
  status: 'active',
  clientId: 'client-a',
  deliverables: [
    {
      id: deliverableId,
      title: 'Protected PDF',
      content: 'The completed product and its attached PDF are ready for customer review.',
      revision: 1,
      status,
      file: {
        id: randomUUID(),
        filename: 'Product.pdf',
        contentType: 'application/pdf',
        sha256: sha,
        byteLength: pdf.length,
        revision: 1,
      },
    },
  ],
});
async function until(check: () => boolean): Promise<void> {
  const end = Date.now() + 5000;
  while (!check()) {
    if (Date.now() > end) throw new Error('Expected state did not render');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
test('client server workspace requires explicit review consent and uses the real versioned API', async () => {
  version = 4;
  status = 'pending';
  const dom = new JSDOM('<main id="root"></main>', { url: 'https://staging.example/' });
  const root = dom.window.document.querySelector<HTMLElement>('#root');
  assert.ok(root);
  const commands: Array<{ body: Record<string, unknown>; key: string }> = [];
  const fetcher: typeof fetch = async (input, init) => {
    const path = new URL(String(input)).pathname;
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer client');
    if (path === '/v1/identity/me')
      return Response.json({
        principal: {
          sub: 'client-user-a',
          tenantId: 'tenant-a',
          roles: ['client'],
          clientId: 'client-a',
        },
        profile: null,
        identitySource: 'verified-oidc-claims',
      });
    if (path === '/v1/billing/invoices') return Response.json({ items: [], nextCursor: null });
    if (path === '/v1/delivery/projects')
      return Response.json({ items: [project()], nextCursor: null });
    if (
      path ===
      '/v1/delivery/projects/' + projectId + '/deliverables/' + deliverableId + '/review'
    ) {
      commands.push({
        body: JSON.parse(String(init?.body)) as Record<string, unknown>,
        key: new Headers(init?.headers).get('idempotency-key') ?? '',
      });
      status = String(commands[0]?.body.decision);
      version++;
      return Response.json(project());
    }
    throw new Error('Unexpected API path ' + path);
  };
  let cleanup: (() => void) | undefined;
  try {
    cleanup = await mountLiveWorkspace({
      root,
      role: 'client',
      baseUrl: 'https://gateway.staging.example',
      accessToken: async () => 'client',
      fetch: fetcher,
    });
    const section = root.querySelector<HTMLButtonElement>('[data-live-section="projects"]');
    assert.ok(section);
    section.click();
    await until(() => Boolean(root.querySelector('[data-live-form="deliverable-review"]')));
    const form = root.querySelector<HTMLFormElement>('[data-live-form="deliverable-review"]');
    assert.ok(form);
    assert.ok(root.textContent?.includes('Product.pdf'));
    const choice = form.querySelector<HTMLSelectElement>('[name="decision"]');
    assert.ok(choice);
    choice.value = 'changes_requested';
    const feedback = form.querySelector<HTMLTextAreaElement>('[name="feedback"]');
    assert.ok(feedback);
    feedback.value = 'Please revise the document.';
    form.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(commands.length, 0, 'Unconfirmed decision must be blocked by form validation');
    const confirmation = form.querySelector<HTMLInputElement>('[name="consent"]');
    assert.ok(confirmation);
    confirmation.checked = true;
    form.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
    await until(() => commands.length === 1);
    assert.deepEqual(commands[0]?.body, {
      expectedVersion: 4,
      revision: 1,
      decision: 'changes_requested',
      feedback: 'Please revise the document.',
    });
    assert.match(commands[0]?.key ?? '', /^[\w-]{8,128}$/);
    await until(() => !root.querySelector('[data-live-form="deliverable-review"]'));
  } finally {
    cleanup?.();
    dom.window.close();
  }
});

test('authenticated PDF transport forbids off-origin URLs and oversized payloads', async () => {
  const path = '/v1/delivery/projects/' + projectId + '/deliverables/' + deliverableId + '/file';
  const requests: string[] = [];
  const api = createApiClient({
    baseUrl: 'https://gateway.staging.example',
    accessToken: async () => 'scoped-token',
    fetch: async (url, init) => {
      requests.push(new URL(String(url)).pathname);
      assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer scoped-token');
      assert.equal(init?.credentials, 'omit');
      assert.equal(init?.redirect, 'error');
      assert.equal(init?.cache, 'no-store');
      return new Response(pdf, {
        headers: {
          'content-type': 'application/pdf',
          'content-length': String(pdf.length),
        },
      });
    },
  });
  assert.deepEqual(Buffer.from(await api.getPdf(path)), pdf);
  assert.deepEqual(requests, [path]);
  await assert.rejects(() => api.getPdf('https://attacker.example/file'));
  await assert.rejects(() => api.getPdf('/v1/delivery/projects/../file'));
  const oversized = createApiClient({
    baseUrl: 'https://gateway.staging.example',
    accessToken: async () => 'scoped-token',
    fetch: async () =>
      new Response(null, {
        headers: {
          'content-type': 'application/pdf',
          'content-length': '524289',
        },
      }),
  });
  await assert.rejects(() => oversized.getPdf(path), /supported size/);
});
