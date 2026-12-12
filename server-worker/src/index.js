/* Random Voice signalling server.
 *
 * One Durable Object holds everybody who is waiting and pairs them up two at a
 * time. It also tells each peer the other's country, taken from Cloudflare's
 * own view of the connection (request.cf.country), never from anything the
 * client sends.
 *
 * The WebSocket Hibernation API is used so idle calls do not burn the free
 * duration allowance: a paired call with no signalling traffic costs nothing
 * while it is quiet.
 */

function send(ws, obj) {
  try { ws.send(JSON.stringify(obj)); } catch (e) { /* socket already gone */ }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== "/signal" && url.pathname !== "/") {
      return new Response("Not found\n", { status: 404 });
    }
    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response("Random Voice signalling server. Connect a WebSocket to /signal.\n", {
        status: 200,
        headers: { "content-type": "text/plain; charset=utf-8" }
      });
    }
    const stub = env.LOBBY.get(env.LOBBY.idFromName("main"));
    const headers = new Headers(request.headers);
    headers.set("x-peer-country", (request.cf && request.cf.country) || "");
    return stub.fetch(new Request("https://lobby/socket", { headers }));
  }
};

export class Lobby {
  constructor(state, env) {
    this.state = state;
    this.env = env;
  }

  sockets() { return this.state.getWebSockets(); }
  info(ws) { return ws.deserializeAttachment() || {}; }
  save(ws, info) { ws.serializeAttachment(info); }
  byId(id) {
    if (!id) { return null; }
    for (const ws of this.sockets()) {
      if (this.info(ws).id === id) { return ws; }
    }
    return null;
  }
  waiting() {
    for (const ws of this.sockets()) {
      const info = this.info(ws);
      if (info.state === "waiting") { return ws; }
    }
    return null;
  }

  async fetch(request) {
    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response("expected websocket", { status: 426 });
    }
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    this.state.acceptWebSocket(server);
    this.save(server, {
      id: crypto.randomUUID(),
      country: request.headers.get("x-peer-country") || "",
      state: "idle",
      peerId: null
    });
    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage(ws, message) {
    let m = null;
    try { m = JSON.parse(typeof message === "string" ? message : new TextDecoder().decode(message)); } catch (e) { return; }
    if (!m || typeof m.t !== "string") { return; }
    const me = this.info(ws);

    if (m.t === "join") {
      const other = this.waiting();
      if (!other || other === ws) {
        this.save(ws, Object.assign({}, me, { state: "waiting", peerId: null }));
        send(ws, { t: "waiting" });
        return;
      }
      const them = this.info(other);
      this.save(ws, Object.assign({}, me, { state: "paired", peerId: them.id }));
      this.save(other, Object.assign({}, them, { state: "paired", peerId: me.id }));
      send(ws, { t: "matched", role: "caller", peer: { country: them.country } });
      send(other, { t: "matched", role: "callee", peer: { country: me.country } });
      return;
    }

    if (m.t === "leave") { this.drop(ws); return; }

    if (me.state === "paired" && me.peerId) {
      const peer = this.byId(me.peerId);
      if (peer) { send(peer, m); }
    }
  }

  webSocketClose(ws) { this.drop(ws); }
  webSocketError(ws) { this.drop(ws); }

  drop(ws) {
    const me = this.info(ws);
    if (me.peerId) {
      const peer = this.byId(me.peerId);
      if (peer) {
        send(peer, { t: "peer-left" });
        this.save(peer, Object.assign({}, this.info(peer), { state: "idle", peerId: null }));
      }
    }
    this.save(ws, Object.assign({}, me, { state: "closed", peerId: null }));
    try { ws.close(); } catch (e) { /* already closed */ }
  }
}
