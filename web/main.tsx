import { createRoot } from "react-dom/client";
import { Fragment, useEffect, useState } from "react";
import { ChevronDown, ChevronRight, GitFork, Menu, Search, Database, CircleAlert } from "lucide-react";
import type { Health, NodeInfo, Session, SessionScope, Tree } from "../shared.ts";
import { bad, Detail, duration, Icon, label, status } from "./detail.tsx";
import { get, useGet, usePages } from "./api.ts";
import type { Mode } from "./payload.tsx";
import "./style.css";

type Selection = { session: string; turn: string; id: string };
type Navigation = {
  current: Selection;
  expanded: Set<string>;
  toggle: (id: string) => void;
  pick: (n: NodeInfo, keepBranches?: boolean) => void;
  version: number;
  query: string;
};
function Branch({ n, nav }: { n: NodeInfo; nav: Navigation }) {
  const session = n.kind === "session",
    open = nav.expanded.has(n.id),
    active = nav.current.id === n.id;
  return (
    <div className={n.kind + (active ? " active" : "")}>
      <button
        className="toggle"
        aria-expanded={open}
        aria-label={(open ? "折叠" : "展开") + n.name}
        onClick={() => nav.toggle(n.id)}
      >
        <span className={"chev" + (open ? " down" : "")}>
          <ChevronRight />
        </span>
      </button>
      <button
        className="branchSelect"
        aria-current={active}
        title={n.name}
        onClick={() => nav.pick(n, true)}
      >
        {session || n.subtask ? (
          <Icon n={n} />
        ) : (
          <span className="num">{String(n.index).padStart(2, "0")}</span>
        )}
        <span className="ellipsis">{n.name}</span>
        {session && n.backgroundTask && <span className="taskTag">后台</span>}
        {session ? (
          <time
            className="sessionTime"
            title={
              (n as Session).agent + " · " + new Date((n as Session).lastActive).toLocaleString("zh-CN")
            }
          >
            {new Date((n as Session).lastActive).toLocaleTimeString("zh-CN", {
              hour: "2-digit",
              minute: "2-digit",
              hourCycle: "h23",
            })}
          </time>
        ) : (
          <span className="duration">{duration(n.duration)}</span>
        )}
      </button>
    </div>
  );
}
function Calls({ turn, nav }: { turn: NodeInfo; nav: Navigation }) {
  const { data, error } = useGet<Tree>("turns/" + turn.id + "/tree", nav.version);
  if (!data) return <div className="loading">{error || "加载调用…"}</div>;
  const items = nav.query
    ? data.nodes.filter((n) => label(n).toLowerCase().includes(nav.query.toLowerCase()))
    : data.nodes;
  return (
    <div>
      {items.map((n) => {
        const active = nav.current.id === n.id;
        return (
          <button
            className={
              "row " +
              n.kind +
              (active ? " active" : "") +
              (n.parentSpanId !== turn.spanId ? " nested" : "")
            }
            key={n.id}
            title={label(n) + " · " + status(n)}
            onClick={() => nav.pick(n)}
            aria-current={active}
          >
            <Icon n={n} />
            <span className="ellipsis">{n.name}</span>
            {!!n.index && <span className="hint">#{n.index}</span>}
            {bad(n) && <span className="dot error" aria-label={status(n)} />}
            <span className={"duration" + (bad(n) ? " error" : "")}>{duration(n.duration)}</span>
          </button>
        );
      })}
      {!data.nodes.length && <div className="loading">未记录调用</div>}
    </div>
  );
}
function Rounds({ s, nav }: { s: Session; nav: Navigation }) {
  const rows = usePages<NodeInfo>("sessions/" + s.id + "/turns", nav.version);
  const matching = s.matches?.length ? new Set(s.matches.map((m) => m.turnId)) : null;
  return (
    <>
      {rows.items.map((t) => {
        if (matching && !matching.has(t.id)) return null;
        return (
          <div key={t.id}>
            <Branch n={t} nav={nav} />
            {nav.expanded.has(t.id) && (
              <Calls
                turn={t}
                nav={{ ...nav, query: matching && !s.matches?.some((m) => m.id === t.id) ? nav.query : "" }}
              />
            )}
          </div>
        );
      })}
      {rows.more && (
        <button className="more" onClick={rows.load}>
          更多轮次
        </button>
      )}
      {rows.error && <p className="empty">{rows.error}</p>}
    </>
  );
}

function SelectionView({
  current,
  pick,
  jump,
  version,
  scope,
  onHidden,
}: {
  current: Selection;
  pick: (n: NodeInfo) => void;
  jump: (turn: string, id: string) => void;
  version: number;
  scope: SessionScope;
  onHidden: () => void;
}) {
  const [groupMode, setGroupMode] = useState<Mode>("md");
  const [nodeMode, setNodeMode] = useState<Mode>("json");
  const session = useGet<Session>("sessions/" + current.session, version);
  const turns = usePages<NodeInfo>("sessions/" + current.session + "/turns", version);
  const tree = useGet<Tree>(current.turn ? "turns/" + current.turn + "/tree" : "", version);
  const hidden =
    !!session.data && scope !== "all" && (scope === "background") !== !!session.data.backgroundTask;
  useEffect(() => {
    if (hidden) onHidden();
  }, [hidden, onHidden]);
  if (hidden) return null;
  const error = session.error || turns.error || tree.error;
  if (error) return <div className="empty">{error}</div>;
  if (!session.data || turns.loading || (current.turn && !tree.data))
    return <div className="loading">读取本地索引…</div>;
  const n = !current.turn
    ? session.data
    : current.id === current.turn
      ? tree.data?.root
      : tree.data?.nodes.find((x) => x.id === current.id);
  if (!n) return <button onClick={() => pick(session.data!)}>节点已更新，返回会话</button>;
  const group = n.kind === "session" || n.kind === "turn";
  return (
    <>
      <Detail
        key={n.id}
        s={session.data}
        n={n}
        tree={tree.data}
        turns={turns.items}
        pick={pick}
        jump={jump}
        mode={group ? groupMode : nodeMode}
        setMode={group ? setGroupMode : setNodeMode}
      />
      {turns.more && !current.turn && (
        <button className="more" onClick={turns.load}>
          加载更多轮次 · 统计已包含全部轮次
        </button>
      )}
    </>
  );
}
const empty = { session: "", turn: "", id: "" };
function App() {
  const [current, choose] = useState<Selection>(empty);
  const [open, expand] = useState(new Set<string>());
  const [drawer, show] = useState(false);
  const [search, setSearch] = useState("");
  const [query, filter] = useState("");
  const [scope, setScope] = useState<SessionScope>("user");
  const [version, refresh] = useState(0);
  const [changes, update] = useState<Record<string, number>>({});
  const [online, setOnline] = useState(false);
  const { data: health, error } = useGet<Health>("health", version);
  const list = usePages<Session>("sessions?q=" + encodeURIComponent(query) + "&scope=" + scope, version);
  useEffect(() => {
    const timer = setTimeout(() => filter(search.trim()), 200);
    return () => clearTimeout(timer);
  }, [search]);
  useEffect(() => {
    const events = new EventSource("/api/events");
    const sessions = new Set<string>();
    let timer = 0;
    const flush = () => {
      timer = 0;
      const changed = [...sessions];
      sessions.clear();
      update((prev) => {
        const val = { ...prev };
        for (const id of changed) val[id] = (val[id] || 0) + 1;
        return val;
      });
      refresh((x) => x + 1);
    };
    events.addEventListener("ready", () => {
      setOnline(true);
      sessions.add("*");
      flush();
    });
    events.onmessage = (e) => {
      const { session } = JSON.parse(e.data);
      if (session) sessions.add(session);
      if (!timer) timer = window.setTimeout(flush, 450);
    };
    events.onerror = () => setOnline(false);
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") show(false);
    };
    window.addEventListener("keydown", key);
    return () => {
      events.close();
      clearTimeout(timer);
      window.removeEventListener("keydown", key);
    };
  }, []);
  function navigate(sel: Selection, keepBranches = false) {
    choose(sel);
    if (!keepBranches)
      expand((prev) => {
        const next = new Set(prev);
        next.add(sel.session);
        if (sel.turn) next.add(sel.turn);
        return next;
      });
    show(false);
  }
  const pick = (n: NodeInfo, keepBranches = false) =>
    navigate({ session: n.sessionId, turn: n.turnId, id: n.id }, keepBranches);
  useEffect(() => {
    if (current.session || !list.items.length) return;
    const { id } = list.items[0];
    choose({ session: id, turn: "", id });
    if (!query) expand((prev) => new Set(prev).add(id));
  }, [list.items, current.session, query]);
  useEffect(() => {
    document.querySelector("#content")?.scrollTo(0, 0);
    const id = window.setTimeout(
      () => document.querySelector("#tree [aria-current=true]")?.scrollIntoView({ block: "nearest" }),
      140,
    );
    return () => clearTimeout(id);
  }, [current.id]);
  function toggle(id: string) {
    expand((old) => {
      const next = new Set(old);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }
  const message = error || list.error || health?.message || "正在连接本地服务";
  const live = online && health && !health.errors;
  const noResults = !list.loading && !error && !list.error && !list.items.length && !!health?.total;
  const noResultsText = query
    ? "没有匹配的记录"
    : scope === "background"
      ? "暂无后台会话"
      : "暂无可显示的会话";
  const versionFor = (id: string) => (changes["*"] || 0) + (changes[id] || 0);
  return (
    <div className={drawer ? "opened" : ""}>
      <header className="top">
        <button
          id="drawer"
          aria-label={drawer ? "收起调用树" : "展开调用树"}
          aria-expanded={drawer}
          aria-controls="sidebar"
          onClick={() => show(!drawer)}
        >
          <Menu />
        </button>
        <div className="brand">
          <span className="logo">
            <GitFork />
          </span>
          Agent Trace
        </div>
        <div className="path">
          本地工作区 <span>/</span> <strong>调用追踪</strong>
        </div>
        {health?.metadataOnly && (
          <span className="metadataBanner">仅元数据 · 去掉 --metadata 后重启可查看正文</span>
        )}
        <div className={"example" + (live ? " live" : "")} role="status" title={message}>
          <span className="dot" />
          <span>
            {!online
              ? "正在连接"
              : health && health.processed < health.total
                ? "索引中 " + health.processed + "/" + health.total
                : health?.errors
                  ? health.errors + " 个包待重试"
                  : health?.waiting
                    ? health.waiting + " 个包正在写入"
                    : health?.total
                      ? "本地 · " +
                        health.total +
                        " 个包" +
                        (health.meta && !health.metadataOnly ? " · " + health.meta + " 仅元数据" : "")
                      : message}
          </span>
        </div>
      </header>
      <div className="layout">
        <aside id="sidebar">
          <div className="asideTitle">
            <h2>会话与轮次</h2>
            <label className="sessionFilter">
              <select
                aria-label="会话类型"
                value={scope}
                onChange={(e) => setScope(e.target.value as SessionScope)}
              >
                <option value="user">用户会话</option>
                <option value="background">后台会话</option>
                <option value="all">全部会话</option>
              </select>
              <ChevronDown aria-hidden />
            </label>
            <button
              className="small muted"
              onClick={() => {
                setSearch("");
                expand(open.size || query ? new Set() : new Set(list.items.map((s) => s.id)));
              }}
            >
              {open.size || query ? "全部折叠" : "展开会话"}
            </button>
          </div>
          <label className="search">
            <Search />
            <input
              type="search"
              placeholder="搜索标题、轮次、模型或工具"
              aria-label="搜索会话、模型或工具"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>
          <nav id="tree" aria-label="调用树">
            {list.items.map((s, i) => {
              const day = (d: number) => new Date(d).toLocaleDateString("zh-CN");
              const today = day(s.lastActive) === day(Date.now());
              const nav = { current, expanded: open, toggle, pick, query, version: versionFor(s.id) };
              const result = query && s.matches?.[0];
              return (
                <Fragment key={s.id}>
                  {(!i || day(s.lastActive) !== day(list.items[i - 1].lastActive)) && (
                    <div className="sectionLabel">{today ? "今天" : day(s.lastActive)}</div>
                  )}
                  <section className="group">
                    <Branch n={s} nav={nav} />
                    {result && !open.has(s.id) && (
                      <button
                        className="mark"
                        onClick={() => navigate({ session: s.id, turn: result.turnId, id: result.id })}
                      >
                        匹配 · {result.name}
                        {s.matches && s.matches.length > 1 ? " 等 " + s.matches.length + " 项" : ""}
                      </button>
                    )}
                    {open.has(s.id) && <Rounds s={s} nav={nav} />}
                  </section>
                </Fragment>
              );
            })}
            {list.more && (
              <button className="more" onClick={list.load}>
                更多会话
              </button>
            )}
            {!list.items.length && <p className="empty">{list.loading ? "加载中…" : noResultsText}</p>}
          </nav>
        </aside>
        <div id="shade" onClick={() => show(false)} />
        <main id="content">
          {current.id ? (
            <SelectionView
              current={current}
              scope={scope}
              onHidden={() => choose(empty)}
              version={versionFor(current.session)}
              pick={pick}
              jump={(turn, id) => navigate({ session: current.session, turn, id })}
            />
          ) : (
            <section className="blank">
              <Database />
              <h1>{noResults ? noResultsText : message}</h1>
              <p>
                {noResults
                  ? scope !== "all"
                    ? "切换到“全部会话”可查看其他类型的记录。"
                    : "请尝试其他搜索词。"
                  : "等候本地追踪包。检查录制目录和已配置的录制程序，产生新记录后页面会自动刷新。"}
              </p>
            </section>
          )}
        </main>
      </div>
    </div>
  );
}

const root = createRoot(document.getElementById("root")!);
async function login() {
  const token = location.hash.slice(1);
  if (token) {
    history.replaceState(null, "", location.pathname);
    await fetch("/api/login", { method: "POST", headers: { Authorization: "Bearer " + token } });
  }
  await get("health");
  root.render(<App />);
}
login().catch(() =>
  root.render(
    <section className="blank">
      <CircleAlert />
      <h1>请从本机启动页进入</h1>
      <p>使用服务启动时生成的 open.html 打开查看器。服务重启后需重新打开启动页。</p>
    </section>,
  ),
);
