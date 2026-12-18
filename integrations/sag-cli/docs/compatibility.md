# Compatibility

English | [简体中文](compatibility.zh-CN.md)

## Local personal CLI

`@zleap-ai/sag-cli@0.11.0-local.2` declares a minimum runtime of Node.js 20.19 and pins the external SDK to `0.3.0`. Windows checks used Node.js 24 and npm 11 for builds, isolated installation, mock API calls and grouped tests. Some tests exercise Windows file permissions. The minimum runtime, other operating systems, platform authorization and live writes need separate validation. See [local development](development.md).

## Historical upstream compatibility

The following notes describe the upstream versions and environments identified below.

| CLI   | Node.js | SAG            | Claude Code | Codex   |
| ----- | ------- | -------------- | ----------- | ------- |
| 0.5.x | >=20.19 | >=1.4.0 <2.0.0 | >=2.1       | >=0.145 |

That upstream line used the SAG root, readiness, authentication, source,
document, search, capabilities, and MCP descriptor endpoints, plus local
Docker stdio MCP verification and Codex/Claude Code configuration. It uses the
MCP TypeScript SDK v2 in automatic negotiation mode, so the current legacy SAG
Python MCP Server remains usable and a future MCP `2026-07-28` server can be
selected without changing the command surface. The personal Agent connection
path uses local Docker stdio MCP; enterprise connections use Streamable HTTP as
described below.

The enterprise path additionally supports Streamable HTTP connections from standard `mcpServers` JSON and integration with Codex, Claude Code, and WorkBuddy. Public endpoints require HTTPS by default. Loopback endpoints may use HTTP; another trusted private HTTP endpoint requires explicit `--allow-insecure-http`. The CLI consumes the Bearer header already present in platform JSON.

Tool calls honor MCP annotations such as `readOnlyHint` and `destructiveHint`.
When a tool is not explicitly annotated as read-only, the CLI requires `--yes`
before execution. This confirmation applies to CLI calls and does not change
how an Agent uses the attached MCP in its own session.

Dify is not part of the core compatibility matrix. Its adapter, deployment,
and verification matrix are maintained on a separate post-v1.0 track.

Unverified SAG versions may be diagnosed, but known major-version mismatches
must not be presented as verified compatibility.

The SAG Knowledge Skill accepts an enterprise HTTP or HTTPS Origin and requires
the platform account-login and Knowledge routes introduced by this release.
For each Origin, it stores exactly one authorization: either browser approval
for the current SAG account, or an Open Link token pasted by the user. The
second form inherits the Open Link's live Knowledge Base scope, tool set,
lifecycle, and API-key rotation; it is shared by every local Agent using that
Origin and is not bound to a device. Re-authorizing replaces the previous
authorization. An invalid Open Link token fails closed and instructs the user
to contact the Link administrator; it never falls back to browser approval.

When the platform returns `open_link_scope_empty` (HTTP 403), the CLI reports
non-retryable `PERMISSION_DENIED` (exit code 21) and asks the Link administrator
to add a valid Knowledge Base and restore the connection. This is an unavailable
connection, not an expired token; the CLI neither re-authorizes nor retries the
operation. This specific explanation requires a platform that distinguishes
empty scope from invalid credentials. Older CLI versions fail safely with a
generic permission-denied message. Explicitly expanding a connection's scope
still rotates its token on the platform and requires updating client authorization.

`skill prepare` writes one latest `sag-knowledge.zip` to the stable SAG package
directory and leaves installation-directory selection to the calling Agent.
The ZIP contains no Origin or credential. Legacy managed `skill install` and
`skill update` remain callable for compatibility. The bundled runtime cannot
start browser approval; Agents must use the Open Link token supplied by the
administrator.

The one Origin-scoped authorization is stored in plaintext `~/.sag/config.json`,
with atomic writes and no output exposure. It is shared by all installed Agents
that invoke the bundled runtime.

Knowledge operations require the platform feature flag to be enabled. The
contract supports account-wide or Knowledge-Base-scoped questions, exact
Knowledge Base selection for writes, and `upload <path...>` for one or more
regular files or supported documents from a directory's first level. A single
regular file keeps the existing no-confirmation flow; multiple files and every
directory require a dry-run plan and explicit confirmation. Each file is limited
to the lower of 25 MiB and the server limit. The contract also supports upload
progress, version-checked rename, and recoverable delete. Real-Agent, browser,
and deployed-platform acceptance remain separate release gates.

`skill knowledge recent-documents` additionally requires the platform's
single-Knowledge-Base recent endpoint. Missing routes return
`ENDPOINT_NOT_FOUND` (exit code 11); check the service Origin, proxy routes, and
platform version. The CLI does not approximate this result from the
legacy document list. Question calls opt in to platform citation URLs, while
answers from older platforms that omit those URLs remain valid and report
`citationLinksComplete: false` when one or more citation links are missing.

`skill knowledge preview-link` requires the platform preview-link endpoint. It
returns an HTTP/HTTPS link for one explicit published document version. Private
hosts and preview ports or domains different from the API Origin are supported. The link
expires after 30 minutes; the CLI does not open or renew it automatically.

Knowledge questions have a 60-second client deadline while other Knowledge HTTP
requests retain 15 seconds. Deadline failures are exposed as retryable
`REQUEST_TIMEOUT`; `NETWORK_UNREACHABLE` is reserved for transport failures before
a usable HTTP response.

Duplicate upload recovery requires a platform Skill route that accepts
`overwrite_document_id` and returns structured `document_import_duplicate`
details. Older platform routes can report the initial conflict but cannot
complete an Agent-approved overwrite; the CLI does not fall back to delete and
re-upload.

## Previously verified upstream environments

| Date       | CLI       | SAG   | Runtime      | Installation | Result |
| ---------- | --------- | ----- | ------------ | ------------ | ------ |
| 2026-07-30 | 0.2.0-dev | 1.4.0 | Node.js 24.x | Local Docker | Pass   |

The local Docker verification covers profile, authentication status, doctor,
source inspection, document readiness, and search. Authentication material is
injected into the test process and is never written to logs or fixtures.

It additionally covers Docker discovery, the full and single-source stdio MCP
paths, legacy MCP `2025-11-25` negotiation against SAG Python MCP SDK
`1.28.1`, and real add/read/status/remove cycles with Codex `0.145.0` and
Claude Code `2.1.220`. The temporary Agent entries were removed after
verification.

The verified table does not cover browser approval, platform Skill routes,
customer Knowledge content, or production deployment.

Folder browsing and mutations require the Skill folder routes added alongside
this CLI change. Listings reuse `LIST_DOCUMENTS`; mutations and deletion previews
reuse `WRITE_DOCUMENT`, plus the Open Link's live Knowledge Base scope. Deletion
of folders with sync plans also retains the account's `MANAGE_INTEGRATION` check.
Folder uploads preflight the breadcrumb and never fall back to the root when the
platform lacks support. Duplicate overwrite preserves the existing document's
folder. Folder rows are not recoverable; recycled documents restore to root,
and stopping affected plans also stops updates to their outside documents.

## SDK and CLI versions

The local component installs SDK `0.3.0` through `npm ci`. The SDK has its own release process. The older CLI `0.9.x` used SDK `0.1.0`. The current SDK provides three Node.js entry points for ESM, CommonJS and NodeNext consumers. See the [SDK guide](sdk/README.en.md).
