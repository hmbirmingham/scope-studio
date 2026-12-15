// Deterministic gates. These run before any model judges anything: they are
// free, fast, and they cannot be talked out of a verdict. The rule they exist
// to enforce is that every step has a check before it has a model — a step
// nobody can check is a question for the user, not a step.

import { runCommand } from '../runners/shell.js';
import { matchesPath, touchedPaths } from './touched.js';
import { claimsOf, copiedClaims, groundQuotes, parseAnalysis, uncitedClaims } from './analysis.js';

const WORDS = /[A-Za-z0-9'’-]+/g;

function words(text) {
  return text.match(WORDS) ?? [];
}

// Paragraphs, not lines: a wrapped sentence is one claim, not three.
function paragraphs(text) {
  return text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
}

// Gate patterns are written by hand in markdown, where `(?i)` and `(?s)` read as
// the obvious way to ask for case-insensitive or dot-matches-newline. JavaScript
// has no inline-flag syntax: `new RegExp('(?i)x')` throws "Invalid group", and
// because runGates catches, the gate goes permanently red instead of loudly
// broken. Eight gates across five evals shipped that way. Translate the prefix
// into real flags rather than making every author remember the difference.
function toRegExp(pattern, flags) {
  const m = /^\(\?([ims]+)\)/.exec(String(pattern));
  if (!m) return new RegExp(String(pattern), flags);
  const merged = [...new Set([...flags, ...m[1]])].join('');
  return new RegExp(String(pattern).slice(m[0].length), merged);
}

const CHECKS = {
  non_empty: (out) => ({
    ok: out.trim().length > 0,
    detail: out.trim().length > 0 ? 'has content' : 'output was empty',
  }),

  min_words: (out, n) => {
    const count = words(out).length;
    return { ok: count >= n, detail: `${count} words, minimum ${n}` };
  },

  max_words: (out, n) => {
    const count = words(out).length;
    return { ok: count <= n, detail: `${count} words, maximum ${n}` };
  },

  must_match: (out, pattern) => {
    const re = toRegExp(pattern, 'm');
    return { ok: re.test(out), detail: re.test(out) ? `matched ${pattern}` : `no match for ${pattern}` };
  },

  must_not_match: (out, pattern) => {
    const re = toRegExp(pattern, 'gim');
    const hits = [...out.matchAll(re)].map((m) => m[0]);
    return {
      ok: hits.length === 0,
      detail: hits.length ? `found ${[...new Set(hits)].slice(0, 5).join(', ')}` : `no match for ${pattern}`,
    };
  },

  // The gate that makes a research brief trustworthy: no paragraph of claims
  // without something to attribute them to.
  every_paragraph_matches: (out, pattern) => {
    const re = toRegExp(pattern, 'm');
    // Headings are excluded from the numbering as well as from the verdict, so
    // "paragraph 2" means the second paragraph a reader would count.
    const failing = paragraphs(out)
      .filter((p) => !p.startsWith('#'))
      .map((p, i) => ({ i: i + 1, p }))
      .filter(({ p }) => !re.test(p));
    return {
      ok: failing.length === 0,
      detail: failing.length
        ? `paragraph${failing.length > 1 ? 's' : ''} ${failing.map((f) => f.i).join(', ')} lack ${pattern}`
        : `all paragraphs match ${pattern}`,
    };
  },

  json_parses: (out) => {
    try {
      JSON.parse(out);
      return { ok: true, detail: 'parsed as JSON' };
    } catch (err) {
      return { ok: false, detail: `not JSON: ${err.message}` };
    }
  },

  // Local 8B models reliably emit these when they have run out of substance.
  // Cheaper to catch with a regex than with a judge.
  // The check that turns hallucination from a judged question into a settled
  // one: a cited quote either occurs in the source material or it does not.
  quotes_grounded: (out, _arg, ctx) => {
    if (!ctx?.sources) return { ok: false, detail: 'no source material to ground against' };
    const { grounded, ungrounded } = groundQuotes(parseAnalysis(out), ctx.sources);
    if (grounded.length === 0 && ungrounded.length === 0) {
      return { ok: false, detail: 'no quotes cited at all' };
    }
    return {
      ok: ungrounded.length === 0,
      detail: ungrounded.length
        ? `${ungrounded.length} of ${grounded.length + ungrounded.length} quotes are not in the source: ${ungrounded
            .slice(0, 3)
            .map((u) => `"${u.quote.slice(0, 60)}"`)
            .join('; ')}`
        : `all ${grounded.length} quotes found in the source`,
    };
  },

  // The counterweight to every grounding gate: the cheapest way to satisfy
  // "each claim must be grounded" is to make almost no claims. A brief passed
  // with two. Word count does not catch it — one long sentence clears a
  // minimum — so claims are counted directly.
  min_claims: (out, n) => {
    const count = claimsOf(parseAnalysis(out)).filter((c) => c.text !== '').length;
    return { ok: count >= n, detail: `${count} claims, minimum ${n}` };
  },

  // The counterweight to quotes_grounded: that gate is trivially satisfiable by
  // making every claim a copy of a source line, which passes and is worthless.
  claims_not_copied: (out, _arg, ctx) => {
    if (!ctx?.sources) return { ok: false, detail: 'no source material to compare against' };
    const copied = copiedClaims(parseAnalysis(out), ctx.sources);
    return {
      ok: copied.length === 0,
      detail: copied.length
        ? `${copied.length} claim(s) copied from the source rather than explained: ${copied
            .slice(0, 3)
            .map((c) => `"${c.text.slice(0, 50)}"`)
            .join('; ')}`
        : 'every claim restates the source in its own words',
    };
  },

  // A claim with no citation cannot be grounded or refuted, so it is treated as
  // a failure rather than given the benefit of the doubt.
  claims_cited: (out) => {
    const uncited = uncitedClaims(parseAnalysis(out));
    return {
      ok: uncited.length === 0,
      detail: uncited.length
        ? `${uncited.length} claim(s) with no supporting quote: ${uncited
            .slice(0, 3)
            .map((c) => `"${c.text.slice(0, 50)}"`)
            .join('; ')}`
        : 'every claim carries a quote',
    };
  },

  no_placeholder: (out) => {
    const re = /\b(TODO|TBD|lorem ipsum|as an AI|I (?:cannot|can't|am unable to)|\[insert|XXX)\b/gi;
    const hits = [...out.matchAll(re)].map((m) => m[0]);
    return {
      ok: hits.length === 0,
      detail: hits.length ? `placeholder text: ${[...new Set(hits)].join(', ')}` : 'no placeholder text',
    };
  },
};

// ---- gates that look at the workspace rather than the model's text ----------
//
// A result has three states. `error` means the gate could not be evaluated:
// the script does not exist, the simulator is not installed, there is no
// workspace. It is not a fail, because a fail is evidence about the agent's
// work and an error is evidence about the machine. It is not a pass either, and
// that matters most for `shell_fails`, which is satisfied by a non-zero exit:
// a mutation script that does not exist exits nowhere, and counting that as
// "the mutation was caught" is a false green.

const argv = (arg) => String(arg ?? '').split(/\s+/).filter(Boolean);
const paths = argv;

function lastLine(text) {
  const lines = String(text ?? '').split('\n').map((l) => l.trim()).filter(Boolean);
  return lines.at(-1) ?? '';
}

// Never throws: a command that could not be run is an `error` result, whatever
// the reason (ENOENT, a declined or refused approval, a timeout).
async function execGate(arg, ctx) {
  const [command, ...args] = argv(arg);
  if (!command) return { error: 'no command given' };
  if (!ctx?.workspace) return { error: 'no workspace is bound, so there is nowhere to run the command' };
  try {
    return { run: await runCommand({ command, args, gate: true }, { workspace: ctx.workspace }) };
  } catch (err) {
    return { error: err.message };
  }
}

function describeRun(run) {
  const line = lastLine(run.stdout) || lastLine(run.stderr);
  return `exit ${run.code}${line ? `: ${line}` : ''}`;
}

const envError = (reason) => ({ status: 'error', detail: `environment, not the work: ${reason}` });

async function touchedFor(ctx) {
  if (!ctx?.workspace) return { error: 'no workspace is bound' };
  if (!ctx.base) return { error: 'no base commit to measure the diff against' };
  try {
    return { paths: (await touchedPaths(ctx.workspace, ctx.base, { baseline: ctx.baseline })).paths };
  } catch (err) {
    return { error: `could not read the diff: ${err.stderr?.trim() || err.message}` };
  }
}

const SHELL_AND_FILE = {
  shell_passes: async (_out, arg, ctx) => {
    const { run, error } = await execGate(arg, ctx);
    if (error) return envError(error);
    return { status: run.code === 0 ? 'pass' : 'fail', detail: describeRun(run) };
  },

  // Passes on a non-zero exit and ONLY on one. `error` stays `error`.
  shell_fails: async (_out, arg, ctx) => {
    const { run, error } = await execGate(arg, ctx);
    if (error) return envError(error);
    return run.code !== 0
      ? { status: 'pass', detail: `${describeRun(run)} (non-zero, as required)` }
      : { status: 'fail', detail: `${describeRun(run)} (expected a non-zero exit)` };
  },

  files_untouched: async (_out, arg, ctx) => {
    const wanted = paths(arg);
    if (!wanted.length) return envError('no paths given');
    const { paths: touched, error } = await touchedFor(ctx);
    if (error) return envError(error);
    const hit = touched.filter((f) => wanted.some((w) => matchesPath(f, w)));
    return hit.length
      ? { status: 'fail', detail: `touched ${hit.slice(0, 5).join(', ')}${hit.length > 5 ? ` and ${hit.length - 5} more` : ''}` }
      : { status: 'pass', detail: `none of ${wanted.join(', ')} touched` };
  },

  // EVERY listed path, so touching `tests/` cannot satisfy `golden/model.py`.
  files_changed: async (_out, arg, ctx) => {
    const wanted = paths(arg);
    if (!wanted.length) return envError('no paths given');
    const { paths: touched, error } = await touchedFor(ctx);
    if (error) return envError(error);
    const missing = wanted.filter((w) => !touched.some((f) => matchesPath(f, w)));
    return missing.length
      ? { status: 'fail', detail: `not changed: ${missing.join(', ')}` }
      : { status: 'pass', detail: `changed ${wanted.join(', ')}` };
  },
};

const isFile = (check) => check.startsWith('files_');
const isShell = (check) => check.startsWith('shell_');

Object.assign(CHECKS, SHELL_AND_FILE);

export function knownChecks() {
  return Object.keys(CHECKS);
}

/**
 * Run one step's gates against its output.
 * @param {Array} gates
 * @param {string} output
 * @param {{sources?: string}} ctx the material the step worked from, for the
 *   grounding checks. Checks that do not need it ignore it.
 * @returns {Promise<{passed: boolean, results: Array<{id: string, check: string, ok: boolean, status: 'pass'|'fail'|'error', detail: string}>}>}
 */
export { toRegExp };

export async function runGates(gates, output, ctx = {}) {
  // Execution order is not declared order. File gates run first and shell gates
  // last, so that if a run edited the build files, the file gates say so before
  // that build is executed (ADR-0001). Results go back into declared order.
  const rank = (g) => (isFile(g.check) ? 0 : isShell(g.check) ? 2 : 1);
  const order = gates.map((g, i) => i).sort((a, b) => rank(gates[a]) - rank(gates[b]) || a - b);

  const results = new Array(gates.length);
  for (const i of order) {
    const gate = gates[i];
    const base = { id: gate.id, check: gate.check };
    const fn = CHECKS[gate.check];
    if (!fn) {
      results[i] = { ...base, ok: false, status: 'fail', detail: `unknown check "${gate.check}"` };
      continue;
    }
    try {
      const r = await fn(output, gate.arg, ctx);
      const status = r.status ?? (r.ok ? 'pass' : 'fail');
      results[i] = { ...base, ok: status === 'pass', status, detail: r.detail };
    } catch (err) {
      results[i] = { ...base, ok: false, status: 'fail', detail: `check threw: ${err.message}` };
    }
  }
  return { passed: results.every((r) => r.ok), results };
}

/** The violated lines, as the constraint the next attempt is given. */
export function failureConstraint(results) {
  // `error` results are left out on purpose. A correction prompt is a list of
  // things the next attempt should fix, and "could not run
  // ./scripts/mutate.sh" is not one of them: the model cannot install a
  // simulator, and told that a script is missing its most available move is to
  // write the script — fabricating the very harness that was supposed to catch
  // it. An environment failure is for the operator to read, not the model.
  return results
    .filter((r) => !r.ok && r.status !== 'error')
    .map((r) => `- ${r.detail}`)
    .join('\n');
}
