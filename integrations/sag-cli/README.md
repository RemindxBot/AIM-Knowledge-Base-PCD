# SAG 个人版 CLI

简体中文 | [English](README.en.md) · [Agent 使用指南](docs/sag-personal-agent.zh-CN.md) · [变更记录](CHANGELOG.md)

本组件在 AIM Knowledge Base 仓库的 `integrations/sag-cli/` 中独立开发。它提供个人版知识库检索、原文追读、图片保存和文档管理命令。**平时直接修改 `src/`，构建后运行 `dist/cli.js`。** 安装包用于交付或验证安装，构建不会替换日常的 `sag` 命令。

## 从源码开始

在 SAG 仓库根目录打开终端。开发验证使用 Node.js 24、npm 11，运行时最低要求为 Node.js 20.19。PowerShell 若限制执行 `npm.ps1`，可将命令中的 `npm` 换为 `npm.cmd`。

```sh
cd integrations/sag-cli
npm ci
npm run build
node ./dist/cli.js --json version
node ./dist/cli.js search --help
```

| 何时执行 | 命令 | 结果 |
| --- | --- | --- |
| 首次检出或锁文件变化后 | `npm ci` | 按锁文件安装运行及开发依赖 |
| 修改 TypeScript 或模板后 | `npm run build` | 校验上游资源、生成内置 ZIP、编译当前源码 |
| 构建后验证变更 | `npm test` | 执行常规、设备和模拟链路测试。完整回归需要同级 `dsh-kg` 插件源码 |
| 交付或验收安装包时 | `npm run pack` | 自动构建一次，检查包内文件并输出到 `integrations/sag-cli/artifacts/` |

首次构建会从固定的官方发行包恢复两份运行脚本和一个类型声明，并验证完整性。离线时先备好 npm 依赖缓存，设置 `SAG_CLI_UPSTREAM_TGZ` 指向官方 `0.11.0` 原包。以后可复用校验通过的资源。无需重新还原源码或安装旧 CLI。

## 选择实际运行的入口

| 工作目录 | 查看版本 |
| --- | --- |
| SAG 仓库根目录 | `node ./integrations/sag-cli/dist/cli.js --json version` |
| 组件目录 | `node ./dist/cli.js --json version` |
| 独立安装前缀 | `node ./node_modules/@zleap-ai/sag-cli/dist/cli.js --json version` |

若只收到 `.tgz`，按[隔离安装步骤](docs/release.zh-CN.md)装入新的临时目录。安装时需要 npm 注册表或缓存中的运行依赖。先核实入口、版本与子命令帮助，再使用 PATH 上的 `sag`。旧版 `0.11.0-local.1` 可能缺少 `read-chunk` 等命令。

## 自动连接本机 SAG

先启动 SAG。在组件目录执行下面的命令，CLI 会查找本机服务并识别登录方式。使用默认连接时无需创建配置。已有授权仍有效就可以直接执行查询。

```sh
node ./dist/cli.js --json auth status
```

若 `data.authenticated` 为 `false` 或会话已失效，请在实际运行 CLI 的系统账号下执行 `node ./dist/cli.js auth login`。

- **名称登录**　输入 SAG 界面中已有的准确名称。也可以使用 `auth login --name "已有的 SAG 名称"`。输错名称可能让服务端改名已有本地用户。
- **密码登录**　在 SAG 页面核对目标账号并批准设备。用 `auth login --no-browser` 可手动打开网站。若服务未发布授权地址，追加 `--web-url` 和该实例提供的完整设备审批页地址。
- **核对身份**　再运行 `auth status` 查看 `data.user.id`。同一电脑和系统用户下，CLI 会按服务地址和接口复用个人会话。桌面端、DSH 或其他 Agent 切换账号不会自动切换 CLI 身份。要切换 SAG 账号，先执行 `auth logout` 再登录，或分别选用已授权的配置。端口变化或授权被撤销后可能需要重新登录。

**可选配置**　若运行多个实例或需要固定账号，可用 `--url http://127.0.0.1:8000` 指定实际地址，或通过 `profile add work http://127.0.0.1:8000 --auth-mode device` 建立命名配置。本机名称登录使用 `--auth-mode legacy`。命名配置下登录和后续操作都使用 `--profile work`。每个账号独立授权，不要共享会话文件。SAG 服务端决定哪些知识库向哪些账号开放。

## 验证查询

在组件目录运行 `node ./tests/chain.mjs`，可用合成数据验证 12 项能力。该测试使用临时配置及本机模拟服务。

以下例子使用已授权的个人版连接。将 `A` 替换为库列表中唯一匹配的 ID，把 `C1` 替换为同库命中的分块 ID。

```sh
node ./dist/cli.js --json source list
node ./dist/cli.js --json search "标签说明" --source A
node ./dist/cli.js --json read-chunk --source A --chunk C1
```

先核对退出码为 0、`schema="sag.cli.v1"` 且 `ok=true`，再读取 `data`。只引用已核对的原文。保存图片和写操作须获得相应授权。命令示例、写入条件、任务跟踪及错误处理见[个人版 Agent 使用指南](docs/sag-personal-agent.zh-CN.md)。

## 让 Agent 使用 CLI

从仓库根目录直接指定 `skills/sag-cli/SKILL.md`，例如“请读取 skills/sag-cli/SKILL.md，用本项目的个人版 CLI 只查装配样册，给出标签要求和原文出处”。只有安装包时，可将包内 `docs/sag-personal-agent.zh-CN.md` 和已安装的入口路径一起交给 Agent。

若希望 Codex 在本项目自动发现该 Skill，可在**仓库根目录**使用以下 PowerShell 命令。它只复制项目文件，不改全局配置。遇到已有副本先比较内容。

```powershell
$source = Get-Item -LiteralPath './skills/sag-cli/SKILL.md' -ErrorAction Stop
$target = './.agents/skills/sag-cli'
if (Test-Path -LiteralPath $target) { throw '请先核对已有项目副本' }
New-Item -ItemType Directory -Path $target -ErrorAction Stop | Out-Null
Copy-Item -LiteralPath $source.FullName -Destination $target -ErrorAction Stop
```

在该项目新开会话，核对可用技能列表。自动发现表示宿主能列出该技能，实际选用仍取决于请求。后续更新源文件后同步本地副本。使用 `kg_*` 插件时沿用 `kg-knowledge-qa`。账号 Knowledge API 与已连接的 MCP 分别参见 [sag-knowledge](skill/SKILL.md) 和 [sag-mcp](skills/sag-mcp/SKILL.md)。本组件保留这两套原包资源。

## 排查常见问题

| 现象 | 检查方法 |
| --- | --- |
| 入口不存在或缺少命令 | 在源码组件中先构建，再用显式入口查版本和 `--help`，检查是否误用了旧安装 |
| 无法准备运行资源 | 核实原包版本、网络或缓存。摘要不符时换回正确原包，保留校验 |
| 插件兼容测试失败 | 检查同级 `integrations/dsh-kg` 及其源码版本，避免跳过测试 |
| 连接失败、权限不足或库名重复 | 核对授权服务、当前身份和目标库。不要改用其他账户、放宽范围或重发写入 |
| 需要测试安装效果 | 先保留旧包，再按[隔离安装步骤](docs/release.zh-CN.md)核对新包散列和实际入口 |

## 来源与验证范围

本地 `0.11.0-local.2` 基于官方 `@zleap-ai/sag-cli@0.11.0` 发行包。最初从源码映射恢复 92 个 TypeScript 文件，补齐 4 个导出模块，随后扩展个人版命令、添加测试及独立构建流程。SDK `0.3.0` 是外部依赖。上游完整开发工作区和部分类型声明未还原。构建与模拟回归通过，历史严格类型检查仍有 93 条诊断。模拟结果不能代替真实服务、生产写入和各宿主的独立验证。

沿用 [MIT 许可证](LICENSE)，Copyright (c) 2026 sag contributors。详见[开发](docs/development.zh-CN.md)、[架构](docs/architecture.zh-CN.md)、[兼容性](docs/compatibility.zh-CN.md)、[SDK](docs/sdk/README.md) 和[安全说明](SECURITY.md)。
