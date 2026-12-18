# 网盘文件分享

以下命令使用 Skill 自带程序 `node scripts/sag-knowledge.cjs`；正式 CLI 使用 `sag`。
每条命令附加 `--output ndjson`，按返回 ID 继续操作，不猜测 ID、版本或目标。

## 先区分两种授权

来源分享链接允许匿名查看、读取、预览和下载，不读取本地账号、不运行 `auth status`。
管理分享、保存到网盘和导入知识库使用已配置的开放链接，写入代表**令牌所属账号**。
执行 `skill files shares capabilities` 查看 `owner_user_id`、`publication_id` 和可用操作；
未配置授权时返回空操作。它不能证明某个未列出的目标可写。

分享管理要求默认关闭的 `manage_file_shares` 能力、已授权来源空间，以及账号是空间创建者。
可管理该账号在此空间创建的所有分享，包括网页创建的分享。关闭开放链接或管理能力，不会
撤销已经发出的独立分享链接；需要停止访客访问时显式撤销分享。
保存要求目标空间的 `manage_files`；导入要求目标知识库的 `import_files_to_knowledge`
和 `write_document`。只授权知识库的链接也可以接收导入，不要求目标令牌能访问来源空间。

## 匿名浏览、读取和下载

优先将完整分享链接写入受保护文件，通过 `--share-url-file <path>` 输入，或经 stdin 输入
并使用 `--share-url-stdin`。也支持 `--share-url <url>`，三者只选一个，不把令牌放进日志。

```bash
node scripts/sag-knowledge.cjs skill files shares inspect --share-url-file /private/share-url.txt --output ndjson
node scripts/sag-knowledge.cjs skill files shares inspect --share-url-file /private/share-url.txt --folder <folder-id> --offset 0 --limit 100 --output ndjson
node scripts/sag-knowledge.cjs skill files shares read --share-url-file /private/share-url.txt --file <file-id> --expected-version <version> --offset 0 --output ndjson
node scripts/sag-knowledge.cjs skill files shares preview --share-url-file /private/share-url.txt --file <file-id> --output ndjson
node scripts/sag-knowledge.cjs skill files shares download --share-url-file /private/share-url.txt --file <file-id> --output-path ./received.txt --output ndjson
```

`inspect` 按服务端分页逐层浏览；只进入用户选择范围。`read` 读取有界文本块，版本来自
`inspect`，按返回的下一偏移读取后续内容。`preview` 对 PDF、图片返回短期预览 URL；
文本使用 `read`，其他格式下载查看。下载一次一个文件，流式写入，拒绝覆盖已有路径。
收到过期、撤销或资源不可用错误时停止，不尝试绕过权限。

## 创建、列出、轮换和撤销

```bash
node scripts/sag-knowledge.cjs skill files shares create --space <space-id> --name <name> --file <file-id> --expires-in 7d --dry-run --output ndjson
node scripts/sag-knowledge.cjs skill files shares create --space <space-id> --name <name> --folder <folder-id> --expires-in 7d --yes --output ndjson
node scripts/sag-knowledge.cjs skill files shares list --space <space-id> --output ndjson
node scripts/sag-knowledge.cjs skill files shares rotate --space <space-id> --share-id <share-id> --etag <etag> --yes --output ndjson
node scripts/sag-knowledge.cjs skill files shares revoke --space <space-id> --share-id <share-id> --etag <etag> --yes --output ndjson
```

重复 `--file` 选择多个文件，或者单独用 `--folder`，不能混用。有效期支持 `1d/7d/30d`，
默认 `7d`。创建的 `--dry-run` 只检查本地参数，不验证服务端授权，不创建分享。
创建和轮换仅成功时返回一次 `share_url`；按用户要求交付完整链接，不提取或单独输出令牌。
创建响应丢失时先 `list` 确认，不能自动重复创建；确需新链接时取得当前 ETag 后显式 `rotate`。
轮换立即使旧链接失效，不延长有效期。撤销不删除接收者已有副本。版本冲突时重新列出并
确认当前对象，不自动套用新 ETag。用户已明确确认对应操作和范围即可传 `--yes`。

## 保存与导入

先选择当前开放链接可写目标；需要子目录时传目标资源 ID：

```bash
node scripts/sag-knowledge.cjs skill files shares targets --kind drive --output ndjson
node scripts/sag-knowledge.cjs skill files shares targets --kind knowledge --output ndjson
node scripts/sag-knowledge.cjs skill files shares targets --kind drive --resource-id <space-id> --parent-folder <folder-id> --output ndjson
```

省略 `--parent-folder` 列目标根下的子目录，省略 `--target-folder` 写入目标根。
保存和导入要求来源与目标 Origin 完全一致；跨实例在请求发出前拒绝，不能借用来源令牌写入。
先预检选定的源文件或目录及目标，向用户说明实际条目和不支持项：

```bash
node scripts/sag-knowledge.cjs skill files shares save --share-url-file /private/share-url.txt --folder <source-folder-id> --target-space <space-id> --request-key <stable-key> --dry-run --output ndjson
node scripts/sag-knowledge.cjs skill files shares save --share-url-file /private/share-url.txt --folder <source-folder-id> --target-space <space-id> --request-key <stable-key> --yes --wait --timeout 60 --output ndjson
node scripts/sag-knowledge.cjs skill files shares import --share-url-file /private/share-url.txt --file <file-id> --knowledge-base <knowledge-base-id> --request-key <stable-key> --dry-run --output ndjson
node scripts/sag-knowledge.cjs skill files shares import --share-url-file /private/share-url.txt --file <file-id> --knowledge-base <knowledge-base-id> --request-key <stable-key> --yes --wait --timeout 60 --output ndjson
```

`--dry-run` 调用预检，不创建任务。正式提交必须保留同一个稳定请求键；一次不同的用户操作
使用新的键。用户已明确要求对这些条目和目标执行时无需重复确认，但不能擅自扩大范围。
保存产生独立副本，包括所选目录中的空子目录。导入跳过不支持的格式；已有同源导入可能被
复用，不把“原文件已接收”报告为“知识库已发布”。只有 `published_version_id` 非空才已发布。

## 回执、丢失响应和停止等待

```bash
node scripts/sag-knowledge.cjs skill files shares receipts --kind save --output ndjson
node scripts/sag-knowledge.cjs skill files shares receipts --kind import --share-id <share-id> --output ndjson
node scripts/sag-knowledge.cjs skill files shares status --kind save --request-key <stable-key> --output ndjson
node scripts/sag-knowledge.cjs skill files shares status --kind import --receipt-id <receipt-id> --wait --timeout 60 --output ndjson
```

回执只覆盖当前开放链接提交且目标仍在当前授权范围内的任务，不能列出同账号其他链接或
网页提交的历史。查询不需要来源分享令牌。受理响应丢失后先按请求键查询；未确认结果前
不能换键重提。回执已经存在时用 `status` 继续，而不是重新保存或导入。
`--wait` 最长 3600 秒；超时或 Ctrl-C 只停止等待，不取消服务端任务。保留回执继续查询。
来源分享到期或撤销会阻止新的接收请求，已受理任务按固定选择继续；目标授权撤销会阻止
后续写入。不能把任务被受理、命令退出成功或文件接收完成当作整个任务完成。
