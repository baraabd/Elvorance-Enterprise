import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { CatalogSnapshot, Principal } from '@elvorance/contracts';
import { defaultConfiguration } from '@elvorance/questionnaire';
import type { Customer } from '../../../services/crm/src/domain/model.ts';
import type {
  Contract,
  Fulfillment,
  Quote,
  Visit,
} from '../../../services/sales/src/domain/model.ts';
import type { Project } from '../../../services/delivery/src/domain/model.ts';
import type {
  ContractAccount,
  Invoice,
  Payment,
} from '../../../services/billing/src/domain/model.ts';
import type { Notification } from '../../../services/communications/src/domain/model.ts';
import { ensure, assertStaging, domains as serviceNames } from './target.mts';
import { requiredValue } from './target.mts';
import type { createIdentityFixtures } from './identity-fixture.mts';
import { hostedHttp, idPath } from './http.mts';
type Page<T> = { items: T[] };
async function poll<T>(
  name: string,
  read: () => Promise<T>,
  ready: (value: T) => boolean,
): Promise<T> {
  const deadline = Date.now() + 60_000;
  do {
    const value = await read();
    if (ready(value)) return value;
    await delay(750);
  } while (Date.now() < deadline);
  throw new Error(`${name} did not converge within 60 seconds.`);
}

function syntheticConfiguration() {
  const definition = defaultConfiguration();
  definition.activities = [{ id: 'ci-services', label: 'CI synthetic activity', active: true }];
  definition.questions = [
    {
      id: 'ci-need',
      label: 'CI synthetic scope question',
      section: 'challenge',
      type: 'text',
      required: true,
      active: true,
      activityIds: ['ci-services'],
      order: 10,
      options: [],
      otherAllowed: false,
      min: null,
      max: null,
    },
  ];
  return {
    expectedVersion: 0,
    definition,
    currency: 'SAR',
    catalog: [
      {
        id: 'ci-web',
        title: 'CI synthetic website',
        price: 100,
        category: 'software',
        active: true,
      },
    ],
  };
}

export async function hostedJourney(
  identities: Awaited<ReturnType<typeof createIdentityFixtures>>,
  tenantId: string,
) {
  assertStaging();
  const adminAccount = await identities.create({ tenantId, roles: ['admin'] });
  const admin = await identities.login(adminAccount, 'admin');
  const repAccount = await identities.create({ tenantId, roles: ['rep'], repId: 'ci-rep' });
  const rep = await identities.login(repAccount, 'rep');
  const outsiderAccount = await identities.create({
    tenantId: tenantId + '-foreign',
    roles: ['admin'],
  });
  const outsider = await identities.login(outsiderAccount, 'admin');
  const otherRepAccount = await identities.create({
    tenantId,
    roles: ['rep'],
    repId: 'ci-other-rep',
  });
  const otherRep = await identities.login(otherRepAccount, 'rep');
  const http = hostedHttp();
  const checks: Array<{ name: string; passed: true }> = [];
  const passed = (name: string) => {
    checks.push({ name, passed: true });
    console.log('ELVORANCE_CHECK ' + name);
  };
  const readiness = await http.request<{ status: string; dependencies: Record<string, boolean> }>(
    'GET',
    '/ready',
  );
  ensure(
    readiness.status === 'ready' &&
      serviceNames.every((name) => readiness.dependencies[name] === true),
    'All seven real service processes must be ready.',
  );
  await http.request('GET', '/v1/identity/me', { status: 401 });
  await http.request('GET', '/v1/identity/me', { token: 'invalid.invalid.invalid', status: 401 });
  const identity = await http.request<{ principal: Principal }>('GET', '/v1/identity/me', {
    session: rep,
  });
  ensure(
    identity.principal.tenantId === tenantId && identity.principal.repId === 'ci-rep',
    'Gateway and identity must preserve verified representative scope.',
  );
  for (const path of ['/v1/tracking/latest', '/v1/communications/notifications']) {
    const page = await http.request<Page<unknown>>('GET', path, { session: admin });
    ensure(
      Array.isArray(page.items) && page.items.length === 0,
      `${path} must be empty for the fresh CI tenant.`,
    );
  }
  passed('gateway, seven ready services, unauthenticated and malformed token denial');

  const publication = await http.request<{ source: string; recordVersion: number }>(
    'PUT',
    '/v1/crm/configuration',
    { session: admin, body: syntheticConfiguration() },
  );
  ensure(
    publication.source === 'tenant' && publication.recordVersion === 1,
    'Synthetic configuration must be explicitly published for this tenant.',
  );
  const catalog = await http.request<CatalogSnapshot>('GET', '/v1/crm/catalog', { session: rep });
  ensure(
    catalog.configured &&
      catalog.currency === 'SAR' &&
      catalog.items.some((item) => item.id === 'ci-web' && item.unitPriceMinor === 10000),
    'Sales must use the published synthetic catalog.',
  );

  const createKey = randomUUID();
  const createBody = {
    name: 'CI ONLY synthetic customer',
    city: 'CI test city',
    notes: 'Disposable runtime fixture; no real customer data.',
    tenantId: 'ci-forged-tenant',
    repId: 'ci-forged-rep',
  };
  const customer = await http.request<Customer>('POST', '/v1/crm/customers', {
    session: rep,
    body: createBody,
    key: createKey,
  });
  ensure(
    customer.tenantId === tenantId && customer.repId === 'ci-rep',
    'Customer ownership must derive from verified claims.',
  );
  const replay = await http.request<Customer>('POST', '/v1/crm/customers', {
    session: rep,
    body: createBody,
    key: createKey,
  });
  ensure(
    replay.id === customer.id && replay.version === customer.version,
    'Idempotent customer retry must return the original result.',
  );
  await http.request('POST', '/v1/crm/customers', {
    session: rep,
    body: { ...createBody, name: 'Changed CI payload' },
    key: createKey,
    status: 409,
  });
  const customers = await http.request<Page<Customer>>('GET', '/v1/crm/customers', {
    session: rep,
  });
  ensure(
    customers.items.length === 1 && customers.items[0]?.id === customer.id,
    'Retry must not duplicate a customer in PostgreSQL.',
  );
  for (const token of [outsider, otherRep])
    await http.request('GET', `/v1/crm/customers/${idPath(customer.id)}`, {
      session: token,
      status: 404,
    });
  const foreign = await http.request<Page<Customer>>('GET', '/v1/crm/customers', {
    session: outsider,
  });
  ensure(foreign.items.length === 0, 'Cross-tenant collection must not expose this customer.');
  passed(
    'published fixture catalog, persisted customer, idempotent retry and tenant/owner isolation',
  );

  let visit = await http.request<Visit>('POST', '/v1/sales/visits', {
    session: rep,
    body: {
      clientId: customer.id,
      scheduledAt: new Date().toISOString(),
      purpose: 'CI synthetic manual visit',
    },
  });
  const startBody = {
    expectedVersion: visit.version,
    proof: { kind: 'manual', reason: 'CI synthetic manual arrival evidence; no GPS claim.' },
  };
  const startKey = randomUUID();
  visit = await http.request<Visit>('POST', `/v1/sales/visits/${idPath(visit.id)}/start`, {
    session: rep,
    body: startBody,
    key: startKey,
  });
  const startRetry = await http.request<Visit>(
    'POST',
    `/v1/sales/visits/${idPath(visit.id)}/start`,
    {
      session: rep,
      body: startBody,
      key: startKey,
    },
  );
  ensure(
    visit.status === 'active' &&
      visit.startProof?.kind === 'manual' &&
      startRetry.version === visit.version,
    'Manual visit start must persist once.',
  );
  await http.request('GET', `/v1/sales/visits/${idPath(visit.id)}`, {
    session: outsider,
    status: 404,
  });
  let quote = await http.request<Quote>('POST', '/v1/sales/quotes', {
    session: rep,
    body: {
      visitId: visit.id,
      currency: 'SAR',
      totalMinor: 1,
      items: [
        {
          serviceId: 'ci-web',
          title: 'CI synthetic website scope',
          quantity: 1,
          unitPriceMinor: 10000,
          deliverables: ['CI synthetic deliverable'],
          duration: 'Two weeks',
        },
      ],
      terms: 'CI ONLY synthetic acceptance terms; not a commercial agreement.',
      validUntil: new Date(Date.now() + 86400000).toISOString().slice(0, 10),
      paymentPlan: [
        { id: 'deposit', label: 'CI deposit', amountMinor: 4000, dueOn: null },
        { id: 'balance', label: 'CI balance', amountMinor: 6000, dueOn: null },
      ],
    },
  });
  ensure(
    quote.totalMinor === 10000 && quote.status === 'draft',
    'Quote total must be computed by the real sales service.',
  );
  quote = await http.request<Quote>('POST', `/v1/sales/quotes/${idPath(quote.id)}/send`, {
    session: rep,
    body: { expectedVersion: quote.version },
  });
  ensure(quote.status === 'sent', 'Quote must be sent before customer acceptance.');
  passed('manual visit and quote use live CRM/catalog service boundaries');

  const clientAccount = await identities.create({
    tenantId,
    roles: ['client'],
    clientId: customer.id,
  });
  const client = await identities.login(clientAccount, 'client');
  const acceptBody = { expectedVersion: quote.version, consent: true };
  await http.request('POST', `/v1/sales/quotes/${idPath(quote.id)}/accept`, {
    session: rep,
    body: acceptBody,
    status: 403,
  });
  await http.request('GET', `/v1/sales/quotes/${idPath(quote.id)}`, {
    session: outsider,
    status: 404,
  });
  const acceptKey = randomUUID();
  const accepted = await http.request<{ quote: Quote; contract: Contract }>(
    'POST',
    `/v1/sales/quotes/${idPath(quote.id)}/accept`,
    { session: client, body: acceptBody, key: acceptKey },
  );
  let contract = accepted.contract;
  ensure(
    accepted.quote.status === 'accepted' &&
      contract.status === 'pending' &&
      contract.totalMinor === 10000,
    'Client acceptance must create a pending contract with authoritative terms.',
  );
  const acceptRetry = await http.request<{ contract: Contract }>(
    'POST',
    `/v1/sales/quotes/${idPath(quote.id)}/accept`,
    { session: client, body: acceptBody, key: acceptKey },
  );
  ensure(
    acceptRetry.contract.id === contract.id,
    'Acceptance retry must return the same contract.',
  );
  for (const path of ['/v1/delivery/projects', '/v1/billing/invoices']) {
    const page = await http.request<Page<unknown>>('GET', path, { session: client });
    ensure(page.items.length === 0, 'Client acceptance alone must not trigger fulfillment.');
  }
  await http.request('POST', `/v1/sales/contracts/${idPath(contract.id)}/approve`, {
    session: client,
    body: {
      expectedVersion: contract.version,
      signerName: 'CI synthetic customer',
      consent: false,
    },
    status: 400,
  });
  passed('only the customer accepts; separate explicit contract consent is required');

  const approvalBody = {
    expectedVersion: contract.version,
    signerName: 'CI synthetic customer',
    consent: true,
  };
  const approvalKey = randomUUID();
  contract = await http.request<Contract>(
    'POST',
    `/v1/sales/contracts/${idPath(contract.id)}/approve`,
    {
      session: client,
      body: approvalBody,
      key: approvalKey,
    },
  );
  ensure(contract.status === 'approved', 'Explicit customer approval must succeed.');
  const approvalRetry = await http.request<Contract>(
    'POST',
    `/v1/sales/contracts/${idPath(contract.id)}/approve`,
    { session: client, body: approvalBody, key: approvalKey },
  );
  ensure(
    approvalRetry.id === contract.id && approvalRetry.version === contract.version,
    'Approval retry must not repeat the business transition.',
  );
  const fulfillment = await poll(
    'RabbitMQ fulfillment round trip',
    () =>
      http.request<Fulfillment & { status: string }>(
        'GET',
        `/v1/sales/contracts/${idPath(contract.id)}/fulfillment`,
        { session: client },
      ),
    (value) => value.status === 'ready',
  );
  const projects = await http.request<Page<Project>>('GET', '/v1/delivery/projects', {
    session: client,
  });
  const invoices = await http.request<Page<Invoice>>('GET', '/v1/billing/invoices', {
    session: client,
  });
  ensure(
    projects.items.length === 1 &&
      projects.items[0]?.contractId === contract.id &&
      projects.items[0]?.id === fulfillment.projectId,
    'Delivery consumer must create exactly one matching project.',
  );
  ensure(
    projects.items[0]?.status === 'planning' && projects.items[0]?.progress === 0,
    'New fulfillment must not falsely claim completed delivery.',
  );
  ensure(
    invoices.items.length === 2 &&
      invoices.items.every(
        (invoice) =>
          invoice.contractId === contract.id &&
          invoice.status === 'open' &&
          invoice.paidMinor === 0,
      ),
    'Billing consumer must create the two unpaid plan invoices.',
  );
  ensure(
    invoices.items.reduce((total, invoice) => total + invoice.amountMinor, 0) ===
      contract.totalMinor,
    'Persisted invoices must balance to the approved contract.',
  );
  ensure(
    JSON.stringify(invoices.items.map((invoice) => invoice.id).sort()) ===
      JSON.stringify([...fulfillment.invoiceIds].sort()),
    'Sales must consume the billing acknowledgement with matching invoice IDs.',
  );
  const notifications = await poll(
    'Communications event consumption',
    () =>
      http.request<Page<Notification>>('GET', '/v1/communications/notifications', {
        session: client,
      }),
    (value) =>
      value.items.some(
        (item) => item.type === 'contract.approved.v1' && item.resourceId === contract.id,
      ),
  );
  ensure(
    notifications.items.every((item) => item.tenantId === tenantId),
    'Event-generated notifications must remain tenant scoped.',
  );
  for (const path of [
    `/v1/sales/contracts/${idPath(contract.id)}/fulfillment`,
    `/v1/delivery/projects/${requiredValue(projects.items[0], 'Expected a fulfilled project.').id}`,
    `/v1/billing/invoices/${requiredValue(invoices.items[0], 'Expected a fulfilled invoice.').id}`,
  ])
    await http.request('GET', path, { session: outsider, status: 404 });
  passed(
    'real RabbitMQ outbox/inbox round trip creates one project, two invoices and scoped notifications',
  );

  visit = await http.request<Visit>('POST', `/v1/sales/visits/${idPath(visit.id)}/complete`, {
    session: rep,
    body: {
      expectedVersion: visit.version,
      outcome: 'agreement',
      notes: 'CI synthetic customer separately accepted and approved.',
      nextStep: 'CI synthetic delivery handover',
    },
  });
  ensure(
    visit.status === 'completed' && visit.outcome === 'agreement',
    'Representative must be able to complete the accepted visit.',
  );
  passed('representative completes the approved agreement visit');

  return {
    http,
    checks,
    admin,
    rep,
    client,
    customer,
    quote,
    contract,
    projects,
    invoices,
    adminAccount,
    repAccount,
    clientAccount,
    recoveryReplay: {
      key: createKey,
      principal: identity.principal,
      body: createBody,
      customerId: customer.id,
    },
    report: {
      scope:
        'Hosted staging HTTPS + genuine OIDC + PostgreSQL + RabbitMQ; synthetic accounts and business fixtures',
      tenantId,
      requests: http.observations.length,
      checks,
      passed: true,
      fulfilled: {
        projects: projects.items.length,
        invoices: invoices.items.length,
        totalMinor: contract.totalMinor,
        currency: contract.currency,
      },
    },
  };
}

/** Runs before destructive policy fixtures transfer ownership or revoke representative roles. */
export async function hostedFinalDelivery(
  identities: Awaited<ReturnType<typeof createIdentityFixtures>>,
  flow: Pick<
    Awaited<ReturnType<typeof hostedJourney>>,
    'http' | 'admin' | 'rep' | 'client' | 'contract' | 'projects'
  >,
  tenantId: string,
) {
  assertStaging();
  const { http, admin, rep, client, contract } = flow;
  const checks: Array<{ name: string; passed: true }> = [];
  const passed = (name: string) => {
    checks.push({ name, passed: true });
    console.log('ELVORANCE_DELIVERY_CHECK ' + name);
  };
  let project = requiredValue(
    flow.projects.items[0],
    'A persisted fulfillment project is required.',
  );
  const foreignAccount = await identities.create({
    tenantId: tenantId + '-delivery-foreign',
    roles: ['admin'],
  });
  const foreign = await identities.login(foreignAccount, 'admin');
  const wrongAccount = await identities.create({
    tenantId,
    roles: ['client'],
    clientId: 'ci-unrelated-customer',
  });
  const wrongClient = await identities.login(wrongAccount, 'client');
  for (const session of [foreign, wrongClient]) {
    await http.request('GET', `/v1/delivery/projects/${idPath(project.id)}`, {
      session,
      status: 404,
    });
  }
  await http.request('POST', `/v1/delivery/projects/${idPath(project.id)}/complete`, {
    session: admin,
    body: { expectedVersion: project.version },
    status: 409,
  });
  for (const session of [client, rep]) {
    await http.request('POST', `/v1/delivery/projects/${idPath(project.id)}/complete`, {
      session,
      body: { expectedVersion: project.version },
      status: 403,
    });
  }
  await http.request('POST', `/v1/delivery/projects/${idPath(project.id)}/complete`, {
    session: foreign,
    body: { expectedVersion: project.version },
    status: 404,
  });
  passed('project reads and completion reject foreign tenant, wrong client and unauthorized roles');

  if (!project.milestones.length) {
    project = await http.request<Project>(
      'POST',
      `/v1/delivery/projects/${idPath(project.id)}/milestones`,
      {
        session: admin,
        body: {
          expectedVersion: project.version,
          title: 'CI synthetic delivery milestone',
          dueOn: null,
        },
      },
    );
  }
  const milestoneIds = project.milestones.map((milestone) => milestone.id);
  for (const milestoneId of milestoneIds) {
    await http.request(
      'POST',
      `/v1/delivery/projects/${idPath(project.id)}/milestones/${idPath(milestoneId)}`,
      {
        session: client,
        body: { expectedVersion: project.version, status: 'in_progress' },
        status: 403,
      },
    );
    await http.request(
      'POST',
      `/v1/delivery/projects/${idPath(project.id)}/milestones/${idPath(milestoneId)}`,
      {
        session: admin,
        body: { expectedVersion: project.version, status: 'done' },
        status: 409,
      },
    );
    const staleVersion = project.version;
    project = await http.request<Project>(
      'POST',
      `/v1/delivery/projects/${idPath(project.id)}/milestones/${idPath(milestoneId)}`,
      {
        session: admin,
        body: { expectedVersion: project.version, status: 'in_progress' },
      },
    );
    await http.request(
      'POST',
      `/v1/delivery/projects/${idPath(project.id)}/milestones/${idPath(milestoneId)}`,
      {
        session: admin,
        body: { expectedVersion: staleVersion, status: 'done' },
        status: 409,
      },
    );
    project = await http.request<Project>(
      'POST',
      `/v1/delivery/projects/${idPath(project.id)}/milestones/${idPath(milestoneId)}`,
      {
        session: admin,
        body: { expectedVersion: project.version, status: 'done' },
      },
    );
  }
  ensure(
    project.milestones.every((milestone) => milestone.status === 'done') && project.progress < 100,
    'Milestones alone must not falsely mark delivery complete.',
  );
  await http.request('POST', `/v1/delivery/projects/${idPath(project.id)}/complete`, {
    session: admin,
    body: { expectedVersion: project.version },
    status: 409,
  });
  passed(
    'ordered milestone transitions persist, stale updates fail and completion requires deliverables',
  );

  const submission = {
    expectedVersion: project.version,
    milestoneId: requiredValue(milestoneIds[0], 'A deliverable milestone is required.'),
    title: 'CI synthetic product handover',
    content:
      'Synthetic staging product delivery evidence; this is not a real customer product or legal acceptance.',
    url: null,
  };
  const submissionKey = randomUUID();
  project = await http.request<Project>(
    'POST',
    `/v1/delivery/projects/${idPath(project.id)}/deliverables`,
    {
      session: admin,
      body: submission,
      key: submissionKey,
    },
  );
  const submittedAgain = await http.request<Project>(
    'POST',
    `/v1/delivery/projects/${idPath(project.id)}/deliverables`,
    {
      session: admin,
      body: submission,
      key: submissionKey,
    },
  );
  ensure(
    submittedAgain.version === project.version && submittedAgain.deliverables.length === 1,
    'Idempotent submission duplicated the deliverable.',
  );
  let deliverable = requiredValue(project.deliverables[0], 'Submitted deliverable missing.');
  const initialReview = {
    expectedVersion: project.version,
    revision: deliverable.revision,
    decision: 'approved',
    feedback: '',
  };
  await http.request(
    'POST',
    `/v1/delivery/projects/${idPath(project.id)}/deliverables/${idPath(deliverable.id)}/review`,
    { session: admin, body: initialReview, status: 403 },
  );
  await http.request(
    'POST',
    `/v1/delivery/projects/${idPath(project.id)}/deliverables/${idPath(deliverable.id)}/review`,
    { session: rep, body: initialReview, status: 403 },
  );
  await http.request(
    'POST',
    `/v1/delivery/projects/${idPath(project.id)}/deliverables/${idPath(deliverable.id)}/review`,
    {
      session: wrongClient,
      body: initialReview,
      status: 404,
    },
  );
  project = await http.request<Project>(
    'POST',
    `/v1/delivery/projects/${idPath(project.id)}/deliverables/${idPath(deliverable.id)}/review`,
    {
      session: client,
      body: {
        ...initialReview,
        decision: 'changes_requested',
        feedback: 'CI synthetic revision requested before final approval.',
      },
    },
  );
  await http.request('POST', `/v1/delivery/projects/${idPath(project.id)}/complete`, {
    session: admin,
    body: { expectedVersion: project.version },
    status: 409,
  });
  project = await http.request<Project>(
    'POST',
    `/v1/delivery/projects/${idPath(project.id)}/deliverables/${idPath(deliverable.id)}/revise`,
    {
      session: admin,
      body: {
        expectedVersion: project.version,
        title: submission.title,
        content:
          'Revised synthetic staging product delivery evidence; requested changes are explicitly represented in this second version.',
        url: null,
      },
    },
  );
  deliverable = requiredValue(
    project.deliverables.find((item) => item.id === deliverable.id),
    'Revised deliverable missing.',
  );
  ensure(
    deliverable.revision === 2 &&
      deliverable.history.length === 1 &&
      deliverable.status === 'pending',
    'Revision history was not preserved.',
  );
  await http.request(
    'POST',
    `/v1/delivery/projects/${idPath(project.id)}/deliverables/${idPath(deliverable.id)}/review`,
    {
      session: client,
      body: { ...initialReview, expectedVersion: project.version, revision: 1 },
      status: 409,
    },
  );
  const approvalBody = {
    ...initialReview,
    expectedVersion: project.version,
    revision: deliverable.revision,
  };
  const approvalKey = randomUUID();
  project = await http.request<Project>(
    'POST',
    `/v1/delivery/projects/${idPath(project.id)}/deliverables/${idPath(deliverable.id)}/review`,
    {
      session: client,
      body: approvalBody,
      key: approvalKey,
    },
  );
  const approvedAgain = await http.request<Project>(
    'POST',
    `/v1/delivery/projects/${idPath(project.id)}/deliverables/${idPath(deliverable.id)}/review`,
    {
      session: client,
      body: approvalBody,
      key: approvalKey,
    },
  );
  ensure(
    approvedAgain.version === project.version &&
      project.deliverables.every((item) => item.status === 'approved'),
    'Client approval was not stable under retry.',
  );
  passed(
    'only the owning client reviews; requested revisions retain history and stale-revision approval is denied',
  );

  const completeBody = { expectedVersion: project.version };
  const completeKey = randomUUID();
  project = await http.request<Project>(
    'POST',
    `/v1/delivery/projects/${idPath(project.id)}/complete`,
    {
      session: admin,
      body: completeBody,
      key: completeKey,
    },
  );
  const completedAgain = await http.request<Project>(
    'POST',
    `/v1/delivery/projects/${idPath(project.id)}/complete`,
    {
      session: admin,
      body: completeBody,
      key: completeKey,
    },
  );
  ensure(
    project.status === 'completed' &&
      project.progress === 100 &&
      project.completedAt &&
      completedAgain.version === project.version,
    'Final project completion did not persist idempotently.',
  );
  await http.request('POST', `/v1/delivery/projects/${idPath(project.id)}/deliverables`, {
    session: admin,
    body: { ...submission, expectedVersion: project.version },
    status: 409,
  });
  for (const session of [admin, client, rep]) {
    const reread = await http.request<Project>(
      'GET',
      `/v1/delivery/projects/${idPath(project.id)}`,
      { session },
    );
    ensure(
      reread.status === 'completed' &&
        reread.progress === 100 &&
        reread.deliverables.every((item) => item.status === 'approved'),
      'Cross-role final delivery reread diverged.',
    );
  }
  const account = await http.request<ContractAccount>(
    'GET',
    `/v1/billing/contracts/${idPath(contract.id)}/account`,
    { session: client },
  );
  ensure(
    account.totalMinor === contract.totalMinor && account.paidMinor === 0,
    'Product delivery must not invent a payment or change the approved commercial total.',
  );
  passed(
    'admin completion and final product state converge for all three roles without fabricating payment',
  );
  return {
    scope:
      'Hosted API final delivery with genuine OIDC and synthetic business data; not a browser or physical-device test',
    checks,
    passed: true,
    milestones: project.milestones.length,
    deliverables: project.deliverables.length,
    projectStatus: project.status,
    progress: project.progress,
    paymentCollection: false,
  };
}

/** This records synthetic ledger receipts only, never provider charges or real money movement. */
export async function hostedLedgerSettlement(
  flow: Pick<Awaited<ReturnType<typeof hostedJourney>>, 'http' | 'admin' | 'client' | 'contract'>,
) {
  assertStaging();
  const { http, admin, client, contract } = flow;
  const invoicePage = await http.request<Page<Invoice> & { nextCursor?: string | null }>(
    'GET',
    '/v1/billing/invoices?limit=100',
    { session: client },
  );
  ensure(
    !invoicePage.nextCursor &&
      invoicePage.items.length === 2 &&
      invoicePage.items.every((invoice) => invoice.contractId === contract.id),
    'Unexpected or incomplete synthetic invoice collection.',
  );
  let paidTotal = 0;
  let ledgerEntries = 0;
  for (const original of invoicePage.items) {
    let invoice = await http.request<Invoice>(
      'GET',
      `/v1/billing/invoices/${idPath(original.id)}`,
      { session: admin },
    );
    const amountMinor = invoice.amountMinor - invoice.paidMinor;
    ensure(amountMinor > 0, 'Synthetic receipt expects an outstanding balance.');
    const body = {
      expectedVersion: invoice.version,
      requestId: 'stg-final-' + randomUUID(),
      amountMinor,
      method: 'bank_transfer',
      reference: 'SYNTHETIC STAGING FINAL LEDGER ONLY - NO MONEY MOVEMENT',
    };
    const key = randomUUID();
    const result = await http.request<{ invoice: Invoice; payment: Payment }>(
      'POST',
      `/v1/billing/invoices/${idPath(original.id)}/payments`,
      { session: admin, body, key },
    );
    const replay = await http.request<{ invoice: Invoice; payment: Payment }>(
      'POST',
      `/v1/billing/invoices/${idPath(original.id)}/payments`,
      { session: admin, body, key },
    );
    ensure(
      replay.payment.id === result.payment.id && replay.invoice.version === result.invoice.version,
      'Final receipt replay duplicated a ledger entry.',
    );
    invoice = await http.request<Invoice>('GET', `/v1/billing/invoices/${idPath(original.id)}`, {
      session: client,
    });
    ensure(
      invoice.status === 'paid' && invoice.paidMinor === invoice.amountMinor,
      'Client invoice does not match the recorded ledger receipt.',
    );
    await http.request('POST', `/v1/billing/invoices/${idPath(original.id)}/payments`, {
      session: admin,
      body: {
        ...body,
        requestId: 'stg-overpay-' + randomUUID(),
        expectedVersion: invoice.version,
        amountMinor: 1,
      },
      status: 409,
    });
    const ledger = await http.request<Page<Payment> & { nextCursor?: string | null }>(
      'GET',
      `/v1/billing/invoices/${idPath(original.id)}/payments`,
      { session: client },
    );
    ensure(
      !ledger.nextCursor &&
        new Set(ledger.items.map((payment) => payment.id)).size === ledger.items.length &&
        ledger.items.reduce((sum, payment) => sum + payment.amountMinor, 0) === invoice.paidMinor,
      'Ledger pagination, uniqueness or amount reconciliation failed.',
    );
    paidTotal += invoice.paidMinor;
    ledgerEntries += ledger.items.length;
  }
  const account = await http.request<ContractAccount>(
    'GET',
    `/v1/billing/contracts/${idPath(contract.id)}/account`,
    { session: client },
  );
  ensure(
    account.totalMinor === contract.totalMinor &&
      account.paidMinor === account.totalMinor &&
      paidTotal === account.totalMinor,
    'Final invoice/contract ledger balance differs.',
  );
  return {
    scope: 'Synthetic ledger completion; no payment-provider charge or real collection',
    invoices: invoicePage.items.length,
    ledgerEntries,
    totalMinor: account.totalMinor,
    paidMinor: account.paidMinor,
    outstandingMinor: account.totalMinor - account.paidMinor,
    currency: account.currency,
    idempotencyVerified: true,
    overpaymentRejected: true,
    paymentCollection: false,
    passed: true,
  };
}
