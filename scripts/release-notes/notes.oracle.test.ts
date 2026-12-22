import { spawnSync } from "node:child_process";
import { mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { differs, oracleProperty, pass } from "@tanstack/oracles";
import fc from "fast-check";

const versions = fc.constantFrom("2.1.10", "12.1.1", "2.1.1", "2.0.0");

const longerPatch = {
  version: "2.1.10",
  section: "Highlights",
  title: "Multiple servers",
} as const;
const longerMajor = {
  version: "12.1.1",
  section: "Upgrade notes",
  title: "Admin password",
} as const;
const wanted = {
  version: "2.1.1",
  section: "Improvements",
  title: "Themes",
} as const;

oracleProperty({
  id: "release-notes-for-current-version",
  owns: [
    "scripts/release-notes/notes.ts",
    "scripts/release-notes/read-version.ts",
  ],
  law: {
    statement:
      "release:notes prints only the notes of the version in package.json, with headings promoted by two levels. It fails without printing anything when the changelog has no entry for that version.",
    authority:
      "The GitHub release format documented in .changeset/README.md and the release workflow, which publishes the printed text as is.",
    limits:
      "Changelogs with one section and one title per release. formatGithubRelease has its own tests for code fences and author links.",
  },
  histories: {
    arbitrary: fc.record({
      releases: fc.uniqueArray(
        fc.record({
          version: versions,
          section: fc.constantFrom(
            "Upgrade notes",
            "Highlights",
            "Improvements",
          ),
          title: fc.constantFrom(
            "Multiple servers",
            "Themes",
            "Admin password",
          ),
        }),
        { minLength: 1, maxLength: 4, selector: ({ version }) => version },
      ),
      current: versions,
    }),
    fixedSeeds: [1],
    runs: 6,
    bases: 1,
    fixed: [
      {
        name: "version contained in newer versions",
        history: {
          releases: [longerPatch, longerMajor, wanted],
          current: "2.1.1",
        },
      },
      {
        name: "version without a changelog entry",
        history: { releases: [longerPatch], current: "2.1.1" },
      },
    ],
  },
  model: ({ releases, current }) => {
    const release = releases.find(({ version }) => version === current);
    return release
      ? {
          failed: false,
          notes: `# ${release.section}\n\n## ${release.title}\n`,
        }
      : { failed: true, notes: "" };
  },
  driver: ({ releases, current }, observe) => {
    using directory = mkdtempDisposableSync(join(tmpdir(), "blocky-notes-"));
    writeFileSync(
      join(directory.path, "CHANGELOG.md"),
      [
        "# blocky-ui",
        ...releases.flatMap(({ version, section, title }) => [
          `## ${version}`,
          `### ${section}`,
          `#### ${title}`,
        ]),
        "",
      ].join("\n\n"),
    );
    writeFileSync(
      join(directory.path, "package.json"),
      JSON.stringify({ version: current }),
    );
    const { status, stdout } = spawnSync(
      "bun",
      [resolve("scripts/release-notes/notes.ts")],
      { cwd: directory.path, encoding: "utf8" },
    );
    observe("result", { failed: status !== 0, notes: stdout });
  },
  check: (_, trace, expected) =>
    differs("result", "printed notes", trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: "notes of another release",
      law: "printed notes",
      history: { fixed: "version contained in newer versions" },
      corrupt: () => [
        {
          checkpoint: "result",
          value: {
            failed: false,
            notes: "# Highlights\n\n## Multiple servers\n",
          },
        },
      ],
    },
    {
      name: "missing entry reported as success",
      law: "printed notes",
      history: { fixed: "version without a changelog entry" },
      corrupt: () => [
        { checkpoint: "result", value: { failed: false, notes: "" } },
      ],
    },
  ],
});
