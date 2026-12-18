import { type SkillErrorCode } from "../errors.js";
import { redact } from "../../../../shared/output/redaction.js";

export interface SkillEvent {
  schema: "sag.skill.ndjson.v1";
  operation: "install" | "prepare" | "auth" | "upload" | "search" | "document";
  event: string;
  operation_id: string;
  timestamp: string;
  data?: Record<string, unknown>;
  error?: {
    code: SkillErrorCode;
    message: string;
    retryable: boolean;
    details?: Record<string, unknown>;
  };
}

const terminalEvents = new Set([
  "completed",
  "failed",
  "detached",
  "completed_with_errors",
]);

export class SkillEventWriter {
  private terminal = false;

  constructor(private readonly write: (value: string) => void) {}

  emit(event: SkillEvent): void {
    if (this.terminal) throw new Error("Cannot emit after terminal event");
    if (terminalEvents.has(event.event)) {
      throw new Error("terminal event must be sent with complete");
    }
    this.write(`${JSON.stringify(redact(event))}\n`);
  }

  complete(event: SkillEvent): void {
    if (!terminalEvents.has(event.event)) {
      throw new Error("A terminal event is required");
    }
    if (this.terminal) throw new Error("Cannot emit a second terminal event");
    this.terminal = true;
    this.write(`${JSON.stringify(redact(event))}\n`);
  }
}
