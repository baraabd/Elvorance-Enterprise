import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { AppError, assert } from '@elvorance/service-kit';
import type { ArtifactStore } from '../application/artifact-files.ts';

export function storeFromEnv(env: NodeJS.ProcessEnv = process.env): ArtifactStore | undefined {
  const required = [
    'DELIVERY_ARTIFACT_BUCKET',
    'DELIVERY_ARTIFACT_REGION',
    'DELIVERY_ARTIFACT_ENDPOINT',
    'DELIVERY_ARTIFACT_ACCESS_KEY_ID',
    'DELIVERY_ARTIFACT_SECRET_ACCESS_KEY',
  ] as const;
  if (required.every((name) => !env[name])) return undefined;
  assert(
    required.every((name) => typeof env[name] === 'string' && (env[name] ?? '').length > 0),
    'CONFIGURATION',
    'Complete private artifact storage configuration is required',
    500,
  );
  const endpoint = new URL(env.DELIVERY_ARTIFACT_ENDPOINT ?? '');
  assert(
    endpoint.protocol === 'https:' &&
      endpoint.username === '' &&
      endpoint.password === '' &&
      endpoint.search === '' &&
      endpoint.hash === '' &&
      endpoint.pathname === '/',
    'CONFIGURATION',
    'Artifact endpoint must be an HTTPS origin',
    500,
  );
  const bucket = env.DELIVERY_ARTIFACT_BUCKET ?? '';
  assert(/^[a-z0-9][a-z0-9.-]{2,62}$/.test(bucket), 'CONFIGURATION', 'Unsafe bucket name', 500);
  const client = new S3Client({
    endpoint: endpoint.origin,
    forcePathStyle: true,
    region: env.DELIVERY_ARTIFACT_REGION ?? '',
    credentials: {
      accessKeyId: env.DELIVERY_ARTIFACT_ACCESS_KEY_ID ?? '',
      secretAccessKey: env.DELIVERY_ARTIFACT_SECRET_ACCESS_KEY ?? '',
    },
    maxAttempts: 2,
  });
  return {
    async put(key, bytes, contentType) {
      await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: key,
          Body: bytes,
          ContentLength: bytes.length,
          ContentType: contentType,
          CacheControl: 'private, no-store',
        }),
      );
    },
    async read(key) {
      try {
        const response = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
        assert(
          response.ContentLength !== undefined && response.ContentLength <= 512 * 1024,
          'ARTIFACT_TOO_LARGE',
          'Stored artifact exceeds the supported bound',
          502,
        );
        const bytes = await response.Body?.transformToByteArray();
        if (!bytes) throw new AppError(502, 'ARTIFACT_MISSING', 'Storage returned no file body');
        return bytes;
      } catch (error) {
        if (
          typeof error === 'object' &&
          error &&
          'name' in error &&
          (error.name === 'NoSuchKey' || error.name === 'NotFound')
        )
          throw new AppError(404, 'NOT_FOUND', 'Artifact was not found');
        throw error;
      }
    },
    async delete(key) {
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
    },
  };
}
