import { readdirSync, readFileSync } from "node:fs";
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

const suiteDir = new URL("./public/cv/", import.meta.url);
const { sha256 } = JSON.parse(readFileSync(new URL("version.json", suiteDir), "utf8"));
if (!/^[0-9a-f]{64}$/.test(sha256)) throw new Error("Invalid ChemVault design checksum");
const suitePath = "assets/cv-" + sha256.slice(0, 16);

export default defineConfig({
  plugins: [
    react(),
    {
      name: "chemvault-user-shell",
      // A previous SPA fallback may still be cached at the original /cv/ URLs.
      // Keep the relative paths of the fonts, icon and shadow DOM stylesheet.
      generateBundle() {
        for (const name of readdirSync(suiteDir)) {
          this.emitFile({
            type: "asset",
            fileName: `${suitePath}/${name}`,
            source: readFileSync(new URL(name, suiteDir)),
          });
        }
      },
      // Keep boot recovery in the HTML entry and inject the same suite assets
      // for both Vite development and Pages builds, before React paints.
      transformIndexHtml(html, context) {
        const base = context.bundle ? `/${suitePath}/` : "/cv/";
        const summary = "Sign in to ChemVault, manage your profile and security, and check access to chemistry services.";
        return html
          .replace(/<meta\s+name="description"[^>]*>/, `<meta name="description" content="${summary}" />`)
          .replace(/^[ \t]*<link rel="(?:shortcut )?icon"[^>]*>\r?\n/gm, "")
          .replace("</head>", `  <link rel="icon" href="${base}mark.svg" type="image/svg+xml" />
    <link rel="canonical" href="https://user.chemvault.science/" />
    <meta name="theme-color" content="#f7f8fa" />
    <meta property="og:type" content="website" />
    <meta property="og:site_name" content="ChemVault" />
    <meta property="og:title" content="ChemVault User Center" />
    <meta property="og:description" content="${summary}" />
    <meta property="og:url" content="https://user.chemvault.science/" />
    <link rel="preload" as="style" href="${base}shell.css" />
    <link rel="preload" as="font" type="font/woff2" href="${base}inter-400-v1.woff2" crossorigin />
    <link rel="preload" as="font" type="font/woff2" href="${base}inter-600-v1.woff2" crossorigin />
    <link rel="stylesheet" href="${base}design.css" />
    <script defer src="${base}suite.js"></script>
  </head>`);
      },
    },
  ],
  server: {
    port: 5173,
    strictPort: false,
  },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
  },
});
