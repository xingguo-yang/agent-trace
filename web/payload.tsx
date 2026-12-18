import { count, language, localize, tr, turnLabel } from "./i18n.ts";
import { useEffect, useRef, useState } from "react";
import { Definitions, toolGroups } from "./definitions.tsx";
import { Check, ChevronRight, Copy, Info } from "lucide-react";
import Markdown from "react-markdown";
import type { InputSummary, NodeInfo, Payload, Role } from "../shared.ts";
import { body } from "./api.ts";

export type Mode = "md" | "json" | "plain";
export function Switch<T extends string>({
  options,
  current,
  change,
}: {
  options: [T, string][];
  current: T;
  change: (v: T) => void;
}) {
  return (
    <div className="segment">
      {options.map(([key, label]) => (
        <button key={key} aria-pressed={key === current} onClick={() => change(key)}>
          {label}
        </button>
      ))}
    </div>
  );
}
function Json({
  value,
  label,
  root = false,
  comma = false,
}: {
  value: unknown;
  label?: string;
  root?: boolean;
  comma?: boolean;
}) {
  const [open, toggle] = useState(root);
  const [limit, set] = useState(60);
  const key = label == null ? null : <span className="key">{JSON.stringify(label)}: </span>;
  const end = comma ? "," : "";
  if (!value || typeof value !== "object")
    return (
      <div>
        {key}
        <span className={typeof value === "string" ? "str" : typeof value === "number" ? "numVal" : "bool"}>
          {JSON.stringify(value)}
        </span>
        {end}
      </div>
    );
  const arr = Array.isArray(value),
    keys = Object.keys(value),
    close = arr ? "]" : "}";
  if (!keys.length)
    return (
      <div>
        {key}
        {arr ? "[]" : "{}"}
        {end}
      </div>
    );
  return (
    <details open={open} onToggle={(e) => toggle(e.currentTarget.open)}>
      <summary>
        {key}
        {arr ? "[" : "{"}
        <span className="ellipsis">
          …{close}
          {end}{" "}
          <span className="count">
            {arr ? count(keys.length, "项", "item") : count(keys.length, "个字段", "field")}
          </span>
        </span>
      </summary>
      {open && (
        <div>
          {keys.slice(0, limit).map((k, i) => (
            <Json
              key={k}
              label={arr ? undefined : k}
              value={(value as Record<string, unknown>)[k]}
              comma={i !== keys.length - 1}
            />
          ))}
          {limit < keys.length && (
            <button className="more" onClick={() => set(limit + 100)}>
              {language === "zh"
                ? `继续展开（剩余 ${keys.length - limit} 项）`
                : `Show more (${keys.length - limit} left)`}
            </button>
          )}
        </div>
      )}
      <span>
        {close}
        {end}
      </span>
    </details>
  );
}

function Prose({ text }: { text: string }) {
  return (
    <div className="markdown">
      {/* Keep prompt tags and their contents as escaped text, including whole HTML blocks. */}
      <Markdown disallowedElements={["img", "a", "audio", "video", "iframe"]} unwrapDisallowed>
        {text}
      </Markdown>
    </div>
  );
}
function text(x: unknown) {
  return typeof x === "string" ? x : (JSON.stringify(x, null, 2) ?? "");
}
type Section = {
  label: string;
  kind: string;
  content: string;
  tools?: unknown[];
  groups?: ReturnType<typeof toolGroups>;
};
const roleNames = (): Record<string, string> => ({
  assistant: tr("助手"),
  user: tr("用户"),
  developer: tr("开发者"),
  system: tr("系统"),
  tool: tr("工具"),
});

// Build the display and the clipboard text from the same redacted payload.
function sections(value: any): Section[] {
  const entries: Section[] = [];
  const roles = roleNames();
  const seen = new Set<string>();
  function definitions(tools: unknown) {
    if (!Array.isArray(tools) || !tools.length) return;
    const groups = toolGroups(tools, seen);
    const toolCount = groups.reduce((total, g) => total + g.tools.length, 0);
    const names = groups.map((g) => g.name).filter(Boolean);
    entries.push({
      label: tr("工具定义"),
      kind: "tool",
      tools,
      groups,
      content: toolCount
        ? count(toolCount, "个工具", "tool") +
          (names.length ? " · " + names.join(language === "zh" ? "、" : ", ") : "")
        : tr("定义结构未知"),
    });
  }
  const instructions = value?.base_instructions?.text ?? value?.base_instructions ?? value?.instructions;
  if (instructions) entries.push({ label: tr("系统指令"), kind: "system", content: text(instructions) });
  definitions(value?.tools);
  const items = Array.isArray(value) ? value : (value?.input ?? value?.output_items);
  if (!Array.isArray(items)) {
    if (typeof items === "string") entries.push({ label: tr("用户"), kind: "user", content: items });
    return entries;
  }
  for (const m of items) {
    if (m?.type === "additional_tools") {
      definitions(m.tools);
      continue;
    }
    if (m?.role && m.content != null) {
      const content = Array.isArray(m.content)
        ? m.content
            .map((p: any) => p?.text ?? (p?.type === "input_image" ? tr("[图片]") : text(p)))
            .join("\n")
        : text(m.content);
      const known = Object.hasOwn(roles, m.role);
      entries.push({
        label: known ? roles[m.role] : String(m.role),
        kind: known ? m.role : "other",
        content,
      });
    } else {
      entries.push({
        label:
          m?.type === "function_call_output" || m?.type === "custom_tool_call_output"
            ? tr("工具结果")
            : String(m?.name || m?.type || tr("内容")),
        kind: "tool",
        content: text(m?.output ?? m?.arguments ?? m?.input ?? m),
      });
    }
  }
  return entries;
}

function Block({ entry }: { entry: Section }) {
  const { label, kind, content, tools, groups } = entry;
  const preview = content.slice(0, 180).replace(/\s+/g, " ").trim();
  // Don't parse hundreds of historical Markdown messages until opened.
  const [mounted, mount] = useState(false);
  return (
    <details
      className="message fold"
      onToggle={(e) => {
        if (e.currentTarget.open) mount(true);
      }}
    >
      <summary>
        <ChevronRight aria-hidden />
        <span className={"role " + kind}>{label}</span>
        <span className="messagePreview">
          {kind === "tool" ? preview : preview.replace(/\*\*(.+?)\*\*/g, "$1")}
        </span>
      </summary>
      {mounted &&
        (groups?.length ? (
          <Definitions groups={groups} />
        ) : kind === "tool" ? (
          <pre>{tools ? text(tools) : content}</pre>
        ) : (
          <Prose text={content} />
        ))}
    </details>
  );
}

function Readable({ value, n }: { value: any; n: NodeInfo }) {
  if (n.kind === "tool") {
    const inner = value?.payload ?? value?.value ?? value?.response_item ?? value;
    let detail = inner?.arguments ?? inner?.input ?? inner?.output ?? inner;
    if (typeof inner?.arguments === "string") {
      try {
        detail = JSON.parse(inner.arguments);
      } catch {}
    }
    return (
      <section className="message">
        <pre>{text(detail)}</pre>
      </section>
    );
  }
  const blocks = sections(value);
  if (!blocks.length)
    return (
      <div className="empty">
        {Array.isArray(value?.input ?? value?.output_items) ? (
          tr("没有记录到消息项")
        ) : (
          <pre className="plain">{text(value)}</pre>
        )}
      </div>
    );
  return blocks.map((entry, i) =>
    n.kind === "session" ? <Prose key={i} text={entry.content} /> : <Block key={i} entry={entry} />,
  );
}
function copyMarkdown(value: unknown, fallback: string) {
  const blocks = sections(value);
  return blocks.length
    ? blocks.map((b) => "### " + b.label + "\n\n" + (b.tools ? text(b.tools) : b.content)).join("\n\n")
    : fallback;
}
function formatSummary(x: InputSummary, prepared: boolean) {
  const scope = prepared ? tr("发送前上下文") : x.incremental ? tr("增量请求") : tr("本次请求");
  const inputs = x.count === null ? "" : " · " + count(x.count, "项输入", "input item");
  const definitions = {
    unknown: tr("工具定义未知"),
    empty: tr("工具定义列表为空"),
    absent: prepared ? tr("快照未携带工具定义") : tr("本次未携带工具定义"),
    present:
      (x.namespaces
        ? count(x.namespaces, "个命名空间", "namespace") + (language === "zh" ? "，" : ", ")
        : "") + count(x.tools, "个工具定义（去重）", "unique tool"),
  };
  return scope + inputs + " · " + definitions[x.definitions];
}
const titles = () => ({
  turn: tr("本轮"),
  model: tr("模型"),
  tool: tr("工具"),
  compaction: tr("压缩"),
  session: tr("会话"),
});
function getRole(n: NodeInfo, input: boolean, prepared: boolean): Role {
  if (n.kind === "tool") return input ? "invocation" : "result";
  if (n.kind === "turn" || n.kind === "session") return input ? "turn_input" : "turn_output";
  return input ? (prepared ? "prepared" : "request") : "response";
}
export function Panel({
  n,
  input,
  mode,
  rounds,
  pick,
  heading,
  inline = false,
}: {
  n: NodeInfo;
  input: boolean;
  mode: Mode;
  rounds?: NodeInfo[];
  pick?: (n: NodeInfo) => void;
  heading?: string;
  inline?: boolean;
}) {
  const [tab, setTab] = useState<"request" | "prepared">("request");
  const prep = tab === "prepared";
  const role = getRole(n, input, prep);
  const targets = rounds ?? [n];
  const bodyKey = (t: NodeInfo) =>
    [t.id, role, t.roles[role] ?? t.capture, t.bodyVersions?.[role] ?? t.revision].join(":");
  const key = n.id + role + targets.map(bodyKey).join();
  const [result, setResult] = useState<{ key: string; role: Role; data: Payload[] }>();
  const previous = useRef(new Map<string, Payload>());
  const [copyStatus, setCopyStatus] = useState<"idle" | "copied" | "failed">("idle");
  const element = useRef<HTMLDivElement>(null);
  const [shown, show] = useState(!inline);
  useEffect(() => {
    if (shown || !element.current) return;
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) show(true);
      },
      { rootMargin: "200px" },
    );
    obs.observe(element.current);
    return () => obs.disconnect();
  }, [shown]);
  useEffect(() => {
    if (!shown) return;
    const controller = new AbortController();
    setCopyStatus("idle");
    async function fetchOne(t: NodeInfo): Promise<Payload> {
      if (!t.roles[role]) {
        const note =
          !input && t.status === "running"
            ? "执行中，等待输出"
            : !input && t.status === "cancelled"
              ? "已取消，未记录最终输出"
              : prep
                ? "未采集历史输入"
                : "未采集正文";
        return {
          capture: "unavailable",
          note: t.reason || (t.capture === "metadata" ? "仅有元数据" : note),
        };
      }
      const cached = previous.current.get(bodyKey(t));
      if (cached) return cached;
      try {
        return await body<Payload>(
          "spans/" + t.id + "/payload/" + role + "?revision=" + t.revision,
          controller.signal,
        );
      } catch {
        return { capture: "unavailable", note: "读取失败" };
      }
    }
    Promise.all(targets.map(fetchOne)).then((data) => {
      if (controller.signal.aborted) return;
      const next = new Map<string, Payload>();
      data.forEach((p, i) => {
        if (p.value !== undefined) next.set(bodyKey(targets[i]), p);
      });
      previous.current = next;
      setResult({ key, role, data });
    });
    return () => controller.abort();
  }, [key, shown, n.revision]);
  const refreshing = result?.key !== key;
  // Keep the expanded JSON tree mounted while refreshing the same node.
  const data =
    key === result?.key || (!rounds && n.roles[role] && result?.role === role) ? result!.data : null;
  const valid = data?.some((p) => p.value !== undefined);
  const value = rounds
    ? data?.map((p, i) => ({ turn: rounds[i].index, [input ? "input" : "output"]: p.value ?? null }))
    : data?.[0]?.value;
  const title =
    heading ??
    titles()[n.kind] + (language === "zh" ? (input ? tr("输入") : tr("输出")) : input ? " input" : " output");
  const summary = n.inputs?.[role];
  const notes: string[] = [];
  if (data?.some((p) => p.redacted)) notes.push(tr("已脱敏"));
  if (data?.some((p) => p.capture === "partial"))
    notes.push(localize(data.find((p) => p.capture === "partial")?.note) || tr("部分采集"));
  if (!inline && summary && valid) notes.push(formatSummary(summary, prep));
  if (
    !inline &&
    role === "request" &&
    valid &&
    summary?.definitions === "absent" &&
    n.inputs?.prepared?.definitions === "present"
  )
    notes.push(tr("可在“历史输入”查看工具定义"));
  if (
    !inline &&
    !prep &&
    summary?.incremental &&
    !n.links?.some((x) => x.relation === "previous" && !x.outgoing)
  )
    notes.push(tr("未找到唯一的前序请求"));
  if (!inline && mode === "plain" && valid) notes.push(tr("已重新序列化"));
  if (!input && n.command && n.links?.some((x) => x.relation === "poll" && x.outgoing && x.final))
    notes.push(tr("此处保留首次调用的输出，点击“最终结果”查看后续返回。"));
  if (!input && n.links?.some((x) => x.relation === "poll" && !x.outgoing))
    notes.push(tr("退出码属于原命令，读取结果不重复计入命令失败。"));
  const badge =
    n.capture === "metadata"
      ? tr("仅元数据")
      : n.kind === "tool"
        ? input
          ? tr("实际参数")
          : tr("运行结果")
        : "";
  const onCopy = async () => {
    const target = element.current;
    try {
      await navigator.clipboard.writeText(
        mode === "md"
          ? rounds || n.kind === "tool"
            ? target?.innerText || ""
            : copyMarkdown(value, target?.innerText || "")
          : JSON.stringify(value, null, mode === "json" ? 2 : 0),
      );
      setCopyStatus("copied");
      setTimeout(() => setCopyStatus("idle"), 1800);
    } catch {
      if (target) window.getSelection()?.selectAllChildren(target);
      setCopyStatus("failed");
      setTimeout(() => setCopyStatus("idle"), 2600);
    }
  };
  function render() {
    if (!data) return <div className="loading">{tr("正在读取…")}</div>;
    if (mode === "md" && rounds)
      return rounds.map((t, i) => (
        <section key={t.id} className="exchange">
          <button onClick={() => pick?.(t)}>
            {turnLabel(t.index)} · {input ? (t.backgroundTask ? tr("后台任务") : tr("用户")) : tr("助手")}{" "}
            <ChevronRight />
          </button>
          {data[i].redacted && <span className="muted small">{tr("已脱敏")}</span>}
          {data[i].value !== undefined ? (
            <Readable n={n} value={data[i].value} />
          ) : (
            <span className="muted">{localize(data[i].note)}</span>
          )}
        </section>
      ));
    if (!valid) return <div className="empty">{localize(data[0]?.note || "未采集正文")}</div>;
    if (!rounds && data[0]?.preview) return <pre className="plain">{String(value)}</pre>;
    if (mode === "json")
      return (
        <div className="json">
          <Json key={role} value={value} root />
        </div>
      );
    if (mode === "plain")
      return <pre className="plain">{typeof value === "string" ? value : JSON.stringify(value)}</pre>;
    return <Readable n={n} value={value} />;
  }
  if (inline)
    return (
      <div ref={element}>
        <h3>{title}</h3>
        {render()}
      </div>
    );
  return (
    <section className="panel">
      <div className="panelHead">
        <h2>
          {title}
          {!input && n.kind === "model" && (
            <span
              className="infoHint"
              role="img"
              tabIndex={0}
              aria-label={tr("展示采集到的响应项和用量，未保留完整网络帧。")}
            >
              <Info />
            </span>
          )}
        </h2>
        {badge ? (
          <span className="badge">{badge}</span>
        ) : (
          input &&
          n.kind === "model" && (
            <Switch
              current={tab}
              options={[
                ["request", tr("本次输入")],
                ["prepared", tr("历史输入")],
              ]}
              change={setTab}
            />
          )
        )}
        {copyStatus !== "idle" && (
          <span className={"copyFeedback" + (copyStatus === "failed" ? " error" : "")} role="status">
            {copyStatus === "copied" ? tr("已复制") : tr("复制失败，已选中正文")}
          </span>
        )}
        {valid && !refreshing && !data?.some((p) => p.preview) && (
          <button
            className="iconBtn"
            title={copyStatus === "copied" ? tr("已复制") : tr("复制") + title}
            aria-label={tr("复制") + title}
            onClick={onCopy}
          >
            {copyStatus === "copied" ? <Check /> : <Copy />}
          </button>
        )}
      </div>
      {!!notes.length && !(rounds && mode === "md") && (
        <div className="note">
          <Info />
          <span>{notes.join(" · ")}</span>
        </div>
      )}
      <div key={role} ref={element} className="body">
        {render()}
      </div>
    </section>
  );
}
