import { SagSdkError } from "@zleap-ai/sag-sdk";
import type {
  UploadOptions,
  UploadPlanSummary,
  UploadResult,
} from "@zleap-ai/sag-sdk/enterprise";
import { createSkillSdkClient } from "../sdk-adapter.js";
import { toSkillSdkError } from "../sdk-errors.js";
import {
  withSkillAccountKnowledgeClient,
  type SkillAccountKnowledgeRuntime,
} from "../knowledge/account-knowledge.js";
import {
  SkillError,
  type SkillUploadBatchEvent,
  type SkillUploadBatchResult,
} from "../knowledge/model.js";
import { ReportedSkillOutcome } from "../errors.js";
import type { KnowledgeSkillPresenter } from "../ndjson/presenter.js";
export type SkillAccountUploadRuntime = SkillAccountKnowledgeRuntime;
export type SkillAccountUploadEvent = Readonly<{
  event: "accepted" | "processing" | "completed" | "failed" | "detached";
  importId: string;
  documentId?: string;
  jobId?: string;
  failure?: string;
}>;
export async function inspectSkillAccountUpload(
  runtime: SkillAccountKnowledgeRuntime,
  origin: string,
  importId: string,
  knowledgeBase: string,
): Promise<SkillAccountUploadEvent> {
  const current = await withSkillAccountKnowledgeClient(runtime, origin, (client) =>
    client.getImportStatus({ knowledgeBase, importId }),
  );
  return {
    event: current.searchable
      ? "completed"
      : current.state === "failed"
        ? "failed"
        : "processing",
    importId,
    ...(current.failure ? { failure: current.failure } : {}),
  };
}
function failure(error: unknown) {
  const mapped = toSkillSdkError(error);
  return {
    code: mapped.code,
    message: mapped.message,
    exitCode: mapped.exitCode,
    ...(mapped.details ? { details: mapped.details } : {}),
    ...(mapped.problemCode ? { problemCode: mapped.problemCode } : {}),
  };
}
function batchResult(result: UploadResult): SkillUploadBatchResult {
  return {
    status: result.status === "planned" ? "completed" : result.status,
    items: result.items.map(({ error, ...item }) => ({
      ...item,
      ...(error ? { error: failure(error) } : {}),
    })),
    ...(result.knowledgeBase ? { knowledgeBaseId: result.knowledgeBase.id } : {}),
    ...(result.maximumUploadBytes === undefined
      ? {}
      : { maximumUploadBytes: result.maximumUploadBytes }),
    ...(result.operationError ? { error: failure(result.operationError) } : {}),
    ...(result.interrupted ? { interrupted: true } : {}),
  };
}
/** Host-only adapter: the SDK owns planning, admission and waiting. */
export async function uploadSkillAccountPaths(
  runtime: SkillAccountUploadRuntime,
  resolveOrigin: () => Promise<string>,
  options: UploadOptions,
  presenter: KnowledgeSkillPresenter,
): Promise<void> {
  const operationId = presenter.createUploadOperationId();
  const controller = new AbortController();
  const interrupt = () => controller.abort();
  process.once("SIGINT", interrupt);
  let plan: UploadPlanSummary | undefined;
  let legacy = false;
  const events: SkillAccountUploadEvent[] = [];
  // Retain received presentation metadata for later item error frames.
  const receipts = new Map<
    string,
    Pick<SkillAccountUploadEvent, "importId" | "documentId" | "jobId">
  >();
  const itemEvent = (event: SkillUploadBatchEvent) =>
    presenter.emitUploadBatchEvent(event, operationId);
  try {
    const result = await createSkillSdkClient(runtime, resolveOrigin).upload({
      ...options,
      signal: controller.signal,
      onProgress: (event) => {
        if (event.phase === "planned") {
          plan = event.plan;
          legacy =
            options.paths.length === 1 &&
            plan.planned.length === 1 &&
            !plan.containsDirectoryInput &&
            !options.dryRun &&
            options.idempotencyKey === undefined;
          if (!legacy && !options.dryRun)
            presenter.emitUploadPlan(
              plan,
              operationId,
              (plan.containsDirectoryInput || plan.planned.length > 1) &&
                !options.confirmed,
            );
          return;
        }
        if (!("itemId" in event)) return;
        const { phase, itemId, ...receipt } = event;
        receipts.set(itemId, receipt);
        if (legacy) {
          const value = { event: phase, ...receipt };
          events.push(value);
          if (phase === "accepted" || phase === "processing")
            presenter.emitUploadProgress(value, operationId);
        } else
          itemEvent({
            event: `item_${phase}`,
            itemId,
            displayPath:
              plan?.planned.find((item) => item.id === itemId)?.displayPath ?? "",
            ...receipt,
          });
      },
      onError: (event) => {
        if (event.scope === "item" && event.itemId && !legacy)
          itemEvent({
            event: "item_failed",
            itemId: event.itemId,
            displayPath:
              plan?.planned.find((item) => item.id === event.itemId)?.displayPath ?? "",
            ...receipts.get(event.itemId),
            error: failure(event.error),
          });
      },
    });
    if (result.status === "planned") {
      presenter.emitUploadDryRun(result.plan, operationId);
      return;
    }
    if (legacy) {
      const error =
        result.operationError ?? result.items.find((item) => item.error)?.error;
      if (error && !result.interrupted) {
        const mapped = toSkillSdkError(error);
        const item = result.items[0];
        throw new SkillError(mapped.code, mapped.message, {
          exitCode: mapped.exitCode,
          ...(mapped.problemCode ? { problemCode: mapped.problemCode } : {}),
          details: {
            ...mapped.details,
            ...(item?.importId ? { import_id: item.importId } : {}),
            ...(item?.documentId ? { document_id: item.documentId } : {}),
            ...(item?.jobId ? { job_id: item.jobId } : {}),
          },
        });
      }
      const terminal = events.at(-1);
      if (result.interrupted && !terminal) {
        presenter.emitUploadBatchResult(result.plan, batchResult(result), operationId);
      } else if (
        terminal &&
        (terminal.event === "completed" || terminal.event === "detached")
      )
        presenter.emitUploadProgress(terminal, operationId, true);
      if (
        !(result.interrupted && !terminal) &&
        presenter.program.opts<{ output?: string }>().output !== "ndjson"
      )
        presenter.emitUpload(events);
    } else
      presenter.emitUploadBatchResult(result.plan, batchResult(result), operationId);
    if (result.interrupted) throw new ReportedSkillOutcome(130);
    if (!legacy && result.status === "completed_with_errors")
      throw new ReportedSkillOutcome(1);
  } catch (error) {
    if (error instanceof ReportedSkillOutcome) throw error;
    const mapped = toSkillSdkError(error);
    const partial =
      error instanceof SagSdkError
        ? (error.partialResult as UploadResult | undefined)
        : undefined;
    if (partial?.interrupted) {
      presenter.emitUploadBatchResult(partial.plan, batchResult(partial), operationId);
      throw new ReportedSkillOutcome(130);
    }
    throw new SkillError(mapped.code, mapped.message, {
      exitCode: mapped.exitCode,
      ...(mapped.problemCode ? { problemCode: mapped.problemCode } : {}),
      details: {
        ...mapped.details,
        operation_id: operationId,
        ...(partial ? { items: batchResult(partial).items } : {}),
        ...(mapped.code === "CONFIRMATION_REQUIRED" && plan
          ? {
              plan: {
                status: "planned",
                operationId,
                planned: plan.planned,
                ignored: plan.ignored,
              },
            }
          : {}),
      },
    });
  } finally {
    process.removeListener("SIGINT", interrupt);
  }
}
