# The parity contract

What this fork still owes KiCad 10.0.6, what "done" means for each piece, and
the evidence that will be required before it is called done. The targets come
from `docs/editor-status.md` (the record of how far each editor has been taken)
and from the code's own `not ported` notes.

Read this before starting any of them. Read `AGENTS.md` before writing a line of
code: the central-value rule and the verification discipline apply to every item
here, and an item that lands without them is not accepted however well it works.

## The one rule that outranks the rest

**Port from the pinned source; never invent.** Every value, string, layout and
data table comes from KiCad 10.0.6 (`/home/akshay/kicad-reference`, see
`AGENTS.md`) or from its manual (`/home/akshay/kicad-docs-text`). A dialog whose
labels were written by hand, a file format whose keys were guessed, a default
whose number nobody can point at in the C++ — those are not ports, they are
plausible-looking forks of the product, and they are worse than not doing the
work, because the next person cannot tell which is which.

Where the reference tree is not on the machine you are working on, fetch the
file from the pinned tag (not master — master is 11.0 development) and cite it
in the commit. `https://raw.githubusercontent.com/KiCad/kicad-source-mirror/10.0.6/<path>`.
If neither is reachable, stop and say so rather than guess.

## Evidence levels

From `docs/editor-status.md`. Every target below names the level it must reach.

| | evidence | what it cannot catch |
|---|---|---|
| **E1** | code read against the pinned C++ | a control that renders but is never reached |
| **E2** | engine tests against a real KiCad oracle (its QA vectors, or files it wrote) | whether the UI reaches the engine |
| **E3** | the UI compared against a running KiCad, by a person or by measurement | a field that displays and is then discarded |
| **E4** | the frame driven end to end, output compared to real KiCad's | nothing known |

A target is done at the level it says. Nothing is promoted on the strength of
"it looks right".

## Acceptance, for every item

1. **The behaviour is pinned by a test that fails when the code is mutated.** Not
   a test that calls the code and compares it to itself — `AGENTS.md` lists the
   four shapes that cannot fail.
2. **The gate is green:** `biome check .` at `--diagnostic-level=error` with the
   count read against the tree, `pnpm -r typecheck`, `pnpm -r test`, and
   `pnpm -C designer build` where a UI frame changed.
3. **The string, number or table has a citation**: the C++ file and line, or the
   manual page, in a comment beside it. "Mirrors upstream" is not a citation.
4. **The stale note goes.** If the port grows a feature, the header comment that
   says it is missing is deleted in the same commit. (`dxf_import_plugin.ts`
   still claims the general ELLIPSE is unported while `addEllipse` implements
   it — exactly the drift this rule exists to stop.)
5. **`docs/editor-status.md` is updated** with the evidence level reached and the
   PR or commit that closed it.

## The targets, in the order they will be taken

Ordered by what unblocks the most work per unit of risk, not by glamour.

### 1. The jobset runner (`.kicad_jobset`)

**Gap.** `common/jobs/job_export_pcb_pos.ts` says it in as many words: the batch
runner "is not ported". A `.kicad_jobset` file is recognised everywhere it is
listed — `designer/src/fs/file_types.ts`, `fs/allowlist.ts`, the project tree,
`home/file_activation.ts` — and then nothing can run it. The individual job
*settings* classes exist for position, IPC-2581 and ODB++ and are dead ends
without the runner that consumes them; ODB++, IPC-2581, Gerber and drill
exporters all exist.

**Done at E2** when: `JOBSET` is ported from `common/jobs/jobset.{h,cpp}` at the
pinned tag — parse, serialise, validate, destination resolution — and the runner
executes, on the engine, at least Gerber, drill, position and PDF jobs from a
jobset KiCad itself wrote, with the output compared file-for-file against running
the same jobset through `kicad-cli`. Unknown job types must be reported, not
skipped silently.

**Out of scope for this item:** the jobset *editor* dialog (a separate UI target),
and any job type whose settings class is not ported yet (each is its own item).

**First slice to build:** `JOBSET` + the parser + `readJobs`, with the runner for
Gerber/drill/position. It is the smallest piece that turns a dead file type into
a working one.

**Landed (2026-11-28/29, E2 for the format and the plumbing):**
- `common/jobs/jobset.ts` — the schema, the defaults, `GetJobsForDestination`,
  `FindDestination` and round-trip serialisation, pinned against
  `common/jobs/jobset.cpp` at tag 10.0.6. Unknown job settings are carried
  verbatim, so a jobset written by KiCad survives a read/write cycle.
- `common/jobs/job.ts` — `JOB` and its declarative `JOB_PARAM`s, so a job type
  declares its settings and nothing hand-writes a serialiser.
- `common/jobs/jobs_output.ts` — `JOBS_OUTPUT_FOLDER` and `JOBS_OUTPUT_ARCHIVE`
  from `jobs_output_folder.cpp` / `jobs_output_archive.cpp`: names, keys,
  `OutputPrecheck`, path normalisation (`\` → `/`, `~`, `.zip` appended), and
  the protected-path rule. Two adaptations, both named in the file: the handlers
  *return* files instead of writing them (there is no filesystem), and the
  archive takes an injected zip writer, because `common/` has none and
  approximating one was worse than saying so.
- `common/jobs/jobset_run.ts` — the destination loop (upstream keeps it in the
  app, not in `common/`), with the dispatcher's rules: precheck first, `only`
  order, `ClearExistingOutputs` before each run, handler decides paths. One
  deliberate difference: an unported job type is **named** and the rest of the
  batch still runs; the destination is still marked failed.
- `JOB_EXPORT_PCB_POS` — the position job's twelve settings, their defaults, its
  description and its default output name per format.
- 35 tests in `qa/unittests/common/jobs/`; five mutants killed (the `only`
  selection, the `outputs` key, the collision check, `ClearExistingOutputs`, the
  archive extension), each confirmed applied before scoring.

- The engine side: `server/engine/jobset_run.ts` supplies the executors and the
  zip writer (`server/engine/zip.ts` — the ZIP container written directly over
  `node:zlib`, no new dependency; checked against Python's `zipfile`), and the
  `RunJobset` RPC + MCP `run_jobset` expose it. A dry run walks the same jobs and
  produces nothing.
- 4 integration tests in `server/engine/engine.test.mjs` against the buck board:
  both position files into a folder, a real zip for an archive destination, an
  unported type named while the rest of the batch still runs, a dry run that
  writes nothing, a malformed job reported by path, and destination selection.
  Two mutants killed (destination selection, the side filter).

- The `gerbers`, `gerber` and `drill` job types: `job_export_pcb_plot.ts` (the
  twenty shared parameters), `job_export_pcb_gerber.ts`, `job_export_pcb_gerbers.ts`
  and `job_export_pcb_drill.ts`. **The contract's previous note was wrong** — it
  said these need `PCB_PLOT_PARAMS`' JSON form; they do not. The plot job
  declares its own parameters, and the layer lists are arrays of layer *names*.
  Reading the pinned source before porting saved inventing a shape no KiCad
  jobset has.
- Executors for both, in the engine: `gerbers` applies `layers` (the file's own
  list decides which Gerbers are written) and `create_gerber_job_file`; `drill`
  applies `generate_map` and checks `format`. What the engine's plotter takes
  from the board's plot options — mirror, black and white, the value/ref-des
  switches, the drill units — is **named in the job's messages**, not silently
  ignored.
- An integration test runs a real fabrication jobset — Gerbers, drill and
  position into one folder — and asserts the layer filter and the map switch
  actually changed the file list, plus a mutant (the layer filter made a no-op)
  that kills it.

- The `svg` and `stats` job types. `svg` applies `layers`,
  `fit_page_to_board`, `precision` and `gen_mode` (`multi` is one document per
  layer, as `kicad-cli` writes); `stats` writes the ported
  `board_statistics_report` in `mm`/`in` and as report or JSON, under
  `<board>_statistics.<rpt|json>` — the suffix upstream insists on so a run
  cannot overwrite the ERC/DRC report beside it.

- **Every board export job type a jobset can hold** — `pdf`, `ps`, `dxf`, `hpgl`,
  `gencad`, `ipcd356`, `ipc2581`, `odb`, `3d` — ported from their
  `common/jobs/job_export_pcb_*.cpp` at tag 10.0.6, with executors for all but
  one:
  - `pdf`/`ps`/`dxf` run through one plot executor over `PCB_PLOTTER`;
  - `gencad` applies its four switches through `GENCAD_EXPORTER`'s own setters;
  - `ipcd356` writes the bare-board netlist; `ipc2581` writes the IPC-2581 XML;
  - `3d` writes VRML (STEP from a jobset is not wired);
  - `hpgl` reports **KiCad's own refusal** — "HPGL plotting is no longer
    supported as of KiCad 10.0" — rather than an empty result;
  - `odb` reports that its writer is ported but only reachable from
    `dialog_export_odbpp`, which needs a window.
- The 3D job's defaults are the one place this package cannot ask the exporter
  (`common` sits below `pcbnew`, so importing `defaultStepParams()` is a cycle):
  they are written out and **pinned field by field** to the exporter's function
  by a test, so the copy cannot drift.

**Next on this item:** the *schematic* and *footprint* jobs (`sch_bom`,
`sch_netlist`, `sch_plot`, `sch_erc`, `fp_export_svg`, …). They need a jobset
runner that opens a schematic or footprint document, not the board runner this
one is; the settings classes are the same shape as the board's.

### 2. Footprint editor: the dialog wall

**Gap.** Seven items, headed by dialogs. `dialog_pad_properties.cpp` alone is
2,492 lines against a 297-line port, so this is the largest single target here.

**Done at E4** when the pad properties dialog is driven end to end on a real
footprint — every tab, every field applied on OK, cancellation restoring — with
the saved footprint compared to one KiCad saved from the same edits.

**Sequencing:** tab by tab, each tab its own commit and its own test, starting
with the pad geometry tab (size, shape, offset) because the footprint editor and
the board editor both stand on it.

### 3. Symbol editor: LIB_TREE chrome and three dialogs

**Gap.** `docs/editor-status.md`: LIB_TREE chrome and three dialogs are open.

**Done at E4** for the dialogs, E3 for the tree chrome (measured against a
running `eeschema`, as the calculator's 180 strings were).

### 4. The schematic editor (tracker #195) and the PCB editor (#200)

**Gap.** Both are open *as units*. Their engines are the most complete part of
this port — which is the trap: E1 and E2 evidence throughout says the algorithms
match, and says nothing about whether every menu item, dialog, status string and
limit reaches them.

**Done when** the tracker issues are closed and each frame has been driven at E4
on a project that exercises the parts nobody tests by accident: hierarchical
sheets, buses, differential pairs, a board with keepouts, a footprint with a
custom padstack.

**Not a single commit, and not a single session.** Every sub-item gets its own
entry in the tracker with its own evidence.

### 5. GerbView: the mapping dialog, and aperture-macro holes

**Gap.** Two named items (`docs/editor-status.md`): Gerber-to-PCB layer mapping
has no dialog, and an aperture macro with holes exports them solid.

**Done at E4:** map a multi-layer Gerber set through the dialog and compare the
resulting board to KiCad's, and a macro with a hole compared geometry-for-
geometry against `gerbview`'s output.

### 6. 3D Viewer and Project Manager: audit them as units

**Gap.** Neither has been audited. That is different from "they are missing" —
nothing is known about them.

**Done when** each has had the treatment the drawing sheet editor got: the frame,
its menus, its preferences pages and its file commands opened one by one against
a running KiCad, and every gap written down (an item may be "no gap"; that is a
finding too).

### 7. The `not ported` notes (≈150 across the engine)

**Gap.** Each is a comment where the implementation stops. Some are deliberate
and documented (the DXF general ellipse note is stale — the code is ported;
`SETTINGS_MANAGER`'s absence is a design choice, not a gap).

**Done when** each note has been classified as *deliberate* (with the reason) or
*open* (with a ticket), and the stale ones are gone. This is a sweep, not a
feature: it is worth doing because it is the cheapest way to find the next target
that nobody has named yet.

## What this contract does not cover

- **Features on KiCad master after 10.0.6** (7,059 commits: the MDW design
  workspace, API forward/back annotation, design blocks in the API, variants for
  rule areas, the resistor-divider calculator page, and more). The fork pins
  10.0.6 on purpose. When the pin moves, the catch-up is a new section here, not
  an exception.
- **The hosted services** (accounts, cloud projects, sharing). Removed by this
  fork deliberately; see `NOTICE.md`.
