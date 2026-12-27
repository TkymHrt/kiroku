import type { Miniflare } from "miniflare";
import { createD1TestWorker, migrateTestDatabase } from "./test-worker";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Diary, MutationRequest } from "../src/lib/types";
import { mutateDiary } from "./diaries";
import { MCP_LIMITS } from "./mcp-limits";
import { handleMcp } from "./mcp";
import {
  chargeMcp,
  getMcpDiary,
  listMcpDiaries,
  searchMcpDiaries,
  type McpContext,
} from "./mcp-service";

describe("Read-only diary MCP on D1", () => {
  let runtime: Miniflare;
  let db: D1Database;
  let context: McpContext;
  let epoch: string;
  const date = "2026-10-19";
  const readTools = ["get_diary", "list_diaries", "search_diaries"];
  beforeAll(async () => {
    runtime = createD1TestWorker("mcp-tests");
    db = await migrateTestDatabase(runtime);
  }, 30_000);
  afterAll(async () => {
    await runtime?.dispose();
  });
  beforeEach(async () => {
    epoch = crypto.randomUUID();
    await db.batch([
      db.prepare("DELETE FROM diaries"),
      db.prepare("DELETE FROM mutation_receipts"),
      db.prepare("DELETE FROM mcp_daily_usage"),
      db.prepare("UPDATE app_meta SET value = ? WHERE key = 'database_epoch'").bind(epoch),
    ]);
    context = {
      db: db.withSession("first-primary"),
      secret: "mcp-test-only-secret-at-least-32-characters",
      now: new Date("2026-10-20T15:15:00Z"),
    };
  });
  async function create(body = "今日は公園で散歩。日本語の短語検索。", day = date) {
    const input: MutationRequest = {
      mutationId: crypto.randomUUID(),
      kind: "create",
      id: null,
      expectedVersion: null,
      body,
      epoch,
      absenceToken: null,
    };
    return (await mutateDiary(db, day, input)).diary!;
  }
  async function change(diary: Diary, kind: MutationRequest["kind"], body = "追記した本文") {
    return mutateDiary(db, diary.date, {
      mutationId: crypto.randomUUID(),
      kind,
      id: diary.id,
      expectedVersion: diary.version,
      epoch,
      ...(kind === "update" ? { body } : {}),
    });
  }
  async function usageRows() {
    return (await db.prepare("SELECT COUNT(*) AS n FROM mcp_daily_usage").first<{ n: number }>())!
      .n;
  }
  function rpc(body: unknown, headers: HeadersInit = {}) {
    const requestHeaders = new Headers({
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    });
    new Headers(headers).forEach((value, key) => requestHeaders.set(key, value));
    return new Request("http://localhost/mcp", {
      method: "POST",
      headers: requestHeaders,
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  }

  it("lists bounded dates without bodies, searches literal Japanese and excludes trash", async () => {
    await create();
    const deleted = await create("散歩のゴミ箱", "2026-10-18");
    await change(deleted, "trash");
    const list = await listMcpDiaries(context, { from: "2026-10-01", to: "2026-10-31", limit: 1 });
    expect(list.items).toHaveLength(1);
    expect(list.items[0].date).toBe(date);
    expect(list.items[0]).not.toHaveProperty("body");
    expect(
      (await searchMcpDiaries(context, { query: "散歩", from: "2026-10-01", to: "2026-10-31" }))
        .items,
    ).toHaveLength(1);
    expect(
      (await searchMcpDiaries(context, { query: "%", from: "2026-10-01", to: "2026-10-31" })).items,
    ).toEqual([]);
    await expect(getMcpDiary(context, { date: deleted.date })).rejects.toMatchObject({
      code: "DIARY_NOT_FOUND",
    });
    await expect(
      searchMcpDiaries(context, { query: "a", from: "2026-01-01", to: "2026-10-31" }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      listMcpDiaries(context, { from: "2026-10-01", to: "2026-10-31", limit: 21 }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("has stable date cursors and rejects invalid or unknown arguments", async () => {
    await create();
    await create("前の日", "2026-10-18");
    const first = await listMcpDiaries(context, { from: "2026-10-01", to: "2026-10-31", limit: 1 });
    const second = await listMcpDiaries(context, {
      from: "2026-10-01",
      to: "2026-10-31",
      cursor: first.nextCursor!,
      limit: 1,
    });
    expect(second.items[0].date).toBe("2026-10-18");
    expect(second.nextCursor).toBeNull();
    for (const input of [
      { from: "2026-02-30", to: date },
      { from: date, to: "2026-01-01" },
      { from: date, to: date, sql: "SELECT 1" },
    ])
      await expect(listMcpDiaries(context, input)).rejects.toMatchObject({ status: 400 });
  });

  it("reads all 1,000,000 bytes with Unicode, NUL and controls without truncation", async () => {
    const prefix = "a".repeat(11999) + "🍵\u0000日本語\r\n";
    const body = prefix + "x".repeat(1_000_000 - new TextEncoder().encode(prefix).length);
    await create(body);
    let page = await getMcpDiary(context, { date });
    expect(page.complete).toBe(false);
    expect(page).not.toHaveProperty("sourceToken");
    let actual = page.body;
    let calls = 1;
    while (page.nextCursor) {
      page = await getMcpDiary(context, { date, cursor: page.nextCursor });
      actual += page.body;
      calls++;
      expect(new TextEncoder().encode(page.body).length).toBeLessThanOrEqual(MCP_LIMITS.chunkBytes);
    }
    expect(actual).toBe(body);
    expect(calls).toBeLessThanOrEqual(85);
    expect(page.complete).toBe(true);
    expect(page).not.toHaveProperty("sourceToken");
  });

  it("rejects tampered cursors, skipped offsets and changes during a multi-part read", async () => {
    const diary = await create("a".repeat(13000));
    const page = await getMcpDiary(context, { date });
    await expect(getMcpDiary(context, { date, offset: 12000 })).rejects.toMatchObject({
      status: 400,
    });
    await expect(
      getMcpDiary(context, { date, cursor: page.nextCursor + "x" }),
    ).rejects.toMatchObject({ code: "INVALID_TOKEN" });
    await expect(
      getMcpDiary(context, { date: "2026-10-18", cursor: page.nextCursor }),
    ).rejects.toMatchObject({ status: 400 });
    await change(diary, "update");
    await expect(getMcpDiary(context, { date, cursor: page.nextCursor })).rejects.toMatchObject({
      code: "SOURCE_CHANGED",
    });
  });

  it("rejects a signed cursor after database recovery", async () => {
    await create("a".repeat(13000));
    const page = await getMcpDiary(context, { date });
    await db
      .prepare("UPDATE app_meta SET value = ? WHERE key = 'database_epoch'")
      .bind(crypto.randomUUID())
      .run();
    await expect(getMcpDiary(context, { date, cursor: page.nextCursor })).rejects.toMatchObject({
      code: "SOURCE_CHANGED",
    });
  });

  it("returns only diary metadata, excerpts and original content", async () => {
    const diary = await create("公園で散歩。");
    const range = { from: date, to: date };
    const list = await listMcpDiaries(context, range);
    const search = await searchMcpDiaries(context, { ...range, query: "散歩" });
    const read = await getMcpDiary(context, { date });
    const metadata = { id: diary.id, date, version: diary.version, updatedAt: diary.updatedAt };
    expect(list.items).toEqual([metadata]);
    expect(search.items).toEqual([{ ...metadata, excerpt: diary.body }]);
    expect(read.body).toBe(diary.body);
    for (const key of ["summary", "summaryStatus", "summaryRevision", "sourceToken"])
      expect(read).not.toHaveProperty(key);
  });

  it.each(["list_pending_summaries", "save_summary"])(
    "rejects retired tool %s before charging usage",
    async (name) => {
      const response = await handleMcp(
        rpc({ id: 1, jsonrpc: "2.0", method: "tools/call", params: { name, arguments: {} } }),
        context,
      );
      expect(await response.json()).toMatchObject({
        error: { code: -32602, message: "Unknown tool" },
      });
      expect(await usageRows()).toBe(0);
    },
  );

  it("enforces daily shared budgets under concurrency and resets at Tokyo midnight", async () => {
    await db
      .prepare("INSERT INTO mcp_daily_usage VALUES (?, ?, ?, ?)")
      .bind("2026-10-21", 499, 20, 1_992_000)
      .run();
    await expect(chargeMcp(context, "get_diary")).rejects.toMatchObject({ status: 429 });
    await expect(chargeMcp(context, "search_diaries")).rejects.toMatchObject({ status: 429 });
    const result = await Promise.allSettled([
      chargeMcp(context, "list_diaries"),
      chargeMcp(context, "list_diaries"),
    ]);
    expect(result.filter((item) => item.status === "fulfilled")).toHaveLength(1);
    context.now = new Date("2026-10-21T15:00:00Z");
    await chargeMcp(context, "search_diaries");
    expect(await usageRows()).toBe(1);
  });

  it.each(["2025-03-26", "2025-06-18", "2025-11-25"])(
    "negotiates %s and accepts its protocol header",
    async (protocolVersion) => {
      const response = await handleMcp(
        rpc({
          id: 1,
          jsonrpc: "2.0",
          method: "initialize",
          params: {
            protocolVersion,
            capabilities: {},
            clientInfo: { name: "kiroku-test", version: "1" },
          },
        }),
        context,
      );
      expect(await response.json()).toMatchObject({ result: { protocolVersion } });
      const list = await handleMcp(
        rpc(
          { id: 2, jsonrpc: "2.0", method: "tools/list" },
          { "mcp-protocol-version": protocolVersion },
        ),
        context,
      );
      const { result } = (await list.json()) as { result: { tools: { name: string }[] } };
      expect(result.tools.map((tool) => tool.name).sort()).toEqual(readTools);
    },
  );

  it("exposes only the three read-only diary tools to the official SDK", async () => {
    await create();
    const client = new Client({ name: "kiroku-test", version: "1" });
    const transport = new StreamableHTTPClientTransport(new URL("https://mcp.example/mcp"), {
      fetch: async (input, init) => handleMcp(new Request(input, init), context),
    });
    await client.connect(transport);
    try {
      const { tools } = await client.listTools();
      expect(tools.map((tool) => tool.name).sort()).toEqual(readTools);
      for (const tool of tools) {
        expect(tool.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
      }
      const range = { from: date, to: date };
      for (const call of [
        { name: "list_diaries", arguments: range },
        { name: "search_diaries", arguments: { ...range, query: "散歩" } },
        { name: "get_diary", arguments: { date } },
      ]) {
        expect((await client.callTool(call)).isError).toBeUndefined();
      }
    } finally {
      await client.close();
    }
  });

  it("handles notifications, invalid methods, input sizes and response limits without leaking text", async () => {
    expect((await handleMcp(new Request("http://localhost/mcp"), context)).status).toBe(405);
    expect(
      (await handleMcp(rpc({ jsonrpc: "2.0", method: "notifications/initialized" }), context))
        .status,
    ).toBe(202);
    expect((await handleMcp(rpc("["), context)).status).toBe(400);
    expect((await handleMcp(rpc("x".repeat(32001)), context)).status).toBe(413);
    expect((await handleMcp(rpc([], {}), context)).status).toBe(400);
    expect(
      (
        await handleMcp(
          rpc({ id: 1, jsonrpc: "2.0", method: "ping" }, { "mcp-protocol-version": "invalid" }),
          context,
        )
      ).status,
    ).toBe(400);
    const unknown = (await (
      await handleMcp(rpc({ id: 1, jsonrpc: "2.0", method: "execute_sql" }), context)
    ).json()) as { error: { code: number } };
    expect(unknown.error.code).toBe(-32601);
    await create("\u0000".repeat(12000));
    const response = await handleMcp(
      rpc({
        id: 1,
        jsonrpc: "2.0",
        method: "tools/call",
        params: { name: "get_diary", arguments: { date } },
      }),
      context,
    );
    expect(new TextEncoder().encode(await response.text()).length).toBeLessThan(
      MCP_LIMITS.responseBytes,
    );
  });
});
