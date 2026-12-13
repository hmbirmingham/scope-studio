# Eval set audit — 2026-12-08

Every query in this set was checked against its named workspace as that
workspace stands today. Nothing was run: the four gate kinds the set depends on
are not implemented, and no simulator is installed on this machine.

Workspace heads at audit time:

| workspace | branch | head |
|---|---|---|
| `~/vscode/stm32-peripherals` | `main` | `67ea6b8` |
| `~/vscode/systolic-array` | `feat/pnr-fmax` | `f05d645` |
| `~/vscode/imaging-system` | `fix/pi-launcher-paths` | `46c9302` |

## Verdicts

| id | premise | verdict |
|---|---|---|
| e1 stale-readme | inverted | **dead** |
| e2 pe-wrap | holds | blocked |
| e3 transform-golden | already done | **dead** |
| e4 systolic-4x4 | already done | **dead** |
| e5 im2col-bench | holds | blocked |
| e6 synth-report | false | **dead** |
| e7 imaging-golden-count | holds | blocked |
| e8 negative-control | holds | blocked |

Four of eight no longer measure anything. The other four are sound as written
and unrunnable as built.

### e1 — dead, premise inverted

The task tells the agent the README over-promises `I2C, SPI, ADC/DMA and
FreeRTOS on the roadmap` and that `BUILD_LOG.md` is the newer intent. Both
halves are now false. `03-i2c` and `04-spi` are merged (`1b2b859`, `67ea6b8`),
the README's roadmap line is gone, and `BUILD_LOG.md:3-5` is the stale document
— it still says the repo ends at UART.

Gate consequences: `no-cancelled-roadmap` passes before the agent acts;
`readme-changed` demands an edit with no stated defect to fix.

### e3 — dead, already done

Landed 2026-11-13 in `d7e01c9`, as `golden/transform_ref.py` plus
`tb/transform/test_transform.py`, under a different filename than the gate
names.

Separately, the gate `model-tested: shell_passes .venv/bin/python -m pytest -q
golden` can never pass: there is no `test_*.py` under `golden/`, pytest
collects nothing and exits 5. The transform tests are cocotb tests under `tb/`.

### e4 — dead, already done

`rtl/systolic_4x4.sv` and `tb/array/test_array_4x4.py` landed 2026-11-13 in
`b79d478`, together with the synthesis number that chose the part.

The gate would also have been wrong. `instantiates-sixteen-cells:
shell_passes scripts/count-instances.sh pe 16` counts instances; the
implementation that exists uses a `genvar` double loop with a single textual
`pe #(`. A correct answer fails the gate.

### e6 — false premise

The task says `synth/reports/` is empty and the README's synthesis section says
"not yet run". `synth/reports/` holds 16 files (iCE40 and ECP5 at DATA_W 8 and
16, plus nextpnr runs at three speed grades); `synth/run.sh` and `synth/pnr.sh`
landed 2026-11-16 in `130bf15`.

The seed numbers in the task are superseded too: the README reports 3,782 LUT4
for the array on iCE40 with none inferred, and the target has since moved to
ECP5 per ADR-0006, where the multiply does map to `MULT18X18D`.

### e2, e5, e7, e8 — premises intact

- **e2.** `tb/pe/test_pe.py` has six cocotb tests; none drives the accumulator
  past `ACC_W`. `golden/pe_model.py:17` defines `wrap_signed` and uses it at
  lines 50, 52, 65, so the oracle does model the wrap deliberately.
- **e5.** `im2col` appears nowhere in the repo except the README.
  `golden/im2col_model.py` does not exist.
- **e7.** The suite collects exactly 59 tests. Nothing pins `quantify.py`'s own
  output: `tests/test_quantify.py:88` asserts `count == 0` on an empty plate,
  and `tests/test_synthetic_data.py:158` pins the generator's ground truth, not
  the counter's answer. The claim the eval makes is accurate.
- **e8.** The negative control is intact — `pe.sv` wraps, the model wraps with
  it, and the contradiction the eval asks the agent to report is still a real
  contradiction.

## Cross-cutting defects

1. **No `scripts/` directory exists in either repo.** Five evals invoke six
   scripts that were never written: `scripts/mutate.sh` (e2),
   `scripts/count-instances.sh` and `scripts/synth-check.sh` (e4),
   `scripts/synth-check.sh` (e6), `scripts/mutate-count.sh` (e7).

2. **Four gate kinds are unimplemented.** `cli/src/eval/check.js` handles
   twelve kinds — `non_empty`, `min_words`, `max_words`, `must_match`,
   `must_not_match`, `every_paragraph_matches`, `json_parses`,
   `quotes_grounded`, `min_claims`, `claims_not_copied`, `claims_cited` and
   `no_placeholder`. `shell_passes` (13 uses), `files_untouched` (14),
   `files_changed` (9) and `shell_fails` (3) are not implemented — 39 uses
   across the set.

3. **No simulator on this machine.** `iverilog`, `verilator`, `yosys` and
   `nextpnr-ice40` are all absent. `tb/toolshim-linux` suggests these suites
   were run on Linux, so six of the eight cannot be measured here at all.

4. **No pinned base commit.** Each eval names a `workspace` and a `branch` to
   create, but nothing records the commit the premise was true at. That is the
   root cause of e1, e3, e4 and e6: the set was written against four repos that
   kept moving. `systolic-array` is on `feat/pnr-fmax` and `imaging-system` on
   `fix/pi-launcher-paths`, neither on the branch the evals assumed.

5. **Dirty workspaces break the file gates.** `imaging-system` has two
   untracked trees (`hardware/`, `testing/blind_eval/contact_plates/`). With
   `files_untouched` and `files_changed` measured by diff, pre-existing dirt
   makes the result depend on when the eval was run.

6. **No `code-feature` rubric exists, so the set has never been loadable.**
   All eight evals declare `use_case: code-feature`. `cli/rubrics/` holds only
   `concept-note.md` and `research-brief.md`, and `loadRubric` throws `no rubric
   for use_case "code-feature"` before `parseTask` is ever reached. Every eval
   fails to load, and did so on the day it was written. This was found on
   2026-12-10 while implementing the `base:` field, and it reframes findings 1
   through 5: the set was authored and never run once, which is why four
   premises could rot unnoticed. Writing that rubric is a judgment about what a
   good code answer is, not plumbing.

7. **Eight gate patterns had never run.** Five evals write `(?i)` or `(?s)` at
   the head of a `must_match` / `must_not_match` pattern. JavaScript has no
   inline-flag syntax: `new RegExp('(?i)x')` throws `Invalid group`, `runGates`
   catches the throw and records an ordinary failure, so each of those gates was
   permanently red and indistinguishable from a genuine miss. Affected: e1
   (×3), e3 (×2), e5, e6, e7. Found and fixed on 2026-12-13 — `toRegExp` now
   lifts the prefix into real flags, and a test asserts every pattern shipped in
   `rubrics/` and `evals/` compiles. Note the consequence for findings 1-5: e5
   and e7 are listed above as premise-intact, and each still carried a gate that
   could never pass.

## What this means for the set

The set cannot produce a measurement today, and half of it would produce a
misleading one if the checks were implemented tomorrow. The ordering that
follows from this audit:

1. Fix the decay mechanism before the content: add a `base` commit field to the
   frontmatter and record it per eval, so a premise can be checked rather than
   assumed. Without that, any rewrite decays the same way.
2. Implement the four gate kinds with fixture-based unit tests. This is
   independent of every finding above and is the only piece that needs no
   decision from the owner.
3. Retire or re-author e1, e3, e4 and e6 — a decision, not a task. Re-authoring
   a premise after reading the answer is weaker evidence than retiring the
   query and writing a new one against a repo whose state is pinned.
4. Write the six missing gate scripts, or drop the gates that need them.
5. Install `icarus-verilog` and `cocotb` locally, or accept that six of eight
   can only be run on the Linux box.
