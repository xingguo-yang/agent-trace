import { count, language, locale, nodeName, tr, turnLabel } from "./i18n.ts";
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

const linkLabels = () => ({
  trigger: [tr("触发工具"), tr("触发请求")],
  delivery: [tr("结果回传"), tr("输入来自")],
  previous: [tr("下一请求"), tr("上一请求")],
  nested: [tr("内部调用"), tr("所属调用")],
  poll: [tr("读取结果"), tr("原命令")],
});
export const label = (n: NodeInfo) => nodeName(n) + (n.kind === "model" && n.index ? " #" + n.index : "");
export const duration = (ms: number | null) => {
  if (ms == null) return "—";
  if (ms < 1000) return ms + " ms";
  if (ms < 60000) return Number((ms / 1000).toFixed(2)) + " s";
  const total = Math.round(ms / 1000),
    seconds = total % 60,
    minutes = Math.floor(total / 60) % 60,
    hours = Math.floor(total / 3600);
  if (language === "en") return (hours ? hours + "h " : "") + minutes + "m " + seconds + "s";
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
        {
          success: tr("命令成功"),
          failed: tr("命令失败"),
          running: tr("运行中"),
          cancelled: tr("已取消"),
        } as Record<string, string>
      )[n.command] || tr("命令结果未知")
    );
  return (
    (
      {
        completed: tr("已完成"),
        running: tr("运行中"),
        cancelled: tr("已取消"),
        interrupted: tr("已中断"),
        failed: n.kind === "tool" ? tr("工具调用失败") : tr("失败"),
      } as Record<string, string>
    )[n.status] || tr("状态未知")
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
  return complete != null && complete < models
    ? language === "zh"
      ? `统计不完整（${complete}/${models}）`
      : `Partial usage (${complete}/${models})`
    : "";
}

function Metrics({ n }: { n: NodeInfo }) {
  const u = n.metrics.usage;
  const warning = usageWarning(n);
  const tokens = (x: number | null) => (x == null ? "—" : num(x) + " tokens");
  const entries: [string, string][] = [
    [n.kind === "session" ? tr("累计耗时") : tr("耗时"), duration(n.duration)],
  ];
  if (n.kind === "tool") {
    const source = n.links?.find((x) => !x.outgoing && (x.relation === "nested" || x.relation === "trigger"));
    if (source)
      entries.push([tr("调用类型"), source.relation === "nested" ? tr("内部工具") : tr("模型发起")]);
    if (n.command) entries.push([tr("工具调用"), status({ ...n, command: undefined })]);
    if (n.exitCode != null) entries.push([n.command ? tr("退出码") : tr("原命令退出码"), String(n.exitCode)]);
  } else if (n.kind !== "compaction") {
    entries.push(
      [tr("输入"), tokens(u.input)],
      [tr("输出"), tokens(u.output)],
      [tr("缓存命中"), tokens(u.cached)],
      [tr("缓存命中率"), rate(u)],
    );
  }
  return (
    <div className="metrics">
      {entries.map(([k, v], i) => (
        <span key={k} className={"metric " + (k === tr("缓存命中率") ? "rate" : "")}>
          {!i && <Clock3 />}
          {k}
          <strong>{v}</strong>
        </span>
      ))}
      {warning && (
        <span
          className="usageWarning"
          title={tr(
            "完整记录用量的模型调用数 / 总调用数。各项只累加已知值，命中率只计输入和缓存均已知的调用。",
          )}
        >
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
        <strong>
          {tr("本轮耗时")}　{duration(t.duration)}
        </strong>
        <span className="legend">
          <b />
          {tr("模型")}
        </span>
        <span className="legend">
          <b />
          {tr("工具")}
        </span>
        {calls.some(bad) && (
          <span className="legend">
            <b style={{ background: "#dc806c" }} />
            {tr("失败")}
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
        <h2>{session ? tr("轮次明细") : tr("调用明细")}</h2>
        {session && <span>{count((n as Session).turnCount, "轮", "turn")}</span>}
        <span>{count(m.models, "次模型调用", "model call")}</span>
        <span>{count(m.tools, "次工具调用", "tool call")}</span>
        {!!m.commandFailures && (
          <span className="failures">{count(m.commandFailures, "次命令失败", "failed command")}</span>
        )}
        {!!m.failures && <span className="failures">{count(m.failures, "次调用失败", "failed call")}</span>}
        {(!!failureCount || failedOnly) && (
          <button
            className="failureFilter"
            aria-pressed={failedOnly}
            onClick={() => setFailedOnly(!failedOnly)}
          >
            {failedOnly
              ? tr("查看全部")
              : language === "zh"
                ? "只看失败（" + failureCount + "）"
                : "Failures (" + failureCount + ")"}
          </button>
        )}
        {!session && n.capture !== "metadata" && (
          <button className="expandIO" aria-expanded={show} onClick={() => set(!show)}>
            {language === "zh"
              ? show
                ? "收起各次输入输出"
                : "展开各次输入输出"
              : show
                ? "Hide inputs and outputs"
                : "Show inputs and outputs"}
            <ChevronRight />
          </button>
        )}
      </div>
      <div className="breakdownList">
        <div className="detailRow">
          <span>{session ? tr("轮次") : tr("调用")}</span>
          <span className="detailSub">{session ? tr("模型 / 工具") : tr("执行时间")}</span>
          <span>{tr("耗时")}</span>
          {[tr("输入 Token"), tr("输出 Token"), tr("缓存命中率")].map((x) => (
            <span className="detailUsage" key={x}>
              {x}
            </span>
          ))}
        </div>
        {visibleItems.map((item) => {
          const { usage: u, models, tools } = item.metrics;
          const title =
            session && !item.subtask ? turnLabel(item.index) + " · " + nodeName(item) : label(item);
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
                    <span className="dot error" aria-label={session ? tr("含失败记录") : status(item)} />
                  )}
                </span>
                <span className="detailSub">
                  {session ? (
                    <span className="childLabel">
                      {language === "zh" ? `${models} 次 / ${tools} 次` : `${models} / ${tools}`}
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
        {failedOnly && !visibleItems.length && <p className="empty">{tr("当前没有失败记录")}</p>}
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
  const state = n.command ?? n.status;
  const tone = bad(n)
    ? "error"
    : state === "running"
      ? "running"
      : !["completed", "success", "interrupted"].includes(state)
        ? "neutral"
        : "";
  return (
    <>
      <div className="crumb">
        {session ? (
          <>
            {s.agent}
            <ChevronRight />
            {s.backgroundTask ? tr("后台会话") : tr("会话")}
          </>
        ) : (
          <button onClick={() => pick(s)}>{nodeName(s)}</button>
        )}
        {!session && tree && (
          <>
            <ChevronRight />
            <button onClick={() => pick(tree.root)}>
              {tree.root.subtask ? tr("子任务") : turnIndex ? turnLabel(turnIndex) : tr("轮次")}
              {!group && " · " + nodeName(tree.root)}
            </button>
          </>
        )}
        <ChevronRight />
        {new Date(n.start).toLocaleString(locale(), { hour12: false })}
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
              ["plain", tr("纯文本")],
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
                  heading={turnLabel(turn.index) + " · " + (input ? tr("输入") : tr("输出"))}
                />
              ))}
            </div>
          ))}
          {!visibleTurns.length && <p className="empty">{tr("暂无轮次内容")}</p>}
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
          <h2>{tr("关联调用")}</h2>
          {n.links.map((x) => (
            <button className="link" key={x.relation + x.id} onClick={() => jump(x.turnId, x.id)}>
              {x.relation === "poll" && x.outgoing && x.final
                ? tr("最终结果")
                : linkLabels()[x.relation][x.outgoing ? 0 : 1]}{" "}
              <strong>{x.name}</strong>
              <ChevronRight />
            </button>
          ))}
        </div>
      )}
      <div className="source">
        <Database />
        {s.agent} · {tr("本地索引")} ·{" "}
        {n.capture === "metadata" ? tr("仅元数据") : n.kind === "session" ? tr("会话汇总") : tr("按需读取")}
      </div>
    </>
  );
}
