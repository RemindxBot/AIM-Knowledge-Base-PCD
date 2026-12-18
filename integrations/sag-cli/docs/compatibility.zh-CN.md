# 兼容性

[English](compatibility.md) | 简体中文

## 当前个人版组件

`@zleap-ai/sag-cli@0.11.0-local.2` 的运行时最低要求为 Node.js 20.19。组件固定使用外部 SDK `0.3.0`。已在 Windows、Node.js 24 和 npm 11 下验证构建、隔离安装、模拟接口和分组测试。依赖 Windows 文件权限的用例需在对应平台复验。最低 Node 版本、其他操作系统、实际平台授权和真实服务写入均需分别验证。详见[本地开发与调试](development.zh-CN.md)。

## 上游历史兼容性说明

以下资料沿用上游历史版本及其环境，范围以各段版本号为准。

| CLI   | Node.js | SAG            | Claude Code | Codex   |
| ----- | ------- | -------------- | ----------- | ------- |
| 0.5.x | >=20.19 | >=1.4.0 <2.0.0 | >=2.1       | >=0.145 |

该历史版本线使用 SAG 的根路径、就绪检查、认证、信源、文档、搜索、能力和 MCP 描述接口，并支持本地 Docker stdio MCP 验证以及 Codex、Claude Code 配置。它使用 MCP TypeScript SDK v2 自动协商协议，因此当前传统 SAG Python MCP Server 仍可使用；未来的 MCP `2026-07-28` Server 也不需要修改命令接口。个人版 Agent 接入使用本地 Docker stdio MCP；企业连接使用下文所述的 Streamable HTTP。

企业路径额外支持标准 `mcpServers` JSON 中的 Streamable HTTP 连接，以及 Codex、Claude Code 和 WorkBuddy 接入。公网地址默认要求 HTTPS；本机回环地址可使用 HTTP，其他可信内网 HTTP 需要用户显式传入 `--allow-insecure-http`。CLI 使用平台 JSON 中已有的 Bearer Header。

SAG Knowledge Skill 接受企业 HTTP 或 HTTPS Origin，并要求平台提供本版本引入的账号登录
和 Knowledge 路由。每个 Origin 只保存一种授权：浏览器批准的当前 SAG 账号，或用户粘贴的
开放链接 Token。后者继承开放链接当前的知识库范围、工具集合、生命周期和 API Key 轮换；同一
Origin 下的本地 Agent 共享它，不绑定设备。重复授权会覆盖此前凭据。开放链接 Token 失效时必须
失败并提示用户联系链接管理员，不能回退浏览器授权。

平台返回 `open_link_scope_empty`（HTTP 403）时，CLI 输出不可重试的
`PERMISSION_DENIED`（退出码 21），提示联系链接管理员添加有效知识库并恢复连接。
这是连接没有可用知识库，不是 Token 到期；CLI 不会重新授权或自动重试操作。
准确提示要求平台能够区分空范围与凭据无效；旧 CLI 仍会安全失败，但仅显示通用的权限拒绝提示。
显式扩大连接范围仍会由平台轮换 Token，接入方需要更新授权。

`skill prepare` 只在 SAG 的稳定包目录中覆盖一份最新 `sag-knowledge.zip`，具体安装目录由
执行命令的 Agent 自行选择。ZIP 不包含 Origin 或凭据；旧的受管 `skill install` 和
`skill update` 仍可兼容调用。Bundle 运行程序不能发起浏览器授权，Agent 必须使用管理员提供的
开放链接 Token。

每个 Origin 的唯一授权以明文保存在 `~/.sag/config.json`，配置采用原子写入，并且不会在输出
中暴露，并由所有调用 Bundle 运行程序的已安装 Agent 共享。

知识库操作要求平台启用对应功能。契约支持账号范围或指定知识库问答、写入时准确选择知识库，
并通过 `upload <path...>` 上传一个或多个普通文件，或目录第一层中受支持的文档。单个普通文件
保留原有的免确认流程；多个文件或任何目录必须先预览计划并取得明确确认。每个文件不得超过
25 MiB 与服务端限制中的较低值。契约还支持上传进度、带版本检查的重命名和可恢复删除。真实
Agent、浏览器和已部署平台的验收仍是相互独立的发布门禁。

`skill knowledge recent-documents` 还要求平台提供单知识库 recent endpoint。接口缺失返回
`ENDPOINT_NOT_FOUND`（退出码 11），需检查服务地址、代理路由和平台版本。CLI 不会用旧文档目录在客户端近似结果。问答请求会显式要求平台
返回引用 URL；旧平台即使省略 URL，答案仍然有效。当一条或多条引用缺少链接时，结果报告
`citationLinksComplete: false`。

`skill knowledge preview-link` 要求平台提供预览链接接口。它只为一个明确的已发布文档版本返回
HTTP/HTTPS 链接，支持内网主机及与 API 不同的预览端口或域名。链接在 30 分钟后过期；CLI 不会自动打开或续期。

知识问答使用 60 秒客户端期限，其他 Knowledge HTTP 请求继续使用 15 秒。超过期限返回可重试的
`REQUEST_TIMEOUT`；只有在取得可用 HTTP 响应前发生传输失败时才返回
`NETWORK_UNREACHABLE`。

重复上传恢复要求平台 Skill 路由接受 `overwrite_document_id`，并返回结构化的
`document_import_duplicate` 详情。旧平台路由可以报告首次冲突，但无法完成 Agent 确认后的
覆盖；CLI 不会回退为先删除再上传。

工具调用会读取 MCP 的 `readOnlyHint`、`destructiveHint` 等注解；缺少明确只读注解时，CLI 要求 `--yes` 后才执行。这是调用确认，不影响 Agent 在其自身会话中使用 MCP。

Dify 不在核心兼容矩阵中。其 Adapter、部署和验证矩阵在 v1.0 之后单独维护。

CLI 可以诊断未经验证的 SAG 版本，但不能把已知主版本不匹配显示为验证通过。

## 上游历史验证环境

| 日期       | CLI       | SAG   | Runtime      | 安装方式    | 结果 |
| ---------- | --------- | ----- | ------------ | ----------- | ---- |
| 2026-07-30 | 0.2.0-dev | 1.4.0 | Node.js 24.x | 本地 Docker | 通过 |

本地 Docker 验证覆盖 Profile、认证状态、Doctor、信源检查、文档就绪状态和搜索。认证材料只注入测试进程，不写入日志或 Fixture。

同时覆盖 Docker 发现、完整知识库和单信源 stdio MCP、SAG Python MCP SDK
`1.28.1` 的传统 MCP `2025-11-25` 协商，以及 Codex `0.145.0`、Claude Code
`2.1.220` 的真实添加、读取、状态和删除流程。验证后已清理临时 Agent 配置。

“已验证环境”表不覆盖浏览器批准、平台 Skill 路由、客户 Knowledge 内容或生产部署。

文件夹操作需要同期新增的平台 Skill 文件夹接口。读取复用 `LIST_DOCUMENTS`，写入和删除
预览复用 `WRITE_DOCUMENT`，并受开放连接当前知识库范围约束；涉及同步计划的删除仍要求
账号具有 `MANAGE_INTEGRATION`。指定文件夹上传会先核实路径，不支持时不会退回根目录。
覆盖保留原文档位置；文件夹本身不可恢复，文档恢复到根目录，停止同步计划也会停止其目录外
文档的更新。

## SDK 与 CLI 的版本关系

当前组件由 `npm ci` 安装 SDK `0.3.0`，不在本仓库单独发布 SDK。上游旧版 CLI `0.9.x` 对 SDK `0.1.0` 的依赖只用于理解历史版本。SDK 提供三个 Node.js 入口，支持 ESM、CommonJS 和 NodeNext。接口说明见 [SDK 文档](sdk/README.md)。
