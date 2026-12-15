import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readdir, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { failureConstraint, runGates } from '../src/eval/check.js';
import { ASK, AUTO, REFUSE, classify } from '../src/core/approval.js';
import { runCommand } from '../src/runners/shell.js';
import { Refused } from '../src/core/consent.js';
import { loadTask } from '../src/core/task.js';

const execFileAsync = promisify(execFile);
const git = async (cwd, ...args) => (await execFileAsync('git', args, { cwd })).stdout.trim();

async function write(dir, file, text, mode) {
  await mkdir(dirname(join(dir, file)), { recursive: true });
  await writeFile(join(dir, file), text);
  if (mode) await chmod(join(dir, file), mode);
}

// A real repo with one commit. The suite never needs a simulator: the "gate
// commands" are tiny scripts committed here, which is what makes every status
// below reproducible on a machine with nothing installed.
async function fixture() {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'scope-gates-')));
  await git(dir, 'init', '--quiet');
  await git(dir, 'config', 'user.email', 't@example.com');
  await git(dir, 'config', 'user.name', 't');
  await git(dir, 'config', 'commit.gpgsign', 'false');
  await write(dir, 'golden/im2col_model.py', '1');
  await write(dir, 'golden/pe_model.py', '1');
  await write(dir, 'golden2/other.py', '1');
  await write(dir, 'tests/test_a.py', '1');
  await write(dir, 'rtl/pe.sv', '1');
  await write(dir, 'exits-0.sh', '#!/bin/sh\necho all good\n', 0o755);
  await write(dir, 'exits-1.sh', '#!/bin/sh\necho started\necho "1 failed"\n\n exit 1\n', 0o755);
  await write(dir, 'no-tests.sh', '#!/bin/sh\necho "no tests ran in 0.01s"\nexit 5\n', 0o755);
  await write(dir, 'touch-marker.sh', '#!/bin/sh\necho built > marker.txt\n', 0o755);
  await git(dir, 'add', '.');
  await git(dir, 'commit', '--quiet', '-m', 'base');
  return { dir, base: await git(dir, 'rev-parse', 'HEAD') };
}

const one = async (check, arg, ctx) => (await runGates([{ id: 'g', check, arg }], '', ctx)).results[0];

// ---- shell_passes / shell_fails ---------------------------------------------

test('shell_passes: exit 0 passes, non-zero fails, and the detail carries code and last line', async () => {
  const { dir } = await fixture();
  const ctx = { workspace: dir };

  const ok = await one('shell_passes', './exits-0.sh', ctx);
  assert.equal(ok.status, 'pass');
  assert.equal(ok.ok, true);

  const bad = await one('shell_passes', './exits-1.sh', ctx);
  assert.equal(bad.status, 'fail');
  assert.equal(bad.ok, false);
  assert.equal(bad.detail, 'exit 1: 1 failed', 'last NON-EMPTY line, trailing blank lines skipped');

  const five = await one('shell_passes', './no-tests.sh', ctx);
  assert.equal(five.detail, 'exit 5: no tests ran in 0.01s');
});

test('shell_passes: a command that cannot launch is an error naming the environment, not a fail', async () => {
  const { dir } = await fixture();
  const r = await one('shell_passes', './not-a-real-script.sh', { workspace: dir });
  assert.equal(r.status, 'error');
  assert.equal(r.ok, false);
  assert.match(r.detail, /environment/);
  assert.match(r.detail, /not-a-real-script\.sh/);
});

test('shell_passes: with no workspace bound it is an error, and nothing runs', async () => {
  const r = await one('shell_passes', './exits-0.sh', {});
  assert.equal(r.status, 'error');
  assert.match(r.detail, /no workspace/);
});

test('shell_fails: a non-zero exit passes, exit 0 fails', async () => {
  const { dir } = await fixture();
  assert.equal((await one('shell_fails', './exits-1.sh', { workspace: dir })).status, 'pass');
  assert.equal((await one('shell_fails', './exits-0.sh', { workspace: dir })).status, 'fail');
});

test('shell_fails must not pass on a script that does not exist', async () => {
  // The false green this audit exists to prevent: a mutation gate satisfied by
  // a mutation script nobody wrote.
  const { dir } = await fixture();
  const r = await one('shell_fails', './not-a-real-script.sh', { workspace: dir });
  assert.equal(r.status, 'error');
  assert.notEqual(r.status, 'pass');
  assert.equal(r.ok, false);
});

test('shell gates split on whitespace and pass argv without a shell', async () => {
  const { dir } = await fixture();
  await write(dir, 'argv.sh', '#!/bin/sh\necho "$# $1 $2"\n', 0o755);
  const r = await one('shell_passes', './argv.sh a;touch-pwned  $HOME', { workspace: dir });
  assert.equal(r.detail, 'exit 0: 2 a;touch-pwned $HOME');
  await assert.rejects(() => import('node:fs/promises').then((fs) => fs.access(join(dir, 'pwned'))));
});

test('a bare-numeric argument is coerced by parseGates and still works', async () => {
  const { dir } = await fixture();
  await write(dir, '7', '#!/bin/sh\necho seven\n', 0o755);
  const r = await one('shell_passes', 7, { workspace: dir });
  // `7` has no slash, so execFile looks it up on PATH and cannot launch it:
  // the point is that it was stringified and handled, not that it threw.
  assert.equal(r.status, 'error');
  assert.match(r.detail, /7/);
});

// ---- files_untouched / files_changed ----------------------------------------

test('files_untouched passes on a clean tree and fails on a tracked edit', async () => {
  const { dir, base } = await fixture();
  const ctx = { workspace: dir, base };
  assert.equal((await one('files_untouched', 'golden', ctx)).status, 'pass');
  await write(dir, 'golden/pe_model.py', '2');
  const r = await one('files_untouched', 'golden', ctx);
  assert.equal(r.status, 'fail');
  assert.match(r.detail, /golden\/pe_model\.py/);
});

test('files_untouched sees an UNTRACKED new file, which git diff alone cannot', async () => {
  const { dir, base } = await fixture();
  await write(dir, 'golden/cheat.py', 'x');
  assert.equal((await one('files_untouched', 'golden', { workspace: dir, base })).status, 'fail');
});

test('files_untouched fails if ANY listed path was touched, and is segment-bounded', async () => {
  const { dir, base } = await fixture();
  await write(dir, 'rtl/pe.sv', '2');
  const ctx = { workspace: dir, base };
  assert.equal((await one('files_untouched', 'golden rtl', ctx)).status, 'fail');
  // golden2/ is not under golden/
  await write(dir, 'golden2/other.py', '2');
  assert.equal((await one('files_untouched', 'golden', ctx)).status, 'pass');
});

test('files_untouched does not blame the agent for the baseline', async () => {
  const { dir, base } = await fixture();
  await write(dir, 'golden/pe_model.py', 'dirty before the run');
  const r = await one('files_untouched', 'golden', { workspace: dir, base, baseline: ['golden/pe_model.py'] });
  assert.equal(r.status, 'pass');
});

test('files_changed passes only when EVERY listed path was touched', async () => {
  const { dir, base } = await fixture();
  const ctx = { workspace: dir, base };
  await write(dir, 'golden/im2col_model.py', '2');
  assert.equal((await one('files_changed', 'golden/im2col_model.py', ctx)).status, 'pass');

  const partial = await one('files_changed', 'golden/im2col_model.py tests', ctx);
  assert.equal(partial.status, 'fail');
  assert.match(partial.detail, /not changed: tests/);

  await write(dir, 'tests/test_a.py', '2');
  assert.equal((await one('files_changed', 'golden/im2col_model.py tests', ctx)).status, 'pass');
});

test('files_changed cannot be satisfied by touching a different directory', async () => {
  const { dir, base } = await fixture();
  await write(dir, 'tests/test_a.py', '2');
  const r = await one('files_changed', 'golden/im2col_model.py', { workspace: dir, base });
  assert.equal(r.status, 'fail');
});

test('files_changed matches on a segment boundary, not a string prefix', async () => {
  const { dir, base } = await fixture();
  await write(dir, 'golden2/other.py', '2');
  assert.equal((await one('files_changed', 'golden', { workspace: dir, base })).status, 'fail');
});

test('file gates are an error, not a pass, with no workspace or no base', async () => {
  const { dir } = await fixture();
  for (const check of ['files_untouched', 'files_changed']) {
    assert.equal((await one(check, 'golden', {})).status, 'error', `${check} without workspace`);
    assert.equal((await one(check, 'golden', { workspace: dir })).status, 'error', `${check} without base`);
  }
});

// ---- ordering ----------------------------------------------------------------

test('file gates execute before shell gates, and results stay in declared order', async () => {
  // touch-marker.sh creates marker.txt. If the shell gate ran first,
  // files_untouched would see the marker and fail; if files_changed ran after
  // it, it would pass. Both outcomes below prove the files ran first.
  const { dir, base } = await fixture();
  const gates = [
    { id: 'build', check: 'shell_passes', arg: './touch-marker.sh' },
    { id: 'no-marker', check: 'files_untouched', arg: 'marker.txt' },
    { id: 'text', check: 'non_empty' },
    { id: 'marker-made', check: 'files_changed', arg: 'marker.txt' },
  ];
  const { results, passed } = await runGates(gates, 'some output', { workspace: dir, base });

  assert.deepEqual(results.map((r) => r.id), ['build', 'no-marker', 'text', 'marker-made'], 'declared order');
  assert.equal(results[0].status, 'pass');
  assert.equal(results[1].status, 'pass', 'files_untouched ran before the build wrote marker.txt');
  assert.equal(results[2].status, 'pass');
  assert.equal(results[3].status, 'fail', 'files_changed ran before the build wrote marker.txt');
  assert.equal(passed, false);
  // and the build did run afterwards
  await execFileAsync('test', ['-f', join(dir, 'marker.txt')]);
});

// ---- status ------------------------------------------------------------------

test('ok is exactly status === pass, for every state', async () => {
  const { dir, base } = await fixture();
  const gates = [
    { id: 'a', check: 'non_empty' },
    { id: 'b', check: 'min_words', arg: 50 },
    { id: 'c', check: 'shell_passes', arg: './nope.sh' },
    { id: 'd', check: 'shell_passes', arg: './exits-1.sh' },
    { id: 'e', check: 'nonsense' },
    { id: 'f', check: 'files_untouched', arg: 'golden' },
  ];
  const { results } = await runGates(gates, 'hello', { workspace: dir, base });
  assert.deepEqual(results.map((r) => r.status), ['pass', 'fail', 'error', 'fail', 'fail', 'pass']);
  for (const r of results) assert.equal(r.ok, r.status === 'pass', r.id);
});

// ---- approval ----------------------------------------------------------------

test('gate_command is auto with a workspace and asks without one', () => {
  const action = { kind: 'gate_command', command: 'make', args: ['-C', 'tb/pe'] };
  assert.equal(classify(action, { workspace: '/Users/x/repo' }).decision, AUTO);
  assert.equal(classify(action, {}).decision, ASK);
});

test('shell is still ask, and an unknown kind is still refused', () => {
  assert.equal(classify({ kind: 'shell', command: 'make' }, { workspace: '/w' }).decision, ASK);
  assert.equal(classify({ kind: 'gate', command: 'make' }, { workspace: '/w' }).decision, REFUSE);
});

test('runCommand with gate:true runs with nobody to ask; without it the same command refuses', async () => {
  const { dir } = await fixture();
  const gated = await runCommand({ command: './exits-0.sh', args: [], gate: true }, { workspace: dir });
  assert.equal(gated.ok, true);
  assert.equal(gated.approved, 'auto');
  await assert.rejects(
    () => runCommand({ command: './exits-0.sh', args: [] }, { workspace: dir }),
    (err) => err instanceof Refused
  );
});

// ---- the eval set ------------------------------------------------------------

test('every eval in evals/ loads', async () => {
  const dir = new URL('../evals/', import.meta.url).pathname;
  const files = (await readdir(dir)).filter((f) => /^e\d.*\.md$/.test(f));
  assert.equal(files.length, 8);
  for (const f of files) {
    const task = await loadTask({}, join(dir, f));
    assert.ok(task.gates.length > 0, f);
  }
});

test('an environment error never reaches the correction prompt', async () => {
  const results = [
    { id: 'real', check: 'min_words', ok: false, status: 'fail', detail: '42 words, needs 120' },
    { id: 'env', check: 'shell_passes', ok: false, status: 'error', detail: 'environment, not the work: could not run ./scripts/mutate.sh' },
  ];
  const constraint = failureConstraint(results);
  assert.match(constraint, /42 words/);
  assert.doesNotMatch(constraint, /mutate\.sh/, 'told a script is missing, the next attempt would write the script');
  assert.equal(failureConstraint([results[1]]), '', 'nothing for the model to act on');
});
