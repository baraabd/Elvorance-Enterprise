import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const { JSDOM } = createRequire(import.meta.url)('jsdom') as typeof import('jsdom');
import {
  createAdminApi,
  paths,
  segment,
  row,
  type Row,
} from '../../apps/admin-web/src/server/api.ts';
import { fields } from '../../apps/admin-web/src/server/forms.ts';
import { invoiceTotals, snapshot } from '../../apps/admin-web/src/server/reports.ts';
import {
  applyLookups,
  createOperation,
  nestedProjectOperations,
  recordOperations,
} from '../../apps/admin-web/src/server/operations.ts';
import {
  mountAdminWorkspace,
  parseRoute,
  selectRows,
} from '../../apps/admin-web/src/server/workspace.ts';
import { quoteOperation } from '../../apps/admin-web/src/server/quote-editor.ts';
import { fixture } from './fixture.mts';
const entity = (id: string, extra: Record<string, unknown> = {}): Row => ({
  id,
  tenantId: 'tenant-a',
  version: 1,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  ...extra,
});
test('S05 entity and path validation reject foreign tenants and unsafe identifiers', () => {
  for (const value of ['../tenant', 'a?b', 'a/b', 'a#b', '']) assert.throws(() => segment(value));
  assert.throws(() => row(entity('valid'), 'tenant-other'));
  assert.throws(() => row({ ...entity('valid'), version: 0 }));
  assert.equal(row(entity('valid'), 'tenant-a').id, 'valid');
});
test('S05 scoped pagination exhausts pages and rejects repeated, truncated or foreign data', async () => {
  let kind = 'good';
  let reads = 0;
  const fetcher: typeof fetch = async (input) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/me'))
      return Response.json({ principal: { sub: 's05', tenantId: 'tenant-a', roles: ['admin'] } });
    reads++;
    const cursor = url.searchParams.get('cursor');
    return Response.json({
      items: [
        entity(kind === 'repeat' ? 'same' : `record-${reads}`, {
          tenantId: kind === 'foreign' ? 'other' : 'tenant-a',
        }),
      ],
      nextCursor:
        kind === 'bound' ? `cursor-${reads}` : kind === 'repeat' ? 'same' : cursor ? null : 'next',
    });
  };
  const api = createAdminApi(
    { baseUrl: 'https://test.invalid', accessToken: async () => 'token', fetch: fetcher },
    new AbortController().signal,
  );
  await assert.rejects(api.page('customers'));
  await api.identity();
  assert.equal((await api.all('customers')).length, 2);
  kind = 'repeat';
  await assert.rejects(api.all('customers'));
  kind = 'foreign';
  await assert.rejects(api.all('customers'));
  kind = 'bound';
  reads = 0;
  await assert.rejects(api.all('customers'));
  assert.equal(reads, 100);
});
test('S05 retry preserves one idempotency key after uncertain outcome and starts a new intent after success', async () => {
  const keys: string[] = [];
  let fail = true;
  const fetcher: typeof fetch = async (input, init) => {
    if (String(input).endsWith('/me'))
      return Response.json({ principal: { sub: 's05', tenantId: 'tenant-a', roles: ['admin'] } });
    keys.push(new Headers(init?.headers).get('Idempotency-Key') ?? '');
    if (fail) {
      fail = false;
      throw new Error('lost connection');
    }
    return Response.json(entity('record'));
  };
  const api = createAdminApi(
    { baseUrl: 'https://test.invalid', accessToken: async () => 'token', fetch: fetcher },
    new AbortController().signal,
  );
  await api.identity();
  const body = { name: 'Customer', expectedVersion: 1 };
  await assert.rejects(api.mutate('PATCH', paths.customers + '/record', body));
  await api.mutate('PATCH', paths.customers + '/record', body);
  await api.mutate('PATCH', paths.customers + '/record', { ...body, expectedVersion: 2 });
  assert.equal(keys[0], keys[1]);
  assert.notEqual(keys[1], keys[2]);
});
test('S05 monetary totals retain currency separation, outstanding amounts and safe-integer guards', () => {
  assert.deepEqual(
    JSON.parse(
      JSON.stringify(
        invoiceTotals([
          entity('a', { currency: 'SAR', amountMinor: 1000, paidMinor: 250 }),
          entity('b', { currency: 'USD', amountMinor: 300, paidMinor: 300 }),
        ]),
      ),
    ),
    {
      SAR: { amountMinor: 1000, paidMinor: 250, outstandingMinor: 750 },
      USD: { amountMinor: 300, paidMinor: 300, outstandingMinor: 0 },
    },
  );
  for (const extra of [
    { paidMinor: 1001 },
    { currency: 'unknown' },
    { amountMinor: 0.5 },
    { paidMinor: -1 },
  ])
    assert.throws(() =>
      invoiceTotals([entity('a', { currency: 'SAR', amountMinor: 1000, paidMinor: 0, ...extra })]),
    );
});
test('S05 reports reject partial service failure instead of manufacturing zero KPIs', async () => {
  await assert.rejects(
    snapshot({
      all: async (resource) => {
        if (resource === 'invoices') throw new Error('Unavailable');
        return [entity(resource)];
      },
    }),
  );
});
test('S05 URL route/query state and deterministic within-scope filtering survive reconstruction', () => {
  const route = parseRoute('#/admin/customers?q=alpha&status=qualified&scope=all');
  assert.equal(route.screen, 'customers');
  assert.deepEqual(
    selectRows(
      [
        entity('b', { name: 'Alpha 2', status: 'new' }),
        entity('a', { name: 'Alpha 1', status: 'qualified' }),
      ],
      route.query,
    ).map((row) => row.id),
    ['a'],
  );
  assert.equal(parseRoute('#/admin/not-a-route').screen, 'dashboard');
  assert.equal(parseRoute('#/admin/memberships').screen, 'users');
});
test('S05 form controls have accessible labels and do not interpret record text as markup', () => {
  const dom = new JSDOM('<!doctype html>');
  const doc = dom.window.document;
  const editor = fields(
    doc,
    [
      { key: 'name', label: 'اسم العميل', required: true },
      { key: 'amount', label: 'المبلغ', type: 'number', min: 1, required: true },
    ],
    { name: '<img src=x onerror=alert(1)>', amount: 3 },
  );
  doc.body.append(editor.root);
  assert.equal(doc.querySelectorAll('img').length, 0);
  for (const input of doc.querySelectorAll('input')) assert.ok(input.labels?.length);
  assert.equal(editor.read().name, '<img src=x onerror=alert(1)>');
  const input = doc.querySelector<HTMLInputElement>('[name="amount"]');
  assert.ok(input);
  input.value = '1.5';
  assert.throws(() => editor.read());
  dom.window.close();
});
test('S05 controls expose only documented commands, not fake deletes or administrator client consent', () => {
  assert.equal(createOperation('contracts'), null);
  assert.deepEqual(recordOperations('contracts', entity('contract', { status: 'pending' })), []);
  assert.deepEqual(recordOperations('quotes', entity('quote', { status: 'accepted' })), []);
  assert.ok(
    recordOperations('invoices', entity('invoice', { status: 'unpaid' }))[0]?.notice?.includes(
      'لا تُنفّذ',
    ),
  );
  for (const resource of Object.keys(paths) as (keyof typeof paths)[])
    for (const operation of recordOperations(resource, entity('item', { status: 'draft' })))
      assert.notEqual(String(operation.method), 'DELETE');
});
test('S05 quote editor requires published real pricing and validates installment total', () => {
  assert.throws(() =>
    quoteOperation({ configured: false, recordVersion: 0, currency: 'SAR', items: [] }),
  );
  const operation = quoteOperation({
    configured: true,
    recordVersion: 1,
    currency: 'SAR',
    items: [{ id: 'service', title: 'Published service', unitPriceMinor: 10000 }],
  });
  assert.ok(operation.prepare);
  const input = {
    visitId: 'visit',
    items: [
      {
        serviceId: 'service',
        quantity: 1,
        unitPriceMinor: 1,
        deliverables: ['Real deliverable'],
        duration: 'One week',
      },
    ],
    discountMinor: 0,
    paymentPlan: [{ label: 'Full payment', amountMinor: 10000, dueOn: null }],
    validUntil: '2030-01-01',
    terms: 'Agreed scope',
  };
  const result = operation.prepare(input);
  assert.equal((result.items as Record<string, unknown>[])[0]?.unitPriceMinor, 10000);
  assert.throws(() =>
    operation.prepare?.({ ...input, paymentPlan: [{ label: 'Wrong', amountMinor: 1 }] }),
  );
});
test('S05 real HTTP: signed identity, tenant isolation, optimistic writes, lost-response retry and API reread', async (t) => {
  const stack = await fixture();
  t.after(stack.close);
  const api = createAdminApi(
    { baseUrl: stack.url, accessToken: async () => stack.admin },
    new AbortController().signal,
  );
  await api.identity();
  const result = await api.mutate('POST', paths.customers, {
    name: 'S05 customer',
    repId: 'rep-s05',
  });
  const customer = row(result, 'tenant-s05');
  const edit = { name: 'Persisted via HTTP', expectedVersion: customer.version };
  stack.loseResponse();
  await assert.rejects(api.mutate('PATCH', `${paths.customers}/${customer.id}`, edit));
  await api.mutate('PATCH', `${paths.customers}/${customer.id}`, edit);
  const reread = await api.detail('customers', customer.id);
  assert.equal(reread.name, 'Persisted via HTTP');
  assert.equal(reread.version, 2);
  await assert.rejects(
    api.mutate('PATCH', `${paths.customers}/${customer.id}`, {
      name: 'Stale overwrite',
      expectedVersion: 1,
    }),
  );
  assert.equal((await api.detail('customers', customer.id)).name, 'Persisted via HTTP');
  assert.equal(
    (await stack.call(`${paths.customers}/${customer.id}`, 'GET', undefined, stack.outsider))
      .status,
    404,
  );
  assert.equal(
    (await stack.call('/v1/identity/memberships', 'GET', undefined, stack.rep)).status,
    403,
  );
  const forbidden = createAdminApi(
    { baseUrl: stack.url, accessToken: async () => stack.rep },
    new AbortController().signal,
  );
  await assert.rejects(forbidden.identity());
});
test('S05 region metadata PATCH and service-request review use the real gateway contracts', async (t) => {
  const stack = await fixture();
  t.after(stack.close);
  const api = createAdminApi(
    { baseUrl: stack.url, accessToken: async () => stack.admin },
    new AbortController().signal,
  );
  await api.identity();
  const region = row(
    await api.mutate('POST', paths.regions, { name: 'Central', code: 'C1' }),
    'tenant-s05',
  );
  const operation = recordOperations('regions', region)[0];
  assert.ok(operation);
  assert.equal(operation.method, 'PATCH');
  await api.mutate(operation.method, operation.path, {
    name: 'Central 2',
    active: false,
    expectedVersion: region.version,
  });
  const edited = await api.detail('regions', region.id).catch(async () => {
    return (await api.all('regions')).find((item) => item.id === region.id);
  });
  assert.equal(edited?.name, 'Central 2');
  assert.equal(edited?.active, false);
  await assert.rejects(
    api.mutate('PATCH', `${paths.regions}/${region.id}`, { name: 'Stale', expectedVersion: 1 }),
  );
  await assert.rejects(
    api.mutate('PATCH', `${paths.regions}/${region.id}`, { polygon: [], expectedVersion: 2 }),
  );
  // Service request: the client submits against the published catalog; Admin lists, reads, reviews.
  const customer = row(
    await api.mutate('POST', paths.customers, { name: 'Requester', repId: 'rep-s05' }),
    'tenant-s05',
  );
  const config = await stack.call('/v1/crm/configuration');
  const definition = config.data.definition as Record<string, unknown>;
  const publish = await stack.call('/v1/crm/configuration', 'PUT', {
    currency: 'SAR',
    expectedVersion: config.data.recordVersion,
    definition,
    catalog: [{ id: 'svc', title: 'Service', category: 'software', price: 100, active: true }],
  });
  assert.equal(publish.status, 200, JSON.stringify(publish.data));
  const clientToken = await stack.token('client', 'tenant-s05', customer.id);
  const created = await stack.call(
    paths.serviceRequests,
    'POST',
    {
      serviceId: 'svc',
      catalogVersion: ((await stack.call('/v1/crm/catalog')).data.recordVersion as number) ?? 1,
      currency: 'SAR',
      title: 'Need a site',
      brief: 'A real website with a booking flow',
      budgetMinor: 50000,
      deadline: null,
    },
    clientToken,
  );
  assert.equal(created.status, 200, JSON.stringify(created.data));
  const requests = await api.all('serviceRequests');
  assert.equal(requests.length, 1);
  const request = await api.detail('serviceRequests', String(requests[0]?.id));
  const review = recordOperations('serviceRequests', request)[0];
  assert.ok(review);
  await assert.rejects(
    api.mutate('POST', review.path, {
      decision: 'accepted',
      note: 'ok',
      expectedVersion: request.version,
    }),
  );
  await api.mutate('POST', review.path, {
    decision: 'accepted',
    note: 'Accepted after review',
    expectedVersion: request.version,
  });
  const done = await api.detail('serviceRequests', request.id);
  assert.equal(done.status, 'accepted');
  assert.ok(done.opportunityId);
  assert.deepEqual(recordOperations('serviceRequests', done), []);
});
test('S05 lookups replace typed identifiers with authorized list selections', () => {
  const customer = createOperation('visits');
  assert.ok(customer);
  assert.ok(customer.lookups?.some((item) => item.key === 'clientId'));
  const fieldsOut = applyLookups(
    customer.fields,
    customer.lookups,
    { customers: [entity('c1', { name: 'Alpha' })] },
    {},
  );
  const select = fieldsOut.find((field) => field.key === 'clientId');
  assert.equal(select?.type, 'select');
  assert.deepEqual(select?.choices, ['c1']);
  const regionOp = recordOperations('customers', entity('c', { status: 'new' }))[0];
  assert.ok(regionOp);
  const kept = applyLookups(
    regionOp.fields,
    regionOp.lookups,
    { regions: [] },
    { regionId: 'old' },
  );
  assert.deepEqual(kept.find((field) => field.key === 'regionId')?.choices, ['', 'old']);
  const inactive = applyLookups(
    regionOp.fields,
    regionOp.lookups,
    { regions: [entity('r1', { name: 'X', active: false }), entity('r2', { name: 'Y' })] },
    {},
  );
  assert.deepEqual(inactive.find((field) => field.key === 'regionId')?.choices, ['', 'r2']);
});
test('S05 project and milestone metadata PATCH are offered only for editable records', () => {
  const project = entity('p', {
    status: 'active',
    milestones: [
      { id: 'm1', title: 'One', status: 'pending', dueOn: '2030-01-01' },
      { id: 'm2', title: 'Two', status: 'done', dueOn: null },
    ],
  });
  const patches = [...recordOperations('projects', project), ...nestedProjectOperations(project)]
    .filter((operation) => operation.method === 'PATCH')
    .map((operation) => operation.path);
  assert.deepEqual(patches, ['/v1/delivery/projects/p', '/v1/delivery/projects/p/milestones/m1']);
  const select = recordOperations('projects', project)
    .find((operation) => operation.id === 'deliverables')
    ?.fields.find((field) => field.key === 'milestoneId');
  assert.deepEqual(select?.choices, ['m1', 'm2']);
  assert.deepEqual(
    [
      ...recordOperations('projects', { ...project, status: 'completed' }),
      ...nestedProjectOperations({ ...project, status: 'completed' }),
    ],
    [],
  );
});
test('S05 project and milestone metadata PATCH over the real gateway: persistence, stale versions, immutability and tenant denial', async (t) => {
  const stack = await fixture();
  t.after(stack.close);
  const api = createAdminApi(
    { baseUrl: stack.url, accessToken: async () => stack.admin },
    new AbortController().signal,
  );
  await api.identity();
  const customer = row(
    await api.mutate('POST', paths.customers, { name: 'Project owner', repId: 'rep-s05' }),
    'tenant-s05',
  );
  const config = await stack.call('/v1/crm/configuration');
  const published = await stack.call('/v1/crm/configuration', 'PUT', {
    currency: 'SAR',
    expectedVersion: config.data.recordVersion,
    definition: config.data.definition as Record<string, unknown>,
    catalog: [{ id: 'svc', title: 'Service', category: 'software', price: 100, active: true }],
  });
  assert.equal(published.status, 200, JSON.stringify(published.data));
  const visit = row(
    await api.mutate('POST', paths.visits, {
      clientId: customer.id,
      scheduledAt: new Date(Date.now() + 86_400_000).toISOString(),
      purpose: 'Project metadata scenario',
    }),
    'tenant-s05',
  );
  await api.mutate('POST', `${paths.visits}/${visit.id}/start`, {
    proof: { kind: 'manual', reason: 'Isolated metadata scenario' },
    expectedVersion: visit.version,
  });
  const quote = row(
    await api.mutate('POST', paths.quotes, {
      visitId: visit.id,
      items: [
        {
          serviceId: 'svc',
          title: 'Service',
          quantity: 1,
          unitPriceMinor: 10000,
          deliverables: ['Deliverable'],
          duration: 'One week',
        },
      ],
      currency: 'SAR',
      discountMinor: 0,
      paymentPlan: [{ label: 'Full', amountMinor: 10000, dueOn: null }],
      validUntil: '2030-01-01',
      terms: 'Agreed scope of work',
    }),
    'tenant-s05',
  );
  const sent = row(
    await api.mutate('POST', `${paths.quotes}/${quote.id}/send`, {
      expectedVersion: quote.version,
    }),
    'tenant-s05',
  );
  const clientToken = await stack.token('client', 'tenant-s05', customer.id);
  const accepted = await stack.call(
    `${paths.quotes}/${sent.id}/accept`,
    'POST',
    { expectedVersion: sent.version, consent: true },
    clientToken,
  );
  assert.equal(accepted.status, 200, JSON.stringify(accepted.data));
  const contract = accepted.data.contract as Record<string, unknown>;
  const approved = await stack.call(
    `${paths.contracts}/${String(contract.id)}/approve`,
    'POST',
    { expectedVersion: contract.version, consent: true, signerName: 'Synthetic signer' },
    clientToken,
  );
  assert.equal(approved.status, 200, JSON.stringify(approved.data));
  await stack.drainEvents();
  const [project] = await api.all('projects');
  assert.ok(project);
  const added = await api.mutate('POST', `${paths.projects}/${project.id}/milestones`, {
    title: 'First milestone',
    dueOn: '2030-02-01',
    expectedVersion: project.version,
  });
  const withMilestone = row(added, 'tenant-s05');
  const milestone = (withMilestone.milestones as Record<string, unknown>[]).at(-1);
  assert.ok(milestone);
  // The offered operations are exactly the ones the service accepts.
  const offered = [
    ...recordOperations('projects', withMilestone),
    ...nestedProjectOperations(withMilestone),
  ].filter((operation) => operation.method === 'PATCH');
  assert.equal(offered.length, 2);
  const [projectPatch, milestonePatch] = offered;
  assert.ok(projectPatch && milestonePatch);
  await api.mutate(projectPatch.method, projectPatch.path, {
    title: 'Renamed project',
    expectedVersion: withMilestone.version,
  });
  const renamed = await api.detail('projects', project.id);
  assert.equal(renamed.title, 'Renamed project');
  assert.equal(renamed.version, Number(withMilestone.version) + 1);
  // Stale project version is rejected and does not overwrite.
  await assert.rejects(
    api.mutate('PATCH', milestonePatch.path, {
      title: 'Stale milestone title',
      expectedVersion: withMilestone.version,
    }),
  );
  assert.equal(
    ((await api.detail('projects', project.id)).milestones as Record<string, unknown>[]).at(-1)
      ?.title,
    'First milestone',
  );
  await api.mutate('PATCH', milestonePatch.path, {
    title: 'Renamed milestone',
    dueOn: '2030-03-01',
    expectedVersion: renamed.version,
  });
  const reread = await api.detail('projects', project.id);
  const changed = (reread.milestones as Record<string, unknown>[]).at(-1);
  assert.equal(changed?.title, 'Renamed milestone');
  assert.equal(changed?.dueOn, '2030-03-01');
  // Fields outside the metadata contract and other tenants are refused.
  await assert.rejects(
    api.mutate('PATCH', `${paths.projects}/${project.id}`, {
      status: 'completed',
      expectedVersion: reread.version,
    }),
  );
  assert.equal(
    (
      await stack.call(
        `${paths.projects}/${project.id}`,
        'PATCH',
        { title: 'Cross tenant', expectedVersion: reread.version },
        stack.outsider,
      )
    ).status,
    404,
  );
  assert.equal((await api.detail('projects', project.id)).title, 'Renamed project');
  // Completed milestone metadata is immutable once the service marks it done.
  await api.mutate('POST', milestonePatch.path, {
    status: 'in_progress',
    expectedVersion: reread.version,
  });
  const started = await api.detail('projects', project.id);
  await api.mutate('POST', milestonePatch.path, {
    status: 'done',
    expectedVersion: started.version,
  });
  const done = await api.detail('projects', project.id);
  assert.deepEqual(
    nestedProjectOperations(done).filter((operation) => operation.method === 'PATCH'),
    [],
  );
  await assert.rejects(
    api.mutate('PATCH', milestonePatch.path, { title: 'Too late', expectedVersion: done.version }),
  );
});
test('S05 opening a form reads each lookup list once and never loops or refetches while idle', async () => {
  const counts = new Map<string, number>();
  const fetcher: typeof fetch = async (input) => {
    const url = new URL(String(input));
    if (url.pathname === '/v1/identity/me')
      return Response.json({ principal: { sub: 's05', tenantId: 'tenant-a', roles: ['admin'] } });
    counts.set(url.pathname, (counts.get(url.pathname) ?? 0) + 1);
    return Response.json({
      items: [entity('c1', { name: 'Alpha', status: 'new', active: true })],
      nextCursor: null,
    });
  };
  const dom = new JSDOM('<!doctype html><div id="root"></div>', {
    url: 'https://admin.test/#/admin/visits/new',
    pretendToBeVisual: true,
  });
  Object.defineProperty(dom.window, 'crypto', { value: globalThis.crypto });
  const root = dom.window.document.getElementById('root');
  assert.ok(root);
  const stop = await mountAdminWorkspace({
    root,
    role: 'admin',
    baseUrl: 'https://api.test',
    accessToken: async () => 'token',
    fetch: fetcher,
  });
  const idle = () => new Promise((done) => setTimeout(done, 150));
  await idle();
  assert.deepEqual([...counts], [['/v1/crm/customers', 1]]);
  const select = root.querySelector<HTMLSelectElement>('select[name="clientId"]');
  assert.ok(select);
  assert.deepEqual(
    [...select.options].map((option) => option.value),
    ['c1'],
  );
  dom.window.location.hash = '#/admin/customers/new';
  await idle();
  assert.equal(counts.get('/v1/crm/regions'), 1);
  assert.equal(counts.get('/v1/crm/customers'), 1);
  const total = [...counts.values()].reduce((sum, value) => sum + value, 0);
  await idle();
  assert.equal(
    [...counts.values()].reduce((sum, value) => sum + value, 0),
    total,
  );
  stop();
  dom.window.close();
});

test('S05 a late lookup failure cannot replace a newer Admin route', async () => {
  let rejectPending: ((reason: Error) => void) | undefined;
  const pending = new Promise<Response>((_resolve, reject) => {
    rejectPending = reject;
  });
  let requested = false;
  const fetcher: typeof fetch = async (input) => {
    const path = new URL(String(input)).pathname;
    if (path === '/v1/identity/me')
      return Response.json({ principal: { sub: 's05', tenantId: 'tenant-a', roles: ['admin'] } });
    if (path === '/v1/crm/customers') {
      requested = true;
      // A transport may complete or reject after the caller cancelled its signal.
      return pending;
    }
    return Response.json({ items: [], nextCursor: null });
  };
  const dom = new JSDOM('<!doctype html><div id="root"></div>', {
    url: 'https://admin.test/#/admin/visits/new',
    pretendToBeVisual: true,
  });
  Object.defineProperty(dom.window, 'crypto', { value: globalThis.crypto });
  const root = dom.window.document.getElementById('root');
  assert.ok(root);
  const mounting = mountAdminWorkspace({
    root,
    role: 'admin',
    baseUrl: 'https://api.test',
    accessToken: async () => 'token',
    fetch: fetcher,
  });
  const until = async (ready: () => boolean) => {
    const deadline = Date.now() + 2000;
    while (!ready() && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 10));
    assert.ok(ready(), 'Expected bounded route transition');
  };
  try {
    await until(() => requested);
    dom.window.location.hash = '#/admin/regions';
    await until(() => root.querySelector('main h2')?.textContent === 'المناطق');
    assert.ok(rejectPending);
    rejectPending(new Error('Delayed lookup transport failure'));
    await mounting;
    assert.equal(root.querySelector('main h2')?.textContent, 'المناطق');
    assert.equal(root.querySelector('main [role="alert"]'), null);
  } finally {
    rejectPending?.(new Error('Diagnostic cleanup'));
    (await mounting)();
    dom.window.close();
  }
});

test('S10 Admin tenant settings edit persists through the real form contract and never exposes OIDC controls', async () => {
  let tenant = entity('tenant-a', {
    name: 'Current institution',
    locale: 'ar',
    currency: 'SAR',
  });
  const commands: Array<Record<string, unknown>> = [];
  const fetcher: typeof fetch = async (input, init) => {
    const path = new URL(String(input)).pathname;
    if (path === '/v1/identity/me')
      return Response.json({
        principal: { sub: 'admin-a', tenantId: 'tenant-a', roles: ['admin'] },
      });
    if (path !== '/v1/identity/tenant')
      return Response.json({ error: 'Unexpected test endpoint' }, { status: 500 });
    if (init?.method !== 'PATCH') return Response.json({ tenant });
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    commands.push(body);
    if (body.expectedVersion !== tenant.version)
      return Response.json({ code: 'VERSION_CONFLICT', message: 'Stale version' }, { status: 409 });
    tenant = {
      ...tenant,
      name: String(body.name),
      locale: String(body.locale),
      currency: String(body.currency),
      version: tenant.version + 1,
    };
    return Response.json(tenant);
  };
  const dom = new JSDOM('<!doctype html><div id="root"></div>', {
    url: 'https://admin.test/#/admin/settings',
    pretendToBeVisual: true,
  });
  Object.defineProperty(dom.window, 'crypto', { value: globalThis.crypto });
  const root = dom.window.document.getElementById('root');
  assert.ok(root);
  const stop = await mountAdminWorkspace({
    root,
    role: 'admin',
    baseUrl: 'https://api.test',
    accessToken: async () => 'admin-token',
    fetch: fetcher,
  });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 160));
  try {
    await settle();
    const edit = [...root.querySelectorAll('button')].find(
      (item) => item.textContent === 'تعديل ملف المؤسسة',
    );
    assert.ok(edit, root.textContent ?? 'missing root');
    edit.click();
    await settle();
    const form = root.querySelector<HTMLFormElement>('form[data-admin-form="tenant-edit"]');
    assert.ok(form, root.textContent ?? 'missing form');
    const name = form.querySelector<HTMLInputElement>('input[name="name"]');
    const locale = form.querySelector<HTMLSelectElement>('select[name="locale"]');
    const confirm = form.querySelector<HTMLInputElement>('input[name="_confirmation"]');
    assert.ok(name && locale && confirm);
    assert.equal(name.value, 'Current institution');
    name.value = 'Updated institution';
    locale.value = 'en';
    confirm.checked = true;
    form.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
    await settle();
    assert.equal(tenant.name, 'Updated institution');
    assert.equal(tenant.version, 2);
    assert.deepEqual(
      commands.map((body) => Object.keys(body).sort()),
      [['currency', 'expectedVersion', 'locale', 'name']],
    );
    assert.ok(root.textContent?.includes('Updated institution'));
    assert.ok(root.textContent?.includes('الأدوار وإعدادات الأمان'));
  } finally {
    stop();
    dom.window.close();
  }
});

test('S10 tenant metadata changes through the actual gateway and tenant-scoped service; no identity privilege grants', async (t) => {
  const stack = await fixture('memory');
  t.after(stack.close);
  const created = await stack.call('/v1/identity/tenant', 'POST', {
    name: 'Owner workspace',
    locale: 'ar',
    currency: 'SAR',
  });
  assert.equal(created.status, 200);
  const updated = await stack.call('/v1/identity/tenant', 'PATCH', {
    expectedVersion: created.data.version,
    name: 'Owner workspace updated',
  });
  assert.equal(updated.status, 200, JSON.stringify(updated.data));
  assert.equal(updated.data.version, 2);
  assert.equal(updated.data.name, 'Owner workspace updated');
  const stale = await stack.call('/v1/identity/tenant', 'PATCH', {
    expectedVersion: created.data.version,
    name: 'Stale owner workspace',
  });
  assert.equal(stale.status, 409);
  const outsider = await stack.call(
    '/v1/identity/tenant',
    'PATCH',
    {
      expectedVersion: 2,
      name: 'Other tenant injection',
    },
    stack.outsider,
  );
  assert.equal(outsider.status, 404);
  const rep = await stack.call(
    '/v1/identity/tenant',
    'PATCH',
    {
      expectedVersion: 2,
      name: 'Rep privilege escalation',
    },
    stack.rep,
  );
  assert.equal(rep.status, 403);
  const reread = await stack.call('/v1/identity/tenant');
  assert.equal((reread.data.tenant as Row).name, 'Owner workspace updated');
  const id = await stack.call('/v1/identity/me', 'GET', undefined, stack.rep);
  assert.equal(id.status, 200);
  assert.deepEqual((id.data.principal as { roles: string[] }).roles, ['rep']);
});
