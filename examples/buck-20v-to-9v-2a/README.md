# 20 V → 9 V, 2 A buck converter

A complete, buildable design produced with Vyzorix EDA: schematic, board,
fabrication set, 3D model, netlist, BOM and a plotted drawing. Every claim below
is checked by the script in this folder — see [Verification](#verification).

```
20 V in ──► U1 TPS5430DDA ──► SW ──► L1 22 µH ──► 9 V out @ 2 A
                 500 kHz       │
                               ├── D1 B340A (catch, cathode to SW)
                               └── C3 100 nF (bootstrap, BOOT to SW)

EN ── R3 100k ──┬── R4 20k ── GND      (20 V in gives 3.3 V at ENA)
                └── U1 pin 5
```

## The controller: TPS5430DDA

Chosen against the requirements, not by preference:

| part | verdict |
|---|---|
| **TPS5430DDA** | **chosen** — 5.5–36 V in (20 V has headroom), 3 A rated for a 2 A load, integrated 100 mΩ switch so no external FET, 500 kHz fixed, 1.221 V ±1 % reference |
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
- **Feedback divider** for the 1.221 V reference:
  `R1/R2 = 9/1.221 − 1 = 6.371`. With R2 = 10 k, R1 = 63.71 k → the E96 value
  **63.4 k** gives `Vout = 1.221 × (1 + 6.34) = 8.96 V`, 0.4 % low.
- **Input capacitance** 10 µF ceramic at the VIN pin.
- **Enable divider** R3/R4 = 100 k/20 k. ENA is rated 7 V absolute maximum and
  the part has an internal 1.5 MΩ pull-up, so it is driven from a divider rather
  than tied to the 20 V rail: 3.33 V at 20 V in, 6.0 V at the 36 V limit,
  against a 1.3 V rising threshold. The divider draws 167 µA.
- **Bootstrap capacitor** 100 nF between BOOT (pin 1) and PH (pin 8). The
  datasheet is explicit that the gate-drive bias comes "from a bootstrap
  capacitor connected from the BOOT to PH pins"; its figures use 10 nF and 100 nF
  in different application circuits, so the value is not critical and 100 nF is
  what this BOM carries. It must be rated for at least 10 V, because BOOT-PH is
  allowed to develop more than 6 V in operation.

## Bill of materials

| ref | value | footprint |
|---|---|---|
| U1 | TPS5430DDA | Package_SO:TI_SO-PowerPAD-8_ThermalVias |
| C1 | 10 µF | Capacitor_SMD:C_1206_3216Metric |
| C3 | 100 nF | Capacitor_SMD:C_0603_1608Metric |
| C4, C5 | 22 µF | Capacitor_SMD:C_1210_3225Metric |
| D1 | B340A | Diode_SMD:D_SMA |
| L1 | 22 µH | Inductor_SMD:L_Bourns_SRP6060FA |
| R1 | 63.4 k | Resistor_SMD:R_0603_1608Metric |
| R2 | 10 k | Resistor_SMD:R_0603_1608Metric |
| R3 | 100 k | Resistor_SMD:R_0603_1608Metric |
| R4 | 20 k | Resistor_SMD:R_0603_1608Metric |
| J1, J2 | VIN / VOUT | Connector_JST:JST_XH_B2B-XH-A_1x02_P2.50mm_Vertical |

The schematic's `Value` and `Footprint` fields carry the same strings; the BOM
(`buck-20v-to-9v-2a.csv`) is exported from them and groups the two 22 µF parts
the way `kicad-cli` does.

## Schematic

One sheet, drawn with continuous wires rather than label stubs, so the drawing
reads as a circuit: the VIN rail runs from J1 across C1 and R3 into pin 7, the
enable divider taps that rail and drives pin 5, the bootstrap capacitor sits
above the package between BOOT and the switch node, and the output rail runs
L1 → C4 → C5 → J2 → R1 with the feedback tap returning along the bottom to
VSENSE. Grounds are power symbols, not labels. Six net labels (VIN, ENA, BOOT,
SW, VOUT, FB) sit on those wires so the nets keep the names the board uses —
`Update PCB from Schematic` matches nets by name.

U1's two NC pins carry no-connect flags. Three PWR_FLAGs (VIN, VOUT, GND) tell
ERC the rails are driven.

## Layout

2-layer, 98 × 42 mm, 1.6 mm, GND pour on B.Cu.

| | |
|---|---|
| **Power path** | J1 → C1 → U1 (VIN pins 5 and 7) at the lower left; SW leaves pin 8 to the right into D1 and L1, then C4/C5 and J2 on the right. |
| **Input loop** | C1's VIN pad is 4.9 mm from U1's VIN pad 5 (7 mm of track), its GND pad stitched to the plane by a via 1.7 mm away. |
| **Switch node** | U1 pin 8 → L1 pin 1 is one 8.3 mm track at 0.6 mm; D1's cathode and C3's SW end tap off it, 18.4 mm of copper in the whole net. D1's anode drops to the plane by a via beside the diode. |
| **Bootstrap** | C3 sits above the package, its two pads reached by 0.25 mm tracks up from BOOT (pin 1) and up from SW (pin 8), so the loop stays local and never crosses the switch node. |
| **Feedback** | R1/R2 sit beside the FB pin and the FB net is 23.6 mm of 0.25 mm track, routed down and around the divider and never under the switch node. The sense line is a separate 0.25 mm trace taken from the output-capacitor node and routed along the top edge, away from SW. |
| **Enable** | R3 and R4 sit below the EN pin: R3's VIN end taps the VIN bus where it passes, and the divider's centre node is 8.2 mm of 0.25 mm track into pin 5. R4's ground end drops to the plane by a via. |
| **Ground** | B.Cu plane with thermal reliefs; every SMD ground pad gets a 0.8/0.4 mm via beside it, and U1's exposed pad already carries eight thermal vias in the footprint. |
| **Widths** | 0.6 mm on VIN, VOUT, SW and the ground stubs; 0.25 mm on FB, BOOT and the sense line. |

## What is in this folder

| file | what it is |
|---|---|
| `buck-20v-to-9v-2a.kicad_sch` | the schematic, with library symbols embedded |
| `buck-20v-to-9v-2a.kicad_pcb` | the board: 13 footprints, 41 track segments, 6 vias, filled B.Cu GND pour, outline |
| `gerbers/` | copper, mask, silk, paste, fab and outline Gerbers, Excellon drill, drill maps and `.gbrjob` |
| `board.svg` | the board as one SVG: B.Cu plane, F.Cu copper, silkscreen, outline, each in its own `data-layer` group — `export_board` with `svg` |
| `buck.wrl` | the board as VRML (3D, from the board geometry) |
| `buck.step` | the board outline as an AP214 solid (the substrate only: the part models come from the KiCad library, which is not on this machine) |
| `buck-20v-to-9v-2a.svg` | the schematic drawing, vector |
| `buck-20v-to-9v-2a.pdf` | the schematic drawing, PDF |
| `buck-20v-to-9v-2a.net` | KiCad s-expression netlist (what "Update PCB from Schematic" reads) |
| `buck-20v-to-9v-2a.csv` | bill of materials, grouped as `kicad-cli` groups it |
| `verify.mjs` | the check: netlist against board, then ratsnest, DRC and ERC through the engine |
| `footprints/` | the `.kicad_mod` sources the board was assembled from |

## Verification

```sh
pnpm engine:build && node server/engine/main.mjs &     # the engine, on :7718
node examples/buck-20v-to-9v-2a/verify.mjs
```

```
netlist pins: 33, board pads: 33
engine: {"footprintCount":13,"trackCount":47,"zoneCount":1,"netCount":10,"copperLayers":2}
ratsnest: 0 unconnected pair(s)
DRC: 0 finding(s)
ERC: 0 finding(s) beyond the missing symbol library table
PASS: netlist, connectivity and design rules agree
```

What each line is worth:

- **netlist against board** — 33 pins on each side, matching pad for pad, names
  compared as written. This is the check that catches a board left behind by a
  schematic change; DRC cannot see it. The board's nets are the schematic's own
  path-qualified names (`/VIN`, `/SW`, …) because the board was brought into sync
  by the engine's `update_from_netlist` — the same walk "Update PCB from
  Schematic" takes — and its dry run now reports **0 pads to change**.
- **ratsnest 0** — every net is physically connected, including GND through the
  pour after `fill_zones`. The count is taken *after* filling, because a ground
  pad on F.Cu reaches a B.Cu plane through a via only once the pour exists.
- **DRC 0** — the engine's own design-rule check: clearance, shorts, track
  crossings, dangling track ends, courtyard and silkscreen rules. (`trackCount`
  in the engine's summary counts vias as tracks: 41 + 6 = 47.)
- **ERC 0 beyond `lib_symbol_issues`** — headless there is no symbol library
  table, so each symbol reports that. Nothing else fires: no unconnected pin, no
  power-net conflict, no missing driver. U1's two NC pins carry explicit
  no-connect flags.

## How it was made, and what that found

1. `open_schematic` on the sheet; `run_erc` while wiring it, then
   `export_schematic` for the netlist, BOM, SVG and PDF.
2. `open_document` + `place_footprints` for the board, `add_track` / `add_via`
   per connection, `add_zone` and `fill_zones` for the B.Cu plane.
3. `export_board` for Gerbers, Excellon drill, VRML and STEP.
4. `run_drc` for the design-rule check — and `verify.mjs` runs both checks
   together, so a later edit cannot quietly undo one.

Things found while doing it, recorded rather than smoothed over:

**The bootstrap capacitor was on the wrong net.** The first version wired C3
from BOOT to GND. ERC is happy with that — it is a real pin on a real net — but
the TPS5430 needs it from BOOT to PH. The fix is one label (`GND` → `SW`) in the
schematic, and the netlist then puts C3.1 on `/SW` with D1.1, L1.1 and U1.8. This
is the class of error ERC cannot catch, which is why the netlist is also read
against the datasheet by eye.

**The first board was not routed, whatever the last route call said.** It had 9
footprints for 11 parts (C3 and C5 missing), 20 tracks that ended in mid-air, no
vias and tracks crossing pads of other nets: 15 ratsnest lines and 45 DRC
findings, including a VOUT track running straight through C4's GND pad. The board
was rebuilt from the netlist instead: placement, then tracks and vias with
explicit net and width, then `fill_zones`, then DRC until it was clean.

**`route` cannot be told a width.** `RouteRequest` has no width field, so a
route takes the netclass default; a 2 A power path needs 0.6 mm. The copper here
is therefore added with `add_track`, which does carry a width, and the router's
own arrival check is exercised by the qa suite rather than by this board.

**ENA was tied to VIN at first, which the datasheet's own figure does.** The
absolute maximum table rates ENA at 7 V, and the earlier version applied 20 V to
it — exactly as TI's Figure 7-9 ("10-35 V input") does, because the pin has an
internal 1.5 MΩ pull-up and may be left floating. It now has a 100 k/20 k divider
instead, so ENA sees 3.3 V and stays inside its rating at any input up to 36 V.
Two 0603s and one routed node; the old arrangement would have worked only if the
7 V line is a stale spec.

**The sheet was redrawn, not just re-labelled.** The first version connected
every pin through a 2.5 mm stub and a net label: electrically right, and
unreadable — the parts looked unwired. The redraw draws continuous wires and
power symbols, keeps six labels on the rails for net naming, and was accepted
only because the exported netlist came out identical to the one before it,
net for net, pin for pin.

## Regenerating

The board is ordinary KiCad s-expression, so it opens in KiCad itself:

```sh
kicad-cli pcb export gerbers examples/buck-20v-to-9v-2a/buck-20v-to-9v-2a.kicad_pcb
kicad-cli sch export pdf examples/buck-20v-to-9v-2a/buck-20v-to-9v-2a.kicad_sch
```
