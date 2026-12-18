import { Fragment, useState } from "react";
import {
  ArrowLeftRight,
  Bot,
  ChevronRight,
  Clock3,
  Code2,
  Database,
  Layers,
  MessagesSquare,
  Terminal,
} from "lucide-react";
import type { NodeInfo, Session, Tree } from "../shared.ts";
import { rate } from "../shared.ts";
import { Panel, Switch } from "./payload.tsx";
import type { Mode } from "./payload.tsx";

const linkLabels = {
  trigger: ["触发工具", "触发请求"],
  delivery: ["结果回传", "输入来自"],
  previous: ["下一请求", "上一请求"],
  nested: ["内部调用", "所属调用"],
  poll: ["读取结果", "原命令"],
};
export const label = (n: NodeInfo) => n.name + (n.kind === "model" && n.index ? " #" + n.index : "");
export const duration = (ms: number | null) => {
  if (ms == null) return "—";
  if (ms < 1000) return ms + " ms";
  if (ms < 60000) return Number((ms / 1000).toFixed(2)) + " s";
  const total = Math.round(ms / 1000),
    seconds = total % 60,
    minutes = Math.floor(total / 60) % 60,
    hours = Math.floor(total / 3600);
  const tail = String(minutes).padStart(2, "0") + "分" + String(seconds).padStart(2, "0") + "秒";
  return hours
    ? hours + "小时" + tail
    : Math.floor(total / 60) + "分" + String(seconds).padStart(2, "0") + "秒";
};
const num = (n: number | null) => (n == null ? "—" : n.toLocaleString("en-US"));
export const bad = (n: NodeInfo) => n.status === "failed" || n.command === "failed";
export function status(n: NodeInfo) {
  if (n.command)
    return (
      (
        { success: "命令成功", failed: "命令失败", running: "运行中", cancelled: "已取消" } as Record<
          string,
          string
        >
      )[n.command] || "命令结果未知"
    );
  return (
    (
      {
        completed: "已完成",
        running: "运行中",
        cancelled: "已取消",
        interrupted: "已中断",
        failed: n.kind === "tool" ? "工具调用失败" : "失败",
      } as Record<string, string>
    )[n.status] || "状态未知"
  );
}
export function Icon({ n }: { n: NodeInfo }) {
  const Tag = {
    model: Bot,
    turn: ArrowLeftRight,
    session: MessagesSquare,
    compaction: Layers,
    tool: /exec_command|write_stdin/.test(n.name)
      ? Terminal
      : /query|database|schema/.test(n.name)
        ? Database
        : Code2,
  }[n.kind];
  return (
    <span className={"typeIcon " + (["session", "turn"].includes(n.kind) ? n.kind + "Icon" : n.kind)}>
      <Tag />
    </span>
  );
}

function usageWarning(n: NodeInfo) {
  const { models, usage } = n.metrics;
  const complete = usage.summary?.complete;
  return complete != null && complete < models ? `统计不完整（${complete}/${models}）` : "";
}

function Metrics({ n }: { n: NodeInfo }) {
  const u = n.metrics.usage;
  const warning = usageWarning(n);
  const tokens = (x: number | null) => (x == null ? "—" : num(x) + " tokens");
  const entries: [string, string][] = [[n.kind === "session" ? "累计耗时" : "耗时", duration(n.duration)]];
  if (n.kind === "tool") {
    const source = n.links?.find(
      (x) => !x.outgoing && (x.relation === "nested" || x.relation === "trigger"),
    );
    if (source) entries.push(["调用类型", source.relation === "nested" ? "内部工具" : "模型发起"]);
    if (n.command) entries.push(["工具调用", n.status === "completed" ? "已完成" : n.status]);
    if (n.exitCode != null) entries.push([n.command ? "退出码" : "原命令退出码", String(n.exitCode)]);
  } else if (n.kind !== "compaction") {
    entries.push(
      ["输入", tokens(u.input)],
      ["输出", tokens(u.output)],
      ["缓存命中", tokens(u.cached)],
      ["缓存命中率", rate(u)],
    );
  }
  return (
    <div className="metrics">
      {entries.map(([k, v], i) => (
        <span key={k} className={"metric " + (k === "缓存命中率" ? "rate" : "")}>
          {!i && <Clock3 />}
          {k}
          <strong>{v}</strong>
        </span>
      ))}
      {warning && (
        <span className="usageWarning" title="完整记录用量的模型调用数 / 总调用数。各项只累加已知值，命中率只计输入和缓存均已知的调用。">
          {warning}
        </span>
      )}
    </div>
  );
}

function range(n: NodeInfo, turn: NodeInfo) {
  const width = turn.duration || Math.max(1, Date.now() - turn.start);
  const left = Math.max(0, Math.min(99.7, (100 * (n.start - turn.start)) / width));
  return {
    left: left + "%",
    width: Math.min(100 - left, (100 * (n.duration ?? Math.max(1, Date.now() - n.start))) / width) + "%",
  };
}
function Timeline({ tree, n, pick }: { tree: Tree; n: NodeInfo; pick: Pick }) {
  const t = tree.root;
  const calls = tree.nodes.filter((x) => x.parentSpanId === t.spanId);
  return (
    <section className="timeline">
      <div className="timeLabel">
        <strong>本轮耗时　{duration(t.duration)}</strong>
        <span className="legend">
          <b />
          模型
        </span>
        <span className="legend">
          <b />
          工具
        </span>
        {calls.some(bad) && (
          <span className="legend">
            <b style={{ background: "#dc806c" }} />
            失败
          </span>
        )}
      </div>
      <div className="track">
        {calls.map((m) => {
          const pos = range(m, t),
            title = label(m) + " · " + duration(m.duration) + " · " + status(m);
          return (
            <button
              key={m.id}
              className={"bar " + m.kind + (bad(m) ? " failed" : "") + (m.id === n.id ? " selected" : "")}
              aria-label={title}
              title={title}
              style={pos}
              onClick={() => pick(m)}
            >
              {parseFloat(pos.width) > 13 && duration(m.duration)}
            </button>
          );
        })}
      </div>
      <div className="ticks">
        {[0, 1, 2, 3, 4].map((i) => (
          <span key={i}>
            {i === 0 ? "0 s" : t.duration ? duration(Math.round((t.duration * i) / 4)) : ""}
          </span>
        ))}
      </div>
    </section>
  );
}
type Pick = (n: NodeInfo) => void;
function Rows({ n, items, mode, pick }: { n: NodeInfo; items: NodeInfo[]; mode: Mode; pick: Pick }) {
  const [show, set] = useState(false);
  const [failedOnly, setFailedOnly] = useState(false);
  const session = n.kind === "session";
  const m = n.metrics;
  const hasFailure = (item: NodeInfo) =>
    bad(item) || !!(item.metrics.commandFailures + item.metrics.failures);
  const failureCount = items.filter(hasFailure).length;
  const visibleItems = failedOnly ? items.filter(hasFailure) : items;
  return (
    <section className="breakdown">
      <div className="breakdownHeader">
        <h2>{session ? "轮次" : "调用"}明细</h2>
        {session && <span>{(n as Session).turnCount} 轮</span>}
        <span>{m.models} 次模型调用</span>
        <span>{m.tools} 次工具调用</span>
        {!!m.commandFailures && <span className="failures">{m.commandFailures} 次命令失败</span>}
        {!!m.failures && <span className="failures">{m.failures} 次调用失败</span>}
        {(!!failureCount || failedOnly) && (
          <button className="failureFilter" aria-pressed={failedOnly} onClick={() => setFailedOnly(!failedOnly)}>
            {failedOnly ? "查看全部" : "只看失败（" + failureCount + "）"}
          </button>
        )}
        {!session && n.capture !== "metadata" && (
          <button className="expandIO" aria-expanded={show} onClick={() => set(!show)}>
            {show ? "收起" : "展开"}各次输入输出
            <ChevronRight />
          </button>
        )}
      </div>
      <div className="breakdownList">
        <div className="detailRow">
          <span>{session ? "轮次" : "调用"}</span>
          <span className="detailSub">{session ? "模型 / 工具" : "执行时间"}</span>
          <span>耗时</span>
          {["输入 Token", "输出 Token", "缓存命中率"].map((x) => (
            <span className="detailUsage" key={x}>
              {x}
            </span>
          ))}
        </div>
        {visibleItems.map((item) => {
          const { usage: u, models, tools } = item.metrics;
          const title = session && !item.subtask ? "第 " + item.index + " 轮 · " + item.name : label(item);
          const fail = hasFailure(item);
          const warning = session && usageWarning(item);
          return (
            <Fragment key={item.id}>
              <button className="detailRow" title={title + " · " + status(item)} onClick={() => pick(item)}>
                <span
                  className={"detailName" + (!session && item.parentSpanId !== n.spanId ? " nested" : "")}
                >
                  <Icon n={item} />
                  <span className="title">{title}</span>
                  {warning && <span className="usageWarning">{warning}</span>}
                  {fail && (
                    <span className="dot error" aria-label={session ? "含失败记录" : status(item)} />
                  )}
                </span>
                <span className="detailSub">
                  {session ? (
                    <span className="childLabel">
                      {models} 次 / {tools} 次
                    </span>
                  ) : (
                    <span className="miniTrack">
                      <i className={item.kind + (fail ? " failed" : "")} style={range(item, n)} />
                    </span>
                  )}
                </span>
                <span className={bad(item) ? "error" : ""}>{duration(item.duration)}</span>
                <span className="detailUsage">{num(u.input)}</span>
                <span className="detailUsage">{num(u.output)}</span>
                <span className="detailUsage">{rate(u)}</span>
                <ChevronRight />
              </button>
              {show && (
                <div className="inlineIO">
                  <Panel n={item} inline input mode={mode} />
                  <Panel n={item} inline input={false} mode={mode} />
                </div>
              )}
            </Fragment>
          );
        })}
        {failedOnly && !visibleItems.length && <p className="empty">当前没有失败记录</p>}
      </div>
    </section>
  );
}

export function Detail({
  s,
  n,
  tree,
  turns,
  pick,
  jump,
  mode,
  setMode,
}: {
  s: Session;
  n: NodeInfo;
  tree?: Tree;
  turns: NodeInfo[];
  pick: Pick;
  jump: (turn: string, id: string) => void;
  mode: Mode;
  setMode: (m: Mode) => void;
}) {
  const group = n.kind === "turn" || n.kind === "session",
    session = n.kind === "session";
  const turnIndex = turns.find((x) => x.id === n.turnId)?.index;
  const paired = session && mode === "md";
  const visibleTurns = turns.filter((t) => !t.subtask);
  const title = status(n);
  const tone = bad(n)
    ? "error"
    : title === "运行中"
      ? "running"
      : title.includes("未知") || title === "已取消"
        ? "neutral"
        : "";
  return (
    <>
      <div className="crumb">
        {session ? (
          <>
            {s.agent}
            <ChevronRight />
            {s.backgroundTask ? "后台会话" : "会话"}
          </>
        ) : (
          <button onClick={() => pick(s)}>{s.name}</button>
        )}
        {!session && tree && (
          <>
            <ChevronRight />
            <button onClick={() => pick(tree.root)}>
              {tree.root.subtask ? "子任务" : turnIndex ? "第 " + turnIndex + " 轮" : "轮次"}
              {!group && " · " + tree.root.name}
            </button>
          </>
        )}
        <ChevronRight />
        {new Date(n.start).toLocaleString("zh-CN", { hour12: false })}
      </div>
      <div className="headline">
        <Icon n={n} />
        <h1>{label(n)}</h1>
        <span className={"status " + tone}>
          <span className="dot" />
          {title}
        </span>
        {n.capture !== "metadata" && (
          <Switch
            current={mode}
            change={setMode}
            options={[
              ["md", "Markdown"],
              ["json", "JSON"],
              ["plain", "纯文本"],
            ]}
          />
        )}
      </div>
      <Metrics n={n} />
      {!group && tree && <Timeline n={n} tree={tree} pick={pick} />}
      {paired ? (
        <div className="panes summaryPanes conversation">
          {visibleTurns.map((turn) => (
            <div className="exchangePair" key={turn.id}>
              {[true, false].map((input) => (
                <Panel
                  key={String(input)}
                  n={n}
                  input={input}
                  mode={mode}
                  rounds={[turn]}
                  pick={pick}
                  heading={"第 " + turn.index + " 轮 · " + (input ? "输入" : "输出")}
                />
              ))}
            </div>
          ))}
          {!visibleTurns.length && <p className="empty">暂无轮次内容</p>}
        </div>
      ) : (
        <div className={"panes" + (group ? " summaryPanes" : "")}>
          {[true, false].map((input) => (
            <Panel
              key={String(input)}
              n={n}
              input={input}
              mode={mode}
              rounds={session ? visibleTurns : undefined}
              pick={pick}
            />
          ))}
        </div>
      )}
      {group && <Rows n={n} mode={mode} pick={pick} items={session ? turns : (tree?.nodes ?? [])} />}
      {!!n.links?.length && (
        <div className="links">
          <h2>关联调用</h2>
          {n.links.map((x) => (
            <button className="link" key={x.relation + x.id} onClick={() => jump(x.turnId, x.id)}>
              {x.relation === "poll" && x.outgoing && x.final
                ? "最终结果"
                : linkLabels[x.relation][x.outgoing ? 0 : 1]}{" "}
              <strong>{x.name}</strong>
              <ChevronRight />
            </button>
          ))}
        </div>
      )}
      <div className="source">
        <Database />
        {s.agent} · 本地索引 ·{" "}
        {n.capture === "metadata" ? "仅元数据" : n.kind === "session" ? "会话汇总" : "按需读取"}
      </div>
      {!!n.traceId && (
        <details className="apiInfo">
          <summary>OTel 追踪属性</summary>
          <pre>
            {JSON.stringify(
              {
                trace_id: n.traceId,
                span_id: n.spanId,
                parent_span_id: n.parentSpanId,
                attributes: n.attributes,
              },
              null,
              2,
            )}
          </pre>
        </details>
      )}
    </>
  );
}
