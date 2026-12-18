import { count, tr } from "./i18n.ts";
import { ChevronRight } from "lucide-react";

// Keep each recorded batch in place. Re-sent definitions can change between messages.
type Definition = Record<string, unknown>;
type Group = { name: string; tools: { tool: Definition; repeated: boolean }[] };

function object(value: unknown): Definition | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Definition) : undefined;
}
function nameOf(tool: Definition) {
  return String(tool.name || tool.type || tr("未命名工具"));
}
export function toolGroups(tools: unknown[], seen: Set<string>) {
  const groups = new Map<string, Group>();
  function visit(items: unknown[], scope: string[]) {
    for (const item of items) {
      const tool = object(item);
      if (!tool) continue;
      if (tool.type === "namespace" && Array.isArray(tool.tools) && scope.length < 12) {
        visit(tool.tools, [...scope, nameOf(tool)]);
        continue;
      }
      const path = JSON.stringify(scope);
      if (!groups.has(path)) groups.set(path, { name: scope.join("."), tools: [] });
      const key = JSON.stringify([...scope, tool.type, tool.name]);
      groups.get(path)!.tools.push({ tool, repeated: seen.has(key) });
      seen.add(key);
    }
  }
  visit(tools, []);
  return Array.from(groups.values());
}

function parameterType(param: Definition) {
  const type = param.type;
  if (type === "array" && object(param.items)?.type) return String(object(param.items)?.type) + "[]";
  if (Array.isArray(type)) return type.join(" | ");
  return typeof type === "string" ? type : "";
}

function Tool({ tool, repeated }: Group["tools"][number]) {
  const schema = object(tool.parameters ?? tool.input_schema ?? tool.inputSchema);
  const properties = object(schema?.properties);
  const params = Object.entries(properties ?? {});
  const required = new Set(Array.isArray(schema?.required) ? schema.required : []);
  const format = object(tool.format);
  const description = typeof tool.description === "string" ? tool.description.trim() : "";
  const long = description.length > 300;
  let signature = tool.type === "function" ? tr("函数") : String(tool.type ?? tr("工具"));
  if (tool.type === "custom") signature = tr("自定义输入");
  if (properties) signature = schema?.additionalProperties === false ? tr("无参数") : tr("未列出参数");
  if (params.length) signature = count(params.length, "个参数", "parameter");
  return (
    <details className="toolDefinition">
      <summary>
        <ChevronRight aria-hidden />
        <code>{nameOf(tool)}</code>
        {repeated && <span className="resent">{tr("再次提供")}</span>}
        <span className="signature">{signature}</span>
        {description && (
          <span className={long ? "purpose excerpt" : "purpose"}>{description.slice(0, 300)}</span>
        )}
      </summary>
      <div className="toolContent">
        {long ? (
          <details className="fullDescription">
            <summary>
              <ChevronRight aria-hidden />
              {tr("完整说明")}
            </summary>
            <div className="toolDescription">{description}</div>
          </details>
        ) : (
          description && <div className="toolDescription">{description}</div>
        )}
        {!!params.length && (
          <dl>
            {params.map(([name, value]) => {
              const param = object(value) ?? {};
              const mandatory = required.has(name);
              return (
                <div key={name}>
                  <dt>
                    <code>{name}</code>
                    <span>{parameterType(param)}</span>
                    <span className={mandatory ? "required" : ""}>{mandatory ? tr("必填") : tr("可选")}</span>
                  </dt>
                  {typeof param.description === "string" && <dd>{param.description}</dd>}
                  {Array.isArray(param.enum) && (
                    <dd>
                      {tr("可选值")}　{param.enum.map((x) => JSON.stringify(x)).join(" · ")}
                    </dd>
                  )}
                  {Object.hasOwn(param, "default") && (
                    <dd>
                      {tr("默认值")}　{JSON.stringify(param.default)}
                    </dd>
                  )}
                </div>
              );
            })}
          </dl>
        )}
        {format && (
          <div className="formatName">
            {tr("输入格式")}　{[format.type, format.syntax].filter(Boolean).join(" · ")}
          </div>
        )}
        <details className="schema">
          <summary>
            <ChevronRight aria-hidden />
            {format ? tr("格式定义") : schema ? tr("参数结构") : tr("定义详情")}
          </summary>
          <pre>
            {typeof format?.definition === "string"
              ? format.definition
              : JSON.stringify(format ?? schema ?? tool, null, 2)}
          </pre>
        </details>
      </div>
    </details>
  );
}

export function Definitions({ groups }: { groups: Group[] }) {
  return (
    <div className="definitions">
      <div className="definitionHint">{tr("这里列出工具的用途和用法，实际调用见追踪树。")}</div>
      {groups.map(({ name, tools }) => (
        <section key={name}>
          <h3>
            <code>{name || tr("顶层工具")}</code>
            <span>{count(tools.length, "个工具", "tool")}</span>
          </h3>
          {tools.map((item, i) => (
            <Tool key={i} {...item} />
          ))}
        </section>
      ))}
    </div>
  );
}
