import type { Part } from "./bundle.ts";

// Project the same fields consumed by map.ts from v2/v3 trace events.
// A metadata-only pass never registers or dereferences a payload.
type Row = Record<string, any>;
export function fromEvents(log: Row[], thread: string, start: number, bodies: boolean) {
  const turns: Row = Object.create(null),
    calls: Row = Object.create(null);
  const tools: Row = Object.create(null),
    compactions: Row = Object.create(null);
  const payloads: Row = Object.create(null),
    cells: Row = Object.create(null);
  const operations: Row = Object.create(null),
    sessions: Row = Object.create(null);
  const visible = new Map<string, Row>();
  function ref(part?: Part) {
    if (!bodies || !part) return;
    if (!part.raw_payload_id) throw Error("缺少正文标识");
    payloads[part.raw_payload_id] = part;
    return part.raw_payload_id;
  }
  for (const e of log) {
    const p = e.payload;
    const turn = e.codex_turn_id ?? p.codex_turn_id;
    const make = () => ({
      thread_id: e.thread_id ?? p.thread_id ?? thread,
      codex_turn_id: turn,
      execution: { status: "running", started_at_unix_ms: e.wall_time_unix_ms, started_seq: e.seq },
    });
    const end = (row?: Row) => {
      if (row)
        Object.assign(row.execution, {
          status: p.status ?? p.type.split("_").at(-1),
          ended_at_unix_ms: e.wall_time_unix_ms,
          ended_seq: e.seq,
        });
    };
    const id = p.tool_call_id;
    switch (p.type) {
      case "codex_turn_started":
        turns[turn] = make();
        break;
      case "codex_turn_ended":
        end(turns[turn]);
        break;
      case "inference_started":
        calls[p.inference_call_id] = {
          ...make(),
          model: p.model,
          inference_call_id: p.inference_call_id,
          raw_request_payload_id: ref(p.request_payload),
          prepared_prompt_payload_id: ref(p.prepared_prompt_payload),
        };
        break;
      case "inference_completed":
      case "inference_failed":
      case "inference_cancelled":
      case "inference_interrupted": {
        const call = calls[p.inference_call_id];
        if (!call) break;
        end(call);
        call.response_id = p.response_id;
        call.raw_response_payload_id = ref(p.response_payload ?? p.partial_response_payload);
        break;
      }
      case "compaction_request_started":
        compactions[p.compaction_request_id] = {
          ...make(),
          compaction_request_id: p.compaction_request_id,
          raw_request_payload_id: ref(p.request_payload),
        };
        break;
      case "compaction_request_completed":
      case "compaction_request_failed":
      case "compaction_request_cancelled": {
        const entry = compactions[p.compaction_request_id];
        if (entry) {
          end(entry);
          entry.raw_response_payload_id = ref(p.response_payload);
        }
        break;
      }
      case "tool_call_started": {
        const row: Row = (tools[id] = {
          ...make(),
          tool_call_id: id,
          kind: p.kind,
          raw_invocation_payload_id: ref(p.invocation_payload),
          model_visible_call_id: p.model_visible_call_id,
        });
        if (p.model_visible_call_id) visible.set(p.model_visible_call_id, row);
        const cell = cells[p.requester?.runtime_cell_id];
        if (cell) cell.nested_tool_call_ids.push(id);
        if (bodies && ["exec_command", "write_stdin"].includes(p.kind?.type)) {
          row.terminal_operation_id = id;
          operations[id] = { operation_id: id, kind: p.kind.type, execution: { status: "unknown" } };
          if (p.kind.type === "exec_command") {
            operations[id].terminal_id = id;
            sessions[id] = { created_by_operation_id: id, operation_ids: [id] };
          }
        }
        break;
      }
      case "tool_call_ended":
        if (tools[id]) {
          end(tools[id]);
          tools[id].raw_result_payload_id = ref(p.result_payload);
        }
        break;
      case "code_cell_started": {
        const outer = visible.get(p.model_visible_call_id);
        if (outer) outer.started_code_cell_id = p.runtime_cell_id;
        cells[p.runtime_cell_id] = { nested_tool_call_ids: [] };
        break;
      }
      case "stdin_target_resolved":
        if (operations[id] && sessions[p.exec_tool_call_id]) {
          operations[id].terminal_id = p.exec_tool_call_id;
          sessions[p.exec_tool_call_id].operation_ids.push(id);
        }
        break;
      case "tool_call_runtime_started":
        if (operations[id]) operations[id].execution.status = "running";
        break;
      case "tool_call_runtime_ended":
        if (operations[id]) {
          operations[id].execution.status = p.status;
          operations[id].result_id = ref(p.runtime_payload);
        }
        break;
    }
  }
  return {
    root_thread_id: thread,
    started_at_unix_ms: start,
    codex_turns: turns,
    inference_calls: calls,
    tool_calls: tools,
    code_cells: cells,
    terminal_sessions: sessions,
    terminal_operations: operations,
    compaction_requests: compactions,
    raw_payloads: payloads,
    eventStream: true,
  };
}
