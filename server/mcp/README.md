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
| `read_skeleton` | Layers, stackup, settings, nets — a few KB, no items |
| `read_region` | Items in a rectangle; the cheap way to read a large board |
| `read_ratsnest` | Unconnected pairs in a region |
| `add_track` / `add_via` | Add copper |
| `move_items` / `delete_items` | By KiCad UUID |
| `undo` / `redo` | One tool call is one undo step |
| `save_document` | The result, as a file would be written |
| `run_drc` | Violations, with rule, message and position |

## Why it is thin

Every tool maps to an engine RPC. There is no EDA logic here, deliberately: a
second implementation would drift from the editor, and the two would disagree
about the same board.

It also has nothing to do with the browser. The editor's own AI bridge needs a
tab, a window and somebody watching; an MCP host wants a document. The engine
server is exactly that, and it already runs headless.
