import {
  constants,
  closeSync,
  fstatSync,
  openSync,
  readFileSync,
  realpathSync,
  statSync,
  lstatSync,
  readdirSync,
} from "node:fs";
import { join, resolve, sep } from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { zstdDecompressSync, constants as z } from "node:zlib";
import { hash } from "./model.ts";

const limit = 64 * 1024 * 1024;
export function readFile(path: string, max = limit) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > max) throw Error("文件超出读取范围");
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}
export function directory(root: string, folder: string) {
  const dir = resolve(root, folder);
  if (!dir.startsWith(root + sep) || realpathSync(dir) !== dir) throw Error("追踪目录不可用");
  return dir;
}
export function manifest(dir: string) {
  const m = JSON.parse(readFile(join(dir, "manifest.json"), 65536).toString());
  if (
    !m.trace_id ||
    !m.root_thread_id ||
    !Number.isFinite(m.started_at_unix_ms) ||
    m.raw_event_log !== "trace.jsonl" ||
    m.payloads_dir !== "payloads"
  )
    throw Error("无效的包清单");
  return m as {
    trace_id: string;
    root_thread_id: string;
    schema_version: number;
    started_at_unix_ms: number;
  };
}
export function version(dir: string) {
  const log = lstatSync(join(dir, "trace.jsonl"));
  if (!log.isFile()) throw Error("无效日志");
  const m = statSync(join(dir, "manifest.json"));
  const folder = join(dir, "payloads");
  const files = lstatSync(folder, { throwIfNoEntry: false });
  if (files && !files.isDirectory()) throw Error("无效正文目录");
  const parts = files
    ? readdirSync(folder)
        .sort()
        .map((name) => {
          const s = lstatSync(join(folder, name));
          return [name, s.ino, s.size, s.mtimeMs];
        })
    : [];
  return hash(log.ino, log.size, log.mtimeMs, m.ino, m.mtimeMs, parts);
}
export function events(dir: string) {
  const lines = readFile(join(dir, "trace.jsonl")).toString().split("\n");
  const rows = [];
  for (const [index, line] of lines.entries()) {
    if (!line.trim()) continue;
    try {
      rows.push(JSON.parse(line));
    } catch {
      throw Error(index === lines.length - 1 ? "事件写入中" : "无效事件");
    }
  }
  return rows;
}
export async function replay(dir: string, binary: string, signal: AbortSignal) {
  const folder = directory(dir, "payloads");
  if (readdirSync(folder, { withFileTypes: true }).some((e) => e.isSymbolicLink()))
    throw Error("不支持符号链接");
  const temp = await mkdtemp(join(tmpdir(), "local-agent-trace-"));
  try {
    const file = join(temp, "state.json");
    const env = { ...process.env };
    delete env.CODEX_ROLLOUT_TRACE_ROOT;
    await promisify(execFile)(binary, ["debug", "trace-reduce", dir, "--output", file], {
      env,
      signal,
      timeout: 45000,
      maxBuffer: 512 * 1024,
    });
    return JSON.parse(readFile(file, 256 * 1024 * 1024).toString());
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

// Only retain the fields needed for exact reconstruction, never raw bodies.
export interface Part {
  raw_payload_id: string;
  shard?: number;
  parts?: Part[];
  path?: string;
  capture?: unknown;
  original_bytes?: number;
}
export function incomplete(p: Part): boolean {
  return !!p.capture || !!p.parts?.some(incomplete);
}
function originalLength(p: Part) {
  const details = p.capture as Record<string, unknown> | undefined;
  const size =
    p.original_bytes ?? details?.original_bytes ?? details?.original_size_bytes ?? details?.original_length;
  return typeof size === "number" && Number.isSafeInteger(size) && size >= 0 ? size : undefined;
}
export function locator(p: Part, depth = 0): Part {
  if (depth > 12) throw Error("引用过深");
  return {
    raw_payload_id: p.raw_payload_id,
    shard: p.shard,
    path: p.path,
    capture: p.capture ? true : undefined,
    original_bytes: originalLength(p),
    parts: p.parts?.map((x) => locator(x, depth + 1)),
  };
}
export class PayloadReader {
  dir: string;
  version: number;
  cache = new Map<number, Map<string, Buffer>>();
  size = 0;
  constructor(dir: string, version: number) {
    this.dir = directory(dir, "payloads");
    this.version = version;
  }
  private shard(number: number) {
    if (!Number.isSafeInteger(number) || number < 0) throw Error("无效分片");
    const hit = this.cache.get(number);
    if (hit) return hit;
    const data = zstdDecompressSync(readFile(join(this.dir, String(number).padStart(6, "0") + ".zst")), {
      finishFlush: z.ZSTD_e_flush,
      maxOutputLength: limit + 65536,
    });
    const records = new Map<string, Buffer>();
    let cursor = 0;
    while (cursor + 10 <= data.length) {
      const length = Number(data.readBigUInt64LE(cursor + 2));
      const begin = cursor + 10,
        body = begin + data.readUInt16LE(cursor);
      if (!Number.isSafeInteger(length) || body + length > data.length) break;
      records.set(data.toString("utf8", begin, body), data.subarray(body, body + length));
      cursor = body + length;
    }
    if (this.size + data.length > limit) {
      this.cache.clear();
      this.size = 0;
    }
    this.cache.set(number, records);
    this.size += data.length;
    return records;
  }
  private bytes(p: Part, depth = 0): Buffer {
    if (depth > 12) throw Error("引用过深");
    if (this.version === 2 && p.path) {
      const file = resolve(this.dir, "..", p.path);
      if (!file.startsWith(this.dir + sep) || realpathSync(file) !== file) throw Error("无效引用");
      return readFile(file);
    }
    if (this.version !== 3 || p.shard == null) throw Error("不支持该格式");
    const data = this.shard(p.shard).get(p.raw_payload_id);
    if (!data) throw Error("未找到完整记录");
    if (!p.parts?.length) return data;
    const pieces = JSON.parse(data.toString());
    if (
      !Array.isArray(pieces) ||
      pieces.length !== p.parts.length + 1 ||
      pieces.some((x) => typeof x !== "string")
    )
      throw Error("无效片段");
    const chunks = [Buffer.from(pieces[0])];
    let size = data.length;
    for (const [i, item] of p.parts.entries()) {
      const b = this.bytes(item, depth + 1);
      if ((size += b.length) > limit) throw Error("正文过大");
      chunks.push(b, Buffer.from(pieces[i + 1]));
    }
    return Buffer.concat(chunks);
  }
  // Explicitly omitted content is a valid recording. I/O or JSON failures in
  // otherwise complete records must abort the batch so the scan retries.
  decode(p?: Part) {
    if (!p || incomplete(p)) return undefined;
    return JSON.parse(this.bytes(p).toString());
  }
  preview(p: Part) {
    const length = originalLength(p);
    const note = "录制不完整" + (length === undefined ? "" : "，原始长度 " + length + " 字节");
    if (p.parts?.length) return { note };
    try {
      const bytes = this.bytes(p);
      if (bytes.length)
        return { note: note + "，仅显示可读前缀", value: bytes.subarray(0, 256 * 1024).toString() };
    } catch {
      /* omitted at the source */
    }
    return { note };
  }
  get(p?: Part) {
    try {
      return this.decode(p);
    } catch {
      return undefined;
    }
  }
}
