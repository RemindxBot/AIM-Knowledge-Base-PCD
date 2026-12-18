import { setTimeout as delay } from "node:timers/promises";
import {
  PublishedFileShareClient,
  fileShareReceiptState,
  type FileShareReceipt,
  type FileShareReceiptKind,
} from "@zleap-ai/sag-sdk/enterprise";
import type { KnowledgeSkillRuntime } from "../runtime.js";
import { SkillError } from "../knowledge/model.js";
import { toSkillSdkError } from "../sdk-errors.js";
import { ReportedSkillOutcome } from "../errors.js";

export async function shareClient(
  runtime: KnowledgeSkillRuntime,
  explicitOrigin?: string,
): Promise<PublishedFileShareClient> {
  const origin = await runtime.account.resolveOrigin(explicitOrigin, false);
  const authorization = await runtime.account.config.getAuthorization(origin);
  if (
    !authorization ||
    !("kind" in authorization) ||
    authorization.kind !== "open_link"
  )
    throw new SkillError(
      "AUTH_REQUIRED",
      "Configure an Open Link token for share management or intake; personal account login is not used",
      { exitCode: 20 },
    );
  return new PublishedFileShareClient({ origin, accessToken: authorization.token });
}
export async function withShareSignal<T>(
  operation: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const interrupt = () => controller.abort();
  process.once("SIGINT", interrupt);
  process.once("SIGTERM", interrupt);
  try {
    return await operation(controller.signal);
  } catch (error) {
    if (error instanceof ReportedSkillOutcome) throw error;
    if (controller.signal.aborted)
      throw new SkillError(
        "REQUEST_TIMEOUT",
        "Share operation interrupted; accepted work is not canceled",
        { exitCode: 130 },
      );
    throw toSkillSdkError(error);
  } finally {
    process.removeListener("SIGINT", interrupt);
    process.removeListener("SIGTERM", interrupt);
  }
}
export async function waitShareReceipt(
  client: PublishedFileShareClient,
  kind: FileShareReceiptKind,
  receipt: FileShareReceipt,
  options: { signal: AbortSignal; timeout: number },
): Promise<{ status: string; receipt: FileShareReceipt }> {
  const deadline = Date.now() + options.timeout * 1000;
  let current = receipt;
  while (fileShareReceiptState(current) === "pending") {
    if (options.signal.aborted || Date.now() >= deadline)
      return { status: "detached", receipt: current };
    try {
      await delay(Math.min(1000, Math.max(1, deadline - Date.now())), undefined, {
        signal: options.signal,
      });
      if (Date.now() >= deadline) return { status: "detached", receipt: current };
      const timeout = AbortSignal.timeout(Math.max(1, deadline - Date.now()));
      current = await client.status(
        { kind, receiptId: current.id },
        { signal: AbortSignal.any([options.signal, timeout]) },
      );
    } catch (error) {
      if (options.signal.aborted || Date.now() >= deadline)
        return { status: "detached", receipt: current };
      const failure = toSkillSdkError(error);
      throw new SkillError(failure.code, failure.message, {
        exitCode: failure.exitCode,
        details: {
          receipt_id: current.id,
          kind,
          recovery: "The accepted operation is retained; query this receipt again.",
        },
      });
    }
  }
  return { status: fileShareReceiptState(current), receipt: current };
}
