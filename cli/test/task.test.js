import assert from 'node:assert/strict';
import { test } from 'node:test';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseTask } from '../src/core/task.js';

const good = `---
id: rag-eval-brief
use_case: research-brief
important: true
attempts: 3
---
## Task
How do people evaluate RAG retrieval?

## Gates
- cited: every_paragraph_matches \\[\\d+\\]
- length: max_words 400
- no-filler: no_placeholder
`;

test('parseTask reads frontmatter, prompt and gates', () => {
  const task = parseTask(good, 'x.md');
  assert.equal(task.id, 'rag-eval-brief');
  assert.equal(task.important, true);
  assert.equal(task.attempts, 3);
  assert.match(task.prompt, /^How do people/);
  assert.deepEqual(task.gates, [
    { id: 'cited', check: 'every_paragraph_matches', arg: '\\[\\d+\\]' },
    { id: 'length', check: 'max_words', arg: 400 },
    { id: 'no-filler', check: 'no_placeholder', arg: undefined },
  ]);
});

test('a task with no gates is refused at load time', () => {
  const text = '---\nid: x\n---\n## Task\ndo a thing\n';
  assert.throws(() => parseTask(text, 'x.md'), /no gates/);
});

test('an unknown check is refused at load time, not at run time', () => {
  const text = '---\nid: x\n---\n## Task\ndo a thing\n\n## Gates\n- g: vibes_good\n';
  assert.throws(() => parseTask(text, 'x.md'), /unknown check vibes_good/);
});

test('"## Question" is accepted as the prompt section', () => {
  const text = '---\nid: x\n---\n## Question\nwhy?\n\n## Gates\n- g: non_empty\n';
  assert.equal(parseTask(text, 'x.md').prompt, 'why?');
});

test('a task with no prompt section is refused', () => {
  const text = '---\nid: x\n---\n## Gates\n- g: non_empty\n';
  assert.throws(() => parseTask(text, 'x.md'), /needs a "## Task"/);
});

const pinned = (extra) => `---\nid: x\n${extra}\n---\n## Task\ndo a thing\n\n## Gates\n- g: non_empty\n`;

test('workspace, branch, base and difficulty are parsed, with ~/ expanded', () => {
  const t = parseTask(
    pinned('workspace: ~/vscode/systolic-array\nbranch: eval/e2\nbase: f05d645\ndifficulty: easy'),
    'x.md'
  );
  assert.equal(t.workspace, join(homedir(), 'vscode/systolic-array'));
  assert.ok(!t.workspace.includes('~'));
  assert.equal(t.branch, 'eval/e2');
  assert.equal(t.base, 'f05d645');
  assert.equal(t.difficulty, 'easy');
});

test('an all-digit base keeps its leading zero', () => {
  assert.equal(parseTask(pinned('workspace: /w\nbase: 0123456'), 'x.md').base, '0123456');
});

test('absent fields are null', () => {
  const t = parseTask(pinned(''), 'x.md');
  assert.deepEqual([t.workspace, t.branch, t.base, t.difficulty], [null, null, null, null]);
});

test('a workspace with no base still loads, and warns once on stderr', () => {
  const writes = [];
  const orig = process.stderr.write;
  process.stderr.write = (s) => (writes.push(String(s)), true);
  let t;
  try {
    t = parseTask(pinned('workspace: /w'), 'x.md');
  } finally {
    process.stderr.write = orig;
  }
  assert.equal(t.base, null);
  assert.equal(writes.length, 1);
  assert.match(writes[0], /no base pinned — premise cannot be verified/);
});
