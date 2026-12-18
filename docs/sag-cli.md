# 让 Codex 和 Claude Code 使用个人版 SAG

[English](sag-cli.en.md) · [构建与测试](../integrations/sag-cli/README.md) · [个人版 Skill](../skills/sag-cli/SKILL.md)

两款 Agent 都能直接执行同一条 CLI 命令。请先启动 SAG，并确认运行 Agent 的系统账号可以访问它。

## 构建与登录

在仓库根目录使用 Node.js 24 和 npm。Windows 下可用 `npm.cmd`。

```sh
npm --prefix integrations/sag-cli ci --ignore-scripts
npm --prefix integrations/sag-cli run build
node ./integrations/sag-cli/dist/cli.js --json version
node ./integrations/sag-cli/dist/cli.js --json auth status
```

若尚未授权，由用户运行 `node ./integrations/sag-cli/dist/cli.js auth login`。名称登录请使用已有的准确名称，密码登录请在浏览器核对账号并批准设备。再次运行 `auth status` 检查 `data.authenticated` 和 `data.user.id`。如有多个实例或账号，始终使用相同的 `--url` 或 `--profile`。

## 调用 Skill

可以在仓库根目录直接输入下面的请求。

> 请读取 skills/sag-cli/SKILL.md，用项目内个人版 CLI 搜索“装配样册”库中的标签要求，追读原文并给出出处。只读，不修改知识库。

若希望自动发现，在目标项目中按需复制技能目录。两个宿主使用同一份 [SKILL.md](../skills/sag-cli/SKILL.md)，已有同名文件时先核对内容。

| 宿主 | 项目内的目标文件 |
| --- | --- |
| [Codex](https://developers.openai.com/codex/skills/) | `.agents/skills/sag-cli/SKILL.md` |
| [Claude Code](https://code.claude.com/docs/en/skills) | `.claude/skills/sag-cli/SKILL.md` |

在新会话中使用 `$sag-cli` 或 `/sag-cli`。Agent 需要能执行 Node.js 并访问 SAG。不要把令牌粘贴进对话、Skill 或仓库。

## 在其他项目中使用

1. 在本仓库运行 `npm --prefix integrations/sag-cli run pack`，取得 `integrations/sag-cli/artifacts/` 下的本地 `.tgz`。
2. 在目标项目运行 `npm install --no-save --ignore-scripts <安装包路径>`，用 `node ./node_modules/@zleap-ai/sag-cli/dist/cli.js --json version` 核对入口。
3. 从 `node_modules/@zleap-ai/sag-cli/dist/skills/sag-cli/` 复制上述 Skill。用相同入口检查登录，再按[个人版操作指南](../integrations/sag-cli/docs/sag-personal-agent.zh-CN.md)检索和核对引用。
