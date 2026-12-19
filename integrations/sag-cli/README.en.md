# Personal SAG CLI

[简体中文](README.md) · [Personal queries and document operations in Chinese](docs/sag-personal-agent.zh-CN.md)

Codex and Claude Code can run the CLI in a terminal and read its JSON output. Use this build or its local archive. The upstream package on the npm registry shares this name and can expose different commands.

## Run from source

Use Node.js 24 and npm in `integrations/sag-cli`. Use `npm.cmd` if PowerShell blocks `npm.ps1`.

```sh
npm ci --ignore-scripts
npm run build
node ./dist/cli.js --json version
node ./dist/cli.js --json auth status
```

On Windows, the backend writes `%APPDATA%\AIM-KB\connection.json` at startup. The CLI and DSH plugin share this file for local discovery. The CLI uses only `apiUrl` and signs in separately. Keep the file private because it contains the plugin's access token.

Start SAG and check the identity. If needed, run `node ./dist/cli.js auth login` as the OS user who runs the agent. Enter your existing SAG name in local mode or approve the device in your browser in password mode. Use `--no-browser` for manual approval. Check `auth status` again. Desktop account changes do not change CLI sessions.

```sh
node ./dist/cli.js --json source list
node ./dist/cli.js --json search "label specifications" --source A
node ./dist/cli.js --json read-chunk --evidence-ref REF
```

Use the verified source ID for `A` and the returned `evidence_ref` for `REF`. Read `data` only when the exit code is zero, `schema` is `sag.cli.v1` and `ok` is true.

## Use with an agent

Ask the agent to read `skills/sag-cli/SKILL.md` from the repository root. The build copies these instructions into `dist/skills/sag-cli/SKILL.md`. For automatic discovery, copy that skill directory to `.agents/skills/sag-cli` for Codex or `.claude/skills/sag-cli` for Claude Code in your project. The agent needs permission to run Node.js and reach SAG.

## Verify and package

| Command | Purpose |
| --- | --- |
| `npm run typecheck` | Check TypeScript in strict mode |
| `npm run pack` | Build and verify archive contents in `artifacts/` |
| `npm test` | Run the personal CLI suite, including evidence compatibility with the sibling `dsh-kg` source |
| `npm run test:pack` | Install the archive in a temporary project and verify the executable, skill and mock knowledge workflow |

In another project, run `npm install --no-save --ignore-scripts <local-archive-path>` and use `node ./node_modules/@zleap-ai/sag-cli/dist/cli.js`. Building and testing leave global commands untouched.

This component derives from the source map shipped in `@zleap-ai/sag-cli@0.11.0` and retains the [upstream MIT license](LICENSE). The lockfile pins the SDK.
