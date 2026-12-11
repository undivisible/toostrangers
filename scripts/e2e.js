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
  { topic = "", gender = "", seeking = "", country = "", countries = [] } = {},
) {
  if (!(await page.locator("#home").isVisible()))
    await page.locator("#leave").click();
  if ((await page.locator("#preferences").getAttribute("open")) === null)
    await page.locator("summary").click();
  await page.locator("#topic").fill(topic);
  await page.locator("#gender").selectOption(gender);
  await page.locator("#seeking").selectOption(seeking);
  await page.locator("#country").selectOption(country);
  for (const tag of await page.locator(".country-tag").all()) await tag.click();
  for (const code of countries) await page.locator("#country-filter").selectOption(code);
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
      window.testPeers = [];
      window.testChannels = [];
      window.testBinaryFrames = [];
      window.testReceivedBinary = [];
      const captureChannel = channel => {
        window.testChannels.push(channel);
        channel.addEventListener("message", ({ data }) => {
          if (data instanceof ArrayBuffer) window.testReceivedBinary.push(data);
        });
      };
      const NativePeer = window.RTCPeerConnection;
      window.RTCPeerConnection = class extends NativePeer {
        constructor(...args) {
          super(...args);
          window.testPeers.push(this);
          this.addEventListener("datachannel", ({ channel }) => captureChannel(channel));
        }
        createDataChannel(...args) {
          const channel = super.createDataChannel(...args);
          captureChannel(channel);
          return channel;
        }
      };
      const nativeSend = RTCDataChannel.prototype.send;
      RTCDataChannel.prototype.send = function(data) {
        if (data instanceof ArrayBuffer) window.testBinaryFrames.push(data.byteLength);
        return nativeSend.call(this, data);
      };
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
    const urls = [];
    page.on("websocket", (socket) =>
      socket.on("framesent", ({ payload }) => frames.push(String(payload))),
    );
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("request", (request) => {
      requests.add(new URL(request.url()).origin);
      urls.push(request.url());
    });
    await page.goto(url);
    clients.push({ page, context, frames, urls });
  }
  const [a, b, c] = clients.map((client) => client.page);
  await expect(a.locator("#start")).toHaveAccessibleName("Talk to a stranger");
  await expect(a.locator(".consent")).toHaveText("18+");
  await expect(a.locator("footer")).not.toContainText("cryptocurrency");
  await expect(a.locator("#online-count")).toHaveText(/^[1-9]\d* online$/);
  // Other public visitors may already be online. Wait for all test clients before taking a baseline.
  await expect.poll(async () => {
    const counts = await Promise.all([a, b, c].map(page => page.locator("#online-count").textContent()));
    return counts.every(count => count === counts[0]) && Number(counts[0].split(" ")[0]) >= 3;
  }).toBe(true);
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
  await expect(a.locator("#privacy")).toContainText("Direct connections may expose each other’s IP addresses. Use a VPN.");
  await expect(a.locator("#privacy li")).toHaveCount(7);
  await expect(a.locator("#privacy")).not.toContainText("copy");
  await expect(a.locator("#privacy")).not.toContainText("save them");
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
  await expect(a.locator("#peer-profile")).toHaveText("Gender not shared · Country not shared");
  await expect(a.locator("#match-reason")).toHaveText("Random match");
  for (const page of [a, b]) {
    expect(await page.evaluate(() => window.testPeers.at(-1).sctp.transport.state)).toBe("connected");
    expect(await page.evaluate(() => window.testPeers.at(-1).sctp.transport.getRemoteCertificates().length)).toBeGreaterThan(0);
  }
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
  const originalImage = await a.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 2000; canvas.height = 1200;
    const ctx = canvas.getContext("2d");
    let seed = 42;
    const texture = ctx.createImageData(canvas.width, canvas.height);
    for (let i = 0; i < texture.data.length; i += 4) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      texture.data[i] = 20 + (seed & 127);
      texture.data[i + 1] = 60 + ((seed >>> 8) & 127);
      texture.data[i + 2] = 100 + ((seed >>> 16) & 127);
      texture.data[i + 3] = 255;
    }
    ctx.putImageData(texture, 0, 0);
    ctx.fillStyle = "#f4b786"; ctx.fillRect(180, 260, 1640, 680);
    ctx.fillStyle = "#10272d"; ctx.font = "bold 150px Arial";
    ctx.fillText("hello, stranger", 275, 650);
    return canvas.toDataURL("image/jpeg", 0.9).split(",")[1];
  });
  const originalBytes = Buffer.from(originalImage, "base64");
  const metadata = Buffer.from("Exif\0\0GPS_PRIVATE_TEST_METADATA");
  const app1 = Buffer.alloc(4); app1[0] = 255; app1[1] = 225;
  app1.writeUInt16BE(metadata.length + 2, 2);
  const imageFile = { name: "private-filename.jpg", mimeType: "image/jpeg", buffer: Buffer.concat([originalBytes.subarray(0, 2), app1, metadata, originalBytes.subarray(2)]) };
  await a.locator("#image-file").setInputFiles(imageFile);
  const received = b.locator("button.image-bubble");
  await expect(received).toHaveCount(1);
  await expect(received.locator("img")).toHaveJSProperty("complete", true);
  await expect(received).toHaveAttribute("aria-pressed", "false");
  await expect(received.locator("img")).toHaveCSS("filter", "blur(24px)");
  const imageInfo = await received.locator("img").evaluate(async (image) => {
    const frames = window.testReceivedBinary;
    const bytes = new Uint8Array(new DataView(frames[0]).getUint32(0));
    for (const frame of frames) bytes.set(new Uint8Array(frame, 8), new DataView(frame).getUint32(4));
    return { width: image.naturalWidth, height: image.naturalHeight, size: bytes.length, metadata: new TextDecoder().decode(bytes).includes("GPS_PRIVATE_TEST_METADATA") };
  });
  expect(imageInfo.width).toBe(1600);
  expect(imageInfo.height).toBe(960);
  expect(imageInfo.size).toBeGreaterThan(16 * 1024);
  expect(imageInfo.size).toBeLessThanOrEqual(512 * 1024);
  expect(imageInfo.metadata).toBe(false);
  expect(await a.evaluate(() => window.testBinaryFrames.every(size => size <= 16 * 1024))).toBe(true);
  await shot(b, "12-image-blurred");
  await received.click();
  await expect(received).toHaveAttribute("aria-pressed", "true");
  await expect(received.locator("img")).toHaveCSS("filter", "none");
  await shot(b, "13-image-revealed");
  await received.press("Space");
  await expect(received).toHaveAttribute("aria-pressed", "false");
  await received.press("Enter");
  await expect(received).toHaveAttribute("aria-pressed", "true");
  await b.setViewportSize({ width: 390, height: 844 });
  await shot(b, "14-narrow-image");
  expect(await b.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await b.setViewportSize({ width: 1280, height: 800 });
  const receivedUrl = await received.locator("img").getAttribute("src");
  await b.locator("#image-file").setInputFiles(imageFile);
  await expect(a.locator("button.image-bubble")).toHaveAttribute("aria-pressed", "false");
  await a.locator("#image-file").setInputFiles({ name: "bad.svg", mimeType: "image/svg+xml", buffer: Buffer.from("<svg/>") });
  await expect(a.locator("#image-note")).toHaveText("Choose a JPG, PNG or WebP image.");
  await a.locator("#image-file").setInputFiles({ name: "broken.png", mimeType: "image/png", buffer: Buffer.from("not an image") });
  await expect(a.locator("#image-note")).toHaveText("That image could not be opened.");
  await a.locator("#image-file").setInputFiles({ name: "large.jpg", mimeType: "image/jpeg", buffer: Buffer.alloc(10 * 1024 * 1024 + 1) });
  await expect(a.locator("#image-note")).toHaveText("Choose an image smaller than 10 MB.");
  await expect(b.locator("button.image-bubble")).toHaveCount(1);
  expect(clients.flatMap(client => client.frames).some(frame => frame.includes("GPS_PRIVATE_TEST_METADATA") || frame.includes("private-filename"))).toBe(false);
  console.log("PASS bidirectional chunked P2P images; blurred until click/keyboard reveal; resize, metadata stripping, type/size rejection and narrow layout");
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
  await expect(b.locator("button.image-bubble")).toHaveAttribute("aria-pressed", "true");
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
  expect(await b.evaluate(url => new Promise(resolve => {
    const image = new Image();
    image.onload = () => resolve(true);
    image.onerror = () => resolve(false);
    image.src = url;
  }), receivedUrl)).toBe(false);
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
  await expect(a.locator("#peer-profile")).toHaveText("Man · Country not shared");
  await expect(c.locator("#peer-profile")).toHaveText("Woman · Country not shared");
  await expect(a.locator("#match-reason")).toHaveText("Matched by gender");
  for (const page of [a, b, c]) await page.locator("#leave").click();
  console.log(
    "PASS gender-only matching, mutual preferences, no inferred gender for blank client",
  );
  for (const client of clients)
    expect(client.urls.some(url => /\/models\/|\/wasm\/|\/embedding-|\/ort-wasm/.test(url))).toBe(false);
  console.log("PASS blank-topic and gender-only clients make no model, embedding-worker or WASM requests");

  await preferences(a, { country: "AU", countries: ["NZ", "CA", "NZ", "JP"] });
  await a.getByRole("button", { name: "Remove country Japan" }).click();
  await expect(a.locator(".country-tag")).toHaveCount(2);
  await shot(a, "16-country-preferences");
  await preferences(b, { country: "US", countries: ["AU"] });
  await preferences(c, { country: "NZ", countries: ["GB"] });
  for (const page of [a, b, c]) await page.locator("#start").click();
  for (const page of [a, b, c]) await expect(page.locator("#status")).toHaveText("Finding someone…");
  await preferences(c, { country: "NZ", countries: ["AU"] });
  await c.locator("#start").click();
  await connected(a, c);
  await expect(b.locator("#message")).toBeDisabled();
  await expect(a.locator("#peer-profile")).toHaveText("Gender not shared · New Zealand");
  await expect(c.locator("#peer-profile")).toHaveText("Gender not shared · Australia");
  await expect(a.locator("#match-reason")).toHaveText("Matched by country");
  const resumesBefore = clients[0].frames.map(frame => JSON.parse(frame)).filter(frame => frame.type === "resume").length;
  await a.evaluate(() => window.testSockets.findLast(socket => socket.url.endsWith("/connect")).close());
  await expect.poll(() => clients[0].frames.map(frame => JSON.parse(frame)).filter(frame => frame.type === "resume").length).toBeGreaterThan(resumesBefore);
  await connected(a, c);
  await expect(a.locator("#peer-profile")).toHaveText("Gender not shared · New Zealand");
  await expect(a.locator("#match-reason")).toHaveText("Matched by country");
  await shot(a, "17-country-match");
  await a.setViewportSize({ width: 390, height: 844 });
  await shot(a, "18-country-match-narrow");
  expect(await a.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await a.setViewportSize({ width: 1280, height: 800 });
  await a.locator("#skip").click();
  await expect(a.locator("#status")).toHaveText("Finding someone…");
  await expect(a.locator("#peer-info")).toBeHidden();
  const skippedJoin = clients[0].frames.map(frame => JSON.parse(frame)).findLast(frame => frame.type === "join");
  expect(skippedJoin.country).toBe("AU");
  expect(skippedJoin.countries).toEqual(["NZ", "CA"]);
  for (const page of [a, b, c]) await page.locator("#leave").click();
  console.log("PASS mutual optional multi-country filters; no inferred country; peer details survive reconnect, clear on skip/leave; narrow layout");
  for (const client of clients)
    expect(client.urls.some(url => /\/models\/|\/wasm\/|\/embedding-|\/ort-wasm/.test(url))).toBe(false);

  const topics = [
    "hiking in the mountains",
    "baking sourdough bread in my kitchen",
    "trekking along alpine trails",
  ];
  for (let i = 0; i < 3; i++)
    await preferences(clients[i].page, {
      topic: topics[i], gender: i === 0 ? "woman" : "man", seeking: i === 0 ? "man" : "woman",
      country: ["AU", "US", "NZ"][i], countries: i === 0 ? ["US", "NZ"] : ["AU"],
    });
  await a.locator("#topic").press("Enter");
  await a.locator("#topic").fill("classical piano");
  await a.locator("#topic").press(",");
  await a.locator("#topic").fill("hiking in the mountains");
  await a.locator("#topic").press("Enter");
  await expect(a.locator(".topic-tag")).toHaveCount(2);
  await a.locator("#topic").fill("temporary interest");
  await a.locator("#topic").press("Enter");
  await a.getByRole("button", { name: "Remove topic temporary interest" }).click();
  await c.locator("#topic").fill("astronomy, trekking along alpine trails,");
  await expect(c.locator(".topic-tag")).toHaveCount(2);
  await shot(a, "15-multiple-topics");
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
  await expect(a.locator("#peer-profile")).toHaveText("Man · New Zealand");
  await expect(a.locator("#match-reason")).toHaveText("Matched by topic “hiking in the mountains” · gender · country");
  await expect(c.locator("#match-reason")).toHaveText("Matched by topic “trekking along alpine trails” · gender · country");
  await shot(a, "19-combined-match");
  await a.setViewportSize({ width: 390, height: 844 });
  await shot(a, "20-topic-match-narrow");
  expect(await a.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await a.setViewportSize({ width: 1280, height: 800 });
  const topicResumesBefore = clients[0].frames.map(frame => JSON.parse(frame)).filter(frame => frame.type === "resume").length;
  await a.evaluate(() => window.testSockets.findLast(socket => socket.url.endsWith("/connect")).close());
  await expect.poll(() => clients[0].frames.map(frame => JSON.parse(frame)).filter(frame => frame.type === "resume").length).toBeGreaterThan(topicResumesBefore);
  await connected(a, c);
  await expect(a.locator("#match-reason")).toHaveText("Matched by topic “hiking in the mountains” · gender · country");
  const vectors = clients.map(
    (client) =>
      client.frames.map((f) => JSON.parse(f)).findLast((f) => f.type === "join")
        .vectors,
  );
  const related = similarity(vectors[0][0], vectors[2][1]);
  const unrelated = similarity(vectors[0][0], vectors[1][0]);
  expect(related).toBeGreaterThanOrEqual(0.42);
  expect(unrelated).toBeLessThan(0.42);
  expect(
    clients
      .flatMap((v) => v.frames)
      .some((frame) => topics.some((topic) => frame.includes(topic))),
  ).toBe(false);
  console.log(
    `PASS semantic paraphrases with gender/country filters: cosine=${related.toFixed(4)}; unrelated=${unrelated.toFixed(4)}; raw topic text absent from signaling`,
  );
  await a.locator("#message").fill("Different words. Same trail.");
  await a.locator("#composer").press("Enter");
  await expect(c.locator(".bubble")).toHaveText("Different words. Same trail.");
  for (const page of [a, b, c]) await page.locator("#leave").click();

  const longTopic = "mountains".repeat(17) + " hiking";
  for (const page of [a, c]) {
    await preferences(page, { topic: longTopic, country: "AQ", countries: ["AQ"] });
    await page.locator("#start").click();
  }
  await connected(a, c);
  await expect(a.locator("#match-reason")).toHaveText(`Matched by topic “${longTopic}” · country`);
  await a.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => a.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await shot(a, "21-long-topic-match");
  await a.setViewportSize({ width: 1280, height: 800 });
  for (const page of [a, c]) await page.locator("#leave").click();
  console.log("PASS exact matched topic per client, including a non-first topic, reconnect and 160-character narrow layout");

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
    await expect(client.page.locator(".topic-tag")).toHaveCount(0);
    await expect(client.page.locator("#gender")).toHaveValue("");
    await expect(client.page.locator("#seeking")).toHaveValue("");
    await expect(client.page.locator("#country")).toHaveValue("");
    await expect(client.page.locator(".country-tag")).toHaveCount(0);
    await expect(client.page.locator("#peer-info")).toBeHidden();
  }
  await a.setViewportSize({ width: 390, height: 844 });
  await shot(a, "07-narrow-home");
  await preferences(a);
  await a.locator("#topic").fill("hiking, classical piano,");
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
    console.error(await clients[i].page.evaluate(() => ({
      width: innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
      matchReason: document.getElementById("match-reason").textContent,
    })));
    await shot(clients[i].page, `failure-${i}`);
  }
  throw error;
} finally {
  await Promise.all(browsers.map((browser) => browser.close()));
}
