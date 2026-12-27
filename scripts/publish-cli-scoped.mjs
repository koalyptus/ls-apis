import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFile, cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { buildCliReadme } from './package-readme.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cli = join(root, 'packages', 'cli');
const npmPath = process.env.npm_execpath;
const publish = process.argv[2] === '--publish';
const publishDryRun = process.argv[2] === '--publish-dry-run';
// npm run can consume --dry-run globally; nested commands must still create artifacts.
delete process.env.npm_config_dry_run;

assert.ok(
  process.argv.length === 2 ||
    (process.argv.length === 3 && (publish || publishDryRun || process.argv[2] === '--dry-run')),
  'Usage: npm run publish:scoped [-- --dry-run]; node scripts/publish-cli-scoped.mjs [--publish|--publish-dry-run]'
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
  assert.equal(result.status, 0, `npm ${args.join(' ')} failed:\n${result.stderr ?? ''}`);
  return result.stdout ?? '';
}

const manifest = JSON.parse(await readFile(join(cli, 'package.json'), 'utf8'));
assert.equal(manifest.name, 'ls-apis');
const temp = await realpath(await mkdtemp(join(tmpdir(), 'ls-apis-scoped-')));
try {
  npm(['run', 'build', '--workspace=packages/cli'], root);
  const scoped = { ...manifest, name: '@ls-apis/cli' };
  delete scoped.scripts.prepack;
  delete scoped.scripts.postpack;
  await writeFile(join(temp, 'package.json'), `${JSON.stringify(scoped, null, 2)}\n`);
  await writeFile(
    join(temp, 'README.md'),
    buildCliReadme(await readFile(join(root, 'README.md'), 'utf8'))
  );
  await mkdir(join(temp, 'dist'));
  await copyFile(join(cli, 'dist', 'index.js'), join(temp, 'dist', 'index.js'));
  await cp(join(cli, 'data'), join(temp, 'data'), { recursive: true });
  const packDir = join(temp, 'packs');
  await mkdir(packDir);
  const output = JSON.parse(
    npm(['pack', '--ignore-scripts', '--json', '--pack-destination', packDir], temp, true)
  );
  const pack = Array.isArray(output) ? output[0] : (output[scoped.name] ?? output);
  const paths = new Set(pack.files.map((file) => file.path));
  for (const path of ['package.json', 'dist/index.js', 'data/apis.json', 'README.md']) {
    assert.ok(paths.has(path), `scoped package is missing ${path}`);
  }

  const consumer = join(temp, 'consumer');
  await mkdir(consumer);
  await writeFile(join(consumer, 'package.json'), '{"private":true}\n');
  npm(
    [
      'install',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      '--package-lock=false',
      join(packDir, pack.filename),
    ],
    consumer
  );
  const installed = join(consumer, 'node_modules', '@ls-apis', 'cli');
  const installedManifest = JSON.parse(await readFile(join(installed, 'package.json'), 'utf8'));
  assert.equal(installedManifest.name, scoped.name);
  assert.equal(installedManifest.version, scoped.version);
  assert.equal(installedManifest.bin['ls-apis'], 'dist/index.js');
  assert.match(
    npm(['exec', '--offline', '--', 'ls-apis', '--help'], consumer, true),
    /Search query/
  );
  const results = JSON.parse(
    npm(
      ['exec', '--offline', '--', 'ls-apis', '-q', 'weather', '-l', '1', '-o', 'json'],
      consumer,
      true
    )
  );
  assert.equal(results.length, 1, 'scoped package must return data');
  assert.ok(results[0].name && results[0].link);

  if (publish || publishDryRun) {
    npm(['publish', '--ignore-scripts', ...(publishDryRun ? ['--dry-run'] : [])], temp);
  }
} finally {
  await rm(temp, { recursive: true, force: true });
}
