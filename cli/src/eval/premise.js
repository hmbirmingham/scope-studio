import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

async function git(workspace, args) {
  const { stdout } = await run('git', args, { cwd: workspace, maxBuffer: 64 * 1024 * 1024 });
  return stdout;
}

const lines = (s) => s.split('\n').filter(Boolean);

/**
 * Read-only check that a workspace is at the commit an eval was written
 * against. Never fetches, checks out or stashes: a preflight that changes the
 * thing it measures is not a preflight.
 *
 * `base` is usually a short SHA and HEAD is full, so both are resolved with
 * rev-parse and compared as full hashes.
 */
export async function checkPremise({ workspace, base, branch }) {
  try {
    await git(workspace, ['rev-parse', '--git-dir']);
  } catch (err) {
    throw new Error(`${workspace} is not a git repository: ${err.stderr?.trim() || err.message}`);
  }
  const head = (await git(workspace, ['rev-parse', 'HEAD'])).trim();
  const dirty = lines(await git(workspace, ['diff', '--name-only', 'HEAD', '--']));
  const untracked = lines(await git(workspace, ['ls-files', '--others', '--exclude-standard']));
  const rest = { head, dirty, untracked };

  if (!base) {
    return { ok: true, base: null, ...rest, reason: 'no base pinned, premise not verified' };
  }
  let resolved;
  try {
    resolved = (await git(workspace, ['rev-parse', '--verify', '--quiet', `${base}^{commit}`])).trim();
  } catch {
    return { ok: false, base, ...rest, reason: `base ${base} is not a commit in this repository` };
  }
  if (resolved !== head) {
    return { ok: false, base: resolved, ...rest, reason: `HEAD is ${head.slice(0, 7)}, eval was written against ${base}` };
  }
  return { ok: true, base: resolved, ...rest, reason: `HEAD matches base ${base}` };
}
