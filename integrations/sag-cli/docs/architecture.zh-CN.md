# SAG CLI 架构

[English](architecture.md) | 简体中文

## 组件与运行边界

本地 CLI 位于 SAG 仓库的 `integrations/sag-cli` 下。工程从官方 `@zleap-ai/sag-cli@0.11.0` 发行包的源码映射还原了 92 个 TypeScript 文件，另补 4 个模块以恢复运行时导出。该组件增加了本地命令和测试，依赖已发布的 `@zleap-ai/sag-sdk@0.3.0`，随包保留 [SDK API 说明](sdk/README.md)。

| 源码位置 | 职责 |
| --- | --- |
| `src/app/full-cli/main.ts` | 完整 CLI 入口。通过 Commander 在同一程序注册个人版和企业版命令。构建输出 `dist/cli.js` |
| `src/products/sag-personal/` | 个人配置、会话、诊断、知识库操作、本机 Docker stdio MCP 与 Agent 接入 |
| `src/products/zleap-platform/` | 企业 MCP、账号与开放链接授权、Knowledge Skill 安装及操作 |
| `src/shared/` | 凭据存储适配、进程执行、MCP 传输、输出和脱敏 |

安装包提供编译后的命令及运行资源。独立的 `sag-knowledge.cjs` 运行程序来自校验过的上游发行包，其[清单](../skill/manifest.json)记录原始版本、脚本摘要与支持的命令，适用于 Knowledge 和文件操作。个人版检索、Agent 接入和 Skill 安装使用完整 CLI。

## 个人版请求处理

1. 先解析显式 `--url` 或 `--profile`，再依次考虑 `SAG_URL`、`SAG_PROFILE` 和当前配置。显式 URL 和配置应指向同一端点。没有指定连接、当前配置或静态令牌时，自动发现本机 SAG。
2. 用 `--profile` 或 `SAG_PROFILE` 选定账号时，拒绝 `SAG_TOKEN` 覆盖。避免同时设置 `SAG_PROFILE` 和 `SAG_URL`。没有明确选择配置时，保留原有的静态令牌用法。新建或同名重建配置会分配独立的系统凭据标识，旧配置沿用原标识。使用文件保存设备会话时，每个账号使用单独的私有文件。
3. `SagClient` 适配器封装 SDK 并转换领域错误。本地 HTTP 适配器补充能力探测、分块和图片所需的特定路由。使用过程中保持原服务、API 前缀和授权范围。
4. `search` 返回分块和图片命中。`evidence_ref` 编码知识库与分块 ID，跨组件测试会核对其与同级 `dsh-kg` 插件的双向兼容性。需要上下文时用 `read-chunk --evidence-ref` 追读，核实两个 ID 后引用。`read-image` 导出图片需取得保存授权，且只能写入新文件。
5. 使用 `--json` 时联合检查退出码、`schema` 和 `ok`。个人版响应格式 `sag.cli.v1` 独立于安装包版本。命令示例见[个人版 Agent 指南](sag-personal-agent.zh-CN.md)。

自动发现依次使用 `SAG_DESKTOP_PORT`、`SAG_DESKTOP_API_PORT`、`SAG_DSH_PUBLIC_URL`、SAG 导出的 `dsh-connection.json`。未提供这些信息时使用 `http://127.0.0.1:8000`。可用 `SAG_DSH_CONNECTION_FILE` 指定导出文件。CLI 只采用文件中指向本机回环接口的 `apiUrl`，忽略连接器令牌。地址无效或服务不可用时停止，不扫描端口或切换实例。

对自动发现或直接指定的标准本机地址，CLI 先匿名请求 `/` 确认服务名 SAG，再请求 `/api/v1/auth/status` 识别登录模式。本机名称登录使用 `/api/v1`，写入前通过 `/api/v1/auth/me` 核对身份。密码模式使用 client-v1 设备授权与 `/client/v1/api`。个人会话按端点和接口保存。版本号、文档地址和注册开关不参与判定。本机操作日志 `local-operations.json` 按端点、可选配置名和 SAG 用户 ID 区分。操作回查指令保留原地址或配置。

提交结果不明时，沿用原操作键核查。请求受理、任务成功、知识可检索属于不同状态。写入前须核对目标与授权，读取成功无法证明具备删除权限。

## 退出码

| 代码 | 含义                 |
| ---: | -------------------- |
|    0 | 成功                 |
|    1 | 已结束但存在错误     |
|    2 | 参数无效             |
|   10 | 网络不可达           |
|   11 | SAG 未就绪           |
|   20 | 需要认证             |
|   21 | 权限不足             |
|   30 | 资源不存在           |
|   31 | 文档未就绪           |
|   40 | MCP 失败             |
|   41 | Agent 宿主不存在     |
|   42 | Agent 配置失败       |
|   50 | 配置冲突             |
|   60 | 外部依赖缺失         |
|   70 | 内部错误或响应不兼容 |
|  130 | 中断                 |

## 本地 Agent 接入

CLI 自动发现本机 SAG API 容器，并通过
`docker exec -i` 复用已有的 stdio MCP 入口。Docker stdio Provider 生成与传输方式解耦的连接描述，Codex 和 Claude Code Adapter 再通过各自官方 MCP 命令应用配置。

共享的 MCP 客户端自动协商协议。个人版验证器核对本机 SAG 工具契约，企业版验证器检查 Streamable HTTP 连接和服务端声明的工具。CLI 分开处理协议协商与配置冲突、状态查询、断开和回滚。

## 企业 MCP 连接

企业 MCP 是与个人版 Profile、JWT 和 Docker stdio 接入并列的独立路径。`sag mcp connect` 读取平台生成的标准 `mcpServers` JSON，将 Streamable HTTP 的 URL 和 Header 转成类型化连接。保存前执行 `initialize` 和 `tools/list`。连接名称直接沿用 JSON 中的服务名，不增加开发、测试或生产环境字段。

连接定义保存在 `mcp-connections.yaml`，Agent/Skill 受管指纹保存在 `mcp-managed-state.yaml`，Header 凭据优先进入系统凭据存储，无法使用时才回退到权限受限的 `mcp-credentials.json`。个人版配置与这三类企业状态不共享写入位置。

Codex、Claude Code 和 WorkBuddy Adapter 只负责把已验证的 URL 与 Header 写入各自宿主。冲突检查、覆盖、状态、回滚和删除由企业 MCP Service 统一处理。`--dry-run` 只计算计划，不修改连接、凭据或 Agent 配置。

## SAG Knowledge 账号授权

`sag skill auth login --origin <origin>` 会为一个 SAG 账号和 Origin 启动 S256 PKCE
浏览器授权流程。CLI 接受完整的 HTTP 或 HTTPS Origin，只打开该 Origin 返回的验证地址，
并持续查询，直到用户允许、拒绝或授权过期。`--yes` 只作用于本地 Skill 文件变更，不能代替
用户在浏览器中批准授权。

浏览器授权只属于完整 CLI。随 Skill 安装的 `sag-knowledge.cjs` 运行时不注册
`skill auth login`，也不包含操作系统浏览器打开器。使用 Bundle 的 Agent 只能使用平台提供的
开放链接令牌。缺少授权或授权失效时，应提示用户重新获取开放链接安装指令或联系链接管理员，
不得打开浏览器。

所有已安装的 Agent 共享 `~/.sag/config.json`。该文件可为每个 Origin 保存一个当前账号
会话及轮换的访问与刷新凭据。最近知识库字段会在文档列表、单库最近文档查询、指定知识库问答、
重命名或删除成功后更新。上传不会更新该字段，记录值也不会被自动选作写入目标。授权不包含
Agent、设备、Publication、能力集合或知识库范围。配置采用原子替换，并保留其他无关的 SAG
配置字段。注销只删除所选 Origin 的账号会话。

发送受保护请求前，运行程序会检查已保存的访问凭据过期时间。如果访问凭据已过期且刷新凭据
仍有效，运行程序只刷新一次，保存轮换后的凭据，再发送本次操作。远端返回认证失败时不会自动
重试操作。凭据不会出现在 NDJSON、日志、错误信息或已安装的 Skill 文件中。

## SAG Knowledge 操作与打包

Skill 客户端使用平台提供的 Knowledge HTTP 路由，支持知识库和文档列表、单知识库最近文档查询、
为一个已发布文档版本显式生成 30 分钟预览链接、全局或指定知识库问答、文档上传及导入进度、
重命名和可恢复删除。它既支持浏览器授权的账号
会话，也支持开放链接 Token。后者绑定开放链接当前的知识库范围、工具集合、生命周期和 Key
轮换，不是账号会话。全局问答不传知识库标识，由 SAG 负责检索和答案生成。最近文档查询始终
解析一个准确知识库，并由平台负责滚动窗口、活动过滤、总数、排序、有界结果和文档规范链接。
CLI 原样承接 SAG 返回的答案、引用、完整性和可选的平台引用链接，并返回经过 HTTP/HTTPS 校验的
预览链接，支持内网主机及与 API 不同的网页端口或域名。预览链接只由显式命令生成。CLI 不自动打开或续期。

普通 Knowledge HTTP 请求继续使用 15 秒客户端期限。问答包含检索和答案生成，单独使用 60 秒
期限。超过客户端期限返回可重试的 `REQUEST_TIMEOUT`。在取得可用 HTTP 响应前发生的 DNS、
连接、TLS 或代理等传输失败仍返回 `NETWORK_UNREACHABLE`。

写入操作必须通过准确的知识库 ID、别名或唯一名称确定目标，最近使用的知识库不会被静默选作
写入目标。`upload <path...>` 接受一个或多个普通文件，也接受每个目录第一层中受支持的文档。
单个普通文件保留原有的免确认流程。多个文件或任何目录输入必须先预览计划并取得明确确认。
每个文件采用平台限制与 25 MiB 中较低的值。批量 NDJSON 增加计划与逐项事件，并且仍只输出
一个终态事件。重命名和删除使用幂等键与版本前置条件。

重复上传仍由服务端负责判定。CLI 将 `document_import_duplicate` 原样转换为结构化 NDJSON，
不得静默覆盖。用户明确同意后，Agent 可以使用冲突返回的 `existing_document_id` 重新上传。
平台会校验该 ID，并在原文档下创建新版本。已有导入仍在处理中而无法覆盖时，冲突直接结束。

npm 安装包中的 `dist/sag-knowledge.zip` 在 `sag-knowledge/` 下恰有 9 个文件，包括 `SKILL.md`、`manifest.json`、6 份参考资料和 `scripts/sag-knowledge.cjs`。ZIP 不含用户授权信息。ZIP 摘要覆盖整个压缩包，清单内的 `bundleDigest` 单独校验运行脚本。

完整 CLI 的 `skill prepare` 在 `~/.sag/skill-packages/sag-knowledge/sag-knowledge.zip` 校验和更新 ZIP，并在本地保存和核对开放链接授权。Agent 安装与平台连通性需分别验证。避免在命令示例、报告和日志中记录开放链接凭据。Knowledge 运行程序不能发起浏览器授权。

文件夹命令复用 Knowledge 运行程序、账号授权、HTTP 传输和平台文件夹用例。Agent 负责询问
上传位置，CLI 接收明确的 `--folder-id` 或 `--root`。省略仍保留旧脚本上传根目录的行为。
指定文件夹时先核实路径，旧平台不支持则在上传前失败。删除预览只读。删除要求命令自身的
`--yes`、已确认的 ETag 和影响令牌。平台负责一次事务内处理子树与同步计划，影响改变后须
重新确认。

## SDK 操作职责

SDK 提供个人版客户端操作及企业 Schema、URL 策略、Knowledge HTTP 路由、知识库选择、账号刷新与锁、文件夹和上传逻辑。个人版 CLI 还承担前述本地适配。SDK 账号存储提供 `read/save/remove/exclusive`。宿主原子持久化保留未知字段和最近选择。一次在线操作固定 Origin，凭据可轮换。远端 401/403 不触发业务请求重放，开放链接授权不走账号刷新。

公开入口为根通用类型与错误、`/personal`、`/enterprise`。企业运行时只导出 `createEnterpriseClient` 和 `normalizeEnterpriseOrigin`。`upload({ paths, dryRun })` 返回含显示路径、大小、修改时间和摘要的观察性计划，调用方不能注入原始 HTTP client 或可执行计划。CLI 渲染 SDK 的 planned 事件，每次调用仍传路径。文件发现、快照、提交和轮询仅由 SDK 维护。进度回调不阻塞业务，回调失败被隔离。`SagSdkError<UploadResult>` 保留脱敏元数据和部分回执。CLI 负责 JSON/NDJSON、退出码映射和进程信号注册。
