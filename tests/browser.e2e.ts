import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, writeFileSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as wait } from "node:timers/promises";
import { chromium } from "playwright-core";
import { memoryRecording, recording } from "./recording.ts";

test("真实启动页、正文、分支、关联、折叠、实时刷新、窄屏、权限与重启", { timeout: 90000 }, async (t) => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "trace-browser-")));
  const root = join(base, ".codex/rollout-traces"),
    home = join(base, "viewer");
  const launch = join(home, "open-0.html");
  const data = recording(root);
  memoryRecording(root);
  recording(root, "prediction", "p", "prediction", Date.now() - 7000).configure("composer_predictions");
  const history = data.read("prep");
  history.base_instructions = { text: "遵循项目约定" };
  const [command, custom] = history.input[1].tools[0].tools;
  history.tools = [
    { type: "namespace", name: "runtime", tools: [{ ...command, description: "执行命令。" }] },
  ];
  command.description = "在指定目录执行命令。";
  command.parameters = {
    type: "object",
    required: ["cmd"],
    properties: {
      cmd: { type: "string", description: "要运行的命令" },
      mode: { type: "string", enum: ["safe", "normal"], default: "safe" },
    },
  };
  custom.description = "按输入格式提交脚本。".repeat(500);
  custom.format = { type: "grammar", syntax: "lark", definition: "start: SCRIPT" };
  history.input.splice(1, 0, {
    role: "developer",
    content: [
      { type: "input_text", text: "请先**核对参数**。" + "使用项目默认配置。".repeat(30) + "末尾标记" },
    ],
  });
  const context = '<openviking-context>\n记忆正文\n<img src="test">\n</openviking-context>';
  history.input.push({ role: "developer", content: [{ type: "input_text", text: context }] });
  data.write("prep", history);
  const older = Date.now() - 3600000;
  const rows = Array.from({ length: 60 }, (_, i) =>
    recording(root, "long-" + i, "q" + i, "long", older + i * 20000),
  );
  const titles = join(base, ".codex/session_index.jsonl");
  writeFileSync(
    titles,
    [
      { id: "example", thread_name: "候选人搜索排序" },
      { id: "long", thread_name: "多轮调试" },
    ]
      .map((x) => JSON.stringify(x))
      .join("\n"),
  );
  const env = {
    ...process.env,
    HOME: base,
    CODEX_ROLLOUT_TRACE_ROOT: root,
    TRACE_CODEX_V2: "",
    TRACE_CODEX_V3: "",
  };
  const run = (args: string[]) =>
    spawn(process.execPath, ["server/main.ts", "--home", home, "--port", "0", ...args], {
      env,
      stdio: "ignore",
    });
  let server = run([]);
  async function stop() {
    if (server.exitCode === null && server.signalCode === null) {
      const closed = once(server, "exit");
      server.kill("SIGTERM");
      await closed;
    }
  }
  t.after(async () => {
    await stop();
    rmSync(base, { recursive: true, force: true });
  });
  const browser = await chromium.launch({ channel: process.env.TRACE_BROWSER || "chrome", headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ locale: "zh-CN", viewport: { width: 1360, height: 820 } });
  page.setDefaultTimeout(10000);
  const errors: string[] = [];
  let bodies = 0,
    trees = 0;
  page.on("pageerror", (e) => errors.push(e.name));
  page.on("request", (req) => {
    const p = new URL(req.url()).pathname;
    if (p.includes("/payload/")) bodies++;
    if (p.endsWith("/tree")) trees++;
  });
  page.on("response", (r) => {
    if (r.status() >= 400 && r.status() !== 401) errors.push("HTTP " + r.status());
  });
  const see = async (s: string, text: string) => page.locator(s).filter({ hasText: text }).first().waitFor();
  const click = async (s: string, text: string) => page.locator(s).filter({ hasText: text }).first().click();
  const checkPanelTitles = async (label: string) => {
    const headings = page.locator(".panelHead h2");
    assert.deepEqual(await headings.allTextContents(), [label + "输入", label + "输出"]);
    assert.equal(await headings.locator(":scope > svg").count(), 0);
  };
  const checkConversation = async () => {
    const headings = await page.locator(".conversation .panelHead h2").allTextContents();
    assert.ok(headings.length >= 2);
    assert.equal(headings.length % 2, 0);
    assert.deepEqual(headings.slice(0, 2), ["第 1 轮 · 输入", "第 1 轮 · 输出"]);
    const positions = await page
      .locator(".exchangePair")
      .first()
      .locator(".panel")
      .evaluateAll((panels) =>
        panels.map((panel) => ({
          head: panel.querySelector(".panelHead")!.getBoundingClientRect().y,
          body: panel.querySelector(".body")!.getBoundingClientRect().y,
        })),
      );
    assert.equal(positions.length, 2);
    assert.ok(positions.every((p) => p.head < p.body));
    assert.equal(Math.round(positions[0].head), Math.round(positions[1].head));
    assert.equal(Math.round(positions[0].body), Math.round(positions[1].body));
  };
  const launchUI = async () => {
    for (let i = 0; i < 100 && !existsSync(launch); i++) await wait(50);
    assert.ok(existsSync(launch));
    await page.goto(pathToFileURL(launch).href).catch(() => {});
    await see(".example", "63 个包");
    assert.equal(new URL(page.url()).hash, "");
    assert.equal((await fetch(new URL("/api/sessions", page.url()))).status, 401);
  };
  await launchUI();
  const scope = page.getByRole("combobox", { name: "会话类型" });
  const search = page.getByRole("searchbox");
  assert.equal(await scope.inputValue(), "user");
  assert.equal(await page.getByRole("switch").count(), 0);
  await see(".headline", "候选人搜索排序");
  assert.equal(await page.locator(".taskTag").count(), 0);
  await search.fill("OpenViking");
  await see("#tree .empty", "没有匹配的记录");
  await scope.selectOption("background");
  await see("#tree .taskTag", "后台");
  await see(".headline", "OpenViking · 记忆压缩");
  const language = page.locator("select.language");
  await language.selectOption("en");
  await see(".headline", "OpenViking · Memory compression");
  assert.equal(await page.getByRole("combobox", { name: "Session type" }).inputValue(), "background");
  assert.equal(await search.inputValue(), "OpenViking");
  await language.selectOption("zh");
  assert.equal(await search.inputValue(), "OpenViking");
  await search.clear();
  await see(".session .branchSelect", "Codex · 消息建议");
  assert.equal(await page.locator("#tree .session").count(), 2);
  assert.equal(await page.locator("#tree .taskTag").count(), 2);
  await click(".session .branchSelect", "Codex · 消息建议");
  await see(".exchange", "后台任务");
  await scope.selectOption("all");
  await see(".session .branchSelect", "候选人搜索排序");
  assert.equal(await page.locator("#tree .session").count(), 4);
  await see(".headline", "Codex · 消息建议");
  await click(".session .branchSelect", "OpenViking · 记忆压缩");
  await see(".crumb", "后台会话");
  await see(".exchange", "示例问题");
  await see(".metrics", "4,688");
  await scope.selectOption("user");
  await see(".headline", "候选人搜索排序");
  assert.equal(await page.locator(".taskTag").count(), 0);
  await click("#tree .session .branchSelect", "候选人搜索排序");
  await see(".exchange", "定位同分排序 t1");
  await see(".exchange", "同分时");
  await checkConversation();
  assert.match(await page.locator(".sessionTime").first().innerText(), /^\d\d:\d\d$/);
  assert.doesNotMatch(await page.locator(".conversation").innerText(), /原会话继承的规则/);
  await click(".exchange button", "第 1 轮");
  await see(".breakdownHeader", "1 次命令失败");
  const totalRows = await page.locator("button.detailRow").count();
  await click(".breakdownHeader button", "只看失败");
  const failedRows = await page.locator("button.detailRow").count();
  assert.ok(failedRows > 0 && failedRows < totalRows);
  assert.equal(await page.locator("button.detailRow .dot.error").count(), failedRows);
  await click(".breakdownHeader button", "查看全部");
  assert.equal(await page.locator("button.detailRow").count(), totalRows);
  await checkPanelTitles("本轮");
  await see(".metrics", "73.72%");
  await click("button.detailRow", "sample-model #2");
  await see(".note", "本次未携带工具定义");
  await see(".note", "可在“历史输入”查看工具定义");
  await click(".panelHead button", "历史输入");
  await see(".note", "2 个工具定义");
  await click(".headline button", "Markdown");
  await see(".message", "原会话继承的规则");
  const panel = page.locator(".panel").first();
  await checkPanelTitles("模型");
  assert.equal(await page.locator(".panelHead .infoHint").count(), 1);
  await see(".fold > summary", "遵循项目约定");
  await see(".fold > summary", "助手");
  await see(".fold > summary", "工具结果");
  assert.equal(await page.locator(".panel .fold[open]").count(), 0);
  // Check clipboard data without writing to the user's system clipboard.
  await page.evaluate(() =>
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async (s: string) => {
          document.body.dataset.copied = s;
        },
      },
    }),
  );
  await page.getByRole("button", { name: "复制模型输入" }).click();
  await see(".copyFeedback", "已复制");
  const copied = await page.evaluate(() => document.body.dataset.copied || "");
  assert.match(copied, /末尾标记/);
  assert.match(copied, /要运行的命令/);
  assert.match(copied, /start: SCRIPT/);
  assert.equal(await page.getByText("OTel 追踪属性").count(), 0);
  await language.selectOption("en");
  await see(".panelHead", "Model input");
  await see(".note", "2 unique tools");
  await see(".crumb", "候选人搜索排序");
  await see(".fold > summary", "Tool definitions");
  await page.getByRole("button", { name: "Copy Model input" }).click();
  const englishCopy = await page.evaluate(() => document.body.dataset.copied || "");
  assert.match(englishCopy, /### User/);
  assert.match(englishCopy, /原会话继承的规则/);
  await language.selectOption("zh");
  const memory = panel.locator(".fold").filter({ hasText: "<openviking-context>" });
  await memory.locator("summary").click();
  assert.equal(await memory.locator(".markdown").innerText(), context);
  assert.equal(await memory.locator("img").count(), 0);
  await memory.locator("summary").click();
  const developer = panel.locator(".fold > summary").filter({ hasText: "核对参数" });
  await developer.press("Enter");
  await see(".fold .markdown strong", "核对参数");
  await language.selectOption("en");
  await see(".fold[open] .markdown strong", "核对参数");
  await see(".fold[open] .role", "Developer");
  await language.selectOption("zh");
  const batch = panel.locator(".fold").filter({ hasText: "2 个工具 · runtime" });
  const batchToggle = batch.locator(":scope > summary");
  await batchToggle.click();
  await see(".definitions h3", "runtime");
  assert.equal(await batch.locator(".toolDefinition").count(), 2);
  assert.equal(await batch.locator(".toolDefinition[open]").count(), 0);
  await see(".toolDefinition .purpose", "在指定目录执行命令。");
  await see(".toolDefinition .resent", "再次提供");
  await click(".toolDefinition > summary", "exec_command");
  await see(".toolContent dt", "必填");
  await see(".toolContent dt", "可选");
  await see(".toolContent dd", "要运行的命令");
  await see(".toolContent dd", '可选值　"safe" · "normal"');
  await see(".toolContent dd", '默认值　"safe"');
  await click(".toolDefinition > summary", "自定义输入");
  assert.equal(await batch.locator(".fullDescription .toolDescription").isVisible(), false);
  await click(".fullDescription summary", "完整说明");
  assert.equal(await batch.locator(".fullDescription .toolDescription").innerText(), custom.description);
  await click(".fullDescription summary", "完整说明");
  await click(".schema summary", "格式定义");
  await see(".schema pre", "start: SCRIPT");
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await panel.locator(".body").evaluate((el) => el.scrollWidth - el.clientWidth), 0);
  await page.setViewportSize({ width: 1360, height: 820 });
  await batchToggle.click();
  assert.equal(await batch.locator(".definitions").isVisible(), false);
  await see(".fold .markdown strong", "核对参数");
  await developer.press("Space");
  assert.equal(await panel.locator(".fold[open]").count(), 0);
  await click(".headline button", "JSON");
  await panel.locator(".json details details summary").first().click();
  await panel.locator(".json details details[open]").first().waitFor();
  await page.getByRole("button", { name: "复制模型输入" }).click();
  const json = await page.evaluate(() => document.body.dataset.copied || "");
  assert.match(json, /原会话继承的规则/);
  assert.equal(JSON.parse(json).tools[0].name, "runtime");
  const res = data.read("res2");
  res.token_usage.input_tokens = 3333;
  data.write("res2", res);
  await see(".metrics", "3,333");
  await panel.locator(".json details details[open]").first().waitFor();
  await click(".links button", "输入来自");
  await see(".status", "命令失败");
  await see(".metrics", "已完成");
  await see(".metrics", "退出码");
  await checkPanelTitles("工具");
  await click(".links button", "最终结果");
  await see(".status", "已完成");
  await click(".links button", "原命令");
  await click(".links button", "结果回传");
  await see(".note", "增量请求");
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.locator("#content").evaluate((el) => el.scrollWidth - el.clientWidth), 0);
  await page.locator("#drawer").click();
  assert.equal(await page.locator("#drawer").getAttribute("aria-expanded"), "true");
  await page.locator("#tree .row.model").first().click();
  await see(".note", "已脱敏");
  assert.equal(await page.locator("#drawer").getAttribute("aria-expanded"), "false");
  assert.equal(
    await page
      .locator(".panel .body")
      .first()
      .evaluate((e) => getComputedStyle(e).overflow),
    "visible",
  );
  await page.setViewportSize({ width: 1360, height: 820 });
  await click(".session .branchSelect", "多轮调试");
  await see(".exchange", "定位同分排序 q59");
  await page.locator(".exchange").last().waitFor();
  await wait(750);
  bodies = 0;
  const result = rows[14].read("res2");
  result.output_items[0].content[0].text = "只刷新本轮答复";
  rows[14].write("res2", result);
  await see(".exchange", "只刷新本轮答复");
  assert.equal(bodies, 1);
  trees = 0;
  await page.getByRole("searchbox").fill("exec_command");
  await page.waitForResponse((r) => r.url().includes("sessions?q=exec_command"));
  await wait(400);
  assert.ok(trees <= 1);
  const group = page.locator("#tree .group").filter({ hasText: "多轮调试" });
  const toggle = group.locator(".turn .toggle").first();
  if (!(await toggle.isVisible())) await group.locator(".session .toggle").click();
  await toggle.click();
  await group.locator(".row.tool").first().waitFor();
  await toggle.click();
  await group.locator(".row.tool").first().waitFor({ state: "hidden" });
  await page.getByRole("searchbox").fill("候选人搜索排序");
  await page.waitForFunction(() => document.querySelectorAll("#tree .session").length === 1);
  await click(".session .branchSelect", "候选人搜索排序");
  await see(".exchange", "定位同分排序 t1");
  assert.equal(await search.inputValue(), "候选人搜索排序");
  delete res.token_usage;
  data.write("res2", res);
  await see(".metrics .usageWarning", "统计不完整（1/2）");
  await language.selectOption("en");
  await see(".metrics .usageWarning", "Partial usage (1/2)");
  await language.selectOption("zh");
  await see(".metrics", "2,048");
  await see(".detailRow .usageWarning", "统计不完整（1/2）");
  await click(".exchange button", "第 1 轮");
  await see(".breakdownHeader", "1 次命令失败");
  await see(".metrics .usageWarning", "统计不完整（1/2）");
  await see(".metrics", "75%");
  await page.goto("about:blank");
  await stop();
  server = run(["--metadata"]);
  await launchUI();
  await see(".metadataBanner", "仅元数据");
  await see(".exchange", "--metadata");
  await language.selectOption("en");
  await see(".metadataBanner", "Metadata only");
  await see(".exchange", "Restart without --metadata");
  await page.reload();
  await see(".metadataBanner", "Metadata only");
  assert.equal(await page.locator("html").getAttribute("lang"), "en-US");
  await page.goto("about:blank");
  await stop();
  server = run([]);
  await launchUI();
  await see(".exchange", "定位同分排序 t1");
  const fresh = await browser.newPage({ locale: "en-US", viewport: { width: 390, height: 844 } });
  await fresh.goto(pathToFileURL(launch).href).catch(() => {});
  await fresh.locator(".example").filter({ hasText: "63 bundles" }).waitFor({ timeout: 5000 });
  assert.equal(await fresh.locator("select.language").inputValue(), "en");
  assert.equal(await fresh.locator("body").evaluate((el) => el.scrollWidth - el.clientWidth), 0);
  await fresh.close();
  await page.goto(pathToFileURL("prototype.html").href);
  await page.locator("#language").selectOption("en");
  await see(".crumb", "Debug tied scores");
  await click(".panelHead button", "Prepared prompt");
  await see(".note", "5 input items");
  await click(".links button", "Triggered");
  await see(".status", "Command failed");
  await page.locator("#language").selectOption("zh");
  await see(".status", "命令失败");
  await click(".links button", "结果回传");
  await see(".headline", "gpt-example #3");
  assert.deepEqual(errors, []);
});
