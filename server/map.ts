import { aggregate, emptyMetrics } from "../shared.ts";
import type { Role, InputSummary, Kind, NodeInfo } from "../shared.ts";
import { hash, scrub } from "./model.ts";
import type { Indexed, Relation, Source, TraceBatch } from "./model.ts";
import { locator, incomplete } from "./bundle.ts";
import type { Part } from "./bundle.ts";

// Unversioned native shapes stay inside the adapter.
type Row = Record<string, any>;
const list = (table: Record<string, Row> = {}) => Object.values(table);
const array = (value: unknown): Row[] => (Array.isArray(value) ? value : []);
const safeName = (name: unknown, fallback: string) =>
  typeof name === "string" && /^[\w.:/+@-]{1,120}$/.test(name) ? scrub(name) : fallback;
const numeric = (v: unknown) => (Number.isSafeInteger(v) && Number(v) >= 0 ? Number(v) : null);

// Only examine text attributed to this turn, never inherited prompt history.
function backgroundTask(text: string) {
  if (
    text.startsWith("You are a memory relevance compressor utility.") &&
    text.includes("User query:") &&
    text.includes("Retrieved OpenViking context fragments:") &&
    text.includes("Write a memory digest for a coding agent") &&
    text.endsWith("NO_RELEVANT_MEMORY")
  )
    return "OpenViking · 记忆压缩";
}

export function summarize(body?: Row): InputSummary {
  const info: InputSummary = {
    incremental: !!body?.previous_response_id,
    count: null,
    tools: 0,
    namespaces: 0,
    definitions: "unknown",
  };
  if (!body || !Array.isArray(body.input)) return info;
  info.count = body.input.length;
  const lists = array(body.input)
    .filter((x) => x?.type === "additional_tools")
    .map((x) => x.tools);
  if (Object.hasOwn(body, "tools")) lists.push(body.tools);
  if (!lists.length) return { ...info, definitions: "absent" };
  const namespaces = new Set<string>(),
    tools = new Set<string>();
  function walk(items: unknown, scope: string[]): boolean {
    if (!Array.isArray(items) || scope.length > 12) return false;
    for (const tool of items) {
      if (typeof tool?.type !== "string") return false;
      if (tool.type === "namespace") {
        if (!tool.name || !walk(tool.tools, [...scope, tool.name])) return false;
        namespaces.add(JSON.stringify([...scope, tool.name]));
      } else {
        if (["function", "custom"].includes(tool.type) && !tool.name) return false;
        tools.add(JSON.stringify([...scope, tool.type, tool.name]));
      }
    }
    return true;
  }
  if (!lists.every((x) => walk(x, []))) return info;
  return {
    ...info,
    definitions: tools.size ? "present" : "empty",
    namespaces: namespaces.size,
    tools: tools.size,
  };
}

export interface Selection {
  part: Part;
  item?: number;
  content?: number;
}
export function commandResult(op: Row | undefined, raw: Row | undefined, finalCode?: number) {
  const exitCode = [op?.result?.exit_code, raw?.value?.exit_code, raw?.exit_code, finalCode].find((v) =>
    Number.isInteger(v),
  ) as number | undefined;
  const status = op?.execution?.status;
  const command =
    exitCode !== undefined
      ? exitCode === 0
        ? "success"
        : "failed"
      : ["running", "failed", "cancelled"].includes(status)
        ? status
        : "unknown";
  return { command, exitCode };
}

export function project(
  source: Source,
  state: Row,
  read: (ref: Part) => Row | undefined,
  finalMessages = new Map<string, string>(),
): TraceBatch {
  const batch: TraceBatch = { source, turns: [], spans: [] };
  const turnMap = new Map<string, Indexed>();
  const trace = (thread: string, turn: string) => hash(source.session, thread, turn);
  const attrName = "gen_ai.operation.name";
  const payloads = state.raw_payloads || {};
  const value = (id: string) => (payloads[id] ? read(payloads[id]) : undefined);
  const scope = (thread: string, id: string) => hash(source.session, thread, id);
  const turnKey = (x: Row) => trace(x.thread_id, x.codex_turn_id ?? x.started_by_codex_turn_id);
  function make(kind: Kind, name: string, x: Row, native: string): Indexed {
    const e = x.execution ?? {};
    const traceId = turnKey(x);
    const spanId = hash(traceId, kind, native).slice(0, 16);
    const id = hash(source.origin, traceId, spanId);
    const root = turnMap.get(traceId)?.node;
    const start = e.started_at_unix_ms ?? sourceStart;
    const end = e.ended_at_unix_ms ?? null;
    const node: NodeInfo = {
      sessionId: source.session,
      turnId: root?.id ?? id,
      id,
      name,
      kind,
      traceId,
      spanId,
      parentSpanId: root?.spanId,
      seq: e.started_seq ?? 0,
      start,
      end,
      duration: end == null ? null : Math.max(0, end - start),
      status: e.status ?? "unknown",
      roles: {},
      capture: source.mode,
      reason: source.reason,
      revision: source.revision,
      metrics: emptyMetrics(),
      attributes: { "gen_ai.conversation.id": source.session },
    };
    if (node.status === "failed") node.metrics.failures = 1;
    const row = { node, refs: {}, produces: {}, consumes: {} };
    if (kind === "turn") {
      turnMap.set(traceId, row);
      batch.turns.push(row);
    } else batch.spans.push(row);
    return row;
  }
  function ref(r: Indexed, role: Role, parts: Selection[], partial = false) {
    if (!parts.length) return;
    const capture = partial || parts.some((p) => incomplete(p.part)) ? "partial" : "available";
    r.refs[role] = { capture, locator: parts.map((p) => ({ ...p, part: locator(p.part) })) };
    r.node.roles[role] = capture;
  }
  function single(r: Indexed, role: Role, id: string, partial = false) {
    if (payloads[id]) ref(r, role, [{ part: payloads[id] }], partial);
  }
  function point(row: Indexed, side: "produces" | "consumes", rel: Relation, key: string) {
    const points = (row[side][rel] ??= []);
    if (!points.includes(key)) points.push(key);
  }
  const sourceStart = state.started_at_unix_ms;
  for (const t of list(state.codex_turns)) {
    const r = make(
      "turn",
      t.thread_id === state.root_thread_id ? "用户轮次" : "子任务",
      t,
      t.codex_turn_id,
    );
    r.node.attributes![attrName] = "invoke_agent";
    if (t.thread_id !== state.root_thread_id) r.node.subtask = true;
  }

  const toolRows = new Map<string, Indexed>();
  const operations = state.terminal_operations ?? {};
  for (const op of list(operations)) if (op.result_id) op.result = value(op.result_id);
  const cells = state.code_cells ?? {};
  const tools = list(state.tool_calls);
  // A poll can contain the only structured exit code. Its tool may occur after
  // the command in the snapshot, so resolve it before projecting either node.
  const pollCodes = new Map<string, number>();
  for (const t of tools) {
    const op = operations[t.terminal_operation_id];
    if (op?.kind !== "write_stdin" || t.execution?.status !== "completed") continue;
    const { exitCode } = commandResult(op, value(t.raw_result_payload_id));
    if (exitCode !== undefined) pollCodes.set(t.terminal_operation_id, exitCode);
  }
  for (const t of tools) {
    if (!turnMap.has(turnKey(t))) continue;
    const kind = t.kind ?? {};
    const name = safeName(kind.name ?? kind.type, "tool");
    const row = make("tool", name, t, t.tool_call_id);
    const n = row.node;
    n.metrics.tools = 1;
    Object.assign(n.attributes!, { [attrName]: "execute_tool", "gen_ai.tool.name": name });
    toolRows.set(t.tool_call_id, row);
    single(row, "invocation", t.raw_invocation_payload_id);
    single(row, "result", t.raw_result_payload_id);
    if (t.model_visible_call_id) {
      const key = scope(t.thread_id, t.model_visible_call_id);
      n.attributes!["gen_ai.tool.call.id"] = key;
      point(row, "produces", "delivery", key);
      if (state.eventStream)
        point(row, "consumes", "trigger", hash(source.id, t.thread_id, t.model_visible_call_id));
    }
    for (const item of t.model_visible_call_item_ids ?? [])
      point(row, "consumes", "trigger", hash(source.id, t.thread_id, item));
    const op = operations[t.terminal_operation_id];
    const session = state.terminal_sessions?.[op?.terminal_id];
    if (name === "exec_command" && n.status === "completed") {
      let finalCode: number | undefined;
      if (op && session?.created_by_operation_id === op.operation_id) {
        for (const id of session.operation_ids ?? []) {
          const poll = operations[id];
          if (poll?.kind !== "write_stdin" || poll.terminal_id !== op.terminal_id) continue;
          const code = pollCodes.get(id) ?? poll.result?.exit_code;
          if (Number.isInteger(code)) finalCode = code;
        }
      }
      Object.assign(n, commandResult(op, value(t.raw_result_payload_id), finalCode));
      if (n.command === "failed") n.metrics.commandFailures = 1;
      if (op) point(row, "produces", "poll", hash(source.id, op.operation_id));
    }
    if (
      name === "write_stdin" &&
      session?.created_by_operation_id &&
      session.operation_ids?.includes(t.terminal_operation_id)
    ) {
      point(row, "consumes", "poll", hash(source.id, session.created_by_operation_id));
      n.exitCode = pollCodes.get(t.terminal_operation_id);
    }
  }
  for (const t of tools) {
    const row = toolRows.get(t.tool_call_id);
    if (!row || !t.started_code_cell_id) continue;
    for (const child of cells[t.started_code_cell_id]?.nested_tool_call_ids ?? []) {
      const inner = toolRows.get(child);
      if (!inner || inner === row || inner.node.turnId !== row.node.turnId) continue;
      inner.node.parentSpanId = row.node.spanId;
      point(row, "produces", "nested", row.node.id);
      point(inner, "consumes", "nested", row.node.id);
    }
  }

  const inputs = new Map<string, Selection[]>(),
    outputs = new Map<string, Selection[]>();
  const inputKeys = new Map<string, string[]>();
  const titled = new Set<string>();
  const seen = new Set<string>();
  const calls = list(state.inference_calls).sort(
    (a, b) => a.execution.started_seq - b.execution.started_seq,
  );
  for (const c of calls) {
    const root = turnMap.get(turnKey(c));
    if (!root) continue;
    const row = make("model", safeName(c.model, "model"), c, c.inference_call_id);
    const response = value(c.raw_response_payload_id);
    const n = row.node,
      a = n.attributes!,
      u = c.usage ?? response?.token_usage ?? {};
    n.metrics.models = 1;
    n.metrics.usage = {
      input: numeric(u.input_tokens),
      output: numeric(u.output_tokens),
      cached: numeric(u.cached_input_tokens),
    };
    a[attrName] = "chat";
    a["gen_ai.request.model"] = n.name;
    if (c.response_id) {
      a["gen_ai.response.id"] = scope(c.thread_id, c.response_id);
      point(row, "produces", "previous", scope(c.thread_id, c.response_id));
    }
    for (const [key, v] of Object.entries({
      input_tokens: u.input_tokens,
      output_tokens: u.output_tokens,
      "cache_read.input_tokens": u.cached_input_tokens,
    }))
      if (numeric(v) !== null) a["gen_ai.usage." + key] = Number(v);
    const req = value(c.raw_request_payload_id),
      prep = value(c.prepared_prompt_payload_id);
    single(row, "request", c.raw_request_payload_id);
    single(row, "prepared", c.prepared_prompt_payload_id);
    single(row, "response", c.raw_response_payload_id, n.status !== "completed");
    n.inputs = { request: summarize(req), prepared: summarize(prep) };
    if (req?.previous_response_id)
      point(row, "consumes", "previous", scope(c.thread_id, req.previous_response_id));
    for (const i of array(req?.input)) {
      if (
        i?.call_id &&
        [
          "function_call_output",
          "custom_tool_call_output",
          "computer_call_output",
          "tool_search_output",
        ].includes(i.type)
      )
        point(row, "consumes", "delivery", scope(c.thread_id, i.call_id));
    }
    for (const item of c.response_item_ids ?? [])
      point(row, "produces", "trigger", hash(source.id, c.thread_id, item));
    if (state.eventStream)
      for (const item of array(response?.output_items))
        if (item?.call_id) point(row, "produces", "trigger", hash(source.id, c.thread_id, item.call_id));

    const tid = root.node.id;
    const usePrep = Array.isArray(prep?.input);
    const origin = payloads[usePrep ? c.prepared_prompt_payload_id : c.raw_request_payload_id];
    for (const [item, m] of array(usePrep ? prep?.input : req?.input).entries()) {
      const tag = m?.internal_chat_message_metadata_passthrough;
      if (
        m?.role !== "user" ||
        !m.id ||
        tag?.turn_id !== c.codex_turn_id ||
        !Array.isArray(tag.content_item_kinds) ||
        tag.content_item_kinds.length !== m.content?.length
      )
        continue;
      for (const [content, kind] of tag.content_item_kinds.entries()) {
        const provenance = tag.content_item_metadata?.[content]?.provenance?.type;
        if (!["user.text", "user.image"].includes(kind) || (provenance && provenance !== "user")) continue;
        const key = hash(tid, m.id, content);
        if (seen.has(key)) continue;
        seen.add(key);
        const arr = inputs.get(tid) ?? [];
        arr.push({ part: origin, item, content });
        inputs.set(tid, arr);
        const keys = inputKeys.get(tid) ?? [];
        keys.push(hash(m.content[content]));
        inputKeys.set(tid, keys);
        if (!root.node.subtask && kind === "user.text" && !titled.has(tid) && m.content[content]?.text) {
          // Store only a short sanitized label. The body remains in the trace.
          const text = scrub(String(m.content[content].text)).replace(/\s+/g, " ").trim();
          if (text) {
            root.node.name = text.slice(0, 44) + (text.length > 44 ? "…" : "");
            if (!source.title) root.node.backgroundTask = backgroundTask(text);
            titled.add(tid);
          }
        }
      }
    }
    if (root.node.status !== "completed" || n.status !== "completed") continue;
    const finals = new Set(
      (c.response_item_ids ?? [])
        .map((id: string) => state.conversation_items?.[id])
        .filter((i: Row) => i?.role === "assistant" && i.kind === "message" && i.channel === "final")
        .map((i: Row) => i.responses_item_id),
    );
    for (const [item, m] of array(response?.output_items).entries()) {
      if (
        m.role !== "assistant" ||
        m.type !== "message" ||
        (m.phase !== "final_answer" && !(m.id && finals.has(m.id)))
      )
        continue;
      const expected = finalMessages.get(c.codex_turn_id);
      if (
        expected &&
        array(m.content)
          .map((p) => p.text)
          .join("") !== expected
      )
        continue;
      outputs.set(tid, [{ part: payloads[c.raw_response_payload_id], item }]);
      root.node.bodyVersions = { turn_output: hash(m) };
    }
  }
  for (const c of list(state.compaction_requests)) {
    if (!turnMap.has(turnKey(c))) continue;
    const row = make("compaction", "上下文压缩", c, c.compaction_request_id);
    single(row, "request", c.raw_request_payload_id);
    single(row, "response", c.raw_response_payload_id);
  }
  for (const root of batch.turns) {
    const n = root.node;
    ref(root, "turn_input", inputs.get(n.id) ?? []);
    if (n.backgroundTask && (inputs.get(n.id)?.length !== 1 || n.roles.turn_input !== "available"))
      delete n.backgroundTask;
    ref(root, "turn_output", outputs.get(n.id) ?? []);
    if (inputs.has(n.id)) n.bodyVersions = { ...n.bodyVersions, turn_input: hash(inputKeys.get(n.id)) };
    const children = batch.spans.filter((s) => s.node.turnId === n.id).map((s) => s.node);
    n.metrics = aggregate(children);
    let i = 0;
    for (const child of children.filter((x) => x.kind === "model").sort((a, b) => a.seq! - b.seq!))
      child.index = ++i;
  }
  return batch;
}
