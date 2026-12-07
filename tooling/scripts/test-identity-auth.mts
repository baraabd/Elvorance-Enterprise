import { mkdir, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { build } from 'esbuild';
const root = fileURLToPath(new URL('../../', import.meta.url));
const out = resolve(root, 'dist/identity-auth-tests');
await mkdir(out, { recursive: true });
const backend = (await readdir(resolve(root, 'tests/backend/identity-auth')))
  .filter((name) => name.endsWith('.test.ts'))
  .sort();
const inputs = [
  ...backend.map((name) => `tests/backend/identity-auth/${name}`),
  'tests/ux/identity-pages.test.cts',
];
const runnable: string[] = [];
for (const input of inputs) {
  const commonjs = input.endsWith('.cts');
  const output = resolve(
    out,
    input
      .split('/')
      .at(-1)!
      .replace(/\.(?:cts|ts)$/u, commonjs ? '.cjs' : '.mjs'),
  );
  await build({
    entryPoints: [resolve(root, input)],
    outfile: output,
    bundle: true,
    platform: 'node',
    format: commonjs ? 'cjs' : 'esm',
    target: 'node24',
    external: ['pg-native', 'argon2', 'nodemailer', 'jsdom'],
    banner: commonjs
      ? {}
      : {
          js: "import {createRequire as __authCreateRequire} from 'node:module'; const require=__authCreateRequire(import.meta.url);",
        },
  });
  runnable.push(output);
}
// Check the browser boundary independently from the existing OIDC application entry points.
await build({
  entryPoints: [
    resolve(root, 'packages/ui/src/auth/index.ts'),
    resolve(root, 'packages/ui/src/auth/authentication.css'),
  ],
  outdir: resolve(out, 'browser'),
  bundle: true,
  platform: 'browser',
  format: 'esm',
  target: ['es2022'],
});
const result = spawnSync(process.execPath, ['--test', '--test-reporter=tap', ...runnable], {
  cwd: root,
  stdio: 'inherit',
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
