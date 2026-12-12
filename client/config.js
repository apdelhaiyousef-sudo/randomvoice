/* Random Voice client configuration.
 *
 * transport: "mqtt"  -> no account, no server of your own. Uses the public MQTT
 *                       lobby. Anyone can read the signalling messages on a
 *                       public broker; the audio itself is encrypted end to end
 *                       by WebRTC (DTLS-SRTP) and never passes through it.
 *            "ws"    -> your own signalling server (the Cloudflare Worker in
 *                       server-worker/). Country comes from the server, which
 *                       reads it from the connection itself.
 */
window.RANDCALL_CONFIG = {
  transport: "mqtt",
  serverUrl: "",
  mqttUrl: "wss://broker.emqx.io:8084/mqtt",
  mqttFallbackUrl: "wss://broker.hivemq.com:8884/mqtt",
  lobbyTopic: "randcall/v1/lobby",
  topicPrefix: "randcall/v1",
  /* Where the peer's address is turned into a country. Tried in order; each
   * entry is a URL template and the field that holds the ISO country code. */
  geoLookup: [
    { url: "https://ipapi.co/{ip}/json/", field: "country_code" },
    { url: "https://freeipapi.com/api/json/{ip}", field: "countryCode" },
    { url: "https://ipinfo.io/{ip}/json", field: "country" }
  ],
  /* Empty string means "normal": direct if possible, relay when needed.
   * "relay" forces every call through the TURN servers, which is how a relayed
   * call is tested. */
  iceTransportPolicy: "",
  iceServers: [
    { urls: ["stun:stun.l.google.com:19302", "stun:stun.cloudflare.com:3478"] }
  ]
};
