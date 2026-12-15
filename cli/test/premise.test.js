import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { checkPremise } from '../src/eval/premise.js';

const execFileAsync = promisify(execFile);
const git = async (cwd, ...args) => (await execFileAsync('git', args, { cwd })).stdout.trim();

// macOS hands out /var while git reports /private/var, hence realpath.
async function repo() {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'scope-premise-')));
  await git(dir, 'init', '--quiet');
  await git(dir, 'config', 'user.email', 't@example.com');
  await git(dir, 'config', 'user.name', 't');
  await git(dir, 'config', 'commit.gpgsign', 'false');
  return dir;
}
async function commit(dir, file, text) {
  await writeFile(join(dir, file), text);
  await git(dir, 'add', '--', file);
  await git(dir, 'commit', '--quiet', '-m', `edit ${file}`);
  return git(dir, 'rev-parse', 'HEAD');
}

test('HEAD at base is ok; one commit later is not', async () => {
  const dir = await repo();
  const a = await commit(dir, 'a.txt', '1');
  const at = await checkPremise({ workspace: dir, base: a });
  assert.equal(at.ok, true);
  assert.equal(at.head, a);

  await commit(dir, 'b.txt', '2');
  const later = await checkPremise({ workspace: dir, base: a });
  assert.equal(later.ok, false);
  assert.match(later.reason, /HEAD is/);
});

test('a short base matches a full HEAD of the same commit', async () => {
  const dir = await repo();
  const full = await commit(dir, 'a.txt', '1');
  const short = full.slice(0, 7);
  assert.equal(short.length, 7);
  const r = await checkPremise({ workspace: dir, base: short });
  assert.equal(r.ok, true);
  assert.equal(r.base, full);
  // and a short SHA of an older commit does not
  await commit(dir, 'b.txt', '2');
  assert.equal((await checkPremise({ workspace: dir, base: short })).ok, false);
});

test('no base is ok, with a reason saying nothing was verified', async () => {
  const dir = await repo();
  await commit(dir, 'a.txt', '1');
  const r = await checkPremise({ workspace: dir, base: null });
  assert.equal(r.ok, true);
  assert.match(r.reason, /no base/);
});

test('a base that is not a commit is not ok', async () => {
  const dir = await repo();
  await commit(dir, 'a.txt', '1');
  const r = await checkPremise({ workspace: dir, base: 'deadbee' });
  assert.equal(r.ok, false);
});

test('dirty and untracked are reported, and the workspace is not mutated', async () => {
  const dir = await repo();
  const a = await commit(dir, 'a.txt', '1');
  await writeFile(join(dir, 'a.txt'), 'changed');
  await writeFile(join(dir, 'new.txt'), 'x');
  const before = await git(dir, 'status', '--porcelain');
  const r = await checkPremise({ workspace: dir, base: a });
  assert.deepEqual(r.dirty, ['a.txt']);
  assert.deepEqual(r.untracked, ['new.txt']);
  assert.equal(await git(dir, 'status', '--porcelain'), before);
  assert.equal(await git(dir, 'rev-parse', 'HEAD'), a);
});

test('a directory that is not a git repository throws', async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'scope-notgit-')));
  await assert.rejects(() => checkPremise({ workspace: dir, base: 'abc1234' }), /not a git repository/);
});
