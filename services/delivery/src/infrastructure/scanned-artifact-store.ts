import { createHash } from 'node:crypto';
import { AppError, assert } from '@elvorance/service-kit';
import { MAX_DELIVERY_FILE_BYTES, type ArtifactStore } from '../application/artifact-files.ts';
import type { ArtifactScanner } from './clamav-artifact-scanner.ts';

/** Private bytes are neither persisted nor served without a fresh successful scan. */
export function scannedArtifactStore(
  store: ArtifactStore,
  scanner: ArtifactScanner,
): ArtifactStore {
  async function checkedSnapshot(input: Uint8Array, signal?: AbortSignal): Promise<Uint8Array> {
    assert(
      input.length > 0 && input.length <= MAX_DELIVERY_FILE_BYTES,
      'INVALID_FILE',
      'File exceeds the private scanning bound',
      413,
    );
    const bytes = new Uint8Array(input);
    const before = createHash('sha256').update(bytes).digest('hex');
    try {
      await scanner.assertClean(bytes, signal);
    } catch (error) {
      if (
        error instanceof AppError &&
        [
          'ARTIFACT_MALWARE_DETECTED',
          'ARTIFACT_SCAN_UNAVAILABLE',
          'ARTIFACT_SCAN_TIMEOUT',
        ].includes(error.code)
      )
        throw error;
      throw new AppError(503, 'ARTIFACT_SCAN_UNAVAILABLE', 'Private file scanning is unavailable');
    }
    assert(
      before === createHash('sha256').update(bytes).digest('hex'),
      'ARTIFACT_INTEGRITY',
      'The scanned file bytes changed',
      502,
    );
    return bytes;
  }
  return {
    async put(key, bytes, contentType) {
      const snapshot = await checkedSnapshot(bytes);
      await store.put(key, snapshot, contentType);
    },
    async read(key, signal) {
      // This also protects historical files, without trusting a stale cached verdict.
      return checkedSnapshot(await store.read(key, signal), signal);
    },
    delete: (key) => store.delete(key),
  };
}
