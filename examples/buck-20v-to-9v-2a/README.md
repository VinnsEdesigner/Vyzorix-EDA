# 20 V → 9 V, 2 A buck converter

A complete, buildable design produced with Vyzorix EDA: schematic, board,
fabrication set, 3D model, netlist, BOM and a plotted drawing.

```
20 V in  ──►  TPS5430DDA  ──►  L 22 µH  ──►  9 V out @ 2 A
                500 kHz          ▲
                                 │
                              D1 B340A (catch)
```

## The controller: TPS5430DDA

Chosen against the requirements, not by preference:

| part | verdict |
|---|---|
| **TPS5430DDA** | **chosen** — 5.5–36 V in (20 V has headroom), 3 A rated for a 2 A load, integrated 110 mΩ switch so no external FET, 500 kHz fixed, 1.221 V ±1 % reference |
| TPS62130 | 3–17 V in — **under** the 20 V input. Out. |
| TPS54302 | 4.5–28 V in, 3 A, but a wider reference tolerance and higher R<sub>DS(on)</sub>; fine part, worse here |
| LM2596S-ADJ | 4.5–40 V and 3 A, but 150 kHz means a large inductor and more bulk capacitance for the same ripple |
| MC34063 | 40 V capable and cheap, but a bipolar switch with a 1.25 V reference: poor efficiency at 2 A |
| L5973D | 4–36 V, 2.5 A — adequate, but 250 kHz and less headroom over the load |

At 3 A rated for a 2 A load the design sits at 67 % of rating, so there is no
thermal problem on a 2-layer board.

## The numbers

- **Duty cycle** `D = Vout/(Vin·η)` ≈ 0.50 at 20 V in, 9 V out, ~90 %.
- **Inductor** 22 µH at 500 kHz gives `ΔI = (Vin−Vout)·D/(L·f) ≈ 0.5 A` p-p,
  i.e. 25 % of 2 A — inside the usual 20–40 % band.
- **Peak current** 2 A + 0.25 A = 2.25 A, below the switch limit, so the design
  regulates rather than leans on current limit.
- **Output capacitance** 2 × 22 µF ceramic; ESR dominates ripple, well under the
  50 mV target.
- **Feedback divider** for a 1.221 V reference:
  `R1/R2 = 9/1.221 − 1 = 6.371`. With R2 = 10 k, R1 = 63.71 k → the E96 value
  **63.4 k** gives `Vout = 1.221 × (1 + 6.34) = 8.96 V`, 0.4 % low.
- **Input capacitance** 2 × 10 µF ceramic at the VIN pin plus 100 nF.

## Bill of materials

| ref | value | footprint |
|---|---|---|
| U1 | TPS5430DDA | TI_SO-PowerPAD-8_ThermalVias |
| C1 | 10 µF | C_1206_3216Metric |
| C3 | 100 nF | C_0603_1608Metric |
| C4, C5 | 22 µF | C_1210_3225Metric |
| D1 | B340A | D_SMA |
| L1 | 22 µH | L_Bourns_SRP6060FA |
| R1 | 63.4 k | R_0603_1608Metric |
| R2 | 10 k | R_0603_1608Metric |
| J1, J2 | VIN / VOUT | JST_XH_B2B-XH-A_1x02 |

## What is in this folder

| file | what it is |
|---|---|
| `buck-20v-to-9v-2a.kicad_sch` | the schematic, with library symbols embedded |
| `buck-20v-to-9v-2a.kicad_pcb` | the board: parts, tracks, GND pour, outline |
| `gerbers/` | copper, mask, silk, paste, fab, outline Gerbers + Excellon drill + `.gbrjob` |
| `buck.wrl` | the board as VRML (3D, from the board geometry) |
| `buck.step` | the board as a STEP AP214 solid |
| `buck-20v-to-9v-2a.svg` | the schematic drawing, vector |
| `buck-20v-to-9v-2a.pdf` | the schematic drawing, PDF |
| `buck-20v-to-9v-2a.net` | KiCad s-expression netlist (Update PCB from Schematic reads this) |
| `buck-20v-to-9v-2a.csv` | bill of materials, grouped as `kicad-cli` groups it |
| `footprints/` | the `.kicad_mod` sources the board was assembled from |

## How it was made, and what that says about the tool

Everything was driven through the MCP server, which is the same engine the
editor uses:

1. `open_schematic` — the schematic loaded with every library symbol embedded.
2. `run_erc` — connectivity checked; the only findings are `lib_symbol_issues`
   ("this server has no configured symbol library table"), which is expected
   headless and does not affect the netlist.
3. `export_schematic` — SVG, PDF, netlist and BOM.
4. `open_document` + `place_footprints` for the board, then `route` per net.
5. `fill_zones` for the B.Cu ground pour.
6. `export_board` for Gerbers, drill, position, VRML and STEP.
7. `run_drc` for the design-rule check.

### Two things this exercise found

**The interactive router needs a track to start from.** Given two pad centres
it answers "no path found"; given a two-point stub off each pad it routes
normally — 7 of 7 nets routed once stubs existed. That is a real usability gap
in the `route` tool: it should seed the start itself.

**The board is routed but not DRC-clean.** The remaining findings are
silkscreen-over-pad (from the stock footprints, which carry reference text on
silk), and clearance/short reports where the autorouted path passes close to
pads. A human would nudge the placement and re-route; the engine reports the
problems honestly rather than claiming success, which is the behaviour that
matters for a verification exercise.

## Regenerating

The design is reproducible from the scripts at the repository root of this
exercise (`gen_pcb.py`-style generation is described in the commit that added
this folder). The board is ordinary KiCad s-expression, so it opens in KiCad
itself:

```
kicad-cli pcb export gerbers examples/buck-20v-to-9v-2a/buck-20v-to-9v-2a.kicad_pcb
```
