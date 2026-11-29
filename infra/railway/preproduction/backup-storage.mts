import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto';
import { ensure, stagingTarget } from '../staging/target.mts';

export const maximumObjectBytes = 64 * 1024 * 1024;
export const backupBucket = 'staging-backups-djcep-toh';
export const backupEndpoint = 'https://t3.storageapi.dev';
const magic = Buffer.from('ELVBACKUP1\n');
export const sha256 = (data: Uint8Array | string): string =>
  createHash('sha256').update(data).digest('hex');

export function encryptionKey(value: string | undefined): Buffer {
  ensure(typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value), 'BACKUP_KEY_INVALID');
  return Buffer.from(value, 'hex');
}

/** AAD binds an encrypted object to its exact environment, database and run. */
export function backupContext(database: string, runId: string): string {
  ensure(
    /^(elvorance_stg_(identity|crm|sales|delivery|billing|tracking|communications)|railway)$/.test(
      database,
    ),
    'BACKUP_DATABASE_REJECTED',
  );
  ensure(/^[a-f0-9]{24}$/.test(runId), 'BACKUP_RUN_REJECTED');
  return JSON.stringify({
    version: 1,
    project: stagingTarget.projectId,
    environment: stagingTarget.environmentId,
    database,
    runId,
  });
}

export function encryptBackup(plaintext: Buffer, key: Buffer, context: string): Buffer {
  ensure(key.length === 32 && plaintext.length <= maximumObjectBytes, 'BACKUP_INPUT_REJECTED');
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce, { authTagLength: 16 });
  cipher.setAAD(Buffer.from(context, 'utf8'));
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([magic, nonce, cipher.getAuthTag(), encrypted]);
}

export function decryptBackup(encrypted: Buffer, key: Buffer, context: string): Buffer {
  ensure(
    key.length === 32 &&
      encrypted.length >= magic.length + 28 &&
      encrypted.length <= maximumObjectBytes + magic.length + 28,
    'BACKUP_ENVELOPE_REJECTED',
  );
  ensure(encrypted.subarray(0, magic.length).equals(magic), 'BACKUP_FORMAT_REJECTED');
  const nonce = encrypted.subarray(magic.length, magic.length + 12);
  const tag = encrypted.subarray(magic.length + 12, magic.length + 28);
  const decipher = createDecipheriv('aes-256-gcm', key, nonce, { authTagLength: 16 });
  decipher.setAAD(Buffer.from(context, 'utf8'));
  decipher.setAuthTag(tag);
  try {
    return Buffer.concat([
      decipher.update(encrypted.subarray(magic.length + 28)),
      decipher.final(),
    ]);
  } catch {
    throw new Error('BACKUP_AUTHENTICATION_FAILED');
  }
}

export interface SigningCredentials {
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
}
/** AWS SigV4, single-chunk signed payload; no redirects, unsigned payloads or query credentials. */
export function signedHeaders(
  method: 'PUT' | 'GET',
  url: URL,
  payload: Uint8Array,
  credentials: SigningCredentials,
  now = new Date(),
  extra: Record<string, string> = {},
): Record<string, string> {
  ensure(
    url.protocol === 'https:' &&
      !url.search &&
      !url.hash &&
      !url.username &&
      !url.password &&
      !url.port,
    'S3_URL_REJECTED',
  );
  ensure(
    /^[A-Za-z0-9_-]{1,128}$/.test(credentials.accessKeyId) &&
      credentials.secretAccessKey.length >= 16 &&
      /^[a-z0-9-]{1,40}$/.test(credentials.region),
    'S3_CREDENTIALS_INVALID',
  );
  ensure(Number.isFinite(now.getTime()), 'S3_DATE_INVALID');
  const stamp = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const date = stamp.slice(0, 8);
  const headers: Record<string, string> = {
    host: url.host,
    'x-amz-content-sha256': sha256(payload),
    'x-amz-date': stamp,
  };
  for (const [name, value] of Object.entries(extra)) {
    ensure(name === 'range' || name === 'content-type', 'S3_HEADER_REJECTED');
    ensure(!/[\r\n]/.test(value), 'S3_HEADER_REJECTED');
    headers[name] = value.trim().replace(/\s+/g, ' ');
  }
  const names = Object.keys(headers).sort();
  const canonical = [
    method,
    url.pathname,
    '',
    names.map((name) => `${name}:${headers[name]}\n`).join(''),
    names.join(';'),
    sha256(payload),
  ].join('\n');
  const scope = `${date}/${credentials.region}/s3/aws4_request`;
  const stringToSign = `AWS4-HMAC-SHA256\n${stamp}\n${scope}\n${sha256(canonical)}`;
  const hmac = (key: string | Buffer, value: string) =>
    createHmac('sha256', key).update(value).digest();
  const signingKey = hmac(
    hmac(hmac(hmac(`AWS4${credentials.secretAccessKey}`, date), credentials.region), 's3'),
    'aws4_request',
  );
  headers.authorization = `AWS4-HMAC-SHA256 Credential=${credentials.accessKeyId}/${scope},SignedHeaders=${names.join(';')},Signature=${hmac(signingKey, stringToSign).toString('hex')}`;
  return headers;
}

export function objectUrl(key: string, env: NodeJS.ProcessEnv = process.env): URL {
  ensure(
    env.BACKUP_ENDPOINT === backupEndpoint &&
      env.BACKUP_BUCKET === backupBucket &&
      env.BACKUP_REGION === 'auto',
    'BACKUP_STORAGE_TARGET_REJECTED',
  );
  ensure(
    /^elvorance\/staging\/[a-f0-9]{24}\/[a-z0-9_-]+\.(dump\.enc|json\.enc)$/.test(key),
    'BACKUP_OBJECT_KEY_REJECTED',
  );
  return new URL(`https://${backupBucket}.t3.storageapi.dev/${key}`);
}

export async function boundedBody(response: Response, limit: number): Promise<Buffer> {
  ensure(response.body && Number.isSafeInteger(limit) && limit > 0, 'BACKUP_RESPONSE_INVALID');
  const declared = response.headers.get('content-length');
  if (declared !== null)
    ensure(/^\d+$/.test(declared) && Number(declared) <= limit, 'BACKUP_RESPONSE_TOO_LARGE');
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.length;
      ensure(size <= limit, 'BACKUP_RESPONSE_TOO_LARGE');
      chunks.push(Buffer.from(part.value));
    }
    if (declared !== null) ensure(size === Number(declared), 'BACKUP_RESPONSE_TRUNCATED');
    return Buffer.concat(chunks);
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export async function storeAndReadBack(
  key: string,
  encrypted: Buffer,
  env: NodeJS.ProcessEnv = process.env,
): Promise<Buffer> {
  const url = objectUrl(key, env);
  const credentials = {
    accessKeyId: env.BACKUP_ACCESS_KEY_ID ?? '',
    secretAccessKey: env.BACKUP_SECRET_ACCESS_KEY ?? '',
    region: env.BACKUP_REGION ?? '',
  };
  ensure(encrypted.length <= maximumObjectBytes + magic.length + 28, 'BACKUP_OBJECT_TOO_LARGE');
  const put = await fetch(url, {
    method: 'PUT',
    headers: signedHeaders('PUT', url, encrypted, credentials),
    body: new Uint8Array(encrypted),
    redirect: 'error',
    signal: AbortSignal.timeout(60000),
  });
  await put.body?.cancel();
  ensure(put.ok, `BACKUP_UPLOAD_HTTP_${put.status}`);
  const get = await fetch(url, {
    method: 'GET',
    headers: signedHeaders('GET', url, new Uint8Array(), credentials),
    redirect: 'error',
    signal: AbortSignal.timeout(60000),
  });
  if (!get.ok) {
    await get.body?.cancel();
    throw new Error(`BACKUP_READBACK_HTTP_${get.status}`);
  }
  const verified = await boundedBody(get, maximumObjectBytes + magic.length + 28);
  ensure(sha256(verified) === sha256(encrypted), 'BACKUP_READBACK_HASH_MISMATCH');
  return verified;
}
