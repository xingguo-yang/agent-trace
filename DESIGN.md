# Agent Trace design and validation

[English guide](./README.md) · [Simplified Chinese guide](./README.zh-CN.md) · [Session](./preview-session-en.png) · [Turn](./preview-turn-en.png) · [Model](./preview-en.png)

## Scope

Agent Trace answers questions about a recorded Codex session. For example, when a test fails, you can follow the model request that triggered the command, check the exit code, and inspect the next request for the result. The [standalone demo](./prototype.html) illustrates this in **Candidate search ranking**. The screenshots use synthetic bundles in the actual viewer.

The viewer runs on one machine, binds to loopback, and uses SQLite for indexing. Codex is the only implemented adapter. The model uses OpenTelemetry concepts internally. An OTLP receiver, multi-user hosting, bulk export, cross-thread scheduling navigation and frame-by-frame network capture are outside the current implementation.

## From a recording to the browser

```mermaid
flowchart LR
    A[Codex Rollout Trace] --> B[Codex adapter]
    B --> C[Nodes, usage and link evidence]
    C --> D[(SQLite index)]
    D --> E[Local HTTP server]
    E --> F[Browser]
    F -->|Select a payload| E
    E -->|Check access and revision| G[Payload reader]
    A --> G
    G -->|Redacted preview| E
```

1. The [scanner](./server/codex.ts) discovers bundle directories under the configured root. A manifest identifies each bundle by `trace_id`. Bundles with the same root thread can contribute turns to one session. Files already indexed at the same revision are normally skipped.
2. The [event reader](./server/events.ts) maps turns, inference attempts, tools, code cells, terminal operations and compactions. The adapter may decode payloads during indexing to identify messages, usage and links. The index keeps short summaries and references to the original payloads.
3. The [store](./server/store.ts) replaces one bundle in a transaction. A failed update can leave the last usable revision visible. Permission changes can invalidate previously indexed data. The server waits three seconds after each scan before checking for changes.
4. [Server-sent events](./server/http.ts) identify changed sessions and revisions. The browser refreshes the relevant queries. A user selecting a payload triggers another access and revision check before reading the source.
5. The [browser client](./web/api.ts) bounds concurrent payload reads and cancels stale requests. The [payload view](./web/payload.tsx) presents structured JSON, readable Markdown or reserialized text. The source recording remains unchanged.

### Why use Rollout Trace?

A transcript can show conversation history without identifying which items were sent on a particular attempt. Hooks and telemetry may describe lifecycle events without including the bodies needed for this comparison. Agent Trace uses the [Codex diagnostic recording](https://github.com/openai/codex/blob/main/codex-rs/rollout-trace/README.md) to distinguish three kinds of evidence.

| View | Evidence | Limit |
| --- | --- | --- |
| Request | Recorded outgoing request, including incremental input and any `previous_response_id` | A continuation can contain just one tool result. |
| Prepared prompt | Context available before formatting, including recorded instructions and tool definitions | Older bundles may have no snapshot. The viewer does not reconstruct one from chat logs. |
| Model output | Recorded output items and available usage | Missing frames and the final server-side context cannot be recovered. |

The [bundle reader](./server/bundle.ts) supports direct reads of v2 and v3 bundles, including compressed payloads. Raw formats can change. Optional replay runs the configured original executable in a private temporary directory. A matching schema number cannot establish that the binary recorded the bundle. In replay mode a version without its own configured executable is restricted to metadata.

## Traces and relationships

A session groups turns. Each turn has a trace and a root span. Model attempts, tools and compactions have their own spans. Local keys scope external IDs to their source. Retries are separate attempts. Reindexing the same data should leave counts and usage unchanged.

The [projection](./server/map.ts) records evidence for these links. The store resolves unique endpoints in the correct order, including results that arrive before an older bundle has been indexed. Ambiguous matches remain unlinked.

| Relation | How to verify it |
| --- | --- |
| Trigger | Match an output call to its execution using recorded call or item identifiers within the appropriate thread and bundle. |
| Delivery | Match the result item in the actual outgoing request to the earlier tool call by ID. An occurrence in a prepared history alone is insufficient. |
| Continuation | Match the outgoing `previous_response_id` to the preceding recorded response. |
| Nested tool | Follow the code cell that issued the inner call. |
| Terminal polling | Use the recorded terminal operation relationship to connect `write_stdin` to the original `exec_command`. |

### Reading a session

**Session.** The viewer groups turns by activity and can use the local Codex title index for the default root. When available, turn metadata identifies the user content belonging to that turn. A fork can include inherited messages in its prepared prompt. Its own calls and usage are counted separately. An old assistant reply in the history cannot establish that a cancelled turn completed.

**Turn.** The overview pairs user input with the final recorded reply and lists individual calls. A completed turn can include a failed command. Filter to failures or expand all inputs and outputs to inspect the sequence.

**Model.** Inspect top-level `tools` and nested `additional_tools` separately for each request and snapshot. Markdown groups definitions by namespace and marks repeated definitions. Tool definitions describe availability. Execution records show which tools actually ran.

**Tool.** The call status and the command result are separate. A completed call can return exit code 1. If the first result is only a terminal session ID, a later poll may establish the final exit code. A successful poll does not count as a second command failure.

### Metrics

- Model calls own token usage. Sum known input, output and cached counts independently. Keep a real zero distinct from an unknown value. Coverage counts calls reporting all three values.
- The cache hit rate is total cached tokens divided by total input tokens, using calls where both are known. A zero denominator produces a dash. Cached tokens are already included in input.
- Turn duration spans the turn. Session duration sums top-level turn durations and excludes time between turns. Adding all span durations would double-count parallel or nested work.
- The session filter is applied before pagination. It does not affect totals. A mixed session remains visible in the user filter.

## Local storage and HTTP

The six SQLite tables store source revisions (`sources`), session activity and titles (`sessions`), ordered turns (`turns`), indexed nodes (`spans`), directional association evidence (`links`) and compressed locators (`payload_refs`). Lists and trees use this index. If source files are unavailable, a summary may remain readable while the body is unavailable.

The server binds the port before opening the index. A second launcher probes the listener with a random challenge and verifies the private launch file and configuration. A matching instance can be reused. A conflicting process is left running. The `--once` path scans without opening an HTTP listener.

| Endpoint | Result |
| --- | --- |
| `POST /api/login` | Exchanges a launch credential for an HttpOnly cookie. |
| `GET /api/health` | Scan progress, counts, errors and metadata-only status. |
| `GET /api/sessions?q=…&scope=user&cursor=0` | Search results filtered by user, background or all sessions. The UI defaults to user sessions. The API defaults to all. |
| `GET /api/sessions/{id}` | Session summary across all turns. |
| `GET /api/sessions/{id}/turns` | A page of turns and available payload roles. |
| `GET /api/turns/{id}/tree` | Root, spans, timings and relationships. |
| `GET /api/spans/{id}` | A single node with its links. |
| `GET /api/spans/{id}/payload/{role}` | Request, prepared prompt, response, invocation, result, turn input or turn output. |
| `GET /api/events` | A stream of changes used to refresh the UI. |

## Privacy, adapters and languages

Open only authorized recordings. The server verifies host and origin, uses local opaque IDs and checks permissions before providing bodies. When present, the Codex adapter honors thread restrictions in `~/.codex/langsmith_state_privacy.json`. Restricted history can reduce a bundle to metadata. Missing, partial, stale, redacted and preview-limited content must remain distinguishable. Review copied text because credentials in free text can evade redaction.

The [adapter interface](./server/model.ts) separates collection from optional payload reading. An adapter supplies a source identity, emits trace batches, honors cancellation and can provide a reader for stored references. Keep IDs scoped, handle incomplete captures and test repeated ingestion before adding a new source.

The viewer and demo use browser language preferences and a per-site choice. The CLI uses the process locale or `--lang`. The [UI dictionary](./web/i18n.ts) translates controls and [system messages](./locale.ts) translate known status text. The trace itself is language-independent. Switching languages leaves recorded content, custom titles, metrics and identifiers intact.

## Validation

These observations come from local checks on December 16, 2026. Sample sizes differ across runs because recording continued. They describe those recordings only.

| Check | Observation |
| --- | --- |
| Initial inventory | 391 bundle IDs mapped to 323 root threads. 42 threads had multiple bundles. |
| v3 recordings | Across 24 bundles, 28 of 29 turns made model requests. All 28 had attributable input. The 13 completed replies matched their completion events. |
| Continuations | 235 of 257 v3 attempts carried a previous response ID. Their input counts differed from the corresponding prepared history counts. |
| v2 recordings | All 27 requests were readable without prepared snapshots. Output was available for 26 completed calls. One call was still running. |
| Result delivery | Snapshot matching suggested 6,476 within-bundle links. Actual requests established 354. Another 89 results matched older bundles in the same session and thread. |
| Command status | All seven commands with nonzero exits had completed tool calls. One exit code arrived on a later poll. |
| Tool definitions | In a follow-up run, all 282 v3 prepared prompts had empty top-level tool arrays and nested definitions. |
| Repeat ingestion | Repeating the initial import left 755 calls, 818 within-bundle links and the same known token totals. A second synthetic source with reused IDs did not create cross-source links. |
| Direct versus replay | Counts matched across 88 bundles for turns, model calls, tools, usage, command failures and five link types. Direct reading preserved specific names for 20 MCP calls reported generically by replay. |
| Local server | A separate 428-bundle rebuild reported zero errors. In a subsequent index check all 596 available turn inputs and 496 available outputs were readable. Missing references were excluded. |

Run `npm test` for synthetic collection, permissions, links, usage and launch checks. Run `npm run test:e2e` with Chrome or `TRACE_BROWSER=msedge npm run test:e2e` with Edge to exercise the local launch file, navigation, live updates, language switching and narrow screens.
