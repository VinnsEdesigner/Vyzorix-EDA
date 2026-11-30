# The extension contract — Allegro-class targets

What this fork still owes to reach Allegro-class constraint-driven design, what
"done" means for each target, and the evidence each must reach. This sits beside
`docs/parity-contract.md`: that one is parity with KiCad 10.0.6, this one is the
extension beyond it. Read `AGENTS.md` first; its central-value rule and
verification discipline apply here unchanged.

## How to read this

Each target has an id (the number from the request), a **status**:

| | meaning |
|---|---|
| **Have** | already in the port; the target is to expose or extend it, not build it |
| **Build** | this contract's work |
| **Defer** | deliberately not built; the reason is given, and a smaller version may exist |

and the **evidence level** it must reach (below). A target is not done because it
"looks right"; it is done at the level it names.

## Evidence levels

Reused from `docs/parity-contract.md`.

| | evidence | what it cannot catch |
|---|---|---|
| **E0** | the model and its serialisation, unit-tested | anything about a real board |
| **E1** | code read against the pinned source | a control that renders but is never reached |
| **E2** | engine tests against a real KiCad oracle | whether the UI reaches the engine |
| **E3** | the UI compared against a running KiCad, by a person or measurement | a field that displays and is then discarded |
| **E4** | driven end to end, output compared to real KiCad's | nothing known |

**This environment has no KiCad GUI.** Every target that needs E3/E4 is marked
so; the code and E0–E2 work can land here, the live comparison cannot.

## The one rule that outranks the rest

**The constraint set is the single source of truth.** DRC, the router, the
length tuner, the fanout tool and every SI/PI consumer read the constraint
object, never a local literal and never a second copy. This is the central-value
rule applied to constraints. A feature that adds a second place a rule lives is
not accepted, however well it works.

New data goes in a **sidecar** (`<project>.vyz_constraints`, JSON, versioned),
not in `.kicad_pro` or `.kicad_pcb`, so a board stays openable by KiCad and the
sidecar can carry what KiCad cannot express. Unknown keys are preserved on a
round trip, as the jobset reader does.

## The data model (shared by every target below)

```
ConstraintSet { version: 1, rules: ConstraintRule[], netclassAssignments }
ConstraintRule {
  id, name, enabled, priority,
  scope: { kind: class|net|bus|diff_pair|match_group|pin_pair, value },
  values: {
    trackWidth?, clearance?, diffPairGap?, diffPairUncoupled?,
    targetImpedance?, lengthMin?, lengthMax?, skew?, viaCountMax?,
    layers?: string[], diffPairPartner?
  },
  source: 'user' | 'imported' | 'preset'
}
```

Resolution: the most **specific** matching scope wins (pin_pair > diff_pair >
match_group > bus > net > class), and a higher `priority` breaks a tie. Every
consumer calls one resolver; none re-implements the order.

Mapping to DRC (the only writer of `.kicad_dru`): `class` → `A.hasExactNetclass`;
`diff_pair` → `A.inDiffPair` / `AB.isCoupledDiffPair`; `pin_pair` →
`A.fromTo('U1','U2')`; `net`/`bus`/`match_group` → a generated netclass plus a
`netclassAssignments` entry. Constraint types used: `track_width`, `clearance`,
`diff_pair_gap`, `diff_pair_uncoupled`, `length`, `skew`, `via_count`,
`diff_pair_intra_skew` (`pcbnew/drc/drc_rule_parser.ts`).

---

# Group 1 — Constraint core

**Landed (2026-11-30, E0 + E2):** the constraint model, the resolver, the
sidecar reader/writer, the CSV round trip and the `.kicad_dru` generator —
`common/constraints/{constraint_model,constraint_file,constraint_csv,constraint_to_drc}.ts`,
21 tests. Every generated `.kicad_dru` is fed back through the ported
`parseDrcRules`, so a rule that would not load fails the test.

The engine side is `server/engine/constraints.ts`: `ApplyConstraints` turns a
sidecar into the session's DRC rules (appended to the project's own), and
`GetConstraintReport` resolves every net against its netclass and the set. An
engine test proves it end to end: applying a 5 mm `Default` clearance finds more
violations than the baseline and clearing restores the count. This is the data
and engine side of targets 1, 2, 7 and 8.

**The panel (2026-11-30, E1 + model tests).** `pcbnew/dialogs/dialog_constraint_manager.tsx`,
opened from **Inspect ▸ Constraint Manager…** in the PCB editor. It edits the
rules in a table (scope, clearance, width, gap, length, skew, vias, impedance,
enabled, remove), adds rules, imports/exports the sidecar and CSV, shows every
net's effective values with its netclass, and previews/downloads the generated
`.kicad_dru`. The per-net model is `pcbnew/constraints/constraint_board.ts`,
shared with the engine so the panel and a headless run cannot disagree. The
panel is a fork extension with no upstream layout to compare against; its
evidence is the code (E1) and the model tests, and the live electrical feedback
(target 3) is the next step.

## 1. Real Constraint Manager panel — **Build**, E2 (UI E3)
**Have:** the checkers. `pcbnew/drc/drc_test_provider_matched_length.ts` already
raises `DRCE_LENGTH_OUT_OF_RANGE`, `DRCE_SKEW_OUT_OF_RANGE`,
`DRCE_TOO_MANY_VIAS`; `drc_test_provider_diff_pair_coupling.ts` checks coupling;
`drc_rule_parser.ts` accepts the constraint vocabulary.
**Gap:** no single place a person edits the rules; no impedance/topology/partner
fields; no CSV.
**Requirements**
- R1. A docked panel lists every net with its effective values, and the rule
  that supplied each.
- R2. Every cell is editable; a change updates the constraint set and the DRC
  rules it generates, with no second store.
- R3. Import/export the set as CSV and as the sidecar JSON; a round trip is
  byte-stable and preserves unknown keys.
- R4. The panel shows *why* a value is what it is (scope + priority).
**Acceptance:** a set edited in the panel produces the expected `.kicad_dru`
(E2); a CSV round trip is exact (E0).

## 2. Hierarchical constraints — **Build**, E2
**Have:** netclass, plus DRC rules with conditions (one effective level).
**Gap:** the five override levels and their resolution order.
**Requirements**
- R1. The six scopes above resolve in the stated order, with `priority` as the
  tie-break; a test pins each pair of levels.
- R2. A broader rule is inherited by a narrower one that sets only some values
  (field-level merge, not whole-rule replace).
- R3. Resolution is deterministic and has no dependence on rule order in the
  file.
**Acceptance:** the resolver returns the same effective values for a shuffled
file (E0).

## 3. Live DRC while routing — **Build**, E2 (UI E3)
**Have:** the router respects clearance (`pns_router`), and the DRC providers are
callable. **The nuance the request gets wrong:** stock KiCad already checks
*clearance* live during push-and-shove; what it does not check live is the
**electrical** constraint (length, skew, impedance, via count).
**Requirements**
- R1. Live *electrical* feedback during a drag: current length, delta to
  target, skew, via count, for the routed net and its match group.
- R2. A budget: the check is incremental and cached, and the p95 per drag event
  is **≤10 ms** on the buck board at 4 copper layers, measured, not asserted.
- R3. A violation colours the trace and names the rule; it never blocks input
  for more than one frame.
- R4. Clearance behaviour is unchanged (regression-tested).
**Acceptance:** an engine test drives a drag that crosses a length limit and
asserts the violation; a benchmark records the p95 (E2).

**Landed (2026-11-30, E2 for the engine half; the UI half is E3 and not done
here — this environment has no KiCad GUI, and the fork's own drag tool is the
client that will call these RPCs).**

- `pcbnew/constraints/live_electrical.ts` — the tracker. The numbers come from
  `BOARD::GetLengthCalculation()`, the same `LENGTH_DELAY_CALCULATION` the
  matched-length provider uses, with that provider's own optimisations
  (`drc_test_provider_matched_length.cpp:641-646`), so the live number and the
  DRC number cannot disagree about what a length *is*. Violations are built with
  the ported `DRC_ITEM` (`DRCE_LENGTH_OUT_OF_RANGE`, `DRCE_SKEW_OUT_OF_RANGE`,
  `DRCE_VIA_COUNT_OUT_OF_RANGE`), so their wording is the report's wording, and
  each carries the rule's name, its id, the board's severity for the code, and
  the uuids of the net's items — what a view colours.
- **Incremental and cached**, stated precisely: the unit of work is a net. One
  `begin()` walks the board; a drag event calls `setPreview` for the one net
  whose geometry changed, and every other net (the match group's members
  included) keeps its cached answer. A net whose geometry did not change is not
  recalculated at all. The impedance is a function of (layer, width) and is
  calculated once per pair and cached, because a drag cannot change it.
- The preview is not on the board — the router keeps it in a branch of its node
  and commits on release — so `pcbnew/router/drag_headless.ts` exposes it:
  `preview()` returns the board items the branch overrode (via
  `PnsItem.parent()`) and the segments standing in for them, and the tracker
  substitutes one for the other.
- The engine surface is three RPCs, `StartDrag` / `DragTo` / `FinishDrag`
  (`server/engine/drag.ts`), because that is what the tool does:
  `ROUTER_TOOL::performDragging` is `StartDragging`, the motion arm, and the
  click's `fixRoute`. `FinishDrag` re-reads the board after the commit and
  reports `drift` = post-commit length − last preview length, so the preview and
  the board are proven to agree rather than assumed to.
- **Measured**, on the buck board raised to 4 copper layers through
  `UpdateSettings.copper_layers` (Board Setup's own setting): 200 drag events
  back and forth across a 1–5 mm span, **p50 1.1 ms, p95 1.5 ms, worst 5.7 ms**,
  each measured around the whole RPC (so transport included, which is stricter
  than the budget's terms). `engine.test.mjs` asserts p95 ≤ 10 ms.
- **Impedance is reported, never failed.** KiCad 10 has no impedance constraint:
  `DRC_CONSTRAINT_T` (`pcbnew/drc/drc_rule.h`) has no impedance entry, and a
  tuning profile carries only `m_TargetImpedance`
  (`include/project/tuning_profiles.h:155`) with no tolerance to compare
  against. So the feedback reports the calculated Z0, the target and the
  difference, and raises no violation — a tolerance invented here would be a
  local literal. The Z0 comes from the ported line calculators through the
  panel's own stackup-to-parameters mapping
  (`pcbnew/dialogs/panel_setup_tuning_profile_info.ts`, whose `analyse*Z0` keep
  the number `calculateSingle*`'s DELAY branch computes and discards); a track on
  an outer layer is a microstrip, one on an inner layer a stripline between its
  two neighbouring planes (`pcbnew/constraints/track_impedance.ts`).
- Tests: 12 in `qa/unittests/pcbnew/constraints/live_electrical.test.ts` (the
  calculator's own length, each violation, the group's skew target, impedance
  reported and not failed, the cache and the incremental count, zero drift, a
  real headless drag whose commit matches its preview) and 5 in
  `server/engine/engine.test.mjs` (a drag across a 86 mm limit on an 85.275 mm
  net, a cancelled drag, clearance unchanged during and after a drag, the p95
  budget, and a DRC run that reports the same length violation the live
  feedback did). Mutants killed: the length comparison inverted, the
  cached-geometry early return removed, `preview()` returning no replaced items,
  the engine skipping `setPreview`.

**Found while doing this, and still open (it belongs to targets 1/2, not here):**
a `net`/`bus`/`match_group`-scoped rule reaches DRC as a generated netclass
(`VYZ_<id>`) plus a `netclassAssignments` entry, and the engine never applies
that entry, so the generated rule's `A.hasExactNetclass('VYZ_<id>')` matches
nothing and DRC reports no violation at all. Applying it in the session is not
enough either: a net with a label assignment resolves to a *composite* netclass
whose name is `VYZ_<id>,Default` (the default is merged in to complete the
parameter set), and `hasExactNetclass` compares the name exactly — upstream's
own comparison (`pcbexpr_functions.cpp:1516`) does the same. Either the
generated condition has to be composite-aware (or use `hasNetclass`), or the
assignment has to be written where the re-parsed DRC board reads it. The
class-scoped form is the one proven end to end, and the target-3 DRC-agreement
test uses it for that reason.

## 4. Cross-probing schematic ↔ PCB — **Have + extend**, E2/E3
**Have:** `common/kiway.ts`, `common/mail_type.ts`, and cross-probe code (23
files).
**Gap:** the fork's browser split must route the message through the engine, and
pin-level zoom must be wired.
**Requirements**
- R1. Net/component/pin selection in either editor highlights the other, through
  a KIWAY mail message (not a manual search).
- R2. Pin selection zooms the PCB to the pad.
- R3. The engine session is the source of truth for the mapping.
**Acceptance:** engine test drives a select and asserts the echoed target (E2).

## 5. Pin-delay database — **Build (small)**, E2
**Have:** `pcbnew/pad.ts` carries `m_lengthPadToDie` and `m_delayPadToDie`; the
length report totals both (`drc_length_report.ts`).
**Gap:** import and editing; the manager does not show it.
**Requirements**
- R1. Import a CSV of `ref,pin,length_mm,delay_ps` into pad fields; a missing
  pad is reported, not guessed.
- R2. Length tuning and the length report subtract the pad-to-die delay.
- R3. The constraint panel shows the per-pin value.
**Acceptance:** a CSV import changes the reported total by the exact delay (E2).

## 6. Topology templates — **Build**, E0/E2
**Gap:** no topology concept.
**Requirements**
- R1. Fly-by, T-branch, clamshell, daisy-chain as data (order + branch points),
  not code paths.
- R2. Applying a template creates the match groups, the pin-pair rules and the
  length order for the selected nets.
- R3. The template is stored in the sidecar so it round-trips.
**Acceptance:** applying Fly-by to four chips yields the expected match groups
and rules (E0), and the rules appear in `.kicad_dru` (E2).

## 7. Match-group manager — **Build**, E2
**Have:** the matched-length checker.
**Gap:** the group as a first-class object and the live delta table.
**Requirements**
- R1. Create a group, add/remove nets, set tolerance; stored in the sidecar.
- R2. The panel shows each member's length and its delta to the longest, live.
- R3. Generates `length`/`skew`/`via_count` DRC constraints for the group.
**Acceptance:** the generated rule names every member and the tolerance (E2).

## 8. Impedance auto-recalc — **Build**, E2
**Have:** stackup model (84 files) and impedance formulas (24 files).
**Gap:** changing the stackup does not propose new widths.
**Requirements**
- R1. On a stackup change, compute the width that restores each net's target
  impedance, using the ported formulas.
- R2. Present a confirmation listing old→new width per netclass; apply writes
  the constraint set and the netclass.
- R3. Never change a width silently.
**Acceptance:** a stackup change yields the expected width within 1 µm of the
calculator (E2).

## 9. Stackup library — **Build**, E0/E2
**Gap:** no preloaded fab stackups.
**Requirements**
- R1. Data-only entries (material, εr, copper weight, prepreg, impedance table),
  each cited to the fab's published stackup.
- R2. Loading one sets the stackup and the impedance targets, and records the
  source.
- R3. A stackup that cannot be cited is not shipped.
**Acceptance:** loading JLCPCB 6-layer yields the documented layer table (E0).

## 10. Allegro constraint import — **Defer** (read-only mapping only)
**Reason:** `.dcf` and the electrical half of `.brd` are proprietary and
partially reverse-engineered; an importer that guesses a rule is worse than one
that refuses. The KiCad Allegro importer (`pcbnew/pcb_io/allegro/`) stays the
only path, and it imports physical constraints only. A future target may map the
*physical* subset it does read into this constraint set.

---

# Group 2 — High-speed routing

## 11. Auto delay tuning — **Build**, E2
**Have:** the interactive tuner.
**Requirements**
- R1. Select a net, set a target, and the tool adds a serpentine that reaches
  it; the result is a real track edit, undoable.
- R2. Single-ended and both halves of a pair are tuned together.
- R3. The tuner refuses a target it cannot reach within the available space.
**Acceptance:** a tuned net's measured length is within 1 µm of target (E2).

## 12. Diff-pair phase tuning — **Build**, E2
**Requirements**
- R1. Detect intra-pair skew at bends and vias; add compensation to the short
  half.
- R2. Runs during routing, and is idempotent (a second pass adds nothing).
**Acceptance:** a pair routed around two bends ends within the tolerance (E2).

## 13. Serpentine control — **Build**, E2
**Have:** tuning patterns.
**Requirements**
- R1. Amplitude, gap, max turns, max length are settings.
- R2. A self-crosstalk check rejects a gap below the computed limit and says
  which limit.
**Acceptance:** a too-tight serpentine is refused with the computed minimum (E2).

## 14. Auto fanout for BGA — **Build**, E2
**Gap:** no fanout.
**Requirements**
- R1. Dog-bone and via-in-pad modes; via size/type, escape direction, layer.
- R2. Respects keepouts, courtyards and other components; a ball it cannot
  escape is reported.
- R3. Deterministic for the same input.
**Acceptance:** a 64-ball test BGA fans out fully; the count and escapes match a
golden (E2).

## 15. Via-in-pad + backdrill — **Build**, E2
**Have:** backdrill (26 files).
**Gap:** automatic depth and stub warnings.
**Requirements**
- R1. Compute backdrill depth from the signal's last layer.
- R2. Warn when a high-speed net's stub exceeds the configured limit (default
  0.3 mm, a setting).
- R3. The drill file carries the depth.
**Acceptance:** a via ending on L3 gets the expected depth (E2).

## 16. Teardrop routing — **Have**, E2
**Have:** built-in teardrop generation (67 files).
**Requirements:** R1. Expose it in the manager for high-speed nets; R2. settings
for size/shape; R3. applied to vias and pads. (No new engine work.)

## 17. Neck-down routing — **Build**, E2
**Gap:** no automatic neck-down.
**Requirements**
- R1. A per-BGA rule: narrow inside the escape region, widen outside.
- R2. The narrow section's length is computed so the average impedance holds.
- R3. The transition is a real track edit.
**Acceptance:** a necked trace's average impedance is within 2% of target (E2).

## 18. Layer-change optimization — **Build**, E2
**Requirements**
- R1. When a via is placed, propose the target layer with the shortest stub.
- R2. Show stub length and an estimated reflection; accept or ignore.
**Acceptance:** the proposal matches a brute-force stub computation (E2).

## 19. Bus length tuning — **Build**, E2
**Requirements**
- R1. Select a bus/match group, set a target, tune all members with progress.
- R2. A table shows length, target and delta per member.
- R3. A member that cannot be tuned is reported, and the rest still tune.
**Acceptance:** a 16-net bus reaches the target set (E2).

## 20. Constraint-aware push-and-shove — **Build**, E2
**Have:** push-and-shove respecting clearance.
**Requirements**
- R1. The shove loop consults the constraint set for length/skew, not only
  clearance.
- R2. A push that would break a rule stops and names it.
- R3. Clearance-only behaviour is unchanged when no electrical rule applies.
**Acceptance:** a shove across a length limit is refused with the rule name (E2).

---

# Group 3 — SI / PI

## 21. Fast SI engine — **Build**, E2
**Gap:** nothing.
**Requirements**
- R1. 2D RLGC extraction per cross-section plus S-parameters; **CPU**, cached,
  deterministic.
- R2. One net in **≤0.5 s**, a full DDR bus in **≤20 s** with a warm cache, on a
  named reference machine; both measured and recorded.
- R3. The result carries its inputs (stackup, width, spacing, length) so it can
  be invalidated when any changes.
- R4. No FDTD in the daily path; full-wave is target 25 only.
**Acceptance:** a microstrip and a stripline cross-section match a published
closed-form within 5% (E2).

## 22. Eye diagram viewer — **Build**, E2 (UI E3)
**Requirements**
- R1. Eye height, width, jitter and a pass/fail mask, from the SI result.
- R2. A failing net is flagged in the PCB view.
- R3. The mask and thresholds are settings, cited to the standard used.
**Acceptance:** a known-good and a known-bad channel produce pass and fail (E2).

## 23. Crosstalk analyzer — **Build**, E2
**Requirements**
- R1. Victim plus up to two aggressors; NEXT and FEXT in dB.
- R2. A spacing suggestion is computed, not guessed, and shown with the
  expected improvement.
**Acceptance:** NEXT/FEXT match a reference solver within 3 dB (E2).

## 24. S-parameter viewer — **Build**, E2 (UI E3)
**Requirements**
- R1. Plot S21 and S11 from 1–20 GHz with a data-rate marker and a pass line.
- R2. Values come from the cached SI result.
**Acceptance:** the plotted points equal the engine's S-parameters (E2).

## 25. OpenEMS validation — **Build (CPU)**, E2
**Requirement — the mandated inclusion.** OpenEMS is **CPU** FDTD; there is no
GPU path to promise.
- R1. A "Validate" action runs OpenEMS on a bounded window around one net, in a
  background job, and compares its S-parameters to the fast result.
- R2. A difference above the configured threshold updates the fast model and
  records why.
- R3. The job is cancellable and never blocks the editor.
- R4. **≤60 s** for a 5 mm window on the reference machine, measured.
**Acceptance:** a known structure's OpenEMS and fast S21 agree within the
threshold, and a disagreement triggers the update (E2).

## 26. PI engine — **Build (CPU)**, E2
**Requirement — the mandated inclusion.** FastHenry with multipole is **CPU**;
the target is **≤3 s per power net**, measured.
**Requirements**
- R1. Simulate droop for a named power net from a current-step profile.
- R2. Report droop in mV and pass/fail against the net's limit.
- R3. Cached per (stackup, plane geometry, load profile).
**Acceptance:** a two-plane test case matches an analytic estimate within 10%
(E2).

## 27. Decoupling-cap optimizer — **Build**, E2
**Requirements**
- R1. Compute target impedance; simulate the current placement; propose
  removals/additions with the resulting impedance curve.
- R2. A proposal is a diff a person applies, never an automatic edit.
**Acceptance:** a synthetic 10-cap network yields the expected resonant fix (E2).

## 28. IR-drop viewer — **Build**, E2 (UI E3)
**Requirements**
- R1. A voltage heatmap over the plane, with the value at a point.
- R2. A warning at the configured limit (20 mV / 15 mV presets, settings).
**Acceptance:** a known plane's drop matches a mesh reference within 5% (E2).

## 29. EMI predictor — **Build (first pass)**, E2
**Requirements**
- R1. Loop area per high-speed net; radiated estimate at 1/2/3 GHz.
- R2. A warning with the loop and the suggested return-path move.
- R3. The estimate states its model and its limits.
**Acceptance:** loop area matches a geometry check exactly (E2).

## 30. IBIS integration — **Build**, E2
**Gap:** no parser.
**Requirements**
- R1. Parse IBIS driver strength, rise time and clamps; a malformed file is
  rejected with the line.
- R2. Use the model in the eye simulation; a missing model warns and uses a
  documented 50 Ω default, never invented data.
**Acceptance:** a vendor IBIS parses to the expected corner values (E2).

---

# Group 4 — Power, thermal, RF, manufacturing

## 31. Auto power-plane split — **Build (assisted)**, E2
**Requirements**
- R1. Propose plane regions per net from the netlist with clearance and current
  width; a person accepts or edits.
- R2. Check each region's copper width against its current.
**Acceptance:** a four-rail test board yields the expected regions (E2).

## 32. Thermal viewer — **Build (first pass)**, E2
**Requirements**
- R1. 2D steady-state map from power per component, copper weight, ambient.
- R2. Warn above the configured limit; state the model's limits.
**Acceptance:** a single-source case matches an analytic spread (E2).

## 33. RF shape routing — **Build**, E2
**Requirements**
- R1. Curved and mitred routing modes; CPW mode with computed ground spacing
  from the impedance target.
- R2. The geometry is a real track edit.
**Acceptance:** a CPW trace's computed gap matches the calculator (E2).

## 34. Antenna keepout — **Build**, E2
**Requirements**
- R1. Draw a zone, set clearance; DRC fails on any copper/component/shield
  inside.
**Acceptance:** a violating part is flagged with the zone's rule name (E2).

## 35. Via stitching — **Build**, E2
**Gap:** none in the port.
**Requirements**
- R1. Spacing, distance-to-trace, pattern; place and update with the trace.
- R2. Generated vias are real board items, undoable.
**Acceptance:** a stitched run's via count and pitch match the settings (E2).

## 36. Copper-pour optimization — **Have + extend**, E2
**Have:** zone filler.
**Requirements:** R1. Auto re-pour on a trace move (debounced); R2. thermal-relief
settings; R3. no manual re-pour step.

## 37. BOM + variant manager — **Have + extend**, E2
**Have:** variants in the netlist/board and the jobset BOM.
**Gap:** one master project generating per-variant BOM and fabrication set.
**Requirements**
- R1. Define variants and per-component population; one master.
- R2. Generate BOM and jobset output per variant.
**Acceptance:** two variants produce two BOMs with the expected differences (E2).

## 38. DFM check — **Build**, E2
**Requirements**
- R1. Fab rule packs (data, cited) run before Gerber export.
- R2. A report names each failing rule and the item.
**Acceptance:** a board violating JLCPCB's minimum drill is flagged (E2).

## 39. DFA check — **Build**, E2
**Requirements**
- R1. Component-to-component clearance, height vs nozzle, orientation.
- R2. A warning names the pair and the limit.
**Acceptance:** a 0402 under a BGA keepout is flagged (E2).

## 40. Library manager — **Build (local first)**, E2
**Requirements**
- R1. Search local libraries; download footprint/3D/IBIS with the datasheet
  linked.
- R2. A downloaded part records its source; a licence-restricted part is
  refused.
**Acceptance:** a local search returns the part with its linked files (E2).

---

# Group 5 — Team and interchange

## 41. Multi-user section locking — **Defer**
**Reason:** merging s-expression board edits is unsolved; this is a
server-authoritative collaborative editor (OT/CRDT), a separate product. A
half-version that "locks a rectangle" and merges on save would corrupt boards,
which is worse than no feature. Not built.

## 42. Datasheet importer — **Build (assisted only)**, E2
**Requirements**
- R1. Extract candidate rules from a datasheet PDF with the page and quote
  beside each.
- R2. Every candidate is a **draft** a person confirms; nothing is written to the
  constraint set unconfirmed.
- R3. A rule with no citation is not offered.
**Acceptance:** a known datasheet yields the expected candidates with page
numbers, and none are applied automatically (E2).

## 43. Gerber reverse — **Build (assisted only)**, E2
**Requirements**
- R1. Infer width/spacing from a Gerber and propose constraints with the
  measurement that produced them.
- R2. Draft-only, as 42; a proposal states its confidence.
**Acceptance:** a known Gerber yields the measured width within one grid step
(E2).

## 44. 3D viewer with SI overlay — **Build (after 21/22)**, E2 (UI E3)
**Requirements:** R1. Colour traces in 3D by eye result; R2. the overlay reads
the same cached SI result as the panel.

## 45. Cloud cache — **Build**, E2
**Requirements**
- R1. An optional shared cache keyed by the SI inputs; a hit returns in ≤10 ms.
- R2. A miss and a hit are indistinguishable in the result.
**Acceptance:** a second client gets the first client's result (E2).

## 46. Allegro file export — **Defer**
**Reason:** Allegro's format is proprietary, and import is not a reversible
spec: KiCad's importer is read-only and partial, so an exporter derived from it
would emit a file Allegro cannot trust. This is a legal and reverse-engineering
project, not a port. Not built.

---

# Mandated inclusions (explicit)

## Live DRC, the nuance (target 3)
Stock KiCad already checks **clearance** live in push-and-shove. The gap is
**electrical** live feedback. This contract therefore requires:
- length / skew / via-count / impedance feedback during a drag;
- **p95 ≤10 ms per drag event** on the buck board at 4 layers, measured;
- incremental, cached computation, never a full-board DRC per frame;
- clearance behaviour unchanged, with a regression test.

## OpenEMS / FastHenry on CPU (targets 25, 26)
Neither is GPU-accelerated in a way this project can promise. The targets are
**CPU** and measured:
- OpenEMS validation: **≤60 s** for a 5 mm window on the reference machine.
- FastHenry PI: **≤3 s per power net**.
Both run as background jobs, are cancellable, and record their timing and
inputs with the result. A result without its inputs is not cached.

---

# Sequencing

| tier | targets | why |
|---|---|---|
| **0** | the data model + resolver + sidecar + DRC generator (1, 2, 7, 8 data side) | everything else reads it |
| **1** | 3, 5, 11, 12, 19, 20, 9, 35, 38 | high value, reuses existing checkers/tools |
| **2** | 6, 14, 15, 17, 18, 21–24, 26–28, 30, 32, 33, 34, 36, 37, 39, 40 | large but tractable |
| **3** | 25, 29, 31, 42–45 | needs tier 2, or is assisted-only |
| **deferred** | 10, 41, 46 | reasons above |

# Definition of done

A target is done when:
1. its behaviour is pinned by a test that fails when the code is mutated;
2. `biome check . --diagnostic-level=error` is 0, `pnpm -r typecheck`,
   `pnpm -r test` and `pnpm -C designer build` are green;
3. every value, string and table is cited to the pinned source, the manual, or a
   measurement;
4. the constraint set, not a second store, is what it reads and writes;
5. `docs/editor-status.md` records the evidence level reached.
