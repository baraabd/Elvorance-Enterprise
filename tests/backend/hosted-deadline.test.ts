import test from 'node:test';
import assert from 'node:assert/strict';
import { waitUntilMonotonicDeadline } from '../../infra/railway/staging/deadline.mts';

test('fractional timer truncation cannot finish the declared soak early', async () => {
  let time = 419998.25;
  const waits: number[] = [];
  await waitUntilMonotonicDeadline(
    420000,
    () => time,
    async (ms) => {
      waits.push(ms);
      time += Math.max(1, Math.trunc(ms));
    },
  );
  assert.ok(time >= 420000);
  assert.ok(waits.every((value) => Number.isInteger(value) && value >= 1));
});
test('an early timer wake is rechecked against the monotonic deadline', async () => {
  let time = 99.75;
  let wakes = 0;
  await waitUntilMonotonicDeadline(
    100,
    () => time,
    async () => {
      time += ++wakes === 1 ? 0.1 : 0.2;
    },
  );
  assert.equal(wakes, 2);
  assert.ok(time >= 100);
});
test('an elapsed deadline neither sleeps nor invents extra elapsed time', async () => {
  const time = 420000.5;
  await waitUntilMonotonicDeadline(
    420000,
    () => time,
    async () => {
      assert.fail('A past deadline must not sleep.');
    },
  );
  assert.equal(time, 420000.5);
});
test('an exact deadline needs no artificial extra delay', async () => {
  await waitUntilMonotonicDeadline(
    420000,
    () => 420000,
    async () => {
      assert.fail('An exact deadline must not sleep.');
    },
  );
});
test('invalid deadlines fail before invoking the timer', async () => {
  for (const deadline of [NaN, Infinity, -1]) {
    await assert.rejects(
      waitUntilMonotonicDeadline(
        deadline,
        () => 0,
        async () => {
          assert.fail('Invalid input must not schedule work.');
        },
      ),
      /Invalid monotonic deadline/,
    );
  }
});
test('timer failures remain failures rather than accepted duration', async () => {
  await assert.rejects(
    waitUntilMonotonicDeadline(
      1,
      () => 0,
      async () => {
        throw new Error('timer unavailable');
      },
    ),
    /timer unavailable/,
  );
});
