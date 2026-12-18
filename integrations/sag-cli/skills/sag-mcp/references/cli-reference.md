# SAG MCP tool reference

1. Open the selected server's tool list at the start of the task and again when the available tools may have changed.
2. Select a listed tool whose description fits the user's requested outcome.
3. Read that tool's input schema. Build one input object that contains only the required and relevant fields.
4. Call the tool through the Agent's MCP interface with the selected server, tool name, and input object.
5. Read the returned result before deciding whether another tool is needed. Preserve source references and identifiers supplied by the server.

Do not invent tool names, input fields, source references, or results. Report missing permission, unavailable tools, and empty results plainly.
