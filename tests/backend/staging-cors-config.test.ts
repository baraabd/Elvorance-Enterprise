import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gatewayOriginsFromEnv } from '../../services/api-gateway/src/infrastructure/cors.ts';
const origin = 'https://elvorance-staging-admin-abc123-baraa-abdullatifs-projects.vercel.app';
const env = {
  RAILWAY_PROJECT_ID: '075e27d5-8edc-4ddd-8f27-a5eea3ef5d5a',
  RAILWAY_ENVIRONMENT_ID: '49c49479-0810-491c-99cb-fc52ca547c04',
  CORS_ORIGINS: ' https://existing.example ,capacitor://localhost,https://localhost',
  STAGING_VERCEL_CORS_ORIGINS: origin,
};
test('staging preview CORS additions preserve every existing web/native origin', () => {
  assert.deepEqual(gatewayOriginsFromEnv(env), [
    'https://existing.example',
    'capacitor://localhost',
    'https://localhost',
    origin,
  ]);
  assert.deepEqual(
    gatewayOriginsFromEnv({ ...env, STAGING_VERCEL_CORS_ORIGINS: origin + ',' + origin }),
    ['https://existing.example', 'capacitor://localhost', 'https://localhost', origin],
  );
});
test('without preview configuration original CORS behavior remains unchanged in every environment', () => {
  assert.deepEqual(
    gatewayOriginsFromEnv({ CORS_ORIGINS: ' https://existing.example, ,https://localhost ' }),
    ['https://existing.example', 'https://localhost'],
  );
  assert.deepEqual(gatewayOriginsFromEnv({}), []);
});
test('preview CORS refuses another environment or project', () => {
  assert.throws(
    () => gatewayOriginsFromEnv({ ...env, RAILWAY_ENVIRONMENT_ID: 'production' }),
    /approved staging/,
  );
  assert.throws(
    () => gatewayOriginsFromEnv({ ...env, RAILWAY_PROJECT_ID: 'other' }),
    /approved staging/,
  );
  assert.throws(
    () => gatewayOriginsFromEnv({ STAGING_VERCEL_CORS_ORIGINS: origin }),
    /approved staging/,
  );
});
test('preview CORS rejects wildcards, unrelated hosts, credentials, paths and oversized lists', () => {
  for (const value of [
    '*',
    'https://*.vercel.app',
    'http://' + origin.slice(8),
    'https://attacker.vercel.app',
    origin + '/',
    origin + '?x=1',
    origin + '.attacker.invalid',
    'https://user:password@' + origin.slice(8),
    origin + ',',
    Array.from({ length: 16 }, () => origin).join(','),
    'x'.repeat(8001),
  ])
    assert.throws(() => gatewayOriginsFromEnv({ ...env, STAGING_VERCEL_CORS_ORIGINS: value }));
});

test('the observed shortened representative hostname is one exact additional CORS origin', () => {
  const short = 'https://elvorance-staging-4h1gskanr-baraa-abdullatifs-projects.vercel.app';
  assert.deepEqual(gatewayOriginsFromEnv({ ...env, STAGING_VERCEL_CORS_ORIGINS: short }), [
    'https://existing.example',
    'capacitor://localhost',
    'https://localhost',
    short,
  ]);
  assert.throws(() => gatewayOriginsFromEnv({ ...env, STAGING_VERCEL_CORS_ORIGINS: short + '/*' }));
});
