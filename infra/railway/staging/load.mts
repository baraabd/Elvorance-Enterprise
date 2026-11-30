import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { waitUntilMonotonicDeadline } from './deadline.mts';
import type { HostedSession } from './identity-fixture.mts';
import { assertStaging, ensure, requiredValue, stagingTarget } from './target.mts';

export function percentile(values: readonly number[], p: number): number {
  ensure(
    values.length > 0 && values.every(Number.isFinite) && p > 0 && p <= 1,
    'Invalid percentile input.',
  );
  const sorted = [...values].sort((a, b) => a - b);
  return Number(
    requiredValue(sorted[Math.ceil(p * sorted.length) - 1], 'Missing percentile sample.').toFixed(
      2,
    ),
  );
}

export const loadPlan = Object.freeze({
  durationMs: 420000,
  warmupMs: 61000,
  globalIntervalMs: 125,
  principalIntervalMs: 400,
  minimumRequests: 3000,
  minimumDurationMs: 300000,
});
export interface LoadPlan {
  readonly durationMs: number;
  readonly warmupMs: number;
  readonly globalIntervalMs: number;
  readonly principalIntervalMs: number;
  readonly minimumRequests: number;
  readonly minimumDurationMs: number;
}
export type LoadOutcome =
  | 'success'
  | 'rate_limited'
  | 'authorization'
  | 'server_error'
  | 'unexpected_status'
  | 'invalid_payload'
  | 'transport'
  | 'session';
export function classifyLoadResponse(status: number, validPayload: boolean): LoadOutcome {
  if (status === 429) return 'rate_limited';
  if (status === 401 || status === 403) return 'authorization';
  if (status >= 500 && status <= 599) return 'server_error';
  if (status !== 200) return 'unexpected_status';
  return validPayload ? 'success' : 'invalid_payload';
}
export function validateLoadPlan(plan: LoadPlan, principals: number): void {
  ensure(
    Number.isInteger(principals) && principals >= 3 && principals <= 6,
    'Hosted load requires at least three distinct principals and at most six.',
  );
  ensure(
    Object.values(plan).every((value) => Number.isSafeInteger(value) && value > 0),
    'Load plan must contain positive bounded integers.',
  );
  ensure(
    plan.durationMs >= 300000 &&
      plan.durationMs <= 600000 &&
      plan.warmupMs >= 60000 &&
      plan.warmupMs <= 120000,
    'Unsafe load duration or budget-window warmup.',
  );
  ensure(
    plan.globalIntervalMs >= 125 && plan.principalIntervalMs >= 400,
    'Load plan exceeds the authorized pacing envelope.',
  );
  ensure(
    plan.minimumRequests >= 3000 &&
      plan.minimumDurationMs >= 300000 &&
      plan.durationMs >= plan.minimumDurationMs,
    'Existing minimum acceptance gates cannot be weakened.',
  );
  const capacity = Math.min(
    Math.floor(plan.durationMs / plan.globalIntervalMs),
    principals * Math.floor(plan.durationMs / plan.principalIntervalMs),
  );
  ensure(
    capacity >= plan.minimumRequests,
    'Load plan cannot meet the retained request gate within its rate budgets.',
  );
}
/** Synchronous reservations prevent multiple async workers from overspending either budget. */
export function createLoadScheduler(principals: number, plan: LoadPlan = loadPlan) {
  validateLoadPlan(plan, principals);
  let globalNext = 0;
  const principalNext = Array.from({ length: principals }, () => 0);
  return (principal: number, elapsedMs: number): number => {
    ensure(
      Number.isInteger(principal) &&
        principal >= 0 &&
        principal < principals &&
        Number.isFinite(elapsedMs) &&
        elapsedMs >= 0,
      'Invalid load reservation.',
    );
    const slot = Math.max(
      elapsedMs,
      globalNext,
      requiredValue(principalNext[principal], 'Unknown load principal.'),
    );
    globalNext = slot + plan.globalIntervalMs;
    principalNext[principal] = slot + plan.principalIntervalMs;
    return slot;
  };
}

/** Seven-minute, rate-budget-aware read-only soak; NOT a stress/capacity or business-SLO claim. */
export async function sustainedLoad(input: HostedSession | readonly HostedSession[]) {
  assertStaging();
  const sessions: readonly HostedSession[] = Array.isArray(input)
    ? input
    : [input as HostedSession];
  validateLoadPlan(loadPlan, sessions.length);
  const snapshots = await Promise.all(sessions.map((session) => session.auth.initialize()));
  ensure(
    snapshots.every((snapshot) => snapshot.status === 'authenticated' && snapshot.subject) &&
      new Set(snapshots.map((snapshot) => snapshot.subject)).size === sessions.length,
    'Hosted load requires at least three distinct authenticated principals.',
  );
  const refreshes = sessions.map(() => 0);
  const unsubscribe = sessions.map((session, index) =>
    session.auth.onSessionChanged((snapshot) => {
      if (snapshot.status === 'refreshing') refreshes[index] = (refreshes[index] ?? 0) + 1;
    }),
  );
  const samples: Array<{ ms: number; status: number; window: number; outcome: LoadOutcome }> = [];
  let abort = false;
  let started = 0;
  let startedAt = '';
  let lastReportedWindow = -1;
  try {
    // Clear budgets consumed by the earlier functional/security journey without increasing limits.
    await delay(loadPlan.warmupMs);
    startedAt = new Date().toISOString();
    started = performance.now();
    const reserve = createLoadScheduler(sessions.length);
    await Promise.all(
      sessions.map(async (session, worker) => {
        while (!abort) {
          const slot = reserve(worker, performance.now() - started);
          if (slot >= loadPlan.durationMs) {
            await waitUntilMonotonicDeadline(started + loadPlan.durationMs);
            break;
          }
          await waitUntilMonotonicDeadline(started + slot);
          if (abort || performance.now() - started >= loadPlan.durationMs) break;
          const t = performance.now();
          let status = 0;
          let outcome: LoadOutcome = 'session';
          try {
            const token = await session.auth.getAccessToken();
            ensure(token, 'Load session expired.');
            outcome = 'transport';
            const response = await fetch(
              stagingTarget.gatewayOrigin + '/v1/crm/customers?limit=20',
              {
                redirect: 'error',
                signal: AbortSignal.timeout(10000),
                headers: { authorization: 'Bearer ' + token, accept: 'application/json' },
              },
            );
            status = response.status;
            outcome = classifyLoadResponse(status, false);
            let validPayload = false;
            if (status === 200) {
              try {
                const body: unknown = await response.json();
                validPayload =
                  !!body &&
                  typeof body === 'object' &&
                  'items' in body &&
                  Array.isArray(body.items) &&
                  body.items.length <= 20;
              } catch {
                /* A malformed success remains HTTP 200 but fails payload validation. */
              }
            } else {
              await response.body?.cancel();
            }
            outcome = classifyLoadResponse(status, validPayload);
          } catch {
            /* Preserve the HTTP status and separate session/transport failures. */
          }
          const window = Math.min(6, Math.floor((t - started) / 60000));
          samples.push({ ms: performance.now() - t, status, window, outcome });
          if (window > lastReportedWindow) {
            lastReportedWindow = window;
            console.log(
              'ELVORANCE_LOAD_PROGRESS ' +
                JSON.stringify({
                  window,
                  requests: samples.length,
                  failures: samples.filter((sample) => sample.outcome !== 'success').length,
                }),
            );
          }
          if (
            samples.length >= 40 &&
            samples.filter((sample) => sample.outcome !== 'success').length / samples.length > 0.05
          )
            abort = true;
        }
      }),
    );
  } finally {
    for (const stop of unsubscribe) stop();
  }
  const elapsedMs = performance.now() - started;
  const failures = samples.filter((sample) => sample.outcome !== 'success').length;
  const statusCounts: Record<string, number> = {};
  const outcomeCounts: Record<string, number> = {};
  for (const sample of samples) {
    statusCounts[String(sample.status)] = (statusCounts[String(sample.status)] ?? 0) + 1;
    outcomeCounts[sample.outcome] = (outcomeCounts[sample.outcome] ?? 0) + 1;
  }
  const p95Ms = samples.length
    ? percentile(
        samples.map((sample) => sample.ms),
        0.95,
      )
    : null;
  const p99Ms = samples.length
    ? percentile(
        samples.map((sample) => sample.ms),
        0.99,
      )
    : null;
  const errorRate = samples.length ? failures / samples.length : 1;
  const windows = Array.from({ length: 7 }, (_, window) => {
    const rows = samples.filter((sample) => sample.window === window);
    return {
      window,
      requests: rows.length,
      failures: rows.filter((sample) => sample.outcome !== 'success').length,
      p95Ms: rows.length
        ? percentile(
            rows.map((sample) => sample.ms),
            0.95,
          )
        : null,
    };
  });
  const result = {
    scope: 'Seven-minute hosted staging rate-budget-aware read-only soak',
    startedAt,
    completedAt: new Date().toISOString(),
    elapsedMs,
    capacityAcceptance: false,
    originalFiveMinuteProfile:
      'NOT_ESTABLISHED: this explicitly declared seven-minute profile does not prove the former five-minute throughput target.',
    plan: loadPlan,
    principals: sessions.length,
    concurrency: sessions.length,
    requests: samples.length,
    failures,
    errorRate,
    p95Ms,
    p99Ms,
    statusCounts,
    outcomeCounts,
    refreshTransitionsByPrincipal: refreshes,
    throughputRps: Number((samples.length / (elapsedMs / 1000)).toFixed(2)),
    windows,
    budget: {
      p95Ms: 500,
      p99Ms: 1000,
      errorRate: 0.01,
      minimumRequests: 3000,
      minimumDurationMs: 300000,
      ownerApproved: false,
      classification: 'Proposed engineering gate, not an approved business SLO',
    },
    passed:
      !abort &&
      elapsedMs >= loadPlan.durationMs &&
      samples.length >= 3000 &&
      p95Ms !== null &&
      p95Ms <= 500 &&
      p99Ms !== null &&
      p99Ms <= 1000 &&
      errorRate <= 0.01 &&
      !(outcomeCounts.rate_limited || outcomeCounts.authorization || outcomeCounts.session) &&
      refreshes.every((count) => count > 0),
  };
  console.log('ELVORANCE_LOAD ' + JSON.stringify(result));
  return result;
}
