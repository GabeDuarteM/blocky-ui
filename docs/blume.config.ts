import { defineConfig } from "blume";
import { filesystem, githubReleases } from "blume/sources";

const repository = { owner: "GabeDuarteM", repo: "blocky-ui" };

const release = process.env.DOCS_RELEASE;

export default defineConfig({
  title: "BlockyUI",
  logo: { text: "> BlockyUI" },
  description:
    "A dashboard for Blocky DNS. See statistics, search query logs and control blocking from the browser.",
  theme: { fonts: { display: "geist", body: "geist", mono: "geist-mono" } },
  footer: {
    socials: {
      github: `https://github.com/${repository.owner}/${repository.repo}`,
    },
  },
  // The ratings are only recorded with an analytics provider.
  feedback: false,
  navigation: {
    tabs: [
      { label: "Docs", path: "/docs" },
      { label: "Changelog", path: "/changelog" },
    ],
  },
  integrations: [
    {
      name: "lossless-images",
      hooks: {
        // Astro's default compression leaves visible blocks on the dark background of our screenshots.
        "astro:config:setup": ({ updateConfig }) => {
          updateConfig({
            image: {
              service: {
                entrypoint: "astro/assets/services/sharp",
                config: { webp: { lossless: true } },
              },
            },
          });
        },
      },
    },
  ],
  content: {
    sources: [
      filesystem({ prefix: "docs", root: release ? ".site" : "content" }),
      githubReleases({ prefix: "changelog", ...repository }),
    ],
  },
  versions: release
    ? {
        current: { label: release, badge: "Latest" },
        archived: [
          {
            id: "main",
            label: "main (unreleased)",
            banner: "These docs cover changes that aren't released yet.",
            noindex: true,
          },
        ],
      }
    : undefined,
});
