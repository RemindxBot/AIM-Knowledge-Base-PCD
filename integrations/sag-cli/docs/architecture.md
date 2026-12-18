# SAG CLI architecture

English | [简体中文](architecture.zh-CN.md)

## Component and runtime boundaries

The SAG repository contains the local CLI under `integrations/sag-cli`. The starting point was the source map in the official `@zleap-ai/sag-cli@0.11.0` archive. It contained 92 TypeScript files. Four modules were reconstructed to restore runtime exports. The component adds local commands and tests and depends on the published `@zleap-ai/sag-sdk@0.3.0`. The SDK's [API reference](sdk/README.en.md) is included for callers.

| Source in the checkout | Responsibility |
| --- | --- |
| `src/app/full-cli/main.ts` | Full CLI entry. Commander registers personal and enterprise commands on the same program. The build outputs `dist/cli.js` |
| `src/products/sag-personal/` | Profiles, sessions, diagnostics, knowledge operations, local Docker stdio MCP and Agent connections |
| `src/products/zleap-platform/` | Enterprise MCP, account and Open Link access, Knowledge Skill installation and operations |
| `src/shared/` | Credential-store adapters, process execution, MCP transport, output and redaction |

The installed package contains the compiled command and its resources. The separate `sag-knowledge.cjs` runtime is supplied by the verified upstream archive. Its [manifest](../skill/manifest.json) records the original package version, runtime digest and supported commands. Its scope covers Knowledge and file operations. Use the full CLI for personal queries, Agent integration and Skill installation.

## Personal CLI request flow

1. Resolve explicit `--url` or `--profile`, then `SAG_URL`, `SAG_PROFILE` and the current profile. An explicit URL and profile must agree. Without an explicit connection, current profile or static token, discover the local SAG endpoint.
2. A profile selected with `--profile` or `SAG_PROFILE` rejects a conflicting `SAG_TOKEN`. Avoid combining `SAG_URL` with `SAG_PROFILE`. Without an explicit profile, the existing static token path remains available. New profiles get unique keychain entries, including after removal and recreation. Existing profiles retain their saved reference. Use a separate private file per account for file-based device sessions.
3. The `SagClient` adapter calls the SDK and maps domain failures to CLI errors. The local HTTP adapter provides specific additional routes for capabilities, chunks and images. Preserve the selected endpoint, API prefix and authorization scope.
4. `search` returns sections and image hits. An `evidence_ref` encodes a source ID and a chunk ID. A cross-component test compares the encoding with the sibling `dsh-kg` plugin. Use `read-chunk --evidence-ref` to recover context, and verify both IDs before citing. Use `read-image` only with an authorized destination that does not already exist.
5. For `--json`, inspect the exit code, `schema` and `ok` together. The personal response schema is `sag.cli.v1`. It is versioned independently of the package. See the [personal Agent guide](sag-personal-agent.zh-CN.md) for annotated examples.

Local discovery considers `SAG_DESKTOP_PORT`, `SAG_DESKTOP_API_PORT`, `SAG_DSH_PUBLIC_URL` and the SAG export `dsh-connection.json` in order. If none are present, use `http://127.0.0.1:8000`. `SAG_DSH_CONNECTION_FILE` can specify the export path. The CLI uses only the loopback `apiUrl` from the export and ignores the connector token. Invalid settings or failed connections stop discovery without scanning ports or trying another instance.

For a discovered or directly selected standard loopback origin, anonymous requests verify the SAG name at `/` and the login mode at `/api/v1/auth/status`. Local name login uses `/api/v1` and checks the user ID at `/api/v1/auth/me` before a write. Password accounts use client-v1 device authorization and `/client/v1/api`. Personal sessions are scoped by endpoint and API. Version strings, documentation links and registration flags do not determine compatibility. The journal `local-operations.json` separates operations by endpoint, optional profile and SAG user ID. Follow-up commands retain the original profile or loopback origin.

Keep the original operation key when checking an uncertain result. Acceptance of a submission, completion of a job and availability of published knowledge are separate states. Verify the target and authorization before writing. A successful read never implies delete permission.

## Exit codes

| Code | Meaning                           |
| ---: | --------------------------------- |
|    0 | Success                           |
|    1 | Completed with errors             |
|    2 | Invalid arguments                 |
|   10 | Network unreachable               |
|   11 | SAG not ready                     |
|   20 | Authentication required           |
|   21 | Permission denied                 |
|   30 | Resource not found                |
|   31 | Document not ready                |
|   40 | MCP failure                       |
|   41 | Agent host missing                |
|   42 | Agent configuration failure       |
|   50 | Configuration conflict            |
|   60 | External dependency missing       |
|   70 | Internal or incompatible response |
|  130 | Interrupted                       |

## Local Agent connection

The CLI discovers the local SAG API container and reuses its existing stdio
MCP entry point through `docker exec -i`. A Docker stdio provider produces a
transport-neutral connection specification. Codex and Claude Code adapters
apply that specification through their official MCP commands.

The shared MCP client negotiates the protocol automatically. The personal verifier uses the local SAG tool contract. The enterprise verifier inspects Streamable HTTP connections and the server’s advertised tools. The CLI keeps configuration conflicts, status, disconnect and rollback separate from transport negotiation.

## Enterprise MCP connections

Enterprise MCP is a separate path alongside personal Profiles, JWTs, and Docker stdio integration. `sag mcp connect` reads standard `mcpServers` JSON generated by the platform, converts its Streamable HTTP URL and headers into a typed connection, and runs `initialize` plus `tools/list` before saving it. The connection keeps the server name from the JSON and adds no development, staging, or production label.

Connection definitions are stored in `mcp-connections.yaml`. Agent and Skill fingerprints are stored in `mcp-managed-state.yaml`. Header credentials use the operating-system credential store when available and fall back to the permission-restricted `mcp-credentials.json`. These enterprise files are separate from personal configuration.

Codex, Claude Code, and WorkBuddy adapters only apply a verified URL and headers to their hosts. The enterprise MCP service owns conflict detection, replacement, status, rollback, and removal. `--dry-run` computes the plan without changing connections, credentials, or Agent configuration.

## SAG Knowledge account authorization

`sag skill auth login --origin <origin>` starts an S256 PKCE browser flow for
one SAG account and Origin. The CLI accepts complete HTTP and HTTPS Origins,
opens only the verification URL returned by that Origin, and polls until the
user allows, denies, or lets the request expire. `--yes` applies only to local
Skill file changes and never approves the browser request.

Browser authorization is a full-CLI capability. The bundled
`sag-knowledge.cjs` runtime does not register `skill auth login` and contains no
operating-system browser opener. An Agent using the Bundle must use an Open Link
token supplied by the platform. Missing or expired authorization instructs the
user to obtain a new Open Link installation command or contact the Link
administrator. It never launches a browser.

All installed Agents share `~/.sag/config.json`. It can hold one current account
session for each Origin, rotating access and refresh credentials, and the most
recent Knowledge Base recorded after a successful document list, one-base recent
query, scoped question, rename, or delete. Upload does not update this field, and
the recorded Knowledge Base is not used to select a write target automatically.
Authorization has no Agent, device, Publication, capability, or Knowledge Base
scope. Writes replace the file atomically and preserve unrelated SAG
configuration fields. Logout removes only the selected Origin's account session.

Before a protected request, the runtime checks the stored access expiry. If it
has expired and the refresh credential is still valid, the runtime refreshes
once, persists the rotated pair, and then sends the requested operation. It does
not retry an operation in response to a remote authentication failure.
Credentials are never included in NDJSON, logs, errors, or installed Skill files.

## SAG Knowledge operations and packaging

The Skill client uses platform-owned Knowledge HTTP routes for Knowledge Base
and document lists, one-base recent-document queries, explicit 30-minute preview
links for one published document version, global or scoped questions, document
upload and import status, rename, and recoverable delete.
It accepts either a browser-authorized account session or an Open Link token. A
token is bound to the Open Link's live Knowledge Base scope, tool set,
lifecycle, and key rotation. It is not an account session. A global question
omits a Knowledge Base identifier so SAG keeps ownership of retrieval and
answer generation. Recent queries always resolve one exact Knowledge Base and
delegate the rolling window, activity filter, total count, ordering, bounded
results, and canonical document links to the platform. The CLI relays SAG's
answer, citations, completeness, optional platform citation links, and validated
HTTP/HTTPS preview links, including private hosts and a Web origin that differs
from the API origin. It returns preview links only when explicitly requested
and never opens or renews them automatically.

Ordinary Knowledge HTTP requests retain a 15-second client deadline. Questions
use a separate 60-second deadline because retrieval and answer generation may
outlive directory requests. A client deadline is reported as the retryable
`REQUEST_TIMEOUT` error. Transport failures before a usable HTTP response remain
`NETWORK_UNREACHABLE`.

Writes resolve an exact Knowledge Base ID, alias, or unique name. Recent
Knowledge Base state never silently chooses a write target. `upload <path...>`
accepts one or more regular files plus supported documents from the first level
of each directory. A single regular file keeps the compatible no-confirmation
flow. Multiple files and every directory input require a dry-run plan and
explicit confirmation. Every file uses the lower of the platform limit and
25 MiB. Batch NDJSON adds planned and per-item events while retaining one
terminal event. Rename and delete use idempotency and version preconditions.

Duplicate upload detection remains server-owned. A
`document_import_duplicate` response is exposed as structured NDJSON and never
overwritten silently. After explicit user approval, the Agent may repeat the
upload with the conflict's `existing_document_id`. The platform validates that
ID and creates a new version under the existing document. An active import that
cannot be overwritten remains a terminal conflict.

The npm archive includes `dist/sag-knowledge.zip` with exactly nine files under `sag-knowledge/`. These are `SKILL.md`, `manifest.json`, six reference files and `scripts/sag-knowledge.cjs`. The ZIP contains no user-specific authorization. Its digest covers the ZIP bytes, while `bundleDigest` in the manifest covers the runtime script.

The full CLI's `skill prepare` verifies and updates the ZIP at `~/.sag/skill-packages/sag-knowledge/sag-knowledge.zip` and saves and checks the Open Link authorization locally. Agent installation and platform connectivity require separate verification. Keep the Open Link credential out of command examples, reports and logs. The Knowledge runtime cannot initiate a browser authorization flow.

Folder commands reuse the Knowledge runtime registrar, account authorization,
HTTP transport, and platform folder use cases. The Agent owns destination
questions. CLI parsing never opens an interactive folder prompt. Folder lists
are parent-scoped and paginated. Upload accepts `--folder-id` or explicit `--root`
for single files and batches. Omission retains the legacy root behavior. A folder
upload verifies the breadcrumb before sending files, failing closed on older
platforms. Deletion previews are read-only and deletion requires a command-local
`--yes`, the confirmed ETag and impact token. The server owns atomic subtree
recycling and sync-plan stopping. Changed impact requires a fresh confirmation.

## SDK operation ownership

The SDK provides personal client operations and enterprise schemas, URL policy, Knowledge HTTP routes, Knowledge Base selection, account refresh and locking, folder operations and upload handling. The local CLI adds the personal adapters described above. SDK account stores expose `read/save/remove/exclusive`. The host saves changes atomically and preserves unknown fields and recent selections. An online operation fixes its Origin while credentials can rotate. Remote 401/403 never trigger business-request replay, and Open Link authorization never enters account refresh.

The SDK exposes common types and errors at its root plus `/personal` and `/enterprise`. Only `createEnterpriseClient` and `normalizeEnterpriseOrigin` are enterprise runtime exports. `upload({ paths, dryRun })` produces an observational summary with display path, size, modification time and digest. Callers cannot inject raw HTTP clients or executable plans. Progress callbacks are isolated, nonblocking observations. `SagSdkError<UploadResult>` retains redacted metadata and partial receipts. The CLI alone maps these results to JSON/NDJSON and exit codes, and owns process-signal registration.
