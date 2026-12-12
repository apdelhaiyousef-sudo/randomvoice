# Random Voice: plan, research and what is actually built

Press Call, get matched with a random stranger, talk, see which country they are
in. Windows and Android clients, free infrastructure, no bespoke media stack.

## The research: which free route can carry a live voice call today

A voice call needs three separate things, and they have three different free
stories: signalling (small messages to pair two people up), STUN (lets each side
discover its public address), and TURN (relays the audio when a direct path is
impossible). The first is cheap or free almost everywhere. The third is the part
that usually costs money, and it is the part that decides whether the app works
on a mobile network.

| Route | Real free limits (read from the vendor's own pages, 13 Dec 2026) | Verdict |
| --- | --- | --- |
| Cloudflare Workers + Durable Objects (https://developers.cloudflare.com/workers/platform/limits/, https://developers.cloudflare.com/durable-objects/platform/pricing/) | 100,000 requests/day, 10 ms CPU per request; Durable Objects on the free plan: 100,000 requests/day, 13,000 GB-s/day, 5M row reads and 100k row writes/day, SQLite backend only. WebSocket messages bill at 20:1. | Chosen for signalling and pairing. One call is about 8 requests, so roughly 10,000 calls a day inside the free allowance. |
| Cloudflare Realtime TURN (https://developers.cloudflare.com/realtime/turn/faq/, https://developers.cloudflare.com/realtime/sfu/pricing/) | $0.05/GB, first 1,000 GB each month free (shared with their SFU). `stun.cloudflare.com` is free and unlimited. Self-serve needs a card on file. | Chosen for relay. 1 TB is about 35,000 hours of two-way relayed 32 kbps audio a month. |
| Metered Open Relay (https://www.metered.ca/tools/openrelay/) | 20 GB/month free TURN, needs a free account and API key. Paid: $99/month for 150 GB. | The alternative if you do not want a card with Cloudflare. |
| Supabase Realtime (https://supabase.com/pricing) | 200 concurrent connections, 2M messages/month, 2 projects, project pauses after a week of inactivity. | Good signalling, no media. Would still need TURN. |
| Firebase Realtime Database, Spark (https://firebase.google.com/docs/database/usage/limits) | 100 simultaneous connections, hard cap on the free plan. | Too small for a public lobby. |
| Public MQTT brokers (broker.emqx.io:8084, broker.hivemq.com:8884, https://www.emqx.com/en/mqtt/public-mqtt5-broker) | Free, no account, no SLA. Their own pages warn that every message is readable by other users. | No server-side view of a client's address, so no country from the connection at the server. Used here only as the zero-setup path. |

What happens when a free quota runs out, concretely:

- **Workers / Durable Objects free plan:** requests fail for the rest of the UTC
  day. Nothing is charged. The client shows "Problem: server error"; the fix is
  either waiting for 00:00 UTC or the paid plan ($5/month minimum).
- **Cloudflare TURN past 1 TB:** $0.05 per GB on the card on file. This is the
  only line item that can silently cost money; set a spending limit in the
  Cloudflare dashboard to cap it.
- **Supabase:** the project is paused and connections are refused.
- **Firebase Spark:** connections past 100 are refused outright.
- **Public MQTT:** no quota, but also no guarantees; a broker restart drops the
  lobby.

## What was built

```
client/            one page, the whole app: WebRTC audio, pairing, spoken status
server-worker/     Cloudflare Worker + one Durable Object: pairing and signalling
electron/          Windows shell (Chromium window, microphone auto-granted)
android/           Android shell (WebView over a loopback server, mic granted)
scripts/           build-windows.sh, and android/scripts_build.sh
```

Two transports, one interface, chosen in `client/config.js`:

- `transport: "ws"` with `serverUrl` set: your own Worker. The server pairs two
  waiting clients, then relays their session descriptions and ICE candidates. It
  reads each client's country from Cloudflare's own view of the connection
  (`request.cf.country`) and tells the other side. Nothing the client sends can
  change it.
- `transport: "mqtt"` (default): the public broker lobby, no account needed.
  Clients announce themselves on a shared topic, claim each other with a
  deterministic handshake, then exchange signalling on a room topic. The broker
  cannot see addresses, so the app takes the peer's public address out of the
  peer's own ICE candidate (`typ srflx`) and asks a geolocation service for the
  country. That address is the one the media path actually uses, not something
  the peer typed.

The screen is four things: a status line, a country line, Call, Hang up. The
status line is a live region (`role="status"`, `aria-live="polite"`,
`aria-atomic="true"`) so it is announced when it changes. Buttons are real
`<button>` elements with their text as the accessible name, Tab reaches them,
Enter and Space activate them, Escape hangs up. On Windows the shell forces the
Chromium accessibility tree on so NVDA sees it. On Android the page is served
from a loopback server inside the app so it is a secure context and the
microphone works, and the app grants the microphone to the page itself instead
of leaving a permission dialog in the way.

## Going live on the free tier (one step)

```
cd server-worker
npx wrangler login          # once, opens a browser
npx wrangler deploy
```

That prints a `https://random-voice.<your-subdomain>.workers.dev` address. Put
`wss://random-voice.<your-subdomain>.workers.dev/signal` into `serverUrl` in
`client/config.js`, set `transport: "ws"`, and rebuild both clients with
`scripts/build-windows.sh` and `android/scripts_build.sh`.

To turn on the relay (needed for mobile networks), create a TURN key in the
Cloudflare dashboard and add its credentials to `iceServers` in
`client/config.js`:

```
{ urls: "turn:turn.cloudflare.com:3478?transport=udp", username: "...", credential: "..." }
```

## Limits you should know before using this for real

- The public MQTT lobby is a shared public channel: pairing messages are visible
  to anyone who subscribes, and a stranger running a modified client could pair
  with you. The audio itself is encrypted end to end by WebRTC and never passes
  through the broker.
- The public-broker path has no relay. Two phones on mobile data behind CGNAT
  will often fail to connect, and the app will say so ("this network needs a
  relay server") rather than hang.
- The country comes from an IP geolocation service, so a VPN, or a carrier that
  routes abroad, shows the country of the address, not the person's passport.
- When the media path is relayed, the peer's own address is still in their
  session description, so the country still works; when it is not present at
  all, the app says "could not be worked out" instead of guessing.
- There is no moderation, no blocking, no reporting, no age gate, and no queue
  fairness. This is a foundation, not a product.
