# Contributing to BlockyUI

Thanks for your interest in contributing to BlockyUI! This guide walks you through the process of setting up the project and submitting changes.

Please note that this project follows a [Code of Conduct](CODE_OF_CONDUCT.md). By participating, you agree to abide by its terms.

## Prerequisites

- [Node.js](https://nodejs.org/) (LTS version recommended)
- [Bun](https://bun.sh/) — the project enforces bun via `packageManager` in `package.json`
- [Docker](https://www.docker.com/) or [Podman](https://podman.io/) — required for running integration tests (testcontainers)

## Development Setup

1. Fork and clone the repository:

```bash
git clone https://github.com/<your-username>/blocky-ui.git
cd blocky-ui
```

2. Install dependencies:

```bash
bun install
```

3. Create your configuration:

```bash
cp blocky-ui.example.yml blocky-ui.yml
```

Edit `blocky-ui.yml` for your setup. You can set `demoMode: true` to use mocked data without a running Blocky instance.

4. Start the development server:

```bash
bun dev
```

The app will be available at `http://localhost:3000`.

## Making Changes

1. Create a branch from `main`:

```bash
git checkout -b my-change
```

2. Make your changes.

3. Run the full check suite before pushing:

```bash
bun run verify
```

This runs linting, the test policy check, formatting checks, type checking, and checks for unused or duplicate code.

4. If your changes affect the query log providers (`src/server/logs/`), also run the integration tests:

```bash
bun run test src/server/logs
```

Integration tests use testcontainers and require Docker or Podman to be running.

To try a provider with real query logs, run `bun run log-data --help`. It exports a read-only MySQL snapshot and copies it into disposable MySQL, PostgreSQL, Timescale, SQLite, CSV or VictoriaLogs stores. See the [data transfer guide](scripts/log-data/README.md) for setup, timezone handling and format differences.

### Documentation

The website and its docs live in `docs/`, as a separate project with its own dependencies. The pages are the Markdown files in `docs/content/`.

```bash
cd docs
bun install
bun run dev
```

The homepage embeds the hosted demo. To embed your local one instead, run BlockyUI with `demoMode: true` and set `PUBLIC_DEMO_URL=http://localhost:3000` for the docs.

Run `bun run check` in `docs/` before pushing. It finds broken links and type errors.

When a feature changes how people install or configure BlockyUI, update its page in the same PR. The site is rebuilt from `main` on every merge, so if the feature is not released yet, mention which version it needs.

### Oracle-first testing

Every fix or feature should extend an existing oracle or add one with `oracleProperty` from `@tanstack/oracles` in an `*.oracle.test.ts` or `*.oracle.test.tsx` file. Leave standalone unit tests unchanged. Remove a test only after showing the oracle catches the same failure.

Start with a behavioral law and a simple, independent model. For example, the ranking model groups raw rows by displayed name and counts blocked requests. The driver asks real providers for their results. For stateful behavior, generate operation sequences and compare the results after every operation.

Keep the exact regression as a named `histories.fixed` case alongside generated variations. Use constructed histories to reach important states reliably and calibrations to check that the oracle rejects incorrect observations. Replay the case against the old implementation or an equivalent mutation and include the result in your PR. Preserve real-provider and Playwright tests, sharing the model where practical.

- `bun run lint:oracles` runs TanStack's ESLint rules and checks conventional tests against the merge base with `origin/main`, including untracked files. It reports conventional tests that a branch adds or changes, including through the suites and hooks around them. Removing tests or moving them unchanged is fine. Set `TEST_POLICY_BASE` to use another base. CI supplies the PR base or the previous push revision. Playwright specs in `e2e/` run separately. Biome still handles general linting and formatting.
- `bun run test:oracles` runs the regular oracles, including all six query log providers. They also run with `bun run test` in CI. Use the seed and replay command printed on failure.
- `bun run test:oracle-gaps` checks the query log code against temporary code mutations, and `bun run test:oracle-gaps:<campaign>` runs one of the other [campaigns](scripts/oracle-gaps/campaigns.ts).

### Reviewing mutation gaps

The [Oracle mutation checks workflow](.github/workflows/oracle-gaps.yml) runs all campaigns on `main` every Monday at 04:17 UTC. You can also start it manually from GitHub Actions. Each job uploads its report for 14 days, even if the comparison fails. Start with `reviews.json` in the failed job's artifact. The workflow never updates the baselines.

Each campaign in [campaigns.ts](scripts/oracle-gaps/campaigns.ts) lists the production files it mutates. Add new targets there when extending a campaign. Keep this list independent of the oracles' `owns` entries so dropping an owner stays visible. A new campaign also needs a `test:oracle-gaps:<campaign>` script and a job in the workflow.

Start with the comparison at the end of the run. The runner writes `reviews.json` alongside TanStack's `summary.md` and `results.json` and exits nonzero when something needs attention. Use `--out <directory>` to save a run outside the checkout.

- **Coverage losses** (`regressed`, `lostOwnership`, `missing`) mean a previously caught mutation escaped, an owner disappeared, or a mutation key vanished. Restore lost coverage. If a refactor changed the keys, verify that the replacement still catches the defect before retiring the old keys. A new catch elsewhere cannot compensate for a loss.
- **New or changed gaps** (`added`, `changed`) need investigation. Find the mutation in the report and reproduce it. Fix the bug or strengthen the oracle. If the gap remains, record the reason and evidence in the campaign's file, such as [providers.json](scripts/oracle-gaps/providers.json). Copy only the matching key and value into the record's `gaps` object. Remove resolved entries and empty groups after confirming the fix.
- **Unchanged gaps** (`reviewed`) keep their evidence. For `changedOracles`, review the diff of each listed oracle once for changes to its laws or expectations. A shared helper edit alone does not reopen reviews. Revisit affected evidence if the helper changes what a law means. The checker compares the mutation key, outcome, diagnostic, production file, owner paths, seed and framework version.

Use `--only <id>` or `--gaps-of <directory>` for targeted reruns. Only a full run can confirm missing keys or produce a candidate coverage snapshot. Compare the output's `<suite>.coverage.json` with the copy in `scripts/oracle-gaps/`. Check the newly caught mutations, any removed keys and the oracle changes before replacing the snapshot. Run the full command again to confirm the comparison is clean.

If a review relies on an existing integration test, include a `witness` with its `file` and `hash`. Omit the hash initially and run `bun run lint:oracles` to print the current value. Verify that the test still catches the mutation before updating it. `bun run verify` checks the records and witnesses without running mutation campaigns.

### End-to-end tests

```bash
bun run test:e2e
bun run test:e2e:update
```

Both commands use the same container as CI to avoid visual inconsistencies between different environments.

### Local dashboard fuzzing

Run `bun run test:bombadil` with Node 24.15 or newer, Chrome, curl and Docker or Podman. It runs Playwright and [Bombadil](https://github.com/antithesishq/bombadil) locally against disposable servers and caches 500,000 generated queries. If you use `--database`, supply a test database with fake queries. Saved traces and reports can include the domains people looked up.

Use `--exhaustive` for deeper checks or `--only mobile` for a single setup. Run `bun run test:bombadil --help` for all options.

Open `coverage.json` in the printed run directory to see which scenarios ran, which controls were exercised and why checks were skipped. See `timings.json` for errors and slow interactions. Correctness errors fail the run. Use `--enforce` to also fail when an interaction or a visible loading indicator lasts at least one second.

## Adding a Changeset

This project uses [Changesets](https://github.com/changesets/changesets) for versioning. When your PR introduces user-facing changes (bug fixes, new features, etc.), you can include a changeset with

```bash
bun changeset
```

This will prompt you to:

1. Select the change type:
   - **patch** for bug fixes
   - **minor** for new features with non-breaking changes
   - **major** for any change containing breaking changes
2. Write a short summary of what was changed. This will be included as a release changelog.

A new markdown file will be created in the `.changeset/` directory, commit it along with your changes.

You can skip the changeset for changes that don't affect the published package (documentation updates, CI changes, refactors with no behavior change, etc.).

## Submitting a Pull Request

1. Push your branch to your fork:

```bash
git push origin my-change
```

2. Open a pull request against `main` on [GabeDuarteM/blocky-ui](https://github.com/GabeDuarteM/blocky-ui).

3. CI checks must pass before your PR can be merged.

## Reporting Bugs and Requesting Features

- **Bugs**: Open an issue with steps to reproduce, expected behavior, and actual behavior.
- **Feature requests**: Open an issue describing the use case and the proposed solution.

If you're unsure whether something is a bug or want to discuss an idea before opening an issue, feel free to start a [discussion](https://github.com/GabeDuarteM/blocky-ui/discussions).
