# mcp-live-policy

Change which MCP tools your agent may call while it is running, by editing one JSON file.

It is a proxy between an MCP client and an MCP server. The next tool call is judged by the new file, with no restart.

![Recording of npm run demo](docs/demo.gif)

```
MCP client  <-- stdio -->  mcp-live-policy  <-- stdio / HTTP -->  your MCP server
                              |        |
                        policy.json  audit.jsonl
```

Based on [tool-filter-mcp](https://github.com/respawn-llc/tool-filter-mcp) by Respawn LLC (MIT). The filtering core and most of the test suite are theirs. See [What we changed](#what-we-changed).

## What the demo shows

| Step | What happens | Result |
|---|---|---|
| 1 | Editor policy. The agent asks for `delete_ticket` by name | Refused. It sees `list_tickets` and `update_ticket` |
| 2 | The server renames an argument mid-session | The agent is told, reads the new schema, the update works |
| 3 | The policy file changes to viewer, no restart | The next update is refused. Reading still works |
| 4 | The policy file is saved broken | Every call is refused |
| 5 | Audit log | Each decision is listed, with no tool arguments |

## Run it in 2 minutes

Needs Node.js 22.12+, 24 or 26+, on Windows or Linux.

```bash
git clone https://github.com/selflyx/mcp-live-policy
cd mcp-live-policy
npm ci
npm run demo
```

Every step is asserted, so the demo fails loudly if any of it stops being true. It uses a small ticket server with made-up data. The talk track is in [DEMO.md](DEMO.md). `npm test` runs the whole suite.

## Keep the policy file where the agent cannot write

If the agent has a file or shell tool that reaches the policy file or the audit log, it can change its own permissions. Put both outside every folder the agent can write to.

## Limits

- Tools. Resources, prompts, sampling, elicitation and tasks are not forwarded.
- The policy matches tool names, not arguments.
- No per-user identity: one policy per proxy process.
- Each call has a 60 second timeout (the MCP SDK default). Progress notifications are not forwarded.
- A call that is already running is not stopped by a policy change.
- Speaks MCP protocol revisions up to 2025-11-25.
- Clients connect to the proxy over stdio.

## Put it in front of your server

The examples below run your clone, after `npm ci` and `npm run build`. From npm, `npx -y mcp-live-policy` takes the same options.

Write a policy file:

```json
{
  "allow": ["^list_", "^get_", "^search_"],
  "deny": ["^get_secret$"]
}
```

Point your MCP client at the proxy. Use absolute paths, because clients start servers from their own folder. On Windows, write paths in JSON with forward slashes.

stdio server, everything after `--` is the command for your server:

```json
{
  "mcpServers": {
    "tickets": {
      "command": "node",
      "args": [
        "/path/to/mcp-live-policy/dist/index.js",
        "--upstream-stdio",
        "--policy", "/path/to/policy.json",
        "--audit", "/path/to/audit.jsonl",
        "--",
        "node", "/path/to/your-server.js"
      ]
    }
  }
}
```

HTTP server (Streamable HTTP or SSE):

```json
{
  "mcpServers": {
    "remote": {
      "command": "node",
      "args": [
        "/path/to/mcp-live-policy/dist/index.js",
        "--upstream", "https://example.com/mcp",
        "--header", "Authorization: Bearer ${API_TOKEN}",
        "--policy", "/path/to/policy.json"
      ]
    }
  }
}
```

For an MCP bundle that guards an HTTP server: `npm run build`, then `node mcpb/build.mjs mcp-live-policy.mcpb`.

To see the tool names before writing a policy:

```bash
node dist/index.js --upstream-stdio --list-tools -- node /path/to/your-server.js
```

## Policy rules

| Rule | Behaviour |
|---|---|
| `allow` missing | Every tool is allowed, except what `deny` matches |
| `allow: []` | Nothing is allowed |
| A name matches both lists | Denied |
| Patterns | JavaScript regular expressions, case-sensitive. They match part of a name, so use `^` and `$` |
| File changed | Applies to the next call. The client also gets `tools/list_changed` within about a second |
| File missing, unreadable or invalid while running | Everything is denied until it is fixed |
| File invalid at startup, or an unknown key such as `denny` | The proxy does not start |

A call to a tool outside the policy gets the error `Tool not found`.

## Audit log

`--audit <file>` adds one JSON line per event:

```json
{"ts":"2026-12-11T10:00:00.000Z","event":"call","tool":"update_ticket","decision":"deny"}
```

Events are `start`, `call` and `policy_changed`. Tool arguments and results are never written. A `call` line is written before the call is forwarded: if it cannot be written, the call does not run. The log records the decision, not whether the tool succeeded.

## Options

| Option | Meaning |
|---|---|
| `--upstream <url>` | Guard an HTTP or SSE server |
| `--upstream-stdio -- <command>` | Start and guard a stdio server |
| `--policy <file>` | Policy file, re-read on every call |
| `--allow <patterns>`, `-a` / `--deny <patterns>`, `-d` | Fixed comma-separated patterns, instead of `--policy`. Use `\,` for a comma inside a pattern |
| `--audit <file>` | Audit log |
| `--header "Name: value"` | With `--upstream`. Repeatable, expands `$VAR` |
| `--env KEY=value` | With `--upstream-stdio`. Repeatable |
| `--list-tools`, `--format table\|json\|names` | Print the tools the policy leaves, then exit |

## What we changed

Taken from tool-filter-mcp 0.5.0, commit `318d2f8`. Added: the policy file, the audit log, the demo. Fixed:

| In the original | Here |
|---|---|
| `tools/list` stopped after page one | All pages |
| `title`, `annotations`, `outputSchema` and other fields were dropped | Tool definitions pass through |
| The tool list was read once at startup, and `tools/list_changed` was ignored | Re-read on each list request, and the notice is forwarded |
| After the server changed an output schema, the proxy rejected its results until restarted | Results are forwarded without re-checking them |
| Cancelling a call did not cancel it on the server | Cancellation is forwarded |
| The process stayed alive after the client closed the pipe | It exits |
| On Windows, a startup error with an HTTP server crashed Node with a libuv assertion | Exits with code 1 |

### Check the claims

The seven rows above are seven tests in `tests/e2e/proxy-fidelity.test.ts`. Run them against the original and they fail, except that the last one passes on Linux (seen on Node 24). From the folder that holds your `mcp-live-policy` clone:

```bash
git clone https://github.com/respawn-llc/tool-filter-mcp original
cd original
git checkout 318d2f8
mkdir tests/e2e
cp ../mcp-live-policy/tests/e2e/helpers.ts tests/e2e/
cp ../mcp-live-policy/tests/e2e/proxy-fidelity.test.ts tests/e2e/
cp ../mcp-live-policy/tests/fixtures/changing-mcp-server.mjs tests/fixtures/
npm ci
npm run build
npx vitest --run tests/e2e
```

## Checked against the reference servers

```bash
npm run build
node examples/reference-servers.mjs
```

This installs `server-filesystem` 2.4.2 and `server-everything` 2.4.1 from npm into a temporary folder and runs the proxy in front of them, over stdio and Streamable HTTP. It asserts that tool definitions arrive unchanged, that a refused write never reaches the disk, that a policy edit applies in the same session, that a broken policy denies every tool, and prints the audit log.

## Licence

MIT. Original work Copyright (c) 2026 Respawn LLC, kept in [LICENSE.txt](LICENSE.txt). Changes Copyright (c) 2026 Selflyx, same licence. See [NOTICE](NOTICE).

Maintained by Selflyx Labs. We build and run production AI for technical teams. [selflyx.com](https://selflyx.com) · hello@selflyx.com
