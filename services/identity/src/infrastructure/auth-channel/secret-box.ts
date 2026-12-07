import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
/** AES-GCM protects short-lived authentication delivery records at rest, with domain-bound associated data. */
export class SecretBox {
  private readonly key: Buffer;
  constructor(encodedKey: string) {
    this.key = Buffer.from(encodedKey, 'base64');
    if (this.key.length !== 32 || this.key.toString('base64') !== encodedKey)
      throw new Error(
        'Authentication encryption key must be canonical base64 for 32 random bytes.',
      );
  }
  seal(value: unknown, context: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    cipher.setAAD(Buffer.from(context));
    const data = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
    return `v1.${iv.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}.${data.toString('base64url')}`;
  }
  open(value: string, context: string): unknown {
    const [version, nonce, tag, data, extra] = value.split('.');
    if (version !== 'v1' || !nonce || !tag || !data || extra !== undefined)
      throw new Error('Invalid sealed authentication record.');
    const iv = Buffer.from(nonce, 'base64url');
    const authTag = Buffer.from(tag, 'base64url');
    if (iv.length !== 12 || authTag.length !== 16)
      throw new Error('Invalid sealed authentication record.');
    const decipher = createDecipheriv('aes-256-gcm', this.key, iv);
    decipher.setAAD(Buffer.from(context));
    decipher.setAuthTag(authTag);
    return JSON.parse(
      Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString(
        'utf8',
      ),
    ) as unknown;
  }
}
