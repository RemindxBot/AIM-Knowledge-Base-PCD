# 个人版 CLI 本地开发与调试

[English](development.md) | 简体中文

## 构建源码

在仓库的 `integrations/sag-cli` 下使用 Node.js 24 和 npm 11。包清单声明的最低运行版本为 Node.js 20.19。若 PowerShell 限制运行 `npm.ps1`，可改用 `npm.cmd`。以下开发流程依赖源码目录中的构建脚本和测试文件。只有安装包时，使用安装目录中的 `dist/cli.js` 并参阅[命令说明](../README.md)。

```sh
npm ci
npm run build
node ./dist/cli.js --json version
node ./dist/cli.js --help
```

首次检出或锁文件变化时运行 `npm ci`。修改 `src/` 中的 TypeScript 后重新构建，直接调用生成的入口即可验证改动，日常安装的 `sag` 保持不变。需要验证安装流程时再[打包](release.zh-CN.md)。

构建时会校验来自官方 `@zleap-ai/sag-cli@0.11.0` 的三个文件，可复用本地已核验的资源或通过 npm 获取指定原包。离线构建应先备齐依赖缓存，将 `SAG_CLI_UPSTREAM_TGZ` 设为已核验官方原包的绝对路径，依次执行 `npm ci --offline` 和 `npm run build`。构建会编译本地源码并重新生成 Skill ZIP。需要修改时编辑源码或模板，避免直接改生成物。

## 使用合成数据测试

完成构建后，可按需选择单项测试、模拟业务链路或全量回归。

```sh
node --test ./tests/search-display.test.mjs
node ./tests/chain.mjs
npm test
```

模拟链路用隔离配置和回环地址覆盖 12 项能力。全量回归先以并发数 2 执行常规组，再串行执行 7 个设备测试文件，最后运行模拟链路。请保留同级 `integrations/dsh-kg` 源码，以验证证据引用的双向兼容性。设备组涉及原生文件权限，记录测试系统和任何平台限制。

`npm test --` 后可传入隔离安装版 `dist/cli.js` 的绝对路径作为唯一参数。只运行某一测试文件时使用 Node 测试入口。构建采用 esbuild 转译，严格类型检查需单独验证，原包缺失的部分类型声明尚未还原。

## 本地断点调试

通过生成的入口启动 Node Inspector。

```sh
node --inspect-brk ./dist/cli.js --help
```

从调试器连接本机回环端口 9229，在生成文件中设置断点后继续运行。外部映射 `dist/cli.js.map` 仅留在本机，部分调试器需要手动关联映射文件。调试会话应避免暴露真实凭据。

## 核对已授权的服务

以下为使用已有测试配置查询授权知识库的示例。先确认目标服务和身份，用列表中的真实目标库 ID 替换示意值 `A`，用该次命中的分块 ID 替换 `C1`。配置不存在或目标有歧义时先停止。

```sh
node ./dist/cli.js profile show aim-local
node ./dist/cli.js --profile aim-local --json auth status
node ./dist/cli.js --profile aim-local --json source list
node ./dist/cli.js --profile aim-local --json search "sample label" --source A --top-k 5
node ./dist/cli.js --profile aim-local --json read-chunk --source A --chunk C1
```

联合检查进程退出码、`schema`、`ok` 和返回的 ID。限定库检索没有结果时仍须保留原范围。证据引用、续读、图片处理与写入授权见[个人版 Agent 指南](sag-personal-agent.zh-CN.md)。

本地旧式登录通过用户名和操作系统凭据存储工作，设备配置使用服务端指定的授权流程。经授权需要登录时先查看 `node ./dist/cli.js auth login --help`。只读排查无需变更用户配置。服务端拒绝访问时应停止。

## 可选的 MCP 与 Agent 调试

个人版 HTTP 检索可独立运行。仅在专门测试 Docker stdio MCP 和已配置的宿主时使用以下检查。

```sh
docker ps
node ./dist/cli.js --json mcp test
node ./dist/cli.js agent connect codex --dry-run
```

自动发现存在歧义时，给 `mcp test --container` 传入已核实的容器名。预览可能连接所选服务，实际应用配置会修改 Agent 宿主，需要单独授权。

企业 MCP 使用独立的 Streamable HTTP 连接。经授权调试时，可先用 `node ./dist/cli.js mcp connect --help` 查看交互导入和预览选项。避免将连接 JSON、访问密钥写入示例、终端历史或日志。

## 配置位置与故障排查

| 系统 | 个人版默认配置文件 |
| --- | --- |
| macOS | `~/Library/Application Support/sag-cli/config.yaml` |
| Linux | `$XDG_CONFIG_HOME/sag-cli/config.yaml` 或 `~/.config/sag-cli/config.yaml` |
| Windows | `%APPDATA%\sag-cli\config.yaml` |

`SAG_CLI_CONFIG` 可用绝对路径指定配置文件，单独设置它无法隔离系统凭据存储。个人 Agent 状态使用同目录的 `managed-connections.yaml`，企业 MCP 另行管理连接和状态。自动化验证优先使用合成配置和模拟测试。

| 现象 | 核对方法 |
| --- | --- |
| 版本错误或命令缺失 | 重新构建，直接运行指定文件。使用 PATH 中的程序前核对实际路径、版本和子命令帮助 |
| 完整性校验失败 | 核实官方原包版本、SHA-512 和逐文件散列，不要为绕过错误而更改预期摘要 |
| 认证失败 | 核对配置和目标服务，检查环境变量是否覆盖选择，避免输出变量值 |
| 搜索无结果 | 核实知识库 ID，使用 `document status` 查看指定文档的处理和发布状态 |
| 找不到 Docker 或 Agent | 仅在测试 MCP 或 Agent 时检查容器和选定宿主 |
| 写入结果未知 | 沿用原操作键和任务 ID 查询，避免更换操作键或重复写入 |
