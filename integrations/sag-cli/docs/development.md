# Develop and debug the personal CLI

English | [简体中文](development.zh-CN.md)

## Build the checkout

Use Node.js 24 and npm 11 in `integrations/sag-cli`. The package declares Node.js 20.19 as its runtime floor. For PowerShell installations that restrict `npm.ps1`, use `npm.cmd`. The source checkout has the build scripts and test files. If you have only the installed CLI, use its `dist/cli.js` and the [command guide](../README.en.md).

```sh
npm ci
npm run build
node ./dist/cli.js --json version
node ./dist/cli.js --help
```

Run `npm ci` for a fresh checkout or a changed lockfile. Edit TypeScript under `src/` and rebuild after changes. Run the output directly to exercise your changes without replacing the installed `sag` command. Packaging is a separate [installation check](release.md).

The build verifies three files from the official `@zleap-ai/sag-cli@0.11.0` package. It can use previously verified local resources or fetch the pinned package through npm. For offline builds, populate the npm dependency cache first, set `SAG_CLI_UPSTREAM_TGZ` to the absolute path of the verified official archive and run `npm ci --offline` followed by `npm run build`. The build compiles your source and regenerates the Skill ZIP. Edit the source or templates instead of generated files.

## Test against synthetic data

After building, choose an individual test, the local mock scenario or the full suite.

```sh
node --test ./tests/search-display.test.mjs
node ./tests/chain.mjs
npm test
```

The mock scenario exercises 12 capabilities on loopback using an isolated profile. The full suite runs the regular group with concurrency two, then seven device test files serially and finally the scenario. Keep the sibling `integrations/dsh-kg` source tree available for the evidence-reference compatibility check. The device group exercises native credential-file permissions. Record the OS and distinguish a platform-specific failure from a passing test.

`npm test --` accepts an absolute path to an isolated installation's `dist/cli.js` as its sole argument. Use the Node test runner to select individual test files. The build uses esbuild for transpilation. Strict TypeScript checks remain a separate task because some original type declarations could not be recovered.

## Debug a local build

Start the Node inspector on the generated entry point.

```sh
node --inspect-brk ./dist/cli.js --help
```

Attach a debugger on loopback port 9229. Set a breakpoint in the generated file and resume. The external `dist/cli.js.map` stays local. A debugger that needs a source map URL may require explicit mapping. Avoid exposing real credentials in debugger sessions.

## Inspect an authorized service

Use an existing test profile and a library you are allowed to read. The following commands are examples. First verify the endpoint and account. Replace the example source `A` with an ID from the list and `C1` with a chunk ID from a matching search hit. Stop if the profile is missing or ambiguous.

```sh
node ./dist/cli.js profile show aim-local
node ./dist/cli.js --profile aim-local --json auth status
node ./dist/cli.js --profile aim-local --json source list
node ./dist/cli.js --profile aim-local --json search "sample label" --source A --top-k 5
node ./dist/cli.js --profile aim-local --json read-chunk --source A --chunk C1
```

Inspect the process exit code, `schema`, `ok` and returned IDs. For scoped queries, retain the original scope when a search is empty. See the [personal Agent guide](sag-personal-agent.zh-CN.md) for evidence references, continuation, citations, images and write authorization.

The local legacy login uses a name and the operating system credential store. Device profiles use the authorization flow advertised by their server. Inspect `node ./dist/cli.js auth login --help` before initiating an approved login. A read-only investigation does not require changing a profile. A server permission failure is a reason to stop.

## Optional MCP and Agent diagnostics

Personal HTTP search works independently of MCP. Only run the following checks if the test specifically involves Docker stdio MCP and a configured Agent host.

```sh
docker ps
node ./dist/cli.js --json mcp test
node ./dist/cli.js agent connect codex --dry-run
```

Use `mcp test --container` with a verified container name if detection is ambiguous. The preview may contact the configured service. Applying a connection changes host configuration and requires separate approval.

Enterprise MCP uses a separate Streamable HTTP connection. Under an approved test setup, inspect `node ./dist/cli.js mcp connect --help` for the interactive import and preview options. Do not put connection JSON or access keys in examples, shell history or logs.

## Configuration and troubleshooting

| System | Default personal profile file |
| --- | --- |
| macOS | `~/Library/Application Support/sag-cli/config.yaml` |
| Linux | `$XDG_CONFIG_HOME/sag-cli/config.yaml` or `~/.config/sag-cli/config.yaml` |
| Windows | `%APPDATA%\sag-cli\config.yaml` |

`SAG_CLI_CONFIG` overrides the profile file with an absolute path. This alone does not isolate the operating system credential store. Personal Agent state uses `managed-connections.yaml` alongside that file. Enterprise MCP manages its own connections and state. Use synthetic profiles and the mock tests for automated checks.

| Symptom | What to check |
| --- | --- |
| Wrong version or missing command | Rebuild and run the explicit executable. Verify its path, version and subcommand help before relying on a PATH entry. |
| Integrity mismatch | Check the supplied official package version, SHA-512 and per-file hashes. Keep the expected digests intact. |
| Authentication failure | Confirm the intended profile and endpoint. Check for conflicting environment overrides without printing their values. |
| No hits | Verify the library ID and use `document status` for the intended document. Check that processing and publication have completed. |
| Missing Docker or Agent | Verify the local container and selected host only for MCP or Agent tests. |
| Unknown write result | Look up the original operation and job. Avoid replaying a write or switching its key. |
