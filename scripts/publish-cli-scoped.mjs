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

assert.ok(
  process.argv.length === 2 ||
    (process.argv.length === 3 && (publish || process.argv[2] === '--dry-run')),
  'Usage: npm run publish:scoped [-- --publish|--dry-run]'
);

function npm(args, cwd) {
  const options = { cwd, encoding: 'utf8', stdio: 'inherit' };
  const result = npmPath
    ? spawnSync(process.execPath, [npmPath, ...args], options)
    : spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', args, {
        ...options,
        shell: process.platform === 'win32',
      });
  if (result.error) {
    throw result.error;
  }
  assert.equal(result.status, 0, `npm ${args.join(' ')} failed`);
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
  npm(publish ? ['publish', '--ignore-scripts'] : ['pack', '--ignore-scripts'], temp);
} finally {
  await rm(temp, { recursive: true, force: true });
}
