import type {
  EnterpriseClient,
  EnterpriseKnowledgeBase,
  EnterpriseRecentDocumentQuery,
} from "@zleap-ai/sag-sdk/enterprise";
import { type SkillSdkHost, createSkillSdkClient } from "../sdk-adapter.js";
import { withSkillSdkErrors } from "../sdk-errors.js";
export interface SkillAccountKnowledgeRuntime extends SkillSdkHost {
  readonly createId: () => string;
}
export async function withSkillAccountKnowledgeClient<T>(
  runtime: SkillAccountKnowledgeRuntime,
  origin: string,
  operation: (client: EnterpriseClient) => Promise<T>,
): Promise<T> {
  return withSkillSdkErrors(() => operation(createSkillSdkClient(runtime, origin)));
}
async function remember(
  runtime: SkillAccountKnowledgeRuntime,
  origin: string,
  kb: EnterpriseKnowledgeBase,
) {
  await runtime.config.saveRecentKnowledgeBase(origin, { id: kb.id, name: kb.name });
}
export function listSkillAccountKnowledgeBases(
  runtime: SkillAccountKnowledgeRuntime,
  origin: string,
) {
  return withSkillAccountKnowledgeClient(runtime, origin, (client) =>
    client.listKnowledgeBases(),
  );
}
export async function listSkillAccountDocuments(
  runtime: SkillAccountKnowledgeRuntime,
  origin: string,
  knowledgeBase: string,
) {
  const result = await withSkillAccountKnowledgeClient(runtime, origin, (client) =>
    client.listDocuments({ knowledgeBase }),
  );
  await remember(runtime, origin, result.knowledgeBase);
  return result;
}
export async function listSkillAccountRecentDocuments(
  runtime: SkillAccountKnowledgeRuntime,
  origin: string,
  knowledgeBase: string,
  query: EnterpriseRecentDocumentQuery,
) {
  const result = await withSkillAccountKnowledgeClient(runtime, origin, (client) =>
    client.listRecentDocuments({ knowledgeBase, ...query }),
  );
  await remember(runtime, origin, result.knowledgeBase);
  return result;
}
export async function askSkillAccountKnowledge(
  runtime: SkillAccountKnowledgeRuntime,
  origin: string,
  question: string,
  selector?: string,
) {
  const { knowledgeBase, ...answer } = await withSkillAccountKnowledgeClient(
    runtime,
    origin,
    (client) =>
      client.ask({ question, ...(selector ? { knowledgeBase: selector } : {}) }),
  );
  if (knowledgeBase) await remember(runtime, origin, knowledgeBase);
  return answer;
}
export async function createSkillAccountDocumentPreviewLink(
  runtime: SkillAccountKnowledgeRuntime,
  origin: string,
  input: { knowledgeBase: string; documentId: string; documentVersionId: string },
) {
  const { knowledgeBase, ...result } = await withSkillAccountKnowledgeClient(
    runtime,
    origin,
    (client) => client.createDocumentPreviewLink(input),
  );
  await remember(runtime, origin, knowledgeBase);
  return result;
}
export async function renameSkillAccountDocument(
  runtime: SkillAccountKnowledgeRuntime,
  origin: string,
  input: {
    knowledgeBase: string;
    documentId: string;
    expectedVersion: number;
    title: string;
  },
) {
  const { knowledgeBase, ...result } = await withSkillAccountKnowledgeClient(
    runtime,
    origin,
    (client) => client.renameDocument({ ...input, idempotencyKey: runtime.createId() }),
  );
  await remember(runtime, origin, knowledgeBase);
  return result;
}
export async function deleteSkillAccountDocument(
  runtime: SkillAccountKnowledgeRuntime,
  origin: string,
  input: { knowledgeBase: string; documentId: string; expectedVersion: number },
) {
  const { knowledgeBase, ...result } = await withSkillAccountKnowledgeClient(
    runtime,
    origin,
    (client) => client.deleteDocument({ ...input, idempotencyKey: runtime.createId() }),
  );
  await remember(runtime, origin, knowledgeBase);
  return result;
}
