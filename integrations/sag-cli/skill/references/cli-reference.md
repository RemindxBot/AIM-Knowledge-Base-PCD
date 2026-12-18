# sag-knowledge 命令参考

通过 `node scripts/sag-knowledge.cjs` 运行当前 Skill 包内的运行程序。
本文中的每条命令都使用 `--output ndjson`；逐行解析标准输出。默认省略 `--origin`，
让运行程序使用已保存的当前 Origin；只有用户明确切换服务时才传入它。

## 开放连接授权

```bash
node scripts/sag-knowledge.cjs skill auth paste-token --origin <sag-origin> --token <open-link-token> --output ndjson
node scripts/sag-knowledge.cjs skill auth status --output ndjson
node scripts/sag-knowledge.cjs skill auth logout --output ndjson
```

`paste-token` 保存管理员提供的开放链接令牌；它的范围和有效性由链接决定，并替换该 Origin
此前保存的授权。需要新增或恢复授权时，请用户前往平台获取新的开放连接接入指令或联系链接
管理员。不得调用命令打开 SAG 浏览器授权页面，也不得主动要求用户在聊天中粘贴令牌。平台已
生成且包含令牌的接入指令按[安全规则](safety.md)处理。`status` 只报告当前 Origin 和授权
方式，不输出令牌。首次执行 `status` 返回缺少 `--origin` 的 `AUTH_REQUIRED` 时，再向用户
询问完整地址。`logout` 删除当前授权。

## 网盘文件夹与文件

```bash
node scripts/sag-knowledge.cjs skill files list --output ndjson
node scripts/sag-knowledge.cjs skill files tools --output ndjson
node scripts/sag-knowledge.cjs skill files items --space <drive-space-uuid> [--parent-id <folder-uuid>] --output ndjson
node scripts/sag-knowledge.cjs skill files search <name-fragment> --space <drive-space-uuid> --output ndjson
node scripts/sag-knowledge.cjs skill files metadata <file-uuid> --space <drive-space-uuid> --output ndjson
node scripts/sag-knowledge.cjs skill files read <file-uuid> --space <drive-space-uuid> [--offset <next-offset>] --output ndjson
node scripts/sag-knowledge.cjs skill files download <file-uuid> --space <drive-space-uuid> --output-path <new-local-path> --output ndjson
node scripts/sag-knowledge.cjs skill files upload <local-path> --space <drive-space-uuid> [--folder-id <folder-uuid>] [--media-type <type>] --yes --output ndjson
node scripts/sag-knowledge.cjs skill files call <published-file-tool> --args '<json-object>' [--yes] --output ndjson
```

`list` 只显示这条开放链接当前获授权的网盘文件夹。`tools` 列当前链接获授权的文件工具及参数结构。`items` 列当前层，`search` 只查文件名。
`read` 仅接受 UTF-8 文本文件，每次最多读取 64 KiB，并报告 `next_offset` 和是否截断；
继续读取时原样传回 `next_offset`，大文件也可用
`download` 保存完整内容。下载目标必须是尚不存在的新路径，避免覆盖本地文件。所有命令先
检查链接当前公开的工具，再由服务端复核空间权限；权限撤销后应停止使用旧结果。

`upload` 读取一个本地文件，按服务端返回的分片计划上传并提交最终处理；最多 100 MiB，
完成调用只表示已提交处理，需再查看上传状态。上传和管理也可通过 `call` 调用平台实际公开的文件工具：例如 `create_file_upload` 创建分片上传、
`create_file_folder` 创建子文件夹、`rename_file_item` / `move_file_items` / `trash_file_items`
管理文件，`import_file_to_knowledge` 把源空间文件导入明确指定的目标知识库。`call` 的
`--args` 必须使用工具目录返回的实际参数名；写入操作需要 `--yes`。上传由
`create_file_upload` 返回分片计划，`upload` 命令使用带同一 Bearer 令牌的受保护 HTTP
端点逐片传输，最后调用 `complete_file_upload`。
不得把源空间 ID 当作目标知识库 ID，也不能把无授权工具当作可调用工具。

## 知识库与问答

```bash
node scripts/sag-knowledge.cjs skill knowledge list --output ndjson
node scripts/sag-knowledge.cjs skill knowledge documents --knowledge-base <name-or-id> --output ndjson
node scripts/sag-knowledge.cjs skill knowledge recent-documents --knowledge-base <name-or-id> [--days <1..365>] [--activity <new|changed>] [--limit <1..100>] --output ndjson
node scripts/sag-knowledge.cjs skill knowledge preview-link <document-id> --knowledge-base <name-or-id> --document-version-id <id> --output ndjson
node scripts/sag-knowledge.cjs skill knowledge ask <question> [--knowledge-base <name-or-id>] --output ndjson
```

知识库选择器接受准确的 ID、准确的别名，或忽略大小写后唯一匹配的名称。只有
`ask` 可以省略选择器；此时服务端会执行账号范围的搜索。答案和引用均以 SAG
返回结果为准。问答最多等待 60 秒；收到 `REQUEST_TIMEOUT` 表示服务端未在该期限内完成
回答，不表示服务不可达。不要把它解释为网络故障，也不要自动连续重试；可以重试一次，或将
问题拆分为更小的独立问题。收到 `NETWORK_UNREACHABLE` 时才检查 Origin、网络、TLS 或代理。

`recent-documents` 要求一个知识库选择器，不提供全知识库 CLI 或 HTTP 调用。`--days` 默认为
7、有效范围为 1 到 365；`--activity` 默认为 `new`、可取 `new|changed`；`--limit` 默认为
10、有效范围为 1 到 100。终态 `data` 包含 `knowledgeBase`、`windowStart`、`windowEnd`、
`activity`、`totalCount`、`limit` 和按 `latestPublishedAt` 倒序排列的 `documents`。文档项的
`activity: "new"|"updated"`。

## 文档预览

`preview-link` 要求知识库、文档和已发布文档版本的准确标识。CLI 原样返回平台签发的 `webUrl`
和 `expiresAt`；链接固定在 30 分钟后过期。需要新链接时由用户或 Agent 明确重新调用同一命令；
CLI 不自动打开浏览器，也不静默续期。

## 文档操作

```bash
node scripts/sag-knowledge.cjs skill knowledge upload <path...> --knowledge-base <name-or-id> --dry-run --output ndjson
node scripts/sag-knowledge.cjs skill knowledge upload <path...> --knowledge-base <name-or-id> --yes [--wait <ms>] [--idempotency-key <key>] --output ndjson
node scripts/sag-knowledge.cjs skill knowledge upload <path> --knowledge-base <name-or-id> --overwrite-document-id <existing-document-id> [--wait <ms>] --output ndjson
node scripts/sag-knowledge.cjs skill knowledge upload-status <import-id> --knowledge-base <name-or-id> --output ndjson
node scripts/sag-knowledge.cjs skill knowledge rename <document-id> --knowledge-base <name-or-id> --expected-version <n> --title <title> --output ndjson
node scripts/sag-knowledge.cjs skill knowledge delete <document-id> --knowledge-base <name-or-id> --expected-version <n> --output ndjson
```

先执行 `--dry-run`，向用户展示运行程序解析出的计划和忽略项。它只预览，不上传文件，
也不要求已保存 Origin。计划只有一个普通文件且输入不是目录时，可以省略确认执行原有单文件
命令；计划含多个文件或任一输入是目录时，必须得到用户明确确认后才传 `--yes`。不得从用户
先前的泛化意图推断确认。

目录只贡献第一层支持的普通文档，不递归。支持的扩展名不区分大小写：PDF、Markdown、
TXT、DOCX、PPTX、XLS/XLSX、CSV/TSV、HTML、JSON 和 EPUB。目录中的隐藏或系统项、
嵌套目录、符号链接和不支持的扩展名会列为忽略项；明确传入的缺失、不可读路径或符号链接会
被拒绝。规范路径重复项只保留首次出现的文件，不会重复上传。空计划、超过 100 个文档、
Unicode 大小写折叠后的同名冲突、单文件超过服务端限制与 25 MiB 中较小者，或计划后文件
发生变化，都会在上传前失败。直接使用运行程序给出的计划，不要自行遍历、筛选或重建目录列表。

需要稳定重试同一批请求时传入同一个调用方 `--idempotency-key`；它不是凭据。不得输出或
要求调用方构造运行程序派生的逐项键。`--wait 0` 会在 SAG 接受任务后结束等待；保留每个
已接受条目的导入 ID，并用 `upload-status` 查询。重命名和删除必须提供文档当前版本，避免
覆盖并发修改。

首次上传不得传 `--overwrite-document-id`。收到 `DOCUMENT_IMPORT_DUPLICATE` 后，读取
`error.details`：`same_filename_same_checksum` 表示名称和内容都相同，
`same_filename_changed_checksum` 表示名称相同但内容不同。`overwrite_allowed` 为 `false`
时不得覆盖。用户已经明确允许覆盖，或在看到冲突后确认覆盖时，使用该次冲突返回的
`existing_document_id`，只把发生冲突的那一个文件作为单文件操作重新上传。批量覆盖无效；
不得使用其他文档 ID，也不得通过先删除文档来绕过冲突。

判断操作完成或失败前，阅读 [NDJSON 协议](ndjson-contract.md)。

## 知识库内部文件夹

```bash
node scripts/sag-knowledge.cjs skill knowledge folders list --knowledge-base <name-or-id> [--parent-id <folder-id>] [--cursor <cursor>] [--limit <count>] --output ndjson
node scripts/sag-knowledge.cjs skill knowledge folders path <folder-id> --knowledge-base <name-or-id> --output ndjson
node scripts/sag-knowledge.cjs skill knowledge folders create --knowledge-base <name-or-id> --name <name> [--parent-id <folder-id>] --output ndjson
node scripts/sag-knowledge.cjs skill knowledge folders rename <folder-id> --knowledge-base <name-or-id> --name <name> --etag <etag> --output ndjson
node scripts/sag-knowledge.cjs skill knowledge folders delete-preview <folder-id> --knowledge-base <name-or-id> --output ndjson
node scripts/sag-knowledge.cjs skill knowledge folders delete <folder-id> --knowledge-base <name-or-id> --etag <etag> --impact-token <impact-token> --yes --output ndjson
```

省略 `--parent-id` 列知识库根层；传入文件夹 ID 列它的直接子文件夹。需要更多结果时，用同一
知识库、父文件夹和返回的 `next_cursor` 继续请求，直到游标为空。把同名文件夹与完整路径、
ID 一起展示；从返回结果取得目标 ID，不从名称猜测 ID。重命名前用 `list` 或 `path` 取得
当前 `etag`，原样传递。文件夹不改变问答检索范围或权限。

删除前执行 `delete-preview`，按[安全规则](safety.md)说明影响并取得二次确认。
预览返回 `path`、各类数量、`affected_plans`、`etag` 和 `impact_token`。确认后只使用这次
预览的数据；收到 `CONFIRMATION_REQUIRED` 或 `STALE_VERSION` 时重新预览并再次询问。

### 上传位置

1. 用户已指定文件夹时，逐层定位并用 `path` 核实，上传传 `--folder-id <folder-id>`。
   已指定知识库根目录时传 `--root`。目标明确后不重复询问。
2. 用户未指定位置时，先列知识库根层文件夹。有文件夹就提供“知识库根目录”和文件夹选项，
   询问上传位置；需要时逐层进入。没有文件夹时直接使用 `--root`，并告知用户。
3. 同一批明确指定的文档共用目标位置，只询问一次；将同一 `--folder-id` 或 `--root` 用于
   上传计划和执行。仍按文档操作部分确认多个文件或本地目录的上传计划。
4. 收到 `ENDPOINT_NOT_FOUND` 时提示检查服务地址、代理路由和平台版本，停止文件夹操作；指定文件夹
   上传会在发送文件前检查目标。目标不存在、权限不足或检查失败时保留错误，不改传根目录。

CLI 不在终端里交互询问。为兼容已有脚本，省略两个位置参数仍使用根目录；Agent 按上述步骤
选择位置。`--root` 与 `--folder-id` 互斥。文件夹目标只影响新文档；同名检测仍由平台在整个
知识库执行。确认覆盖已有文档时保留它的原位置。CLI 拒绝将覆盖参数与 `--folder-id` 或 `--root` 同用；
先向用户说明“覆盖不会移动文档”，确认后省略两个位置参数重试，不得声称
已把它上传到另一个文件夹。

## 文件分享

创建、管理或接收分享时，阅读[文件分享命令](file-sharing.md)。匿名读取不需要开放链接授权。
