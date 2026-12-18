import { SagSdkError } from "@zleap-ai/sag-sdk";
import {
  createEnterpriseClient,
  type AccountSessionStore,
  type EnterpriseClient,
  type EnterpriseClientOptions,
} from "@zleap-ai/sag-sdk/enterprise";
import { CliError } from "../../../shared/cli/errors.js";
import { SkillError } from "./knowledge/model.js";
import {
  normalizeSkillOrigin,
  type SkillAccountConfigStore,
} from "./authentication/account-config.js";
export interface SkillSdkHost {
  readonly config: SkillAccountConfigStore;
  readonly createClient?: (options: EnterpriseClientOptions) => EnterpriseClient;
}
async function hostOperation<T>(operation: () => T | Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (
      (error instanceof SkillError || error instanceof CliError) &&
      (error.code === "AUTH_REQUIRED" ||
        error.code === "CONFIG_CONFLICT" ||
        error.code === "INVALID_ARGUMENT")
    ) {
      throw new SagSdkError(error.code, error.message, {
        ...(error instanceof SkillError && error.details
          ? { details: error.details }
          : {}),
        ...(error instanceof SkillError && error.problemCode
          ? { problemCode: error.problemCode }
          : {}),
      });
    }
    throw error;
  }
}
function sdkStore(store: AccountSessionStore): AccountSessionStore {
  return {
    read: (origin) => hostOperation(() => store.read(origin)),
    save: (origin, account) => hostOperation(() => store.save(origin, account)),
    remove: (origin) => hostOperation(() => store.remove(origin)),
    exclusive: (origin, operation) =>
      hostOperation(() => store.exclusive(origin, operation)),
  };
}
export function createSkillSdkClient(
  host: SkillSdkHost,
  origin: string | (() => Promise<string>),
  login = false,
): EnterpriseClient {
  return (host.createClient ?? createEnterpriseClient)({
    connection: () =>
      hostOperation(async () => {
        const fixedOrigin = normalizeSkillOrigin(
          typeof origin === "string" ? origin : await origin(),
        );
        const authorization = login
          ? null
          : await host.config.getAuthorization(fixedOrigin);
        return {
          origin: fixedOrigin,
          authorization:
            authorization && "kind" in authorization
              ? { kind: "token", token: authorization.token }
              : {
                  kind: "account",
                  store: sdkStore(
                    host.config.asAccountSessionStore({ selectOriginOnSave: login }),
                  ),
                },
        };
      }),
  });
}
