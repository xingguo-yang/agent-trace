import { createServer } from "node:http";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { parseArgs } from "node:util";
import {
  existsSync,
  mkdirSync,
  realpathSync,
  readFileSync,
  writeFileSync,
  rmSync,
  statSync,
  lstatSync,
} from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { execFile } from "node:child_process";
import { Codex } from "./codex.ts";
import { Store } from "./store.ts";
import { launchPage, viewer } from "./http.ts";
import { hash } from "./model.ts";

const { values: v } = parseArgs({
  options: {
    root: { type: "string" },
    home: { type: "string" },
    port: { type: "string" },
    since: { type: "string" },
    v2: { type: "string" },
    v3: { type: "string" },
    metadata: { type: "boolean" },
    once: { type: "boolean" },
    open: { type: "boolean" },
    help: { type: "boolean" },
  },
});
if (v.help) {
  console.log(
    "npm run serve -- [--root 追踪目录] [--since ISO时间] [--v3 桌面程序绝对路径] [--v2 CLI绝对路径] [--metadata] [--port 端口] [--home 私有目录] [--once] [--open]",
  );
  process.exit(0);
}
process.umask(0o077);
const home = resolve(v.home ?? join(homedir(), ".local/share/agent-trace"));
const root = resolve(
  v.root ?? process.env.CODEX_ROLLOUT_TRACE_ROOT ?? join(homedir(), ".codex/rollout-traces"),
);
const since = v.since ? Date.parse(v.since) : 0;
if (!Number.isFinite(since)) throw Error("请使用 ISO 时间指定 --since");
const port = Number(v.port ?? 4319);
if (!Number.isInteger(port) || port < 0 || port > 65535 || v.port === "") {
  console.error("端口无效，请用 --port 指定 0 到 65535 之间的整数");
  process.exit(1);
}
const binaries: Record<number, string | undefined> = v.metadata
  ? {}
  : {
      2: v.v2 ?? process.env.TRACE_CODEX_V2,
      3: v.v3 ?? process.env.TRACE_CODEX_V3,
    };
for (const file of Object.values(binaries))
  if (file && !isAbsolute(file)) throw Error("请提供录制程序绝对路径");
if (home === root || home.startsWith(root + "/")) throw Error("索引目录应独立于原始追踪目录");
mkdirSync(home, { recursive: true, mode: 0o700 });
if (lstatSync(home).isSymbolicLink() || (statSync(home).mode & 0o077) !== 0)
  throw Error("请用 --home 指定仅本人可访问的私有索引目录");
const direct = !v.metadata && !binaries[2] && !binaries[3];
const adapter = new Codex({
  direct,
  metadataOnly: v.metadata,
  titles:
    root === resolve(homedir(), ".codex/rollout-traces")
      ? join(homedir(), ".codex/session_index.jsonl")
      : undefined,
  root: existsSync(root) ? realpathSync(root) : root,
  binaries,
  since,
  privacy: join(homedir(), ".codex/langsmith_state_privacy.json"),
});
const key = hash("v2", adapter.origin, binaries, since, direct);
const config = hash(import.meta.dirname, realpathSync(home), homedir(), key, !!v.metadata);
const launch = join(home, "open" + (port === 4319 ? "" : "-" + port) + ".html");

function showPage(reused: boolean) {
  if (v.metadata) console.log("仅元数据模式，查看输入和输出请移除 --metadata 后重启");
  console.log(
    (reused ? "追踪服务已在运行，复用现有服务" : "追踪服务已启动") + "，请用浏览器打开 " + launch,
  );
  if (v.open)
    execFile(process.platform === "darwin" ? "open" : "xdg-open", [launch], (error) => {
      if (error) console.error("无法自动打开浏览器，请手动打开 " + launch);
    });
}

async function checkListener(): Promise<string | undefined> {
  const probe = randomUUID();
  const invalid = "无法验证本地启动页，请核对 --home 或重启原服务";
  try {
    const response = await fetch("http://127.0.0.1:" + port + "/", {
      method: "HEAD",
      headers: { "X-Trace-Probe": probe },
      redirect: "error",
      signal: AbortSignal.timeout(2000),
    });
    const proof = response.headers.get("X-Trace-Viewer");
    if (!response.ok || !proof) return "未识别到可复用的追踪服务";
    const file = lstatSync(launch, { throwIfNoEntry: false });
    if (!file?.isFile() || file.size > 1024 || (file.mode & 0o077) !== 0) return invalid;
    const page = readFileSync(launch, "utf8");
    if (proof !== hash(probe, page)) return invalid;
    if (response.headers.get("X-Trace-Config") !== hash(probe, page, config))
      return "已有追踪服务的项目或采集配置不同，请核对追踪目录、时间范围、回放配置及 --metadata";
  } catch {
    return "无法确认已有服务的身份";
  }
}

async function start() {
  const server = createServer();
  // Only the process holding the port should open the index and start scanning.
  if (!v.once) {
    try {
      server.listen(port, "127.0.0.1");
      await once(server, "listening");
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EADDRINUSE") {
        const reason = await checkListener();
        if (!reason) return showPage(true);
        console.error("端口 " + port + " 已被占用，" + reason + "。可用 --port 指定其他端口。");
      } else {
        console.error("无法监听 127.0.0.1:" + port + "（" + code + "）");
      }
      process.exitCode = 1;
      return;
    }
  }

  const store = new Store(join(home, key + ".sqlite"));
  adapter.restore(store.sources());
  const ctrl = new AbortController();
  const site = viewer(
    store,
    new Map([[adapter.origin, adapter]]),
    adapter.health,
    resolve(import.meta.dirname, "../dist"),
    { server, config },
  );
  async function scan() {
    let pending = false;
    const before = JSON.stringify(adapter.health);
    try {
      await adapter.collect(
        async (batch) => {
          store.write(batch);
          pending = true;
          site.notify(batch.source.session, batch.source.revision);
        },
        ctrl.signal,
        (s) => {
          store.forget(s);
          site.notify(s.session, "removed");
        },
      );
    } catch {
      adapter.health.message = "索引更新失败，请检查目录和读取权限";
      adapter.health.errors++;
    }
    if (pending || before !== JSON.stringify(adapter.health)) site.notify("", "");
  }
  if (v.once) {
    await scan();
    console.log(JSON.stringify(adapter.health));
    store.db.close();
    if (adapter.health.errors) process.exitCode = 1;
    return;
  }
  const addr = server.address();
  if (!addr || typeof addr === "string") throw Error("无法读取监听地址");
  const previous = lstatSync(launch, { throwIfNoEntry: false });
  if (previous && !previous.isFile()) throw Error("本地启动页路径无效");
  if (previous) rmSync(launch);
  writeFileSync(launch, launchPage(addr.port, site.token), { flag: "wx", mode: 0o600 });
  showPage(false);
  let timer: NodeJS.Timeout;
  async function tick() {
    await scan();
    if (!ctrl.signal.aborted) timer = setTimeout(tick, 3000);
  }
  function stop() {
    if (ctrl.signal.aborted) return;
    ctrl.abort();
    clearTimeout(timer);
    rmSync(launch, { force: true });
    site.close();
    store.db.close();
  }
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  await tick();
}

await start();
