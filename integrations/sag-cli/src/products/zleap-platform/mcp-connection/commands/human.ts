import { isRecord, renderFallbackHuman } from "../../../../shared/output/human.js";
import { redact } from "../../../../shared/output/redaction.js";

const enterpriseStageOrder = [
  "parse",
  "verify",
  "persist",
  "agent",
  "skill",
  "reverify",
] as const;

function renderEnterpriseMcpStages(value: Record<string, unknown>): string {
  const stages = Array.isArray(value.stages) ? value.stages.filter(isRecord) : [];
  const ordered = stages
    .map((stage, index) => ({ stage, index }))
    .sort((left, right) => {
      const leftOrder = enterpriseStageOrder.indexOf(
        left.stage.stage as (typeof enterpriseStageOrder)[number],
      );
      const rightOrder = enterpriseStageOrder.indexOf(
        right.stage.stage as (typeof enterpriseStageOrder)[number],
      );
      return (
        (leftOrder < 0 ? 99 : leftOrder) - (rightOrder < 0 ? 99 : rightOrder) ||
        left.index - right.index
      );
    })
    .map(({ stage }) => stage);
  const connection = isRecord(value.connection) ? value.connection : null;
  const nextActions = Array.isArray(value.nextActions)
    ? value.nextActions.map(String)
    : [];
  const lines = [
    value.dryRun ? "企业 MCP 变更计划（未写入）" : "企业 MCP 操作结果",
    ...(connection
      ? [
          `连接：${String(connection.id ?? "unknown")}`,
          `端点：${String(connection.endpoint ?? "unknown")}`,
        ]
      : []),
    ...ordered.map((stage) => {
      const marker = stage.ok ? (stage.status === "skipped" ? "-" : "✓") : "✗";
      return `${marker} ${String(stage.stage)} · ${String(stage.target)}：${String(stage.message ?? stage.status ?? "")}`;
    }),
    ...(nextActions.length
      ? ["下一步：", ...nextActions.map((action) => `  ${action}`)]
      : []),
  ];
  return `${lines.join("\n")}\n`;
}

function renderEnterpriseMcpStatus(value: Record<string, unknown>): string {
  const connection = isRecord(value.connection) ? value.connection : {};
  const risk = isRecord(value.risk) ? value.risk : {};
  const agents = Array.isArray(value.agents) ? value.agents.filter(isRecord) : [];
  const nextActions = Array.isArray(value.nextActions)
    ? value.nextActions.map(String)
    : [];
  const lines = [
    `连接：${String(connection.id ?? "unknown")}${connection.active ? "（当前）" : ""}`,
    `端点：${String(connection.endpoint ?? "unknown")}`,
    `健康：${String(value.health ?? "unknown")}`,
    `工具：${String(value.toolCount ?? 0)}`,
    `风险：只读 ${String(risk.readOnly ?? 0)}，写入 ${String(risk.write ?? 0)}，删除 ${String(risk.destructive ?? 0)}，未知 ${String(risk.unknown ?? 0)}`,
    ...agents.map(
      (agent) =>
        `Agent ${String(agent.agent ?? "unknown")}：MCP ${String(agent.mcp ?? "unknown")}，Skill ${String(agent.skill ?? "unknown")}`,
    ),
    ...(nextActions.length
      ? ["下一步：", ...nextActions.map((action) => `  ${action}`)]
      : []),
  ];
  return `${lines.join("\n")}\n`;
}

export function renderHuman(value: unknown, quiet = false): string {
  value = redact(value);
  if (isRecord(value) && value.kind === "enterprise-mcp-stages") {
    return renderEnterpriseMcpStages(value);
  }
  if (isRecord(value) && value.kind === "enterprise-mcp-status") {
    return renderEnterpriseMcpStatus(value);
  }
  return renderFallbackHuman(value, quiet);
}
