# ADR-0001: Gate commands run without the approval prompt

Status: accepted, 2026-12-13

## Context

Eight evals use `shell_passes` (13 gates) and `shell_fails` (3) to run a
command in the bound workspace: a test suite, a synthesis check, a mutation
script. `runCommand` classifies a `shell` action as ASK, and `ask()` refuses
when stdin is not a terminal. Left as it was, an unattended run would refuse
every one of those gates.

## Decision

`classify` gains an action kind, `gate_command`: AUTO when a workspace is bound,
ASK when none is. `runCommand` selects it with `spec.gate`, and prints the full
argv to stderr before spawning so the trace shows what executed. Unknown kinds
still REFUSE, and `shell` still ASKs.

The justification is provenance. A gate command is a line the eval author
committed to a markdown file. It is not something the model wrote, so the
question the prompt exists to answer (did a human see what the model proposed)
does not apply to it. This is a kind, not a flag. There is no option that turns a
model-proposed `shell` action into AUTO, and none should be added.

Gates run in a fixed order: every `files_*` gate before any `shell_*` gate,
whatever order the eval file declares them in. Results are reported in the
declared order.

## Rejected alternatives

1. **Reuse ASK unchanged.** Every run needs 13 human approvals, one per gate per
   attempt, and CI can never run an eval at all. That makes the approval prompt
   something people click through, which is worse than no prompt.
2. **Call `execFile` directly in `check.js`.** Simple, and it needs no new
   approval kind. It also puts a second spawn site in the codebase that has to
   repeat the cwd pin, the 8 MB buffer cap and the timeout, and the next change
   to one of them would miss the copy. It bypasses the classifier, so the policy
   would live in nobody's head.

## Accepted residual risk

A gate command names a file, and the agent may have written that file.
`scripts/mutate.sh` or a `Makefile` that the eval says to run can be authored or
edited by the run itself. An AUTO gate command can therefore execute
agent-written code inside the workspace without anyone being asked. The eval
author wrote the command line; they did not necessarily write what it runs.

Mitigation, partial: file-gate ordering. Because every `files_*` gate executes
before any `shell_*` gate, a run that modified the build files is visible in the
file gates (`files_untouched`, `files_changed`) before its own build is run.
Printing the argv documents what ran after the fact. The ordering catches it
beforehand. It only catches it if the eval has a file gate covering those files,
so an eval whose gate runs `scripts/x.sh` should also carry
`files_untouched scripts` unless it asks the agent to write that script. And
the run does not stop on a failed file gate: the shell gates still execute. What
the ordering buys is that the trace shows the file result first, not that the
build is prevented.

The decision rests on where a task file comes from, and that assumption is
contingent rather than structural. `loadTask` reads an unprefixed task id from
`agentPath(config, 'tasks', …)` — inside the agent's own area of the vault.
Today nothing can write there: `writeNote`'s only callers are the ledger, which
hardcodes `runs/`, and `scripts/ingest`, which the operator drives. The day a
runner lets the model choose a note path, the model can author `tasks/x.md`
with a `## Gates` section and obtain AUTO command execution. Whoever adds a
note-writing runner has to either keep it out of `tasks/`, or make
`gate_command` require that the task came from a path under `cli/evals/`.

cwd is pinned to the workspace, there is no shell, and the command is bound to a
workspace by `classify`. None of that contains code that is already running.

## Consequences

- The set can run unattended.
- A gate result has a third state, `error`, for a command that could not be
  launched. `shell_fails` does not pass on it.
- Reviewing an eval file now includes reviewing the commands it runs.
- An `error` result is kept out of the correction prompt. The model cannot
  install a simulator, and told that a script is missing its most available
  move is to write the script, fabricating the harness meant to catch it.
