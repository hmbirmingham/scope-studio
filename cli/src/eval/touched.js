import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

async function git(workspace, args) {
  const { stdout } = await run('git', args, { cwd: workspace, maxBuffer: 64 * 1024 * 1024 });
  return stdout.split('\n').filter(Boolean);
}

/**
 * Every path the agent has touched since `base`, workspace-relative and sorted.
 *
 * `git diff --name-only <base> --` compares base to the working tree, so one
 * call covers commits since base, staged changes and unstaged edits. Untracked
 * files are added separately: git diff never sees them, and leaving them out
 * would let a new golden/cheat.py slip past an untouched-files gate or a stray
 * file satisfy a changed-files gate.
 *
 * `baseline` is what was already dirty before the run, subtracted so the agent
 * is not blamed for the user's own uncommitted work.
 */
export async function touchedPaths(workspace, base, { baseline = [] } = {}) {
  const tracked = await git(workspace, ['diff', '--name-only', base, '--']);
  const untracked = await git(workspace, ['ls-files', '--others', '--exclude-standard']);
  const skip = new Set(baseline);
  const paths = [...new Set([...tracked, ...untracked])].filter((p) => !skip.has(p)).sort();
  return { paths };
}

/** Segment-boundary prefix match: `golden` matches `golden/x.py`, never `golden2/x.py`. */
export function matchesPath(file, arg) {
  return file === arg || file.startsWith(arg + '/');
}
