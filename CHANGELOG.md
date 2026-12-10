# Changelog

## 0.1.0

Initial release, based on tool-filter-mcp 0.5.0 (commit 318d2f8) by Respawn LLC.

Added
- `--policy <file>`: allow and deny lists in a JSON file, re-read on every call, deny all if it breaks.
- `--audit <file>`: one JSON line per decision, without arguments. No line, no call.
- `tools/list_changed` sent to the client when the policy or the server's tools change.
- Working example (`examples/`), demo and its recording, end-to-end tests, Windows in CI.
- A check against the official reference servers (`examples/reference-servers.mjs`).
- MCP bundle manifest (`mcpb/manifest.json`).

Fixed
- Tools beyond page one of `tools/list` were missing.
- Tool `title`, `annotations`, `outputSchema` and other fields were dropped.
- The tool list was never refreshed after startup.
- Results were rejected after the server changed an output schema.
- Client cancellation did not reach the server.
- The process stayed alive after the client closed the pipe.
- Node crashed on Windows when startup or `--list-tools` failed with an HTTP server.
- A stdio start printed a false warning that the server command would be ignored.

Changed
- Package and server name are `mcp-live-policy`.

Removed
- The original maintainer's publish script and editor and agent settings
  (`publish.sh`, `.idea/`, `.kent/`, `.mcp.json`, `AGENTS.md`, `.eslintrc.json`).
