# Agent Trace — Local trace viewer for OpenAI Codex

[Simplified Chinese](./README.zh-CN.md) · [Quick start](#quick-start) · [Interactive demo](#try-a-sample-trace) · [Headless check](#headless-check-for-coding-agents) · [Design and validation](./DESIGN.md) · [MIT](./LICENSE)

Agent Trace is an open-source **Codex trace viewer** for debugging AI agent sessions on your own machine. Inspect LLM requests and responses, trace tool calls and their results, and check token usage and prompt cache hit rates by turn or session.

The viewer reads **Codex Rollout Trace** bundles (v2 and v3) from disk. It runs as one Node.js process with embedded SQLite. No API key, cloud tracing account, proxy, or OpenTelemetry Collector is required to view a recording. The viewer, CLI and interactive demo support English and Simplified Chinese.

![Agent Trace showing a failed test in the prepared Codex prompt alongside the model’s suggested SQL fix, using sample data](./preview-en.png)

[Session overview](./preview-session-en.png) · [Turn details](./preview-turn-en.png) · [Model request and response](./preview-en.png)

## What can I debug?

| Question | Where to look |
| --- | --- |
| What did Codex send in this request? | Compare **Request** (outgoing payload) with **Prepared prompt** (context before formatting, when recorded). A continuation may send just one new tool result. |
| Why did a test fail when the tool call completed? | Follow **Triggered** to the command, check its exit code, then follow **Result sent to** to the request that received the result. For asynchronous commands, the exit code may arrive later via `write_stdin`. |
| Which tools were available to the model? | Expand **Tool definitions** in Markdown view to inspect parameters in `tools` and nested `additional_tools`. The trace tree shows which tools ran. |
| How many tokens did this session use? | Select a session or turn for input, output and cached tokens. **Partial usage** flags missing usage. The cache hit rate uses only calls with both input and cached counts. |

## Quick start

Already have Codex Rollout Trace recordings? Install from source with **Node.js 24.12+**, npm and Git. Otherwise, [try the sample](#try-a-sample-trace) or [record a new session](#record-a-codex-cli-session) first.

```sh
git clone https://github.com/xingguo-yang/agent-trace.git
cd agent-trace
npm ci
npm start -- --open
```

The viewer looks for recordings in `CODEX_ROLLOUT_TRACE_ROOT` or, by default, `~/.codex/rollout-traces`. Pass `--root` to override both.

The server listens on `127.0.0.1:4319`. If the browser doesn't open, open the **local HTML file printed in the terminal**. It contains a login credential for this run. Keep it private. Stop the server with Ctrl+C.

### Choose a language

The viewer and [standalone demo](./prototype.html) initially follow the browser language. Choose **English** or **Simplified Chinese** in the top right. The browser remembers your choice for that site when local storage is available. Session titles, prompts, model responses and tool output stay in their original language.

Terminal messages follow the system locale. Override them with `npm start -- --lang en --open` or `npm start -- --lang zh --open`. The flag only controls the CLI. You can switch the viewer independently without restarting the service.

### Record a Codex CLI session

Agent Trace reads existing files and leaves Codex settings unchanged. On a Codex CLI build that supports [Rollout Trace](https://github.com/openai/codex/blob/main/codex-rs/rollout-trace/README.md), run the following in a separate terminal on macOS or Linux. Use a non-sensitive test prompt. Recordings can contain source code, prompts, tool arguments and terminal output.

```sh
mkdir -p -m 700 "$HOME/.codex/rollout-traces"
CODEX_ROLLOUT_TRACE_ROOT="$HOME/.codex/rollout-traces" codex
```

This sets the variable for that invocation only. After a turn, look for a new bundle containing `manifest.json` and `trace.jsonl` under the trace root. The viewer rescans automatically. A separately launched desktop app may have a different environment.

### Try a sample trace

Open [prototype.html](./prototype.html) locally after cloning or downloading the repository. The standalone demo uses synthetic data. On GitHub the link shows the source.

1. The demo opens on **gpt-example #2** under **Candidate search ranking → Debug tied scores**.
2. Compare **Request** (one new item) with **Prepared prompt** (five prepared items).
3. Click **Triggered** to open the test command. The tool completed, but the test exited with code `1`. Click **Result sent to** to find the failure in the input to **gpt-example #3**.

To inspect an asynchronous failure, open **Check import fields**, select the nested `exec_command` and follow **Final result** to `write_stdin`. The tool completed, and the command exited with code `1`. Only the original command counts as failed.

### Headless check for coding agents

Run this check from the repository root with Node.js 24.12+ and a POSIX shell. It creates one synthetic bundle in a temporary directory and runs the real indexer once. It needs no Codex account, browser, dependency install or UI build.

```sh
(
  set -e
  demo=$(mktemp -d)
  unset TRACE_CODEX_V2 TRACE_CODEX_V3
  node --input-type=module -e 'import { recording } from "./tests/recording.ts"; recording(process.argv[1])' "$demo/traces"
  HOME="$demo" node server/main.ts --root "$demo/traces" --once
)
```

Expected JSON fields are `"total":1`, `"processed":1`, `"errors":0` and `"meta":0`. This checks that the [sample recording](./tests/recording.ts) was indexed with payloads enabled. No personal trace directory is scanned.

## Compatibility and troubleshooting

In a [local validation run](./DESIGN.md) on 24 v3 and 27 v2 bundles, all 27 v2 requests were readable even though none of those bundles included a prepared prompt. This is why the viewer reports each input separately.

- **Empty session list** — Point `--root` at the directory **containing** the bundle folders. Regular JSONL chat transcripts under `~/.codex/sessions/` cannot supply the required data. Recording starts with the configured Codex process and cannot recover earlier requests.
- **Missing inputs or outputs** — Check for **Metadata only**, incomplete recordings, privacy restrictions or an unsupported format. A missing prepared prompt stays unavailable. The viewer never fills it in from chat history.
- **Version support** — The built-in reader parses v2 and v3 raw bundles directly. Upstream formats can change. Optional replay via `--v2` or `--v3` requires the exact executable that recorded the bundle. See the [compatibility notes and sample results](./DESIGN.md#validation).
- **Scope** — Codex is the only implemented adapter. Agent Trace uses OpenTelemetry concepts internally. It has no OTLP receiver, bulk export or multi-user dashboard. Recordings cannot establish the final server-side context or reproduce every network frame.

### Session filters and token totals

The **User** filter includes conversations, mixed sessions and records whose source is unknown. **Background** shows recognized Codex suggestions, title and description generation, and OpenViking memory compression. Select **All** to search both groups. Filtering keeps your search and does not change usage totals.

Each fork has its own totals. A prepared prompt can contain inherited messages, but the viewer only counts calls in the fork. A dash means no value was recorded. **Partial usage (1/2)** means only one of two model calls recorded all three token counts. The cache hit rate divides the sum of cached tokens by the sum of input tokens for calls with both counts.

## Local storage and controls

The viewer reads source bundles without modifying them. It stores an index with short titles, summaries and payload references in `~/.local/share/agent-trace`. Treat both the index and recordings as sensitive. Redaction can miss secrets in free text. Review anything you copy or share.

| Command after `npm ci` | Purpose |
| --- | --- |
| `npm start -- --root /path/to/rollout-traces --open` | Build the UI and inspect a different trace root. |
| `npm start -- --metadata --open` | Skip payloads and inspect event metadata. |
| `npm run serve -- --open` | Reuse an existing UI build. |
| `npm run serve -- --once` | Index once, print a JSON scan summary and exit. |
| `npm run serve -- --help` | List options including `--since`, `--home` and `--port`. |

After each scan, the server waits three seconds before checking for changes. Starting the same project again with the same configuration reuses the running viewer. If the port is in use by a different service, choose another port with `--port 4320`. Restart the server after upgrading.

To compare against recorder replay, pass an absolute executable path with `--v2` or `--v3`, or set `TRACE_CODEX_V2` or `TRACE_CODEX_V3`. In replay mode, bundles without a configured executable for their version use metadata only. Remove both flags and environment variables to resume direct reading.

## Development

Run `npm test` for synthetic-data tests, `npm run build` for type checking and the production build, or `npm run test:e2e` with Chrome installed.

Start with the [Codex adapter](./server/codex.ts), [bundle reader](./server/bundle.ts), [SQLite index](./server/store.ts) and [React UI](./web/main.tsx). The [design document](./DESIGN.md) covers data sources, request-to-tool links and validation.
