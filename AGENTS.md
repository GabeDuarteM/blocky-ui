# Blocky UI

Blocky UI is a dashboard for the Blocky DNS proxy. Use Bun for package management and scripts.

## Checks

- After code changes, run `bun run verify` and resolve failures introduced by the change.
- Run the tests relevant to changed behavior with `bun run test <path>`. This runs Vitest.
- When you take screenshots, use the GPU. Without it, the dark background gets faint rings that real browsers don't show.

## Oracle-first testing

- For every fix or feature, strengthen the oracle that owns the behavior or add an `*.oracle.test.ts` or `*.oracle.test.tsx` file using `oracleProperty` from `@tanstack/oracles`. Never add or edit standalone unit tests. Leave existing tests unchanged until their coverage can be removed.
- State a general behavioral law and its source. Compute expected results independently of production code. Keep production calls in the driver. For stateful behavior, generate operation sequences and compare after every step.
- Save each regression as a named `histories.fixed` case and generate variations around it. Use constructed histories for important states and calibrations to show that incorrect results fail.
- Before removing a test, show the oracle covers its behavior by replaying the old defect or catching an equivalent mutation. Keep testing against real providers and in Playwright. Reuse an oracle's model when those tests need the same expected result.
- Run `bun run test:oracles` for the regular suite. Run the relevant gap check separately when changing a law or migrating coverage. Report what it caught and any remaining gaps.
- Investigate each new or changed gap. Reproduce the behavior, fix bugs and missing coverage, and rerun the affected mutations. Record a remaining gap only with a specific reason and evidence. Never weaken a law, test an implementation detail for the score, or bulk accept a report.
- Use the comparison at the end of the gap check. Reuse unchanged reviews and check each flagged oracle once. If a previously caught mutation escapes or disappears, investigate before updating the baseline. Confirm with a full run. See [reviewing mutation gaps](CONTRIBUTING.md#reviewing-mutation-gaps).

## Provider compatibility

Changes to a query log provider or shared log code must preserve compatibility across all supported providers. For every such change, run the full log test suite with `bun run test src/server/logs`, including the integration tests in `src/server/logs/__tests__/`.

The integration suite uses testcontainers with real databases and requires Docker or Podman. Verify that the change works across providers, including those you did not modify.

## Conventions

- Prefer inferred types. Use `unknown` instead of `any` when the type is unknown.
- Do not use non-null assertions (`!`) or type casting to bypass errors. Fix the types or narrow values instead.
- Use Tailwind classes for styling.
- Prefer Drizzle query builders; use raw SQL only when necessary.

## Shared UI components

Ask before editing existing components in `src/components/ui/`. When shadcn provides a component, add it with the shadcn CLI. Preserve local customizations when adding or updating components.

## Task references

- Configuration changes: read [blocky-ui.example.yml](blocky-ui.example.yml) and [src/env.js](src/env.js).
- Changesets: follow [.agents/skills/generate-changeset/SKILL.md](.agents/skills/generate-changeset/SKILL.md).

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
