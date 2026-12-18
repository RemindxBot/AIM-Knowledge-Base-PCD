import { type SkillSdkHost, createSkillSdkClient } from "../sdk-adapter.js";
import { withSkillSdkErrors } from "../sdk-errors.js";
import { normalizeSkillOrigin } from "./account-config.js";
export interface SkillAccountAuthRuntime extends SkillSdkHost {
  readonly openBrowser: (url: string) => Promise<void>;
}
export async function authorizeSkillAccount(
  runtime: SkillAccountAuthRuntime,
  origin: string,
) {
  const normalizedOrigin = normalizeSkillOrigin(origin);
  return withSkillSdkErrors(async () => {
    const client = createSkillSdkClient(runtime, normalizedOrigin, true);
    const attempt = await client.beginLogin();
    await runtime.openBrowser(attempt.verificationUrl);
    const account = await client.waitForLogin(attempt);
    return {
      origin: normalizedOrigin,
      authorized: true as const,
      method: "browser" as const,
      browserOpened: true,
      user: account.user,
    };
  });
}
export async function logoutSkillAccount(
  runtime: SkillAccountAuthRuntime,
  origin: string,
): Promise<boolean> {
  const normalizedOrigin = normalizeSkillOrigin(origin);
  const authorization = await runtime.config.getAuthorization(normalizedOrigin);
  if (!authorization) return false;
  if ("kind" in authorization) {
    await runtime.config.removeAccount(normalizedOrigin);
    return true;
  }
  return withSkillSdkErrors(() =>
    createSkillSdkClient(runtime, normalizedOrigin).logout(),
  );
}
