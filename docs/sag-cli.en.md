# Use personal SAG with Codex and Claude Code

[简体中文](sag-cli.md) · [Build and test](../integrations/sag-cli/README.en.md) · [Personal skill](../skills/sag-cli/SKILL.md)

Both agents run the CLI in a terminal. Start SAG and make sure the OS account running the agent can reach the service.

## Build and sign in

From the repository root, use Node.js 24 and npm. On Windows you can use `npm.cmd`.

```sh
npm --prefix integrations/sag-cli ci --ignore-scripts
npm --prefix integrations/sag-cli run build
node ./integrations/sag-cli/dist/cli.js --json version
node ./integrations/sag-cli/dist/cli.js --json auth status
```

If necessary, run `node ./integrations/sag-cli/dist/cli.js auth login` yourself. Enter your existing name in local mode or approve the device in your browser in password mode. Check `data.authenticated` and `data.user.id` with `auth status`. Use the same `--profile` or `--url` for each command when working with multiple accounts or deployments.

## Invoke the skill

Try this prompt from the repository root.

> Read skills/sag-cli/SKILL.md. Use the local personal CLI to find the label requirements in the Assembly Manual knowledge base. Check the original text and cite your sources. Only read the data.

For automatic discovery, copy the same [SKILL.md](../skills/sag-cli/SKILL.md) to the appropriate project location. Review any existing file before replacing it.

| Host | Project file | Invocation in a new session |
| --- | --- | --- |
| [Codex](https://developers.openai.com/codex/skills/) | `.agents/skills/sag-cli/SKILL.md` | `$sag-cli` |
| [Claude Code](https://code.claude.com/docs/en/skills) | `.claude/skills/sag-cli/SKILL.md` | `/sag-cli` |

Allow the agent to run Node.js and reach the selected SAG service. Keep credentials out of chat, skills and the repository.

## Use an archive in another project

1. Run `npm --prefix integrations/sag-cli run pack` here. Find the local `.tgz` under `integrations/sag-cli/artifacts/`.
2. In your project run `npm install --no-save --ignore-scripts <local-archive-path>`. Check the entry with `node ./node_modules/@zleap-ai/sag-cli/dist/cli.js --json version`.
3. Copy the skill from `node_modules/@zleap-ai/sag-cli/dist/skills/sag-cli/`. Check the identity with the same executable before using `--json source list`, `--json search "labels" --source A` and `--json read-chunk --evidence-ref REF`. Replace A and REF with the verified source ID and the reference returned by search.
