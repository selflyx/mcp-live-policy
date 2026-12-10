# Two-minute demo

A 60 second replay of the output is in [docs/demo.mp4](docs/demo.mp4).

Before: run `npm ci` and `npm run build` once. Then, on screen: `node examples/demo.mjs`.

| Time | Show | Say |
|---|---|---|
| 0:00 | `examples/policy.editor.json` | "An agent has an MCP server with three ticket tools. This file lets it list and update. Not delete." |
| 0:20 | Step 1 | "It sees two tools. Delete is refused even when it asks by name." |
| 0:40 | Step 2 | "The server ships a new version mid-session and renames an argument. The agent is told, reads the new schema and carries on." |
| 1:00 | Step 3 | "Now its role drops to viewer while it is paused. No restart. The next write is refused. Reading still works." |
| 1:25 | Step 4 | "Someone saves a broken policy. We deny everything. We never fall back to the old, wider permissions." |
| 1:40 | Step 5 | "Every decision is in the log, without arguments. Clone it and run the same checks." |

The demo uses made-up tickets.
