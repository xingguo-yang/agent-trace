export type Language = "en" | "zh";

export function languageOf(tag: string): Language {
  return /^zh(?:[-_.]|$)/i.test(tag) ? "zh" : "en";
}

// The index and the API keep their existing system labels across language changes.
// Never run this lookup on a user message, a tool payload or a custom title.
const messages: Record<string, string> = {
  正在扫描: "Scanning",
  "未找到追踪目录，请检查录制设置": "Trace directory not found. Check recording settings.",
  部分包等待更新或无法解析: "Some bundles are pending or could not be read.",
  本地追踪: "Local traces",
  没有可用的追踪包: "No trace bundles available",
  "索引更新失败，请检查目录和读取权限": "Index update failed. Check the directory and read permissions.",
  隐私设置仅允许查看元数据: "Privacy settings allow metadata only.",
  "已启用 --metadata，去掉此参数并重启即可读取正文": "Restart without --metadata to read payloads.",
  此包缺少兼容的读取方式: "No compatible reader for this bundle.",
  "历史内容受隐私设置限制，仅展示元数据": "History restricted by privacy settings. Showing metadata only.",
  "追踪包正在写入，等待索引更新": "Recording in progress. Waiting for the index to update.",
  正文不完整: "Incomplete payload",
  "仅部分采集，正文不完整": "Partial capture. Payload is incomplete.",
  正文不可读: "Cannot read payload",
  历史内容受隐私设置限制: "History restricted by privacy settings",
  正文来源不可用: "Payload source unavailable",
  追踪包已更新: "Trace bundle updated",
  仅元数据: "Metadata only",
  仅有元数据: "Metadata only",
  未采集正文: "Payload not recorded",
  "预览受限，仅显示开头部分": "Preview limited to the beginning of the payload",
  "执行中，等待输出": "Running. Waiting for output.",
  "已取消，未记录最终输出": "Cancelled. No final output recorded.",
  未采集历史输入: "Prepared prompt not recorded",
  读取失败: "Read failed",
  "凭据已过期，请重新打开本地启动页": "Session expired. Reopen the local launch file.",
  "无法读取数据，请检查本地服务": "Cannot load data. Check the local server.",
  未命名会话: "Untitled session",
  用户轮次: "User turn",
  子任务: "Subtask",
  上下文压缩: "Context compaction",
  "Codex · 消息建议": "Codex · Message suggestions",
  "Codex · 生成标题": "Codex · Title generation",
  "Codex · 生成描述": "Codex · Description generation",
  "OpenViking · 记忆压缩": "OpenViking · Memory compression",
};

export function systemMessage(message: string, language: Language): string {
  if (language === "zh") return message;
  if (Object.hasOwn(messages, message)) return messages[message];
  const partial = message.match(/^录制不完整(?:，原始长度 (\d+) 字节)?(，仅显示可读前缀)?$/);
  if (!partial) return message;
  return (
    "Incomplete recording" +
    (partial[1] ? " (" + partial[1] + " bytes)" : "") +
    (partial[2] ? ". Showing the readable prefix only." : "")
  );
}
