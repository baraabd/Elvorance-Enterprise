import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

for (const override of [
  { CI: '', ELVORANCE_DISPOSABLE_SCANNER: 'true' },
  { CI: 'true', ELVORANCE_DISPOSABLE_SCANNER: '' },
  { CI: 'true', ELVORANCE_DISPOSABLE_SCANNER: 'true', RAILWAY_PROJECT_ID: 'not-disposable' },
  { CI: 'true', ELVORANCE_DISPOSABLE_SCANNER: 'true', VERCEL: '1' },
]) {
  test(`real scanner acceptance refuses undeclared or hosted execution: ${JSON.stringify(override)}`, () => {
    const result = spawnSync(process.execPath, ['tooling/scripts/test-delivery-scanner.mts'], {
      env: { ...process.env, RAILWAY_PROJECT_ID: '', VERCEL: '', ...override },
      encoding: 'utf8',
      timeout: 10000,
    });
    assert.equal(result.error, undefined);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /explicitly disposable Linux CI environment/);
    assert.doesNotMatch(result.stdout, /real ClamAV daemon exercises/);
  });
}
