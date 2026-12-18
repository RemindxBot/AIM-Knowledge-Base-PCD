# Changelog

## 0.11.0-local.2 (local build, unpublished)

Based on `@zleap-ai/sag-cli@0.11.0` and the local `0.11.0-local.1` reconstruction. Upstream release notes follow the local entries.

- Added automatic local SAG discovery, endpoint-scoped session reuse and device authorization without a named profile. Local writes verify the service and authentication endpoints independently of release metadata. New profiles use distinct credential keys. Explicit profile selection rejects conflicting environment credentials. Windows file sessions verify existing permissions on read.
- Added personal knowledge-base capabilities, scoped search, evidence references, chunk continuation, image retrieval and document inspection. Added authorized source creation, upload, text ingestion, reprocessing and confirmed deletion with operation and job checks.
- Integrated the component under `integrations/sag-cli`. Added pinned asset recovery, reproducible Skill ZIP generation, archive verification, isolated CLI testing and a compatibility check against `dsh-kg`.
- Added a personal CLI Skill under `skills/sag-cli` at the repository root and a [standalone guide](docs/sag-personal-agent.zh-CN.md) inside the npm package. The root Skill is distributed with the repository. The existing Knowledge API and MCP templates retain their separate roles.
- Updated bilingual development and packaging instructions. Documentation-only test archives share the local version. Use the archive SHA-256 to distinguish them.

## 0.11.0-local.1 (local reconstruction)

- Recovered 92 TypeScript files from the official npm source map and restored four runtime export modules. Added a local esbuild entry point and retained the [MIT notice](LICENSE).
- Some type declarations remain missing. Successful builds and runtime checks do not imply a clean strict type check.

## 0.11.0

### Minor Changes

- Add personal SAG device authorization, automatic token refresh, and recoverable knowledge operations for long-running automation. Preserve refresh recovery after lost responses, expose operation receipts and status, and distinguish backend HTTP failures from network connection errors.

### Patch Changes

- Require the patched MCP client to prevent cross-origin redirects from forwarding credentials and request bodies.
- Updated dependencies
  - @zleap-ai/sag-sdk@0.3.0

## 0.10.0

### Minor Changes

- 1a4dbc8: Add anonymous File Share reading, preview and streaming download, plus Open Link share management and same-instance save/import. Include scoped receipts, bounded waiting and Agent Skill guidance.
- cad3135: Add published Drive file tools to the Open Link Skill runtime using the existing saved token, including authorized space listing, file name browsing, bounded text reads, downloads, and confirmed file tool calls.

### Patch Changes

- cad3135: Fix byte offsets for UTF-8 text continuation, including files with a BOM, and move bounded text reading into the SDK. Preserve authentication, permission, missing-resource and rate-limit errors when downloading published Drive files.
- cad3135: Report rejected published tool arguments as INVALID_ARGUMENT instead of INVALID_RESPONSE, preserving the HTTP status for diagnostics. Keep missing file tool permissions and bounded file read validation errors visible instead of wrapping them as internal failures.

  Distinguish an unavailable published tool or resource from a missing API endpoint when the server conceals unauthorized resource scopes.

- Updated dependencies [1a4dbc8]
- Updated dependencies [cad3135]
- Updated dependencies [cad3135]
- Updated dependencies [cad3135]
  - @zleap-ai/sag-sdk@0.2.0

## 0.9.2

### Patch Changes

- 1d95bbb: Extract SAG and enterprise Knowledge HTTP capabilities into a publishable SDK and reorganize the CLI as a workspace package while preserving the CLI command surface.
- 3aa3954: Route the full CLI and Knowledge Skill runtime through the public SDK, preserving command output, authorization storage, and error exit codes. Keep upload receipts and uncertain acceptance visible after interruption or transport failure, and honor folder deletion confirmation at the command position.

  Limit the enterprise SDK entry to its facade and public domain types. Include file modification time and digest in upload plan summaries so hosts can retain compatible previews without rescanning files.

- 4fa5d29: Redact connection credentials from SDK-backed personal HTTP errors and enterprise import failure diagnostics, including credentials rotated during an operation. Preserve safe HTTP status and service problem codes for SDK consumers while retaining CLI domain error and exit-code behavior. Consolidate the SDK change in its unpublished 0.1.0 initial release.

  Honor enterprise cancellation while waiting for injected connections, credentials, account reads and refresh locks, while safely completing persistence of already rotated credentials.

- 8e5d9a3: Build complete CLI and SDK tarballs during normal npm packing, including the current Knowledge runtime, verified ZIP, and licenses. Validate an available compatible registry SDK before publishing the CLI, and select each release package explicitly.

  Include release notes and linked documentation in the CLI package, using package-relative README links instead of private GitLab URLs.

  Preserve CLI release history in the package-local Changesets changelog without overwriting generated entries during packaging.

## 0.9.1

### Patch Changes

- 96c284b: Report generic or unrecognized Knowledge HTTP 404 responses as ENDPOINT_NOT_FOUND (exit code 11, non-retryable) across ordinary and multipart requests. Preserve resource-not-found and private preview failure semantics, including missing upload import records (DOCUMENT_NOT_FOUND, exit code 30). Update Agent guidance to check the service address, proxy routes, and platform version.
- 95ddedb: Accept HTTP/HTTPS Knowledge links on private IPs, localhost, and internal hostnames. Allow explicit preview links to use a different port or domain from the API while retaining preview path, parameter, and credential checks.

## 0.9.0

### Minor Changes

- 2300419: Add an explicit Knowledge Skill command that returns a validated 30-minute preview link for one published document version without exposing the source authorization credential.
- 6e54aba: Add Knowledge Skill folder browsing, creation, rename, deletion previews and confirmed deletion.
  Support explicit folder destinations for single and batch uploads, with Agent-guided selection
  and a platform support check before uploading. Require matching platform Skill folder routes.

## 0.8.1

### Patch Changes

- 049b64b: Explain when an Open Link has no available Knowledge Bases and direct users to
  repair the connection instead of treating it as expired authorization. Preserve
  the non-retryable permission-denied result and exit code 21.

## 0.8.0

### Minor Changes

- 7cebca6: Add single-Knowledge-Base recent document queries with bounded totals and platform-owned document links. Require the platform recent endpoint, and expose whether all answer citations include platform URLs while preserving valid answers from older platforms.

### Patch Changes

- 0a77046: Preserve typed resource-not-found errors from recent Knowledge queries instead of reporting that the platform requires an update. Keep the upgrade hint for generic missing HTTP routes.
- 969fc09: Allow SAG Knowledge questions up to 60 seconds and report client deadlines as `REQUEST_TIMEOUT` instead of network failures.

## 0.7.6

### Patch Changes

- c1c8d2d: Add multi-file and first-level directory uploads to the SAG Knowledge Skill.
- 89f7c6a: 新增 `sag skill prepare`，由当前 Agent 自行选择 Skill 安装目录；命令只准备最新 ZIP、保存开放链接授权并返回稳定的脱敏结果。旧的受管安装命令继续兼容调用，但从主要帮助与快速上手文档中隐藏。随包发布的 Skill 指令只描述运行时可执行的授权与知识库命令，不再引导 Agent 执行旧安装流程。已提交写入后的锁清理失败改为成功结果中的非重试警告。

## 0.7.5

### Patch Changes

- a758307: 禁止随 Skill 安装的运行程序发起浏览器账号授权；第三方 Agent 只使用平台提供的开放连接令牌，完整 CLI 仍保留浏览器授权命令。

## 0.7.4

### Patch Changes

- 348f1db: Improve sag-knowledge discovery for common knowledge-base requests and route agents to only the references needed for each operation.

## 0.7.3

### Patch Changes

- d4f27bc: 修复 Windows 上 Agent CLI 命令无法探测时，Knowledge Skill 自动安装错误跳过已有且可写 Agent 用户目录的问题。

## 0.7.2

### Patch Changes

- 5408a3b: Install WorkBuddy Knowledge and enterprise MCP Skills under `~/.workbuddy-ai/skills/`.

## 0.7.1

### Patch Changes

- 36d4509: Detect WorkBuddy Knowledge Skill targets from the writable user directory without requiring an existing MCP configuration.

## 0.7.0

### Minor Changes

- 595d6c6: Separate SAG personal and zleap-platform enterprise modules, and limit the bundled Knowledge Skill runtime to the commands documented by the published Skill.

  The bundled Knowledge Skill previously accepted undocumented commands. This release removes and now rejects SAG personal CLI commands, enterprise MCP, Agent, and `sag-mcp` commands, and `skill install`, `skill update`, `skill status`, and `skill uninstall`, with invalid-argument exit code 2.

### Patch Changes

- 595d6c6: Map the platform's stable `precondition_failed` document response to the public `STALE_VERSION` Knowledge Skill error.
- 595d6c6: Stop exposing browser account access and refresh credentials in Knowledge Skill login output while preserving the saved session and automatic refresh behavior.
- Improve modern MCP protocol negotiation reliability on slower and heavily loaded systems before falling back to the legacy protocol.

## 0.6.2

### Patch Changes

- 6c4adc8: 让 sag-knowledge 优先使用安装时保存的当前 Origin，仅在 CLI 明确报告缺少地址时再询问用户。

## 0.6.1

### Patch Changes

- 9a74926: Support Open Link tokens for SAG Knowledge Skill installation and manual authorization.

## 0.6.0

### Minor Changes

- 156a3ea: Add one browser-approved SAG account session per HTTP or HTTPS Origin and store
  shared sessions in `~/.sag/config.json`. Add account-wide or scoped SAG questions,
  Knowledge Base and document listing, one-file upload with progress,
  version-checked rename, and recoverable delete. Publish an Agent-readable
  `sag-knowledge` bundle and `dist/sag-knowledge.zip` for manual installation.
- 156a3ea: Add `sag skill install`, `status`, `update`, and `uninstall` for independently
  managed Codex, Claude Code, and WorkBuddy `sag-knowledge` Skill bundles.
- 8eac221: Handle structured duplicate upload conflicts in the `sag-knowledge` Skill.
  Preserve conflict details in NDJSON and allow an Agent to repeat an explicitly
  approved upload with the server-returned existing document ID.
- 156a3ea: Add the stable SAG Skill NDJSON v1 output protocol and error taxonomy.

### Patch Changes

- 55bca10: Fix `skill knowledge upload-status --output ndjson` for uploads that are still processing, and expose the upload task state through `data.state`.

## 0.5.0

### Minor Changes

- 3a24d13: 新增无环境命名的企业 MCP 连接、Codex/Claude Code/WorkBuddy 接入和企业版 sag-mcp Skill；MCP 会话清理不会覆盖已成功的请求结果，状态检查可识别 Agent 中尚未刷新的旧连接。

## 0.4.1

### Patch Changes

- 0d2622b: Allow `sag search` up to 15 seconds before timing out, while other SAG API
  requests retain the default 10-second timeout.

## 0.4.0

### Minor Changes

- 394fef8: `sag auth login` now signs in directly with SAG's existing name-login API. Use
  `--name <name>` or enter the name in the terminal; copying a JWT from SAG Web
  is no longer required. The experimental OAuth HTTP MCP path has been removed;
  Codex and Claude Code continue to use local Docker stdio MCP.

## 0.3.0

### Minor Changes

- Add 5 new knowledge retrieval commands completing MCP tool coverage:

  - `sag outline <document-id>` — document outline with chunk_ids
  - `sag grep <pattern>` — exact text matching
  - `sag get-chunk <chunk-id>` — read a chunk's full content
  - `sag read <document-id>` — paginated file reading
  - `sag get-entity <name>` — entity context lookup

  Ship `skill/` directory (SKILL.md + references/) with the npm package
  for Agent Skill installation. Rewrite Skill to use sag CLI as the sole
  interface.

## 0.2.1

### Patch Changes

- f4492ff: Remove v0.1 references from user-facing docs.

  The v0.1 line was never published to npm; only 0.2.x is available. Trimmed the
  compatibility matrix and reworded architecture/oauth/security/agents docs so
  they describe the current supported line without v0.1/v0.2 comparisons. The
  CHANGELOG entry for 0.1.0-alpha.1 is left intact as historical release record.

- f4492ff: Restructure README as a new-user getting-started guide and add an English mirror.

  - Move version narrative out of the intro; defer to `CHANGELOG.md`.
  - Split the quick start into two mutually exclusive paths: local Docker (no token) and HTTP API + JWT.
  - Add prerequisites, JWT source, agent-integration safety, and profile storage sections.
  - Add `README.en.md` mirror; both files link to each other at the top.
  - Include `README.en.md` in the npm package `files` list.

## 0.2.0

### Minor Changes

- Add local Docker SAG MCP verification and automatic Codex and Claude Code
  connection management.

### Patch Changes

- Document the v0.2 local Docker stdio MCP connection and the future standard
  OAuth HTTP migration path.
- Protect Agent configuration ownership under external edits and concurrent CLI
  commands, and add the GitLab-compatible manual npm release workflow.

This file is maintained by Changesets.

## 0.1.0-alpha.1

- Initial Profile, authentication, doctor, source, document, and search commands.
- Stable `sag.cli.v1` JSON envelope and documented exit-code model.
