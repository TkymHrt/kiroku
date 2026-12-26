import { defineConfig } from "vite-plus";
import { voidPlugin } from "void";
import react from "@vitejs/plugin-react";
import { staticCache } from "./build/static-cache";

export default defineConfig(({ mode }) => ({
  // Node tests use Vitest's server; Void owns the development/build environments.
  plugins: mode === "test" ? [] : [react(), voidPlugin(), staticCache()],
  server: { host: "127.0.0.1" },
  // Keep editing and preview available offline after startup, but reuse unchanged code on updates.
  environments: {
    client: {
      build: {
        rolldownOptions: {
          output: {
            codeSplitting: {
              includeDependenciesRecursively: false,
              groups: [
                { name: "editor", test: /node_modules[\\/]@codemirror[\\/]/, priority: 2 },
                {
                  name: "react",
                  test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/,
                  priority: 2,
                },
                { name: "vendor", test: /node_modules[\\/]/, priority: 1 },
              ],
            },
          },
        },
      },
    },
  },
  test: {
    include: ["src/**/*.test.ts", "server/**/*.test.ts"],
    environment: "node",
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
  lint: {
    plugins: ["typescript", "unicorn", "oxc", "react"],
    jsPlugins: [{ name: "vite-plus", specifier: "vite-plus/oxlint-plugin" }],
    rules: { "vite-plus/prefer-vite-plus-imports": "error" },
    categories: { correctness: "error" },
    options: { typeAware: true, typeCheck: true },
  },
  fmt: {
    sortPackageJson: false,
    ignorePatterns: ["db/migrations/meta/**", "docs/*-backup-proof.json", "void.lock.json"],
  },
  run: {
    tasks: {
      "cached-build": {
        command: "vp build",
        cache: {
          // Void regenerates these from source, void.config.ts and void.lock.json.
          input: [
            { auto: true },
            "!.void/**",
            "!.void-wrangler.jsonc",
            "!.wrangler/**",
            "!.cloudflare/**",
          ],
          output: [".cloudflare/output/**"],
        },
      },
    },
  },
}));
