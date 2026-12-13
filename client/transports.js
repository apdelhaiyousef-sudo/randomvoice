/* Two transports with one interface, so the app does not care which is in use.
 *
 * ws   : our own signalling server (Cloudflare Worker + Durable Object).
 *        The server sees each client's address, so it can tell each peer the
 *        other's country from the connection itself.
 * mqtt : a public MQTT broker. No account, no server of ours. Pairing is done
 *        with a claim handshake on public topics. The broker cannot see a
 *        client's address, so country is worked out by the app from the peer's
 *        own ICE candidate address.
 */
(function (global) {
  "use strict";

  function wsTransport(cfg) {
    var handlers = {};
    var ws = null;
    var closedByUs = false;
    function emit(ev, arg) { var h = handlers[ev]; if (h) { h(arg); } }

    return {
      kind: "ws",
      on: function (ev, fn) { handlers[ev] = fn; },
      join: function () {
        return new Promise(function (resolve, reject) {
          var url = cfg.serverUrl;
          if (!url) { reject(new Error("no signalling server address is set")); return; }
          try { ws = new WebSocket(url); } catch (e) { reject(new Error("bad signalling server address")); return; }
          var opened = false;
          ws.onopen = function () { opened = true; ws.send(JSON.stringify({ t: "join" })); resolve(); };
          ws.onerror = function () { if (!opened) { reject(new Error("the signalling server did not answer")); } };
          ws.onclose = function () {
            if (!closedByUs && opened) { emit("peerleft", "lost the connection to the signalling server"); }
          };
          ws.onmessage = function (ev) {
            var m;
            try { m = JSON.parse(ev.data); } catch (e) { return; }
            if (m.t === "matched") {
              emit("matched", { role: m.role, country: (m.peer && m.peer.country) || null });
            } else if (m.t === "waiting") {
              emit("waiting");
            } else if (m.t === "peer-left") {
              emit("peerleft", "the other person left");
            } else if (m.t === "error") {
              emit("error", m.message || "server error");
            } else {
              emit("signal", m);
            }
          };
        });
      },
      send: function (m) { if (ws && ws.readyState === 1) { ws.send(JSON.stringify(m)); } },
      leave: function () {
        closedByUs = true;
        try {
          if (ws && ws.readyState === 1) { ws.send(JSON.stringify({ t: "leave" })); }
          if (ws) { ws.close(); }
        } catch (e) { /* ignore */ }
        ws = null;
      }
    };
  }

  function mqttTransport(cfg) {
    var handlers = {};
    var id = "u" + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
    var client = null;
    var state = "idle"; /* idle | waiting | claiming | room | closed */
    var peerId = null;
    var room = null;
    var helloTimer = null;
    var claimTimer = null;
    var seen = {};

    function emit(ev, arg) { var h = handlers[ev]; if (h) { h(arg); } }
    function pub(topic, obj) { if (client) { client.publish(topic, JSON.stringify(obj), { qos: 0 }); } }
    function claimTopic(who) { return cfg.topicPrefix + "/claim/" + who; }
    function roomTopic(r) { return cfg.topicPrefix + "/r/" + r; }
    function roomName(a, b) { return a < b ? a + "--" + b : b + "--" + a; }

    function stopHello() { if (helloTimer) { clearInterval(helloTimer); helloTimer = null; } }
    function startHello() {
      stopHello();
      pub(cfg.lobbyTopic, { t: "hello", id: id, ts: Date.now() });
      helloTimer = setInterval(function () {
        pub(cfg.lobbyTopic, { t: "hello", id: id, ts: Date.now() });
      }, 2000);
    }

    function enterRoom(otherId) {
      stopHello();
      if (claimTimer) { clearTimeout(claimTimer); claimTimer = null; }
      peerId = otherId;
      room = roomName(id, peerId);
      state = "room";
      try {
        client.unsubscribe(cfg.lobbyTopic);
        client.unsubscribe(claimTopic(id));
        client.subscribe(roomTopic(room), { qos: 0 });
      } catch (e) { /* ignore */ }
      emit("matched", { role: id < peerId ? "caller" : "callee", country: null });
    }

    function backToWaiting() {
      if (state !== "claiming") { return; }
      state = "waiting";
      startHello();
    }

    function onMessage(topic, payload) {
      var m;
      try { m = JSON.parse(payload.toString()); } catch (e) { return; }

      if (topic === cfg.lobbyTopic) {
        if (m.t !== "hello" || !m.id) { return; }
        seen[m.id] = Date.now();
        if (m.id === id) { return; }
        if (state !== "waiting" && state !== "claiming") { return; }
        if (!m.ts || Date.now() - m.ts > 8000) { return; }
        if (state === "waiting" && id < m.id) {
          state = "claiming";
          pub(claimTopic(m.id), { t: "claim", from: id });
          claimTimer = setTimeout(backToWaiting, 3000);
        }
        return;
      }

      if (topic === claimTopic(id)) {
        if (m.t === "claim" && m.from && m.from !== id) {
          if (state === "room" || state === "closed") { return; }
          pub(claimTopic(m.from), { t: "accept", from: id });
          enterRoom(m.from);
        } else if (m.t === "accept" && m.from && state === "claiming") {
          enterRoom(m.from);
        }
        return;
      }

      if (room && topic === roomTopic(room)) {
        if (m.from === id) { return; }
        if (m.t === "offer" || m.t === "answer" || m.t === "ice") { emit("signal", m); }
        else if (m.t === "bye") { emit("peerleft", "the other person hung up"); }
        return;
      }
    }

    return {
      kind: "mqtt",
      on: function (ev, fn) { handlers[ev] = fn; },
      join: function () {
        return new Promise(function (resolve, reject) {
          var urls = [cfg.mqttUrl, cfg.mqttFallbackUrl].filter(Boolean);

          function attempt(i) {
            if (i >= urls.length) { reject(new Error("could not reach the public matchmaking broker")); return; }
            var c;
            try {
              c = global.mqtt.connect(urls[i], {
                clientId: id, clean: true, reconnectPeriod: 0, connectTimeout: 8000, protocolVersion: 4
              });
            } catch (e) { attempt(i + 1); return; }
            client = c;
            var settled = false;
            c.on("error", function () {
              if (settled) { return; }
              settled = true;
              try { c.end(true); } catch (e) { /* ignore */ }
              attempt(i + 1);
            });
            c.on("connect", function () {
              if (settled) { return; }
              settled = true;
              c.on("message", onMessage);
              c.on("close", function () {
                if (state === "room") { emit("peerleft", "lost the connection to the matchmaking service"); }
              });
              c.subscribe(cfg.lobbyTopic, { qos: 0 }, function () {
                c.subscribe(claimTopic(id), { qos: 0 }, function () {
                  if (state === "closed") { return; }
                  state = "waiting";
                  startHello();
                  emit("waiting");
                  resolve();
                });
              });
            });
          }

          attempt(0);
        });
      },
      send: function (m) {
        if (state === "room" && room) { m.from = id; pub(roomTopic(room), m); }
      },
      leave: function () {
        stopHello();
        if (claimTimer) { clearTimeout(claimTimer); claimTimer = null; }
        if (state === "room" && room) { pub(roomTopic(room), { t: "bye", from: id }); }
        state = "closed";
        var c = client;
        client = null;
        if (c) { setTimeout(function () { try { c.end(true); } catch (e) { /* ignore */ } }, 200); }
        room = null;
        peerId = null;
      }
    };
  }

  /* The online count runs on its own connection so it works before anybody
   * presses Call and keeps working during a call. The matchmaking lobby cannot
   * carry it: a client leaves the lobby the moment it is matched, so counting
   * there dropped to nobody exactly while two people were talking. Here every
   * client says "here" every 5 s whatever it is doing, and each counts the ids
   * heard from in the last 15 s, itself included. */
  function presenceClient(cfg) {
    var handlers = {};
    var id = "p" + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
    var client = null;
    var timer = null;
    var countTimer = null;
    var stopped = false;
    var seen = {};

    function emit(ev, arg) { var h = handlers[ev]; if (h) { h(arg); } }
    function topic() { return cfg.topicPrefix + "/presence"; }

    function count() {
      var now = Date.now(), n = 0, k;
      for (k in seen) {
        if (seen.hasOwnProperty(k) && now - seen[k] < 15000) { n++; }
      }
      emit("online", n);
    }

    function here() {
      if (!client) { return; }
      seen[id] = Date.now();
      try {
        client.publish(topic(), JSON.stringify({ t: "here", id: id, ts: Date.now() }), { qos: 0 });
      } catch (e) { /* ignore */ }
      count();
    }

    function onMessage(t, payload) {
      var m;
      try { m = JSON.parse(payload.toString()); } catch (e) { return; }
      if (!m.id) { return; }
      seen[m.id] = Date.now();
      count();
    }

    return {
      on: function (ev, fn) { handlers[ev] = fn; },
      start: function () {
        var urls = [cfg.mqttUrl, cfg.mqttFallbackUrl].filter(Boolean);

        function attempt(i) {
          if (stopped || i >= urls.length) { return; }
          var c;
          try {
            c = global.mqtt.connect(urls[i], {
              clientId: id, clean: true, reconnectPeriod: 0, connectTimeout: 8000, protocolVersion: 4
            });
          } catch (e) { attempt(i + 1); return; }
          var settled = false;
          c.on("error", function () {
            if (settled) { return; }
            settled = true;
            try { c.end(true); } catch (e) { /* ignore */ }
            attempt(i + 1);
          });
          c.on("connect", function () {
            if (settled) { return; }
            settled = true;
            client = c;
            c.on("message", onMessage);
            c.subscribe(topic(), { qos: 0 }, function () { here(); });
            if (timer) { clearInterval(timer); }
            timer = setInterval(here, 5000);
            if (!countTimer) { countTimer = setInterval(count, 2000); }
          });
        }

        attempt(0);
      },
      stop: function () {
        stopped = true;
        if (timer) { clearInterval(timer); timer = null; }
        if (countTimer) { clearInterval(countTimer); countTimer = null; }
        var c = client;
        client = null;
        if (c) { try { c.end(true); } catch (e) { /* ignore */ } }
      }
    };
  }

  global.RandCallTransports = {
    create: function (cfg) {
      if (cfg.transport === "ws") { return wsTransport(cfg); }
      return mqttTransport(cfg);
    },
    createPresence: function (cfg) {
      if (cfg.transport !== "mqtt") { return null; }
      return presenceClient(cfg);
    }
  };
})(window);
