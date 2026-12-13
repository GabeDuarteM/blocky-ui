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

3. Set up environment variables:

```bash
cp .env.example .env
```

Edit `.env` with appropriate values for your setup. You can set `DEMO_MODE=true` to use mocked data without a running Blocky instance.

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

Run `bun run test:bombadil` with Node 24.15 or newer, Chrome, curl and Docker or Podman. Set `CHROME` to an absolute Chromium executable path or `CONTAINER_RUNTIME=podman` to choose Podman. This is a local command. CI and releases do not run it.

The first run generates 500,000 synthetic DNS queries covering 30 days and builds the production image. Allow about 120 MB for the default SQLite file plus space for the image and traces. The command keeps a separate file for each row count under `$XDG_CACHE_HOME/blocky-ui/bombadil/` (defaults to `~/.cache/blocky-ui/bombadil/`). Repeated runs reuse the same data.

The `scale` setup needs at least 100 queries in the latest 24 hours of the fixture, including `example.test` among the newest 100. Use `--rows 3000` or more. The command checks generated and supplied databases before building the image.

Each setup runs scripted Playwright checks, then [Bombadil](https://github.com/antithesishq/bombadil) explores it. Use `--only` to run one setup.

| Setup               | Data and checks                                                                                                                                                                                                                                                                                                                    |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `scale`             | Checks the displayed rows and page count for all 264 combinations of reason, record type and search mode (unfiltered, domain, client, substring). Also checks suggestions, empty results, special characters, page sizes, keyboard input, page limits, chart buckets, legend switches, ranking counts, percentages and pagination. |
| `desktop`, `mobile` | Two real Blocky servers. Primary exposes the same stored rows. Secondary has no stored logs so switching servers must change the results. Checks server selectors, maintenance, blocking, DNS lookups and live totals.                                                                                                             |
| `focused`           | Writable log with 31 seeded queries. Issues a real lookup, checks refresh and explores exact pages, suggestions and blocking state.                                                                                                                                                                                                |
| `statistics`        | Live statistics without stored logs.                                                                                                                                                                                                                                                                                               |
| `demo`              | All 40 combinations of server count and service availability.                                                                                                                                                                                                                                                                      |

Each real server starts with 31 live queries. The stored history is mounted read-only and stays separate from live totals. DNS answers come from disposable local containers. The server clock is pinned to the latest stored timestamp for the three setups with stored history. This keeps chart windows stable and prevents time-based server caches from expiring. Use a fresh run for a cold server.

The random exploration budget is 330 seconds per setup with stored history and 60 seconds per other setup, including startup. Change it with `--duration 120`. This does not shorten scripted checks. Setups with stored history skip random reloads because a long SQLite scan can exceed Bombadil’s navigation timeout. Use `--rows 50000000` for the performance branch. It reuses the 50M cache, needs about 12 GB if generated from scratch and can take hours on the current SQLite implementation. To supply an existing file instead, use `--database` with a self-contained synthetic file from the same generator. Traces and screenshots can contain DNS names.

```sh
bun run test:bombadil --only mobile
bun run test:bombadil --duration 30
bun run test:bombadil --rows 50000000
```

Playwright times navigation, pointer, keyboard and input events through the expected UI state and a paint opportunity. It checks chart tooltips separately against SQLite. Add `--repeat 5` for fresh browser sessions sharing a warm server. The writable setup runs once. Bombadil timings estimate the interval from the preceding snapshot to the first idle snapshot. They include driver overhead and can miss work that has no visible busy indicator. For interrupted actions, the report lists the action and minimum observed duration separately from completed timings. An unfinished action already over budget also counts toward enforcement.

The command reports actions taking one second or more. Add `--enforce` to fail on any such action. Incorrect results, browser and app errors, missing filter cases and empty exploration runs fail either way. The explorer continues after property violations and reports a persistent error when it first appears. A failed setup does not skip later setups. The writable log needs its scripted lookup to succeed before exploration.

Expect the current app to fail these checks. Cold 50M loads showed unreachable servers before recovering. The last scripted DNS submission on desktop and mobile sends `not a domain..`, which returned HTTP 500 from Blocky in local testing. Both findings count as errors. The demo deliberately turns off its API. The scripted check waits for the offline status, then verifies recovery.

The printed run directory under `test-results/bombadil/` contains `timings.json` with samples, median, p95, p99, maximum, missing filter cases, random control labels seen and clicked, and errors. The focused setup uses custom actions, so the report lists their names and omits the missed-click count. A failed scripted check saves page text and attempts a screenshot. Inspect a random failure with `bun x bombadil browser inspect <path-to-trace.bin>`. A complete filter matrix does not imply every random sequence or input was tried.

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
