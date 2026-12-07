import { createService, type AppOptions } from '@elvorance/service-kit';
import { registerRoutes } from './transport/routes.ts';
import type { ArtifactStore } from './application/artifact-files.ts';
export function createApp(options: AppOptions & { artifactStore?: ArtifactStore }) {
  const app = createService('delivery', options);
  registerRoutes(app, options.repository, options.artifactStore);
  return app;
}
export { handleEvent, subscriptions } from './application/events.ts';
