import { authFromEnv, listen } from '@elvorance/service-kit';
import { createApp } from './app.ts';
import { upstreamsFromEnv } from './infrastructure/config.ts';
import { gatewayOriginsFromEnv } from './infrastructure/cors.ts';
const app = createApp({
  auth: authFromEnv(),
  upstreams: upstreamsFromEnv(),
  logger: true,
  allowedOrigins: gatewayOriginsFromEnv(process.env),
});
process.env.PORT ??= '3000';
await listen(app);
