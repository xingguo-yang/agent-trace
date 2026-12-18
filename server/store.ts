import { systemMessage } from "../locale.ts";
import { DatabaseSync } from "node:sqlite";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import { aggregate } from "../shared.ts";
import type { NodeInfo, Session, SessionScope, Role, Tree, Page, Payload } from "../shared.ts";
import { hash, protect } from "./model.ts";
import type { TraceBatch, Source, AgentAdapter, Indexed, Relation, Ref } from "./model.ts";

const pageSize = 60;
// A mixed session stays visible. Child threads do not classify the parent.
const sessionInfo = `
  SELECT s.*, (
    SELECT CASE WHEN count(*) = count(json_extract(data,'$.backgroundTask'))
      THEN min(json_extract(data,'$.backgroundTask')) END
    FROM turns WHERE session=s.id AND json_extract(data,'$.subtask') IS NOT 1
  ) AS task FROM sessions s`;
function page<T>(rows: T[], offset: number): Page<T> {
  return { items: rows.slice(0, pageSize), next: rows.length > pageSize ? offset + pageSize : null };
}
function parse(row: Record<string, unknown>): NodeInfo {
  return JSON.parse(String(row.data));
}
export class Store {
  db: DatabaseSync;
  constructor(file: string) {
    this.db = new DatabaseSync(file);
    // Search both names of generated tasks without changing the stored index or custom titles.
    this.db.function("task_english", { deterministic: true }, (task) =>
      typeof task === "string" ? systemMessage(task, "en") : null,
    );
    this.db.exec(`
    PRAGMA foreign_keys=ON;
    PRAGMA journal_mode=WAL;
    PRAGMA busy_timeout=3000;
    CREATE TABLE IF NOT EXISTS sources(id TEXT PRIMARY KEY,source TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY,agent TEXT,updated INTEGER,title TEXT);
    CREATE INDEX IF NOT EXISTS recent ON sessions(updated DESC);
    CREATE TABLE IF NOT EXISTS turns(
      id TEXT PRIMARY KEY,session TEXT REFERENCES sessions(id),source TEXT REFERENCES sources(id),start INTEGER,data TEXT);
    CREATE INDEX IF NOT EXISTS rounds ON turns(session,start);
    CREATE INDEX IF NOT EXISTS snapshots ON turns(source);
    CREATE TABLE IF NOT EXISTS spans(
      id TEXT PRIMARY KEY,turn TEXT REFERENCES turns(id) ON DELETE CASCADE,seq INTEGER,data TEXT);
    CREATE INDEX IF NOT EXISTS children ON spans(turn,seq);
    CREATE TABLE IF NOT EXISTS payload_refs(
      span TEXT REFERENCES spans(id) ON DELETE CASCADE,role TEXT,ref BLOB, PRIMARY KEY(span,role));
    CREATE TABLE IF NOT EXISTS links(
      span TEXT REFERENCES spans(id) ON DELETE CASCADE,relation TEXT,producer INTEGER,proof TEXT,
      PRIMARY KEY(span,relation,producer,proof));
    CREATE INDEX IF NOT EXISTS evidence ON links(relation,proof,producer);
    `);
  }
  sources(): Source[] {
    return this.db
      .prepare("SELECT source FROM sources")
      .all()
      .map((x) => JSON.parse(String(x.source)));
  }
  forget(s: Source) {
    // Remove local projections when the source's previous privacy grant is withdrawn.
    this.db.exec("BEGIN");
    try {
      this.db.prepare("DELETE FROM turns WHERE source=?").run(s.id);
      this.db.prepare("DELETE FROM sources WHERE id=?").run(s.id);
      this.db
        .prepare(
          "UPDATE sessions SET title=NULL,updated=(SELECT max(coalesce(json_extract(data,'$.end'),start)) FROM turns WHERE session=?) WHERE id=?",
        )
        .run(s.session, s.session);
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  write(batch: TraceBatch) {
    const { source: s, turns, spans } = batch,
      db = this.db;
    const insertTurn = db.prepare("INSERT INTO turns VALUES(?,?,?,?,?)");
    const insertSpan = db.prepare("INSERT INTO spans VALUES(?,?,?,?)");
    const insertRef = db.prepare("INSERT INTO payload_refs VALUES(?,?,?)");
    const insertLink = db.prepare("INSERT OR IGNORE INTO links VALUES(?,?,?,?)");
    const put = (r: Indexed) => {
      const n = r.node;
      if (n.sessionId !== s.session || n.revision !== s.revision) throw Error("来源不一致");
      insertSpan.run(n.id, n.turnId, n.seq ?? 0, JSON.stringify(n));
      for (const [role, ref] of Object.entries(r.refs)) {
        insertRef.run(n.id, role, deflateRawSync(JSON.stringify(ref), { level: 1 }));
      }
      for (const side of ["produces", "consumes"] as const) {
        for (const [rel, proofs] of Object.entries(r[side])) {
          for (const p of proofs)
            insertLink.run(n.id, rel, Number(side === "produces"), hash(s.origin, s.session, p));
        }
      }
    };
    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare("INSERT INTO sources VALUES(?,?) ON CONFLICT(id) DO UPDATE SET source=excluded.source").run(
        s.id,
        JSON.stringify(s),
      );
      db.prepare("INSERT OR IGNORE INTO sessions VALUES(?,?,0,?)").run(s.session, s.agent, s.title ?? null);
      // Atomic replacement, with deterministic public and internal keys.
      db.prepare("DELETE FROM turns WHERE source=?").run(s.id);
      for (const r of turns) {
        insertTurn.run(r.node.id, s.session, s.id, r.node.start, JSON.stringify(r.node));
        put(r);
      }
      for (const r of spans) put(r);
      db.prepare(
        "UPDATE sessions SET title=?,updated=(SELECT max(coalesce(json_extract(data,'$.end'),start)) FROM turns WHERE session=?) WHERE id=?",
      ).run(s.title ?? null, s.session, s.session);
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }

  list(query = "", offset = 0, scope: SessionScope = "all"): Page<Session> {
    const pattern = "%" + query.replace(/[\\%_]/g, "\\$&") + "%";
    const hits = this.db
      .prepare(
        `
      SELECT s.id FROM (${sessionInfo}) s
      WHERE s.updated IS NOT NULL AND (?='all' OR (s.task IS NOT NULL) = (?='background'))
      AND (?='' OR s.agent LIKE ? ESCAPE '\\' OR s.title LIKE ? ESCAPE '\\' OR s.task LIKE ? ESCAPE '\\'
        OR task_english(s.task) LIKE ? ESCAPE '\\' OR EXISTS (
        SELECT 1 FROM turns t JOIN spans n ON n.turn=t.id WHERE t.session=s.id
        AND json_extract(n.data,'$.name') LIKE ? ESCAPE '\\'))
      ORDER BY s.updated DESC,s.id LIMIT ? OFFSET ?`,
      )
      .all(scope, scope, query, pattern, pattern, pattern, pattern, pattern, pageSize + 1, offset);
    const rows = hits.map((x) => this.session(String(x.id))!);
    if (query) {
      const find = this.db.prepare(`SELECT t.id turnId,n.id,json_extract(n.data,'$.name') name
      FROM turns t JOIN spans n ON n.turn=t.id WHERE t.session=?
      AND json_extract(n.data,'$.name') LIKE ? ESCAPE '\\' ORDER BY t.start,n.seq`);
      for (const row of rows)
        if (
          ![
            row.name,
            row.agent,
            row.backgroundTask ?? "",
            systemMessage(row.backgroundTask ?? "", "en"),
          ].some((x) => x.toLowerCase().includes(query.toLowerCase()))
        ) {
          row.matches = find
            .all(row.id, pattern)
            .map((m) => ({ turnId: String(m.turnId), id: String(m.id), name: String(m.name) }));
        }
    }
    return page(rows, offset);
  }
  private rounds(id: string) {
    let index = 0;
    return this.db
      .prepare("SELECT data FROM turns WHERE session=? ORDER BY start,id")
      .all(id)
      .map((row) => {
        const n = parse(row);
        if (!n.subtask) n.index = ++index;
        return n;
      });
  }
  session(id: string): Session | undefined {
    const s = this.db.prepare(sessionInfo + " WHERE s.id=?").get(id);
    const turns = this.rounds(id);
    if (!s || !turns.length) return;
    const top = turns.filter((t) => !t.subtask);
    const first = top[0] ?? turns[0],
      last = top.at(-1) ?? turns.at(-1)!;
    const title = top.find((t) => t.roles.turn_input)?.name;
    return {
      id,
      sessionId: id,
      turnId: "",
      kind: "session",
      agent: String(s.agent),
      lastActive: Number(s.updated),
      backgroundTask: s.task ? String(s.task) : undefined,
      generatedName: !s.title && (!!s.task || !title),
      name: String(s.title || s.task || title || (top.length ? "未命名会话" : "子任务")),
      reason: first.reason,
      revision: hash(turns.map((t) => t.revision)),
      start: first.start,
      end: last.end,
      duration:
        top.length && top.every((t) => t.duration !== null) ? top.reduce((n, t) => n + t.duration!, 0) : null,
      status: top.some((t) => t.status === "running") ? "running" : last.status,
      capture: turns.every((t) => t.capture === "metadata") ? "metadata" : "available",
      roles: {},
      metrics: aggregate(turns),
      turnCount: top.length,
    };
  }
  turns(id: string, offset = 0) {
    return page(this.rounds(id).slice(offset, offset + pageSize + 1), offset);
  }

  // Resolve only unique, preceding producers. Late batches need no rewrite.
  tree(turn: string): Tree | undefined {
    const row = this.db.prepare("SELECT data FROM turns WHERE id=?").get(turn);
    if (!row) return;
    const root = parse(row);
    const nodes = this.db
      .prepare("SELECT data FROM spans WHERE turn=? AND id<>? ORDER BY seq,id")
      .all(turn, turn)
      .map(parse);
    const nodeMap = new Map(nodes.map((n) => [n.id, n]));
    const edges = this.db
      .prepare(
        `SELECT DISTINCT n.id, x.relation, x.producer, m.id target, m.turn,
        json_extract(m.data,'$.name') name, json_extract(m.data,'$.index') idx,
        json_extract(m.data,'$.exitCode') exitCode
      FROM spans n JOIN links x ON x.span=n.id JOIN links y
        ON y.proof=x.proof AND y.relation=x.relation AND y.producer<>x.producer
      JOIN spans m ON m.id=y.span
      WHERE n.turn=? AND n.id<>m.id
        AND (SELECT count(*) FROM links p WHERE p.relation=x.relation AND p.proof=x.proof AND p.producer=1)=1
        AND (x.relation='nested' OR
          CASE WHEN n.turn=m.turn THEN (CASE WHEN x.producer THEN n.seq < m.seq ELSE m.seq < n.seq END)
          ELSE (CASE WHEN x.producer THEN json_extract(n.data,'$.start') < json_extract(m.data,'$.start')
                     ELSE json_extract(m.data,'$.start') < json_extract(n.data,'$.start') END) END)
      ORDER BY m.seq`,
      )
      .all(turn);
    for (const e of edges) {
      const n = nodeMap.get(String(e.id));
      if (!n) continue;
      (n.links ??= []).push({
        relation: e.relation as Relation,
        outgoing: !!e.producer,
        final: e.relation === "poll" && e.exitCode != null,
        id: String(e.target),
        turnId: String(e.turn),
        name: String(e.name) + (e.idx ? " #" + e.idx : ""),
      });
    }
    return { root, nodes };
  }
  span(id: string) {
    const r = this.db.prepare("SELECT turn FROM spans WHERE id=?").get(id);
    if (!r) return;
    const tree = this.tree(String(r.turn))!;
    return id === tree.root.id ? tree.root : tree.nodes.find((n) => n.id === id);
  }
  async payload(
    id: string,
    role: Role,
    adapters: Map<string, AgentAdapter>,
    signal: AbortSignal,
    revision?: string,
  ): Promise<Payload> {
    const r = this.db
      .prepare(
        `SELECT s.source,p.ref FROM payload_refs p JOIN spans n ON n.id=p.span
      JOIN turns t ON t.id=n.turn JOIN sources s ON s.id=t.source WHERE p.span=? AND p.role=?`,
      )
      .get(id, role);
    if (!r) return { capture: "unavailable", note: "未采集正文" };
    const s: Source = JSON.parse(String(r.source));
    const adapter = adapters.get(s.origin);
    if (!adapter?.read || s.mode !== "available") return { capture: "unavailable", note: "仅元数据" };
    if (revision && revision !== s.revision) return { capture: "unavailable", note: "追踪包已更新" };
    try {
      const ref: Ref = JSON.parse(
        inflateRawSync(r.ref as Uint8Array, { maxOutputLength: 64 * 1024 * 1024 }).toString(),
      );
      return protect(await adapter.read(s, ref, signal));
    } catch {
      return { capture: "unavailable", note: "正文来源不可用" };
    }
  }
}
