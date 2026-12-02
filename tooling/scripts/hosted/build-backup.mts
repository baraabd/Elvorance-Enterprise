import { build } from 'esbuild';
await build({
  entryPoints: ['infra/railway/preproduction/backup-entry.mts'],
  outfile: 'dist/retained-backup.mjs',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  external: ['pg-native', 'jsdom'],
  banner: {
    js: 'import {createRequire} from "node:module"; const require=createRequire(import.meta.url);',
  },
});
