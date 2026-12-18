import { test } from "node:test";
import type { TestContext } from "node:test";
import { strict as assert } from "node:assert";
import { mkdtempSync, writeFileSync, rmSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Codex } from "../server/codex.ts";
import { Store } from "../server/store.ts";
import { protect, scrub } from "../server/model.ts";
import { memoryPrompt, memoryRecording, recording } from "./recording.ts";
import { sample } from "./sample.ts";

function fixture(t: TestContext) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "trace-check-"))),
    root = join(dir, "packs");
  const demo = recording(root);
  const privacy = join(dir, "privacy.json"),
    titles = join(dir, "titles.jsonl");
  const cfg = { root, titles, privacy, direct: true, since: 0, binaries: {} };
  const c = new Codex(cfg);
  const db = new Store(":memory:");
  const signal = new AbortController().signal;
  t.after(() => {
    db.db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  let imports = 0;
  async function scan(adapter = c) {
    await adapter.collect(
      async (b) => {
        db.write(b);
        imports++;
      },
      signal,
      (s) => db.forget(s),
    );
    return imports;
  }
  function tree() {
    const session = db.list().items[0];
    return db.tree(db.turns(session.id).items[0].id)!;
  }
  const prepared = () => db.payload(tree().nodes.at(-1)!.id, "prepared", new Map([[c.origin, c]]), signal);
  return { c, cfg, db, root, privacy, titles, demo, scan, tree, prepared };
}
test("按根线程来源筛选，保留无正文的后台任务、未知来源和用户会话", async (t) => {
  const { root, scan, db, demo, privacy } = fixture(t);
  demo.configure("user");
  demo.configure("thread_title", "child");
  const prediction = recording(root, "predict", "p", "predict");
  prediction.lines.splice(1, prediction.lines.length - 2);
  prediction.lines.at(-1)!.payload.status = "cancelled";
  prediction.configure("composer_predictions");
  recording(root, "title", "t", "title").configure("thread_title");
  recording(root, "desc", "d", "desc").configure("thread_description");
  recording(root, "unknown", "u", "unknown").configure("unrecognized");
  const plugin = memoryRecording(root);
  plugin.configure("user");
  await scan();
  assert.equal(db.list().items.length, 6);
  assert.equal(db.list("", 0, "user").items.length, 2);
  const tasks = db.list("", 0, "background").items;
  assert.deepEqual(
    tasks.map((x) => x.name).sort(),
    ["Codex · 消息建议", "Codex · 生成标题", "Codex · 生成描述", "OpenViking · 记忆压缩"].sort(),
  );
  const suggested = db.list("消息建议", 0, "background").items[0];
  assert.equal(db.list("message suggestions", 0, "background").items[0].id, suggested.id);
  assert.equal(suggested.status, "cancelled");
  assert.equal(db.turns(suggested.id).items[0].roles.turn_input, undefined);
  assert.equal(db.list("消息建议", 0, "user").items.length, 0);
  assert.equal(db.list("定位同分排序 t1", 0, "user").items.length, 1);
  writeFileSync(privacy, JSON.stringify({ threads: { predict: { inherited: "metadata" } } }));
  await scan();
  assert.equal(db.session(suggested.id)?.capture, "metadata");
  assert.equal(db.session(suggested.id)?.backgroundTask, undefined);
});

test("OpenViking 仅按本轮完整模板识别，过滤保留原始输入、统计与未知会话", async (t) => {
  const { root, scan, db, c, demo, titles, cfg } = fixture(t);
  memoryRecording(root);
  const history = demo.read("prep");
  history.input[0].content[1].text = memoryPrompt;
  demo.write("prep", history);
  const request = demo.read("req1");
  request.input[1].content[1].text = memoryPrompt.split("\n")[0] + " 这段提示是什么意思？";
  demo.write("req1", request);
  await scan();
  const all = db.list().items;
  const task = db.list("OpenViking").items[0];
  assert.equal(all.length, 2);
  assert.equal(task.name, "OpenViking · 记忆压缩");
  assert.equal(task.backgroundTask, task.name);
  assert.equal(db.list("memory relevance").items.length, 2);
  assert.equal(db.list("OpenViking", 0, "user").items.length, 0);
  const visible = db.list("memory relevance", 0, "user").items;
  assert.equal(visible.length, 1);
  assert.equal(visible[0].backgroundTask, undefined);
  assert.notEqual(visible[0].id, task.id);
  assert.equal(db.session(task.id)!.metrics.models, 2);
  const turn = db.turns(task.id).items[0];
  const input = await db.payload(
    turn.id,
    "turn_input",
    new Map([[c.origin, c]]),
    new AbortController().signal,
  );
  assert.match(JSON.stringify(input.value), /示例问题/);

  const restart = new Codex(cfg);
  restart.restore(db.sources().map((source) => ({ ...source, projectionVersion: 2 })));
  assert.equal(await scan(restart), 4);
  assert.equal(await scan(restart), 4);
  writeFileSync(titles, JSON.stringify({ id: "memory", thread_name: "人工核对提示词" }));
  await scan();
  assert.equal(db.list("人工核对", 0, "user").items.length, 1);
  rmSync(titles);
  recording(root, "followup", "user-turn", "memory");
  await scan();
  assert.equal(db.session(task.id)?.backgroundTask, undefined);
  assert.equal(db.list("", 0, "user").items.length, 2);
  assert.equal(db.list("", 0, "background").items.length, 0);
});

test("分支历史仅来自当前包，禁止的原轮次在读取与重新索引时均受限", async (t) => {
  const { scan, tree, privacy, prepared, db } = fixture(t);
  await scan();
  assert.equal(db.list().items[0].turnCount, 1);
  assert.equal(tree().root.name, "定位同分排序 t1");
  assert.match(JSON.stringify((await prepared()).value), /原会话继承的规则/);
  writeFileSync(
    privacy,
    JSON.stringify({ threads: { example: { turns: { t1: "full" } }, parent: { turns: { old: "off" } } } }),
  );
  assert.equal((await prepared()).value, undefined);
  await scan();
  assert.equal(tree().root.capture, "metadata");
  assert.equal(db.list("同分").items.length, 0);
  assert.equal(db.db.prepare("select count(*) n from payload_refs").get()?.n, 0);
  rmSync(privacy);
  await scan();
  assert.ok((await prepared()).value);
  writeFileSync(privacy, JSON.stringify({ threads: { example: { inherited: "off" } } }));
  await scan();
  assert.equal(db.list().items.length, 0);
});
test("正文落后于日志，保留旧索引并在正文单独补齐后恢复", async (t) => {
  const { scan, c, demo, tree, prepared } = fixture(t);
  assert.equal(await scan(), 1);
  const before = tree();
  const good = demo.read("prep");
  writeFileSync(demo.file("prep"), "{");
  assert.equal(await scan(), 1);
  assert.equal(c.health.errors, 1);
  assert.deepEqual(tree(), before);
  assert.equal((await prepared()).value, undefined);
  demo.write("prep", { ...good, tools: [{ type: "function", name: "another" }] });
  assert.equal(await scan(), 2);
  assert.equal(tree().nodes.at(-1)?.inputs?.prepared?.tools, 3);
  assert.ok((await prepared()).value);
  assert.equal(await scan(), 2);
});
test("显式采集的可读前缀标明长度，禁止当作完整工具定义", async (t) => {
  const { scan, demo, tree, prepared } = fixture(t);
  demo.lines.find((e) => e.payload.prepared_prompt_payload)!.payload.prepared_prompt_payload.capture = {
    original_bytes: 12000,
  };
  demo.save();
  writeFileSync(demo.file("prep"), '{"prefix":"start","password":"do-not-show",');
  await scan();
  const result = await prepared();
  assert.equal(result.capture, "partial");
  assert.equal(result.preview, true);
  assert.match(result.note!, /12000/);
  assert.match(String(result.value), /start/);
  assert.doesNotMatch(String(result.value), /do-not-show/);
  assert.equal(tree().nodes.at(-1)?.inputs?.prepared?.definitions, "unknown");
});
test("回放程序临时不可用时不允许元数据覆盖完整索引", async (t) => {
  const { scan, db, tree, cfg } = fixture(t);
  await scan();
  const old = tree();
  const restart = new Codex({ ...cfg, direct: false, binaries: { 2: join(cfg.root, "not-installed") } });
  restart.restore(db.sources());
  assert.equal(await scan(restart), 1);
  assert.equal(restart.health.errors, 1);
  assert.deepEqual(tree(), old);
});
test("Codex 标题可搜索、可更新，子任务用量只计一次，耗时只计顶层", async (t) => {
  const { scan, db, root, titles } = fixture(t);
  const rename = (name: string) =>
    writeFileSync(titles, JSON.stringify({ id: "example", thread_name: name }));
  rename("真实标题");
  await scan();
  assert.equal(db.list("真实标题").items[0].name, "真实标题");
  rename("新的标题");
  await scan();
  const s = db.list("新的标题").items[0];
  assert.equal(db.list("真实标题").items.length, 0);
  const sub = sample(root, "other", "child");
  for (const x of [...sub.state.codex_turns, ...sub.state.inference_calls, ...sub.state.tool_calls])
    x.thread_id = "child";
  db.write(sub.build());
  const result = db.session(s.id)!;
  assert.equal(result.turnCount, 1);
  assert.equal(result.duration, 6900);
  assert.equal(result.metrics.models, 4);
  assert.equal(result.metrics.usage.input, 9376);
  assert.equal(result.metrics.commandFailures, 2);
  assert.equal(db.turns(s.id).items.filter((n) => n.subtask).length, 1);
});
test("环境变量、认证键值对、Cookie 和嵌套参数脱敏", () => {
  const val = protect({
    capture: "available",
    value: {
      headers: [{ name: "Authorization", value: "secret-marker" }, ["Cookie", "secret-marker"]],
      env: { OPENAI_API_KEY: "secret-marker" },
      args: JSON.stringify({ clientSecret: "secret-marker" }),
    },
  });
  assert.equal(val.redacted, true);
  assert.doesNotMatch(JSON.stringify(val), /secret-marker/);
  assert.doesNotMatch(scrub("Cookie: test=abc; other=secret-marker"), /secret-marker/);
});
