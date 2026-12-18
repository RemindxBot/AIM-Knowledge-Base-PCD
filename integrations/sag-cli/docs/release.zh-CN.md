# 本地打包与安装验收

[English](release.md) | 简体中文

当前组件为 `@zleap-ai/sag-cli@0.11.0-local.2`，保留 `private: true`，依赖已发布的 SDK `0.3.0`。以下操作只生成和验证本地安装包，不会更新日常 CLI、远端分支或 npm 注册表。

## 生成候选包

在完整源码仓库的 `integrations/sag-cli` 目录执行。日常修改可使用[开发版入口](development.zh-CN.md)直接验证。需要安装验收或交付时再打包。

1. 核对 `package.json` 与 `package-lock.json` 根条目的版本一致，更新[变更记录](../CHANGELOG.md)。若要向其他人分发内容不同的新包，应先分配可区分的版本号。
2. 打包前将需要保留的同名历史包另存到 `artifacts/` 之外。首次检出先执行 `npm ci`，再执行 `npm run pack`。任一步失败均应停止。
3. `prepack` 触发一次构建，依次核对上游资源、生成 Skill ZIP、编译 TypeScript 入口。打包脚本自动建立 `artifacts/`，先在临时目录归档，逐项核对文件清单与 SHA-256 后才替换同名包。
4. 记录成功时输出的文件名与 SHA-256。失败后旧包可能仍在，不能仅凭文件存在判断打包成功。

在组件目录使用 PowerShell 复核摘要。

```powershell
$version = (Get-Content -LiteralPath ./package.json -Raw -Encoding utf8 | ConvertFrom-Json).version
$archive = (Get-Item -LiteralPath "./artifacts/zleap-ai-sag-cli-$version.tgz" -ErrorAction Stop).FullName
Get-FileHash -LiteralPath $archive -Algorithm SHA256
```

包中应包含 `dist/cli.js`、`dist/cli.d.ts`、`dist/skill-cli.cjs`、`dist/sag-knowledge.zip`、配套的原版 Skill 资源和 MCP 说明、使用文档、包清单与[许可证](../LICENSE)。源码映射、已安装依赖、测试脚本和旧包均留在包外。安装时仍需通过 npm 注册表或本机缓存取得声明的运行依赖。

## 隔离安装验证

在 Windows 上沿用上面的 PowerShell 会话。以下示例使用新的临时安装目录，保持全局命令和默认配置不变。若只收到安装包，将 `$archive` 设为该包的绝对路径，先比对交付者提供的摘要，执行到版本核对即可。后续模拟测试需要完整源码及对应构建结果。

```powershell
$install = Join-Path ([IO.Path]::GetTempPath()) ("sag-cli-" + [guid]::NewGuid().ToString("N"))
if (Test-Path -LiteralPath $install) { throw '请使用新目录' }
npm.cmd install --prefix $install --ignore-scripts --no-save --no-package-lock $archive
if ($LASTEXITCODE -ne 0) { throw '隔离安装失败' }
$entry = Join-Path $install 'node_modules/@zleap-ai/sag-cli/dist/cli.js'
node $entry --json version
if ($LASTEXITCODE -ne 0) { throw 'CLI 版本核对失败' }
node ./tests/chain.mjs $entry
if ($LASTEXITCODE -ne 0) { throw '模拟链路检查失败' }
```

核对实际版本和模拟结果。测试会将安装入口的包名、版本及主程序散列与组件构建结果比较。具备完整源码仓库时，可继续执行 `npm.cmd test -- $entry` 运行回归组。模拟测试和真实服务、平台、Agent 联调结果应分别记录。

交接时一并保留源码版本、安装包摘要、测试结果和未覆盖项。需要恢复旧安装时，使用已保存且校验通过的原包。对外分发前复核适用的第三方声明，避免夹带凭据、本地配置和用户数据。
