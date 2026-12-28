// Rooms for Sonnets with Savages: each room keeps the latest shared game state and its
// version, and tells the other phones when it changes. The game rules live in the page.
const CODE = /^\/room\/([A-Z]{4})$/;
const ORIGIN = /^(https:\/\/seahyingcong\.com|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?)$/;
const MAX_MESSAGE = 64 * 1024;
const MAX_PHONES = 16;
const IDLE_MS = 12 * 60 * 60 * 1000;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const match = url.pathname.match(CODE);
    if (!match) return new Response("Not found", { status: 404 });
    if (request.headers.get("Upgrade") !== "websocket") return new Response("Expected a WebSocket", { status: 426 });
    if (!ORIGIN.test(request.headers.get("Origin") || "")) return new Response("Forbidden", { status: 403 });
    return env.ROOMS.get(env.ROOMS.idFromName(match[1])).fetch(request);
  },
};

export class Room {
  constructor(ctx) {
    this.ctx = ctx;
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  async fetch(request) {
    const { 0: client, 1: server } = new WebSocketPair();
    const saved = await this.ctx.storage.get("room");
    const create = new URL(request.url).searchParams.has("create");
    const refusal = create && saved ? "taken" : !create && !saved ? "missing" : this.ctx.getWebSockets().length >= MAX_PHONES ? "full" : "";
    if (refusal) {
      server.accept();
      server.send(JSON.stringify({ t: refusal }));
      server.close(1000, refusal);
    } else {
      this.ctx.acceptWebSocket(server);
      server.serializeAttachment({ seats: [] });
      this.sendState(server, saved);
      this.sendPeers();
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  sendState(socket, saved) {
    socket.send(JSON.stringify({ t: "state", v: saved ? saved.v : 0, state: saved ? saved.state : null, now: Date.now() }));
  }

  sendPeers(leaving) {
    const sockets = this.ctx.getWebSockets().filter((socket) => socket !== leaving);
    const message = JSON.stringify({ t: "peers", peers: sockets.map((socket) => socket.deserializeAttachment()?.seats || []), now: Date.now() });
    for (const socket of sockets) socket.send(message);
  }

  async webSocketMessage(socket, data) {
    if (typeof data !== "string" || data.length > MAX_MESSAGE) return socket.close(1009, "too big");
    let message;
    try {
      message = JSON.parse(data);
    } catch {
      return socket.close(1003, "not JSON");
    }
    if (message.t === "seats" && Array.isArray(message.seats)) {
      socket.serializeAttachment({ seats: message.seats.slice(0, 8).map((seat) => String(seat).slice(0, 12)) });
      this.sendPeers();
    } else if (message.t === "put" && message.state && typeof message.state === "object") {
      const saved = await this.ctx.storage.get("room");
      const version = saved ? saved.v : 0;
      // Another phone changed the game first: give this one the newer state instead.
      if (message.base !== version) return this.sendState(socket, saved);
      const next = { v: version + 1, state: message.state };
      await this.ctx.storage.put("room", next);
      await this.ctx.storage.setAlarm(Date.now() + IDLE_MS);
      socket.send(JSON.stringify({ t: "ack", v: next.v, now: Date.now() }));
      for (const other of this.ctx.getWebSockets()) if (other !== socket) this.sendState(other, next);
    }
  }

  webSocketClose(socket) {
    this.sendPeers(socket);
  }

  webSocketError(socket) {
    this.sendPeers(socket);
  }

  // Rooms untouched for twelve hours are forgotten, names and all.
  async alarm() {
    for (const socket of this.ctx.getWebSockets()) socket.close(1000, "room expired");
    await this.ctx.storage.deleteAll();
  }
}
