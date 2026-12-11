import "./style.css";

const $ = (id) => document.getElementById(id);
const endpoint =
  import.meta.env.VITE_SIGNAL_URL ||
  "wss://toostrangers-signal.undivisible.workers.dev/connect";
let session = null;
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
}
function clearSocketTimers(current) {
  clearInterval(current.heartbeat);
  clearTimeout(current.retry);
  clearTimeout(current.openTimeout);
  current.retry = null;
}
function resetPeer(current) {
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
  $("messages").replaceChildren();
  $("message").value = "";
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
  $("messages").append(node);
  if ($("messages").children.length > 200)
    $("messages").firstElementChild.remove();
  $("messages").scrollTop = $("messages").scrollHeight;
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
    if (
      session === current &&
      current.channel === channel &&
      typeof data === "string" &&
      data.length <= 4000
    )
      append(data, false);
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
  const topic = $("topic").value.trim();
  let vector = null;
  if (topic) {
    status("Loading topic model…", "loading");
    $("load-detail").textContent = "Loading topic model";
    $("load-fill").style.setProperty("--progress", 0);
    $("load-fill").style.transform = "scaleX(0)";
    try {
      vector = await new Promise((resolve, reject) => {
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
            : resolve(data.vector);
        };
        worker.onerror = () => {
          clearTimeout(current.modelTimeout);
          worker.terminate();
          reject(new Error("Topic unavailable"));
        };
        worker.postMessage(topic);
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
    vector,
  };
  status("Finding someone…", "waiting");
  connect(current);
}

$("start").onclick = start;
$("skip").onclick = start;
$("leave").onclick = () => {
  stop();
  $("topic").value = "";
  $("gender").value = "";
  $("seeking").value = "";
  $("preferences").open = false;
  $("room").hidden = true;
  $("home").hidden = false;
  $("start").focus();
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
$("privacy-open").onclick = () => $("privacy").showModal();
$("privacy-close").onclick = () => $("privacy").close();
$("privacy").onclick = (event) => {
  if (event.target === $("privacy")) {
    const r = $("privacy").getBoundingClientRect();
    if (
      event.clientX < r.left ||
      event.clientX > r.right ||
      event.clientY < r.top ||
      event.clientY > r.bottom
    )
      $("privacy").close();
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
