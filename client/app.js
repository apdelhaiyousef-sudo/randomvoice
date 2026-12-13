/* Random Voice: one button to be matched with a stranger, one to hang up.
 * Everything spoken to the user goes through the live region in index.html. */
(function () {
  "use strict";

  var cfg = window.RANDCALL_CONFIG;
  var statusEl = document.getElementById("status");
  var countryEl = document.getElementById("country");
  var callBtn = document.getElementById("call");
  var muteBtn = document.getElementById("mute");
  var muted = false;
  var audioEl = document.getElementById("remoteAudio");

  var pc = null;
  var localStream = null;
  var transport = null;
  var state = "idle"; /* idle | starting | searching | connecting | connected */
  var peerCountry = "";
  var connectTimer = null;
  var countryAsked = false;
  var countryOutcome = "pending";
  var onlineNow = -1; /* -1 until the first count arrives */
  var presence = null;
  var audioCtx = null;
  var myGeo = "";          /* our own country as a public geo service sees us */
  var peerGeo = "";        /* the country the other phone's network reports for itself */
  var countrySource = "";  /* "connection" | "their network" | "" */

  function nat() { return window.RandCallNative || null; }

  function onOnline(n) {
    onlineNow = n;
    var el = document.getElementById("online");
    if (el) { el.textContent = n + " online"; }
    if (nat()) { nat().online(n); }
  }

  /* The count has its own connection and starts as soon as the app opens, so
     the title line is right before Call is pressed and during a call. */
  function startPresence() {
    if (presence || !window.RandCallTransports.createPresence) { return; }
    presence = window.RandCallTransports.createPresence(cfg);
    if (!presence) { return; }
    presence.on("online", onOnline);
    presence.start();
  }

  function ensureAudio() {
    try {
      var C = window.AudioContext || window.webkitAudioContext;
      if (!C) { return null; }
      if (!audioCtx) { audioCtx = new C(); }
      if (audioCtx.state === "suspended") { audioCtx.resume(); }
      return audioCtx;
    } catch (e) { return null; }
  }

  /* A short two-note chime the app plays itself the moment the call is live, on
     both sides at once, so neither person has to look at the screen to know the
     line is open. It is a real audio cue from the app, not a notification. */
  var chat = null;          /* data channel inside the call: text chat */
  var chatMsgs = [];        /* { from: "you" | "them" | "sys", text } */
  var pingNow = -1;
  var pingTimer = null;

  /* Round-trip time of the audio path itself, read from the connection's own
     statistics, not from a ping to some server. */
  function readPing() {
    if (!pc) { return Promise.resolve(-1); }
    return pc.getStats().then(function (st) {
      var pair = null;
      st.forEach(function (r) {
        if (r.type === "candidate-pair" && r.currentRoundTripTime != null &&
            (r.state === "succeeded" || r.nominated || r.selected)) { pair = r; }
      });
      if (!pair) { return -1; }
      return Math.round(pair.currentRoundTripTime * 1000);
    }).catch(function () { return -1; });
  }

  function paintPing() {
    var el = document.getElementById("ping");
    if (el) {
      el.textContent = pingNow >= 0 ? ("Ping: " + pingNow + " ms") : "";
      el.style.display = pingNow >= 0 ? "" : "none";
    }
  }

  function startPing() {
    stopPing();
    function tick() { readPing().then(function (ms) { pingNow = ms; paintPing(); }); }
    tick();
    pingTimer = setInterval(tick, 1500);
  }

  function stopPing() {
    if (pingTimer) { clearInterval(pingTimer); pingTimer = null; }
    pingNow = -1;
    paintPing();
  }

  var tonesPlayed = 0;
  function playConnectTone() {
    var ctx = ensureAudio();
    if (!ctx) { return; }
    tonesPlayed++;
    var t0 = ctx.currentTime + 0.02;
    [[880, 0], [1320, 0.085]].forEach(function (n) {
      try {
        var o = ctx.createOscillator(), g = ctx.createGain();
        o.type = "sine";
        o.frequency.value = n[0];
        g.gain.setValueAtTime(0.0001, t0 + n[1]);
        g.gain.exponentialRampToValueAtTime(0.14, t0 + n[1] + 0.012);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + n[1] + 0.08);
        o.connect(g);
        g.connect(ctx.destination);
        o.start(t0 + n[1]);
        o.stop(t0 + n[1] + 0.095);
      } catch (e) { /* ignore */ }
    });
  }

  /* Our own country as a public geo service sees our address. Only used as a
     fallback: it is what the other phone's network reports about itself. */
  function selfGeo() {
    var urls = [
      { url: "https://ipapi.co/json/", field: "country_code" },
      { url: "https://ipwho.is/", field: "country_code" },
      { url: "https://freeipapi.com/api/json/", field: "countryCode" }
    ];
    var i = 0;
    function next() {
      if (i >= urls.length) { return Promise.resolve(""); }
      var src = urls[i++];
      return fetch(src.url, { cache: "no-store" }).then(function (r) { return r.json(); }).then(function (j) {
        var code = j && j[src.field];
        if (code && typeof code === "string" && code.length === 2) { return code; }
        return next();
      }).catch(function () { return next(); });
    }
    return next();
  }

  function setStatus(text) {
    statusEl.textContent = text;
    if (nat()) { nat().status(text); }
  }

  function nativeState() {
    if (nat()) { nat().state(state); }
  }
  function setCountry(text) { countryEl.textContent = "Country: " + text; }
  function setUi() {
    callBtn.disabled = state !== "idle";
    callBtn.textContent = state === "idle" ? "Call" : (state === "connected" ? "In a call" : "Searching");
    if (muteBtn) {
      muteBtn.textContent = muted ? "Unmute" : "Mute";
      muteBtn.setAttribute("aria-pressed", muted ? "true" : "false");
    }
    nativeState();
  }

  function countryName(code) {
    if (!code) { return ""; }
    try {
      var names = new Intl.DisplayNames(["en"], { type: "region" });
      var n = names.of(String(code).toUpperCase());
      if (n && n !== code) { return n; }
    } catch (e) { /* older engine */ }
    return String(code).toUpperCase();
  }

  function setPeerCountry(code, source) {
    if (!code) { return; }
    var name = countryName(code);
    if (!name || name === peerCountry) { return; }
    peerCountry = name;
    countryOutcome = name;
    countrySource = source || "";
    setCountry(name);
    if (nat()) { nat().peerCountry(name); }
    if (state === "connected") {
      setStatus("Connected. The other person is in " + name +
        (countrySource === "connection" ? " (from the connection)." : " (from their network)."));
    }
  }

  /* The peer's public address as their own ICE gathering saw it. It comes from
   * their session description, so it is the address the connection actually
   * uses, not something they typed or claimed. */
  function peerAddressFromSdp(sdp) {
    if (!sdp || !sdp.sdp) { return ""; }
    var lines = sdp.sdp.split(/\r?\n/);
    for (var i = 0; i < lines.length; i++) {
      var m = /^a=candidate:\S+ \d+ \S+ \d+ (\S+) \d+ typ srflx/.exec(lines[i]);
      if (m && m[1]) { return m[1]; }
    }
    return "";
  }

  function peerAddressFromStats() {
    if (!pc) { return Promise.resolve(""); }
    return pc.getStats().then(function (stats) {
      var pair = null;
      stats.forEach(function (r) {
        if (r.type === "candidate-pair" && (r.state === "succeeded" || r.nominated) && !pair) { pair = r; }
      });
      if (!pair) { return ""; }
      var remote = stats.get(pair.remoteCandidateId);
      if (!remote || !remote.address) { return ""; }
      if (remote.candidateType === "relay") { return ""; } /* that is the relay's address, not theirs */
      return remote.address;
    }).catch(function () { return ""; });
  }

  function lookupCountry(ip) {
    if (!ip) { return Promise.resolve(""); }
    if (/^(10\.|192\.168\.|127\.|169\.254\.|::1$|fc|fd)/.test(ip)) { return Promise.resolve(""); }
    var sources = cfg.geoLookup || [];
    var i = 0;
    function next() {
      if (i >= sources.length) { return Promise.resolve(""); }
      var src = sources[i++];
      var url = src.url.replace("{ip}", encodeURIComponent(ip));
      return fetch(url, { cache: "no-store" }).then(function (r) { return r.json(); }).then(function (j) {
        var code = j && j[src.field];
        if (code && typeof code === "string" && code.length === 2) { return code; }
        return next();
      }).catch(function () { return next(); });
    }
    return next();
  }

  function resolveCountry(remoteSdp) {
    if (peerCountry || countryAsked) { return; }
    countryAsked = true;
    var fromSdp = peerAddressFromSdp(remoteSdp);
    var p = fromSdp ? Promise.resolve(fromSdp) : peerAddressFromStats();
    p.then(function (ip) { return lookupCountry(ip); }).then(function (code) {
      if (code) { setPeerCountry(code, "connection"); return; }
      /* The address the connection used is not visible (or is a private one),
         so fall back to the country their own network reports. */
      if (peerGeo) { setPeerCountry(peerGeo, "their network"); return; }
      countryOutcome = "unknown";
      if (state === "connected") {
        setCountry("unknown");
        setStatus("Connected. The other person's country could not be worked out.");
      }
    });
  }

  function teardown() {
    if (transport) { try { transport.leave(); } catch (e) { /* ignore */ } transport = null; }
    if (pc) { try { pc.close(); } catch (e) { /* ignore */ } pc = null; }
    if (localStream) {
      localStream.getTracks().forEach(function (t) { try { t.stop(); } catch (e) { /* ignore */ } });
      localStream = null;
    }
    if (audioEl) { audioEl.srcObject = null; }
    if (connectTimer) { clearTimeout(connectTimer); connectTimer = null; }
    stopPing();
    chat = null;
    chatMsgs = [];
    peerCountry = "";
    peerGeo = "";
    countrySource = "";
    countryAsked = false;
    countryOutcome = "pending";
  }

  function hangUp(message) {
    var wasBusy = state !== "idle";
    teardown();
    state = "idle";
    setUi();
    setCountry("not connected");
    setStatus(message || (wasBusy ? "Call ended." : "Ready."));
    try { callBtn.focus(); } catch (e) { /* ignore */ }
  }

  function onConnected() {
    if (connectTimer) { clearTimeout(connectTimer); connectTimer = null; }
    var first = state !== "connected";
    state = "connected";
    setUi();
    if (first) { playConnectTone(); raiseAudioBitrate(pc); startPing(); }
    if (peerCountry) {
      setStatus("Connected. The other person is in " + peerCountry +
        (countrySource === "connection" ? " (from the connection)." : " (from their network)."));
    } else {
      setStatus("Connected. Working out the other person's country.");
      resolveCountry(null);
      /* If the connection does not give up an address, take the country their
         own network reports rather than leaving the line blank. */
      setTimeout(function () {
        if (state !== "connected" || peerCountry) { return; }
        if (peerGeo) { setPeerCountry(peerGeo, "their network"); }
        else { countryOutcome = "unknown"; setCountry("unknown"); }
      }, 4000);
    }
  }

  function onPeerLeft(reason) {
    hangUp("Call ended: " + (reason || "the other person left") + ".");
  }

  function onSignal(m) {
    if (!pc) { return; }
    if (m.geo && !peerGeo) { peerGeo = String(m.geo); }
    if (m.t === "offer") {
      pc.setRemoteDescription(new RTCSessionDescription(m.sdp)).then(function () {
        resolveCountry(m.sdp);
        return pc.createAnswer();
      }).then(function (answer) {
        return pc.setLocalDescription(answer);
      }).then(function () {
        transport.send({ t: "answer", sdp: pc.localDescription, geo: myGeo });
      }).catch(function (e) {
        hangUp("Could not answer the call: " + (e && e.message ? e.message : "unknown error") + ".");
      });
    } else if (m.t === "answer") {
      pc.setRemoteDescription(new RTCSessionDescription(m.sdp)).then(function () {
        resolveCountry(m.sdp);
      }).catch(function () { /* ignore a late answer */ });
    } else if (m.t === "ice") {
      pc.addIceCandidate(m.candidate).catch(function () { /* ignore stragglers */ });
    }
  }

  /* Text chat rides inside the call as a data channel, so it is peer to peer
     and encrypted like the audio and needs no service of its own. */
  function cleanText(s) {
    return String(s == null ? "" : s).replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 500).trim();
  }

  function setupChat(ch) {
    chat = ch;
    ch.onopen = function () {
      chatMsgs.push({ from: "sys", text: "Chat is open." });
    };
    ch.onmessage = function (e) {
      var m;
      try { m = JSON.parse(e.data); } catch (err) { return; }
      if (!m || m.t !== "msg") { return; }
      var t = cleanText(m.text);
      if (!t) { return; }
      chatMsgs.push({ from: "them", text: t });
      if (chatMsgs.length > 200) { chatMsgs.splice(0, chatMsgs.length - 200); }
      if (nat() && nat().chatMessage) { nat().chatMessage(t, false); }
    };
    ch.onclose = function () { chat = null; };
  }

  function chatReady() { return !!(chat && chat.readyState === "open"); }

  function sendChat(text) {
    var t = cleanText(text);
    if (!t || !chatReady()) { return false; }
    try { chat.send(JSON.stringify({ t: "msg", text: t })); } catch (e) { return false; }
    chatMsgs.push({ from: "you", text: t });
    if (chatMsgs.length > 200) { chatMsgs.splice(0, chatMsgs.length - 200); }
    return true;
  }

  /* Opus first, and only Opus: it is the codec built for speech and the one
     every build of this app offers. Pinning it means the negotiation cannot
     settle on an older, thinner codec. */
  function preferOpus(conn) {
    try {
      if (!window.RTCRtpReceiver || !window.RTCRtpReceiver.getCapabilities) { return; }
      var caps = window.RTCRtpReceiver.getCapabilities("audio");
      if (!caps || !caps.codecs) { return; }
      var opus = caps.codecs.filter(function (c) { return /opus/i.test(c.mimeType || ""); });
      if (!opus.length) { return; }
      conn.getTransceivers().forEach(function (tr) {
        if (!tr.setCodecPreferences) { return; }
        var kind = tr.receiver && tr.receiver.track && tr.receiver.track.kind;
        if (kind === "audio" || (tr.sender && tr.sender.track && tr.sender.track.kind === "audio")) {
          tr.setCodecPreferences(opus);
        }
      });
    } catch (e) { /* older engine: leave the default order alone */ }
  }

  /* Ask the encoder for enough room for a clean voice. The default target is
     around 32 kbit/s; speech at 64 kbit/s mono has far less to lose. */
  function raiseAudioBitrate(conn) {
    if (!conn) { return; }
    conn.getSenders().forEach(function (s) {
      if (!s.track || s.track.kind !== "audio" || !s.setParameters) { return; }
      try {
        var p = s.getParameters();
        if (!p.encodings || !p.encodings.length) { p.encodings = [{}]; }
        p.encodings[0].maxBitrate = 64000;
        /* Keep the stream continuous: with discontinuous transmission on, the
           encoder sends nothing between words and the start of the next word
           can arrive clipped. */
        p.encodings[0].dtx = false;
        var r = s.setParameters(p);
        if (r && r.catch) {
          r.catch(function () {
            /* An engine that does not know "dtx" rejects the whole change, so
               put the bitrate back on its own. */
            try {
              var q = s.getParameters();
              if (!q.encodings || !q.encodings.length) { q.encodings = [{}]; }
              delete q.encodings[0].dtx;
              q.encodings[0].maxBitrate = 64000;
              var r2 = s.setParameters(q);
              if (r2 && r2.catch) { r2.catch(function () { /* ignore */ }); }
            } catch (e) { /* ignore */ }
          });
        }
      } catch (e) { /* ignore */ }
    });
  }

  function onMatched(info) {
    if (state !== "searching") { return; }
    state = "connecting";
    setUi();
    if (info && info.country) { setPeerCountry(info.country); }
    else { setCountry("working it out"); }
    setStatus("Matched. Connecting the call.");

    pc = new RTCPeerConnection({ iceServers: cfg.iceServers, iceTransportPolicy: cfg.iceTransportPolicy || "all" });
    localStream.getTracks().forEach(function (t) { pc.addTrack(t, localStream); });
    preferOpus(pc);
    raiseAudioBitrate(pc);
    pc.onicecandidate = function (e) { if (e.candidate) { transport.send({ t: "ice", candidate: e.candidate }); } };
    pc.ondatachannel = function (e) {
      if (e.channel && e.channel.label === "chat") { setupChat(e.channel); }
    };
    pc.ontrack = function (e) {
      var stream = (e.streams && e.streams[0]) ? e.streams[0] : new MediaStream([e.track]);
      audioEl.srcObject = stream;
      var p = audioEl.play();
      if (p && p.catch) { p.catch(function () { /* a tap on the page will resume it */ }); }
    };
    pc.onconnectionstatechange = function () {
      var s = pc ? pc.connectionState : "closed";
      if (s === "connected") { onConnected(); }
      else if (s === "failed") { hangUp("The audio connection failed. This network needs a relay server."); }
    };

    if (info && info.role === "caller") {
      try { setupChat(pc.createDataChannel("chat", { ordered: true })); } catch (e) { /* chat off for this call */ }
      pc.createOffer().then(function (offer) {
        return pc.setLocalDescription(offer);
      }).then(function () {
        transport.send({ t: "offer", sdp: pc.localDescription, geo: myGeo });
      }).catch(function (e) {
        hangUp("Could not start the call: " + (e && e.message ? e.message : "unknown error") + ".");
      });
    }

    connectTimer = setTimeout(function () {
      if (state === "connecting") { hangUp("Could not connect the audio in time. This network needs a relay server."); }
    }, 20000);
  }

  function startCall() {
    if (state !== "idle") { return; }
    state = "starting";
    setUi();
    peerCountry = "";
    countryAsked = false;
    countryOutcome = "pending";
    setCountry("not connected");

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      hangUp("This build cannot reach the microphone. Microphone access is not available here.");
      return;
    }

    ensureAudio(); /* the Call press is the gesture that unlocks the tone */
    if (!myGeo) { selfGeo().then(function (c) { myGeo = c || ""; }); }
    setStatus("Getting the microphone.");
    /* Noise suppression stays OFF: it was the main cause of the muffled,
       underwater voice, because it removes whatever it decides is not speech
       and takes the top of the voice with it.
       Echo cancellation is back ON: with it off he heard his own voice come
       back, which is the one thing it exists to prevent. 48 kHz is kept so the
       clearer signal survives the trip. Gain control stays on so a quiet
       speaker is still audible. */
    navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: false,
        autoGainControl: true,
        channelCount: 1,
        sampleRate: 48000
      }
    }).then(function (stream) {
      localStream = stream;
      transport = window.RandCallTransports.create(cfg);
      transport.on("waiting", function () { setStatus("Looking for someone to talk to."); });
      transport.on("matched", onMatched);
      transport.on("signal", onSignal);
      transport.on("peerleft", onPeerLeft);
      transport.on("error", function (msg) { setStatus("Problem: " + msg); });
      state = "searching";
      setUi();
      setStatus("Looking for someone to talk to.");
      return transport.join();
    }).then(function () {
      if (state === "searching") { setStatus("Looking for someone to talk to."); }
    }).catch(function (e) {
      var msg = e && e.message ? e.message : "unknown error";
      if (/permission|denied|not allowed/i.test(msg)) {
        hangUp("The microphone was refused. Allow the microphone for this app and press Call again.");
      } else {
        hangUp("Could not start: " + msg + ".");
      }
    });
  }

  function setMuted(m) {
    if (!localStream) { return; }
    localStream.getAudioTracks().forEach(function (t) { t.enabled = !m; });
  }

  function skip() {
    if (state === "idle") { return; }
    hangUp();
    startCall();
  }

  /* The Android shell polls this instead of trusting the JavaScript bridge,
     so the screen cannot get stuck on an old state. Plain string, no JSON. */
  window.randCallApi = {
    snapshot: function () {
      return state + "|" + onlineNow + "|" + (peerCountry || "") + "|" +
        (countryOutcome === "unknown" ? "unknown" : "") + "|" + (countrySource || "") + "|" + pingNow +
        "|" + (chatReady() ? "1" : "0");
    },
    call: startCall,
    hangup: function () { hangUp(); },
    skip: skip,
    setMuted: setMuted,
    sendChat: function (text) { return sendChat(text); },
    chatDump: function () { return JSON.stringify(chatMsgs); },
    chatReady: function () { return chatReady(); },
    permissionGranted: function () { setStatus("Microphone allowed. Press Call."); }
  };

  callBtn.addEventListener("click", startCall);
  if (muteBtn) {
    muteBtn.addEventListener("click", function () {
      muted = !muted;
      setMuted(muted);
      setUi();
      setStatus(muted ? "Microphone muted." : "Microphone on.");
    });
  }
  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && state !== "idle") { e.preventDefault(); hangUp(); }
  });
  window.addEventListener("pagehide", function () {
    if (state !== "idle") { teardown(); }
    if (presence) { try { presence.stop(); } catch (e) { /* ignore */ } presence = null; }
  });

  setUi();
  setCountry("not connected");
  startPresence();
  selfGeo().then(function (c) { myGeo = c || ""; });

  /* Debug hook used by the build's own end-to-end test. Harmless in normal use. */
  window.__randcall = {
    state: function () { return state; },
    country: function () { return peerCountry; },
    status: function () { return statusEl.textContent; },
    countryLine: function () { return countryEl.textContent; },
    peerIpFromSdp: peerAddressFromSdp,
    tone: function () { return { played: tonesPlayed, context: audioCtx ? audioCtx.state : "none" }; },
    audio: function () {
      var out = { settings: null, codec: null, targetBitrate: null, sendCodec: null };
      try {
        if (localStream) {
          var t = localStream.getAudioTracks()[0];
          if (t && t.getSettings) { out.settings = t.getSettings(); }
        }
      } catch (e) { /* ignore */ }
      if (!pc) { return Promise.resolve(out); }
      return pc.getStats().then(function (st) {
        var codecs = {};
        st.forEach(function (r) { if (r.type === "codec") { codecs[r.id] = r; } });
        st.forEach(function (r) {
          if (r.type === "outbound-rtp" && r.kind === "audio") {
            if (r.targetBitrate != null) { out.targetBitrate = r.targetBitrate; }
            if (r.codecId && codecs[r.codecId]) { out.sendCodec = codecs[r.codecId].mimeType + " " + (codecs[r.codecId].clockRate || "") + "/" + (codecs[r.codecId].channels || ""); }
          }
          if (r.type === "inbound-rtp" && r.kind === "audio" && r.codecId && codecs[r.codecId] && !out.codec) {
            out.codec = codecs[r.codecId].mimeType;
          }
        });
        return out;
      }).catch(function () { return out; });
    },
    geo: function () { return { mine: myGeo, theirs: peerGeo, source: countrySource }; },
    online: function () { return onlineNow; },
    ping: function () { return pingNow; },
    sendChat: function (text) { return sendChat(text); },
    chatDump: function () { return JSON.stringify(chatMsgs); },
    chatReady: function () { return chatReady(); },
    lookupCountry: lookupCountry,
    pair: function () {
      if (!pc) { return Promise.resolve(null); }
      return pc.getStats().then(function (s) {
        var out = { local: null, remote: null, state: null };
        s.forEach(function (r) {
          if (r.type === "candidate-pair" && (r.state === "succeeded" || r.nominated)) {
            out.state = r.state;
            var l = s.get(r.localCandidateId), rem = s.get(r.remoteCandidateId);
            if (l) { out.local = l.candidateType + " " + (l.address || "") + ":" + l.port + " via " + (l.protocol || ""); }
            if (rem) { out.remote = rem.candidateType + " " + (rem.address || "") + ":" + rem.port + " via " + (rem.protocol || ""); }
          }
        });
        return out;
      });
    },
    stats: function () {
      if (!pc) { return Promise.resolve(null); }
      return pc.getStats().then(function (s) {
        var out = { connectionState: pc.connectionState, ice: pc.iceConnectionState, bytesSent: 0, bytesReceived: 0, audioLevel: null };
        s.forEach(function (r) {
          if (r.type === "outbound-rtp" && r.kind === "audio") { out.bytesSent += r.bytesSent || 0; }
          if (r.type === "inbound-rtp" && r.kind === "audio") { out.bytesReceived += r.bytesReceived || 0; }
          if (r.type === "media-source" && r.kind === "audio") { out.audioLevel = r.audioLevel; }
        });
        return out;
      });
    }
  };
})();
