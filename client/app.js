/* Random Voice: one button to be matched with a stranger, one to hang up.
 * Everything spoken to the user goes through the live region in index.html. */
(function () {
  "use strict";

  var cfg = window.RANDCALL_CONFIG;
  var statusEl = document.getElementById("status");
  var countryEl = document.getElementById("country");
  var callBtn = document.getElementById("call");
  var hangBtn = document.getElementById("hang");
  var audioEl = document.getElementById("remoteAudio");

  var pc = null;
  var localStream = null;
  var transport = null;
  var state = "idle"; /* idle | starting | searching | connecting | connected */
  var peerCountry = "";
  var connectTimer = null;
  var countryAsked = false;
  var countryOutcome = "pending"; /* pending | unknown | a country name */

  function setStatus(text) { statusEl.textContent = text; }
  function setCountry(text) { countryEl.textContent = "Country: " + text; }
  function setUi() {
    callBtn.disabled = state !== "idle";
    hangBtn.disabled = state === "idle";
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

  function setPeerCountry(code) {
    if (!code) { return; }
    var name = countryName(code);
    if (!name || name === peerCountry) { return; }
    peerCountry = name;
    countryOutcome = name;
    setCountry(name);
    if (state === "connected") {
      setStatus("Connected. The other person is in " + name + ".");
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
      if (code) { setPeerCountry(code); return; }
      countryOutcome = "unknown";
      if (state === "connected") {
        setCountry("unknown");
        setStatus("Connected. The other person's country could not be worked out from the connection.");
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
    peerCountry = "";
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
    state = "connected";
    setUi();
    if (peerCountry) {
      setStatus("Connected. The other person is in " + peerCountry + ".");
    } else if (countryOutcome === "unknown") {
      setCountry("unknown");
      setStatus("Connected. The other person's country could not be worked out from the connection.");
    } else {
      setStatus("Connected. Working out the other person's country.");
      resolveCountry(null);
    }
  }

  function onPeerLeft(reason) {
    hangUp("Call ended: " + (reason || "the other person left") + ".");
  }

  function onSignal(m) {
    if (!pc) { return; }
    if (m.t === "offer") {
      pc.setRemoteDescription(new RTCSessionDescription(m.sdp)).then(function () {
        resolveCountry(m.sdp);
        return pc.createAnswer();
      }).then(function (answer) {
        return pc.setLocalDescription(answer);
      }).then(function () {
        transport.send({ t: "answer", sdp: pc.localDescription });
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

  function onMatched(info) {
    if (state !== "searching") { return; }
    state = "connecting";
    setUi();
    if (info && info.country) { setPeerCountry(info.country); }
    else { setCountry("working it out"); }
    setStatus("Matched. Connecting the call.");

    pc = new RTCPeerConnection({ iceServers: cfg.iceServers, iceTransportPolicy: cfg.iceTransportPolicy || "all" });
    localStream.getTracks().forEach(function (t) { pc.addTrack(t, localStream); });
    pc.onicecandidate = function (e) { if (e.candidate) { transport.send({ t: "ice", candidate: e.candidate }); } };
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
      pc.createOffer().then(function (offer) {
        return pc.setLocalDescription(offer);
      }).then(function () {
        transport.send({ t: "offer", sdp: pc.localDescription });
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

    setStatus("Getting the microphone.");
    navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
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

  callBtn.addEventListener("click", startCall);
  hangBtn.addEventListener("click", function () { hangUp(); });
  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && state !== "idle") { e.preventDefault(); hangUp(); }
  });
  window.addEventListener("pagehide", function () { if (state !== "idle") { teardown(); } });

  setUi();
  setCountry("not connected");

  /* Debug hook used by the build's own end-to-end test. Harmless in normal use. */
  window.__randcall = {
    state: function () { return state; },
    country: function () { return peerCountry; },
    status: function () { return statusEl.textContent; },
    countryLine: function () { return countryEl.textContent; },
    peerIpFromSdp: peerAddressFromSdp,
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
