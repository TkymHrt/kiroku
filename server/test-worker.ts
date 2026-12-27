import { readFileSync, readdirSync } from "node:fs";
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

export async function migrateTestDatabase(runtime: Miniflare): Promise<D1Database> {
  const db = (await runtime.getD1Database("DB")) as unknown as D1Database;
  const directory = new URL("../db/migrations/", import.meta.url);
  for (const name of readdirSync(directory)
    .filter((name) => name.endsWith(".sql"))
    .sort()) {
    const sql = readFileSync(new URL(name, directory), "utf8");
    for (const statement of sql.split(";").filter((part) => part.trim()))
      await db.prepare(statement).run();
  }
  return db;
}
