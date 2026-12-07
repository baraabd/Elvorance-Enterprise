import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';

export async function waitUntilMonotonicDeadline(
  deadline: number,
  now: () => number = () => performance.now(),
  sleep: (milliseconds: number) => Promise<void> = delay,
): Promise<void> {
  if (!Number.isFinite(deadline) || deadline < 0) throw new Error('Invalid monotonic deadline.');
  // Timers can wake early; acceptance uses the measured clock, never a rounded duration.
  for (let remaining = deadline - now(); remaining > 0; remaining = deadline - now()) {
    await sleep(Math.max(1, Math.ceil(remaining)));
  }
}
