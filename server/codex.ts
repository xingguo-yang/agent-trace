import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import { setImmediate as yieldLoop } from "node:timers/promises";
import {
  directory,
  events,
  manifest,
  PayloadReader,
  incomplete,
  readFile,
  replay,
  version,
} from "./bundle.ts";
import { fromEvents } from "./events.ts";
import { project } from "./map.ts";
import type { Selection } from "./map.ts";
import { hash, scrub } from "./model.ts";
import type { AgentAdapter, Source, Ref, TraceBatch } from "./model.ts";
import type { Health, Payload } from "../shared.ts";

type Config = {
  root: string;
  binaries: Record<number, string | undefined>;
  since: number;
  privacy?: string;
  titles?: string;
  direct?: boolean;
  metadataOnly?: boolean;
};
const missing: Payload = { capture: "unavailable", note: "正文来源不可用" };
// Refresh existing projections once when the adapter extracts new fields.
const projectionVersion = 3;
const backgroundSources = new Map([
  ["composer_predictions", "Codex · 消息建议"],
  ["thread_title", "Codex · 生成标题"],
  ["thread_description", "Codex · 生成描述"],
]);
class Updating extends Error {}
const fingerprint = (path: string) => {
  const s = statSync(path);
  return hash(realpathSync(path), s.ino, s.mtimeMs, s.size);
};

type CodexSource = Source & {
  projectionVersion?: number;
  folder: string;
  thread: string;
  version: number;
  recorder?: string;
  restrictions?: string;
  titleKey?: string;
  restricted?: boolean;
};
type Policy = Record<string, any> | null;
function permission(thread: string, policies: Policy) {
  if (!policies) return "metadata";
  const rule = policies[thread];
  const prior = rule ? [rule.inherited, ...Object.values(rule.turns ?? {})].filter(Boolean) : [];
  if (prior.includes("off")) return "off";
  if (rule && (!prior.length || prior.some((x) => x !== "full"))) return "metadata";
  return "available";
}

// Unknown origin within an authorized recording is allowed. Explicit denials
// still apply when the recording identifies a restricted turn or thread.
function restrictions(policies: Policy) {
  const threads = new Set<string>(),
    turns = new Set<string>();
  for (const [id, rule] of Object.entries(policies ?? {})) {
    if (permission(id, policies) === "available") continue;
    threads.add(id);
    for (const turn of Object.keys(rule.turns ?? {})) turns.add(turn);
  }
  const stamp = hash(policies === null, [...threads], [...turns]);
  function restricted(x: any) {
    return (
      x &&
      (threads.has(x.thread_id) ||
        threads.has(x.forked_from_id) ||
        threads.has(x.parent_thread_id) ||
        turns.has(x.turn_id) ||
        turns.has(x.codex_turn_id))
    );
  }
  function blocked(body: any) {
    if (!threads.size) return false;
    return (
      restricted(body) ||
      (Array.isArray(body?.input) &&
        body.input.some(
          (m: any) => restricted(m) || restricted(m?.internal_chat_message_metadata_passthrough),
        ))
    );
  }
  return { stamp, restricted, blocked, active: threads.size > 0 };
}

function titles(path?: string) {
  const names = new Map<string, string>();
  if (path && existsSync(path)) {
    try {
      for (const line of readFile(path, 16 * 1024 * 1024)
        .toString()
        .split("\n")) {
        if (!line.trim()) continue;
        try {
          const row = JSON.parse(line);
          if (typeof row.thread_name === "string")
            names.set(row.id, scrub(row.thread_name).replace(/\s+/g, " ").trim().slice(0, 160));
        } catch {
          /* index may be appending its last line */
        }
      }
    } catch {
      /* optional title index */
    }
  }
  return names;
}

export class Codex implements AgentAdapter {
  config: Config;
  origin: string;
  programs = new Map<number, string>();
  health: Health = { total: 0, processed: 0, errors: 0, meta: 0, message: "正在扫描" };
  private known = new Map<string, CodexSource>();
  constructor(config: Config) {
    this.config = config;
    this.health.metadataOnly = !!config.metadataOnly;
    this.origin = hash("Codex", config.root);
    for (const [v, program] of Object.entries(config.binaries)) {
      if (program && existsSync(program)) this.programs.set(Number(v), fingerprint(program));
    }
  }

  policy() {
    const policy = this.config.privacy;
    if (!policy || !existsSync(policy)) return {};
    try {
      const data = JSON.parse(readFile(policy, 4 * 1024 * 1024).toString());
      return data.threads && typeof data.threads === "object" && !Array.isArray(data.threads)
        ? data.threads
        : null;
    } catch {
      return null;
    }
  }

  restore(rows: Source[]) {
    for (const s of rows as CodexSource[]) if (s.origin === this.origin) this.known.set(s.folder, s);
  }

  private mode(thread: string, format: number, policies: Policy) {
    const allowed = permission(thread, policies);
    if (allowed !== "available") return allowed;
    if (this.config.metadataOnly || ![2, 3].includes(format)) return "metadata";
    if (this.config.direct) return "available";
    const file = this.config.binaries[format];
    if (!file || !this.programs.has(format)) return "metadata";
    if (fingerprint(file) !== this.programs.get(format)) throw Error("录制程序已变化");
    return "available";
  }

  async load(folder: string, signal: AbortSignal, title?: string): Promise<TraceBatch | undefined> {
    signal.throwIfAborted();
    const dir = directory(this.config.root, folder),
      m = manifest(dir);
    if (m.started_at_unix_ms < this.config.since) return;
    const policy = this.policy(),
      rules = restrictions(policy);
    const mode = this.mode(m.root_thread_id, m.schema_version, policy);
    if (mode === "off") return;
    const source: CodexSource = {
      projectionVersion,
      id: hash(this.origin, m.trace_id),
      origin: this.origin,
      agent: "Codex",
      key: m.trace_id,
      session: hash(this.origin, m.root_thread_id),
      thread: m.root_thread_id,
      version: m.schema_version,
      folder,
      revision: version(dir),
      mode,
      recorder: this.programs.get(m.schema_version),
      restrictions: rules.stamp,
      titleKey: hash(title),
      title,
    };
    const log = events(dir);
    const fromLog = (bodies: boolean) => fromEvents(log, source.thread, m.started_at_unix_ms, bodies);
    const previous = this.known.get(folder);
    const metadata = (reason: string, restricted = false) => {
      source.restricted = restricted;
      if (version(dir) !== source.revision) throw new Updating();
      source.mode = "metadata";
      source.reason = reason;
      delete source.title;
      return project(source, fromLog(false), () => undefined);
    };
    if (mode === "metadata") {
      if (permission(source.thread, policy) === "metadata") return metadata("隐私设置仅允许查看元数据");
      if (previous?.mode === "available" && !this.config.metadataOnly)
        throw Error("回放程序暂时不可用，保留旧索引");
      return metadata(
        this.config.metadataOnly
          ? "已启用 --metadata，去掉此参数并重启即可读取正文"
          : "此包缺少兼容的读取方式",
      );
    }
    const denied = "历史内容受隐私设置限制，仅展示元数据";
    if (rules.active && log.some((e) => rules.restricted(e) || rules.restricted(e.payload)))
      return metadata(denied, true);
    const reader = new PayloadReader(dir, source.version);
    if (rules.active) {
      for (const { payload: p } of log) {
        for (const part of [p.request_payload, p.prepared_prompt_payload, p.metadata_payload]) {
          if (part && (incomplete(part) || rules.blocked(reader.decode(part))))
            return metadata(denied, true);
        }
      }
    }
    if (previous?.recorder && previous.recorder !== source.recorder) throw Error("无法确认原录制程序");
    let state;
    if (this.config.direct) state = fromLog(true);
    else {
      state = await replay(dir, this.config.binaries[source.version]!, signal);
      if (
        state.trace_id !== m.trace_id ||
        state.root_thread_id !== source.thread ||
        state.schema_version !== (source.version === 3 ? 4 : 2)
      )
        throw Error("快照版本不匹配");
    }
    const finals = new Map<string, string>();
    const threadSources = new Set<string>();
    for (const e of log) {
      if (e.payload?.event_type === "session_configured") {
        const config = reader.decode(e.payload.event_payload);
        if (rules.blocked(config)) return metadata(denied, true);
        const thread = config?.thread_id ?? config?.session_id ?? e.thread_id;
        if (thread === source.thread && typeof config?.thread_source === "string")
          threadSources.add(config.thread_source);
        continue;
      }
      if (e.payload?.event_type !== "turn_complete") continue;
      const last = reader.decode(e.payload.event_payload);
      if (last?.turn_id && typeof last.last_agent_message === "string")
        finals.set(last.turn_id, last.last_agent_message);
    }
    let blocked = false;
    const decoded = new Set<string>();
    const batch = project(
      source,
      state,
      (p) => {
        decoded.add(p.raw_payload_id);
        const data = reader.decode(p);
        if (rules.blocked(data)) blocked = true;
        return data;
      },
      finals,
    );
    // A known root source also identifies cancelled tasks with no recorded input.
    const task = threadSources.size === 1 && backgroundSources.get([...threadSources][0]);
    if (task) {
      for (const { node } of batch.turns) if (!node.subtask) node.backgroundTask = task;
    }
    // A tool invocation may be referenced but not needed for aggregation.
    // Validate it too before replacing the last known good index.
    for (const span of batch.spans)
      for (const ref of Object.values(span.refs)) {
        for (const { part } of ref.locator as Selection[])
          if (!decoded.has(part.raw_payload_id)) {
            reader.decode(part);
            decoded.add(part.raw_payload_id);
          }
      }
    if (blocked) return metadata(denied, true);
    if (version(dir) !== source.revision || rules.stamp !== restrictions(this.policy()).stamp)
      throw new Updating();
    return batch;
  }
  // Called serially. Compare the log before each replay to coalesce writes.
  async collect(emit: (b: TraceBatch) => Promise<void>, signal: AbortSignal, remove?: (s: Source) => void) {
    const root = this.config.root;
    const h = this.health;
    const policies = this.policy(),
      rules = restrictions(policies);
    for (const [folder, s] of this.known) {
      const allowed = permission(s.thread, policies);
      if (
        allowed === "off" ||
        (s.mode === "available" && (allowed === "metadata" || s.restrictions !== rules.stamp))
      ) {
        remove?.(s);
        this.known.delete(folder);
      }
    }
    if (!existsSync(root)) {
      Object.assign(h, { total: 0, processed: 0, errors: 0, meta: 0 });
      h.message = "未找到追踪目录，请检查录制设置";
      return;
    }
    const found = new Set<string>();
    const ready = [];
    let errors = 0,
      meta = 0;
    const names = titles(this.config.titles);
    for (const file of readdirSync(root, { withFileTypes: true })) {
      if (!file.isDirectory()) continue;
      try {
        const dir = directory(root, file.name),
          m = manifest(dir);
        if (m.started_at_unix_ms < this.config.since) continue;
        const mode = this.mode(m.root_thread_id, m.schema_version, policies);
        if (mode === "off") continue;
        found.add(file.name);
        const rev = version(dir),
          prior = this.known.get(file.name),
          title = names.get(m.root_thread_id);
        if (
          !prior ||
          prior.projectionVersion !== projectionVersion ||
          prior.revision !== rev ||
          prior.restrictions !== rules.stamp ||
          prior.titleKey !== hash(title) ||
          (mode !== prior.mode && !prior.restricted) ||
          prior.recorder !== this.programs.get(m.schema_version)
        )
          ready.push({ folder: file.name, title, start: m.started_at_unix_ms });
        else if (prior.mode === "metadata") meta++;
      } catch {
        errors++;
      }
    }
    Object.assign(h, { total: found.size, processed: found.size - ready.length, errors, meta, waiting: 0 });
    for (const item of ready.sort((a, b) => b.start - a.start)) {
      signal.throwIfAborted();
      try {
        const batch = await this.load(item.folder, signal, item.title).catch(async (error) => {
          if (!(error instanceof Updating)) throw error;
          await yieldLoop();
          return this.load(item.folder, signal, item.title);
        });
        if (batch) {
          await emit(batch);
          if (batch.source.mode === "metadata") h.meta++;
          this.restore([batch.source]);
        }
      } catch (error) {
        if (error instanceof Updating) h.waiting = (h.waiting ?? 0) + 1;
        else h.errors++;
      }
      h.processed++;
      await yieldLoop();
    }
    h.message = h.errors ? "部分包等待更新或无法解析" : h.total ? "本地追踪" : "没有可用的追踪包";
  }

  async read(data: Source, ref: Ref, signal: AbortSignal): Promise<Payload> {
    signal.throwIfAborted();
    const source = data as CodexSource,
      policy = this.policy(),
      rules = restrictions(policy);
    if (
      source.origin !== this.origin ||
      source.mode !== "available" ||
      permission(source.thread, policy) !== "available" ||
      this.config.metadataOnly ||
      (source.restrictions !== undefined && source.restrictions !== rules.stamp)
    )
      return missing;
    const dir = directory(this.config.root, source.folder);
    if (manifest(dir).trace_id !== source.key) return missing;
    if (version(dir) !== source.revision) return { ...missing, note: "追踪包正在写入，等待索引更新" };
    const reader = new PayloadReader(dir, source.version);
    const result: unknown[] = [];
    let messages = false;
    const bodies = new Map<string, any>();
    for (const part of ref.locator as Selection[]) {
      signal.throwIfAborted();
      if (incomplete(part.part)) {
        if (rules.active || part.item != null) return { ...missing, note: "正文不完整" };
        return { capture: "partial", preview: true, ...reader.preview(part.part) };
      }
      const id = part.part.raw_payload_id;
      if (!bodies.has(id)) bodies.set(id, reader.get(part.part));
      const body = bodies.get(id);
      if (!body)
        return { ...missing, note: ref.capture === "partial" ? "仅部分采集，正文不完整" : "正文不可读" };
      if (rules.blocked(body)) return { ...missing, note: "历史内容受隐私设置限制" };
      if (part.item == null) return { capture: ref.capture, value: body };
      messages = true;
      if (part.content != null) {
        const c = body.input?.[part.item]?.content?.[part.content];
        if (!c) return missing;
        result.push({ role: "user", content: [c] });
      } else {
        const m = body.output_items?.[part.item];
        if (!m) return missing;
        result.push(m);
      }
    }
    return messages ? { capture: ref.capture, value: result } : missing;
  }
}
