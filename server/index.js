import { DurableObject } from "cloudflare:workers";
import { parsePreferences, score, similarity } from "./matching.js";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/health")
      return Response.json(
        { ok: true },
        { headers: { "Cache-Control": "no-store" } },
      );
    if (
      !["/connect", "/presence"].includes(url.pathname) ||
      request.headers.get("Upgrade") !== "websocket"
    )
      return new Response("Not found", { status: 404 });
    const origin = request.headers.get("Origin");
    if (origin !== env.ALLOWED_ORIGIN && origin !== "http://localhost:5173")
      return new Response("Forbidden", { status: 403 });
    return env.LOBBY.get(env.LOBBY.idFromName("ephemeral-lobby")).fetch(
      request,
    );
  },
};

export class Lobby extends DurableObject {
  clients = new Map();
  visitors = new Set();

  fetch(request) {
    if (new URL(request.url).pathname === "/presence") return this.presence();
    const pair = new WebSocketPair();
    const client = pair[0],
      ws = pair[1];
    ws.accept();
    let entry = null,
      count = 0,
      windowStart = Date.now();
    const pending = setTimeout(() => {
      if (!entry) ws.close(1000, "Join timeout");
    }, 15_000);
    const suspend = () => {
      clearTimeout(pending);
      if (!entry || entry.ws !== ws) return;
      this.pause(entry);
    };
    ws.addEventListener("message", (event) => {
      try {
        if (typeof event.data !== "string" || event.data.length > 64_000)
          return ws.close(1008, "Invalid frame");
        const now = Date.now();
        if (now - windowStart > 10_000) {
          windowStart = now;
          count = 0;
        }
        if (++count > 100) return ws.close(1008, "Too many frames");
        const data = JSON.parse(event.data);
        if (!data || typeof data !== "object")
          return ws.close(1008, "Invalid frame");
        if (!entry) {
          if (
            !["join", "resume"].includes(data.type) ||
            typeof data.token !== "string" ||
            !/^[0-9a-f-]{36}$/.test(data.token)
          )
            return ws.close(1008, "Invalid session");
          const previous = this.clients.get(data.token);
          if (previous) {
            entry = previous;
            const old = entry.ws;
            entry.ws = ws;
            clearTimeout(entry.grace);
            if (old && old !== ws) old.close(1000, "Resumed elsewhere");
          } else if (data.type === "join") {
            if (this.clients.size >= 500) return ws.close(1013, "Full");
            const preferences = parsePreferences(data);
            if (!preferences) return ws.close(1008, "Invalid preferences");
            entry = {
              token: data.token,
              ws,
              preferences,
              peer: null,
              lastSeen: now,
              restartAt: 0,
              expires: now + 30 * 60_000,
            };
            this.clients.set(entry.token, entry);
            entry.expiry = setTimeout(() => this.remove(entry), 30 * 60_000);
            entry.heartbeat = setInterval(() => {
              if (entry.ws && Date.now() - entry.lastSeen > 90_000) {
                this.pause(entry);
              }
            }, 15_000);
          } else {
            ws.send('{"type":"expired"}');
            return ws.close(1000, "Session expired");
          }
          clearTimeout(pending);
          entry.lastSeen = now;
          this.send(entry, { type: "session", expires: entry.expires });
          if (entry.peer) this.restart(entry);
          else this.match(entry);
          return;
        }
        if (entry.ws !== ws || !this.clients.has(entry.token))
          return ws.close(1000, "Session ended");
        entry.lastSeen = now;
        if (data.type === "ping") return this.send(entry, { type: "pong" });
        if (data.type === "restart") {
          if (now - entry.restartAt > 2000) this.restart(entry);
        } else if (
          data.type === "signal" &&
          entry.peer?.ws &&
          data.round === entry.round
        ) {
          const signal = data.signal;
          if (!signal || typeof signal !== "object") return this.remove(entry);
          // Only WebRTC negotiation is relayed; chat text has no server message type.
          if (
            (signal.type === "offer" || signal.type === "answer") &&
            typeof signal.sdp === "string" &&
            signal.sdp.length <= 16000
          ) {
            this.send(entry.peer, {
              type: "signal",
              round: entry.round,
              signal: { type: signal.type, sdp: signal.sdp },
            });
          } else if (
            typeof signal.candidate === "string" &&
            signal.candidate.length <= 2048 &&
            (signal.sdpMid === null || typeof signal.sdpMid === "string") &&
            (signal.sdpMLineIndex === null ||
              Number.isInteger(signal.sdpMLineIndex))
          ) {
            this.send(entry.peer, {
              type: "signal",
              round: entry.round,
              signal: {
                candidate: signal.candidate,
                sdpMid: signal.sdpMid,
                sdpMLineIndex: signal.sdpMLineIndex,
              },
            });
          }
        } else if (data.type === "leave") this.remove(entry);
      } catch {
        ws.close(1008, "Invalid frame");
      }
    });
    ws.addEventListener("close", suspend);
    ws.addEventListener("error", suspend);
    return new Response(null, { status: 101, webSocket: client });
  }

  presence() {
    if (this.visitors.size >= 1000)
      return new Response("Full", { status: 503 });
    const [client, ws] = Object.values(new WebSocketPair());
    ws.accept();
    const visitor = { ws, lastSeen: Date.now() };
    this.visitors.add(visitor);
    const close = () => {
      if (!this.visitors.delete(visitor)) return;
      clearInterval(heartbeat);
      try { ws.close(1000, "Offline"); } catch { /* Already closed. */ }
      this.broadcastPresence();
    };
    const heartbeat = setInterval(() => {
      if (Date.now() - visitor.lastSeen > 90_000) close();
    }, 15_000);
    ws.addEventListener("message", ({ data }) => {
      if (data !== '{"type":"ping"}') return close();
      // Only one heartbeat response per five seconds; no identity or preferences.
      if (Date.now() - visitor.lastSeen < 5000) return;
      visitor.lastSeen = Date.now();
      try {
        ws.send(JSON.stringify({ type: "presence", count: this.visitors.size }));
      } catch { close(); }
    });
    ws.addEventListener("close", close);
    ws.addEventListener("error", close);
    this.broadcastPresence();
    return new Response(null, { status: 101, webSocket: client });
  }

  broadcastPresence() {
    const data = JSON.stringify({ type: "presence", count: this.visitors.size });
    for (const { ws } of this.visitors) {
      try { ws.send(data); } catch { /* Close or heartbeat removes stale sockets. */ }
    }
  }

  pause(entry) {
    const socket = entry.ws;
    entry.ws = null;
    clearTimeout(entry.grace);
    const remaining = entry.peer
      ? Math.max(0, Math.min(entry.expires, entry.peer.expires) - Date.now())
      : 120_000;
    entry.grace = setTimeout(() => this.remove(entry), remaining);
    try {
      socket?.close(1000, "Paused");
    } catch {
      /* Already closed. */
    }
    if (entry.peer) this.send(entry.peer, { type: "paused" });
  }

  match(entry) {
    let best = null,
      bestScore = -1;
    for (const other of this.clients.values()) {
      if (other === entry || !other.ws || !other.preferences || other.peer)
        continue;
      const value = score(entry.preferences, other.preferences);
      if (value > bestScore) {
        best = other;
        bestScore = value;
      }
    }
    if (!best) return this.send(entry, { type: "waiting" });
    entry.peer = best;
    best.peer = entry;
    const matchedBy = [];
    if (bestScore > 0) matchedBy.push("topic");
    if (entry.preferences.seeking || best.preferences.seeking) matchedBy.push("gender");
    if (entry.preferences.countries.length || best.preferences.countries.length) matchedBy.push("country");
    const topicPair = bestScore > 0 ? entry.preferences.vectors.flatMap((v, i) =>
      best.preferences.vectors.map((w, j) => ({ i, j, value: similarity(v, w) })),
    ).find(pair => pair.value === bestScore) : null;
    for (const client of [entry, best]) {
      client.details = {
        gender: client.peer.preferences.shareProfile ? client.peer.preferences.gender : "",
        country: client.peer.preferences.shareProfile ? client.peer.preferences.country : "",
        matchedBy,
        topicIndex: client === entry ? topicPair?.i : topicPair?.j,
      };
    }
    entry.preferences = null;
    best.preferences = null;
    this.restart(entry);
  }

  restart(entry) {
    if (!entry.ws || !entry.peer?.ws)
      return this.send(entry, { type: "paused" });
    const peer = entry.peer;
    entry.restartAt = peer.restartAt = Date.now();
    // A round prevents late candidates from a replaced connection affecting its successor.
    entry.round = peer.round = crypto.randomUUID();
    this.send(peer, { type: "matched", initiator: true, round: peer.round, peer: peer.details });
    this.send(entry, { type: "matched", initiator: false, round: entry.round, peer: entry.details });
  }

  send(entry, data) {
    try {
      entry.ws?.send(JSON.stringify(data));
    } catch {
      /* Socket close triggers the reconnect grace period. */
    }
  }

  remove(entry) {
    if (!this.clients.delete(entry.token)) return;
    clearTimeout(entry.expiry);
    clearTimeout(entry.grace);
    clearInterval(entry.heartbeat);
    entry.preferences = null;
    entry.details = null;
    const peer = entry.peer;
    entry.peer = null;
    if (peer) {
      peer.peer = null;
      this.send(peer, { type: "left" });
      this.remove(peer);
    }
    const ws = entry.ws;
    entry.ws = null;
    try {
      ws?.send('{"type":"expired"}');
      ws?.close(1000, "Session ended");
    } catch {
      /* Already closed. */
    }
  }
}
