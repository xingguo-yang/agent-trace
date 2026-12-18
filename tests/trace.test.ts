import { test } from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  realpathSync,
  symlinkSync,
  appendFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { zstdCompressSync } from "node:zlib";
import { once } from "node:events";
import { sample } from "./sample.ts";
import { commandResult, summarize } from "../server/map.ts";
import { protect } from "../server/model.ts";
import { PayloadReader } from "../server/bundle.ts";
import { Store } from "../server/store.ts";
import { viewer } from "../server/http.ts";
import { aggregate, rate } from "../shared.ts";
import { Codex } from "../server/codex.ts";

const signal = new AbortController().signal;
function setup(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "agent-fixture-")));
  const store = new Store(":memory:");
  t.after(() => {
    store.db.close();
    rmSync(root, { recursive: true, force: true });
  });
  const data = sample(root);
  const adapters = new Map([[data.adapter.origin, data.adapter]]);
  return { root, store, adapters, ...data };
}

test("模型→工具→结果，异步命令失败只计一次，轮次独立完成", async (t) => {
  const { store, build, adapters, source } = setup(t);
  const batch = build();
  store.write(batch);
  const root = batch.turns[0].node;
  const { nodes } = store.tree(root.id)!;
  const [first, cmd, poll, last] = nodes;
  assert.equal(first.links?.find((l) => l.relation === "trigger" && l.outgoing)?.id, cmd.id);
  assert.equal(cmd.links?.find((l) => l.relation === "delivery" && l.outgoing)?.id, last.id);
  assert.equal(cmd.links?.find((l) => l.relation === "poll" && l.outgoing && l.final)?.id, poll.id);
  assert.equal(poll.links?.find((l) => l.relation === "poll" && !l.outgoing)?.id, cmd.id);
  assert.equal(last.links?.find((l) => l.relation === "previous" && !l.outgoing)?.id, first.id);
  assert.equal(cmd.status, "completed");
  assert.equal(cmd.command, "failed");
  assert.equal(cmd.exitCode, 1);
  assert.equal(poll.metrics.commandFailures, 0);
  assert.equal(root.status, "completed");
  assert.equal(root.metrics.commandFailures, 1);
  assert.equal(store.session(source.session)?.metrics.commandFailures, 1);
  assert.equal(rate(root.metrics.usage), "73.72%");
  assert.equal(first.attributes?.["gen_ai.usage.input_tokens"], 2048);
  assert.equal(first.traceId, root.traceId);
  assert.equal(first.parentSpanId, root.spanId);
  const raw = await store.payload(cmd.id, "result", adapters, signal);
  assert.deepEqual(raw.value, { value: { session_id: 42 } });
  const input = await store.payload(root.id, "turn_input", adapters, signal);
  assert.deepEqual(input.value, [
    { role: "user", content: [{ type: "input_text", text: "定位同分排序问题并运行测试" }] },
  ]);
  assert.ok((await store.payload(root.id, "turn_output", adapters, signal)).value);
  for (const [node, role] of [
    [first, "request"],
    [cmd, "invocation"],
  ] as const) {
    const payload = await store.payload(node.id, role, adapters, signal);
    assert.equal(payload.redacted, true);
    assert.doesNotMatch(JSON.stringify(payload), /do-not-show/);
  }
});

test("终端操作缺少退出码时只采用同一会话内的结构化轮询结果", (t) => {
  const { state, build, store } = setup(t);
  Reflect.deleteProperty(state.terminal_operations.wait, "result");
  const batch = build();
  store.write(batch);
  const [_, original, read] = store.tree(batch.turns[0].node.id)!.nodes;
  assert.equal(original.command, "failed");
  assert.equal(original.exitCode, 1);
  assert.equal(read.exitCode, 1);
  assert.equal(read.status, "completed");
  assert.equal(batch.turns[0].node.metrics.commandFailures, 1);
  state.terminal_sessions.shell.operation_ids = ["start"];
  const other = build();
  store.write(other);
  assert.equal(other.turns[0].node.metrics.commandFailures, 0);
  assert.equal(store.span(original.id)?.command, "running");
  assert.ok(!store.span(original.id)?.links?.some((x) => x.relation === "poll" && x.outgoing && x.final));
});

test("状态、空工具列表、命名空间与增量输入独立判定", () => {
  const ns = { type: "namespace", name: "runtime", tools: [{ type: "function", name: "run" }] };
  const extra = { type: "additional_tools", tools: [ns] };
  assert.equal(summarize().definitions, "unknown");
  assert.equal(summarize({ input: [], tools: [] }).definitions, "empty");
  assert.equal(summarize({ input: [], previous_response_id: "r" }).definitions, "absent");
  assert.equal(summarize({ input: [extra], tools: [] }).tools, 1);
  assert.equal(summarize({ input: [extra], tools: [ns] }).tools, 1);
  assert.equal(summarize({ input: [extra], tools: [...ns.tools] }).tools, 2);
  assert.equal(summarize({ input: [{ type: "additional_tools" }], tools: [] }).definitions, "unknown");
  assert.equal(commandResult(undefined, { exit_code: 0 }).command, "success");
  assert.equal(commandResult(undefined, { value: { exit_code: 2 } }).command, "failed");
  assert.equal(commandResult({ execution: { status: "running" } }, {}).command, "running");
  assert.equal(commandResult(undefined, {}).command, "unknown");
  assert.equal(rate({ input: 1, cached: null, output: 1 }), "—");
  assert.equal(rate({ input: 0, cached: 0, output: 1 }), "—");
  const p = protect({
    capture: "available",
    value: { authorization: "abc", password: "def", other: "Bearer xyz" },
  });
  assert.doesNotMatch(JSON.stringify(p), /abc|def|xyz/);
});

test("重复摄取、同源恢复、异源相同 ID 隔离、事务回滚", (t) => {
  const { root, store, source, build } = setup(t);
  const batch = build();
  store.write(batch);
  const before = store.session(source.session);
  store.write(batch);
  assert.deepEqual(store.session(source.session), before);
  assert.equal(store.list("exec_command").items.length, 1);
  assert.equal(store.list("%").items.length, 0);
  batch.spans.push(batch.spans[0]);
  assert.throws(() => store.write(batch));
  assert.deepEqual(store.session(source.session), before);
  const other = join(root, "origin2");
  const b = sample(other).build();
  store.write(b);
  assert.equal(store.list().items.length, 2);
  assert.notEqual(b.source.session, source.session);
  const allowed = new Set(b.spans.map((x) => x.node.id));
  for (const n of store.tree(b.turns[0].node.id)!.nodes)
    for (const l of n.links ?? []) assert.ok(allowed.has(l.id));
  const resumed = sample(root, "other", "t2", 0);
  store.write(resumed.build());
  assert.equal(store.session(source.session)?.turnCount, 2);
  assert.equal(store.session(source.session)?.metrics.models, 4);
});

test("取消不取历史回复，历史快照不产生工具回传", (t) => {
  const { build, state, dir, store } = setup(t);
  state.codex_turns[0].execution.status = "cancelled";
  writeFileSync(
    join(dir, "payloads", "req2.json"),
    JSON.stringify({ input: [], previous_response_id: "r1" }),
  );
  const b = build();
  store.write(b);
  assert.equal(b.turns[0].refs.turn_output, undefined);
  assert.ok(
    !store
      .tree(b.turns[0].node.id)!
      .nodes.some((n) => n.links?.some((x) => x.relation === "delivery" && x.outgoing)),
  );
});

test("v3 分片拼接与不完整尾部，v2 阻止路径逃逸", (t) => {
  const { dir } = setup(t);
  const file = join(dir, "payloads", "000000.zst");
  function record(id: string, data: string) {
    const header = Buffer.alloc(10);
    header.writeUInt16LE(id.length);
    header.writeBigUInt64LE(BigInt(Buffer.byteLength(data)), 2);
    return Buffer.concat([header, Buffer.from(id), Buffer.from(data)]);
  }
  writeFileSync(
    file,
    zstdCompressSync(
      Buffer.concat([
        record("top", JSON.stringify(['{"data":', "}"])),
        record("child", '"你好"'),
        record("tail", "12345").subarray(0, -2),
      ]),
    ),
  );
  const r = new PayloadReader(dir, 3);
  assert.deepEqual(
    r.get({ raw_payload_id: "top", shard: 0, parts: [{ raw_payload_id: "child", shard: 0 }] }),
    { data: "你好" },
  );
  assert.equal(r.get({ raw_payload_id: "tail", shard: 0 }), undefined);
  const v2 = new PayloadReader(dir, 2);
  symlinkSync(join(dir, "manifest.json"), join(dir, "payloads", "link"));
  for (const path of ["../manifest.json", "payloads/link", "payloads/../manifest.json"])
    assert.equal(v2.get({ raw_payload_id: "x", path }), undefined);
});

test("正文引用过期、权限撤销、源文件删除均不返回正文", async (t) => {
  const { build, dir, store, adapters, adapter, root } = setup(t);
  const b = build();
  store.write(b);
  const id = b.turns[0].node.id;
  const get = () => store.payload(id, "turn_input", adapters, signal);
  assert.ok((await get()).value);
  adapter.config.privacy = join(root, "privacy.json");
  writeFileSync(adapter.config.privacy, JSON.stringify({ threads: { example: { turns: { t1: "off" } } } }));
  assert.equal((await get()).value, undefined);
  rmSync(adapter.config.privacy);
  appendFileSync(join(dir, "trace.jsonl"), "\n");
  assert.equal((await get()).value, undefined);
  rmSync(dir, { recursive: true });
  assert.equal((await get()).value, undefined);
  assert.ok(store.tree(id));
});

test("无录制程序仅采集元数据，跳过未变化的包", async (t) => {
  const { dir, root } = setup(t);
  const adapter = new Codex({ root, since: 0, binaries: {} });
  const events = ["codex_turn_started", "inference_started", "inference_completed", "codex_turn_ended"].map(
    (type, i) =>
      JSON.stringify({
        codex_turn_id: "turn",
        thread_id: "example",
        seq: i,
        wall_time_unix_ms: 1000 + i,
        payload: {
          type,
          inference_call_id: type.startsWith("inference") ? "call" : undefined,
          status: "completed",
        },
      }),
  );
  writeFileSync(join(dir, "trace.jsonl"), events.join("\n"));
  let hits = 0;
  for (let i = 0; i < 2; i++)
    await adapter.collect(async (b) => {
      hits++;
      assert.equal(b.spans[0].node.status, "completed");
      assert.deepEqual(b.spans[0].refs, {});
      assert.equal(b.source.mode, "metadata");
    }, signal);
  assert.equal(hits, 1);
  assert.equal(adapter.health.errors, 0);
});

test("HTTP 验证本地凭据、来源与正文读取", async (t) => {
  const { store, adapters, adapter, build } = setup(t);
  const b = build();
  store.write(b);
  const site = viewer(store, adapters, adapter.health, "dist");
  site.server.listen(0, "127.0.0.1");
  await once(site.server, "listening");
  t.after(() => site.close());
  const addr = site.server.address();
  if (!addr || typeof addr === "string") throw Error();
  const origin = "http://127.0.0.1:" + addr.port;
  const url = origin + "/api/spans/" + b.spans[0].node.id + "/payload/request";
  assert.equal((await fetch(url)).status, 401);
  const login = await fetch(origin + "/api/login", {
    method: "POST",
    headers: { origin, authorization: "Bearer " + site.token },
  });
  const cookie = login.headers.get("set-cookie")!.split(";")[0];
  assert.equal((await fetch(url, { headers: { cookie, origin: "https://example.org" } })).status, 403);
  const response = await fetch(url, { headers: { cookie } });
  assert.equal(response.status, 200);
  assert.doesNotMatch(await response.text(), /do-not-show/);
});

test("动态更新时保留可验证关联，来源撤销时清理索引", async (t) => {
  const { store, build, adapters, source } = setup(t);
  const b = build();
  store.write(b);
  store.forget(source);
  assert.equal(store.session(source.session), undefined);
  assert.equal(store.list().items.length, 0);
  assert.equal(store.tree(b.turns[0].node.id), undefined);
  assert.equal((await store.payload(b.spans[0].node.id, "request", adapters, signal)).value, undefined);
});

test("跨包结果在原命令迟到后关联，重复 ID 无法消歧时不硬连", (t) => {
  const { store, root, build } = setup(t);
  const first = build();
  const resumed = sample(root, "follow", "turn2");
  resumed.state.tool_calls.length = 0;
  resumed.state.inference_calls.shift();
  const b = resumed.build();
  store.write(b);
  const input = () =>
    store.tree(b.turns[0].node.id)!.nodes[0].links?.find((x) => x.relation === "delivery" && !x.outgoing);
  assert.equal(input(), undefined);
  store.write(first);
  assert.equal(input()?.id, first.spans.find((x) => x.node.name === "exec_command")!.node.id);
  store.write(sample(root, "other", "turn3").build());
  assert.equal(input(), undefined);
});

test("用量缺失时独立处理，子工具根据代码单元挂载", (t) => {
  const { state, build } = setup(t);
  const outer = state.tool_calls[0],
    inner = state.tool_calls[1];
  Object.assign(outer, { started_code_cell_id: "cell" });
  Object.assign(inner, { requester: { code_cell_id: "cell" } });
  Object.assign(state, { code_cells: { cell: { nested_tool_call_ids: [inner.tool_call_id] } } });
  Object.assign(state.inference_calls[0].usage, { cached_input_tokens: null });
  const b = build(),
    u = b.turns[0].node.metrics.usage;
  assert.equal(b.spans[1].node.parentSpanId, b.spans[0].node.spanId);
  assert.equal(u.input, 4688);
  assert.equal(u.cached, 1920);
  assert.equal(u.summary?.complete, 1);
  assert.equal(rate(u), "72.73%");
  assert.equal(b.turns[0].node.duration, 6900);
});

test("轮次与会话累加已知用量，按模型调用统计覆盖数，保留零值", (t) => {
  const { build } = setup(t);
  const batch = build();
  const [a, b] = batch.spans.map((s) => s.node).filter((n) => n.kind === "model");
  const turn = (calls: typeof batch.spans[number]["node"][]) => ({
    ...batch.turns[0].node,
    metrics: aggregate(calls),
  });
  b.metrics.usage = { input: null, output: null, cached: null };
  const missing = turn([b]);
  assert.equal(missing.metrics.usage.input, null);
  assert.equal(rate(missing.metrics.usage), "—");
  const partial = turn([b, a]);
  assert.equal(partial.metrics.usage.input, 2048);
  assert.equal(partial.metrics.usage.output, 81);
  assert.equal(partial.metrics.usage.cached, 1536);
  assert.equal(partial.metrics.usage.summary?.complete, 1);
  assert.equal(rate(partial.metrics.usage), "75%");
  a.metrics.usage = { input: 1024, output: 0, cached: 0 };
  const full = turn([a]);
  assert.equal(rate(full.metrics.usage), "0%");
  const session = aggregate([partial, missing, full, turn([])]);
  assert.equal(session.models, 4);
  assert.equal(session.usage.summary?.complete, 2);
  assert.equal(session.usage.input, 3072);
  assert.equal(session.usage.output, 81);
  assert.equal(session.usage.cached, 1536);
  assert.equal(rate(session.usage), "50%");
});
