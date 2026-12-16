// Synthetic data only. The app never serves this fixture at runtime.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { version, PayloadReader } from "../server/bundle.ts";
import type { Part } from "../server/bundle.ts";
import { hash } from "../server/model.ts";
import { project } from "../server/map.ts";
import { Codex } from "../server/codex.ts";

export function sample(root: string, key = "sample", turn = "t1", exitCode = 1) {
  const dir = join(root, key);
  const adapter = new Codex({ root, binaries: { 2: process.execPath }, since: 0 });
  const origin = adapter.origin;
  mkdirSync(join(dir, "payloads"), { recursive: true });
  const start = Date.now() - 15000;
  const manifest = {
    trace_id: key,
    root_thread_id: "example",
    started_at_unix_ms: start,
    schema_version: 2,
    raw_event_log: "trace.jsonl",
    payloads_dir: "payloads",
  };
  writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest));
  writeFileSync(join(dir, "trace.jsonl"), "");
  const source = {
    folder: key,
    origin,
    revision: version(dir),
    version: 2,
    mode: "available",
    session: hash(origin, "example"),
    agent: "Codex",
    key,
    id: hash(origin, key),
    thread: "example",
  };
  const raw: Record<string, Part> = {};
  function put(id: string, value: unknown) {
    const path = "payloads/" + id + ".json";
    writeFileSync(join(dir, path), JSON.stringify(value));
    raw[id] = { raw_payload_id: id, path };
    return id;
  }
  const execution = (from: number, to: number, status = "completed") => ({
    started_at_unix_ms: start + from,
    ended_at_unix_ms: start + to,
    started_seq: from,
    ended_seq: to,
    status,
  });
  const base = { codex_turn_id: turn, thread_id: "example" };
  const instruction = {
    role: "user",
    id: "q",
    content: [
      { type: "input_text", text: "环境信息" },
      { type: "input_text", text: "定位同分排序问题并运行测试" },
    ],
    internal_chat_message_metadata_passthrough: {
      turn_id: turn,
      content_item_kinds: ["environments.environment_context", "user.text"],
    },
  };
  const extras = {
    type: "additional_tools",
    tools: [
      {
        type: "namespace",
        name: "runtime",
        tools: [
          { type: "function", name: "exec_command" },
          { type: "custom", name: "exec" },
        ],
      },
    ],
  };
  const output = {
    type: "message",
    role: "assistant",
    phase: "final_answer",
    content: [{ type: "output_text", text: "测试已完成。**同分时**需要稳定的排序条件。" }],
  };
  const result = { type: "function_call_output", call_id: "call-test", output: "测试结果已返回" };
  const calls = [
    {
      ...base,
      inference_call_id: "first",
      model: "example-model",
      response_id: "r1",
      execution: execution(1, 2101),
      usage: { input_tokens: 2048, output_tokens: 81, cached_input_tokens: 1536 },
      response_item_ids: ["item-test"],
      raw_request_payload_id: put("req1", {
        input: [extras, instruction],
        model: "example-model",
        api_key: "do-not-show",
      }),
      raw_response_payload_id: put("res1", {
        response_id: "r1",
        output_items: [
          { type: "function_call", call_id: "call-test", name: "exec_command", arguments: "{}" },
        ],
      }),
    },
    {
      ...base,
      inference_call_id: "second",
      model: "example-model",
      response_id: "r2",
      execution: execution(4100, 6900),
      usage: { input_tokens: 2640, output_tokens: 124, cached_input_tokens: 1920 },
      raw_request_payload_id: put("req2", {
        model: "example-model",
        previous_response_id: "r1",
        input: [result],
        stream: true,
      }),
      prepared_prompt_payload_id: put("prep", { input: [extras, instruction, result], tools: [] }),
      raw_response_payload_id: put("res2", { response_id: "r2", output_items: [output] }),
    },
  ];
  const tools = [
    {
      ...base,
      tool_call_id: "test",
      kind: { type: "exec_command" },
      execution: execution(2101, 2500),
      model_visible_call_id: "call-test",
      terminal_operation_id: "start",
      model_visible_call_item_ids: ["item-test"],
      raw_invocation_payload_id: put("cmd", {
        payload: { type: "function", arguments: JSON.stringify({ cmd: "npm test", token: "do-not-show" }) },
      }),
      raw_result_payload_id: put("session", { value: { session_id: 42 } }),
    },
    {
      ...base,
      tool_call_id: "poll",
      kind: { type: "write_stdin" },
      execution: execution(2501, 4100),
      terminal_operation_id: "wait",
      raw_invocation_payload_id: put("poll", { session_id: 42, chars: "" }),
      raw_result_payload_id: put("done", { value: { exit_code: exitCode, output: "测试结果已返回" } }),
    },
  ];
  const state = {
    started_at_unix_ms: start,
    root_thread_id: "example",
    raw_payloads: raw,
    codex_turns: [{ ...base, execution: execution(0, 6900) }],
    tool_calls: tools,
    inference_calls: calls,
    terminal_sessions: { shell: { operation_ids: ["start", "wait"], created_by_operation_id: "start" } },
    terminal_operations: {
      start: {
        operation_id: "start",
        kind: "exec_command",
        terminal_id: "shell",
        execution: { status: "running" },
      },
      wait: {
        operation_id: "wait",
        kind: "write_stdin",
        terminal_id: "shell",
        result: { exit_code: exitCode },
      },
    },
  };
  const build = () => {
    source.revision = version(dir);
    return project(source, state, (p) => new PayloadReader(dir, 2).get(p));
  };
  return { dir, adapter, state, source, build };
}
