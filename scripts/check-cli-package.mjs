import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import console from 'node:console';
import { lstat, mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import process from 'node:process';
import { setTimeout } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const npmPath = process.env.npm_execpath;
const published = process.argv[2] === '--published';

assert.ok(
  process.argv.length === 2 || (process.argv.length === 3 && published),
  'Usage: npm run check:package [-- --published]'
);

function npm(args, cwd, capture = false) {
  const options = { cwd, encoding: 'utf8', stdio: capture ? 'pipe' : 'inherit' };
  const result = npmPath
    ? spawnSync(process.execPath, [npmPath, ...args], options)
    : spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', args, {
        ...options,
        shell: process.platform === 'win32',
      });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(`npm ${args.join(' ')} failed (${result.status}):\n${result.stderr ?? ''}`);
  }
  return result.stdout ?? '';
}

function assertRuntimeDependencies(manifest) {
  assert.ok(manifest.dependencies?.chalk, 'chalk must remain a runtime dependency');
  assert.ok(manifest.dependencies?.yargs, 'yargs must remain a runtime dependency');
  assert.ok(!manifest.dependencies?.['@ls-apis/shared'], 'shared must not be a runtime dependency');
  assert.ok(
    !manifest.optionalDependencies?.['@ls-apis/shared'],
    'shared must not be optional at runtime'
  );
  assert.ok(
    !manifest.peerDependencies?.['@ls-apis/shared'],
    'shared must not be a peer dependency'
  );
  const bundled = manifest.bundledDependencies ?? manifest.bundleDependencies;
  assert.ok(!bundled?.includes('@ls-apis/shared'), 'shared must be bundled in the entrypoint');
}

function node(args, cwd) {
  const result = spawnSync(process.execPath, args, { cwd, encoding: 'utf8' });
  if (result.error) {
    throw result.error;
  }
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

function smoke(command, cwd) {
  const help = command(['--help'], cwd);
  assert.match(help, /Search query/);
  const results = JSON.parse(command(['-q', 'weather', '-l', '1', '-o', 'json'], cwd));
  assert.equal(results.length, 1, 'weather search must return data');
  assert.ok(results[0].name && results[0].link && Array.isArray(results[0].categories));
}

// npm publish can take a few minutes to replicate the new version to the
// registry endpoint clients read. Poll well past that instead of giving up
// after a few seconds, which is what made the published smoke test fail on
// the weekly release even though the package was live.
const REGISTRY_POLL_ATTEMPTS = 20;
const REGISTRY_POLL_INTERVAL_MS = 15_000;

async function waitForRegistry(name, version) {
  const started = Date.now();
  let lastError;
  for (let attempt = 1; attempt <= REGISTRY_POLL_ATTEMPTS; attempt++) {
    try {
      const result = npm(['view', `${name}@${version}`, 'version', '--prefer-online'], root, true);
      assert.equal(result.trim(), version);
      if (attempt > 1) {
        console.log(
          `Registry exposed ${name}@${version} on attempt ${attempt} after ${Date.now() - started}ms.`
        );
      }
      return;
    } catch (error) {
      lastError = error;
      if (attempt === REGISTRY_POLL_ATTEMPTS) break;
      await setTimeout(REGISTRY_POLL_INTERVAL_MS);
    }
  }
  throw new Error(
    `Registry did not expose ${name}@${version} after ${REGISTRY_POLL_ATTEMPTS} attempts ` +
      `(${((Date.now() - started) / 1000).toFixed(0)}s): ${lastError?.message ?? lastError}`
  );
}

const temp = await realpath(await mkdtemp(join(tmpdir(), 'ls-apis-package-')));
try {
  const cli = JSON.parse(await readFile(join(root, 'packages', 'cli', 'package.json'), 'utf8'));
  const shared = JSON.parse(
    await readFile(join(root, 'packages', 'shared', 'package.json'), 'utf8')
  );
  assert.equal(cli.name, 'ls-apis', 'CLI must publish under the short npm name');
  assert.equal(cli.bin['ls-apis'], 'dist/index.js');
  assert.equal(shared.private, true, '@ls-apis/shared must remain private');
  assertRuntimeDependencies(cli);

  const consumer = join(temp, 'consumer');
  await mkdir(consumer);
  let installTarget;
  if (published) {
    await waitForRegistry(cli.name, cli.version);
    installTarget = `${cli.name}@${cli.version}`;
  } else {
    const output = JSON.parse(
      npm(['pack', '--workspace=packages/cli', '--pack-destination', temp, '--json'], root, true)
    );
    const pack = Array.isArray(output) ? output[0] : (output[cli.name] ?? output);
    const paths = new Set(pack.files.map((file) => file.path));
    assert.ok(paths.has('dist/index.js'), 'CLI entrypoint is missing');
    assert.ok(paths.has('data/apis.json'), 'CLI data is missing');
    installTarget = join(temp, pack.filename);
  }

  npm(
    [
      'install',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      '--package-lock=false',
      installTarget,
    ],
    consumer
  );
  const installedCli = join(consumer, 'node_modules', cli.name);
  assert.equal(
    (await lstat(installedCli)).isSymbolicLink(),
    false,
    'CLI must not be a workspace link'
  );
  assert.equal(await realpath(installedCli), installedCli);
  const installedManifest = JSON.parse(await readFile(join(installedCli, 'package.json'), 'utf8'));
  assert.equal(installedManifest.version, cli.version);
  assertRuntimeDependencies(installedManifest);
  const bundle = await readFile(join(installedCli, 'dist', 'index.js'), 'utf8');
  assert.match(bundle, /\bfrom ["']chalk["']/, 'chalk must stay external');
  assert.match(bundle, /\bfrom ["']yargs["']/, 'yargs must stay external');
  assert.match(bundle, /\bfrom ["']yargs\/helpers["']/, 'yargs subpaths must stay external');
  assert.doesNotMatch(
    bundle,
    /(?:\bfrom\s*|\bimport\s*(?:\(\s*)?|\brequire\s*\(\s*)["']@ls-apis\/shared(?:\/[^"']*)?["']/,
    'shared must be bundled, not imported at runtime'
  );
  smoke((args, cwd) => node([join(installedCli, 'dist', 'index.js'), ...args], cwd), consumer);

  const npxDir = join(temp, 'npx');
  await mkdir(npxDir);
  const npxArgs = published
    ? ['exec', '--yes', '--', 'ls-apis']
    : ['exec', '--yes', `--package=${installTarget}`, '--', 'ls-apis'];
  smoke((args, cwd) => npm([...npxArgs, ...args], cwd, true), npxDir);
  if (published) {
    const scopedName = '@ls-apis/cli';
    await waitForRegistry(scopedName, cli.version);
    const scopedConsumer = join(temp, 'scoped');
    await mkdir(scopedConsumer);
    npm(
      [
        'install',
        '--ignore-scripts',
        '--no-audit',
        '--no-fund',
        '--package-lock=false',
        `${scopedName}@${cli.version}`,
      ],
      scopedConsumer
    );
    const scopedCli = join(scopedConsumer, 'node_modules', '@ls-apis', 'cli');
    const scopedManifest = JSON.parse(await readFile(join(scopedCli, 'package.json'), 'utf8'));
    assert.equal(scopedManifest.name, scopedName);
    assert.equal(scopedManifest.version, cli.version);
    assertRuntimeDependencies(scopedManifest);
    smoke((args, cwd) => node([join(scopedCli, 'dist', 'index.js'), ...args], cwd), scopedConsumer);
    console.log(`Verified ${scopedName}@${cli.version} from npm.`);
  }
  console.log(
    `Verified ${cli.name}@${cli.version}${published ? ' from npm' : ' from its tarball'}.`
  );
} finally {
  await rm(temp, { recursive: true, force: true });
}
