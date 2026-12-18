# Build and verify a local package

English | [简体中文](release.zh-CN.md)

The local package is `@zleap-ai/sag-cli@0.11.0-local.2`. It sets `private: true` and uses the published SDK `0.3.0`. These steps produce a local archive and leave the daily installation, remote branches and npm registry unchanged.

## Produce a candidate

Use the source checkout and run commands in `integrations/sag-cli`. For routine code changes, the [development build](development.md) is enough. Package when validating an install or handing off a build.

1. Verify that `package.json` and the root entry of `package-lock.json` agree on the version. Record the changes in the [changelog](../CHANGELOG.md). Choose a distinct version before distributing changed contents under a previous name.
2. Preserve any same-name archive you need to keep outside `artifacts/`. Run `npm ci` on a fresh checkout, then `npm run pack`. Stop if either command fails.
3. The `prepack` hook invokes the build once. It verifies the upstream assets, creates the Skill ZIP and compiles the TypeScript entry point. The packaging script creates `artifacts/`, writes to a temporary directory, compares the archive to the expected file list and SHA-256 digests, then replaces only the same-name package.
4. Record the file name and SHA-256 printed on success. On failure, a previous archive may still exist. Never infer success from its presence.

From the component directory, verify the digest in PowerShell.

```powershell
$version = (Get-Content -LiteralPath ./package.json -Raw -Encoding utf8 | ConvertFrom-Json).version
$archive = (Get-Item -LiteralPath "./artifacts/zleap-ai-sag-cli-$version.tgz" -ErrorAction Stop).FullName
Get-FileHash -LiteralPath $archive -Algorithm SHA256
```

The archive includes `dist/cli.js`, `dist/cli.d.ts`, `dist/skill-cli.cjs`, `dist/sag-knowledge.zip`, the original Skill resources and MCP instructions, user guides, package metadata and the [license](../LICENSE). Local source maps, installed dependencies, test scripts and earlier archives stay outside. Installation still needs the declared dependencies from npm or a local cache.

## Test a separate installation

Continue in the same PowerShell session on Windows. The test uses a fresh installation directory without changing the global command or the default profile. If you received only an archive, set `$archive` to its absolute path and verify its digest against the sender's record. In that case stop after the version check. The mock scenario requires the source checkout and its corresponding build.

```powershell
$install = Join-Path ([IO.Path]::GetTempPath()) ("sag-cli-" + [guid]::NewGuid().ToString("N"))
if (Test-Path -LiteralPath $install) { throw 'Choose an empty location' }
npm.cmd install --prefix $install --ignore-scripts --no-save --no-package-lock $archive
if ($LASTEXITCODE -ne 0) { throw 'Isolated install failed' }
$entry = Join-Path $install 'node_modules/@zleap-ai/sag-cli/dist/cli.js'
node $entry --json version
if ($LASTEXITCODE -ne 0) { throw 'CLI version check failed' }
node ./tests/chain.mjs $entry
if ($LASTEXITCODE -ne 0) { throw 'Mock checks failed' }
```

Check the reported version and the mock results. The test compares the installed CLI package name, version and executable digest against the current build. With the full repository available, `npm.cmd test -- $entry` also runs the regression suites. These tests cover simulated services. Report the real service, platform and Agent combinations checked separately.

Keep the candidate's source revision, archive digest, test results and limitations together. Restore a previous installation only with its saved, verified archive. Review third-party notices before redistribution and keep credentials, profiles and personal data out of handoff files.
