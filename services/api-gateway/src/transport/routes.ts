import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { assert } from '@elvorance/service-kit';
import { forward } from '../application/proxy.ts';
import { serviceNames, type Upstreams } from '../domain/routes.ts';

export function registerRoutes(
  app: FastifyInstance,
  upstreams: Upstreams,
  fetcher: typeof fetch = fetch,
): void {
  for (const name of serviceNames) {
    const handler = async (request: FastifyRequest, reply: FastifyReply) => {
      // Only verified Bearer authorization and a small allowlist reach the service.
      // User-controlled tenant, role and forwarded identity headers are never forwarded.
      const source = new URL(request.url, 'http://gateway.local');
      const suffix = source.pathname.slice(`/v1/${name}`.length);
      const key = request.headers['idempotency-key'];
      assert(
        !Array.isArray(key),
        'INVALID_IDEMPOTENCY_KEY',
        'A single Idempotency-Key is required',
      );
      const result = await forward(
        {
          service: name,
          origin: upstreams[name],
          suffix,
          query: source.search,
          method: request.method,
          authorization: request.headers.authorization ?? '',
          requestId: request.id,
          ...(typeof key === 'string' ? { idempotencyKey: key } : {}),
          ...(request.body !== undefined ? { body: request.body } : {}),
        },
        fetcher,
      );
      // Binary headers are created only after the proxy validated the exact
      // delivery route, bounded bytes and checksum; never trust incoming headers.
      if (result.headers)
        for (const [header, value] of Object.entries(result.headers)) reply.header(header, value);
      return reply.code(result.status).send(result.body);
    };
    if (name === 'delivery')
      app.route({
        method: 'POST',
        url: '/v1/delivery/projects/:id/deliverables/:deliverableId/file',
        bodyLimit: 730_000,
        handler,
      });
    app.route({
      method: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'],
      url: `/v1/${name}/*`,
      handler,
    });
  }
}
