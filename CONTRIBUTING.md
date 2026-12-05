# Contributing to Exec

Thanks for helping. This guide is the short path to a mergeable pull request.

## Before you start

- Open an issue for anything larger than a small fix, so we can agree on the approach first.
- To report a bug, use **Settings > Privacy & Data > Report a problem** in Exec.
  It opens a GitHub issue draft with version details and saves a redacted diagnostics zip to Downloads. Recent errors stay in the zip.
  Review the zip before attaching it. GitHub uploads files as soon as you attach them, and anyone with the link can access public attachments. Submit publishes the issue.
- Read [`AGENTS.md`](AGENTS.md). It is the engineering contract for humans and AI agents alike.
- Read the architecture note for the subsystem you touch, under [`docs/architecture`](docs/architecture).

## Setup

```bash
make install
cp .env.example .env    # set EXEC_OSS_MODE=true to run without a hosted account
make engine
make dev
```

Never commit `.env` or any secret. Only values meant for the client may use the `VITE_` prefix.

## Making a change

- Keep pull requests small and focused on one concern.
- New files stay under 300 lines. See [`docs/architecture/modularity.md`](docs/architecture/modularity.md).
- Bug fixes need a regression test that fails before the fix and passes after.
- New failure paths log through the shared logging adapters, never `console.*` or `println!`.
- UI code uses the Astryx design tokens, never raw hex colors or arbitrary radii.
- User-facing copy avoids internal jargon and the em dash. See [`docs/architecture/error-ux.md`](docs/architecture/error-ux.md).

## Verifying

While iterating, run only the tests for the files you changed.
Before requesting review, run the full suite once:

```bash
bash scripts/agents/agent-verify
```

## Commits and pull requests

- Use short, imperative commit subjects, for example `Fix tab focus after close`.
- Describe what changed, why, and how you verified it.
- Do not edit generated files or `CHANGELOG.md` by hand.

## Licensing

By contributing you agree that your contribution is licensed under the [MIT License](LICENSE).
