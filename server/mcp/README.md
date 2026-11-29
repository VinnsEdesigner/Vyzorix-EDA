# `vyzorix-mcp` — the engine, as an MCP server

A model can design on Vyzorix today. This is the door.

## Run it

```sh
pnpm mcp:build                       # bundle (1.6 MB, no runtime install)
node server/mcp/bundle.mjs --engine http://127.0.0.1:7718
```

It speaks MCP over **stdio**, which is what a host launches. Point yours at it:

```jsonc
// Claude Code
"mcpServers": { "vyzorix": { "command": "node",
  "args": ["/path/to/vyzorix-eda/server/mcp/bundle.mjs"] } }
```

`--engine` (or `VYZORIX_ENGINE_URL`) names the engine server. It does **not**
start one — the supervisor owns processes, and a tool adapter that spawned things
would be a second supervisor.

## Tools

| | |
|---|---|
| `open_document` | Open a board from text; returns a session id and a summary |
| `list_documents` / `close_document` | What is open, and tidy up |
| `read_document` | The whole board as KiCad s-expression text |
| `read_skeleton` | Layers, stackup, settings, and every net with the **code** an edit needs — a few KB, no items |
| `read_region` | Items in a rectangle; the cheap way to read a large board |
| `find_items` | Items by **what they are** — types, refs, pads, nets, layers, a region |
| `read_ratsnest` | Unconnected pairs in a region |
| `add_track` / `add_via` | Add copper, on the net you name |
| `move_items` / `delete_items` | By KiCad UUID |
| `undo` / `redo` | One tool call is one undo step |
| `save_document` | The result, as a file would be written — and, for a board, the `.kicad_pro` the rules live in |
| `run_drc` | Violations, with severity, rule, position and the **exclusion key** that silences just that one |
| `read_settings` | Netclasses, every DRC rule's severity, the board minimums |
| `update_settings` | Set a netclass and the nets it owns, a rule to ignore, a minimum, or exclude/include one violation |

### Capabilities the engine *solves*

These are not "apply this operation" — the engine works them out:

| | |
|---|---|
| `place_footprints` | Place by **reference** ("C101"), not UUID; one undo step for the batch |
| `route` | Route between two points on a layer at the width you ask for (0.6 mm for a power run) — the same interactive router the editor uses, walkaround then shove; a route that cannot arrive leaves the board untouched |
| `add_zone` | A copper zone from an outline |
| `fill_zones` | Pour copper into every zone |
| `update_from_netlist` | **Update PCB from Schematic**, and its dry run as a check: every pad gets the net the netlist says, nets the board lacks are added, and a part the board has not got can be sent as `.kicad_mod` text. The dry run is the comparison DRC cannot make — a pad on the wrong net clears perfectly |
| `update_settings` + `run_drc` | The pair that makes a rule real: tighten a netclass clearance to 0.3 mm and the next DRC checks 0.3 mm. Ignore a rule and it stops being reported; `run_drc` prints the exclusion key with each finding, so one violation can be silenced (`exclude`) and brought back (`include`) without demoting its whole rule |

`export_board` also writes **one SVG** for a person: every plotted layer in its own colour and its own `<g data-layer="…">`, cropped to the board. `kicad-cli` writes a file per layer because a plot is a stencil; this is a picture, for looking at your own work.

`route` is the one that matters most: it means a model can say *"connect these
two pads"* instead of *"here are forty track segments I computed myself"*.

### Schematics, checks and outputs

| | |
|---|---|
| `open_schematic` | A `.kicad_sch` hierarchy — pass `sheets` for the child sheets it includes |
| `save_schematic` | The hierarchy back out as KiCad text |
| `run_erc` | Electrical rules check: severity, the check that fired, the items |
| `edit_schematic` | Apply `zsch` lines: `sym R1 Device:R @50.8,50.8 val=10k`, `net MID R1.2 C1.1`, `note`, `box`, `del` |
| `undo_schematic` / `redo_schematic` | One call is one undo step |
| `export_board` | Gerbers (every copper layer, silk, mask, paste, outline), Excellon drill, pick-and-place, VRML, STEP |
| `export_schematic` | The drawing as SVG (one file per sheet) and PDF (one document, a page per sheet), the KiCad s-expression netlist, and the BOM as CSV |

`export_board` returns base64 bytes, so a caller can write them anywhere — nothing
touches the disk.

`export_schematic`'s four formats are the same classes `kicad-cli sch export`
drives — `SCH_PLOTTER`, `NETLIST_EXPORTER_KICAD` and the Symbol Fields Table's
data model — so the BOM, the netlist and the SVG match `kicad-cli` byte for
byte on the oracle fixtures, reference-range collapsing ("C1-C3") included.
Naming one format pays only for that one: a plot of a large sheet is the
expensive output here.

**STEP drives a real CAD kernel.** KiCad writes STEP through OpenCASCADE's
`STEPCAFControl_Writer`, and so does this: the port links `opencascade.js`, the
full 7.4 build, and calls the same `BRepAlgoAPI_*` and `STEPCAFControl_Writer`
that `kicad-cli pcb export step` calls. That is why `step: true` is opt-in rather
than part of the default set — the kernel is 63 MB of WASM and a real board takes
seconds, where Gerbers take milliseconds. `step_fuse` unions coplanar copper per
layer (smaller entity count, much slower); `step_board_only` leaves the substrate
out.

**Nothing here can take the server down.** A board's VRML is ~16 MB of base64, and
an MCP reply that large closes a stdio connection outright — the caller sees
"connection closed", not an error. `export_board` measures the result and refuses
anything past 8 MB with a message that says what to do instead — which is why
VRML and STEP on a large board are asked for one at a time.

## Why it is thin

Every tool maps to an engine RPC. There is no EDA logic here, deliberately: a
second implementation would drift from the editor, and the two would disagree
about the same board.

It also has nothing to do with the browser. The editor's own AI bridge needs a
tab, a window and somebody watching; an MCP host wants a document. The engine
server is exactly that, and it already runs headless.
