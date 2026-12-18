import { exitCodes } from "../../../../shared/cli/errors.js";
import type { SkillAccountConfigStore } from "../authentication/account-config.js";
import { normalizeSkillOrigin } from "../authentication/account-config.js";
import { SkillError } from "../knowledge/model.js";
import {
  prepareSkillPackage,
  type SkillPackagePreparationRuntime,
} from "./preparer.js";

export interface SkillAccessPreparationRuntime {
  readonly config: Pick<SkillAccountConfigStore, "getAuthorization" | "saveLinkToken"> &
    Partial<Pick<SkillAccountConfigStore, "consumeWarnings">>;
  readonly package: SkillPackagePreparationRuntime;
}

function filesystemCode(error: unknown): string | undefined {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return typeof code === "string" ? code : undefined;
}

function preparationFailure(
  stage: "package" | "authorization_save" | "authorization_verify",
  message: string,
  cause: unknown,
  state: Readonly<{ bundlePrepared: boolean; authorizationSaved: boolean }>,
): SkillError {
  const code = filesystemCode(cause);
  return new SkillError("SKILL_PREPARE_FAILED", message, {
    exitCode: exitCodes.internalError,
    details: {
      stage,
      bundle_prepared: state.bundlePrepared,
      authorization_saved: state.authorizationSaved,
      ...(code ? { filesystem_code: code } : {}),
    },
  });
}

export async function prepareSkillAccess(
  runtime: SkillAccessPreparationRuntime,
  input: Readonly<{ origin: string; linkToken: string }>,
): Promise<unknown> {
  const origin = normalizeSkillOrigin(input.origin);
  let prepared;
  try {
    prepared = await prepareSkillPackage(runtime.package);
  } catch (error) {
    throw preparationFailure(
      "package",
      "Unable to prepare SAG Knowledge Skill",
      error,
      {
        bundlePrepared: false,
        authorizationSaved: false,
      },
    );
  }

  try {
    await runtime.config.saveLinkToken(origin, input.linkToken);
  } catch (error) {
    throw preparationFailure(
      "authorization_save",
      "SAG Knowledge Skill was prepared, but authorization could not be saved",
      error,
      { bundlePrepared: true, authorizationSaved: false },
    );
  }

  let authorization;
  try {
    authorization = await runtime.config.getAuthorization(origin);
  } catch (error) {
    throw preparationFailure(
      "authorization_verify",
      "SAG Knowledge Skill was prepared, but authorization could not be verified",
      error,
      { bundlePrepared: true, authorizationSaved: true },
    );
  }
  if (
    !authorization ||
    !("kind" in authorization) ||
    authorization.kind !== "open_link" ||
    authorization.token !== input.linkToken
  ) {
    throw preparationFailure(
      "authorization_verify",
      "SAG Knowledge Skill was prepared, but authorization verification failed",
      undefined,
      { bundlePrepared: true, authorizationSaved: true },
    );
  }

  return {
    package: prepared.package,
    version: prepared.version,
    bundle: prepared.bundle,
    auth_state: { saved: true, origin, method: "open_link" },
    next_action: prepared.nextAction,
    warnings: runtime.config.consumeWarnings?.() ?? [],
  };
}
