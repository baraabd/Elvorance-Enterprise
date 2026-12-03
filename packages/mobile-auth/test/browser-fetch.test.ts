import test from 'node:test';
import assert from 'node:assert/strict';
import { OidcProtocol } from '../src/oidc.ts';
import { validateConfig } from '../src/configuration.ts';
import { AuthError } from '../src/errors.ts';

const issuer = 'https://identity.example/realms/elvorance-staging';
const metadata = {
  issuer,
  authorization_endpoint: issuer + '/protocol/openid-connect/auth',
  token_endpoint: issuer + '/protocol/openid-connect/token',
  jwks_uri: issuer + '/protocol/openid-connect/certs',
  revocation_endpoint: issuer + '/protocol/openid-connect/revoke',
  code_challenge_methods_supported: ['S256'],
  response_types_supported: ['code'],
  id_token_signing_alg_values_supported: ['RS256'],
  authorization_response_iss_parameter_supported: true,
};

async function checkBrowserTransport(role: 'admin' | 'client' | 'rep'): Promise<void> {
  let requests = 0;
  const fetcher: typeof fetch = async function (this: unknown, input, init) {
    // Native Window.fetch rejects an OidcProtocol instance as its receiver.
    assert.equal(
      this,
      undefined,
      'Transport must be invoked as a function, not an instance method.',
    );
    assert.equal(String(input), issuer + '/.well-known/openid-configuration');
    assert.equal(init?.credentials, 'omit');
    assert.equal(init?.cache, 'no-store');
    assert.equal(init?.redirect, 'error');
    assert.equal(init?.referrerPolicy, 'no-referrer');
    assert.ok(init?.signal instanceof AbortSignal);
    requests++;
    return Response.json(metadata);
  };
  const config = validateConfig({
    environment: 'staging',
    issuer,
    clientId: `elvorance-${role}-web-staging`,
    redirectUri: `https://${role}.example/callback`,
    scopes: ['openid', 'profile'],
  });
  const protocol = new OidcProtocol(config, fetcher, Date.now);
  const request = await protocol.authorization();
  const url = new URL(request.url);
  assert.equal(requests, 1);
  assert.equal(url.origin, new URL(issuer).origin);
  assert.equal(url.searchParams.get('client_id'), config.clientId);
  assert.equal(url.searchParams.get('redirect_uri'), config.redirectUri);
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.ok(url.searchParams.get('state'));
  assert.ok(url.searchParams.get('nonce'));
}

test('Admin OIDC discovery uses a receiver-safe fetch transport', () =>
  checkBrowserTransport('admin'));
test('Client OIDC discovery uses a receiver-safe fetch transport', () =>
  checkBrowserTransport('client'));
test('Representative OIDC discovery uses a receiver-safe fetch transport', () =>
  checkBrowserTransport('rep'));
test('Receiver-safe OIDC still rejects cross-origin token endpoints', async () => {
  const config = validateConfig({
    environment: 'staging',
    issuer,
    clientId: 'elvorance-rep-web-staging',
    redirectUri: 'https://rep.example/callback',
  });
  const fetcher: typeof fetch = async () =>
    Response.json({ ...metadata, token_endpoint: 'https://untrusted.example/token' });
  const protocol = new OidcProtocol(config, fetcher, Date.now);
  await assert.rejects(
    protocol.authorization(),
    (error: unknown) => error instanceof AuthError && error.code === 'invalid_configuration',
  );
});
