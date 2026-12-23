# Blocky UI

Blocky UI is a dashboard for the Blocky DNS proxy. Use Bun for package management and scripts.

## Checks

- After code changes, run `bun run verify` and resolve failures introduced by the change.
- Run the tests relevant to changed behavior with `bun run test <path>`. This runs Vitest.
- When you take screenshots, use the GPU. Without it, the dark background gets faint rings that real browsers don't show.

## Oracle-first testing

- In the PR, prove that every fix or feature works, using a repro, temporary test, trace or before/after captures.
- Keep a test only if it catches a realistic regression missed by types, lint and existing tests **and** the regression would break something users rely on or affect auth, secrets, data correctness or provider compatibility. No new test is fine, especially for wording, cosmetic changes and dev or CI tooling.
- Extend the oracle covering the behavior. Only if none exists, add an `*.oracle.test.ts` or `*.oracle.test.tsx` file using `oracleProperty` from `@tanstack/oracles`. `bun run lint:oracles` rejects new or edited standalone unit tests.
- State the behavioral law and its source. Compute expectations independently. Call production code only in the driver. For stateful behavior, generate operation sequences and compare after each step.
- Save regressions you keep as named `histories.fixed` cases and generate variations. Construct histories for important states and use calibrations to prove wrong results fail.
- Leave existing unit tests unchanged until the oracle catches the old defect or an equivalent mutation. Only then remove them. Keep real-provider and Playwright tests and reuse the model for shared expectations.
- Run `bun run test:oracles`. When you change an oracle or the code it covers, also run the relevant [gap check](CONTRIBUTING.md#checking-for-gaps). It only tests the lines your branch changed. If it reports 0 mutants on changed lines, it tested nothing, so use `--full`.
- Fix each gap or explain in the PR why it's fine. Never weaken a law or test implementation details to close one. When rewriting an oracle, run `--full` before and after and confirm nothing caught before now escapes.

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
