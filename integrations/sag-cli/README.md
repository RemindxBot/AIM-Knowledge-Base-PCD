# SAG 个人版 CLI

[English](README.en.md) · [检索与文档操作](docs/sag-personal-agent.zh-CN.md)

Codex 和 Claude Code 从终端直接运行 `sag`，读取 JSON 结果。请使用此仓库的构建或它生成的安装包。npm 注册表中的同名上游发行版可能提供不同命令。

## 从源码运行

在仓库的 `integrations/sag-cli` 目录下使用 Node.js 24 和 npm。若 PowerShell 禁止运行 `npm.ps1`，可改用 `npm.cmd`。

```sh
npm ci --ignore-scripts
npm run build
node ./dist/cli.js --json version
node ./dist/cli.js --json auth status
```

在 Windows 上，后端启动时会写入 `%APPDATA%\AIM-KB\connection.json`。CLI 和 DSH 插件共用这份文件自动发现本机服务。CLI 只读取 `apiUrl`，不会使用插件的访问令牌。请勿分享此文件。

启动本机 SAG 后检查授权。未登录时，由用户在同一系统账号下运行 `node ./dist/cli.js auth login`。本地模式输入已有用户名，密码模式在浏览器批准设备。若需要手动打开审批页，使用 `--no-browser`。执行 `auth status` 核对身份后再查询。更换桌面账号不会自动切换 CLI 身份。

```sh
node ./dist/cli.js --json source list
node ./dist/cli.js --json search "标签说明" --source A
node ./dist/cli.js --json read-chunk --evidence-ref REF
```

将 `A` 替换为已核对的库 ID，将 `REF` 替换为同次检索返回的 `evidence_ref`。业务命令返回退出码 0、`schema="sag.cli.v1"` 且 `ok=true` 时读取 `data`。

## 让 Agent 调用

在仓库根目录可以直接要求 Agent 读取 `skills/sag-cli/SKILL.md`。构建时会把同一份说明复制到 `dist/skills/sag-cli/SKILL.md`，随安装包交付。若希望自动发现，将 `sag-cli` 技能目录复制到目标项目的 `.agents/skills/`（Codex）或 `.claude/skills/`（Claude Code），并检查 Agent 有权运行 Node.js 和访问目标服务。

## 开发与交付

| 命令 | 用途 |
| --- | --- |
| `npm run typecheck` | 严格检查 TypeScript |
| `npm run pack` | 构建并核对归档文件和内容，输出至 `artifacts/` |
| `npm test` | 验证当前构建、个人版操作和跨组件引用兼容性，需同级 `dsh-kg` 源码 |
| `npm run test:pack` | 在临时目录安装刚生成的包，验证入口、Skill 和模拟知识库流程 |

在其他项目中用 `npm install --no-save --ignore-scripts <本地安装包路径>` 安装，随后使用 `node ./node_modules/@zleap-ai/sag-cli/dist/cli.js`。构建和测试均不会替换全局命令。

本组件基于 `@zleap-ai/sag-cli@0.11.0` 的发行源码映射，保留[上游 MIT 许可](LICENSE)。SDK 版本由本组件的锁文件固定。
