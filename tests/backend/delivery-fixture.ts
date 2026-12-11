import { randomUUID } from 'node:crypto';
import {
  AppError,
  MemoryRepository,
  type AuthVerifier,
  type Repository,
} from '@elvorance/service-kit';
import { createApp } from '../../services/delivery/src/app.ts';
import { tables } from '../../services/delivery/src/infrastructure/migrations/001_initial.ts';
import type { ArtifactStore } from '../../services/delivery/src/application/artifact-files.ts';
import type { Project } from '../../services/delivery/src/domain/model.ts';
import { principals } from './helpers.ts';

// Capture the fixture identity matrix before tests mutate the shared lifecycle helpers.
// Each request gets a clone; database scenarios cannot change this fixture's ownership.
const fixturePrincipals = structuredClone(principals);
const fixtureAuth: AuthVerifier = async (authorization) => {
  const principal = fixturePrincipals[authorization?.replace(/^Bearer /, '') ?? ''];
  if (!principal) throw new AppError(401, 'UNAUTHENTICATED', 'Test identity is missing');
  return structuredClone(principal);
};

// Test-only persistence and object storage; runtime never imports this adapter.
export const pdf = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n');
export const filename = 'Customer-product.pdf';
export const fileBody = (expectedVersion: number, revision = 1) => ({
  filename,
  contentType: 'application/pdf',
  base64: pdf.toString('base64'),
  expectedVersion,
  revision,
});
export class PrivateObjectStore implements ArtifactStore {
  readonly files = new Map<string, Uint8Array>();
  puts = 0;
  async put(key: string, bytes: Uint8Array) {
    this.puts++;
    this.files.set(key, new Uint8Array(bytes));
  }
  async read(key: string, _signal?: AbortSignal) {
    const found = this.files.get(key);
    if (!found) throw new Error('Missing fixture object');
    return found;
  }
  async delete(key: string) {
    this.files.delete(key);
  }
}
export async function fixture(
  t: { after: (fn: () => Promise<void>) => void },
  repository: Repository = new MemoryRepository('delivery', tables),
) {
  const store = new PrivateObjectStore();
  const app = createApp({ repository, auth: fixtureAuth, artifactStore: store });
  t.after(() => app.close());
  const project = await repository.transaction('tenant-a', (tx) =>
    tx.insert<Project>('projects', {
      contractId: randomUUID(),
      clientId: 'client-a',
      repId: 'rep-a',
      title: 'Real protected file acceptance',
      status: 'active',
      progress: 95,
      contractSnapshot: {
        contractId: 'c',
        quoteId: 'q',
        visitId: 'v',
        clientId: 'client-a',
        repId: 'rep-a',
        customerName: 'Test customer',
        currency: 'SAR',
        totalMinor: 10000,
        terms: 'Synthetic agreement',
        items: [],
        paymentPlan: [],
        approvedAt: new Date().toISOString(),
      },
      milestones: [
        {
          id: 'm1',
          title: 'Delivery',
          status: 'done',
          dueOn: null,
          completedAt: new Date().toISOString(),
        },
      ],
      deliverables: [
        {
          id: 'd1',
          milestoneId: 'm1',
          title: 'Completed document',
          content: 'A real PDF is attached for review',
          url: null,
          status: 'pending',
          revision: 1,
          submittedAt: new Date().toISOString(),
          reviewedAt: null,
          feedback: '',
          history: [],
        },
      ],
      startedAt: new Date().toISOString(),
      completedAt: null,
    }),
  );
  return { app, repository, store, project };
}
