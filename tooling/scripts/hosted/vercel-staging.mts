import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { hostedStyles, hostedStylePaths } from './styles.mts';
import { stagingTarget, ensure } from '../../../infra/railway/staging/target.mts';

type Role = 'admin' | 'client' | 'rep';
const applications = { admin: 'admin-web', client: 'client-mobile', rep: 'rep-mobile' } as const;
export function vercelStagingConfig(env: Readonly<Record<string, string | undefined>>) {
  const role = env.ELVORANCE_WEB_ROLE;
  ensure(
    role === 'admin' || role === 'client' || role === 'rep',
    'Explicit supported web role required.',
  );
  ensure(env.VERCEL_ENV === 'preview', 'Only protected Vercel preview deployments are authorized.');
  const source = env.VERCEL_GIT_COMMIT_SHA ?? '';
  ensure(/^[a-f0-9]{40}$/.test(source), 'Exact Git source SHA required.');
  const host = env.VERCEL_URL ?? '';
  const pattern = new RegExp(
    '^' +
      (role === 'rep' ? 'elvorance-staging(?:-rep)?' : 'elvorance-staging-' + role) +
      '-[a-z0-9]+-baraa-abdullatifs-projects\\.vercel\\.app$',
  );
  ensure(
    pattern.test(host),
    'Unexpected project/team preview origin; callbacks are never wildcarded.',
  );
  const origin = 'https://' + host;
  return {
    role: role as Role,
    source,
    origin,
    publicConfig: {
      dataMode: 'server' as const,
      environment: 'staging' as const,
      apiBaseUrl: stagingTarget.gatewayOrigin,
      auth: {
        environment: 'staging' as const,
        issuer: stagingTarget.identityOrigin + '/realms/elvorance-staging',
        clientId: `elvorance-${role}-web-staging`,
        redirectUri: origin + '/callback',
        scopes: ['openid', 'profile'],
      },
    },
  };
}
export function vercelStagingRoutes() {
  const csp =
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self' " +
    stagingTarget.gatewayOrigin +
    ' ' +
    stagingTarget.identityOrigin +
    "; img-src 'self' data:; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'none'";
  return {
    version: 3,
    routes: [
      {
        src: '/(.*)',
        headers: {
          'cache-control': 'no-store',
          'content-security-policy': csp,
          'x-content-type-options': 'nosniff',
          'x-frame-options': 'DENY',
          'referrer-policy': 'no-referrer',
          'permissions-policy': 'camera=(), microphone=(), geolocation=(self)',
        },
        continue: true,
      },
      { handle: 'filesystem' },
      { src: '^/callback/?$', dest: '/index.html' },
    ],
  };
}
export async function buildVercelStaging(
  env: Readonly<Record<string, string | undefined>>,
  sourceRoot = process.cwd(),
) {
  const config = vercelStagingConfig(env);
  const output = resolve(sourceRoot, '.vercel/output');
  await rm(output, { recursive: true, force: true });
  await mkdir(resolve(output, 'static'), { recursive: true });
  const result = await build({
    absWorkingDir: sourceRoot,
    entryPoints: [`apps/${applications[config.role]}/src/server-main.ts`],
    outfile: resolve(output, 'static/app.js'),
    platform: 'browser',
    target: 'es2022',
    format: 'iife',
    bundle: true,
    minify: true,
    metafile: true,
  });
  const inputs = Object.keys(result.metafile.inputs);
  ensure(
    !inputs.some((path) =>
      /packages\/(demo-data|app-runtime)\/|apps\/[^/]+\/src\/(features\/|app\.ts)/.test(path),
    ),
    'Demo implementation entered the Vercel server-only graph.',
  );
  await writeFile(resolve(output, 'static/styles.css'), await hostedStyles(config.role));
  await writeFile(
    resolve(output, 'static/config.js'),
    'window.ELVORANCE_CONFIG=Object.freeze(' + JSON.stringify(config.publicConfig) + ');\n',
  );
  await writeFile(
    resolve(output, 'static/index.html'),
    '<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>Elvorance — Staging</title><link rel="stylesheet" href="/styles.css"></head><body><div id="app" aria-live="polite"></div><script src="/config.js" defer></script><script src="/app.js" defer></script></body></html>\n',
  );
  const assets: Record<string, string> = {};
  for (const name of ['app.js', 'styles.css', 'config.js', 'index.html'])
    assets[name] = createHash('sha256')
      .update(await readFile(resolve(output, 'static', name)))
      .digest('hex');
  await writeFile(
    resolve(output, 'static/build.json'),
    JSON.stringify(
      {
        schemaVersion: 1,
        source: config.source,
        role: config.role,
        environment: 'staging',
        origin: config.origin,
        demoFallback: false,
        assets,
        inputs,
        styles: hostedStylePaths(config.role),
      },
      null,
      2,
    ),
  );
  await writeFile(resolve(output, 'config.json'), JSON.stringify(vercelStagingRoutes(), null, 2));
  return {
    source: config.source,
    role: config.role,
    origin: config.origin,
    output,
    inputs: inputs.length,
  };
}
