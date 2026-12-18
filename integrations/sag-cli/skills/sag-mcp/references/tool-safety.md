# SAG MCP tool safety

Use MCP tool annotations to decide whether a call needs confirmation.

- Call a tool without confirmation only when `annotations.readOnlyHint === true`.
- Ask for confirmation before a tool call when `annotations.destructiveHint === true`.
- Ask for confirmation before a tool call when `annotations.readOnlyHint === false`.
- Ask for confirmation before a tool call when annotations are missing or do not establish that it is read-only.

Before asking, state the selected server, the tool, the intended effect, and the relevant input. Wait for the user's clear confirmation before making the call.
