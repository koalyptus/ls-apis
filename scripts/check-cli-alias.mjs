import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import console from 'node:console';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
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
  'Usage: npm run check:alias [-- --published]'
);

function npm(args, cwd) {
  const options = { cwd, encoding: 'utf8' };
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

async function waitForRegistry(name, version) {
  for (let attempt = 1; attempt <= 10; attempt++) {
    try {
      const result = npm(['view', `${name}@${version}`, 'version', '--prefer-online'], root);
      assert.equal(result.trim(), version);
      return;
    } catch (error) {
      if (attempt === 10) {
        throw error;
      }
      await setTimeout(5000);
    }
  }
}

function smoke(command, cwd) {
  assert.match(command(['--help'], cwd), /Search query/);
  const results = JSON.parse(command(['-q', 'weather', '-l', '1', '-o', 'json'], cwd));
  assert.equal(results.length, 1, 'weather search must return data');
  assert.ok(results[0].name && results[0].link && Array.isArray(results[0].categories));
}

const temp = await realpath(await mkdtemp(join(tmpdir(), 'ls-apis-alias-')));
try {
  const alias = JSON.parse(
    await readFile(join(root, 'packages', 'cli-alias', 'package.json'), 'utf8')
  );
  const cli = JSON.parse(await readFile(join(root, 'packages', 'cli', 'package.json'), 'utf8'));
  assert.equal(alias.name, 'ls-apis');
  assert.equal(alias.bin['ls-apis'], 'index.js');
  const [major, minor, patch] = cli.version.split('.').map(Number);
  assert.ok(
    [cli.version, `${major}.${minor}.${patch + 1}`].includes(alias.dependencies[cli.name]),
    'alias must target the current or next CLI patch release'
  );
  const consumer = join(temp, 'consumer');
  await mkdir(consumer);
  const output = JSON.parse(
    npm(['pack', './packages/cli-alias', '--pack-destination', temp, '--json'], root)
  );
  const pack = Array.isArray(output) ? output[0] : (output[alias.name] ?? output);
  assert.ok(
    pack.files.some((file) => file.path === 'index.js'),
    'alias entrypoint is missing'
  );
  const aliasTarball = join(temp, pack.filename);

  if (published) {
    await waitForRegistry(alias.name, alias.version);
    const npxDir = join(temp, 'npx');
    await mkdir(npxDir);
    smoke((args, cwd) => npm(['exec', '--yes', '--', 'ls-apis', ...args], cwd), npxDir);
  } else {
    const cliOutput = JSON.parse(
      npm(['pack', '--workspace=@ls-apis/cli', '--pack-destination', temp, '--json'], root)
    );
    const cliPack = Array.isArray(cliOutput) ? cliOutput[0] : (cliOutput[cli.name] ?? cliOutput);
    const cliTarball = join(temp, cliPack.filename);
    await writeFile(
      join(consumer, 'package.json'),
      JSON.stringify({
        private: true,
        overrides: { [cli.name]: `file:${cliTarball.replaceAll('\\', '/')}` },
      })
    );
    npm(
      [
        'install',
        '--ignore-scripts',
        '--no-audit',
        '--no-fund',
        '--package-lock=false',
        aliasTarball,
      ],
      consumer
    );
    const installed = join(consumer, 'node_modules', 'ls-apis');
    const installedCli = join(consumer, 'node_modules', '@ls-apis', 'cli');
    assert.equal(await realpath(installed), installed);
    assert.equal(await realpath(installedCli), installedCli);
    const manifest = JSON.parse(await readFile(join(installed, 'package.json'), 'utf8'));
    assert.equal(manifest.dependencies[cli.name], alias.dependencies[cli.name]);
    const cliManifest = JSON.parse(await readFile(join(installedCli, 'package.json'), 'utf8'));
    assert.equal(cliManifest.version, cli.version);
    smoke((args, cwd) => npm(['exec', '--offline', '--', 'ls-apis', ...args], cwd), consumer);
  }
  console.log(
    `Verified ${alias.name}@${alias.version}${published ? ' from npm' : ' from its tarball'}.`
  );
} finally {
  await rm(temp, { recursive: true, force: true });
}
