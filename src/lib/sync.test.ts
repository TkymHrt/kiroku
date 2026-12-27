import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { IDBFactory } from "fake-indexeddb";
import { DraftRepository, DraftRevisionConflict, emptyDraft } from "./drafts";
import { DiarySyncEngine, SyncQueue, retryAfterMilliseconds } from "./sync";
import { createNoteSyncEngine } from "./note-sync";
import { encodeNote, emptyNote, type NoteMutation } from "./notes";
import type { Diary, MutationRequest, MutationResponse } from "./types";

const date = "2026-10-18";
const otherDate = "2026-10-17";
const databases: DraftRepository[] = [];
const engines: DiarySyncEngine[] = [];

function repository(factory = new IDBFactory(), name: string = crypto.randomUUID()) {
  const value = new DraftRepository(name, factory);
  databases.push(value);
  return value;
}

function engine(repo: DraftRepository, server: FakeServer, now?: () => number) {
  const value = new DiarySyncEngine({
    repository: repo,
    fetcher: server.fetch,
    browserEvents: false,
    debounceMs: 1_000_000,
    requestTimeoutMs: 15_000,
    now,
  });
  engines.push(value);
  return value;
}

function json(data: unknown, status = 200, headers?: Record<string, string>) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

function diary(body: string, version = 1, day = date): Diary {
  return {
    id: `id-${day}`,
    date: day,
    body,
    version,
    deletedAt: null,
    createdAt: "2026-10-18T00:00:00.000Z",
    updatedAt: "2026-10-18T00:00:00.000Z",
  };
}

class FakeServer {
  epoch = "epoch-1";
  diaries = new Map<string, Diary>();
  requests: MutationRequest[] = [];
  receipts = new Map<string, { version: number | null; id: string }>();
  tokens = new Map<string, string>();
  loseResponse = false;
  auth = false;
  failure: Response | null = null;
  beforePost: ((day: string) => Promise<void>) | null = null;
  fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const day = (input instanceof Request ? input.url : input.toString()).split("/").at(-1)!;
    if (this.auth) return json({ code: "AUTH_REQUIRED", message: "認証切れ" }, 401);
    if (init?.method !== "POST")
      return json({
        diary: this.diaries.get(day) ?? null,
        epoch: this.epoch,
        absenceToken: this.tokens.get(day) ?? null,
      });
    expect(new Headers(init.headers).get("X-Kiroku-CSRF")).toBe("1");
    const request = JSON.parse(init.body as string) as MutationRequest;
    this.requests.push(request);
    await this.beforePost?.(day);
    if (this.failure) return this.failure.clone();
    const current = this.diaries.get(day) ?? null;
    if (request.epoch !== this.epoch)
      return json(
        {
          code: "EPOCH_CHANGED",
          message: "復旧済み",
          diary: current,
          epoch: this.epoch,
          absenceToken: this.tokens.get(day) ?? null,
        },
        409,
      );
    if (this.receipts.has(request.mutationId)) {
      return json({
        diary: current,
        epoch: this.epoch,
        absenceToken: this.tokens.get(day) ?? null,
        mutationId: request.mutationId,
        appliedVersion: this.receipts.get(request.mutationId)!.version,
        appliedDiaryId: this.receipts.get(request.mutationId)!.id,
        replayed: true,
      } satisfies MutationResponse);
    }
    if (
      (request.kind === "create" &&
        (current || request.absenceToken !== (this.tokens.get(day) ?? null))) ||
      (request.kind !== "create" &&
        (!current || current.id !== request.id || current.version !== request.expectedVersion))
    ) {
      return json(
        {
          code: "CONFLICT",
          message: "別の端末で更新済み",
          diary: current,
          epoch: this.epoch,
          absenceToken: this.tokens.get(day) ?? null,
        },
        409,
      );
    }
    let saved: Diary | null = null;
    if (request.kind === "purge") this.diaries.delete(day);
    else {
      saved = {
        ...(current ?? diary("", 0, day)),
        version: (current?.version ?? 0) + 1,
        body: request.body ?? current?.body ?? "",
        deletedAt:
          request.kind === "trash"
            ? "2026-10-18T01:00:00.000Z"
            : request.kind === "restore"
              ? null
              : (current?.deletedAt ?? null),
      };
      this.diaries.set(day, saved);
    }
    const appliedId = saved?.id ?? current!.id;
    this.receipts.set(request.mutationId, { version: saved?.version ?? null, id: appliedId });
    this.tokens.set(day, request.mutationId);
    if (this.loseResponse) {
      this.loseResponse = false;
      throw new TypeError("response lost");
    }
    return json({
      diary: saved,
      epoch: this.epoch,
      absenceToken: this.tokens.get(day) ?? null,
      mutationId: request.mutationId,
      appliedVersion: saved?.version ?? null,
      appliedDiaryId: appliedId,
      replayed: false,
    } satisfies MutationResponse);
  };
}

afterEach(() => {
  for (const value of engines.splice(0)) value.stop();
  for (const value of databases.splice(0)) value.close();
  vi.useRealTimers();
});

describe("durable draft repository", () => {
  it("commits before resolving and atomically rejects a stale revision from another tab", async () => {
    const factory = new IDBFactory();
    const a = repository(factory, "shared");
    const b = repository(factory, "shared");
    await a.change(date, () => ({ ...emptyDraft(date), body: "端末A", revision: 1, dirty: true }));
    expect((await b.get(date))?.body).toBe("端末A");
    await expect(
      b.change(date, (current) => {
        if (current?.revision !== 0) throw new DraftRevisionConflict(current);
        return { ...current!, body: "古い画面" };
      }),
    ).rejects.toBeInstanceOf(DraftRevisionConflict);
    expect((await a.get(date))?.body).toBe("端末A");
  });

  it("serializes quick edits and keeps oversized UTF-8 text locally without sending it", async () => {
    const repo = repository();
    const server = new FakeServer();
    const app = engine(repo, server);
    await app.start();
    await app.open(date);
    const writes = [
      app.edit(date, "一"),
      app.edit(date, "一二"),
      app.edit(date, "あ".repeat(333_334)),
    ];
    await Promise.all(writes);
    await app.retry(date);
    expect((await repo.get(date))?.body).toHaveLength(333_334);
    expect((await repo.get(date))?.revision).toBe(3);
    expect(app.getStatus(date)).toBe("error");
    expect(server.requests).toHaveLength(0);
  });

  it("refreshes a synced cache in the current shape without resetting the editor revision", async () => {
    const repo = repository();
    const server = new FakeServer();
    server.diaries.set(date, diary("saved"));
    await repo.change(date, () => ({ ...emptyDraft(date), revision: 7, obsolete: true }));
    const app = engine(repo, server);
    await app.start();
    await app.open(date);
    const cached = await repo.get(date);
    expect(cached).toMatchObject({ body: "saved", revision: 7 });
    expect(cached).not.toHaveProperty("obsolete");
    expect(server.requests).toHaveLength(0);
  });

  it("keeps local text if the server omits the required absence token", async () => {
    const repo = repository();
    const server = new FakeServer();
    server.fetch = async () => json({ diary: null, epoch: server.epoch });
    const app = engine(repo, server);
    await app.start();
    await app.openLocal(date);
    await app.edit(date, "offline text");
    await app.refresh(date);
    expect(await repo.get(date)).toMatchObject({
      body: "offline text",
      dirty: true,
      epoch: null,
      problem: { kind: "network" },
    });
  });

  it("blocks a stale editor without replacing the other tab’s durable text", async () => {
    const factory = new IDBFactory();
    const repoA = repository(factory, "tabs");
    const repoB = repository(factory, "tabs");
    const server = new FakeServer();
    server.diaries.set(date, diary("base"));
    const a = engine(repoA, server);
    const b = engine(repoB, server);
    await a.start();
    await b.start();
    await a.open(date);
    await b.open(date);
    await a.edit(date, "new tab A");
    await expect(b.edit(date, "old tab B")).rejects.toBeInstanceOf(DraftRevisionConflict);
    expect((await repoA.get(date))?.body).toBe("new tab A");
    expect(b.getDraft(date)?.body).toBe("old tab B");
    await expect(b.flushLocal(date)).rejects.toThrow("端末内保存");
  });
});

describe("sync without losing local changes", () => {
  it.each([false, true])(
    "resumes without taking a suspended lease (pageshow before transaction completion: %s)",
    async (earlyResume) => {
      const events = new EventTarget();
      vi.stubGlobal("window", events);
      vi.stubGlobal("document", new EventTarget());
      const repo = repository();
      const server = new FakeServer();
      const app = new DiarySyncEngine({
        repository: repo,
        fetcher: server.fetch,
        debounceMs: 1_000_000,
        channelName: crypto.randomUUID(),
      });
      try {
        await app.start();
        await app.open(date);
        await app.edit(date, "durable");
        const read = repo.get.bind(repo);
        const change = repo.change.bind(repo);
        vi.spyOn(repo, "get").mockImplementationOnce(async (day) => {
          const record = await read(day);
          events.dispatchEvent(new Event("pagehide"));
          if (earlyResume) {
            vi.spyOn(repo, "change").mockImplementationOnce(async (key, update) => {
              const result = await change(key, update);
              expect(result?.lease).toBeUndefined();
              events.dispatchEvent(new Event("pageshow"));
              // Let the wake timer run while the original sync still owns the active slot.
              await new Promise((resolve) => setTimeout(resolve, 0));
              return result;
            });
          }
          return record;
        });
        await app.retry(date);
        if (!earlyResume) {
          events.dispatchEvent(new Event("online"));
          await app.retry(date);
          expect(server.requests).toHaveLength(0);
          expect((await repo.get(date))?.lease).toBeUndefined();
          events.dispatchEvent(new Event("pageshow"));
        }
        await vi.waitFor(() => expect(app.getStatus(date)).toBe("saved"));
        expect(server.requests).toHaveLength(1);
        expect(server.diaries.get(date)?.body).toBe("durable");
      } finally {
        app.stop();
        vi.unstubAllGlobals();
      }
    },
  );

  it("does not create on open or after clearing a new draft, but retains an existing empty diary", async () => {
    const repo = repository();
    const server = new FakeServer();
    const app = engine(repo, server);
    await app.start();
    await app.open(date);
    await app.retry(date);
    expect(server.requests).toHaveLength(0);
    await app.edit(date, "new");
    await app.edit(date, "");
    await app.retry(date);
    expect(server.requests).toHaveLength(0);
    server.diaries.set(date, diary("saved"));
    await app.open(date);
    await app.edit(date, "");
    await app.retry(date);
    expect(server.requests).toHaveLength(1);
    expect(server.diaries.get(date)?.body).toBe("");
    expect(app.getStatus(date)).toBe("saved");
  });

  it("reuses a persisted mutation after a lost response and a browser restart", async () => {
    let now = 100_000;
    const repo = repository();
    const server = new FakeServer();
    const first = engine(repo, server, () => now);
    await first.start();
    await first.open(date);
    await first.edit(date, "original");
    server.loseResponse = true;
    await first.retry(date);
    const operationId = (await repo.get(date))?.pending?.mutationId;
    expect(operationId).toBeTruthy();
    expect(server.diaries.get(date)?.version).toBe(1);
    first.stop();
    const next = engine(repo, server, () => now);
    await next.start();
    await next.edit(date, "newer local");
    now += 1000;
    await next.retry(date);
    expect(server.requests[1]?.mutationId).toBe(operationId);
    expect(next.getDraft(date)?.body).toBe("newer local");
    await next.retry(date);
    expect(server.diaries.get(date)?.body).toBe("newer local");
    expect(server.diaries.get(date)?.version).toBe(2);
    expect(next.getStatus(date)).toBe("saved");
  });

  it("shares two upload slots with notes without leasing or freezing a queued edit early", async () => {
    const queue = new SyncQueue();
    const run = vi.spyOn(queue, "run");
    const server = new FakeServer();
    const noteRepo = repository();
    const options = { queue, browserEvents: false, debounceMs: 1_000_000 };
    const app = new DiarySyncEngine({
      ...options,
      repository: repository(),
      fetcher: server.fetch,
    });
    const id = crypto.randomUUID();
    const posted: NoteMutation[] = [];
    const notes = createNoteSyncEngine({
      ...options,
      repository: noteRepo,
      fetcher: async (_, init) => {
        const state = { epoch: server.epoch, absenceToken: null };
        if (init?.method !== "POST") return json({ ...state, note: null });
        const mutation = JSON.parse(init.body as string) as NoteMutation;
        posted.push(mutation);
        return json({
          ...state,
          note: {
            ...mutation.content,
            id,
            version: 1,
            deletedAt: null,
            createdAt: "2026-10-18T00:00:00Z",
            updatedAt: "2026-10-18T00:00:00Z",
          },
          mutationId: mutation.mutationId,
          appliedNoteId: id,
          appliedVersion: 1,
          replayed: false,
        });
      },
    });
    engines.push(app, notes);
    await Promise.all([app.start(), notes.start()]);
    await Promise.all([app.open(date), app.open(otherDate), notes.open(id)]);
    const content = (body: string) => encodeNote({ ...emptyNote(), body });
    await Promise.all([
      app.edit(date, "a"),
      app.edit(otherDate, "b"),
      notes.edit(id, content("first")),
    ]);
    const releases: (() => void)[] = [];
    server.beforePost = () => new Promise<void>((resolve) => releases.push(resolve));
    const syncing = app.retry();
    await vi.waitFor(() => expect(releases).toHaveLength(2));
    const waiting = notes.retry(id);
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(3));
    expect(app.getUnsyncedCount()).toBe(2);
    expect(notes.getUnsyncedCount()).toBe(1);
    await notes.edit(id, content("latest"));
    const queued = await noteRepo.get(id);
    expect(queued?.body).toBe(content("latest"));
    expect(queued?.pending).toBeNull();
    expect(queued?.lease).toBeUndefined();
    expect(posted).toHaveLength(0);
    releases[0]();
    await waiting;
    expect(posted).toHaveLength(1);
    expect(posted[0].content?.body).toBe("latest");
    expect(notes.getUnsyncedCount()).toBe(0);
    releases[1]();
    await syncing;
    expect(app.getUnsyncedCount()).toBe(0);
  });

  it("applies independently completed dates to the correct draft", async () => {
    const repo = repository();
    const server = new FakeServer();
    const app = engine(repo, server);
    await app.start();
    await Promise.all([app.open(date), app.open(otherDate)]);
    await Promise.all([app.edit(date, "today"), app.edit(otherDate, "yesterday")]);
    let release!: () => void;
    server.beforePost = (day) =>
      day === date
        ? new Promise<void>((resolve) => {
            release = resolve;
          })
        : Promise.resolve();
    const syncing = app.retry();
    while (!release) await new Promise((resolve) => setTimeout(resolve, 0));
    while (app.getStatus(otherDate) !== "saved")
      await new Promise((resolve) => setTimeout(resolve, 0));
    expect(app.getDraft(otherDate)?.diary?.body).toBe("yesterday");
    expect(app.getDraft(date)?.body).toBe("today");
    release();
    await syncing;
    expect(app.getDraft(date)?.diary?.body).toBe("today");
  });

  it("restores the unsynced count once and skips clean cached entries on bulk retry", async () => {
    const repo = repository();
    const server = new FakeServer();
    await repo.change(date, () => ({ ...emptyDraft(date), epoch: server.epoch }));
    await repo.change(otherDate, () => ({
      ...emptyDraft(otherDate),
      body: "offline",
      dirty: true,
      epoch: server.epoch,
    }));
    const app = engine(repo, server);
    const changes = vi.spyOn(repo, "change");
    const notify = vi.fn();
    app.subscribe(notify);
    await app.start();
    expect(notify).toHaveBeenCalledTimes(1);
    expect(app.getUnsyncedCount()).toBe(1);
    await app.retry();
    expect(changes.mock.calls.every(([target]) => target === otherDate)).toBe(true);
    expect(server.diaries.get(otherDate)?.body).toBe("offline");
    expect(app.getUnsyncedCount()).toBe(0);
  });

  it("does not mark a newer local edit saved when an earlier request completes", async () => {
    const repo = repository();
    const server = new FakeServer();
    const app = engine(repo, server);
    await app.start();
    await app.open(date);
    await app.edit(date, "first");
    let release!: () => void;
    server.beforePost = () =>
      new Promise<void>((resolve) => {
        release = resolve;
      });
    const syncing = app.retry(date);
    while (!release) await new Promise((resolve) => setTimeout(resolve, 0));
    await app.edit(date, "second");
    release();
    await syncing;
    expect(app.getDraft(date)?.body).toBe("second");
    expect(app.getDraft(date)?.diary?.body).toBe("first");
    expect(app.getStatus(date)).not.toBe("saved");
  });

  it("preserves both versions on conflict and rechecks server version during resolution", async () => {
    const repo = repository();
    const server = new FakeServer();
    server.diaries.set(date, diary("base"));
    const app = engine(repo, server);
    await app.start();
    await app.open(date);
    await app.edit(date, "local");
    server.diaries.set(date, diary("server", 2));
    await app.retry(date);
    expect(app.getStatus(date)).toBe("conflict");
    expect(app.getDraft(date)?.body).toBe("local");
    expect(app.getDraft(date)?.problem?.server?.body).toBe("server");
    server.diaries.set(date, diary("server changed again", 3));
    await expect(app.resolve(date, "local")).rejects.toThrow("再び更新");
    expect(app.getDraft(date)?.body).toBe("local");
    await app.resolve(date, "merge", "merged");
    await app.retry(date);
    expect(server.diaries.get(date)?.body).toBe("merged");
  });

  it("acknowledges an ambiguous save but stops if another device has already advanced it", async () => {
    let now = 100_000;
    const repo = repository();
    const server = new FakeServer();
    const app = engine(repo, server, () => now);
    await app.start();
    await app.open(date);
    await app.edit(date, "local");
    server.loseResponse = true;
    await app.retry(date);
    server.diaries.set(date, diary("other device", 2));
    now += 1000;
    await app.retry(date);
    expect(app.getStatus(date)).toBe("conflict");
    expect(app.getDraft(date)?.body).toBe("local");
    expect(app.getDraft(date)?.problem?.server?.body).toBe("other device");
    expect(app.getDraft(date)?.pending).toBeNull();
  });

  it("detects a recreated diary even if its version matches the old receipt", async () => {
    let now = 100_000;
    const repo = repository();
    const server = new FakeServer();
    const app = engine(repo, server, () => now);
    await app.start();
    await app.open(date);
    await app.edit(date, "original diary");
    server.loseResponse = true;
    await app.retry(date);
    server.diaries.set(date, { ...diary("recreated diary", 1), id: "new-id" });
    now += 1000;
    await app.retry(date);
    expect(app.getStatus(date)).toBe("conflict");
    expect(app.getDraft(date)?.body).toBe("original diary");
    expect(app.getDraft(date)?.problem?.server?.id).toBe("new-id");
  });

  it("does not send an unsent old create after another device creates and purges the date", async () => {
    const repo = repository();
    const server = new FakeServer();
    const app = engine(repo, server);
    await app.start();
    await app.open(date);
    await app.edit(date, "unsent old draft");
    server.tokens.set(date, "created-and-purged-on-another-device");
    await app.retry(date);
    expect(server.requests[0]?.absenceToken).toBeNull();
    expect(app.getStatus(date)).toBe("conflict");
    expect(server.diaries.has(date)).toBe(false);
    await app.open(date);
    expect(app.getDraft(date)?.absenceToken).toBeNull();
    expect(app.getDraft(date)?.body).toBe("unsent old draft");
    await app.resolve(date, "local");
    await app.retry(date);
    expect(server.requests.at(-1)?.absenceToken).toBe("created-and-purged-on-another-device");
    expect(server.diaries.get(date)?.body).toBe("unsent old draft");
  });

  it("detects an absent-date generation change on reopening before making any request", async () => {
    const repo = repository();
    const server = new FakeServer();
    const app = engine(repo, server);
    await app.start();
    await app.open(date);
    await app.edit(date, "old local");
    server.tokens.set(date, "purged-generation");
    await app.open(date);
    expect(app.getStatus(date)).toBe("conflict");
    expect(server.requests).toHaveLength(0);
    expect(app.getDraft(date)?.absenceToken).toBeNull();
  });

  it("requires confirmation for an offline unobserved draft whose date has deletion history", async () => {
    const repo = repository();
    const server = new FakeServer();
    const app = engine(repo, server);
    await app.start();
    await app.edit(date, "created before first successful server read");
    server.tokens.set(date, "other-device-purged");
    await app.retry(date);
    expect(app.getStatus(date)).toBe("conflict");
    expect(server.requests).toHaveLength(0);
    expect(app.getDraft(date)?.body).toBe("created before first successful server read");
  });

  it("requires a deliberate recovery decision after a database epoch change", async () => {
    const repo = repository();
    const server = new FakeServer();
    server.diaries.set(date, diary("before"));
    const app = engine(repo, server);
    await app.start();
    await app.open(date);
    await app.edit(date, "unsynced");
    server.epoch = "restored-epoch";
    await app.retry(date);
    expect(app.getDraft(date)?.problem?.kind).toBe("recovery");
    expect(app.getDraft(date)?.body).toBe("unsynced");
    await app.resolve(date, "local");
    await app.retry(date);
    expect(server.diaries.get(date)?.body).toBe("unsynced");
  });

  it("pauses authentication failures and retains draft until an authenticated manual retry", async () => {
    const repo = repository();
    const server = new FakeServer();
    const app = engine(repo, server);
    await app.start();
    await app.open(date);
    await app.edit(date, "keep me");
    server.auth = true;
    await app.retry(date);
    expect(app.getStatus(date)).toBe("auth");
    expect((await repo.get(date))?.body).toBe("keep me");
    server.auth = false;
    await app.retry(date);
    expect(app.getStatus(date)).toBe("saved");
  });

  it("respects Retry-After even on manual retry", async () => {
    let now = 100_000;
    const repo = repository();
    const server = new FakeServer();
    const app = engine(repo, server, () => now);
    await app.start();
    await app.open(date);
    await app.edit(date, "keep me");
    server.failure = json({ code: "RATE_LIMIT", message: "wait" }, 429, { "Retry-After": "60" });
    await app.retry(date);
    expect(app.getDraft(date)?.retryAt).toBe(now + 60_000);
    server.failure = null;
    await app.retry(date);
    expect(server.requests).toHaveLength(1);
    now += 60_000;
    await app.retry(date);
    expect(app.getStatus(date)).toBe("saved");
  });

  it("immediately retries a deliberate read after a network failure without changing the diary", async () => {
    const repo = repository();
    const server = new FakeServer();
    server.diaries.set(date, diary("saved text"));
    let unavailable = true;
    const app = new DiarySyncEngine({
      repository: repo,
      browserEvents: false,
      now: () => 100_000,
      fetcher: async (input, init) => {
        if (unavailable) throw new TypeError("Failed to fetch");
        return server.fetch(input, init);
      },
    });
    engines.push(app);
    await app.start();
    await app.open(date);
    expect(app.getDraft(date)?.retryAt).toBeGreaterThan(100_000);
    unavailable = false;
    await app.retry(date);
    expect(app.getDraft(date)?.body).toBe("saved text");
    expect(app.getDraft(date)?.problem).toBeNull();
    expect(server.diaries.get(date)?.version).toBe(1);
    expect(server.requests).toHaveLength(0);
  });

  it("still honors the server Retry-After for a deliberate read retry", async () => {
    const repo = repository();
    const server = new FakeServer();
    server.diaries.set(date, diary("saved text"));
    let now = 100_000;
    let unavailable = true;
    let requests = 0;
    const app = new DiarySyncEngine({
      repository: repo,
      browserEvents: false,
      now: () => now,
      fetcher: async (input, init) => {
        requests++;
        return unavailable
          ? json({ code: "RATE_LIMITED", message: "wait" }, 429, { "Retry-After": "60" })
          : server.fetch(input, init);
      },
    });
    engines.push(app);
    await app.start();
    await app.open(date);
    unavailable = false;
    await app.retry(date);
    expect(requests).toBe(1);
    expect(app.getDraft(date)?.problem?.kind).toBe("network");
    now += 60_000;
    await app.retry(date);
    expect(requests).toBe(2);
    expect(app.getDraft(date)?.body).toBe("saved text");
    expect(app.getDraft(date)?.problem).toBeNull();
    expect(server.diaries.get(date)?.version).toBe(1);
  });

  it("never recreates a purged diary through a stale update", async () => {
    const repo = repository();
    const server = new FakeServer();
    server.diaries.set(date, diary("saved"));
    const app = engine(repo, server);
    await app.start();
    await app.open(date);
    await app.mutate(date, "trash");
    await app.mutate(date, "purge");
    expect(server.diaries.has(date)).toBe(false);
    await app.edit(date, "stale editor");
    await app.retry(date);
    expect(app.getStatus(date)).toBe("conflict");
    expect(server.requests.filter((request) => request.kind === "create")).toHaveLength(0);
  });

  it("holds local content and blocks navigation if IndexedDB cannot commit", async () => {
    const repo = repository();
    const server = new FakeServer();
    const app = engine(repo, server);
    await app.start();
    await app.open(date);
    const original = repo.change.bind(repo);
    repo.change = async () => {
      throw new DOMException("quota", "QuotaExceededError");
    };
    await expect(app.edit(date, "unsaved but visible")).rejects.toThrow();
    expect(app.getDraft(date)?.body).toBe("unsaved but visible");
    await expect(app.flushLocal()).rejects.toThrow("端末内保存");
    repo.change = original;
    await app.retry(date);
    expect(app.getStatus(date)).toBe("saved");
  });

  it("allows server text and a scratch editor when IndexedDB is unavailable at startup", async () => {
    const repo = repository();
    const server = new FakeServer();
    server.diaries.set(date, diary("server text"));
    const failure = async () => {
      throw new DOMException("storage unavailable", "UnknownError");
    };
    repo.list = failure;
    repo.get = failure;
    repo.change = failure;
    const app = engine(repo, server);
    await app.start();
    expect((await app.open(date)).body).toBe("server text");
    expect(app.getStatus(date)).toBe("error");
    await expect(app.edit(date, "scratch text")).rejects.toThrow();
    expect(app.getDraft(date)?.body).toBe("scratch text");
    await expect(app.flushLocal(date)).rejects.toThrow("端末内保存");
  });

  it("does not replace uncommitted memory text when authentication restarts the engine", async () => {
    const repo = repository();
    const server = new FakeServer();
    server.diaries.set(date, diary("server"));
    const app = engine(repo, server);
    await app.start();
    await app.open(date);
    const original = repo.change.bind(repo);
    repo.change = async () => {
      throw new DOMException("quota", "QuotaExceededError");
    };
    await expect(app.edit(date, "memory only")).rejects.toThrow();
    app.stop();
    await app.start();
    expect(app.getDraft(date)?.body).toBe("memory only");
    repo.change = original;
    await app.retry(date);
    expect(server.diaries.get(date)?.body).toBe("memory only");
  });

  it("refreshes a clean cached diary after an initial read failure", async () => {
    const repo = repository();
    const server = new FakeServer();
    server.diaries.set(date, diary("old"));
    const app = engine(repo, server);
    await app.start();
    await app.open(date);
    server.auth = true;
    await app.open(date);
    expect(app.getStatus(date)).toBe("auth");
    server.auth = false;
    server.diaries.set(date, diary("new", 2));
    await app.retry(date);
    expect(app.getDraft(date)?.body).toBe("new");
    expect(app.getStatus(date)).toBe("saved");
  });
});

describe("local editing during slow requests", () => {
  it("allows a throttled document transfer past 15 seconds while keeping editing and its lease", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let now = 100_000;
    const repo = repository();
    const server = new FakeServer();
    let signal!: AbortSignal;
    let entered!: () => void;
    const waiting = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const app = new DiarySyncEngine({
      repository: repo,
      browserEvents: false,
      debounceMs: 1_000_000,
      now: () => now,
      fetcher: (input, init) => {
        if (init?.method !== "POST") return server.fetch(input, init);
        signal = init.signal!;
        entered();
        return new Promise<Response>(() => {});
      },
    });
    engines.push(app);
    await app.start();
    await app.open(date);
    await app.edit(date, "request text");
    const syncing = app.retry(date);
    await waiting;
    const pending = (await repo.get(date))!.pending;
    expect((await repo.get(date))?.lease?.until).toBe(now + 190_000);
    await vi.advanceTimersByTimeAsync(15_001);
    expect(signal.aborted).toBe(false);
    expect(app.getStatus(date)).toBe("syncing");
    await app.edit(date, "still writing on the slow connection");
    expect((await repo.get(date))?.body).toBe("still writing on the slow connection");
    expect((await repo.get(date))?.pending).toEqual(pending);
    now += 180_000;
    await vi.advanceTimersByTimeAsync(164_999);
    await syncing;
    expect(signal.aborted).toBe(true);
    expect(app.getStatus(date)).toBe("unsynced");
    expect((await repo.get(date))?.body).toBe("still writing on the slow connection");
    expect((await repo.get(date))?.pending).toEqual(pending);
  });

  it("opens cached text without a request and keeps edits while a deduplicated refresh stalls", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const repo = repository();
    await repo.change(date, () => ({
      ...emptyDraft(date),
      body: "cached text",
      diary: diary("cached text"),
      epoch: "epoch-1",
    }));
    let requests = 0;
    let signal!: AbortSignal;
    const app = new DiarySyncEngine({
      repository: repo,
      browserEvents: false,
      debounceMs: 1_000_000,
      requestTimeoutMs: 15_000,
      fetcher: (_input, init) => {
        requests++;
        signal = init!.signal!;
        return new Promise<Response>(() => {});
      },
    });
    engines.push(app);
    await app.start();
    expect((await app.openLocal(date)).body).toBe("cached text");
    expect(requests).toBe(0);
    const refresh = app.refresh(date);
    expect(app.refresh(date)).toBe(refresh);
    await app.edit(date, "written while waiting");
    expect((await repo.get(date))?.body).toBe("written while waiting");
    await vi.advanceTimersByTimeAsync(15_000);
    await refresh;
    expect(signal.aborted).toBe(true);
    expect(requests).toBe(1);
    expect(app.getDraft(date)?.body).toBe("written while waiting");
    expect(app.getDraft(date)?.problem?.kind).toBe("network");
  });

  it.each([false, true])(
    "ignores an older read after a concurrent save advances the server baseline (existing: %s)",
    async (existing) => {
      const repo = repository();
      const server = new FakeServer();
      if (existing) server.diaries.set(date, diary("before"));
      let hold = false;
      let release!: () => void;
      let entered!: () => void;
      const waiting = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const app = new DiarySyncEngine({
        repository: repo,
        browserEvents: false,
        debounceMs: 1_000_000,
        fetcher: async (input, init) => {
          const snapshot = await server.fetch(input, init);
          if (hold && init?.method === "GET") {
            entered();
            await new Promise<void>((resolve) => {
              release = resolve;
            });
          }
          return snapshot;
        },
      });
      engines.push(app);
      await app.start();
      await app.open(date);
      hold = true;
      const refresh = app.refresh(date);
      await waiting;
      await app.edit(date, "newly saved");
      await app.retry(date);
      expect(app.getStatus(date)).toBe("saved");
      release();
      await refresh;
      expect(app.getDraft(date)?.body).toBe("newly saved");
      expect(app.getDraft(date)?.diary?.body).toBe("newly saved");
      expect(app.getDraft(date)?.diary?.version).toBe(existing ? 2 : 1);
      expect(app.getDraft(date)?.problem).toBeNull();
    },
  );

  it("replays the immutable mutation after its committed response body times out, preserving newer text", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let now = 100_000;
    const repo = repository();
    const server = new FakeServer();
    let stall = true;
    let signal!: AbortSignal;
    let entered!: () => void;
    const waiting = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const app = new DiarySyncEngine({
      repository: repo,
      browserEvents: false,
      debounceMs: 1_000_000,
      requestTimeoutMs: 15_000,
      now: () => now,
      fetcher: async (input, init) => {
        const response = await server.fetch(input, init);
        if (stall && init?.method === "POST") {
          stall = false;
          signal = init.signal!;
          entered();
          return new Response(new ReadableStream(), {
            headers: { "Content-Type": "application/json" },
          });
        }
        return response;
      },
    });
    engines.push(app);
    await app.start();
    await app.open(date);
    await app.edit(date, "original request");
    const syncing = app.retry(date);
    await waiting;
    const pending = (await repo.get(date))!.pending!;
    await app.edit(date, "newer local text");
    await vi.advanceTimersByTimeAsync(15_000);
    await syncing;
    expect(signal.aborted).toBe(true);
    expect(app.getStatus(date)).toBe("unsynced");
    expect((await repo.get(date))?.pending).toEqual(pending);
    expect((await repo.get(date))?.body).toBe("newer local text");
    expect(server.diaries.get(date)?.body).toBe("original request");
    now += 1000;
    await app.retry(date);
    const { revision: _revision, ...payload } = pending;
    expect(server.requests[1]).toEqual(payload);
    expect(app.getDraft(date)?.body).toBe("newer local text");
    await app.retry(date);
    expect(server.diaries.get(date)?.body).toBe("newer local text");
    expect(server.diaries.get(date)?.version).toBe(2);
    expect(app.getStatus(date)).toBe("saved");
  });

  it("does not replace a newer conflict snapshot when an older read times out", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const repo = repository();
    const server = new FakeServer();
    server.diaries.set(date, diary("before"));
    let stall = false;
    const app = new DiarySyncEngine({
      repository: repo,
      browserEvents: false,
      debounceMs: 1_000_000,
      requestTimeoutMs: 15_000,
      fetcher: (input, init) =>
        stall && init?.method === "GET"
          ? new Promise<Response>(() => {})
          : server.fetch(input, init),
    });
    engines.push(app);
    await app.start();
    await app.open(date);
    stall = true;
    const refresh = app.refresh(date);
    await app.edit(date, "local text");
    server.diaries.set(date, diary("other device text", 2));
    await app.retry(date);
    const conflict = app.getDraft(date)?.problem;
    expect(conflict?.kind).toBe("conflict");
    expect(conflict?.server?.body).toBe("other device text");
    await vi.advanceTimersByTimeAsync(15_000);
    await refresh;
    expect(app.getDraft(date)?.problem).toEqual(conflict);
    expect(app.getDraft(date)?.body).toBe("local text");
    expect(app.getStatus(date)).toBe("conflict");
  });

  it("retains stale-tab recovery text when a concurrent refresh fails", async () => {
    const repo = repository();
    const server = new FakeServer();
    server.diaries.set(date, diary("before"));
    let stall = false;
    let rejectRead!: (error: Error) => void;
    const app = new DiarySyncEngine({
      repository: repo,
      browserEvents: false,
      debounceMs: 1_000_000,
      fetcher: (input, init) =>
        stall && init?.method === "GET"
          ? new Promise<Response>((_resolve, reject) => {
              rejectRead = reject;
            })
          : server.fetch(input, init),
    });
    engines.push(app);
    await app.start();
    await app.open(date);
    stall = true;
    const refresh = app.refresh(date);
    await repo.change(date, (current) => ({
      ...current!,
      revision: current!.revision + 1,
      body: "other tab draft",
      dirty: true,
    }));
    await expect(app.edit(date, "this tab recovery text")).rejects.toBeInstanceOf(
      DraftRevisionConflict,
    );
    rejectRead(new TypeError("network unavailable"));
    await refresh;
    expect(app.getDraft(date)?.body).toBe("this tab recovery text");
    expect(app.getDraft(date)?.problem?.kind).toBe("conflict");
    expect((await repo.get(date))?.body).toBe("other tab draft");
    await expect(app.flushLocal(date)).rejects.toThrow("端末内保存");
  });

  it("keeps scratch edits made while a storage-degraded server read is pending", async () => {
    const repo = repository();
    const server = new FakeServer();
    server.diaries.set(date, diary("remote text"));
    const failure = async () => {
      throw new DOMException("storage unavailable", "UnknownError");
    };
    repo.list = failure;
    repo.get = failure;
    repo.change = failure;
    let release!: () => void;
    let entered!: () => void;
    const waiting = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const app = new DiarySyncEngine({
      repository: repo,
      browserEvents: false,
      fetcher: async (input, init) => {
        entered();
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return server.fetch(input, init);
      },
    });
    engines.push(app);
    await app.start();
    const local = await app.openLocal(date);
    expect(local.problem?.kind).toBe("storage");
    const refresh = app.refresh(date);
    await waiting;
    await expect(app.edit(date, "scratch while waiting")).rejects.toThrow();
    release();
    await refresh;
    expect(app.getDraft(date)?.body).toBe("scratch while waiting");
    expect(app.getDraft(date)?.problem?.kind).toBe("storage");
    await expect(app.flushLocal(date)).rejects.toThrow("端末内保存");
  });
});

describe("Retry-After parsing", () => {
  it("supports seconds and dates, and ignores invalid values", () => {
    expect(retryAfterMilliseconds("10", 0)).toBe(10_000);
    expect(retryAfterMilliseconds("Thu, 01 Jan 1970 00:01:00 GMT", 30_000)).toBe(30_000);
    expect(retryAfterMilliseconds("invalid", 0)).toBe(0);
  });
});
