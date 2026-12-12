import { build } from 'esbuild';
import { rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';

if (
  process.platform !== 'linux' ||
  process.env.CI !== 'true' ||
  process.env.ELVORANCE_DISPOSABLE_SCANNER !== 'true' ||
  process.env.RAILWAY_PROJECT_ID ||
  process.env.VERCEL
)
  throw new Error(
    'Real scanner acceptance requires an explicitly disposable Linux CI environment.',
  );
await rm('dist/delivery-scanner/acceptance.json', { force: true });
const output = 'dist/delivery-scanner/real-clamd.mjs';
await build({
  entryPoints: ['tests/runtime/clamav-acceptance.ts'],
  outfile: output,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  external: ['pg-native', 'argon2', 'nodemailer'],
  banner: {
    js: "import { createRequire as __elvoranceCreateRequire } from 'node:module'; const require = __elvoranceCreateRequire(import.meta.url);",
  },
});
const result = spawnSync(process.execPath, ['--test', '--test-reporter=tap', output], {
  stdio: 'inherit',
  timeout: 60000,
});
if (result.error || result.signal || result.status !== 0)
  throw new Error('Real ClamAV acceptance failed; no synthetic or skipped fallback is allowed.');
