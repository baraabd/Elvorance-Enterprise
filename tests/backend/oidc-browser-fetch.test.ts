import assert from 'node:assert/strict';
import { test } from 'node:test';
import { OidcProtocol } from '../../packages/mobile-auth/src/oidc.ts';
import { validateConfig } from '../../packages/mobile-auth/src/configuration.ts';
const issuer = 'https://identity.example/realms/staging';
const config = validateConfig({
  environment: 'staging',
  issuer,
  clientId: 'browser-test',
  redirectUri: 'https://app.example/callback',
  scopes: ['openid', 'profile'],
});
function discovery() {
  return {
    issuer,
    authorization_endpoint: issuer + '/protocol/openid-connect/auth',
    token_endpoint: issuer + '/protocol/openid-connect/token',
    jwks_uri: issuer + '/protocol/openid-connect/certs',
    revocation_endpoint: issuer + '/protocol/openid-connect/revoke',
    response_types_supported: ['code'],
    code_challenge_methods_supported: ['S256'],
    authorization_response_iss_parameter_supported: true,
    subject_types_supported: ['public'],
    id_token_signing_alg_values_supported: ['RS256'],
  };
}
test('OIDC invokes browser fetch without an illegal protocol-instance receiver', async () => {
  let requests = 0;
  const browserLikeFetch: typeof fetch = async function (this: unknown, input, init) {
    assert.ok(
      this === undefined || this === globalThis,
      'Browser fetch must not receive the OIDC class as this.',
    );
    assert.equal(String(input), issuer + '/.well-known/openid-configuration');
    assert.equal(init?.credentials, 'omit');
    assert.equal(init?.redirect, 'error');
    assert.equal(init?.cache, 'no-store');
    requests++;
    return new Response(JSON.stringify(discovery()), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  const protocol = new OidcProtocol(config, browserLikeFetch, Date.now);
  const request = await protocol.authorization();
  const url = new URL(request.url);
  assert.equal(url.origin, 'https://identity.example');
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(url.searchParams.get('redirect_uri'), config.redirectUri);
  assert.equal(url.searchParams.get('response_type'), 'code');
  assert.ok(url.searchParams.get('state'));
  assert.ok(url.searchParams.get('nonce'));
  assert.equal(requests, 1);
});
test('browser fetch binding repair does not weaken discovery origin or status validation', async () => {
  const wrongOrigin: typeof fetch = async () =>
    new Response(
      JSON.stringify({
        ...discovery(),
        authorization_endpoint: 'https://attacker.invalid/authorize',
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  await assert.rejects(() => new OidcProtocol(config, wrongOrigin, Date.now).authorization());
  for (const status of [429, 503]) {
    const unavailable: typeof fetch = async () =>
      new Response('{}', { status, headers: { 'content-type': 'application/json' } });
    await assert.rejects(() => new OidcProtocol(config, unavailable, Date.now).authorization());
  }
});
