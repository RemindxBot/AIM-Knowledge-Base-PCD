import type { DocumentStatusTotals } from "@zleap-ai/sag-sdk/personal";
import type {
  SagDocument,
  SagMcpDescriptor,
  SagReady,
  SagRoot,
  SagSource,
  SagUser,
} from "../knowledge/schemas.js";
import { toCliError } from "../../../shared/cli/errors.js";

export interface DoctorClient {
  root(): Promise<SagRoot>;
  ready(): Promise<SagReady>;
  me(): Promise<SagUser>;
  listSources(): Promise<SagSource[]>;
  listDocuments(sourceId: string): Promise<SagDocument[]>;
  mcpDescriptor(): Promise<SagMcpDescriptor>;
}

export type CheckStatus = "pass" | "warn" | "fail";

export interface DoctorCheck {
  name:
    | "service"
    | "readiness"
    | "authentication"
    | "sources"
    | "documents"
    | "mcp"
    | "docker"
    | "sagContainer"
    | "mcpEntrypoint"
    | "mcpProtocol"
    | "mcpTools"
    | "mcpKnowledge";
  status: CheckStatus;
  code: string;
  detail: string;
  hint?: string;
}

export interface DoctorReport {
  status: CheckStatus;
  url: string;
  profileName?: string;
  sagVersion?: string;
  checks: DoctorCheck[];
  summary: {
    sources: number;
    documents: number;
    documentStatuses: DocumentStatusTotals;
    mcpTools: number;
  };
}

function emptyDocumentStatuses(): DocumentStatusTotals {
  return {
    pending: 0,
    loading: 0,
    extracting: 0,
    paused: 0,
    ready: 0,
    failed: 0,
  };
}

function errorCheck(
  name: DoctorCheck["name"],
  error: unknown,
  fallbackHint?: string,
): DoctorCheck {
  const cliError = toCliError(error);
  const hint = cliError.hint ?? fallbackHint;
  return {
    name,
    status: "fail",
    code: cliError.code,
    detail: cliError.message,
    ...(hint ? { hint } : {}),
  };
}

function skippedCheck(name: DoctorCheck["name"], reason: string): DoctorCheck {
  return {
    name,
    status: "warn",
    code: "CHECK_SKIPPED",
    detail: reason,
  };
}

function overallStatus(checks: DoctorCheck[]): CheckStatus {
  if (checks.some((check) => check.status === "fail")) {
    return "fail";
  }
  if (checks.some((check) => check.status === "warn")) {
    return "warn";
  }
  return "pass";
}

function sagVersionCheck(name: string, version: string): DoctorCheck {
  const match = /^(\d+)\.(\d+)(?:\.|$)/u.exec(version);
  if (!match) {
    return {
      name: "service",
      status: "warn",
      code: "SAG_VERSION_UNVERIFIED",
      detail: `${name} ${version}`,
      hint: "This SAG version could not be checked against >=1.4.0 <2.0.0.",
    };
  }
  const major = Number(match[1]);
  const minor = Number(match[2]);
  if (major !== 1 || minor < 4) {
    return {
      name: "service",
      status: "fail",
      code: "SAG_VERSION_INCOMPATIBLE",
      detail: `${name} ${version} is outside the supported range >=1.4.0 <2.0.0`,
      hint: "Use a compatible SAG version or upgrade SAG CLI.",
    };
  }
  return {
    name: "service",
    status: "pass",
    code: "SAG_REACHABLE",
    detail: `${name} ${version}`,
  };
}

function documentDetail(total: number, statuses: DocumentStatusTotals): string {
  const displayOrder = [
    "ready",
    "pending",
    "loading",
    "extracting",
    "paused",
    "failed",
  ] as const;
  const parts = displayOrder
    .filter((status) => statuses[status] > 0)
    .map((status) => `${statuses[status]} ${status}`);
  return `${total} ${total === 1 ? "document" : "documents"}${
    parts.length ? `: ${parts.join(", ")}` : ""
  }`;
}

export async function runDoctor(
  client: DoctorClient,
  input: { url: string; profileName?: string },
  localMcpChecks?: () => Promise<DoctorCheck[]>,
): Promise<DoctorReport> {
  const checks: DoctorCheck[] = [];
  let sagVersion: string | undefined;
  let authenticated = false;
  let sources: SagSource[] | undefined;
  const documentStatuses = emptyDocumentStatuses();
  let documentCount = 0;
  let mcpTools = 0;

  try {
    const root = await client.root();
    sagVersion = root.version;
    checks.push(sagVersionCheck(root.name, root.version));
  } catch (error) {
    checks.push(errorCheck("service", error));
  }

  try {
    const ready = await client.ready();
    if (!ready.db || ready.status !== "ready") {
      checks.push({
        name: "readiness",
        status: "fail",
        code: "SERVICE_NOT_READY",
        detail: "SAG database is not ready",
        hint: "Check SAG API and database logs.",
      });
    } else {
      checks.push({
        name: "readiness",
        status: "pass",
        code: "SAG_READY",
        detail: "Database is ready",
      });
    }
  } catch (error) {
    checks.push(errorCheck("readiness", error));
  }

  try {
    const user = await client.me();
    authenticated = true;
    checks.push({
      name: "authentication",
      status: "pass",
      code: "AUTH_VALID",
      detail: `${user.name} <${user.email}>`,
    });
  } catch (error) {
    checks.push(
      errorCheck("authentication", error, "Run `sag auth login` or set SAG_TOKEN."),
    );
  }

  if (!authenticated) {
    const reason = "Skipped because authentication failed";
    checks.push(skippedCheck("sources", reason));
    checks.push(skippedCheck("documents", reason));
    checks.push(skippedCheck("mcp", reason));
  } else {
    try {
      sources = await client.listSources();
      checks.push({
        name: "sources",
        status: sources.length ? "pass" : "warn",
        code: sources.length ? "SOURCES_AVAILABLE" : "NO_SOURCES",
        detail: `${sources.length} ${sources.length === 1 ? "source" : "sources"}`,
        ...(!sources.length
          ? { hint: "Create and populate a knowledge source in SAG." }
          : {}),
      });
    } catch (error) {
      checks.push(errorCheck("sources", error));
    }

    if (!sources) {
      checks.push(
        skippedCheck("documents", "Skipped because sources could not be listed"),
      );
    } else {
      try {
        const documents = (
          await Promise.all(sources.map((source) => client.listDocuments(source.id)))
        ).flat();
        documentCount = documents.length;
        for (const document of documents) {
          documentStatuses[document.status] =
            (documentStatuses[document.status] ?? 0) + 1;
        }
        const hasUnready =
          documentStatuses.pending +
            documentStatuses.loading +
            documentStatuses.extracting +
            documentStatuses.paused +
            documentStatuses.failed >
          0;
        checks.push({
          name: "documents",
          status: hasUnready || !documents.length ? "warn" : "pass",
          code: !documents.length
            ? "NO_DOCUMENTS"
            : hasUnready
              ? "DOCUMENTS_PROCESSING"
              : "DOCUMENTS_READY",
          detail: documentDetail(documentCount, documentStatuses),
          ...(hasUnready
            ? {
                hint: `Run \`sag document status --source ${sources[0]?.id ?? "<source-id>"}\` for details.`,
              }
            : {}),
        });
      } catch (error) {
        checks.push(errorCheck("documents", error));
      }
    }

    try {
      const descriptor = await client.mcpDescriptor();
      mcpTools = descriptor.tools.length;
      checks.push({
        name: "mcp",
        status: "pass",
        code: "MCP_DESCRIPTOR_READY",
        detail: `${mcpTools} tools via ${descriptor.http.transport}`,
      });
    } catch (error) {
      checks.push(errorCheck("mcp", error));
    }
  }

  if (localMcpChecks) {
    try {
      checks.push(...(await localMcpChecks()));
    } catch (error) {
      checks.push(errorCheck("docker", error));
    }
  }

  return {
    status: overallStatus(checks),
    url: input.url,
    ...(input.profileName ? { profileName: input.profileName } : {}),
    ...(sagVersion ? { sagVersion } : {}),
    checks,
    summary: {
      sources: sources?.length ?? 0,
      documents: documentCount,
      documentStatuses,
      mcpTools,
    },
  };
}
