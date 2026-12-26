import { Miniflare, type MiniflareOptions } from "miniflare";

type WorkerConfig = MiniflareOptions["workers"][number]["config"];

export function createTestWorker(script: string, bindings: Pick<WorkerConfig, "env" | "assets">) {
  return new Miniflare({
    workers: [
      {
        config: {
          name: "kiroku-test",
          compatibilityDate: "2026-02-24",
          manifest: {
            mainModule: "index.mjs",
            modules: { "index.mjs": { type: "esm", contents: script } },
          },
          ...bindings,
        },
      },
    ],
  });
}

export function createD1TestWorker(id: string) {
  return createTestWorker('export default { fetch() { return new Response("test"); } }', {
    env: { DB: { type: "d1", id } },
  });
}
