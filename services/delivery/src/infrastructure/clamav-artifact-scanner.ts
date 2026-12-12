import { createConnection } from 'node:net';
import { AppError, assert } from '@elvorance/service-kit';
import { MAX_DELIVERY_FILE_BYTES } from '../application/artifact-files.ts';

export interface ArtifactScanner {
  assertClean(bytes: Uint8Array, signal?: AbortSignal): Promise<void>;
}

export interface ClamAvOptions {
  host: string;
  port: number;
  timeoutMs: number;
}

const MAX_REPLY_BYTES = 4096;
const MAX_IN_FLIGHT = 4;
const unavailable = () =>
  new AppError(503, 'ARTIFACT_SCAN_UNAVAILABLE', 'Private file scanning is unavailable');
const timedOut = () =>
  new AppError(503, 'ARTIFACT_SCAN_TIMEOUT', 'Private file scanning did not finish in time');

/** clamd TCP is unauthenticated: permit only loopback or the pinned private PaaS namespace. */
export function createClamAvScanner(options: ClamAvOptions): ArtifactScanner {
  assert(
    options.host === '127.0.0.1' ||
      options.host === '::1' ||
      /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.railway\.internal$/.test(options.host),
    'CONFIGURATION',
    'The scanner must use loopback or a private Railway service hostname',
    500,
  );
  assert(
    Number.isSafeInteger(options.port) &&
      options.port > 0 &&
      options.port <= 65535 &&
      Number.isSafeInteger(options.timeoutMs) &&
      options.timeoutMs >= 100 &&
      options.timeoutMs <= 5000,
    'CONFIGURATION',
    'Scanner port and total deadline must be valid and bounded',
    500,
  );
  // Capture configuration; later caller mutation cannot redirect confidential file bytes.
  const { host, port, timeoutMs } = options;
  let inFlight = 0;
  return {
    async assertClean(bytes, signal) {
      assert(
        bytes.length > 0 && bytes.length <= MAX_DELIVERY_FILE_BYTES,
        'INVALID_FILE',
        'File exceeds the private scanning bound',
        413,
      );
      if (signal?.aborted) throw timedOut();
      if (inFlight >= MAX_IN_FLIGHT) throw unavailable();
      const payload = frameStream(bytes);
      inFlight++;
      try {
        await new Promise<void>((resolve, reject) => {
          const socket = createConnection({ host, port });
          let done = false;
          let length = 0;
          const chunks: Buffer[] = [];
          const finish = (error?: AppError) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            signal?.removeEventListener('abort', abort);
            socket.destroy();
            if (error) reject(error);
            else resolve();
          };
          const abort = () => finish(timedOut());
          // A total deadline, not an idle timeout that a slow peer can keep extending.
          const timer = setTimeout(abort, timeoutMs);
          signal?.addEventListener('abort', abort, { once: true });
          socket.once('connect', () => {
            if (!done) socket.write(payload);
          });
          socket.on('data', (chunk: Buffer) => {
            length += chunk.length;
            if (length > MAX_REPLY_BYTES) return finish(unavailable());
            chunks.push(chunk);
          });
          socket.once('error', () => finish(unavailable()));
          socket.once('end', () => {
            const reply = Buffer.concat(chunks).toString('utf8');
            // Wait for EOF and accept exactly one complete reply. Never accept a clean
            // prefix followed by an error, a second verdict, or a truncated record.
            if (reply === 'stream: OK\0') return finish();
            if (/^stream: [\x20-\x7e]+ FOUND\0$/.test(reply))
              return finish(
                new AppError(
                  422,
                  'ARTIFACT_MALWARE_DETECTED',
                  'The file was rejected by the private scanner',
                ),
              );
            finish(unavailable());
          });
          socket.once('close', () => {
            if (!done) finish(unavailable());
          });
          // Cover an abort occurring between the initial check and listener registration.
          if (signal?.aborted) abort();
        });
      } finally {
        inFlight--;
      }
    },
  };
}

function frameStream(bytes: Uint8Array): Buffer {
  const chunks = [Buffer.from('zINSTREAM\0', 'ascii')];
  for (let offset = 0; offset < bytes.length; offset += 64 * 1024) {
    const chunk = Buffer.from(bytes.subarray(offset, Math.min(offset + 64 * 1024, bytes.length)));
    const header = Buffer.alloc(4);
    header.writeUInt32BE(chunk.length);
    chunks.push(header, chunk);
  }
  chunks.push(Buffer.alloc(4));
  return Buffer.concat(chunks);
}

/** There is no production scan-disable mode for a configured private S3 store. */
export function scannerFromEnv(env: NodeJS.ProcessEnv): ArtifactScanner {
  const host = env.DELIVERY_ARTIFACT_SCAN_HOST ?? '';
  const rawPort = env.DELIVERY_ARTIFACT_SCAN_PORT ?? '3310';
  const rawTimeout = env.DELIVERY_ARTIFACT_SCAN_TIMEOUT_MS ?? '3000';
  assert(
    /^\d{1,5}$/.test(rawPort) && /^\d{3,4}$/.test(rawTimeout),
    'CONFIGURATION',
    'Scanner numeric configuration must be explicit decimal values',
    500,
  );
  return createClamAvScanner({ host, port: Number(rawPort), timeoutMs: Number(rawTimeout) });
}
