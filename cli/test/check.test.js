import assert from 'node:assert/strict';
import { test } from 'node:test';
import { failureConstraint, runGates } from '../src/eval/check.js';

test('word-count gates measure words, not characters', async () => {
  const { results } = await runGates(
    [
      { id: 'min', check: 'min_words', arg: 3 },
      { id: 'max', check: 'max_words', arg: 4 },
    ],
    'one two three'
  );
  assert.deepEqual(results.map((r) => r.ok), [true, true]);
});

test('every_paragraph_matches ignores headings but catches an uncited paragraph', async () => {
  const brief = '# Findings\n\nRAG recall is measured with nDCG [1].\n\nSome vibe with no source.\n';
  const { passed, results } = await runGates(
    [{ id: 'cited', check: 'every_paragraph_matches', arg: '\\[\\d+\\]' }],
    brief
  );
  assert.equal(passed, false);
  assert.match(results[0].detail, /paragraph 2 lack/);
});

test('no_placeholder catches the things an 8B model says when it is out of substance', async () => {
  const { passed, results } = await runGates([{ id: 'ph', check: 'no_placeholder' }], 'TODO: finish this');
  assert.equal(passed, false);
  assert.match(results[0].detail, /TODO/);
});

test('an unknown check fails closed rather than passing silently', async () => {
  const { passed, results } = await runGates([{ id: 'x', check: 'does_not_exist' }], 'anything');
  assert.equal(passed, false);
  assert.match(results[0].detail, /unknown check/);
});

test('failureConstraint reports only what failed', async () => {
  const { results } = await runGates(
    [
      { id: 'ok', check: 'non_empty' },
      { id: 'bad', check: 'min_words', arg: 50 },
    ],
    'short'
  );
  const constraint = failureConstraint(results);
  assert.match(constraint, /1 words, minimum 50/);
  assert.equal(constraint.split('\n').length, 1);
});

test('every result carries a status that agrees with ok, so the old checks do not regress', async () => {
  const { results } = await runGates(
    [
      { id: 'pass', check: 'non_empty' },
      { id: 'fail', check: 'min_words', arg: 50 },
    ],
    'short'
  );
  assert.deepEqual(results.map((r) => [r.status, r.ok]), [['pass', true], ['fail', false]]);
});

test('runGates returns a promise: the shell and file gates cannot be synchronous', () => {
  assert.ok(runGates([], '') instanceof Promise);
});
