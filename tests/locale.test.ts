import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { languageOf, systemMessage } from "../locale.ts";

test("Region and encoding variants, partial captures and unknown messages", () => {
  for (const tag of ["zh", "zh-CN", "zh_Hans.UTF-8", "zh-TW"]) assert.equal(languageOf(tag), "zh");
  for (const tag of ["en-US", "C", "fr", "zhx"]) assert.equal(languageOf(tag), "en");
  const note = "录制不完整，原始长度 123 字节，仅显示可读前缀";
  assert.equal(systemMessage(note, "zh"), note);
  assert.equal(
    systemMessage(note, "en"),
    "Incomplete recording (123 bytes). Showing the readable prefix only.",
  );
  assert.equal(systemMessage("constructor", "en"), "constructor");
  assert.equal(systemMessage("用户原文", "en"), "用户原文");
});

test("CLI locale, explicit overrides and stable scan counts", (t) => {
  const home = mkdtempSync(join(tmpdir(), "trace-language-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const run = (locale: string, ...args: string[]) =>
    execFileSync(process.execPath, ["server/main.ts", "--root", join(home, "missing"), ...args], {
      env: { ...process.env, HOME: home, LC_ALL: locale, TRACE_CODEX_V2: "", TRACE_CODEX_V3: "" },
      encoding: "utf8",
    });
  assert.match(run("zh_CN.UTF-8", "--help"), /追踪目录/);
  assert.doesNotMatch(run("zh_CN.UTF-8", "--lang", "en", "--help"), /\p{Script=Han}/u);
  const en = JSON.parse(run("en_US.UTF-8", "--once"));
  const zh = JSON.parse(run("en_US.UTF-8", "--lang", "zh", "--once"));
  assert.match(en.message, /Trace directory not found/);
  assert.match(zh.message, /未找到追踪目录/);
  assert.deepEqual({ ...en, message: zh.message }, zh);
});
