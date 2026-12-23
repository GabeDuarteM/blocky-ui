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

For every fix or feature, include proof in the PR that it works. A command that reproduces the issue, a temporary test, a trace or before/after captures all work.

That proof doesn't have to become a permanent test. Only keep a test if you can answer yes to both questions:

1. Could this test catch a realistic regression that types, lint and existing tests would miss?
2. Would that regression break something users rely on or affect auth, secrets, data correctness or provider compatibility?

It's fine to add no test. That's usually the right call for wording, cosmetic tweaks and dev or CI tooling.

#### Writing an oracle

An oracle checks that what the app does matches what you expect across many inputs. Extend the oracle that already covers the behavior. If none does, create an `*.oracle.test.ts` or `*.oracle.test.tsx` file using `oracleProperty` from `@tanstack/oracles`.

1. State the law, a rule that should always hold, and say where it comes from. For example, each displayed name in a ranking should show the total number of blocked requests for that name.
2. Write a model that computes the expected result independently of production code. For the ranking, group raw rows by displayed name and count blocked requests.
3. Call production code only in the driver. In this example, the driver asks real providers for their rankings. Compare those rankings with the model's counts.

When earlier actions affect later results, generate sequences of actions (histories) and compare after each step. Build specific histories to reach important states reliably. Use calibrations to feed the oracle deliberately wrong results and check that it rejects them.

For each regression you keep, save the exact case under a name in `histories.fixed` and generate variations around it. Replay it against the old code or a temporary change that recreates the bug (a mutation). Include the result in your PR.

Leave existing unit tests unchanged. Remove one only after showing the oracle catches the same failure with a replay or equivalent mutation. Keep testing with real providers and Playwright. Reuse the model when those tests need the same expected result.

#### Running the checks

- `bun run test:oracles` runs the regular suite, including all six query log providers. CI also runs it through `bun run test`. To reproduce a failure, use the seed and replay command it prints.
- `bun run lint:oracles` runs TanStack's ESLint rules and rejects new or edited standalone unit tests, including changes to surrounding suites and hooks. It allows removals and unchanged moves. Playwright specs in `e2e/` run separately. Biome handles general linting and formatting.

The lint check includes untracked files and compares against the merge base with `origin/main`. Set `TEST_POLICY_BASE` to override it. CI uses the PR base or the previous push revision.

The [weekly workflow](.github/workflows/oracles.yml) runs the oracles on `main` every Monday with 10 times the random cases. To do the same locally, set `ORACLE_RUNS_MULTIPLIER=10`.

#### Checking for gaps

A gap check makes small breaking changes (mutations) to production code and reports the ones no oracle catches. Run it when you change an oracle or the code it covers. By default it only tests the lines your branch changed, including uncommitted work.

Use `bun run test:oracle-gaps` for query logs or `bun run test:oracle-gaps:<campaign>` for the others. [campaigns.ts](scripts/oracle-gaps/campaigns.ts) lists the files each campaign covers. Add new files there.

For each gap, fix the bug or extend the oracle. If it's fine as it is, explain why in your PR. Neither a gap nor a failing oracle fails the command, so read the report it prints. Fix failing oracles first. To recheck only the gaps from an earlier run, pass `--gaps-of` with that run's output directory, plus `--full` if you used it there.

If it reports 0 mutants on changed lines, it tested nothing. That happens when you only change an oracle or only delete code. Add `--full` to test everything. When you rewrite an oracle, do that before and after, and make sure everything caught before is still caught. The full query log check takes about half an hour.

### End-to-end tests

```bash
bun run test:e2e
bun run test:e2e:update
```

Both commands use the same container as CI to avoid visual inconsistencies between different environments.

### Dashboard fuzzing

[Bombadil](https://github.com/antithesishq/bombadil) tries different sequences of dashboard interactions to find bugs. The [workflow](.github/workflows/bombadil.yml) runs on `main` every Monday. You can also start it manually from GitHub Actions. Only failed runs upload traces and reports, which GitHub keeps for 14 days.

To run locally, you'll need Node 24.15 or newer, Chrome, curl and either Docker or Podman. Run `bun run test:bombadil` to start Playwright and Bombadil against disposable servers. The command caches 500,000 generated queries.

If you pass `--database`, use a test database with fake queries. Traces and reports can include the domains people looked up.

Use `--exhaustive` for deeper checks or `--only mobile` to try just the mobile setup. Run `bun run test:bombadil --help` for all options.

The command prints the run directory. Open `coverage.json` to see which scenarios ran, which controls Bombadil tried and why it skipped checks. Open `timings.json` for errors and slow interactions.

Incorrect results always fail the run. Add `--enforce` to also fail if an interaction takes at least one second or a loading indicator stays visible that long.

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
