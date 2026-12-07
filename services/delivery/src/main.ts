import { authFromEnv, listen } from '@elvorance/service-kit';
import { startEventRuntime } from '@elvorance/events';
import { createRepository } from './infrastructure/repository.ts';
import { createApp } from './app.ts';
import { storeFromEnv } from './infrastructure/s3-artifact-store.ts';
import { assert } from '@elvorance/service-kit';
import { handleEvent, subscriptions } from './application/events.ts';

const repository = createRepository(process.env.DATABASE_URL ?? '');
if (process.argv.includes('--migrate-only')) {
  await repository.migrate();
  await repository.close();
} else {
  if (process.env.AUTO_MIGRATE === 'true') await repository.migrate();
  const auth = authFromEnv();
  const events = startEventRuntime({
    repository,
    subscriptions,
    handler: handleEvent,
    log: (message) => console.warn('[delivery]', message),
  });
  const artifactStore = storeFromEnv();
  if (process.env.DELIVERY_REQUIRE_FILE === 'true')
    assert(
      artifactStore,
      'CONFIGURATION',
      'Release file requirement needs private artifact storage',
      500,
    );
  const app = createApp({
    repository,
    auth,
    logger: true,
    brokerReady: events.isReady,
    ...(artifactStore ? { artifactStore } : {}),
  });
  process.env.PORT ??= '3004';
  await listen(app, repository, events.close);
}
