import { randomUUID } from 'node:crypto';
import type { Entity } from '@elvorance/contracts';
import type { Repository, Transaction } from '@elvorance/service-kit';
import type { VerificationToken } from '../../modules/iam/authentication/types.ts';
import type { OtpDeliveryInput, MailPort, MailTicket } from './otp-delivery.service.ts';
import type { EmailAuthTransport } from './email-auth.transport.ts';
import type { WhatsAppAuthAdapter } from './whatsapp-auth.adapter.ts';
import { SecretBox } from './secret-box.ts';
export interface DeliveryJob extends Entity {
  challengeId: string;
  generation: number;
  sealed: string | null;
  expiresAt: number;
  status: 'pending' | 'leased' | 'sent' | 'expired' | 'failed';
  attempts: number;
  nextAttemptAt: number;
  lease: string | null;
  leaseUntil: number;
}
const MAX_ATTEMPTS = 3;
const LEASE_MS = 30_000;
export class OtpDispatcher implements MailPort {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private work: Promise<void> | undefined;
  private stopping = false;
  private readonly cursors = new Map<string, string | null>();
  constructor(
    private readonly repository: Repository,
    private readonly box: SecretBox,
    private readonly email: EmailAuthTransport,
    private readonly whatsapp: WhatsAppAuthAdapter,
    private readonly tenants: readonly string[],
    private readonly now: () => number = Date.now,
  ) {}
  async enqueue(input: OtpDeliveryInput, tx: Transaction): Promise<MailTicket> {
    const id = randomUUID();
    if (input.expiresAt <= this.now() || input.expiresAt > this.now() + 5 * 60_000 + 1000)
      throw new Error('Delivery expiration is outside the OTP lifetime.');
    await tx.insert<DeliveryJob>('auth_delivery_jobs', {
      id,
      challengeId: input.challengeId,
      generation: input.generation,
      sealed: this.box.seal(input, this.context(tx.tenantId, id)),
      expiresAt: input.expiresAt,
      status: 'pending',
      attempts: 0,
      nextAttemptAt: this.now(),
      lease: null,
      leaseUntil: 0,
    });
    return { id, tenantId: tx.tenantId };
  }
  private context(tenantId: string, id: string): string {
    return `elvorance:otp-delivery:v1:${tenantId}:${id}`;
  }
  async dispatch(ticket: MailTicket): Promise<void> {
    const claimed = await this.repository.transaction(ticket.tenantId, async (tx) => {
      const job = await tx.get<DeliveryJob>('auth_delivery_jobs', ticket.id);
      if (
        !job ||
        !['pending', 'leased'].includes(job.status) ||
        job.nextAttemptAt > this.now() ||
        job.leaseUntil > this.now()
      )
        return null;
      const token = await tx.get<VerificationToken>('auth_verification_tokens', job.challengeId);
      if (
        !token ||
        token.consumedAt !== null ||
        token.resends !== job.generation ||
        token.expiresAt <= this.now() ||
        job.expiresAt <= this.now()
      ) {
        await tx.replace(
          'auth_delivery_jobs',
          { ...job, sealed: null, status: 'expired', lease: null },
          job.version,
        );
        return null;
      }
      if (!job.sealed || job.attempts >= MAX_ATTEMPTS) {
        await tx.replace(
          'auth_delivery_jobs',
          { ...job, sealed: null, status: 'failed', lease: null },
          job.version,
        );
        return null;
      }
      return tx.replace<DeliveryJob>(
        'auth_delivery_jobs',
        {
          ...job,
          status: 'leased',
          attempts: job.attempts + 1,
          lease: randomUUID(),
          leaseUntil: this.now() + LEASE_MS,
        },
        job.version,
      );
    });
    if (!claimed) return;
    let sent = false;
    try {
      if (!claimed.sealed) throw new Error('Missing encrypted delivery payload.');
      const raw = this.box.open(
        claimed.sealed,
        this.context(ticket.tenantId, ticket.id),
      ) as OtpDeliveryInput;
      if (
        raw.challengeId !== claimed.challengeId ||
        raw.generation !== claimed.generation ||
        raw.expiresAt !== claimed.expiresAt ||
        raw.expiresAt <= this.now()
      )
        throw new Error('Invalid delivery binding.');
      if (raw.channel === 'email') await this.email.sendCode(raw.destination, raw.rawCode);
      else if (raw.channel === 'whatsapp')
        await this.whatsapp.sendCode(raw.destination, raw.rawCode);
      else throw new Error('Unsupported delivery channel.');
      sent = true;
    } catch {
      // Do not log or persist an exception: SMTP/WhatsApp errors may contain credentials or recipients.
    }
    await this.repository.transaction(ticket.tenantId, async (tx) => {
      const job = await tx.get<DeliveryJob>('auth_delivery_jobs', ticket.id);
      if (!job || job.lease !== claimed.lease || job.status !== 'leased') return;
      const nextAttemptAt = this.now() + Math.min(60_000, 10_000 * 3 ** (job.attempts - 1));
      const terminal = sent || job.attempts >= MAX_ATTEMPTS || nextAttemptAt >= job.expiresAt;
      await tx.replace(
        'auth_delivery_jobs',
        {
          ...job,
          status: sent ? 'sent' : terminal ? 'failed' : 'pending',
          sealed: terminal ? null : job.sealed,
          lease: null,
          leaseUntil: 0,
          nextAttemptAt,
        },
        job.version,
      );
      if (!sent && terminal)
        await tx.insert('auth_audit_log', {
          action: 'otp_delivery_failed',
          resourceId: job.id,
          attempts: job.attempts,
        });
    });
  }
  /** Cursor scanning prevents future retries from starving newly queued challenges. */
  async tick(): Promise<void> {
    for (const tenantId of this.tenants) {
      const page = await this.repository.transaction(tenantId, (tx) =>
        tx.page<DeliveryJob>('auth_delivery_jobs', {
          limit: 100,
          after: this.cursors.get(tenantId) ?? null,
          scopes: [{ equals: { status: 'pending' } }, { equals: { status: 'leased' } }],
        }),
      );
      this.cursors.set(tenantId, page.nextCursor);
      const eligible = page.items.filter(
        (row) => row.nextAttemptAt <= this.now() && row.leaseUntil <= this.now(),
      );
      for (let index = 0; index < eligible.length; index += 4)
        await Promise.all(
          eligible.slice(index, index + 4).map((job) => this.dispatch({ id: job.id, tenantId })),
        );
    }
  }
  start(): void {
    if (this.timer || this.work) return;
    this.stopping = false;
    const run = () => {
      this.timer = undefined;
      if (this.stopping) return;
      this.work = this.tick()
        .catch(() => undefined)
        .finally(() => {
          this.work = undefined;
          if (!this.stopping) {
            this.timer = setTimeout(run, 1000);
            this.timer.unref();
          }
        });
    };
    this.timer = setTimeout(run, 0);
    this.timer.unref();
  }
  async close(): Promise<void> {
    this.stopping = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    await this.work;
    this.email.close?.();
  }
}
