import { chromium, expect } from "@playwright/test";
import { readdir, mkdir } from "node:fs/promises";
import { similarity } from "../server/matching.js";

const url = process.env.TEST_URL || "http://localhost:5173";
const capture = process.env.REVIEW_DIR;
const chromeRoot = `${process.env.HOME}/.agent-browser/browsers`;
const chrome =
  process.env.CHROME ||
  `${chromeRoot}/${(await readdir(chromeRoot))
    .filter((n) => n.startsWith("chrome-"))
    .sort()
    .at(-1)}/chrome`;
const browsers = [];
const clients = [];
const errors = [];
const requests = new Set();
async function shot(page, name) {
  if (capture) {
    await mkdir(capture, { recursive: true });
    await page.evaluate(() => Promise.all(
      document.getAnimations()
        .filter((animation) => animation.effect.getTiming().iterations !== Infinity)
        .map((animation) => animation.finished.catch(() => {})),
    ));
    await page.screenshot({ path: `${capture}/${name}.png`, fullPage: true });
  }
}
async function preferences(
  page,
  { topic = "", gender = "", seeking = "" } = {},
) {
  if (!(await page.locator("#home").isVisible()))
    await page.locator("#leave").click();
  if ((await page.locator("#preferences").getAttribute("open")) === null)
    await page.locator("summary").click();
  await page.locator("#topic").fill(topic);
  await page.locator("#gender").selectOption(gender);
  await page.locator("#seeking").selectOption(seeking);
}
async function connected(...pages) {
  for (const page of pages)
    await expect(page.locator("#message")).toBeEnabled({ timeout: 120_000 });
}
try {
  // Separate browser processes, not shared tabs, cookies, or app state.
  for (let i = 0; i < 3; i++) {
    const browser = await chromium.launch({
      executablePath: chrome,
      headless: true,
      ignoreDefaultArgs: ["--disable-back-forward-cache"],
    });
    browsers.push(browser);
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      deviceScaleFactor: 2,
    });
    await context.addInitScript(() => {
      window.testSockets = [];
      const NativeWebSocket = window.WebSocket;
      window.WebSocket = class extends NativeWebSocket {
        constructor(...args) {
          super(...args);
          window.testSockets.push(this);
        }
      };
    });
    const page = await context.newPage();
    const frames = [];
    page.on("websocket", (socket) =>
      socket.on("framesent", ({ payload }) => frames.push(String(payload))),
    );
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("request", (request) =>
      requests.add(new URL(request.url()).origin),
    );
    await page.goto(url);
    clients.push({ page, context, frames });
  }
  const [a, b, c] = clients.map((client) => client.page);
  await expect(a.locator("#start")).toHaveAccessibleName("Talk to a stranger");
  await expect(a.locator("footer")).not.toContainText("cryptocurrency");
  await expect(a.locator("#online-count")).toHaveText(/^[1-9]\d* online$/);
  await expect.poll(async () => Number((await a.locator("#online-count").textContent()).split(" ")[0])).toBeGreaterThanOrEqual(3);
  const online = Number((await a.locator("#online-count").textContent()).split(" ")[0]);
  for (const page of [b, c]) await expect(page.locator("#online-count")).toHaveText(`${online} online`);
  await c.goto("about:blank");
  await expect(a.locator("#online-count")).toHaveText(`${online - 1} online`);
  await c.goBack({ waitUntil: "commit" });
  await expect(a.locator("#online-count")).toHaveText(`${online} online`);
  await c.evaluate(() => window.testSockets.findLast(s => s.url.endsWith("/presence")).close());
  await expect(a.locator("#online-count")).toHaveText(`${online - 1} online`);
  await expect(c.locator("#online-count")).toHaveText("— online");
  await expect(a.locator("#online-count")).toHaveText(`${online} online`, { timeout: 15_000 });
  console.log("PASS live presence increases, decreases, resumes after navigation and recovers after socket loss without identities");
  await a.evaluate(() => document.fonts.ready);
  expect(await a.evaluate(() => document.fonts.check('20px "Material Symbols Rounded"'))).toBe(true);
  await shot(a, "01-home");
  await a.locator("#privacy-open").click();
  await expect(a.locator("#privacy")).toBeVisible();
  await expect(a.locator("#privacy li").last()).toHaveText("No cryptocurrency. No memecoins.");
  await expect(a.locator("#privacy li").first()).toHaveText("We don’t save your chats or track you.");
  await expect(a.locator("#privacy")).not.toContainText("Provider-wide");
  await shot(a, "02-privacy");
  await a.keyboard.press("Escape");
  await a.locator("#start").click();
  await expect(a.locator("#room")).toHaveAttribute("data-state", "waiting");
  await expect(a.locator("#room-state")).toHaveCSS("opacity", "1");
  await shot(a, "03-waiting");
  await b.locator("#start").click();
  await connected(a, b);
  const message = "<img src=x onerror=alert(1)> hello from independent A";
  await a.locator("#message").fill(message);
  await a.locator("#composer").press("Enter");
  await expect(b.locator(".bubble")).toHaveText(message);
  await expect(b.locator("#messages img")).toHaveCount(0);
  await b.locator("#message").fill("And hello back from B.");
  await b.locator("#composer").press("Enter");
  await expect(a.locator(".bubble").last()).toHaveText(
    "And hello back from B.",
  );
  await shot(a, "04-chat");
  expect(
    clients
      .flatMap((v) => v.frames)
      .some((frame) => frame.includes("hello from independent")),
  ).toBe(false);
  const joinCount = clients[0].frames
    .map((f) => JSON.parse(f))
    .filter((f) => f.type === "join").length;
  await a.evaluate(() => window.testSockets.findLast(s => s.url.endsWith("/connect")).close());
  await expect
    .poll(
      () =>
        clients[0].frames
          .map((f) => JSON.parse(f))
          .filter((f) => f.type === "resume").length,
    )
    .toBeGreaterThan(0);
  await connected(a, b);
  await a.locator("#message").fill("Same peer after transport reconnect.");
  await a.locator("#composer").press("Enter");
  await expect(b.locator(".bubble").last()).toHaveText(
    "Same peer after transport reconnect.",
  );
  expect(
    clients[0].frames.map((f) => JSON.parse(f)).filter((f) => f.type === "join")
      .length,
  ).toBe(joinCount);
  console.log(
    "PASS dropped signaling socket resumes the same pair without rematching or clearing chat",
  );

  await a.goto("about:blank");
  await expect(b.locator("#status")).toHaveText("Reconnecting…");
  await a.goBack({ waitUntil: "commit" });
  await connected(a, b);
  await b.locator("#message").fill("Still here after back navigation.");
  await b.locator("#composer").press("Enter");
  await expect(a.locator(".bubble").last()).toHaveText(
    "Still here after back navigation.",
  );
  await shot(a, "09-resumed");
  console.log(
    "PASS actual away/back navigation restores the same peer from browser memory",
  );
  const resumeCount = clients[0].frames
    .map((f) => JSON.parse(f))
    .filter((f) => f.type === "resume").length;
  await Promise.all(
    [a, b].map((page) =>
      page.evaluate(() => window.testSockets.findLast(s => s.url.endsWith("/connect")).close()),
    ),
  );
  await expect
    .poll(
      () =>
        clients[0].frames
          .map((f) => JSON.parse(f))
          .filter((f) => f.type === "resume").length,
    )
    .toBeGreaterThan(resumeCount);
  await connected(a, b);
  await a.locator("#message").fill("Both transports recovered.");
  await a.locator("#composer").press("Enter");
  await expect(b.locator(".bubble").last()).toHaveText(
    "Both transports recovered.",
  );
  console.log("PASS simultaneous transport loss recovers the same pair");
  await a.locator("#skip").click();
  await expect(a.locator(".bubble")).toHaveCount(0);
  await expect(b.locator("#message")).toBeDisabled();
  await expect(b.locator(".bubble")).toHaveCount(0);
  await shot(b, "05-left");
  await c.locator("#start").click();
  await connected(a, c);
  await a.goto("about:blank");
  await c.locator("#leave").click();
  await a.goBack({ waitUntil: "commit" });
  await expect(a.locator("#status")).toHaveText("Session expired");
  await expect(a.locator("#message")).toBeDisabled();
  for (const page of [a, b]) await page.locator("#leave").click();
  console.log(
    "PASS returning after the peer explicitly leaves cannot resurrect the old pair",
  );
  console.log(
    "PASS blank preferences, bidirectional P2P messages, HTML treated as text, skip/rematch, peer leave, transcript clearing",
  );

  await preferences(a, { gender: "woman", seeking: "man" });
  await shot(a, "06-preferences");
  await a.locator("#start").click();
  await b.locator("#start").click();
  await expect(b.locator("#status")).toHaveText("Finding someone…");
  await expect(a.locator("#message")).toBeDisabled();
  await preferences(c, { gender: "man", seeking: "woman" });
  await c.locator("#start").click();
  await connected(a, c);
  await expect(b.locator("#message")).toBeDisabled();
  for (const page of [a, b, c]) await page.locator("#leave").click();
  console.log(
    "PASS gender-only matching, mutual preferences, no inferred gender for blank client",
  );

  const topics = [
    "hiking in the mountains",
    "baking sourdough bread in my kitchen",
    "trekking along alpine trails",
  ];
  for (let i = 0; i < 3; i++)
    await preferences(clients[i].page, { topic: topics[i] });
  await a.locator("#start").click();
  await shot(a, "10-topic-loading");
  await expect(a.locator("#status")).toHaveText("Finding someone…", {
    timeout: 120_000,
  });
  await b.locator("#start").click();
  await expect(b.locator("#status")).toHaveText("Finding someone…", {
    timeout: 120_000,
  });
  await expect(a.locator("#message")).toBeDisabled();
  await c.locator("#start").click();
  await connected(a, c);
  await expect(b.locator("#message")).toBeDisabled();
  const vectors = clients.map(
    (client) =>
      client.frames.map((f) => JSON.parse(f)).findLast((f) => f.type === "join")
        .vector,
  );
  const related = similarity(vectors[0], vectors[2]);
  const unrelated = similarity(vectors[0], vectors[1]);
  expect(related).toBeGreaterThanOrEqual(0.42);
  expect(unrelated).toBeLessThan(0.42);
  expect(
    clients
      .flatMap((v) => v.frames)
      .some((frame) => topics.some((topic) => frame.includes(topic))),
  ).toBe(false);
  console.log(
    `PASS topic-only paraphrases: cosine=${related.toFixed(4)}; unrelated=${unrelated.toFixed(4)}; raw topic text absent from signaling`,
  );
  await a.locator("#message").fill("Different words. Same trail.");
  await a.locator("#composer").press("Enter");
  await expect(c.locator(".bubble")).toHaveText("Different words. Same trail.");
  for (const page of [a, b, c]) await page.locator("#leave").click();

  for (const client of clients) {
    expect(await client.context.cookies()).toEqual([]);
    expect(
      await client.page.evaluate(() => ({
        local: localStorage.length,
        session: sessionStorage.length,
      })),
    ).toEqual({ local: 0, session: 0 });
    expect(await client.page.evaluate(() => indexedDB.databases())).toEqual([]);
    expect(await client.page.evaluate(() => caches.keys())).toEqual([]);
    await expect(client.page.locator("#topic")).toHaveValue("");
    await expect(client.page.locator("#gender")).toHaveValue("");
    await expect(client.page.locator("#seeking")).toHaveValue("");
  }
  await a.setViewportSize({ width: 390, height: 844 });
  await shot(a, "07-narrow-home");
  await preferences(a);
  await shot(a, "08-narrow-preferences");
  await a.locator("#privacy-open").click();
  await shot(a, "11-narrow-privacy");
  await a.keyboard.press("Escape");
  await a.emulateMedia({ reducedMotion: "reduce" });
  await a.locator("#start").click();
  await expect(a.locator("#room-state .encounter i").first()).toHaveCSS("animation-name", "none");
  await a.locator("#leave").click();
  expect(
    await a.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
  ).toBe(true);
  expect(errors).toEqual([]);
  console.log(
    "PASS no cookies, local/session storage, IndexedDB, Cache API entries; leave clears preferences; narrow layout; no page errors",
  );
  console.log("Observed HTTP request origins:", [...requests].join(", "));
  console.log("PASS all live browser checks:", url);
} catch (error) {
  for (let i = 0; i < clients.length; i++) {
    console.error(
      `Client ${i} status:`,
      await clients[i].page.locator("#status").textContent(),
    );
  }
  throw error;
} finally {
  await Promise.all(browsers.map((browser) => browser.close()));
}
