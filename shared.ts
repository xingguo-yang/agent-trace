export type Role =
  "request" | "prepared" | "response" | "invocation" | "result" | "turn_input" | "turn_output";
export type Usage = {
  input: number | null;
  output: number | null;
  cached: number | null;
  // Only aggregates carry coverage and the matched sample for the cache rate.
  summary?: { complete: number; pairedInput: number; pairedCached: number };
};
export type InputSummary = {
  count: number | null;
  incremental: boolean;
  definitions: "present" | "empty" | "absent" | "unknown";
  namespaces: number;
  tools: number;
};
export type Capture = "available" | "partial" | "unavailable";
export interface Payload {
  capture: Capture;
  value?: unknown;
  redacted?: boolean;
  note?: string;
  preview?: boolean;
}
export type Relation = "trigger" | "delivery" | "previous" | "poll" | "nested";
export type Kind = "session" | "turn" | "model" | "tool" | "compaction";
export interface Metrics {
  models: number;
  tools: number;
  failures: number;
  commandFailures: number;
  usage: Usage;
}
export interface NodeInfo {
  id: string;
  sessionId: string;
  turnId: string;
  kind: Kind;
  name: string;
  start: number;
  end: number | null;
  duration: number | null;
  status: string;
  revision: string;
  subtask?: boolean;
  /** Only generated labels can be translated. */
  generatedName?: boolean;
  /** Set by the adapter only for a recognized background task. */
  backgroundTask?: string;
  reason?: string;
  capture: string;
  roles: Partial<Record<Role, Capture>>;
  bodyVersions?: Partial<Record<Role, string>>;
  metrics: Metrics;
  traceId?: string;
  spanId?: string;
  parentSpanId?: string;
  attributes?: Record<string, string | number>;
  seq?: number;
  index?: number;
  command?: string;
  exitCode?: number;
  inputs?: Partial<Record<Role, InputSummary>>;
  links?: {
    relation: Relation;
    outgoing: boolean;
    final?: boolean;
    name: string;
    id: string;
    turnId: string;
  }[];
}
export type SessionScope = "user" | "background" | "all";
export interface Session extends NodeInfo {
  agent: string;
  lastActive: number;
  turnCount: number;
  matches?: { turnId: string; id: string; name: string }[];
}
export type Tree = { root: NodeInfo; nodes: NodeInfo[] };
export type Health = {
  total: number;
  processed: number;
  errors: number;
  meta: number;
  message: string;
  metadataOnly?: boolean;
  waiting?: number;
};
export type Page<T> = { items: T[]; next: number | null };
export function emptyMetrics(): Metrics {
  return {
    models: 0,
    tools: 0,
    failures: 0,
    commandFailures: 0,
    usage: { input: null, output: null, cached: null },
  };
}
export function aggregate(rows: NodeInfo[]) {
  const m = emptyMetrics();
  const summary = { complete: 0, pairedInput: 0, pairedCached: 0 };
  m.usage.summary = summary;
  for (const row of rows) {
    const v = row.metrics;
    if (v.models) {
      const u = v.usage;
      for (const key of ["input", "output", "cached"] as const) {
        const value = u[key];
        if (value != null) m.usage[key] = (m.usage[key] ?? 0) + value;
      }
      if (u.summary) {
        summary.complete += u.summary.complete;
        summary.pairedInput += u.summary.pairedInput;
        summary.pairedCached += u.summary.pairedCached;
      } else if (u.input != null && u.cached != null) {
        summary.pairedInput += u.input;
        summary.pairedCached += u.cached;
        if (u.output != null) summary.complete++;
      }
    }
    m.models += v.models;
    m.tools += v.tools;
    m.failures += v.failures;
    m.commandFailures += v.commandFailures;
  }
  return m;
}
export function rate(u: Usage) {
  const input = u.summary?.pairedInput ?? u.input;
  const cached = u.summary?.pairedCached ?? u.cached;
  return input != null && input > 0 && cached != null
    ? Number(((cached / input) * 100).toFixed(2)) + "%"
    : "—";
}
