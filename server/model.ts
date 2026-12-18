import { createHash } from "node:crypto";
import type { Capture, NodeInfo, Role, Payload, Relation } from "../shared.ts";
export type { Relation };

export function hash(...parts: unknown[]) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);
}

export interface Source {
  id: string;
  origin: string;
  agent: string;
  key: string;
  session: string;
  revision: string;
  mode: string;
  title?: string;
  reason?: string;
}
export type Ref = { capture: Capture; locator: unknown };
export interface Indexed {
  node: NodeInfo;
  refs: Partial<Record<Role, Ref>>;
  // Scoped digests let late arrivals resolve links without retaining raw messages.
  produces: Partial<Record<Relation, string[]>>;
  consumes: Partial<Record<Relation, string[]>>;
}
export interface TraceBatch {
  source: Source;
  turns: Indexed[];
  spans: Indexed[];
}
export interface AgentAdapter {
  origin: string;
  collect(emit: (batch: TraceBatch) => Promise<void>, signal: AbortSignal): Promise<void>;
  read?(source: Source, ref: Ref, signal: AbortSignal): Promise<Payload>;
}

const sensitive =
  /(?:^|[-_])(?:authorization|cookies?|api[-_]?key|password|passwd|secret|token|encrypted_content|private_key|accessKeyId|accessToken|refreshToken|clientSecret)$/i;
const mask = "[***]";
export function scrub(text: string) {
  return text
    .replace(/\b((?:set-)?cookie\s*:\s*)[^\r\n]+/gi, "$1" + mask)
    .replace(/-----BEGIN [\w ]*PRIVATE KEY-----[\s\S]*?-----END [\w ]*PRIVATE KEY-----/g, mask)
    .replace(/\b(Bearer|Basic)\s+[\w.\-+/=]+/gi, "$1 " + mask)
    .replace(/\b(?:sk-[\w-]{12,}|gh[pousr]_[\w-]{16,}|github_pat_[\w-]{16,}|AKIA[A-Z0-9]{16})\b/g, mask)
    .replace(
      /(\b[\w-]*(?:api[_-]?key|password|passwd|secret|token|authorization|cookie)\b["']?\s*[:=]\s*["']?)[^"'\s,;}]+/gi,
      "$1" + mask,
    );
}
export function protect(payload: Payload): Payload {
  if (payload.value === undefined) return payload;
  let changed = false;
  function visit(x: unknown, depth: number): unknown {
    if (depth > 64) {
      changed = true;
      return mask;
    }
    if (typeof x === "string") {
      if (/^\s*[\[{]/.test(x) && depth < 8) {
        try {
          const object = JSON.parse(x);
          const safe = JSON.stringify(visit(object, depth + 1));
          return safe === JSON.stringify(object) ? x : safe;
        } catch {
          /* Plain text with an opening bracket. */
        }
      }
      const result = scrub(x);
      if (result !== x) changed = true;
      return result;
    }
    if (Array.isArray(x)) {
      if (x.length === 2 && typeof x[0] === "string" && sensitive.test(x[0])) {
        changed = true;
        return [x[0], mask];
      }
      return x.map((value) => visit(value, depth + 1));
    }
    if (x && typeof x === "object") {
      const pair = x as Record<string, unknown>;
      const name = pair.name ?? pair.key;
      return Object.fromEntries(
        Object.entries(x).map(([key, value]) => {
          if (
            sensitive.test(key) ||
            (key === "value" && typeof name === "string" && sensitive.test(name))
          ) {
            changed = true;
            return [key, mask];
          }
          return [key, visit(value, depth + 1)];
        }),
      );
    }
    return x;
  }
  const value = visit(payload.value, 0);
  const text = JSON.stringify(value);
  if (Buffer.byteLength(text) > 8 * 1024 * 1024)
    return {
      capture: "partial",
      redacted: changed,
      preview: true,
      note: "预览受限，仅显示开头部分",
      value: text.slice(0, 256 * 1024),
    };
  return { ...payload, value, redacted: changed };
}
