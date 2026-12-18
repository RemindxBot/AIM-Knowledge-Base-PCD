# SAG personal CLI

[简体中文](README.md) | English · [Agent guide in Chinese](docs/sag-personal-agent.zh-CN.md) · [Changelog](CHANGELOG.md)

This component lives in `integrations/sag-cli/` in the AIM Knowledge Base repository. It supports scoped search, reading source passages, saving images and managing authorized documents. **Edit the TypeScript in `src/`, rebuild and run `dist/cli.js` directly.** Building leaves the installed `sag` command unchanged.

## Develop from source

Start at the SAG repository root. The development environment uses Node.js 24 and npm 11. The declared minimum runtime is Node.js 20.19. On Windows, use `npm.cmd` if PowerShell blocks `npm.ps1`.

```sh
cd integrations/sag-cli
npm ci
npm run build
node ./dist/cli.js --json version
node ./dist/cli.js search --help
```

| When | Command | Result |
| --- | --- | --- |
| After checkout or a lockfile change | `npm ci` | Install locked runtime and development dependencies |
| After editing code or templates | `npm run build` | Verify assets, generate the Skill ZIP and compile the local entry point |
| After building | `npm test` | Run regular, device and loopback tests. Keep the sibling `dsh-kg` sources for the compatibility test |
| For distribution or an install test | `npm run pack` | Build once and verify the archive under `integrations/sag-cli/artifacts/` |

The first build retrieves two runtimes and a type declaration from the pinned official package. For offline use, populate the npm dependency cache and set `SAG_CLI_UPSTREAM_TGZ` to the official `0.11.0` archive. Builds can reuse verified assets. The editable sources already belong to this component.

## Check the entry point

| Working directory | Check |
| --- | --- |
| Repository root | `node ./integrations/sag-cli/dist/cli.js --json version` |
| Component directory | `node ./dist/cli.js --json version` |
| Isolated npm install prefix | `node ./node_modules/@zleap-ai/sag-cli/dist/cli.js --json version` |

For a standalone `.tgz`, follow the [isolated install instructions](docs/release.md). Installation requires access to runtime dependencies through npm or its cache. Before using `sag` from PATH, verify the executable, version and relevant command help. Older `0.11.0-local.1` installations may lack `read-chunk` and other commands.

## Connect to local SAG automatically

Start SAG and run `node ./dist/cli.js --json auth status` in the component directory. The CLI discovers the local endpoint and authentication mode without a profile. An authorized CLI session can be used immediately.

If `data.authenticated` is false or the session has expired, run `node ./dist/cli.js auth login` under the OS account that runs the CLI.

- **Local login** Enter the exact existing SAG name, or pass `--name "existing SAG name"`. An incorrect name can rename an existing local user.
- **Password login** Approve the device in SAG under the intended account. Use `--no-browser` to open the approval page manually. If the service omits the approval address, pass `--web-url` with the full approval page URL for this instance.
- **Account changes** Check `data.user.id` with `auth status`. The CLI reuses the session for that endpoint and API. Switching accounts in the desktop app, DSH or another agent leaves the CLI session unchanged. Use `auth logout` and sign in again to change accounts. A new port or revoked session may require fresh authorization.

For multiple instances or accounts, optionally select the actual local address with `--url http://127.0.0.1:8000`, or create a named profile with `profile add work http://127.0.0.1:8000 --auth-mode device`. Choose `--auth-mode legacy` for local name login. Use the same `--profile work` for login and subsequent commands. Keep session files separate. SAG controls which libraries each user can see.

## Verify a query

Run `node ./tests/chain.mjs` inside the built component to exercise 12 capabilities with synthetic data and a loopback server.

The following examples require an existing authorized personal connection. Replace `A` with the unique source ID matching the requested library. Use a chunk ID from that library in place of `C1`.

```sh
node ./dist/cli.js --json source list
node ./dist/cli.js --json search "label instructions" --source A
node ./dist/cli.js --json read-chunk --source A --chunk C1
```

Read `data` after confirming exit code 0, `schema="sag.cli.v1"` and `ok=true`. Cite the verified text and its source. Saving an image or changing data requires authorization for that action. See the [personal CLI guide](docs/sag-personal-agent.zh-CN.md) for evidence, permissions and job tracking.

## Project Skill

From the repository root, ask the Agent to read `skills/sag-cli/SKILL.md` and use the personal CLI to answer a question within a named library, citing the original passage. If only an installed package is available, supply its `docs/sag-personal-agent.zh-CN.md` and the verified CLI entry path.

For Codex project discovery, run the following in PowerShell at the **repository root**. It leaves global configuration unchanged. Compare existing copies before updating.

```powershell
$source = Get-Item -LiteralPath './skills/sag-cli/SKILL.md' -ErrorAction Stop
$target = './.agents/skills/sag-cli'
if (Test-Path -LiteralPath $target) { throw 'Check the existing project copy first' }
New-Item -ItemType Directory -Path $target -ErrorAction Stop | Out-Null
Copy-Item -LiteralPath $source.FullName -Destination $target -ErrorAction Stop
```

Start a new project session and check the available skills. Discovery does not guarantee selection for every request. Refresh the copy after source changes. Requests explicitly using the `kg_*` plugin belong to `kg-knowledge-qa`. For the account Knowledge API or a connected MCP server, see [sag-knowledge](skill/SKILL.md) or [sag-mcp](skills/sag-mcp/SKILL.md) respectively.

## Troubleshooting

- For a missing command, rebuild in the source checkout and inspect the explicit entry point with `--help`.
- If asset checks fail, verify the archive version, connectivity and cache. Replace a mismatched archive with a verified copy.
- If the plugin compatibility check fails, verify that the sibling `integrations/dsh-kg` source tree is present and compatible.
- If authorization or library selection fails, verify the original identity, connection and scope. Avoid switching accounts, widening the scope or replaying writes.
- Before packing, preserve any same-version archive you need. Check the printed digest before an [isolated install](docs/release.md).

## Origin and validation limits

Version `0.11.0-local.2` derives from the official `@zleap-ai/sag-cli@0.11.0` npm release. The recovery used 92 TypeScript files from its source map and restored four export modules. Local work extends personal commands, tests and the standalone build. SDK `0.3.0` is an external dependency. The original development workspace and some type declarations were unavailable. The historical strict type check reported 93 diagnostics. The build and mock tests do not establish compatibility with all live servers, write operations or Agent hosts.

[MIT license](LICENSE), Copyright (c) 2026 sag contributors. See [development](docs/development.md), [architecture](docs/architecture.md), [compatibility](docs/compatibility.md), [SDK](docs/sdk/README.en.md) and [security](SECURITY.md).
