import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { fixture } from '../admin/fixture.mts';
import {
  hostedFinalDelivery,
  hostedLedgerSettlement,
} from '../../infra/railway/staging/journey.mts';
import type {
  createIdentityFixtures,
  FixtureAccount,
  HostedSession,
} from '../../infra/railway/staging/identity-fixture.mts';
import { stagingTarget } from '../../infra/railway/staging/target.mts';
import { hostedHttp } from '../../infra/railway/staging/http.mts';
import { defaultConfiguration } from '@elvorance/questionnaire';
import type { Customer } from '../../services/crm/src/domain/model.ts';
import type { Quote, Visit, Contract } from '../../services/sales/src/domain/model.ts';
import type { Project } from '../../services/delivery/src/domain/model.ts';

test(
  'isolated real HTTP handlers complete quote, client revision, final delivery and ledger; not hosted OIDC or RabbitMQ',
  { timeout: 90000 },
  async (t) => {
    const stack = await fixture('memory');
    const variables = {
      RAILWAY_PROJECT_ID: stagingTarget.projectId,
      RAILWAY_ENVIRONMENT_ID: stagingTarget.environmentId,
      ELVORANCE_ENVIRONMENT: 'staging',
      STAGING_OPERATION: 'acceptance',
      KEYCLOAK_BASE_URL: stagingTarget.identityOrigin,
    };
    const previous = Object.fromEntries(
      Object.keys(variables).map((key) => [key, process.env[key]]),
    );
    Object.assign(process.env, variables);
    const fetcher = globalThis.fetch;
    t.mock.method(
      globalThis,
      'fetch',
      async (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (url.origin === stagingTarget.gatewayOrigin) {
          const target = new URL(url.pathname + url.search, stack.url);
          const response = await fetcher(target, init);
          if (response.ok && init?.method && init.method !== 'GET') await stack.drainEvents();
          return response;
        }
        assert.ok(
          ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname),
          'This test must never access hosted services.',
        );
        return fetcher(input, init);
      },
    );
    const accounts: FixtureAccount[] = [];
    const sessions: HostedSession[] = [];
    const identities: Awaited<ReturnType<typeof createIdentityFixtures>> = {
      keycloak: 'NOT_USED_SYNTHETIC_ISOLATED_IDENTITY',
      async create(input) {
        const account = {
          ...input,
          id: randomUUID(),
          username: 'test-only',
          password: 'not-an-account-credential',
        };
        accounts.push(account);
        return account;
      },
      async login(account, role) {
        assert.ok(accounts.includes(account));
        assert.ok(account.roles.includes(role));
        const token = await stack.token(
          role,
          account.tenantId,
          account.clientId,
          account.repId,
          account.id,
        );
        const snapshot = {
          status: 'authenticated' as const,
          subject: account.id,
          expiresAt: Date.now() + 1200000,
        };
        const session: HostedSession = {
          memory: new Map(),
          advance() {
            throw new Error('No simulated provider lifecycle in this test.');
          },
          auth: {
            async initialize() {
              return snapshot;
            },
            async signIn() {
              return snapshot;
            },
            async getAccessToken() {
              return token;
            },
            async signOut() {
              return { revoked: true };
            },
            onSessionChanged() {
              return () => {};
            },
            async dispose() {},
          },
        };
        sessions.push(session);
        return session;
      },
      async removeRoles() {
        throw new Error('No simulated provider role mutation in this test.');
      },
      async enabled() {
        throw new Error('No simulated provider administration in this test.');
      },
      async cleanup() {
        return { accountsDeleted: accounts.length, sessionsClosed: sessions.length };
      },
    };
    try {
      const tenantId = 'stg-accept-' + randomUUID();
      const http = hostedHttp();
      const admin = await identities.login(
        await identities.create({ tenantId, roles: ['admin'] }),
        'admin',
      );
      const rep = await identities.login(
        await identities.create({ tenantId, roles: ['rep'], repId: 'ci-rep' }),
        'rep',
      );
      await http.request('PUT', '/v1/crm/configuration', {
        session: admin,
        body: {
          expectedVersion: 0,
          definition: defaultConfiguration(),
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
        },
      });
      const customer = await http.request<Customer>('POST', '/v1/crm/customers', {
        session: rep,
        body: { name: 'Synthetic isolated delivery customer', city: 'Synthetic' },
      });
      let visit = await http.request<Visit>('POST', '/v1/sales/visits', {
        session: rep,
        body: {
          clientId: customer.id,
          scheduledAt: new Date().toISOString(),
          purpose: 'Synthetic delivery test visit',
        },
      });
      visit = await http.request<Visit>('POST', `/v1/sales/visits/${visit.id}/start`, {
        session: rep,
        body: {
          expectedVersion: visit.version,
          proof: { kind: 'manual', reason: 'Synthetic isolated manual visit with no GPS claim' },
        },
      });
      let quote = await http.request<Quote>('POST', '/v1/sales/quotes', {
        session: rep,
        body: {
          visitId: visit.id,
          currency: 'SAR',
          items: [
            {
              serviceId: 'ci-web',
              title: 'Synthetic scope',
              quantity: 1,
              unitPriceMinor: 10000,
              deliverables: ['Synthetic product'],
              duration: 'Two weeks',
            },
          ],
          terms: 'Synthetic non-commercial test terms',
          validUntil: new Date(Date.now() + 86400000).toISOString().slice(0, 10),
          paymentPlan: [
            { id: 'deposit', label: 'Deposit', amountMinor: 4000, dueOn: null },
            { id: 'balance', label: 'Balance', amountMinor: 6000, dueOn: null },
          ],
        },
      });
      quote = await http.request<Quote>('POST', `/v1/sales/quotes/${quote.id}/send`, {
        session: rep,
        body: { expectedVersion: quote.version },
      });
      const client = await identities.login(
        await identities.create({ tenantId, roles: ['client'], clientId: customer.id }),
        'client',
      );
      const accepted = await http.request<{ contract: Contract }>(
        'POST',
        `/v1/sales/quotes/${quote.id}/accept`,
        { session: client, body: { expectedVersion: quote.version, consent: true } },
      );
      const contract = await http.request<Contract>(
        'POST',
        `/v1/sales/contracts/${accepted.contract.id}/approve`,
        {
          session: client,
          body: {
            expectedVersion: accepted.contract.version,
            signerName: 'Synthetic customer',
            consent: true,
          },
        },
      );
      const projects = await http.request<{ items: Project[] }>('GET', '/v1/delivery/projects', {
        session: client,
      });
      assert.equal(projects.items.length, 1);
      const flow = { http, admin, rep, client, contract, projects };
      const delivery = await hostedFinalDelivery(identities, flow, tenantId);
      assert.equal(delivery.projectStatus, 'completed');
      assert.equal(delivery.progress, 100);
      assert.equal(delivery.passed, true);
      assert.equal(delivery.paymentCollection, false);
      const ledger = await hostedLedgerSettlement(flow);
      assert.equal(ledger.outstandingMinor, 0);
      assert.equal(ledger.paidMinor, flow.contract.totalMinor);
      assert.equal(ledger.ledgerEntries, 2);
      assert.equal(ledger.paymentCollection, false);
      assert.ok(flow.http.observations.length >= 50);
    } finally {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      await stack.close();
    }
  },
);
