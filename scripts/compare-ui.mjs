import { readFileSync } from "node:fs";
import { join } from "node:path";
import { brotliCompressSync, gzipSync } from "node:zlib";
import { chromium } from "@playwright/test";

const [baseline, candidate = ".cloudflare/output/v1/workers/default/assets", count = "20"] =
  process.argv.slice(2);
if (!baseline || !Number.isInteger(+count) || +count < 1) {
  throw new Error("Usage: node scripts/compare-ui.mjs BASELINE_ASSETS [CANDIDATE_ASSETS] [ROUNDS]");
}

function build(root) {
  const html = readFileSync(join(root, "index.html"), "utf8");
  const files = new Map([["/", { body: html, contentType: "text/html; charset=utf-8" }]]);
  let js = 0,
    gzip = 0,
    brotli = 0;
  for (const [, path] of html.matchAll(/(?:src|href)="(\/assets\/[\w.-]+\.(?:js|css))"/g)) {
    if (files.has(path)) continue;
    const body = readFileSync(join(root, path));
    const script = path.endsWith(".js");
    files.set(path, { body, contentType: script ? "text/javascript" : "text/css" });
    if (script) {
      js += body.length;
      gzip += gzipSync(body).length;
      brotli += brotliCompressSync(body).length;
    }
  }
  if (!js) throw new Error("No startup scripts");
  return { files, js, gzip, brotli, samples: [] };
}

const items = Array.from({ length: 30 }, (_, i) => ({
  id: String(i),
  date: new Date(Date.UTC(2080, 9, 30 - i)).toISOString().slice(0, 10),
  createdAt: "2080-10-30T00:00:00Z",
  updatedAt: "2080-10-30T00:00:00Z",
  deletedAt: null,
  version: 1,
}));
const body =
  "## 架空の日記\n\n今日は散歩に出かけた。\n**明日**の予定も書いた。\n\n- [ ] 買い物\n- [x] 読書\n\n".repeat(
    25,
  );
const epoch = "benchmark";
const path = "/api/diaries/" + items[0].date;
const api = new Map([
  ["/api/session", { authenticated: true, email: "local-development" }],
  ["/api/diaries", { items, nextCursor: null, epoch }],
  [path, { diary: { ...items[0], body }, epoch, absenceToken: null }],
  [path + "/neighbors", { previous: items[1].date, next: null }],
]);

async function measure(browser, { files }) {
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    locale: "ja-JP",
    serviceWorkers: "block",
  });
  try {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    // Intercept every request. No development server, real API, or existing browser data.
    await page.route("**/*", async (route) => {
      const { pathname } = new URL(route.request().url());
      if (pathname === "/favicon.svg") return route.fulfill({ status: 204 });
      if (files.has(pathname)) return route.fulfill(files.get(pathname));
      if (api.has(pathname) && route.request().method() === "GET")
        return route.fulfill({ json: api.get(pathname) });
      errors.push("Unexpected request: " + pathname);
      await route.abort();
    });
    await page.addInitScript(() => {
      // Record the DOM update plus synchronous layout, excluding Playwright's polling delay.
      const times = {};
      window.timings = times;
      let start = 0;
      let initialSize;
      const observer = new MutationObserver(() => {
        if (!times.list && document.querySelectorAll(".diary-row").length === 30) finish("list");
        else if (
          times.list &&
          !times.open &&
          document.querySelector(".cm-content")?.textContent.includes("架空の日記")
        )
          finish("open");
        else if (
          times.open &&
          !times.preview &&
          document.querySelectorAll(".markdown-preview input").length === 50
        )
          finish("preview");
        else if (
          times.preview &&
          !times.input &&
          initialSize &&
          document.querySelector(".editor-footer").textContent !== initialSize
        )
          finish("input");
      });
      function finish(key) {
        document.body.getBoundingClientRect();
        times[key] = performance.now() - start;
      }
      observer.observe(document, { subtree: true, childList: true, characterData: true });
      document.addEventListener(
        "click",
        (e) => {
          if (e.target.closest(".diary-row, #preview-tab")) start = performance.now();
        },
        true,
      );
      document.addEventListener(
        "keydown",
        (e) => {
          if (e.key === "x") {
            initialSize = document.querySelector(".editor-footer").textContent;
            start = performance.now();
          }
        },
        true,
      );
    });
    await page.goto("https://kiroku.invalid/");
    const wait = (key) =>
      page.waitForFunction((key) => window.timings[key] > 0, key, { timeout: 8000 });
    await wait("list");
    await page.locator(".diary-row").first().click();
    await wait("open");
    await page.locator("#preview-tab").click();
    await wait("preview");
    await page.locator("#edit-tab").click();
    await page.locator(".cm-content").press("x");
    await wait("input");
    if (errors.length) throw new Error(errors.join(", "));
    return await page.evaluate(() => window.timings);
  } finally {
    await page.close();
  }
}

const builds = [build(baseline), build(candidate)];
const browser = await chromium.launch({ channel: "msedge" });
try {
  console.log({ edge: browser.version(), rounds: +count, characters: body.length });
  for (let round = 0; round <= +count; round++) {
    for (const target of round % 2 ? builds : [...builds].reverse()) {
      const sample = await measure(browser, target);
      if (round) target.samples.push(sample);
    }
  }
  for (const [index, { js, gzip, brotli, samples }] of builds.entries()) {
    const summary = {};
    for (const key of Object.keys(samples[0])) {
      const values = samples.map((s) => s[key]).sort((a, b) => a - b);
      const n = values.length;
      summary[key] = {
        fasterPairs: samples.filter((sample, i) => sample[key] < builds[1 - index].samples[i][key])
          .length,
        median: +((values[Math.floor((n - 1) / 2)] + values[Math.floor(n / 2)]) / 2).toFixed(1),
        p90: +values[Math.ceil(n * 0.9) - 1].toFixed(1),
      };
    }
    console.log({ build: index === 0 ? "baseline" : "candidate", js, gzip, brotli, summary });
  }
} finally {
  await browser.close();
}
