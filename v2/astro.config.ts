// @ts-check
import { defineConfig } from "astro/config";
import sitemap from "@astrojs/sitemap";

export default defineConfig({
  site: "https://nqtn.dev",
  output: "static",
  trailingSlash: "always",
  // Inline the one small stylesheet (~3 KB gzipped) so first paint does not wait on a CSS request.
  build: { format: "directory", inlineStylesheets: "always" },
  integrations: [sitemap()],
  markdown: {
    syntaxHighlight: {
      type: "shiki",
      // Mermaid blocks stay as plain code; a small script on the post page turns them into diagrams.
      excludeLangs: ["mermaid"],
    },
    shikiConfig: {
      themes: { light: "github-light", dark: "github-dark" },
      defaultColor: false,
      wrap: false,
      langAlias: { powerfx: "text" },
    },
  },
});
