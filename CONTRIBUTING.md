# Contributing

Thank you for improving Agent Hub.

## Before you start

- Read `AGENTS.md` and `STATE.md`.
- For a security problem, follow `SECURITY.md` instead of opening an issue.
- Keep changes small and focused. Add tests for behavior changes.

## Development checks

Requirements: Node.js 24, pnpm 10 through Corepack, and PostgreSQL 16 for the
database tests (see `docs/LOCAL.md`).

```bash
corepack pnpm install --frozen-lockfile
bash scripts/verify
```

`scripts/verify` runs typecheck, lint, tests, and the build. All checks must
pass before a pull request can merge.

## Sign-off (DCO)

Every commit must include a Developer Certificate of Origin sign-off line:

```
Signed-off-by: Your Name <you@example.com>
```

Add it with `git commit -s`. By signing off, you certify that you wrote the
change or have the right to submit it under the project license.

## Contributor license agreement

Before a pull request with a substantial contribution can merge, you must agree
to the contributor license agreement in `CLA.md`. State in the pull request
that you agree to the CLA, or sign it as that file describes. Small typo and
documentation fixes do not need a CLA.

## License

The project is source-available under MIT + NO CLAUDE (MITNC-1.0). See
`LICENSE`. Contributions are accepted under the same license, and the CLA lets
the maintainer keep distributing the project under that license. Do not submit
code that you cannot license under these terms.

## Pull requests

- Explain what changed and why.
- Add a line to `CHANGELOG.md` for user-visible changes.
- Do not commit secrets, `.env` files, tokens, or personal API keys.
- For deployment or behavior changes, update the relevant document in `docs/`.
