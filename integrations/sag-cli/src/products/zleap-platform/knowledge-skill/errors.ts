import type { CliErrorCode } from "../../../shared/cli/errors.js";

export type SkillErrorCode =
  | "CROSS_ORIGIN_SHARE_TRANSFER_UNSUPPORTED"
  | "INVALID_ARGUMENT"
  | "CONFIRMATION_REQUIRED"
  | "AUTH_REQUIRED"
  | "AUTH_EXPIRED"
  | "PERMISSION_DENIED"
  | "FILE_NOT_FOUND"
  | "FILE_TOO_LARGE"
  | "FILE_CHANGED"
  | "UNSUPPORTED_FILE_TYPE"
  | "DOCUMENT_IMPORT_DUPLICATE"
  | "DOCUMENT_TITLE_CONFLICT"
  | "ENDPOINT_NOT_FOUND"
  | "DOCUMENT_NOT_FOUND"
  | "STALE_VERSION"
  | "REQUEST_TIMEOUT"
  | "NETWORK_UNREACHABLE"
  | "RATE_LIMITED"
  | "UPLOAD_FAILED"
  | "PROCESSING_FAILED"
  | "INSTALL_TICKET_EXPIRED"
  | "INSTALL_TARGET_CONFLICT"
  | "SKILL_PREPARE_FAILED"
  | "CLIENT_UPDATE_REQUIRED"
  | "PLATFORM_UNAVAILABLE"
  | "PLATFORM_UPDATE_REQUIRED"
  | "MCP_FAILED"
  | "HOST_NOT_FOUND"
  | "HOST_CONFIG_FAILED"
  | "CONFIG_CONFLICT"
  | "DEPENDENCY_MISSING"
  | "INVALID_RESPONSE"
  | "INTERNAL_ERROR";

export class ReportedSkillOutcome extends Error {
  constructor(readonly exitCode: number) {
    super("Skill operation output was already reported");
  }
}

export function toSkillErrorCode(code: CliErrorCode): SkillErrorCode {
  switch (code) {
    case "AUTH_REQUIRED":
    case "PERMISSION_DENIED":
    case "NETWORK_UNREACHABLE":
    case "INVALID_ARGUMENT":
    case "MCP_FAILED":
    case "HOST_NOT_FOUND":
    case "HOST_CONFIG_FAILED":
    case "CONFIG_CONFLICT":
    case "DEPENDENCY_MISSING":
    case "INVALID_RESPONSE":
    case "INTERNAL_ERROR":
      return code;
    case "EXTERNAL_DEPENDENCY_MISSING":
      return "DEPENDENCY_MISSING";
    case "SERVICE_NOT_READY":
      return "PLATFORM_UNAVAILABLE";
    case "RESOURCE_NOT_FOUND":
      return "DOCUMENT_NOT_FOUND";
    case "DOCUMENT_NOT_READY":
      return "PROCESSING_FAILED";
    default:
      return "INTERNAL_ERROR";
  }
}
