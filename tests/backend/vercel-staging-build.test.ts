import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  vercelStagingConfig,
  vercelStagingRoutes,
} from '../../tooling/scripts/hosted/vercel-staging.mts';
const base = {
  VERCEL_ENV: 'preview',
  VERCEL_GIT_COMMIT_SHA: 'a'.repeat(40),
  ELVORANCE_WEB_ROLE: 'admin',
  VERCEL_URL: 'elvorance-staging-admin-abc123-baraa-abdullatifs-projects.vercel.app',
};
test('Vercel builds bind each real role to its exact HTTPS preview callback and staging API', () => {
  for (const role of ['admin', 'client', 'rep']) {
    const env = {
      ...base,
      ELVORANCE_WEB_ROLE: role,
      VERCEL_URL: `elvorance-staging-${role}-abc123-baraa-abdullatifs-projects.vercel.app`,
    };
    const result = vercelStagingConfig(env);
    assert.equal(result.publicConfig.dataMode, 'server');
    assert.equal(result.publicConfig.environment, 'staging');
    assert.equal(result.publicConfig.auth.redirectUri, `https://${env.VERCEL_URL}/callback`);
    assert.equal(result.publicConfig.auth.clientId, `elvorance-${role}-web-staging`);
    assert.equal(result.source, base.VERCEL_GIT_COMMIT_SHA);
  }
});
test('Vercel configuration refuses production, wrong team/project, wildcard and credential URLs', () => {
  assert.throws(() => vercelStagingConfig({ ...base, VERCEL_ENV: 'production' }));
  assert.throws(() => vercelStagingConfig({ ...base, VERCEL_GIT_COMMIT_SHA: 'main' }));
  assert.throws(() => vercelStagingConfig({ ...base, ELVORANCE_WEB_ROLE: 'unknown' }));
  for (const host of [
    '',
    '*.vercel.app',
    'attacker.vercel.app',
    'elvorance-staging-client-abc123-baraa-abdullatifs-projects.vercel.app',
    'https://' + base.VERCEL_URL,
    'user:secret@' + base.VERCEL_URL,
    base.VERCEL_URL + '/callback',
    base.VERCEL_URL + '?x=1',
    base.VERCEL_URL + '.attacker.invalid',
  ])
    assert.throws(() => vercelStagingConfig({ ...base, VERCEL_URL: host }));
});
test('Vercel build configuration never serializes unrelated environment secrets', () => {
  const config = vercelStagingConfig({
    ...base,
    SECRET_TEST: 'do-not-serialize',
    API_BASE_URL: 'https://production.invalid',
  });
  assert.ok(!JSON.stringify(config).includes('do-not-serialize'));
  assert.ok(!JSON.stringify(config).includes('production.invalid'));
});
test('Vercel routes preserve filesystem assets and explicitly resolve only the OIDC callback', () => {
  const config = vercelStagingRoutes();
  assert.equal(config.version, 3);
  assert.ok(config.routes.some((route) => 'handle' in route && route.handle === 'filesystem'));
  assert.ok(
    config.routes.some(
      (route) =>
        'src' in route &&
        route.src === '^/callback/?$' &&
        'dest' in route &&
        route.dest === '/index.html',
    ),
  );
  const headers = config.routes[0];
  assert.ok(headers && 'headers' in headers && headers.headers);
  assert.equal(headers.headers['cache-control'], 'no-store');
  assert.match(headers.headers['content-security-policy'], /frame-ancestors 'none'/);
});

test('Vercel representative builds accept its observed shortened project hostname only for rep', () => {
  const host = 'elvorance-staging-4h1gskanr-baraa-abdullatifs-projects.vercel.app';
  const config = vercelStagingConfig({ ...base, ELVORANCE_WEB_ROLE: 'rep', VERCEL_URL: host });
  assert.equal(config.publicConfig.auth.redirectUri, 'https://' + host + '/callback');
  for (const role of ['admin', 'client'])
    assert.throws(() =>
      vercelStagingConfig({ ...base, ELVORANCE_WEB_ROLE: role, VERCEL_URL: host }),
    );
});
