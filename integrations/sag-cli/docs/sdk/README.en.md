# @zleap-ai/sag-sdk

[简体中文](README.md) | English

Node.js ≥ 20.19. Install with `npm install @zleap-ai/sag-sdk@0.3.0`. ESM, CommonJS and NodeNext declarations are supported. The SDK does not install the CLI, read Profile/YAML/environment credentials, choose localhost, open browsers, handle process signals or write terminal output.

## Public entries

- `@zleap-ai/sag-sdk`: `SagSdkError` and common error, observer and diagnostic types.
- `@zleap-ai/sag-sdk/personal`: `SagClient`, address normalization, personal results and status summaries.
- `@zleap-ai/sag-sdk/enterprise`: `createEnterpriseClient`, connection/account adapters, Knowledge, folder and upload types.

The root does not aggregate product runtimes. Internal HTTP, multipart and executable file plans are private. CommonJS uses the same entries through `require()`.

## Personal SAG

```ts
import { SagClient } from "@zleap-ai/sag-sdk/personal";

const client = new SagClient({
  origin: "https://sag.example",
  token: async () => obtainToken(), // supplied by your application
});
const sources = await client.listSources();
```

The client supports readiness, authentication, source/document operations, status summaries, search, read, outline, grep and entity context. Personal URLs retain supported path normalization. Enterprise connections require a pure HTTP/HTTPS Origin.

## Enterprise connections and account storage

```ts
import { createEnterpriseClient } from "@zleap-ai/sag-sdk/enterprise";

const client = createEnterpriseClient({
  connection: async () => ({
    origin: "https://sag.example",
    authorization: { kind: "token", token: async () => obtainOpenLinkToken() },
  }),
  timeoutMs: 15_000,
  askTimeoutMs: 60_000,
});
const bases = await client.listKnowledgeBases();
const { knowledgeBase, documents } = await client.listDocuments({
  knowledgeBase: "Engineering",
});
const answer = await client.ask({ question: "What changed?" });
```

Select a Knowledge Base by exact ID, alias or unique name. `ask()` without a selector asks globally. Recent documents, preview links, rename, recoverable delete and import status use the same explicit selector. Each online operation fixes one Origin, including selection and polling, even when a provider changes afterward. Optional `fetchImplementation` injects transport.

For account authorization, pass `{ kind: "account", store }`. Implement `AccountSessionStore.read(origin)`, `save(origin, account)`, `remove(origin)` and `exclusive(origin, operation)`. The lock must serialize all users of the same storage, across processes when relevant. `save` should atomically merge the account while preserving unrelated host configuration. Accounts contain `accessToken`, `refreshToken`, `accessExpiresAt`, `refreshExpiresAt` and `user: { id, name }`.

The SDK refreshes expired account access before requests inside `exclusive`, saves rotated credentials, and does not replay a business request rejected remotely. Open Link tokens never use account refresh or browser fallback. Account hosts may call `beginLogin()`, display/open the returned `verificationUrl` themselves, then `waitForLogin(attempt)`. `logout()` revokes and removes the account; the host owns browser, UI and storage policy.

## Upload, preview and confirmation

```ts
const preview = await client.upload({ paths: ["./guides"], dryRun: true });
// Show preview.plan and obtain confirmation in your host UI.
const controller = new AbortController();
const result = await client.upload({
  paths: ["./guides"],
  knowledgeBase: "Engineering",
  confirmed: true,
  root: true,
  waitMs: 30_000,
  signal: controller.signal,
  onProgress: (event) => reportProgress(event),
  onError: ({ scope, itemId, error }) => reportError(scope, itemId, error),
  onCallbackError: ({ callback, failure }) => reportObserverFailure(callback, failure),
});
```

Host helpers in the examples are application-supplied. `createEnterpriseClient()` without a connection can perform offline previews. Dry runs and unconfirmed multi-file/directory uploads never resolve a connection. Every directory input and multiple files require `confirmed: true`; a single file does not. Pass paths on every call; a preview is not an executable input and a later call rescans current files.

Only the first directory level is scanned, up to 100 items. Supported formats, canonical-path deduplication, Unicode filename conflicts and file snapshots are checked before admission. The limit per file is the smaller of 25 MiB and the server limit. Choose `folderId` or explicit `root`; omitted destination preserves root behavior. A folder breadcrumb is checked before upload. Use `idempotencyKey` for retry identity and `overwriteDocumentId` only after approving the server's duplicate conflict.

`plan.planned` exposes read-only `id`, `displayPath`, `sizeBytes`, `modifiedAtMs` and `sha256` (`sha256:` plus hex); `plan.ignored` exposes display paths and reasons. These fields describe observations, not a reusable snapshot capability. Internal absolute paths, inode and ctime are not exposed.

Uploads submit serially, retain accepted receipts immediately and then poll using one shared `waitMs` budget. `waitMs: 0` submits without polling. Result statuses are `planned`, `completed`, `completed_with_errors` and `detached`; each item's status is `completed`, `failed`, `detached` or `not_started`. Check `operationError`, `interrupted`, and all items. Interruption and processing timeout do not cancel server jobs. A transport failure without a receipt means acceptance is unknown; the SDK does not guess or retry writes. Accepted `importId`, `documentId` and `jobId` remain available.

## Folders, observers and errors

`client.folders` provides `list`, `path`, `create`, `rename`, `previewDelete` and `delete`. All take `knowledgeBase`; identity operations also take `folderId`. Rename takes `name` and `etag`. Deletion requires the reviewed preview's `etag` and `impactToken` (from `impact_token`); the host obtains consent. Mutations accept an optional `idempotencyKey`. Lists accept `parentId`, `cursor`, and `limit`; version or impact changes require a fresh preview.

Online methods accept operation-local `signal`, `onProgress`, `onError` and `onCallbackError`. Ordinary progress is `request_started` / `request_completed`; upload adds planned and receipt/processing events. Observers are called in fact order but are never awaited. Thrown/rejected callbacks cannot change results; diagnostics contain only callback name and `threw` / `rejected`. Diagnostic callback failures are isolated too.

Catch `SagSdkError`: `code`, optional HTTP `status`, platform `problemCode`, redacted `details` and `partialResult` are available. For upload, use `SagSdkError<UploadResult>` to type its partial result. Pre-submission errors reject with all planned items `not_started`; item failures and systemic failures after admission retain the result ledger. Errors have no CLI exit code. Never log injected credentials or your raw callback exceptions.

The install example is for a separate Node.js application. Inside the CLI component, `npm ci` installs the pinned SDK `0.3.0`. The SDK has an independent release process.
