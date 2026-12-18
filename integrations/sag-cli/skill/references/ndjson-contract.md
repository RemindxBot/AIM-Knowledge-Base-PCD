# NDJSON 协议

标准输出的每一行都是一个 JSON 对象，并遵循以下稳定结构：

```json
{
  "schema": "sag.skill.ndjson.v1",
  "operation": "auth|upload|search|document",
  "event": "accepted",
  "operation_id": "opaque operation identifier",
  "timestamp": "ISO-8601 timestamp",
  "data": {}
}
```

知识库目录使用 `operation: "document"`，并在 `data` 中通过
`"resource": "knowledge_base"` 标识自身。

不要从标准输出中解析自然语言文本。每次调用只会输出一个终态事件：`completed`、
`failed`、`detached` 或 `completed_with_errors`。非零退出码或 `failed` 均表示失败，
此时检查 `error.code`。

原有单文件上传可能依次输出 `accepted`、若干个 `processing`，最后输出 `completed` 或
`failed`。批量上传的所有帧共用一个 `operation_id`：先输出 `planned`，再为各条目输出
`item_accepted`、`item_processing`、`item_completed`、`item_failed` 或
`item_detached`，最后只输出一个终态。条目通过稳定的 `item_id` 和安全的
`display_path` 关联；不得把显示路径解释为绝对路径。

`--dry-run` 输出 `planned` 后以 `completed` 结束，且 `data.status` 为 `planned`。
未确认的多个文件或目录计划输出 `planned` 后以 `CONFIRMATION_REQUIRED` 失败。
`completed_with_errors` 使用退出码 1；逐项检查结果，不把部分成功报告为全部成功。
`detached` 表示已接受的导入仍可能在远端继续；保留每个 `import_id` 并分别调用
`upload-status`。收到 SIGINT 时运行程序停止提交新条目，以 `detached` 结束并使用退出码 130；
已接受的导入仍可能继续。成功的 `upload-status` 查询会输出终态 `completed`；从
`data.state` 读取上传任务的 `processing`、`completed` 或 `failed` 状态。问答操作的终态
事件包含 SAG 返回的答案、引用、完整性信息和 `citationLinksComplete`。引用可能没有
`webUrl`；`citationLinksComplete: true` 表示没有引用或每条引用都有链接，`false` 表示至少一条
引用没有链接。两种值都使用成功终态。

`recent-documents` 使用 `operation: "document"`，终态 `completed` 的 `data` 包含
`knowledgeBase`、`windowStart`、`windowEnd`、`activity`、`totalCount`、`limit` 和
`documents`。每个文档包含 `id`、`knowledgeBaseId`、`version`、`title`、`activity`、
`firstPublishedAt`、`latestPublishedAt` 与平台提供的 `webUrl`。
`totalCount` 可以大于有界的 `documents` 数量。

稳定的错误码包括 `AUTH_REQUIRED`、`AUTH_EXPIRED`、`PERMISSION_DENIED`、
`INVALID_ARGUMENT`、`CONFIRMATION_REQUIRED`、`FILE_NOT_FOUND`、`FILE_CHANGED`、
`FILE_TOO_LARGE`、
`UNSUPPORTED_FILE_TYPE`、`DOCUMENT_IMPORT_DUPLICATE`、`DOCUMENT_TITLE_CONFLICT`、
`DOCUMENT_NOT_FOUND`、`ENDPOINT_NOT_FOUND`、
`STALE_VERSION`、`REQUEST_TIMEOUT`、`NETWORK_UNREACHABLE`、`RATE_LIMITED`、
`UPLOAD_FAILED`、`PROCESSING_FAILED`、`CLIENT_UPDATE_REQUIRED`、
`PLATFORM_UPDATE_REQUIRED` 和 `INTERNAL_ERROR`。

`ENDPOINT_NOT_FOUND` 表示通用或无法识别的接口 404；使用 `failed` 终态、退出码 11
和 `retryable: false`，不表示空结果。明确的资源不存在和 `preview_unavailable` 保留
`DOCUMENT_NOT_FOUND`（退出码 30）。`PLATFORM_UPDATE_REQUIRED` 保留用于本地能力缺失。

## 预览链接

`preview-link` 使用 `operation: "document"`，终态 `completed` 的 `data` 只包含平台返回的
`webUrl` 与 `expiresAt`。源授权凭据不进入输出。

批量上传中的 `FILE_CHANGED` 表示文件在计划后发生变化；该条目通过 `item_failed` 逐项失败，
不得提交变化后的内容，也不得把其他条目的结果一并判为失败。

`REQUEST_TIMEOUT` 表示请求已发起，但 SAG 未在客户端期限内返回完整响应；其
`error.details.timeout_ms` 给出本次期限，`retryable` 为 `true`。这不等于服务不可达，Agent
不得把它报告为网络故障。`NETWORK_UNREACHABLE` 才表示在取得可用 HTTP 响应前发生 DNS、
连接、TLS 或代理等传输异常。问答超时后不要自动连续重试；最多重试一次，或拆分问题。

`DOCUMENT_IMPORT_DUPLICATE` 的 `error.details` 包含 `conflict_type`、
`existing_document_id`、已有和当前文件名、已有导入状态以及 `overwrite_allowed`。字段缺失时
不得猜测覆盖目标；`overwrite_allowed` 为 `false` 时不得发起覆盖请求。

文件夹命令继续使用 `operation: "document"`，成功终态为 `completed`。`data.knowledgeBase`
标识已解析的知识库；列表包含 `items` 和 `next_cursor`；文件夹项使用平台字段
`id`、`knowledge_base_id`、`parent_id`、`name`、`created_at`、`updated_at` 和 `etag`。
删除预览额外包含 `path`、`folder_count`、`active_document_count`、`recycled_document_count`、
`affected_plans` 和 `impact_token`；它不是删除成功。删除成功才返回 `deleted_at` 和
`stopped_plan_count`。保留删除预览的 `etag` 与 `impact_token` 供确认后使用。

## 文件分享操作

`skill files shares` 使用 `operation: "document"`。创建或轮换成功会在 `data.share_url`
返回一次完整分享链接；只按用户要求交付。其他输出不包含源分享令牌或开放链接令牌。
保存、导入未加 `--wait` 时，命令结束只表示受理，`data.status` 为 `accepted`，保留回执 ID
和请求键。加 `--wait` 后，先输出 `accepted`，最终输出同一个 `operation_id` 的
`completed`、`completed_with_errors` 或 `detached`；失败终态退出码为 1。
等待期限结束返回 `detached`、退出码 0；SIGINT 停止等待返回 `detached`、退出码 130。
这两种情况均不取消服务端任务。继续用 `status` 查询，不重新提交。
查询成功不等于文件处理完成：检查回执条目；知识库只有 `published_version_id` 非空才已发布。
`CROSS_ORIGIN_SHARE_TRANSFER_UNSUPPORTED` 使用退出码 2，表示跨实例保存或导入不受支持，
请求未发出；仍可以匿名查看、预览或下载来源分享。
