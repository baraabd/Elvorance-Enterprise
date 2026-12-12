import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const deviceId = '12345678-1234-1234-1234-123456789012';

// Exercise the real orchestration on every CI OS. Only the external native toolchain
// is substituted; the mandatory macOS lane still runs xcodebuild and verifies xcresult.
async function invoke(app: 'rep' | 'client', fail: boolean) {
  const folder = await mkdtemp(resolve(tmpdir(), 'elvorance-ios-cache-'));
  try {
    const configPath = resolve(folder, 'apps/client-mobile/capacitor.config.json');
    const original = '{"appId":"untouched-fixture"}\n';
    await mkdir(resolve(folder, 'apps/client-mobile'), { recursive: true });
    await writeFile(configPath, original);
    const entry = resolve(
      root,
      app === 'rep'
        ? 'tooling/scripts/rep-native/ios-verification.mts'
        : 'tooling/scripts/client-native/verification.mts',
    );
    const result = await build({
      entryPoints: [entry],
      bundle: true,
      write: false,
      platform: 'node',
      format: 'esm',
      plugins: [
        {
          name: 'native-toolchain-only',
          setup(plugin) {
            plugin.onResolve({ filter: /(?:process|build-proof)\.mts$/ }, (args) => ({
              path: args.path,
              namespace: 'native-fixture',
            }));
            plugin.onLoad({ filter: /.*/, namespace: 'native-fixture' }, (args) => ({
              contents: args.path.endsWith('build-proof.mts')
                ? `export const repositoryRoot = ${JSON.stringify(folder)};`
                : `export function capture(command) {
                   if (command === 'xcodebuild') return 'Xcode 26.6\\nBuild version fixture';
                   if (command === 'xcrun') return JSON.stringify({devices:{
                     'com.apple.CoreSimulator.SimRuntime.iOS-26-0':[
                       {name:'iPhone fixture',udid:${JSON.stringify(deviceId)},isAvailable:true}
                     ]}});
                   throw new Error('Unexpected capture');
                 }
                 export function run(command, args) {
                   if(command !== 'xcodebuild') {
                     if(command !== process.execPath || args[1] !== 'sync' || args[2] !== 'ios')
                       throw new Error('Unexpected native command');
                     return;
                   }
                   console.log('XCODE_ARGS=' + JSON.stringify(args));
                   if(${fail}) throw new Error('fixture xcodebuild exit 74');
                 }`,
              loader: 'js',
            }));
          },
        },
      ],
    });
    const output = result.outputFiles[0];
    assert.ok(output, 'Real entrypoint must build');
    const script = resolve(folder, 'verify.mjs');
    await writeFile(script, output.text);
    const execution = spawnSync(process.execPath, [script, 'ios'], {
      encoding: 'utf8',
      timeout: 15_000,
    });
    assert.equal(execution.error, undefined);
    assert.equal(
      await readFile(configPath, 'utf8'),
      original,
      'Client configuration must be restored',
    );
    const line = execution.stdout.split('\n').find((value) => value.startsWith('XCODE_ARGS='));
    assert.ok(line, 'Verification must invoke xcodebuild, not substitute a success');
    const args: unknown = JSON.parse(line.slice('XCODE_ARGS='.length));
    assert.ok(Array.isArray(args) && args.every((value) => typeof value === 'string'));
    return { status: execution.status, stderr: execution.stderr, args };
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

for (const app of ['rep', 'client'] as const) {
  test(`${app} iOS verification avoids the shared package cache without weakening native tests`, async () => {
    const result = await invoke(app, false);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(
      result.args.filter((value) => value === '-disablePackageRepositoryCache').length,
      1,
    );
    for (const [option, value] of [
      ['-project', `apps/${app}-mobile/ios/App/App.xcodeproj`],
      ['-scheme', 'App'],
      ['-destination', `platform=iOS Simulator,id=${deviceId}`],
      ['-derivedDataPath', `dist/${app}-native/ios-derived`],
      ['-resultBundlePath', `dist/${app}-native/ios-verification.xcresult`],
    ]) {
      assert.equal(result.args[result.args.indexOf(option) + 1], value);
    }
    assert.equal(result.args.at(-1), 'test');
    assert.ok(result.args.includes('CODE_SIGNING_ALLOWED=YES'));
    assert.equal(
      result.args.some((value) => /^-(?:skip|only-testing|test-iterations)/.test(value)),
      false,
    );
  });
  test(`${app} iOS verification still propagates package or test failures`, async () => {
    const result = await invoke(app, true);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /fixture xcodebuild exit 74/);
  });
}
