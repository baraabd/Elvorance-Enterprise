import { createHash } from 'node:crypto';
import type { Principal } from '@elvorance/contracts';
import {
  AppError,
  assert,
  newId,
  now,
  object,
  requireRole,
  text,
  version,
  type Transaction,
} from '@elvorance/service-kit';
import type { ArtifactFile, Project } from '../domain/model.ts';
import { project } from './projects.ts';
import { nextDeliverableRevision } from './deliverable-revision.ts';

export const MAX_DELIVERY_FILE_BYTES = 512 * 1024;
export interface ArtifactStore {
  put(key: string, bytes: Uint8Array, contentType: string): Promise<void>;
  read(key: string, signal?: AbortSignal): Promise<Uint8Array>;
  delete(key: string): Promise<void>;
}

/** Internal S3 key is derived from server-owned UUID metadata, never a caller-provided path. */
export function artifactKey(tenantId: string, projectId: string, fileId: string): string {
  const sha = (value: string) => createHash('sha256').update(value).digest('hex');
  assert(/^[a-f0-9-]{36}$/.test(fileId), 'FILE_ID', 'Invalid artifact identifier');
  return `v1/${sha(tenantId)}/${sha(projectId)}/${fileId}`;
}

export function parsePdfAttachment(input: unknown): {
  bytes: Uint8Array;
  filename: string;
  sha256: string;
} {
  const body = object(input);
  const filename = text(body.filename, 'filename', 5, 120);
  assert(
    /^[\p{L}\p{N} _.-]+\.pdf$/u.test(filename) && !filename.includes('..'),
    'INVALID_FILENAME',
    'PDF filename must not contain paths or control characters',
  );
  assert(
    body.contentType === 'application/pdf',
    'INVALID_CONTENT_TYPE',
    'Only PDF downloads are accepted',
  );
  const source = body.base64;
  assert(
    typeof source === 'string' &&
      source.length > 20 &&
      source.length <= Math.ceil(MAX_DELIVERY_FILE_BYTES / 3) * 4 &&
      /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(source),
    'INVALID_FILE',
    'File must contain bounded, canonical base64',
    413,
  );
  const bytes = Buffer.from(source, 'base64');
  assert(
    bytes.length > 16 &&
      bytes.length <= MAX_DELIVERY_FILE_BYTES &&
      bytes.toString('base64') === source &&
      bytes.subarray(0, 5).toString('ascii') === '%PDF-' &&
      bytes.subarray(-1024).toString('latin1').includes('%%EOF'),
    'INVALID_FILE',
    'The file is not a bounded PDF',
    400,
  );
  return { bytes, filename, sha256: createHash('sha256').update(bytes).digest('hex') };
}

export async function uploadArtifact(
  tx: Transaction,
  principal: Principal,
  projectId: string,
  deliverableId: string,
  input: unknown,
  store: ArtifactStore | undefined,
): Promise<Project> {
  requireRole(principal, 'admin', 'delivery');
  const body = object(input);
  const value = await project(tx, principal, projectId);
  assert(
    value.status !== 'completed',
    'PROJECT_COMPLETED',
    'Cannot upload to a completed project',
    409,
  );
  const deliverable = value.deliverables.find((item) => item.id === deliverableId);
  assert(deliverable, 'NOT_FOUND', 'Deliverable was not found', 404);
  const isRevision = deliverable.status === 'changes_requested';
  assert(
    (deliverable.status === 'pending' && !deliverable.file) || isRevision,
    'DELIVERABLE_STATE',
    'Attach once to a pending revision or replace a file after requested changes',
    409,
  );
  assert(
    body.revision === deliverable.revision,
    'REVISION_CONFLICT',
    'Deliverable revision changed',
    409,
  );
  assert(version(body) === value.version, 'VERSION_CONFLICT', 'Project version changed', 409);
  const data = parsePdfAttachment(body);
  assert(
    !isRevision || !deliverable.file || data.sha256 !== deliverable.file.sha256,
    'UNCHANGED_REVISION',
    'A file-only revision must contain different PDF bytes',
  );
  const file: ArtifactFile = {
    id: newId(),
    filename: data.filename,
    contentType: 'application/pdf',
    byteLength: data.bytes.length,
    sha256: data.sha256,
    revision: deliverable.revision + (isRevision ? 1 : 0),
    uploadedAt: now(),
  };
  if (!store)
    throw new AppError(
      503,
      'ARTIFACT_STORAGE_UNAVAILABLE',
      'Private artifact storage is not configured',
    );
  const key = artifactKey(principal.tenantId, projectId, file.id);
  await store.put(key, data.bytes, file.contentType);
  try {
    return await tx.replace<Project>(
      'projects',
      {
        ...value,
        deliverables: value.deliverables.map((item) =>
          item.id !== deliverableId
            ? item
            : isRevision
              ? nextDeliverableRevision(item, {
                  title: item.title,
                  content: item.content,
                  url: item.url,
                  file,
                })
              : { ...item, file },
        ),
      },
      value.version,
    );
  } catch (error) {
    // Deletion failure is not proof of an accepted artifact: the failed DB transaction remains rejected.
    try {
      await store.delete(key);
    } catch {
      // An immutable orphan can be garbage-collected from the private bucket.
    }
    throw error;
  }
}

/** Resolve ownership and immutable current-revision metadata in a short database transaction. */
export async function authorizeArtifact(
  tx: Transaction,
  principal: Principal,
  projectId: string,
  deliverableId: string,
): Promise<ArtifactFile> {
  const value = await project(tx, principal, projectId);
  const deliverable = value.deliverables.find((item) => item.id === deliverableId);
  assert(deliverable, 'NOT_FOUND', 'Deliverable was not found', 404);
  const file = deliverable.file;
  assert(
    file && file.revision === deliverable.revision,
    'NOT_FOUND',
    'No file on this revision',
    404,
  );
  return { ...file };
}

/** Object storage is accessed only after the tenant's DB transaction/lock is released. */
export async function downloadArtifact(
  file: ArtifactFile,
  tenantId: string,
  projectId: string,
  store: ArtifactStore | undefined,
): Promise<Uint8Array> {
  if (!store)
    throw new AppError(
      503,
      'ARTIFACT_STORAGE_UNAVAILABLE',
      'Private artifact storage is not configured',
    );
  const signal = AbortSignal.timeout(9_000);
  let bytes: Uint8Array;
  try {
    bytes = await store.read(artifactKey(tenantId, projectId, file.id), signal);
  } catch (error) {
    if (signal.aborted)
      throw new AppError(503, 'ARTIFACT_TIMEOUT', 'Private artifact download timed out');
    throw error;
  }
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  if (bytes.length !== file.byteLength || sha256 !== file.sha256)
    throw new AppError(502, 'ARTIFACT_INTEGRITY', 'Stored artifact failed integrity verification');
  return bytes;
}
