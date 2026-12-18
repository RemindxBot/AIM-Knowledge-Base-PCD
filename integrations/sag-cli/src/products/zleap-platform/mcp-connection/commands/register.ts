import type { AgentId } from "../../../../shared/agents/adapter.js";
import { CliError, exitCodes } from "../../../../shared/cli/errors.js";
import { success } from "../../../../shared/cli/result.js";
import type { CliCommandTopology } from "../../../../shared/cli/topology.js";
import { renderJson } from "../../../../shared/output/json.js";
import { renderHuman } from "./human.js";
import {
  attachConnection,
  callConnectionTool,
  connectEnterpriseMcpCommand,
  detachConnection,
  disconnectConnection,
  inspectConnectionStatus,
  installSkill,
  listConnections,
  listConnectionTools,
  skillStatus,
  uninstallSkill,
  useConnection,
  type EnterpriseMcpLifecycleCommandRuntime,
} from "./operations.js";
import type { EnterpriseMcpConnectRuntime } from "../service.js";
import type { EnterpriseMcpRuntime } from "../runtime.js";

interface GlobalOptions {
  json?: boolean;
  output?: "human" | "ndjson";
  quiet?: boolean;
  yes?: boolean;
  profile?: string;
}

function commandOptions(topology: CliCommandTopology): GlobalOptions {
  return topology.program.opts<GlobalOptions>();
}

function emit(
  topology: CliCommandTopology,
  runtime: EnterpriseMcpRuntime,
  data: unknown,
): void {
  const options = commandOptions(topology);
  if (options.output === "ndjson") {
    runtime.writeNdjson?.(data);
    return;
  }
  runtime.writeStdout(
    options.json
      ? renderJson(success(data))
      : renderHuman(data, options.quiet ?? false),
  );
}

function parsePositiveInteger(value: string): number {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new CliError("INVALID_ARGUMENT", "参数必须是正整数", {
      exitCode: exitCodes.invalidArgument,
    });
  }
  return parsed;
}

export function parseEnterpriseAgent(value: string): AgentId {
  if (value === "codex" || value === "claude-code" || value === "workbuddy") {
    return value;
  }
  throw new CliError("INVALID_ARGUMENT", `不支持的 Agent：${value}`, {
    exitCode: exitCodes.invalidArgument,
    hint: "请选择 codex、claude-code 或 workbuddy。",
  });
}

function parseCredentialStore(value: string): "keychain" | "file" {
  if (value === "keychain" || value === "file") return value;
  throw new CliError("INVALID_ARGUMENT", `不支持的凭据存储：${value}`, {
    exitCode: exitCodes.invalidArgument,
    hint: "请选择 keychain 或 file。",
  });
}

function resolveEnterpriseSkillAgent(
  positional: AgentId | undefined,
  option: AgentId | undefined,
): AgentId {
  if (positional && option && positional !== option) {
    throw new CliError(
      "INVALID_ARGUMENT",
      "位置参数 Agent 与 --agent 指定的 Agent 不一致",
      { exitCode: exitCodes.invalidArgument },
    );
  }
  const agent = option ?? positional;
  if (!agent) {
    throw new CliError("INVALID_ARGUMENT", "请使用 --agent 指定 Agent", {
      exitCode: exitCodes.invalidArgument,
      hint: "请选择 codex、claude-code 或 workbuddy。",
    });
  }
  return agent;
}

function parseMcpToolArguments(value: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(value);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("not an object");
    }
    return parsed as Record<string, unknown>;
  } catch (cause) {
    throw new CliError("INVALID_ARGUMENT", "--arguments-json 必须是一个 JSON 对象", {
      exitCode: exitCodes.invalidArgument,
      cause,
    });
  }
}

function collect(value: string, previous: string[]): string[] {
  return [...previous, value];
}

function connectionRuntime(runtime: EnterpriseMcpRuntime): EnterpriseMcpConnectRuntime {
  if (!runtime.connection) {
    throw new CliError("DEPENDENCY_MISSING", "企业 MCP 运行环境不可用", {
      exitCode: exitCodes.dependencyMissing,
    });
  }
  return runtime.connection;
}

function lifecycleRuntime(
  runtime: EnterpriseMcpRuntime,
  timeoutMs: number,
): EnterpriseMcpLifecycleCommandRuntime {
  return {
    ...connectionRuntime(runtime),
    cliVersion: runtime.version,
    timeoutMs,
  };
}

function rejectEnterpriseProfile(topology: CliCommandTopology): void {
  if (!commandOptions(topology).profile) return;
  throw new CliError("INVALID_ARGUMENT", "企业 MCP 命令不使用 Profile", {
    exitCode: exitCodes.invalidArgument,
    hint: "请移除 --profile；个人 Profile 只用于 sag mcp test 和 sag agent。",
  });
}

export function registerEnterpriseMcpCommands(
  topology: CliCommandTopology,
  runtime: EnterpriseMcpRuntime,
): void {
  if (!topology.mcp.parent) {
    topology.mcp.copyInheritedSettings(topology.program);
    topology.program.addCommand(topology.mcp);
  }

  topology.mcp
    .command("list")
    .description("列出企业 MCP 连接")
    .action(async () => {
      rejectEnterpriseProfile(topology);
      emit(topology, runtime, await listConnections(lifecycleRuntime(runtime, 15_000)));
    });

  topology.mcp
    .command("use")
    .description("选择当前企业 MCP 连接")
    .argument("<server>", "企业 MCP 连接名称")
    .option("--dry-run", "只检查并展示计划，不修改当前连接")
    .action(async (server: string, options: { dryRun?: boolean }) => {
      rejectEnterpriseProfile(topology);
      emit(
        topology,
        runtime,
        await useConnection(lifecycleRuntime(runtime, 15_000), {
          server,
          dryRun: options.dryRun ?? false,
        }),
      );
    });

  topology.mcp
    .command("status")
    .description("检查企业 MCP、Agent 和 Skill 状态")
    .option("--server <server>", "指定企业 MCP 连接；默认使用当前连接")
    .option("--timeout <milliseconds>", "MCP 超时时间", parsePositiveInteger, 15_000)
    .action(async (options: { server?: string; timeout: number }) => {
      rejectEnterpriseProfile(topology);
      emit(
        topology,
        runtime,
        await inspectConnectionStatus(
          lifecycleRuntime(runtime, options.timeout),
          options.server === undefined ? {} : { server: options.server },
        ),
      );
    });

  topology.mcp
    .command("tools")
    .description("列出企业 MCP 工具及风险分类")
    .option("--server <server>", "指定企业 MCP 连接；默认使用当前连接")
    .option("--timeout <milliseconds>", "MCP 超时时间", parsePositiveInteger, 15_000)
    .action(async (options: { server?: string; timeout: number }) => {
      rejectEnterpriseProfile(topology);
      emit(
        topology,
        runtime,
        await listConnectionTools(
          lifecycleRuntime(runtime, options.timeout),
          options.server === undefined ? {} : { server: options.server },
        ),
      );
    });

  topology.mcp
    .command("call")
    .description("调用企业 MCP 工具")
    .argument("<tool>", "工具名称")
    .requiredOption("--arguments-json <json>", "传给工具的 JSON 对象")
    .option("--server <server>", "指定企业 MCP 连接；默认使用当前连接")
    .option("--timeout <milliseconds>", "MCP 超时时间", parsePositiveInteger, 15_000)
    .action(
      async (
        tool: string,
        options: { argumentsJson: string; server?: string; timeout: number },
      ) => {
        rejectEnterpriseProfile(topology);
        emit(
          topology,
          runtime,
          await callConnectionTool(lifecycleRuntime(runtime, options.timeout), {
            ...(options.server === undefined ? {} : { server: options.server }),
            tool,
            arguments_: parseMcpToolArguments(options.argumentsJson),
            yes: commandOptions(topology).yes ?? false,
          }),
        );
      },
    );

  topology.mcp
    .command("attach")
    .description("把企业 MCP 接入一个 Agent")
    .argument("<agent>", "codex、claude-code 或 workbuddy", parseEnterpriseAgent)
    .option("--server <server>", "指定企业 MCP 连接；默认使用当前连接")
    .option("--timeout <milliseconds>", "MCP 超时时间", parsePositiveInteger, 15_000)
    .option("--dry-run", "只检查并展示计划，不修改本机状态")
    .option("--no-skill", "不安装企业 SAG MCP Skill")
    .action(
      async (
        agent: AgentId,
        options: {
          server?: string;
          timeout: number;
          dryRun?: boolean;
          skill: boolean;
        },
      ) => {
        rejectEnterpriseProfile(topology);
        emit(
          topology,
          runtime,
          await attachConnection(lifecycleRuntime(runtime, options.timeout), {
            ...(options.server === undefined ? {} : { server: options.server }),
            agent,
            yes: commandOptions(topology).yes ?? false,
            dryRun: options.dryRun ?? false,
            noSkill: !options.skill,
            confirm: runtime.confirm,
          }),
        );
      },
    );

  topology.mcp
    .command("detach")
    .description("从一个 Agent 移除受管企业 MCP")
    .argument("<agent>", "codex、claude-code 或 workbuddy", parseEnterpriseAgent)
    .option("--server <server>", "指定企业 MCP 连接；默认使用当前连接")
    .option("--dry-run", "只检查并展示计划，不修改本机状态")
    .action(async (agent: AgentId, options: { server?: string; dryRun?: boolean }) => {
      rejectEnterpriseProfile(topology);
      emit(
        topology,
        runtime,
        await detachConnection(lifecycleRuntime(runtime, 15_000), {
          ...(options.server === undefined ? {} : { server: options.server }),
          agent,
          yes: commandOptions(topology).yes ?? false,
          dryRun: options.dryRun ?? false,
          confirm: runtime.confirm,
        }),
      );
    });

  topology.mcp
    .command("disconnect")
    .description("断开并删除企业 MCP 连接")
    .option("--server <server>", "指定企业 MCP 连接；默认使用当前连接")
    .option("--dry-run", "只检查并展示计划，不修改本机状态")
    .action(async (options: { server?: string; dryRun?: boolean }) => {
      rejectEnterpriseProfile(topology);
      emit(
        topology,
        runtime,
        await disconnectConnection(lifecycleRuntime(runtime, 15_000), {
          ...(options.server === undefined ? {} : { server: options.server }),
          yes: commandOptions(topology).yes ?? false,
          dryRun: options.dryRun ?? false,
          confirm: runtime.confirm,
        }),
      );
    });

  const skill = topology.mcp.command("skill").description("管理企业 SAG MCP Skill");
  skill
    .command("install")
    .description("安装企业 SAG MCP Skill")
    .argument("[agent]", "codex、claude-code 或 workbuddy", parseEnterpriseAgent)
    .option(
      "--agent <agent>",
      "指定 codex、claude-code 或 workbuddy",
      parseEnterpriseAgent,
    )
    .option("--dry-run", "只检查并展示计划，不修改本机状态")
    .action(
      async (agent?: AgentId, options?: { agent?: AgentId; dryRun?: boolean }) => {
        rejectEnterpriseProfile(topology);
        const selectedAgent = resolveEnterpriseSkillAgent(agent, options?.agent);
        emit(
          topology,
          runtime,
          await installSkill(lifecycleRuntime(runtime, 15_000), {
            agent: selectedAgent,
            yes: commandOptions(topology).yes ?? false,
            dryRun: options?.dryRun ?? false,
            confirm: runtime.confirm,
          }),
        );
      },
    );
  skill
    .command("status")
    .description("检查企业 SAG MCP Skill")
    .argument("[agent]", "codex、claude-code 或 workbuddy", parseEnterpriseAgent)
    .option(
      "--agent <agent>",
      "指定 codex、claude-code 或 workbuddy",
      parseEnterpriseAgent,
    )
    .action(async (agent?: AgentId, options?: { agent?: AgentId }) => {
      rejectEnterpriseProfile(topology);
      const selectedAgent = resolveEnterpriseSkillAgent(agent, options?.agent);
      const statuses = await skillStatus(lifecycleRuntime(runtime, 15_000), {
        agents: [selectedAgent],
      });
      emit(topology, runtime, statuses[0]);
    });
  skill
    .command("uninstall")
    .description("卸载企业 SAG MCP Skill")
    .argument("[agent]", "codex、claude-code 或 workbuddy", parseEnterpriseAgent)
    .option(
      "--agent <agent>",
      "指定 codex、claude-code 或 workbuddy",
      parseEnterpriseAgent,
    )
    .option("--force", "先备份，再强制卸载已变更的 Skill")
    .option("--dry-run", "只检查并展示计划，不修改本机状态")
    .action(
      async (
        agent?: AgentId,
        options?: { agent?: AgentId; force?: boolean; dryRun?: boolean },
      ) => {
        rejectEnterpriseProfile(topology);
        const selectedAgent = resolveEnterpriseSkillAgent(agent, options?.agent);
        emit(
          topology,
          runtime,
          await uninstallSkill(lifecycleRuntime(runtime, 15_000), {
            agent: selectedAgent,
            yes: commandOptions(topology).yes ?? false,
            force: options?.force ?? false,
            dryRun: options?.dryRun ?? false,
            confirm: runtime.confirm,
          }),
        );
      },
    );

  topology.mcp
    .command("connect")
    .description("粘贴并接入企业 MCP 连接")
    .option("--from-stdin", "从标准输入读取 mcpServers JSON")
    .option("--server <server-key>", "选择一个 MCP Server，可重复", collect, [])
    .option(
      "--agent <agent>",
      "接入 codex、claude-code 或 workbuddy，可重复",
      (value: string, previous: AgentId[]) => [
        ...previous,
        parseEnterpriseAgent(value),
      ],
      [],
    )
    .option("--replace", "同名不同 URL 时替换原连接")
    .option("--keep-both", "同名不同 URL 时保留两个连接")
    .option("--no-skill", "不安装企业 SAG MCP Skill")
    .option(
      "--credential-store <keychain|file>",
      "凭据保存位置",
      parseCredentialStore,
      "keychain",
    )
    .option("--allow-insecure-http", "允许非本机地址使用明文 HTTP")
    .option("--timeout <milliseconds>", "MCP 超时时间", parsePositiveInteger, 15_000)
    .option("--dry-run", "只验证并展示计划，不修改本机状态")
    .action(
      async (options: {
        fromStdin?: boolean;
        server: string[];
        agent: AgentId[];
        replace?: boolean;
        keepBoth?: boolean;
        skill: boolean;
        credentialStore: "keychain" | "file";
        allowInsecureHttp?: boolean;
        timeout: number;
        dryRun?: boolean;
      }) => {
        rejectEnterpriseProfile(topology);
        if (options.replace && options.keepBoth) {
          throw new CliError(
            "INVALID_ARGUMENT",
            "--replace 与 --keep-both 不能同时使用",
            { exitCode: exitCodes.invalidArgument },
          );
        }

        const interactive = !options.fromStdin && (runtime.stdinIsTty ?? false);
        let raw: string;
        if (options.fromStdin) {
          raw = await runtime.readStdin();
        } else if (runtime.promptMcpJson) {
          raw = await runtime.promptMcpJson();
        } else {
          throw new CliError("DEPENDENCY_MISSING", "无法读取企业 MCP 连接 JSON", {
            exitCode: exitCodes.dependencyMissing,
            hint: "请使用 `sag mcp connect --from-stdin` 从标准输入传入 JSON。",
          });
        }

        emit(
          topology,
          runtime,
          await connectEnterpriseMcpCommand({
            runtime: connectionRuntime(runtime),
            raw,
            requestedServers: options.server,
            requestedAgents: options.agent,
            credentialStore: options.credentialStore,
            ...(options.replace
              ? { collisionAction: "replace" as const }
              : options.keepBoth
                ? { collisionAction: "keep-both" as const }
                : {}),
            allowInsecureHttp: options.allowInsecureHttp ?? false,
            timeoutMs: options.timeout,
            yes: commandOptions(topology).yes ?? false,
            noSkill: !options.skill,
            dryRun: options.dryRun ?? false,
            interactive,
            selectMcpServers: async (servers) => {
              if (!runtime.selectMcpServers) {
                throw new CliError("DEPENDENCY_MISSING", "无法选择 MCP Server", {
                  exitCode: exitCodes.dependencyMissing,
                });
              }
              return runtime.selectMcpServers(servers);
            },
            selectAgents: async (agents) =>
              runtime.selectAgents ? runtime.selectAgents(agents) : [],
            selectCollisionAction: async (collision) => {
              if (!runtime.selectCollisionAction) {
                throw new CliError("DEPENDENCY_MISSING", "无法处理同名 MCP 连接", {
                  exitCode: exitCodes.dependencyMissing,
                });
              }
              return runtime.selectCollisionAction(collision);
            },
          }),
        );
      },
    );
}
