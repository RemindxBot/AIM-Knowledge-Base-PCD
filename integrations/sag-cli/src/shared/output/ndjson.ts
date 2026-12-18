import { randomUUID } from "node:crypto";
import type { CliErrorCode } from "../cli/errors.js";
import type { ResultEnvelope } from "../cli/result.js";
import { redact } from "./redaction.js";

// Keep the existing wire format for scripts using --output ndjson.
function operation([command, subcommand]: readonly string[]) {
  if (command === "auth" || command === "search") return command;
  if (command === "document") return subcommand === "upload" ? "upload" : "document";
  return "install";
}

function eventData(data: unknown) {
  if (Array.isArray(data)) return { items: data };
  return data && typeof data === "object" ? data : { value: data };
}

const legacyCodes: Partial<Record<CliErrorCode, string>> = {
  EXTERNAL_DEPENDENCY_MISSING: "DEPENDENCY_MISSING",
  SERVICE_NOT_READY: "PLATFORM_UNAVAILABLE",
  RESOURCE_NOT_FOUND: "DOCUMENT_NOT_FOUND",
  DOCUMENT_NOT_READY: "PROCESSING_FAILED",
};

export function renderNdjson(args: readonly string[], result: ResultEnvelope<unknown>): string {
  const event = {
    schema: "sag.skill.ndjson.v1",
    operation: operation(args),
    operation_id: "cli-" + randomUUID(),
    timestamp: new Date().toISOString(),
    ...(result.ok
      ? { event: "completed", data: eventData(result.data) }
      : {
          event: "failed",
          error: {
            code: legacyCodes[result.error.code] ?? result.error.code,
            message: result.error.message,
            retryable: ["NETWORK_UNREACHABLE", "REQUEST_TIMEOUT"].includes(result.error.code),
          },
        }),
  };
  return JSON.stringify(redact(event)) + "\n";
}
