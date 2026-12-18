---
name: sag-mcp
description: Use connected enterprise SAG MCP servers to search, read, and manage authorized knowledge.
---

# SAG MCP

This Skill is the separate integration path for connected enterprise SAG MCP
servers. The `sag-knowledge` Skill uses the account Knowledge API instead;
installing either Skill does not remove or rewrite the other integration.

1. Identify the connected enterprise SAG MCP servers available in this task.
2. When there is only one SAG MCP server, use it directly.
3. When several SAG MCP servers are available, select the server that matches the user's stated organization or server context.
4. If that context does not identify one server, ask the user which server to use before making a call.
5. Read the current tool list before choosing a tool. Use only tools that the selected server lists.
6. Read [the CLI reference](references/cli-reference.md) when you need tool discovery, call details, or input formatting.
7. Read [the tool safety rules](references/tool-safety.md) before any action that can change knowledge or whose safety is unknown.
8. Use returned evidence and identifiers accurately. State when the server has no result or does not authorize the requested action.

Completion: answer from the selected server's returned information, or clearly state why no authorized result is available.
