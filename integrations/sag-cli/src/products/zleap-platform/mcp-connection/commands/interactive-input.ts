import { CliError, exitCodes } from "../../../../shared/cli/errors.js";

interface RawTtyInput {
  isTTY?: boolean;
  isRaw?: boolean;
  setEncoding(encoding: BufferEncoding): void;
  setRawMode(value: boolean): unknown;
  pause(): unknown;
  resume(): unknown;
  on(event: "data", listener: (chunk: string) => void): unknown;
  on(event: "error", listener: (cause: Error) => void): unknown;
  removeListener(event: "data", listener: (chunk: string) => void): unknown;
  removeListener(event: "error", listener: (cause: Error) => void): unknown;
}

export interface InteractiveMcpJsonInput {
  input: RawTtyInput;
  writeStderr(value: string): void;
}

function inputFailure(message: string, hint: string): CliError {
  return new CliError("INVALID_ARGUMENT", message, {
    exitCode: exitCodes.invalidArgument,
    hint,
  });
}

export function readInteractiveMcpJson(
  options: InteractiveMcpJsonInput,
): Promise<string> {
  if (!options.input.isTTY) {
    throw inputFailure(
      "交互式输入 MCP 连接信息需要终端支持",
      "请通过管道传入平台生成的 JSON，并使用 `sag mcp connect --from-stdin`。",
    );
  }

  const previousRawMode = options.input.isRaw ?? false;
  options.input.setEncoding("utf8");
  options.input.setRawMode(true);
  options.input.resume();
  options.writeStderr(
    "请粘贴完整的 mcpServers JSON。输入内容不会显示；JSON 完整后 sag 会自动继续。如需提交格式不完整的内容以查看错误，请按 Ctrl-D；取消请按 Ctrl-C。\n",
  );

  return new Promise((resolve, reject) => {
    let buffer = "";
    let settled = false;

    const cleanup = () => {
      options.input.removeListener("data", onData);
      options.input.removeListener("error", onError);
      options.input.setRawMode(previousRawMode);
      options.input.pause();
    };
    const finish = (value: string) => {
      if (settled) return;
      settled = true;
      cleanup();
      options.writeStderr("已收到连接 JSON，正在验证 MCP……\n");
      resolve(value);
    };
    const fail = (cause: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(cause);
    };
    const onError = (cause: unknown) => fail(cause);
    const onData = (chunk: string) => {
      if (chunk.includes("\u0003")) {
        fail(
          inputFailure(
            "已取消输入企业版 MCP 连接信息",
            "准备好后，请重新运行 `sag mcp connect`。",
          ),
        );
        return;
      }
      const submitAt = chunk.indexOf("\u0004");
      buffer += submitAt >= 0 ? chunk.slice(0, submitAt) : chunk;
      if (submitAt >= 0) {
        finish(buffer);
        return;
      }
      try {
        JSON.parse(buffer);
        finish(buffer);
      } catch {
        // A pasted multi-line JSON document is incomplete until its final chunk.
      }
    };

    options.input.on("data", onData);
    options.input.on("error", onError);
  });
}
