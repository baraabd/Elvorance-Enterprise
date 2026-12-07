import { createHash } from 'node:crypto';
import { AppError, assert } from '@elvorance/service-kit';
import type { ServiceName } from '../domain/routes.ts';
export interface ProxyRequest {
  service?: ServiceName;
  origin: string;
  suffix: string;
  query: string;
  method: string;
  authorization: string;
  requestId: string;
  idempotencyKey?: string;
  body?: unknown;
}
export async function forward(
  input: ProxyRequest,
  fetcher: typeof fetch = fetch,
): Promise<{ status: number; body: unknown; headers?: Record<string, string> }> {
  assert(
    input.suffix.startsWith('/') &&
      !input.suffix.includes('..') &&
      !/%2e|%2f|%5c/i.test(input.suffix),
    'INVALID_PATH',
    'Invalid upstream path',
  );
  const binaryPdf =
    input.service === 'delivery' &&
    input.method === 'GET' &&
    /^\/projects\/[a-f0-9-]{36}\/deliverables\/[a-f0-9-]{36}\/file$/.test(input.suffix);
  const target = new URL(`/v1${input.suffix}${input.query}`, input.origin);
  assert(target.origin === input.origin, 'INVALID_UPSTREAM', 'Upstream origin is not allowed', 500);
  const headers: Record<string, string> = {
    authorization: input.authorization,
    accept: binaryPdf ? 'application/pdf' : 'application/json',
    'x-request-id': input.requestId,
  };
  if (input.idempotencyKey) headers['idempotency-key'] = input.idempotencyKey;
  const init: RequestInit = {
    method: input.method,
    headers,
    redirect: 'error',
    signal: AbortSignal.timeout(12_000),
  };
  if (input.body !== undefined && !['GET', 'HEAD'].includes(input.method)) {
    headers['content-type'] = 'application/json';
    init.body = JSON.stringify(input.body);
  }
  let response: Response;
  try {
    response = await fetcher(target, init);
  } catch {
    throw new AppError(
      503,
      'UPSTREAM_UNAVAILABLE',
      'The requested service is temporarily unavailable',
    );
  }
  // HEAD responses have no representation body, including error responses.
  // Preserve the upstream status without requiring or parsing JSON.
  if (input.method === 'HEAD') return { status: response.status, body: undefined };
  if (binaryPdf && response.ok) {
    const contentType = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
    const length = Number(response.headers.get('content-length'));
    const digest = response.headers.get('x-content-sha256') ?? '';
    const disposition = response.headers.get('content-disposition') ?? '';
    assert(
      contentType === 'application/pdf',
      'UPSTREAM_RESPONSE',
      'Upstream file has invalid media type',
      502,
    );
    assert(
      Number.isSafeInteger(length) && length > 16 && length <= 512 * 1024,
      'UPSTREAM_RESPONSE',
      'Upstream file length is invalid',
      502,
    );
    assert(
      /^[a-f0-9]{64}$/.test(digest),
      'UPSTREAM_RESPONSE',
      'Upstream file integrity header is missing',
      502,
    );
    assert(
      // UTF-8 percent-encoding expands permitted long Arabic filenames.
      // Keep a finite header cap while covering Delivery's 120-character limit.
      disposition.length < 1536 &&
        disposition.startsWith('attachment; filename="') &&
        !/[\r\n]/.test(disposition),
      'UPSTREAM_RESPONSE',
      'Unsafe file download disposition',
      502,
    );
    assert(response.body, 'UPSTREAM_RESPONSE', 'Upstream file response has no body', 502);
    const chunks: Uint8Array[] = [];
    let total = 0;
    const reader = response.body.getReader();
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        total += value.byteLength;
        assert(total <= 512 * 1024, 'UPSTREAM_RESPONSE', 'Upstream file exceeds the bound', 502);
        chunks.push(value);
      }
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError(503, 'UPSTREAM_UNAVAILABLE', 'File download interrupted');
    } finally {
      reader.releaseLock();
    }
    assert(total === length, 'UPSTREAM_RESPONSE', 'Upstream file length changed', 502);
    const bytes = Buffer.concat(chunks, total);
    assert(
      createHash('sha256').update(bytes).digest('hex') === digest,
      'UPSTREAM_RESPONSE',
      'Upstream file checksum differs',
      502,
    );
    return {
      status: response.status,
      body: bytes,
      headers: {
        'content-type': 'application/pdf',
        'content-disposition': disposition,
        'x-content-sha256': digest,
        'cache-control': 'no-store',
      },
    };
  }
  assert(
    response.headers.get('content-type')?.includes('application/json'),
    'UPSTREAM_RESPONSE',
    'Service returned an invalid response',
    502,
  );
  const raw = await response.text();
  assert(raw.length <= 2_000_000, 'UPSTREAM_RESPONSE', 'Service response is too large', 502);
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    throw new AppError(502, 'UPSTREAM_RESPONSE', 'Service returned invalid JSON');
  }
  return { status: response.status, body };
}
