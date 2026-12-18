import { spawn } from "node:child_process";

import { CliError, exitCodes } from "../cli/errors.js";

export interface ProcessInput {
  command: string;
  args: string[];
  timeoutMs: number;
  env?: NodeJS.ProcessEnv;
  stdin?: "ignore" | "pipe";
}

export interface ProcessResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface ProcessRunner {
  run(input: ProcessInput): Promise<ProcessResult>;
}

export class NodeProcessRunner implements ProcessRunner {
  async run(input: ProcessInput): Promise<ProcessResult> {
    return new Promise((resolve, reject) => {
      const child = spawn(input.command, input.args, {
        shell: false,
        env: input.env ?? process.env,
        stdio: [input.stdin === "pipe" ? "pipe" : "ignore", "pipe", "pipe"],
      });
      const childStdout = child.stdout;
      const childStderr = child.stderr;
      let stdout = "";
      let stderr = "";
      let timedOut = false;
      let forceKill: NodeJS.Timeout | undefined;
      const timeout = setTimeout(() => {
        timedOut = true;
        child.kill("SIGTERM");
        forceKill = setTimeout(() => {
          child.kill("SIGKILL");
        }, 250);
      }, input.timeoutMs);

      childStdout?.setEncoding("utf8");
      childStderr?.setEncoding("utf8");
      childStdout?.on("data", (chunk: string) => {
        stdout += chunk;
      });
      childStderr?.on("data", (chunk: string) => {
        stderr += chunk;
      });
      child.on("error", (cause) => {
        clearTimeout(timeout);
        if (forceKill) clearTimeout(forceKill);
        reject(
          new CliError("DEPENDENCY_MISSING", `Unable to start ${input.command}`, {
            exitCode: exitCodes.dependencyMissing,
            cause,
            hint: `Install ${input.command} and ensure it is available on PATH.`,
          }),
        );
      });
      child.on("close", (exitCode) => {
        clearTimeout(timeout);
        if (forceKill) clearTimeout(forceKill);
        if (timedOut) {
          reject(
            new CliError("DEPENDENCY_MISSING", `${input.command} timed out`, {
              exitCode: exitCodes.dependencyMissing,
              hint: `Check that ${input.command} is responsive and try again.`,
            }),
          );
          return;
        }
        resolve({
          exitCode: exitCode ?? 1,
          stdout,
          stderr,
        });
      });
    });
  }
}
