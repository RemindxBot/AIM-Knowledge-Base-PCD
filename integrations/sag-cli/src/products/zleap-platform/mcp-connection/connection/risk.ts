import type { McpToolSummary, ToolRiskSummary } from "./model.js";

type ToolAnnotations = Pick<McpToolSummary, "name" | "annotations">;

export function classifyTools(tools: readonly ToolAnnotations[]): ToolRiskSummary {
  const summary: ToolRiskSummary = {
    readOnly: 0,
    write: 0,
    destructive: 0,
    unknown: 0,
    hasWarning: false,
  };

  for (const tool of tools) {
    if (tool.annotations?.destructiveHint === true) {
      summary.destructive += 1;
    } else if (tool.annotations?.readOnlyHint === true) {
      summary.readOnly += 1;
    } else if (tool.annotations?.readOnlyHint === false) {
      summary.write += 1;
    } else {
      summary.unknown += 1;
    }
  }

  summary.hasWarning =
    summary.write > 0 || summary.destructive > 0 || summary.unknown > 0;
  return summary;
}
