import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchPage } from "../server/http.ts";

test("重复启动只打开同配置实例，拒绝其他服务、不同配置和过期启动页", { timeout: 20000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "trace-launch-"));
  const opened = join(dir, "opened");
  // Keep --open local to this test, including when a failure would trigger it unexpectedly.
  writeFileSync(
    join(dir, process.platform === "darwin" ? "open" : "xdg-open"),
    '#!/bin/sh\nprintf "%s" "$1" > "$HOME/opened"\n',
    { mode: 0o700 },
  );
  const env = {
    ...process.env,
    LC_ALL: "zh_CN.UTF-8",
    HOME: dir,
    PATH: dir,
    TRACE_CODEX_V2: "",
    TRACE_CODEX_V3: "",
  };
  const requests: string[] = [];
  const other = createServer((req, res) => {
    requests.push(JSON.stringify([req.method, req.url, req.headers]));
    res.end();
  });
  t.after(() => {
    if (other.listening) other.close();
    rmSync(dir, { recursive: true, force: true });
  });
  other.listen(0, "127.0.0.1");
  await once(other, "listening");
  const addr = other.address();
  assert.ok(addr && typeof addr !== "string");
  const port = String(addr.port);
  const page = join(dir, "open-" + port + ".html");
  const start = (...flags: string[]) =>
    spawn(
      process.execPath,
      ["server/main.ts", "--root", join(dir, "empty"), "--home", dir, "--port", port, ...flags],
      { env, timeout: 10000 },
    );
  async function run(...flags: string[]) {
    const proc = start(...flags);
    let output = "";
    proc.stdout.on("data", (data) => {
      output += data;
    });
    proc.stderr.on("data", (data) => {
      output += data;
    });
    const [code] = await once(proc, "close");
    return { code, output };
  }
  const stale = launchPage(addr.port, "a".repeat(64));
  writeFileSync(page, stale, { mode: 0o600 });
  const foreign = await run("--open");
  assert.equal(foreign.code, 1);
  assert.ok(foreign.output.includes("端口 " + port + " 已被占用"));
  assert.match(foreign.output, /--port/);
  assert.equal(requests.length, 1);
  assert.doesNotMatch(requests[0], /a{64}|authorization|cookie/i);
  assert.equal(readFileSync(page, "utf8"), stale);
  assert.equal(existsSync(opened), false);
  assert.equal(
    readdirSync(dir).some((file) => file.endsWith(".sqlite")),
    false,
  );
  await new Promise<void>((done) => other.close(() => done()));

  const owner = start();
  try {
    await once(owner.stdout, "data");
    const original = readFileSync(page, "utf8");
    assert.notEqual(original, stale);
    const plain = await run();
    assert.equal(plain.code, 0);
    assert.match(plain.output, /复用现有服务/);
    assert.equal(existsSync(opened), false);
    const english = await run("--lang", "en");
    assert.equal(english.code, 0);
    assert.match(english.output, /Reusing the running trace viewer/);
    assert.doesNotMatch(english.output, /\p{Script=Han}/u);
    const reuse = await run("--open");
    assert.equal(reuse.code, 0);
    assert.equal(readFileSync(opened, "utf8"), page);
    rmSync(opened);
    assert.ok(readFileSync(page, "utf8") === original);
    for (const flags of [["--metadata"], ["--since", "2026-12-15"]]) {
      const conflict = await run("--open", ...flags);
      assert.equal(conflict.code, 1);
      assert.match(conflict.output, /配置不同/);
    }
    assert.equal(readdirSync(dir).filter((file) => file.endsWith(".sqlite")).length, 1);
    writeFileSync(page, stale);
    const invalid = await run("--open");
    assert.equal(invalid.code, 1);
    assert.match(invalid.output, /无法验证本地启动页/);
    assert.equal(existsSync(opened), false);
    assert.equal(owner.exitCode, null);
  } finally {
    if (owner.kill("SIGTERM")) await once(owner, "exit");
  }
});
