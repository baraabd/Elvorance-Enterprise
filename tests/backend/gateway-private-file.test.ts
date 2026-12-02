import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { createApp } from '../../services/api-gateway/src/app.ts';
import { serviceNames, type Upstreams } from '../../services/api-gateway/src/domain/routes.ts';
import { auth } from './helpers.ts';

const upstreams = Object.fromEntries(
  serviceNames.map((name) => [name, `http://${name}.internal`]),
) as Upstreams;
const projectId = randomUUID();
const deliverableId = randomUUID();
const suffix = `/v1/delivery/projects/${projectId}/deliverables/${deliverableId}/file`;
const pdf = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n');
const digest = createHash('sha256').update(pdf).digest('hex');
const disposition = 'attachment; filename="Product.pdf"; filename*=UTF-8\'\'Product.pdf';

test('gateway forwards only the authenticated private PDF endpoint with bytes and integrity metadata', async (t) => {
  const app = createApp({
    auth,
    upstreams,
    fetcher: async (_url, init) => {
      assert.equal(init?.method, 'GET');
      assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer client');
      assert.equal(new Headers(init?.headers).get('accept'), 'application/pdf');
      return new Response(pdf, {
        headers: {
          'content-type': 'application/pdf',
          'content-length': String(pdf.length),
          'x-content-sha256': digest,
          'content-disposition': disposition,
        },
      });
    },
  });
  t.after(() => app.close());
  const response = await app.inject({
    method: 'GET',
    url: suffix,
    headers: { authorization: 'Bearer client' },
  });
  assert.equal(response.statusCode, 200, response.body);
  assert.deepEqual(response.rawPayload, pdf);
  assert.equal(response.headers['content-type'], 'application/pdf');
  assert.equal(response.headers['content-disposition'], disposition);
  assert.equal(response.headers['x-content-sha256'], digest);
  assert.equal(response.headers['cache-control'], 'no-store');
});

test('gateway rejects altered private PDF content and binary responses on unrelated paths', async (t) => {
  const app = createApp({
    auth,
    upstreams,
    fetcher: async () =>
      new Response(pdf, {
        headers: {
          'content-type': 'application/pdf',
          'content-length': String(pdf.length),
          'x-content-sha256': '0'.repeat(64),
          'content-disposition': disposition,
        },
      }),
  });
  t.after(() => app.close());
  for (const path of [suffix, '/v1/crm/customers']) {
    const response = await app.inject({
      method: 'GET',
      url: path,
      headers: {
        authorization: 'Bearer client',
      },
    });
    assert.equal(response.statusCode, 502, path + ' ' + response.body);
  }
  const denied = await app.inject({ method: 'GET', url: suffix });
  assert.equal(denied.statusCode, 401);
});

test('gateway body limit is raised only for the exact bounded private-file upload route', async (t) => {
  const visits: string[] = [];
  const app = createApp({
    auth,
    upstreams,
    fetcher: async (target, init) => {
      visits.push(new URL(String(target)).pathname);
      assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer admin');
      assert.ok(String(init?.body).length > 256 * 1024);
      return Response.json({ accepted: true });
    },
  });
  t.after(() => app.close());
  const file = Buffer.alloc(205 * 1024, 'x');
  const payload = {
    filename: 'Product.pdf',
    contentType: 'application/pdf',
    base64: file.toString('base64'),
    expectedVersion: 1,
    revision: 1,
  };
  const upload = await app.inject({
    method: 'POST',
    url: suffix,
    headers: { authorization: 'Bearer admin', 'idempotency-key': randomUUID() },
    payload,
  });
  assert.equal(upload.statusCode, 200, upload.body);
  assert.deepEqual(visits, [`/v1/projects/${projectId}/deliverables/${deliverableId}/file`]);
  const unapproved = await app.inject({
    method: 'POST',
    url: '/v1/crm/customers',
    headers: { authorization: 'Bearer admin' },
    payload,
  });
  assert.equal(unapproved.statusCode, 413);
  const oversized = await app.inject({
    method: 'POST',
    url: suffix,
    headers: { authorization: 'Bearer admin' },
    payload: { ...payload, base64: Buffer.alloc(560 * 1024, 1).toString('base64') },
  });
  assert.equal(oversized.statusCode, 413);
});

test('gateway accepts a bounded, percent-encoded long Arabic PDF filename', async (t) => {
  const arabicFilename = 'م'.repeat(100) + '.pdf';
  const fallback = '_'.repeat(100) + '.pdf';
  const encodedDisposition = `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(arabicFilename)}`;
  assert.ok(encodedDisposition.length > 400, 'Legacy gateway bound must be exercised');
  assert.ok(encodedDisposition.length < 1536);
  const app = createApp({
    auth,
    upstreams,
    fetcher: async () =>
      new Response(pdf, {
        headers: {
          'content-type': 'application/pdf',
          'content-length': String(pdf.length),
          'x-content-sha256': digest,
          'content-disposition': encodedDisposition,
        },
      }),
  });
  t.after(() => app.close());
  const result = await app.inject({
    method: 'GET',
    url: suffix,
    headers: { authorization: 'Bearer client' },
  });
  assert.equal(result.statusCode, 200, result.body);
  assert.deepEqual(result.rawPayload, pdf);
  assert.equal(result.headers['content-disposition'], encodedDisposition);
});
