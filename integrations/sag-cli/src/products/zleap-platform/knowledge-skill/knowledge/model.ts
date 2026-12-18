import type { SkillErrorCode } from "../errors.js";

export interface SkillErrorOptions {
  readonly details?: Record<string, unknown>;
  readonly exitCode: number;
  readonly problemCode?: string;
}

export class SkillError extends Error {
  readonly code: SkillErrorCode;
  readonly details: Record<string, unknown> | undefined;
  readonly exitCode: number;
  readonly problemCode: string | undefined;

  constructor(code: SkillErrorCode, message: string, options: SkillErrorOptions) {
    super(message);
    this.name = "SkillError";
    this.code = code;
    this.details = options.details;
    this.exitCode = options.exitCode;
    this.problemCode = options.problemCode;
  }
}

export type SkillUploadItemFailureCode = SkillErrorCode | "FILE_CHANGED";

export type SkillUploadFailure = Readonly<{
  readonly code: SkillUploadItemFailureCode;
  readonly message: string;
  readonly exitCode: number;
  readonly details?: Record<string, unknown>;
  readonly problemCode?: string;
}>;

export type SkillUploadBatchItemResult = Readonly<{
  readonly id: string;
  readonly displayPath: string;
  readonly status: "completed" | "failed" | "detached" | "not_started";
  readonly importId?: string;
  readonly documentId?: string;
  readonly jobId?: string;
  readonly error?: SkillUploadFailure;
}>;

export type SkillUploadBatchEvent = Readonly<{
  readonly event:
    | "item_accepted"
    | "item_processing"
    | "item_completed"
    | "item_failed"
    | "item_detached";
  readonly itemId: string;
  readonly displayPath: string;
  readonly importId?: string;
  readonly documentId?: string;
  readonly jobId?: string;
  readonly error?: SkillUploadFailure;
}>;

export type SkillUploadBatchResult = Readonly<{
  readonly status: "completed" | "completed_with_errors" | "detached";
  readonly knowledgeBaseId?: string;
  readonly maximumUploadBytes?: number;
  readonly items: readonly SkillUploadBatchItemResult[];
  readonly error?: SkillUploadFailure;
  readonly interrupted?: true;
}>;
