import { SagSdkError, type SdkErrorCode } from "@zleap-ai/sag-sdk";
import { SkillError } from "./knowledge/model.js";
import type { SkillErrorCode } from "./errors.js";
const exits: Record<SdkErrorCode, number> = {
  AUTH_REQUIRED: 20,
  AUTH_EXPIRED: 20,
  CONFIRMATION_REQUIRED: 2,
  DOCUMENT_TITLE_CONFLICT: 50,
  PLATFORM_UNAVAILABLE: 11,
  RATE_LIMITED: 10,
  REQUEST_TIMEOUT: 10,
  REQUEST_CANCELLED: 130,
  STALE_VERSION: 50,
  CONFIG_CONFLICT: 50,
  DOCUMENT_IMPORT_DUPLICATE: 50,
  DOCUMENT_NOT_FOUND: 30,
  DOCUMENT_NOT_READY: 31,
  ENDPOINT_NOT_FOUND: 11,
  FILE_CHANGED: 2,
  FILE_NOT_FOUND: 2,
  FILE_TOO_LARGE: 2,
  CROSS_ORIGIN_SHARE_TRANSFER_UNSUPPORTED: 2,
  INVALID_ARGUMENT: 2,
  INVALID_RESPONSE: 70,
  INTERNAL_ERROR: 70,
  NETWORK_UNREACHABLE: 10,
  PERMISSION_DENIED: 21,
  RESOURCE_NOT_FOUND: 30,
  SERVICE_NOT_READY: 11,
  UNSUPPORTED_FILE_TYPE: 2,
  PROCESSING_FAILED: 31,
  UPLOAD_FAILED: 31,
};
export function toSkillSdkError(error: unknown): SkillError {
  if (error instanceof SkillError) return error;
  if (!(error instanceof SagSdkError))
    return new SkillError("INTERNAL_ERROR", "Unexpected Knowledge operation failure.", {
      exitCode: 70,
    });
  const code: SkillErrorCode =
    error.code === "REQUEST_CANCELLED"
      ? "REQUEST_TIMEOUT"
      : error.code === "RESOURCE_NOT_FOUND"
        ? "DOCUMENT_NOT_FOUND"
        : error.code === "DOCUMENT_NOT_READY"
          ? "PROCESSING_FAILED"
          : error.code === "SERVICE_NOT_READY"
            ? "PLATFORM_UNAVAILABLE"
            : error.code;
  return new SkillError(code, error.message, {
    exitCode:
      error.code === "CONFIRMATION_REQUIRED" &&
      error.problemCode === "knowledge_folder_deletion_impact_changed"
        ? 50
        : exits[error.code],
    ...(error.details ? { details: { ...error.details } } : {}),
    ...(error.problemCode ? { problemCode: error.problemCode } : {}),
  });
}
export async function withSkillSdkErrors<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    throw toSkillSdkError(error);
  }
}
