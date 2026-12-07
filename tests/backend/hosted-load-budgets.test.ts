import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sustainedLoad } from '../../infra/railway/staging/load.mts';
import type { HostedSession } from '../../infra/railway/staging/identity-fixture.mts';
import { stagingTarget } from '../../infra/railway/staging/target.mts';

test(
  'hosted soak rejects an infeasible single-principal workload before network traffic',
  { timeout: 15000 },
  async (t) => {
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
    let requests = 0;
    t.mock.method(globalThis, 'fetch', async () => {
      requests++;
      return new Response(JSON.stringify({ error: 'RATE_LIMITED' }), { status: 429 });
    });
    const snapshot = {
      status: 'authenticated' as const,
      subject: 'synthetic-only',
      expiresAt: Date.now() + 300000,
    };
    const session: HostedSession = {
      memory: new Map(),
      advance() {},
      auth: {
        async initialize() {
          return snapshot;
        },
        async signIn() {
          return snapshot;
        },
        async getAccessToken() {
          return 'synthetic-fixture-token-not-a-credential';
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
    try {
      await assert.rejects(() => sustainedLoad(session), /at least three distinct/);
      assert.equal(requests, 0, 'Invalid load configuration must fail before any HTTP request.');
    } finally {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  },
);

test('load classification preserves throttling, authorization and server error statuses', async () => {
  const { classifyLoadResponse } = await import('../../infra/railway/staging/load.mts');
  assert.equal(classifyLoadResponse(429, false), 'rate_limited');
  assert.equal(classifyLoadResponse(401, false), 'authorization');
  assert.equal(classifyLoadResponse(403, false), 'authorization');
  assert.equal(classifyLoadResponse(503, false), 'server_error');
  assert.equal(classifyLoadResponse(400, false), 'unexpected_status');
  assert.equal(classifyLoadResponse(200, false), 'invalid_payload');
  assert.equal(classifyLoadResponse(200, true), 'success');
});

test('load scheduler enforces global and per-principal pacing for the whole declared profile', async () => {
  const { createLoadScheduler, loadPlan } = await import('../../infra/railway/staging/load.mts');
  const reserve = createLoadScheduler(3);
  const slots = Array.from({ length: 3150 }, (_, index) => ({
    principal: index % 3,
    at: reserve(index % 3, 0),
  }));
  assert.ok(slots.every((slot) => slot.at < loadPlan.durationMs));
  for (let index = 1; index < slots.length; index++) {
    const current = slots[index];
    const previous = slots[index - 1];
    assert.ok(current && previous);
    assert.ok(current.at - previous.at >= loadPlan.globalIntervalMs);
  }
  for (let principal = 0; principal < 3; principal++) {
    const own = slots.filter((slot) => slot.principal === principal);
    for (let index = 1; index < own.length; index++) {
      const current = own[index];
      const previous = own[index - 1];
      assert.ok(current && previous);
      assert.ok(current.at - previous.at >= loadPlan.principalIntervalMs);
    }
  }
  for (let minute = 0; minute < 7; minute++) {
    const current = slots.filter(
      (slot) => slot.at >= minute * 60000 && slot.at < (minute + 1) * 60000,
    );
    assert.ok(current.length <= 480);
    for (let principal = 0; principal < 3; principal++)
      assert.ok(current.filter((slot) => slot.principal === principal).length <= 150);
  }
});

test('load plan refuses weaker gates, excessive rate and infeasible duration', async () => {
  const { validateLoadPlan, loadPlan } = await import('../../infra/railway/staging/load.mts');
  assert.throws(
    () => validateLoadPlan({ ...loadPlan, minimumRequests: 2999 }, 3),
    /cannot be weakened/,
  );
  assert.throws(
    () => validateLoadPlan({ ...loadPlan, minimumDurationMs: 299999 }, 3),
    /cannot be weakened/,
  );
  assert.throws(() => validateLoadPlan({ ...loadPlan, globalIntervalMs: 1 }, 3), /pacing/);
  assert.throws(() => validateLoadPlan({ ...loadPlan, principalIntervalMs: 1 }, 3), /pacing/);
  assert.throws(() => validateLoadPlan({ ...loadPlan, durationMs: 300000 }, 3), /cannot meet/);
  assert.throws(() => validateLoadPlan(loadPlan, 7), /at most six/);
  assert.throws(
    () => validateLoadPlan({ ...loadPlan, durationMs: Number.NaN }, 3),
    /bounded integers/,
  );
});
