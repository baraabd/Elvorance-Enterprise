import { createHmac } from 'node:crypto';
import type { Entity } from '@elvorance/contracts';
import { AppError, type Repository, type Transaction } from '@elvorance/service-kit';
interface Budget extends Entity {
  count: number;
  resetsAt: number;
}
export class LoginAttemptService {
  constructor(
    private readonly repository: Repository,
    private readonly secret: string,
    private readonly now: () => number = Date.now,
  ) {
    if (Buffer.byteLength(secret) < 32)
      throw new Error('Rate-limit secret must contain at least 32 bytes.');
  }
  digest(value: string): string {
    return createHmac('sha256', this.secret).update(value).digest('hex');
  }
  /** Persisted admission is shared across replicas. Rejection is committed before it is thrown. */
  async admit(
    tenantId: string,
    address: string,
    recipient: string,
    operation: string,
  ): Promise<void> {
    const result = await this.repository.transaction(tenantId, async (tx) => {
      const limits = [
        { key: `ip:${address}`, max: 30, period: 60_000 },
        {
          key: `contact:${operation}:${recipient}`,
          max: operation === 'verify' ? 15 : 5,
          period: 15 * 60_000,
        },
        { key: 'tenant', max: 300, period: 60_000 },
      ];
      let allowed = true;
      for (const limit of limits)
        allowed = (await this.take(tx, limit.key, limit.max, limit.period)) && allowed;
      return allowed;
    });
    if (!result)
      throw new AppError(429, 'RATE_LIMITED', 'Too many authentication attempts. Try again later.');
  }
  private async take(tx: Transaction, key: string, max: number, period: number): Promise<boolean> {
    const id = this.digest(key);
    const now = this.now();
    const old = await tx.get<Budget>('auth_rate_limits', id);
    const active = old && old.resetsAt > now;
    const count = active ? Math.min(old.count + 1, max + 1) : 1;
    const resetsAt = active ? old.resetsAt : now + period;
    if (old) await tx.replace('auth_rate_limits', { ...old, count, resetsAt }, old.version);
    else await tx.insert('auth_rate_limits', { id, count, resetsAt });
    return count <= max;
  }
}
