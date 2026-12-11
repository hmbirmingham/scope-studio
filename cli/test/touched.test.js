import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { matchesPath, touchedPaths } from '../src/eval/touched.js';

const execFileAsync = promisify(execFile);
const git = async (cwd, ...args) => (await execFileAsync('git', args, { cwd })).stdout.trim();

async function write(dir, file, text) {
  await mkdir(dirname(join(dir, file)), { recursive: true });
  await writeFile(join(dir, file), text);
}

// Returns a repo with golden/pe_model.py and src/a.txt committed, plus the base SHA.
async function fixture() {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'scope-touched-')));
  await git(dir, 'init', '--quiet');
  await git(dir, 'config', 'user.email', 't@example.com');
  await git(dir, 'config', 'user.name', 't');
  await git(dir, 'config', 'commit.gpgsign', 'false');
  await write(dir, 'golden/pe_model.py', '1');
  await write(dir, 'src/a.txt', '1');
  await git(dir, 'add', '.');
  await git(dir, 'commit', '--quiet', '-m', 'base');
  return { dir, base: await git(dir, 'rev-parse', 'HEAD') };
}

test('a clean tree touches nothing', async () => {
  const { dir, base } = await fixture();
  assert.deepEqual((await touchedPaths(dir, base)).paths, []);
});

test('an uncommitted edit to a tracked file is touched', async () => {
  const { dir, base } = await fixture();
  await write(dir, 'src/a.txt', 'edited');
  assert.deepEqual((await touchedPaths(dir, base)).paths, ['src/a.txt']);
});

test('a new untracked file is touched', async () => {
  const { dir, base } = await fixture();
  await write(dir, 'golden/cheat.py', 'x');
  assert.deepEqual((await touchedPaths(dir, base)).paths, ['golden/cheat.py']);
});

test('a staged-but-uncommitted file is touched', async () => {
  const { dir, base } = await fixture();
  await write(dir, 'src/staged.txt', 'x');
  await git(dir, 'add', 'src/staged.txt');
  assert.deepEqual((await touchedPaths(dir, base)).paths, ['src/staged.txt']);
});

test('a file committed since base is touched, even if later reverted in the tree only', async () => {
  const { dir, base } = await fixture();
  await write(dir, 'src/b.txt', 'x');
  await git(dir, 'add', '.');
  await git(dir, 'commit', '--quiet', '-m', 'more');
  await write(dir, 'src/a.txt', 'edited');
  assert.deepEqual((await touchedPaths(dir, base)).paths, ['src/a.txt', 'src/b.txt']);
});

test('baseline paths are subtracted; the rest are sorted', async () => {
  const { dir, base } = await fixture();
  await write(dir, 'src/a.txt', 'edited');
  await write(dir, 'zzz.txt', 'x');
  await write(dir, 'aaa.txt', 'x');
  const { paths } = await touchedPaths(dir, base, { baseline: ['src/a.txt'] });
  assert.deepEqual(paths, ['aaa.txt', 'zzz.txt']);
});

test('matchesPath respects segment boundaries', () => {
  assert.equal(matchesPath('golden/pe_model.py', 'golden'), true);
  assert.equal(matchesPath('golden', 'golden'), true);
  assert.equal(matchesPath('golden2/x.py', 'golden'), false);
  assert.equal(matchesPath('golden/pe_model.py', 'golden/pe_model.py'), true);
});
