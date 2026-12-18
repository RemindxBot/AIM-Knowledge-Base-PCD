# 个人版 CLI 构建与验收

在 `integrations/sag-cli` 目录使用 Node.js 24 和 npm 11。运行程序的最低 Node 版本以 `package.json` 为准。Windows PowerShell 若限制运行 `npm.ps1`，可用 `npm.cmd` 执行下列命令。

| 命令 | 用途 |
| --- | --- |
| `npm ci` | 按锁文件安装依赖，需包含开发依赖 |
| `npm run build` | 准备资源并编译 `src/app/full-cli/main.ts`，输出 `dist/cli.js` |
| `npm test` | 运行常规、设备和模拟链路测试。先构建，并保留同级 `integrations/dsh-kg` 的源码 |
| `npm run pack` | 通过 `prepack` 构建一次，再核对实际归档内容和散列。验收通过后输出到 `artifacts/` |

只需打包时，在新副本中执行 `npm ci` 和 `npm run pack` 即可。外层命令应启用 npm 生命周期脚本。重复打包会替换同名版本的安装包，保留其他版本。归档失败时以进程退出码为准。

## 资源来源

首次构建通过 npm 获取 `@zleap-ai/sag-cli@0.11.0`，优先使用 npm 缓存。需要能访问官方 npm 注册表，或已备好缓存或原包。用 [assets.json](assets.json) 中的 SHA-512 核对整个包，再按 SHA-256 只恢复三个文件。

- `dist/cli.d.ts`
- `dist/skill-cli.cjs`
- `skill/scripts/sag-knowledge.cjs`

两个 CJS 的内容不同。构建时还会校验 `skill/manifest.json` 中的脚本摘要。按固定清单、顺序及时间生成 `dist/sag-knowledge.zip`，解压后逐项核对 9 个文件。修改模板文件集时同步更新清单和打包检查。原包的主程序不参与构建。保留原许可及适用的第三方声明。

## 离线复验

依赖需提前缓存在当前 npm 缓存中。另备经校验的官方原包，放在组件之外。以下为 PowerShell 示例，替换示例中的原包路径。在独立终端运行，结束后关闭该终端。

```powershell
$env:SAG_CLI_UPSTREAM_TGZ = (Get-Item -LiteralPath (Join-Path $HOME 'Downloads/zleap-ai-sag-cli-0.11.0.tgz') -ErrorAction Stop).FullName
npm.cmd ci --offline
npm.cmd run pack
```

显式指定原包时始终校验该文件，损坏或版本不符会终止本次打包。未指定原包时，可直接复用本地已校验的三个文件。调试用 `dist/cli.js.map` 不进入安装包。

## 验证安装入口

使用 `node tests/chain.mjs` 单独运行本地模拟链路。需要验证隔离安装版时，将其 `dist/cli.js` 的绝对路径作为唯一参数传给 `node tests/chain.mjs` 或 `npm test --`。测试入口会校验包名、版本和主程序散列。隔离安装及模拟服务使用临时目录，避免指向日常 CLI 和真实知识库。
