import type { Command } from "commander";

import { success } from "../../../../shared/cli/result.js";
import { renderFallbackHuman } from "../../../../shared/output/human.js";
import { renderJson } from "../../../../shared/output/json.js";
import type {
  SkillUploadBatchEvent,
  SkillUploadBatchResult,
  SkillUploadFailure,
} from "../knowledge/model.js";
import type { SkillAccountUploadEvent } from "../upload/account-upload.js";
import type { UploadPlanSummary as SkillUploadPlan } from "@zleap-ai/sag-sdk/enterprise";
import { SkillEventWriter, type SkillEvent } from "./writer.js";

interface GlobalOptions {
  json?: boolean;
  output?: "human" | "ndjson";
  quiet?: boolean;
}

function commandOptions(program: Command): GlobalOptions {
  return program.opts<GlobalOptions>();
}

function skillOperation(program: Command): SkillEvent["operation"] {
  const [command, subcommand, action] = program.args;
  if (command === "skill" && subcommand === "prepare") return "prepare";
  if (command === "auth" || (command === "skill" && subcommand === "auth")) {
    return "auth";
  }
  if (command === "skill" && subcommand === "files") return "document";
  if (command === "skill" && subcommand === "knowledge") {
    if (action === "upload" || action === "upload-status") return "upload";
    if (action === "ask") return "search";
    return "document";
  }
  if (command === "search") return "search";
  if (
    command === "document" &&
    (subcommand === "upload" || subcommand === "upload-status")
  ) {
    return "upload";
  }
  if (command === "mcp" || command === "agent") return "install";
  if (command === "document" || command === "knowledge") return "document";
  return "install";
}

export function skillData(program: Command, data: unknown): Record<string, unknown> {
  const base =
    data && typeof data === "object" && !Array.isArray(data)
      ? (data as Record<string, unknown>)
      : Array.isArray(data)
        ? { items: data }
        : { value: data };
  if (program.args[0] === "knowledge") {
    return { resource: "knowledge_base", ...base };
  }
  return base;
}

export function commandOutputIsNdjson(arguments_: string[]): boolean {
  return arguments_.some(
    (argument, index) =>
      argument === "--output=ndjson" ||
      (argument === "--output" && arguments_[index + 1] === "ndjson"),
  );
}

function skillOperationId(): string {
  return `cli-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export type PublicSkillUploadPlan = Readonly<{
  readonly status: "planned";
  readonly operationId: string;
  readonly planned: readonly Readonly<{
    id: string;
    displayPath: string;
    sizeBytes: number;
    modifiedAtMs: number;
    sha256: string;
  }>[];
  readonly ignored: readonly Readonly<{
    displayPath: string;
    reason: string;
  }>[];
}>;

export function publicSkillUploadPlan(
  plan: SkillUploadPlan,
  operationId: string,
): PublicSkillUploadPlan {
  return {
    status: "planned",
    operationId,
    planned: plan.planned.map(
      ({ id, displayPath, sizeBytes, modifiedAtMs, sha256 }) => ({
        id,
        displayPath,
        sizeBytes,
        modifiedAtMs,
        sha256,
      }),
    ),
    ignored: plan.ignored.map(({ displayPath, reason }) => ({
      displayPath,
      reason,
    })),
  };
}

export function skillEvent(
  program: Command,
  event: string,
  data?: Record<string, unknown>,
  error?: SkillEvent["error"],
  operationId = skillOperationId(),
): SkillEvent {
  return {
    schema: "sag.skill.ndjson.v1",
    operation: skillOperation(program),
    event,
    operation_id: operationId,
    timestamp: new Date().toISOString(),
    ...(data ? { data } : {}),
    ...(error ? { error } : {}),
  };
}

export class KnowledgeSkillPresenter {
  readonly #writer: SkillEventWriter;

  constructor(
    readonly program: Command,
    readonly writeStdout: (value: string) => void,
  ) {
    this.#writer = new SkillEventWriter(writeStdout);
  }

  emitShareResult(data: Record<string, unknown>, operationId: string): void {
    if (commandOptions(this.program).output !== "ndjson") {
      this.emit(data);
      return;
    }
    const event =
      data.status === "detached"
        ? "detached"
        : data.status === "failed"
          ? "completed_with_errors"
          : "completed";
    this.#writer.complete(
      skillEvent(this.program, event, data, undefined, operationId),
    );
  }

  emitShareProgress(data: Record<string, unknown>, operationId: string): void {
    if (commandOptions(this.program).output === "ndjson") {
      this.#writer.emit(
        skillEvent(this.program, "accepted", data, undefined, operationId),
      );
    } else if (!commandOptions(this.program).json) {
      this.writeStdout(renderFallbackHuman(data, false));
    }
  }

  emit(data: unknown): void {
    const options = commandOptions(this.program);
    if (options.output === "ndjson") {
      this.#writer.complete(
        skillEvent(this.program, "completed", skillData(this.program, data)),
      );
      return;
    }
    this.writeStdout(
      options.json
        ? renderJson(success(data))
        : renderFallbackHuman(data, options.quiet ?? false),
    );
  }

  writeNdjson(data: unknown): void {
    this.#writer.complete(
      skillEvent(this.program, "completed", skillData(this.program, data)),
    );
  }

  emitUpload(events: readonly SkillAccountUploadEvent[]): void {
    if (commandOptions(this.program).output !== "ndjson") {
      this.emit({ events });
      return;
    }
    const operationId = skillOperationId();
    events.forEach((event, index) => {
      const data = {
        import_id: event.importId,
        ...(event.documentId ? { document_id: event.documentId } : {}),
        ...(event.jobId ? { job_id: event.jobId } : {}),
        ...(event.failure ? { failure: event.failure } : {}),
      };
      const frame = skillEvent(this.program, event.event, data, undefined, operationId);
      if (index === events.length - 1) this.#writer.complete(frame);
      else this.#writer.emit(frame);
    });
  }

  emitUploadProgress(
    event: SkillAccountUploadEvent,
    operationId: string,
    terminal = false,
  ): void {
    if (commandOptions(this.program).output !== "ndjson") return;
    const frame = skillEvent(
      this.program,
      event.event,
      {
        import_id: event.importId,
        ...(event.documentId ? { document_id: event.documentId } : {}),
        ...(event.jobId ? { job_id: event.jobId } : {}),
        ...(event.failure ? { failure: event.failure } : {}),
      },
      undefined,
      operationId,
    );
    if (terminal) this.#writer.complete(frame);
    else this.#writer.emit(frame);
  }

  emitUploadStatus(status: SkillAccountUploadEvent): void {
    if (commandOptions(this.program).output !== "ndjson") {
      this.emitUpload([status]);
      return;
    }
    this.#writer.complete(
      skillEvent(this.program, "completed", {
        import_id: status.importId,
        state: status.event,
        ...(status.documentId ? { document_id: status.documentId } : {}),
        ...(status.jobId ? { job_id: status.jobId } : {}),
        ...(status.failure ? { failure: status.failure } : {}),
      }),
    );
  }

  createUploadOperationId(): string {
    return skillOperationId();
  }

  emitUploadPlan(
    plan: SkillUploadPlan,
    operationId: string,
    outputWhenNotNdjson = false,
  ): PublicSkillUploadPlan {
    const publicPlan = publicSkillUploadPlan(plan, operationId);
    const options = commandOptions(this.program);
    if (options.output === "ndjson") {
      this.#writer.emit(
        skillEvent(
          this.program,
          "planned",
          ndjsonPlan(publicPlan),
          undefined,
          operationId,
        ),
      );
    } else if (outputWhenNotNdjson && !options.json) {
      this.writeStdout(renderFallbackHuman(publicPlan, options.quiet ?? false));
    }
    return publicPlan;
  }

  emitUploadDryRun(plan: SkillUploadPlan, operationId: string): void {
    const publicPlan = publicSkillUploadPlan(plan, operationId);
    if (commandOptions(this.program).output !== "ndjson") {
      this.emit(publicPlan);
      return;
    }
    this.#writer.emit(
      skillEvent(
        this.program,
        "planned",
        ndjsonPlan(publicPlan),
        undefined,
        operationId,
      ),
    );
    this.#writer.complete(
      skillEvent(
        this.program,
        "completed",
        { status: "planned", item_count: publicPlan.planned.length },
        undefined,
        operationId,
      ),
    );
  }

  emitUploadBatchEvent(event: SkillUploadBatchEvent, operationId: string): void {
    if (commandOptions(this.program).output !== "ndjson") return;
    this.#writer.emit(
      skillEvent(
        this.program,
        event.event,
        {
          item_id: event.itemId,
          display_path: event.displayPath,
          ...(event.importId ? { import_id: event.importId } : {}),
          ...(event.documentId ? { document_id: event.documentId } : {}),
          ...(event.jobId ? { job_id: event.jobId } : {}),
        },
        event.error ? ndjsonError(event.error) : undefined,
        operationId,
      ),
    );
  }

  emitUploadBatchResult(
    plan: SkillUploadPlan,
    result: SkillUploadBatchResult,
    operationId: string,
  ): void {
    const publicResult = {
      ...publicSkillUploadPlan(plan, operationId),
      status: result.status,
      ...(result.knowledgeBaseId ? { knowledgeBaseId: result.knowledgeBaseId } : {}),
      ...(result.maximumUploadBytes !== undefined
        ? { maximumUploadBytes: result.maximumUploadBytes }
        : {}),
      items: result.items.map(({ displayPath, ...item }) => ({
        ...item,
        displayPath,
      })),
      ...(result.error ? { error: result.error } : {}),
      ...(result.interrupted ? { interrupted: true as const } : {}),
    };
    if (commandOptions(this.program).output !== "ndjson") {
      this.emit(publicResult);
      return;
    }
    this.#writer.complete(
      skillEvent(
        this.program,
        result.status,
        {
          status: result.status,
          ...(result.knowledgeBaseId
            ? { knowledge_base_id: result.knowledgeBaseId }
            : {}),
          ...(result.maximumUploadBytes !== undefined
            ? { maximum_upload_bytes: result.maximumUploadBytes }
            : {}),
          items: result.items.map((item) => ({
            id: item.id,
            display_path: item.displayPath,
            status: item.status,
            ...(item.importId ? { import_id: item.importId } : {}),
            ...(item.documentId ? { document_id: item.documentId } : {}),
            ...(item.jobId ? { job_id: item.jobId } : {}),
            ...(item.error ? { error: item.error } : {}),
          })),
          ...(result.error ? { batch_error: result.error } : {}),
          ...(result.interrupted ? { interrupted: true } : {}),
        },
        undefined,
        operationId,
      ),
    );
  }

  complete(event: SkillEvent): void {
    this.#writer.complete(event);
  }

  protected emitEvent(event: SkillEvent): void {
    this.#writer.emit(event);
  }
}

function ndjsonPlan(plan: PublicSkillUploadPlan): Record<string, unknown> {
  return {
    planned: plan.planned.map((item) => ({
      id: item.id,
      display_path: item.displayPath,
      size_bytes: item.sizeBytes,
      modified_at_ms: item.modifiedAtMs,
      sha256: item.sha256,
    })),
    ignored: plan.ignored.map((item) => ({
      display_path: item.displayPath,
      reason: item.reason,
    })),
  };
}

function ndjsonError(error: SkillUploadFailure): SkillEvent["error"] {
  return {
    code: error.code,
    message: error.message,
    retryable:
      error.code === "NETWORK_UNREACHABLE" ||
      error.code === "REQUEST_TIMEOUT" ||
      error.code === "RATE_LIMITED",
    ...(error.details ? { details: error.details } : {}),
  };
}
