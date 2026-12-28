# Contributing

This repository is DeMark's public fork of [Chorus](https://github.com/Chorus-AIDLC/Chorus).
A change that is useful to every Chorus user is best proposed upstream.

## Before you open a pull request

- Branch from `demark/main` and target `demark/main`. Never target `main`: it is a copy of upstream.
- Keep each pull request to one purpose, and explain why the change is needed.
- Follow [CLAUDE.md](../CLAUDE.md). It applies to people and to coding agents.
- Add or update tests for the behavior you change.
- Add user-facing text to every locale file in `messages/`.
- A change to the UI starts with an approved design. See [docs/design/README.md](../docs/design/README.md).

## Checks

Use Node.js 22 and pnpm. Install once, then run the checks:

```bash
pnpm install --frozen-lockfile
pnpm db:generate

pnpm lint
npx tsc --noEmit
pnpm test
```

CI runs these and more on every pull request to `demark/main`. If you skipped a check, say which one and
why in the pull request.

A person merges, after CI passes and the change is reviewed.

## Keep private data out

This repository is public, and so are its pull requests and Actions logs. Never put any of these in a
commit, a pull request, a screenshot or a log:

- API keys, tokens, passwords, private keys, or `.env` files. `.env.example` holds placeholders only.
- Customer data, or anyone's personal contact details.
- Internal hostnames, addresses or account IDs, or code from a private repository.
- Database dumps, recordings, browser profiles, agent transcripts or session logs.
- Paths that contain a real user name, such as `/home/<name>/`.

Use invented data in tests, examples and screenshots.

If a secret does get out, revoke or rotate it first. Deleting the file is not enough: it stays in the Git
history, in forks and in logs. Then report it as described in [SECURITY.md](SECURITY.md).

## License

Chorus is licensed under [AGPL-3.0](../LICENSE.txt), and contributions are accepted under the same license.
