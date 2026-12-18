import { languageOf, systemMessage, type Language } from "../locale.ts";
import type { NodeInfo } from "../shared.ts";

const preference = "agent-trace.language";
function initialLanguage() {
  try {
    const saved = localStorage.getItem(preference);
    if (saved === "zh" || saved === "en") return saved;
  } catch {
    /* Storage is optional in private windows. */
  }
  return languageOf(navigator.language);
}

export let language = initialLanguage();
export function selectLanguage(next: Language) {
  language = next;
  try {
    localStorage.setItem(preference, next);
  } catch {
    /* Keep the in-memory choice. */
  }
}

export const locale = () => (language === "zh" ? "zh-CN" : "en-US");
export const tr = (key: keyof typeof english) => (language === "zh" ? key : english[key]);
export const localize = (s?: string) => (s ? systemMessage(s, language) : "");
export function nodeName(n: NodeInfo) {
  const generated =
    n.kind === "compaction" ||
    (n.kind === "turn" && !n.roles.turn_input) ||
    (n.kind === "session" && n.generatedName);
  return generated ? localize(n.name) : n.name;
}
export const turnLabel = (index?: number) => (language === "zh" ? "第 " + index + " 轮" : "Turn " + index);
export function count(n: number, zh: string, en: string) {
  return n + " " + (language === "zh" ? zh : en + (n === 1 ? "" : "s"));
}

const english = {
  折叠: "Collapse ",
  展开: "Expand ",
  后台: "Background",
  "加载调用…": "Loading calls…",
  未记录调用: "No calls recorded",
  更多轮次: "More turns",
  "读取本地索引…": "Reading local index…",
  "节点已更新，返回会话": "Node updated. Return to session",
  "加载更多轮次 · 统计已包含全部轮次": "Load more turns · Totals include all turns",
  正在连接本地服务: "Connecting to the local server",
  没有匹配的记录: "No matches",
  暂无后台会话: "No background sessions",
  暂无可显示的会话: "No sessions to display",
  收起调用树: "Hide trace tree",
  展开调用树: "Show trace tree",
  本地工作区: "Local workspace",
  调用追踪: "Trace viewer",
  "仅元数据 · 去掉 --metadata 后重启可查看正文": "Metadata only · Restart without --metadata to see payloads",
  正在连接: "Connecting",
  "索引中 ": "Indexing ",
  "本地 · ": "Local · ",
  会话与轮次: "Sessions",
  会话类型: "Session type",
  用户会话: "User",
  后台会话: "Background",
  全部会话: "All",
  全部折叠: "Collapse all",
  展开会话: "Expand all",
  "搜索标题、轮次、模型或工具": "Search titles, turns, models or tools",
  "搜索会话、模型或工具": "Search sessions, models or tools",
  调用树: "Trace tree",
  今天: "Today",
  匹配: "Match",
  更多会话: "More sessions",
  "加载中…": "Loading…",
  "切换到“全部会话”可查看其他类型的记录。": "Select “All” to see other session types.",
  "请尝试其他搜索词。": "Try a different search.",
  "等候本地追踪包。检查录制目录和已配置的录制程序，产生新记录后页面会自动刷新。":
    "Waiting for local trace bundles. Check the recording directory and recorder settings. New traces appear automatically.",
  请从本机启动页进入: "Open the local launch file",
  "使用服务启动时生成的 open.html 打开查看器。服务重启后需重新打开启动页。":
    "Open the HTML file printed at startup. Reopen it each time the server restarts.",
  触发工具: "Triggered",
  触发请求: "Triggered by",
  结果回传: "Result sent to",
  输入来自: "Input from",
  下一请求: "Next request",
  上一请求: "Previous request",
  内部调用: "Nested call",
  所属调用: "Parent call",
  读取结果: "Read result",
  原命令: "Original command",
  命令成功: "Command succeeded",
  命令失败: "Command failed",
  运行中: "Running",
  已取消: "Cancelled",
  命令结果未知: "Unknown command result",
  已完成: "Completed",
  已中断: "Interrupted",
  工具调用失败: "Tool call failed",
  失败: "Failed",
  状态未知: "Unknown status",
  累计耗时: "Total duration",
  耗时: "Duration",
  调用类型: "Source",
  内部工具: "Nested tool",
  模型发起: "Model",
  工具调用: "Tool call",
  退出码: "Exit code",
  原命令退出码: "Original exit code",
  输入: "Input",
  输出: "Output",
  缓存命中: "Cached",
  缓存命中率: "Cache hit rate",
  "完整记录用量的模型调用数 / 总调用数。各项只累加已知值，命中率只计输入和缓存均已知的调用。":
    "Calls with full usage / all model calls. Totals include known values only. The rate includes calls with both input and cached counts.",
  本轮耗时: "Turn duration",
  模型: "Model",
  工具: "Tool",
  轮次: "Turn",
  调用: "Call",
  轮次明细: "Turn details",
  调用明细: "Call details",
  查看全部: "Show all",
  "模型 / 工具": "Models / tools",
  执行时间: "Timeline",
  "输入 Token": "Input tokens",
  "输出 Token": "Output tokens",
  含失败记录: "Includes failures",
  当前没有失败记录: "No failures",
  会话: "Session",
  子任务: "Subtask",
  纯文本: "Plain text",
  暂无轮次内容: "No turns to show",
  关联调用: "Related calls",
  最终结果: "Final result",
  本地索引: "Local index",
  仅元数据: "Metadata only",
  会话汇总: "Session summary",
  按需读取: "Loaded on demand",
  助手: "Assistant",
  用户: "User",
  开发者: "Developer",
  系统: "System",
  工具定义: "Tool definitions",
  定义结构未知: "Unknown schema",
  系统指令: "System instructions",
  "[图片]": "[Image]",
  工具结果: "Tool result",
  内容: "Content",
  没有记录到消息项: "No messages recorded",
  发送前上下文: "Prepared prompt",
  增量请求: "Incremental request",
  本次请求: "Current request",
  工具定义未知: "Unknown tool definitions",
  工具定义列表为空: "Empty tool list",
  快照未携带工具定义: "No tools in this snapshot",
  本次未携带工具定义: "No tools in this request",
  本轮: "Turn",
  压缩: "Compaction",
  已脱敏: "Redacted",
  部分采集: "Partial capture",
  "可在“历史输入”查看工具定义": "See Prepared prompt for tool definitions",
  未找到唯一的前序请求: "Could not identify a unique previous request",
  已重新序列化: "Reserialized",
  "此处保留首次调用的输出，点击“最终结果”查看后续返回。":
    "This is the initial output. Select Final result to see the later response.",
  "退出码属于原命令，读取结果不重复计入命令失败。":
    "The exit code belongs to the original command. Reading the result does not count as another failure.",
  实际参数: "Arguments",
  运行结果: "Result",
  "正在读取…": "Loading…",
  后台任务: "Background task",
  "展示采集到的响应项和用量，未保留完整网络帧。":
    "Recorded output items and usage. Individual network frames are unavailable.",
  本次输入: "Request",
  历史输入: "Prepared prompt",
  已复制: "Copied",
  "复制失败，已选中正文": "Copy failed. Text selected.",
  复制: "Copy ",
  未命名工具: "Unnamed tool",
  函数: "Function",
  自定义输入: "Custom input",
  无参数: "No parameters",
  未列出参数: "No parameters listed",
  再次提供: "Repeated",
  完整说明: "Full description",
  必填: "Required",
  可选: "Optional",
  可选值: "Allowed values",
  默认值: "Default",
  输入格式: "Input format",
  格式定义: "Format",
  参数结构: "Parameter schema",
  定义详情: "Definition details",
  "这里列出工具的用途和用法，实际调用见追踪树。":
    "These are the available tools. See the trace tree for actual calls.",
  顶层工具: "Top-level tools",
};
