import type { FastifyInstance } from 'fastify';
import {
  actorScopes,
  command,
  pageOptions,
  routeId,
  type Repository,
} from '@elvorance/service-kit';
import { updateProjectMetadata } from '../application/project-metadata.ts';
import {
  authorizeArtifact,
  downloadArtifact,
  uploadArtifact,
  type ArtifactStore,
} from '../application/artifact-files.ts';
import type { Project } from '../domain/model.ts';
import {
  addDeliverable,
  addMilestone,
  completeProject,
  project,
  reviewDeliverable,
  reviseDeliverable,
  updateMilestone,
} from '../application/projects.ts';
export function registerRoutes(
  app: FastifyInstance,
  repository: Repository,
  artifactStore?: ArtifactStore,
): void {
  app.get('/v1/projects', async (request) =>
    repository.transaction(request.principal.tenantId, (tx) =>
      tx.page<Project>(
        'projects',
        pageOptions(request.query, actorScopes(request.principal, ['admin', 'delivery'])),
      ),
    ),
  );
  app.get('/v1/projects/:id', async (request) =>
    repository.transaction(request.principal.tenantId, (tx) =>
      project(tx, request.principal, routeId(request)),
    ),
  );
  app.patch('/v1/projects/:id', async (request) =>
    command(request, repository, 'delivery.updateProjectMetadata', (tx) =>
      updateProjectMetadata(tx, request.principal, routeId(request), request.body),
    ),
  );
  app.patch('/v1/projects/:id/milestones/:milestoneId', async (request) =>
    command(request, repository, 'delivery.updateMilestoneMetadata', (tx) =>
      updateProjectMetadata(
        tx,
        request.principal,
        routeId(request),
        request.body,
        routeId(request, 'milestoneId'),
      ),
    ),
  );
  app.post('/v1/projects/:id/milestones', async (request) =>
    command(request, repository, 'delivery.addMilestone', (tx) =>
      addMilestone(tx, request.principal, routeId(request), request.body),
    ),
  );
  app.post('/v1/projects/:id/milestones/:milestoneId', async (request) =>
    command(request, repository, 'delivery.updateMilestone', (tx) =>
      updateMilestone(
        tx,
        request.principal,
        routeId(request),
        routeId(request, 'milestoneId'),
        request.body,
      ),
    ),
  );
  app.post('/v1/projects/:id/deliverables', async (request) =>
    command(request, repository, 'delivery.addDeliverable', (tx) =>
      addDeliverable(tx, request.principal, routeId(request), request.body),
    ),
  );
  // The key is private and derived server-side; the browser never receives an S3 URL.
  app.post(
    '/v1/projects/:id/deliverables/:deliverableId/file',
    { bodyLimit: 730_000 },
    async (request) =>
      command(
        request,
        repository,
        'delivery.uploadDeliverableFile',
        (tx) =>
          uploadArtifact(
            tx,
            request.principal,
            routeId(request),
            routeId(request, 'deliverableId'),
            request.body,
            artifactStore,
          ),
        async (tx) => {
          await project(tx, request.principal, routeId(request));
        },
      ),
  );
  app.get('/v1/projects/:id/deliverables/:deliverableId/file', async (request, reply) => {
    const projectId = routeId(request);
    const file = await repository.transaction(request.principal.tenantId, (tx) =>
      authorizeArtifact(tx, request.principal, projectId, routeId(request, 'deliverableId')),
    );
    const bytes = await downloadArtifact(
      file,
      request.principal.tenantId,
      projectId,
      artifactStore,
    );
    // Content is always downloaded, not rendered inline as a privileged origin.
    const ascii = file.filename.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 100);
    return reply
      .header(
        'content-disposition',
        `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(file.filename)}`,
      )
      .header('x-content-sha256', file.sha256)
      .header('content-length', bytes.length)
      .header('cache-control', 'no-store')
      .type('application/pdf')
      .send(Buffer.from(bytes));
  });
  app.post('/v1/projects/:id/deliverables/:deliverableId/revise', async (request) =>
    command(request, repository, 'delivery.reviseDeliverable', (tx) =>
      reviseDeliverable(
        tx,
        request.principal,
        routeId(request),
        routeId(request, 'deliverableId'),
        request.body,
      ),
    ),
  );
  app.post('/v1/projects/:id/deliverables/:deliverableId/review', async (request) =>
    command(request, repository, 'delivery.reviewDeliverable', (tx) =>
      reviewDeliverable(
        tx,
        request.principal,
        routeId(request),
        routeId(request, 'deliverableId'),
        request.body,
      ),
    ),
  );
  app.post('/v1/projects/:id/complete', async (request) =>
    command(request, repository, 'delivery.completeProject', (tx) =>
      completeProject(tx, request.principal, routeId(request), request.body),
    ),
  );
}
