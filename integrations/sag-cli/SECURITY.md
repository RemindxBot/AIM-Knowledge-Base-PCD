# Security Policy

Do not open a public issue for a vulnerability that could expose credentials,
modify user configuration unexpectedly, or bypass SAG authorization. Report it
privately to the repository maintainers through GitHub Security Advisories.

Include affected versions, reproduction steps, expected impact, and a minimal
proof of concept without real Tokens or private knowledge-base content.

For this local build, include the CLI version and archive digest in a report.
Keep personal credentials in the OS credential store or the current process.
Exclude tokens and private text from configuration examples, logs, command
output, snapshots and diagnostics. The upstream account Skill has a separate
credential store. Never include that store in a package or issue report.
