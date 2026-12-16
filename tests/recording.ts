// A synthetic on-disk trace for the production scanner and browser tests.
import { join } from "node:path";
import { readFileSync, writeFileSync } from "node:fs";
import { sample } from "./sample.ts";

export const memoryPrompt = [
  "You are a memory relevance compressor utility.",
  "User query: 示例问题",
  "Retrieved OpenViking context fragments: 示例片段",
  "Write a memory digest for a coding agent",
  "If nothing matches, output NO_RELEVANT_MEMORY",
].join("\n");

export function memoryRecording(root: string) {
  const task = recording(root, "memory", "compress", "memory", Date.now() - 8000);
  for (const key of ["req1", "prep"]) {
    const body = task.read(key);
    body.input[key === "req1" ? 1 : 2].content[1].text = memoryPrompt;
    task.write(key, body);
  }
  return task;
}

export function recording(
  root: string,
  key = "one",
  turn = "t1",
  session = "example",
  start = Date.now() - 10000,
) {
  const { dir, state } = sample(root, key, turn);
  const base = { thread_id: session, codex_turn_id: turn };
  const file = (id: string) => join(dir, "payloads", id + ".json");
  const read = (id: string) => JSON.parse(readFileSync(file(id), "utf8"));
  const write = (id: string, value: unknown) => writeFileSync(file(id), JSON.stringify(value));
  const p = (id: string) => state.raw_payloads[id];
  const manifest = join(dir, "manifest.json");
  writeFileSync(
    manifest,
    JSON.stringify({
      ...JSON.parse(readFileSync(manifest, "utf8")),
      root_thread_id: session,
      started_at_unix_ms: start,
    }),
  );
  const first = read("req1");
  first.input[1].content[1].text = "定位同分排序 " + turn;
  write("req1", first);
  const history = read("prep");
  const inherited = structuredClone(first.input[1]);
  inherited.id = "older";
  inherited.internal_chat_message_metadata_passthrough.turn_id = "old";
  inherited.content[1].text = "原会话继承的规则";
  history.input = [inherited, first.input[0], first.input[1], history.input.at(-1)];
  write("prep", history);
  write("res1", { ...read("res1"), token_usage: state.inference_calls[0].usage });
  write("res2", { ...read("res2"), token_usage: state.inference_calls[1].usage });
  const lines: Record<string, any>[] = [];
  const emit = (offset: number, type: string, props: Record<string, unknown> = {}) =>
    lines.push({
      ...base,
      seq: lines.length + 1,
      wall_time_unix_ms: start + offset,
      payload: { type, ...props },
    });
  emit(0, "codex_turn_started");
  const one = { inference_call_id: "first", model: "sample-model" },
    two = { inference_call_id: "second", model: "sample-model" };
  emit(1, "inference_started", { ...one, request_payload: p("req1") });
  emit(2101, "inference_completed", { ...one, response_id: "r1", response_payload: p("res1") });
  emit(2101, "tool_call_started", {
    tool_call_id: "test",
    model_visible_call_id: "call-test",
    kind: { type: "exec_command" },
    invocation_payload: p("cmd"),
  });
  emit(2102, "tool_call_runtime_started", { tool_call_id: "test" });
  emit(2500, "tool_call_ended", {
    tool_call_id: "test",
    status: "completed",
    result_payload: p("session"),
  });
  emit(2501, "tool_call_started", {
    tool_call_id: "poll",
    kind: { type: "write_stdin" },
    invocation_payload: p("poll"),
  });
  emit(2502, "stdin_target_resolved", { tool_call_id: "poll", exec_tool_call_id: "test" });
  emit(4100, "tool_call_ended", { tool_call_id: "poll", status: "completed", result_payload: p("done") });
  emit(4100, "inference_started", {
    ...two,
    request_payload: p("req2"),
    prepared_prompt_payload: p("prep"),
  });
  emit(6900, "inference_completed", { ...two, response_id: "r2", response_payload: p("res2") });
  emit(6900, "codex_turn_ended", { status: "completed" });
  const save = () =>
    writeFileSync(join(dir, "trace.jsonl"), lines.map((x) => JSON.stringify(x)).join("\n") + "\n");
  function configure(threadSource: string, thread = session) {
    const id = "config-" + thread;
    write(id, { type: "session_configured", thread_id: thread, thread_source: threadSource });
    lines.unshift({
      thread_id: thread,
      seq: 0,
      wall_time_unix_ms: start,
      payload: {
        type: "protocol_event_observed",
        event_type: "session_configured",
        event_payload: { raw_payload_id: id, path: "payloads/" + id + ".json" },
      },
    });
    save();
  }
  save();
  return { dir, read, write, file, lines, save, configure };
}
