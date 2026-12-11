import "virtual:uno.css";
import "./style.css";
import Alpine from "@alpinejs/csp";
import { prepareImage, sendImage, validImage, MAX_IMAGE_BYTES, IMAGE_CHUNK_BYTES } from "./images.js";
import { COUNTRY_CODES } from "../shared/countries.js";

const $ = (id) => document.getElementById(id);
Alpine.data("privacyDialog", () => ({
  openPrivacy() { this.$refs.privacy.showModal(); },
  closePrivacy() { this.$refs.privacy.close(); },
  closeBackdrop(event) {
    const dialog = this.$refs.privacy;
    if (event.target !== dialog) return;
    const r = dialog.getBoundingClientRect();
    if (event.clientX < r.left || event.clientX > r.right ||
        event.clientY < r.top || event.clientY > r.bottom) dialog.close();
  },
}));
Alpine.start();
const endpoint =
  import.meta.env.VITE_SIGNAL_URL ||
  "wss://toostrangers-signal.undivisible.workers.dev/connect";
let session = null;
const topics = [];
const countries = [];
const regionNames = new Intl.DisplayNames(["en"], { type: "region" });
const countryNames = new Map(COUNTRY_CODES.map(code => [code, regionNames.of(code)]));
for (const [code, name] of [...countryNames].sort((a, b) => a[1].localeCompare(b[1]))) {
  $("country").add(new Option(name, code));
  $("country-filter").add(new Option(name, code));
}
const imageMessages = new Map();
let presenceSocket, presenceHeartbeat, presenceRetry, presenceTimeout;
let presenceSuspended = false;

function closePresence() {
  clearInterval(presenceHeartbeat);
  clearTimeout(presenceRetry);
  clearTimeout(presenceTimeout);
  const socket = presenceSocket;
  presenceSocket = null;
  socket?.close();
  $("online-count").textContent = "— online";
}
function connectPresence() {
  closePresence();
  if (presenceSuspended) return;
  const url = new URL(endpoint);
  url.pathname = "/presence";
  const socket = new WebSocket(url);
  presenceSocket = socket;
  presenceTimeout = setTimeout(() => socket.close(), 15_000);
  socket.onopen = () => {
    if (presenceSocket !== socket) return socket.close();
    presenceHeartbeat = setInterval(() => {
      if (socket.readyState === WebSocket.OPEN) socket.send('{"type":"ping"}');
    }, 20_000);
  };
  socket.onmessage = ({ data }) => {
    if (presenceSocket !== socket) return;
    try {
      const message = JSON.parse(data);
      if (message.type !== "presence" || !Number.isInteger(message.count) || message.count < 1)
        return;
      $("online-count").textContent = `${message.count} online`;
      clearTimeout(presenceTimeout);
      presenceTimeout = setTimeout(() => socket.close(), 45_000);
    } catch { /* Invalid presence data never becomes a displayed count. */ }
  };
  socket.onclose = () => {
    if (presenceSocket !== socket) return;
    closePresence();
    if (!presenceSuspended) presenceRetry = setTimeout(connectPresence, 5000);
  };
  socket.onerror = () => socket.close();
}
connectPresence();

function status(text, state = "idle") {
  $("status").textContent = text;
  $("room").dataset.state = state;
  $("model-loading").hidden = state !== "loading";
}
function enableComposer(enabled) {
  $("message").disabled = !enabled;
  $("send").disabled = !enabled;
  $("attach").disabled = !enabled || !!session?.sendingImage;
}
function clearSocketTimers(current) {
  clearInterval(current.heartbeat);
  clearTimeout(current.retry);
  clearTimeout(current.openTimeout);
  current.retry = null;
}
function resetPeer(current) {
  clearTimeout(current.imageTimeout);
  current.incomingImage = null;
  clearTimeout(current.peerTimeout);
  clearTimeout(current.restartTimer);
  current.restartTimer = null;
  if (current.channel) {
    current.channel.onclose = current.channel.onerror = null;
    current.channel.close();
  }
  if (current.pc) {
    current.pc.onconnectionstatechange =
      current.pc.onicecandidate =
      current.pc.ondatachannel =
        null;
    current.pc.close();
  }
  current.channel = current.pc = null;
  current.candidates = [];
  enableComposer(false);
}
function stop() {
  const old = session;
  session = null;
  if (old) {
    clearSocketTimers(old);
    clearTimeout(old.modelTimeout);
    clearTimeout(old.expiry);
    old.worker?.terminate();
    resetPeer(old);
    if (old.ws?.readyState === WebSocket.OPEN) old.ws.send('{"type":"leave"}');
    old.ws?.close();
    old.token = old.preferences = null;
  }
  enableComposer(false);
  for (const node of [...$("messages").children]) removeMessage(node);
  $("message").value = "";
  $("image-file").value = "";
  imageNote("");
  $("peer-info").hidden = true;
  $("peer-profile").textContent = $("match-reason").textContent = "";
}
function end(text) {
  stop();
  status(text);
}
function send(current, data) {
  if (session === current && current.ws?.readyState === WebSocket.OPEN)
    current.ws.send(JSON.stringify(data));
}
function append(text, mine) {
  const node = document.createElement("p");
  node.className = mine ? "bubble mine" : "bubble";
  node.textContent = text;
  node.setAttribute("aria-label", `${mine ? "You" : "Stranger"}: ${text}`);
  appendMessage(node);
}
function removeMessage(node) {
  const image = imageMessages.get(node);
  if (image) {
    image.element.onload = image.element.onerror = null;
    image.element.removeAttribute("src");
    URL.revokeObjectURL(image.url);
    imageMessages.delete(node);
  }
  node.remove();
}
function appendMessage(node) {
  $("messages").append(node);
  while ($("messages").children.length > 200 ||
      [...imageMessages.values()].reduce((sum, image) => sum + image.size, 0) > 8 * 1024 * 1024)
    removeMessage($("messages").firstElementChild);
  $("messages").scrollTop = $("messages").scrollHeight;
}
function imageNote(text) {
  $("image-note").textContent = text;
  $("image-note").hidden = !text;
}
function appendImage(blob, mine) {
  const node = document.createElement(mine ? "div" : "button");
  node.className = `bubble image-bubble${mine ? " mine revealed" : ""}`;
  const image = document.createElement("img");
  image.alt = mine ? "Image you sent" : "";
  const url = URL.createObjectURL(blob);
  imageMessages.set(node, { url, size: blob.size, element: image });
  node.append(image);
  if (!mine) {
    node.type = "button";
    node.setAttribute("aria-label", "Reveal image from stranger");
    node.setAttribute("aria-pressed", "false");
    const cover = document.createElement("span");
    cover.className = "image-cover";
    const icon = document.createElement("span");
    icon.className = "symbol";
    icon.setAttribute("aria-hidden", "true");
    icon.textContent = "visibility";
    cover.append(icon, document.createTextNode("View image"));
    node.append(cover);
    node.onclick = () => {
      const revealed = node.classList.toggle("revealed");
      node.setAttribute("aria-pressed", String(revealed));
      node.setAttribute("aria-label", revealed ? "Hide image from stranger" : "Reveal image from stranger");
      image.alt = revealed ? "Image from stranger" : "";
    };
  }
  image.onerror = () => {
    removeMessage(node);
    imageNote("That image could not be opened.");
  };
  image.onload = () => { $("messages").scrollTop = $("messages").scrollHeight; };
  image.src = url;
  appendMessage(node);
}
function receiveImage(current, data) {
  if (data.byteLength <= 8 || data.byteLength > IMAGE_CHUNK_BYTES + 8) return;
  const header = new DataView(data);
  const size = header.getUint32(0), offset = header.getUint32(4);
  if (size < 12 || size > MAX_IMAGE_BYTES || offset + data.byteLength - 8 > size) return;
  if (offset === 0) current.incomingImage = { bytes: new Uint8Array(size), offset: 0 };
  const incoming = current.incomingImage;
  clearTimeout(current.imageTimeout);
  if (!incoming || incoming.bytes.length !== size || incoming.offset !== offset) {
    current.incomingImage = null;
    return;
  }
  incoming.bytes.set(new Uint8Array(data, 8), offset);
  incoming.offset += data.byteLength - 8;
  if (incoming.offset === size) {
    current.incomingImage = null;
    if (validImage(incoming.bytes)) appendImage(new Blob([incoming.bytes], { type: "image/jpeg" }), false);
  } else current.imageTimeout = setTimeout(() => { current.incomingImage = null; }, 15_000);
}
function restartPeer(current) {
  if (session !== current || current.suspended || current.restartTimer) return;
  enableComposer(false);
  status("Reconnecting…", "reconnecting");
  current.restartTimer = setTimeout(() => {
    current.restartTimer = null;
    send(current, { type: "restart" });
  }, 2500);
}
function attachChannel(current, channel) {
  current.channel = channel;
  channel.binaryType = "arraybuffer";
  channel.onopen = () => {
    if (session !== current || current.channel !== channel) return;
    clearTimeout(current.peerTimeout);
    clearTimeout(current.restartTimer);
    current.restartTimer = null;
    status("Connected", "connected");
    enableComposer(true);
    $("message").focus();
  };
  channel.onmessage = ({ data }) => {
    if (session !== current || current.channel !== channel) return;
    if (typeof data === "string" && data.length <= 4000) append(data, false);
    else if (data instanceof ArrayBuffer) receiveImage(current, data);
  };
  channel.onclose = channel.onerror = () => restartPeer(current);
}
async function negotiate(current, data) {
  if (data.type === "session") {
    current.registered = true;
    current.expires = data.expires;
    current.preferences = null;
    current.retries = 0;
    current.retryDeadline = null;
    clearTimeout(current.openTimeout);
    clearTimeout(current.expiry);
    current.expiry = setTimeout(
      () => {
        if (session === current) end("Session expired");
      },
      Math.max(0, data.expires - Date.now()),
    );
  } else if (data.type === "waiting") status("Finding someone…", "waiting");
  else if (data.type === "paused") {
    resetPeer(current);
    status("Reconnecting…", "reconnecting");
  } else if (data.type === "expired" || data.type === "left")
    end(data.type === "left" ? "Disconnected" : "Session expired");
  else if (data.type === "matched") {
    resetPeer(current);
    current.paired = true;
    current.round = data.round;
    if (data.peer) {
      const gender = { woman: "Woman", man: "Man", nonbinary: "Nonbinary" }[data.peer.gender] || "Gender not shared";
      const country = countryNames.get(data.peer.country) || "Country not shared";
      $("peer-profile").textContent = `${gender} · ${country}`;
      const topic = topics[data.peer.topicIndex];
      const reasons = data.peer.matchedBy
        .filter(reason => ["topic", "gender", "country"].includes(reason))
        .map(reason => reason === "topic" && topic ? `topic “${topic}”` : reason);
      $("match-reason").textContent = reasons.length ? `Matched by ${reasons.join(" · ")}` : "Random match";
      $("peer-info").hidden = false;
    }
    status("Connecting…", "connecting");
    const pc = new RTCPeerConnection({
      iceServers: [{ urls: "stun:stun.cloudflare.com:3478" }],
    });
    current.pc = pc;
    pc.onicecandidate = ({ candidate }) => {
      if (candidate)
        send(current, {
          type: "signal",
          round: data.round,
          signal: candidate.toJSON(),
        });
    };
    pc.onconnectionstatechange = () => {
      if (
        session === current &&
        current.pc === pc &&
        ["failed", "disconnected"].includes(pc.connectionState)
      )
        restartPeer(current);
    };
    pc.ondatachannel = ({ channel }) => attachChannel(current, channel);
    current.peerTimeout = setTimeout(() => {
      if (session === current && current.pc === pc)
        status("Network blocked. Skip to retry.");
    }, 25_000);
    if (data.initiator) {
      attachChannel(
        current,
        pc.createDataChannel("conversation", { ordered: true }),
      );
      await pc.setLocalDescription(await pc.createOffer());
      if (current.pc === pc)
        send(current, {
          type: "signal",
          round: data.round,
          signal: pc.localDescription.toJSON(),
        });
    }
  } else if (
    data.type === "signal" &&
    current.pc &&
    data.round === current.round
  ) {
    const pc = current.pc;
    if (data.signal.type) {
      await pc.setRemoteDescription(data.signal);
      for (const candidate of current.candidates)
        await pc.addIceCandidate(candidate);
      current.candidates = [];
      if (data.signal.type === "offer") {
        await pc.setLocalDescription(await pc.createAnswer());
        if (current.pc === pc)
          send(current, {
            type: "signal",
            round: data.round,
            signal: pc.localDescription.toJSON(),
          });
      }
    } else if (pc.remoteDescription) await pc.addIceCandidate(data.signal);
    else current.candidates.push(data.signal);
  }
}
function reconnect(current) {
  if (session !== current || current.suspended || current.retry) return;
  clearSocketTimers(current);
  enableComposer(false);
  status("Reconnecting…", "reconnecting");
  current.retryDeadline ??= current.paired
    ? current.expires
    : Date.now() + 120_000;
  if (Date.now() >= current.retryDeadline) return end("Session expired");
  current.retry = setTimeout(
    () => {
      current.retry = null;
      connect(current);
    },
    Math.min(500 * 2 ** current.retries++, 5000),
  );
}
function connect(current) {
  if (
    session !== current ||
    current.suspended ||
    (!current.registered && !current.preferences)
  )
    return;
  clearSocketTimers(current);
  const ws = new WebSocket(endpoint);
  current.ws = ws;
  current.openTimeout = setTimeout(() => {
    if (current.ws === ws) ws.close();
  }, 15_000);
  ws.onopen = () => {
    if (session !== current || current.ws !== ws || current.suspended)
      return ws.close();
    send(
      current,
      current.registered
        ? { type: "resume", token: current.token }
        : { type: "join", token: current.token, ...current.preferences },
    );
    current.heartbeat = setInterval(
      () => send(current, { type: "ping" }),
      20_000,
    );
  };
  let negotiation = Promise.resolve();
  ws.onmessage = ({ data }) => {
    if (session !== current || current.ws !== ws || current.suspended) return;
    negotiation = negotiation
      .then(() =>
        session === current && current.ws === ws && !current.suspended
          ? negotiate(current, JSON.parse(data))
          : undefined,
      )
      .catch(() => {
        if (session === current && current.ws === ws) restartPeer(current);
      });
  };
  ws.onclose = () => {
    if (session === current && current.ws === ws) reconnect(current);
  };
  ws.onerror = () => {
    if (ws.readyState === WebSocket.OPEN) ws.close();
  };
}

async function start() {
  if (!addTopics($("topic").value)) return;
  $("topic").value = "";
  stop();
  $("home").hidden = true;
  $("room").hidden = false;
  const current = {
    token: crypto.randomUUID(),
    registered: false,
    ws: null,
    pc: null,
    channel: null,
    candidates: [],
    retries: 0,
    retry: null,
    suspended: false,
  };
  session = current;
  status("Finding someone…", "waiting");
  const selectedTopics = [...topics];
  let vectors = [];
  if (selectedTopics.length) {
    status("Loading topic model…", "loading");
    $("load-detail").textContent = "Loading topic model";
    $("load-fill").style.setProperty("--progress", 0);
    $("load-fill").style.transform = "scaleX(0)";
    try {
      vectors = await new Promise((resolve, reject) => {
        const worker = new Worker(new URL("./embedding.js", import.meta.url), {
          type: "module",
        });
        current.worker = worker;
        current.modelTimeout = setTimeout(() => {
          worker.terminate();
          reject(new Error("Topic timeout"));
        }, 120_000);
        worker.onmessage = ({ data }) => {
          if (session !== current) return;
          if (typeof data.progress === "number") {
            const progress = Math.max(0, Math.min(100, Math.round(data.progress)));
            $("load-detail").textContent = progress === 100
              ? "Reading your topic…"
              : `Topic model · ${progress}%`;
            $("load-fill").style.setProperty("--progress", progress / 100);
            $("load-fill").style.transform = `scaleX(${progress / 100})`;
            return;
          }
          clearTimeout(current.modelTimeout);
          worker.terminate();
          data.error
            ? reject(new Error("Topic unavailable"))
            : resolve(data.vectors);
        };
        worker.onerror = () => {
          clearTimeout(current.modelTimeout);
          worker.terminate();
          reject(new Error("Topic unavailable"));
        };
        worker.postMessage(selectedTopics);
      });
    } catch {
      if (session === current) end("Topic unavailable. Leave to change it.");
      return;
    }
  }
  if (session !== current) return;
  current.preferences = {
    gender: $("gender").value,
    seeking: $("seeking").value,
    country: $("country").value,
    countries: [...countries],
    shareProfile: true,
    vectors,
  };
  status("Finding someone…", "waiting");
  connect(current);
}

$("start").onclick = start;
$("skip").onclick = start;
$("leave").onclick = () => {
  stop();
  $("topic").value = "";
  topics.length = 0;
  renderTopics();
  $("gender").value = "";
  $("seeking").value = "";
  $("country").value = "";
  countries.length = 0;
  renderCountries();
  $("preferences").open = false;
  $("room").hidden = true;
  $("home").hidden = false;
  $("start").focus();
};
function renderTopics() {
  $("topics").replaceChildren();
  for (const topic of topics) {
    $("topics").append(removableTag(topic, "topic", () => {
      topics.splice(topics.indexOf(topic), 1);
      renderTopics();
      $("topic-note").hidden = true;
      $("topic").focus();
    }));
  }
  $("topic").placeholder = topics.length ? "Add a topic" : "Any";
  $("topic-note").hidden = true;
}
function removableTag(label, kind, remove) {
  const chip = document.createElement("button");
  chip.type = "button";
  chip.className = `${kind}-tag`;
  chip.setAttribute("aria-label", `Remove ${kind} ${label}`);
  const text = document.createElement("span");
  text.textContent = label;
  const icon = document.createElement("span");
  icon.className = "symbol";
  icon.textContent = "close";
  icon.setAttribute("aria-hidden", "true");
  chip.append(text, icon);
  chip.onclick = remove;
  return chip;
}
function renderCountries() {
  $("countries").replaceChildren();
  for (const code of countries) {
    $("countries").append(removableTag(countryNames.get(code), "country", () => {
      countries.splice(countries.indexOf(code), 1);
      renderCountries();
      $("country-filter").focus();
    }));
  }
  $("country-filter").options[0].text = countries.length ? "Add a country" : "Anywhere";
  $("country-filter").value = "";
}
$("country-filter").onchange = () => {
  const code = $("country-filter").value;
  if (code && !countries.includes(code)) countries.push(code);
  renderCountries();
};
function addTopics(value) {
  const additions = value.split(",").map((topic) => topic.trim()).filter(Boolean);
  const next = [...topics];
  for (const topic of additions)
    if (!next.some((existing) => existing.toLowerCase() === topic.toLowerCase())) next.push(topic);
  if (next.length > 5 || next.some((topic) => topic.length > 160)) {
    $("topic-note").textContent = "Up to 5 topics, 160 characters each.";
    $("topic-note").hidden = false;
    $("topic").focus();
    return false;
  }
  topics.splice(0, topics.length, ...next);
  renderTopics();
  return true;
}
$("topic").onkeydown = (event) => {
  if (event.isComposing || !["Enter", ","].includes(event.key)) return;
  event.preventDefault();
  if (addTopics($("topic").value)) $("topic").value = "";
};
$("topic").oninput = (event) => {
  if (event.isComposing || !$("topic").value.includes(",")) return;
  const parts = $("topic").value.split(",");
  const remainder = parts.pop();
  if (addTopics(parts.join(","))) $("topic").value = remainder;
};
$("attach").onclick = () => $("image-file").click();
$("image-file").onchange = async () => {
  const file = $("image-file").files[0];
  $("image-file").value = "";
  const current = session, channel = current?.channel;
  if (!file || channel?.readyState !== "open" || current.sendingImage) return;
  current.sendingImage = true;
  $("attach").disabled = true;
  imageNote("Preparing image…");
  try {
    const blob = await prepareImage(file);
    if (session !== current || current.channel !== channel) return;
    imageNote("Sending image…");
    await sendImage(channel, blob);
    if (session === current && current.channel === channel) {
      appendImage(blob, true);
      imageNote("");
    }
  } catch (error) {
    if (session === current) imageNote(error.message || "Image could not be sent.");
  } finally {
    current.sendingImage = false;
    if (session === current) $("attach").disabled = $("message").disabled;
  }
};
$("composer").onsubmit = (event) => {
  event.preventDefault();
  const text = $("message").value.trim();
  if (!text || session?.channel?.readyState !== "open" || $("message").disabled)
    return;
  try {
    session.channel.send(text);
    append(text, true);
    $("message").value = "";
  } catch {
    restartPeer(session);
  }
};
window.addEventListener("pagehide", () => {
  presenceSuspended = true;
  closePresence();
  if (!session) return;
  session.suspended = true;
  clearSocketTimers(session);
  resetPeer(session);
  // Preserve only the existing page heap for BFCache. No token is written to browser storage.
  session.ws?.close();
});
window.addEventListener("pageshow", (event) => {
  if (event.persisted) {
    presenceSuspended = false;
    connectPresence();
  }
  if (event.persisted && session) {
    session.suspended = false;
    connect(session);
  }
});
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && !presenceSuspended &&
      (!presenceSocket || presenceSocket.readyState === WebSocket.CLOSED))
    connectPresence();
  if (document.visibilityState === "visible" && session && !session.suspended) {
    if (!session.ws || session.ws.readyState === WebSocket.CLOSED)
      connect(session);
    else send(session, { type: "ping" });
  }
});
