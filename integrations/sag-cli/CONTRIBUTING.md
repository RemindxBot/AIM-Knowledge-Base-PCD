# Contributing to the local SAG CLI

[Development](docs/development.md) · [本地开发](docs/development.zh-CN.md) · [Packaging](docs/release.md) · [本地打包](docs/release.zh-CN.md)

Work from `integrations/sag-cli` in the full AIM Knowledge Base checkout. Use Node.js 24 and npm 11 for development. The installed package contains the executable and user guides. To change the implementation, use the source checkout.

## Check your change

1. Run `npm ci` on first setup and after lockfile changes. Edit the TypeScript under `src/`, then run `npm run build`.
2. Run `npm test`. Keep the sibling `integrations/dsh-kg` source available for the evidence-reference compatibility test. Include a regression case for changed behavior.
3. For packaging, resource or documentation changes, run `npm run pack` and inspect the resulting archive. Back up any earlier archive with the same name before packing. Verify both the source build and an isolated installation when changing the CLI entry point.
4. Check links and commands in both languages. Record what you tested, any known failures and the environments you did not cover. The esbuild step transpiles TypeScript without strict type checking.

## Review and handoff

- Keep changes focused. Describe user-visible changes in [CHANGELOG.md](CHANGELOG.md) and retain the upstream [MIT license](LICENSE) and relevant third-party notices.
- Keep credentials, machine-specific settings, private knowledge content, installed dependencies, compiled output and archives out of commits.
- Follow the host project's contribution process. Start a feature branch from the current `dev` branch, push to your fork when authorized, and target `boyanilu/AIM-Knowledge-Base:dev` for feature pull requests. Do not push directly to `main` or `dev`.
