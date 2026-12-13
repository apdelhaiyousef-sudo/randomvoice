# Random Voice (working title): status

Press Call, get matched with a random stranger, talk by voice, see which country
they are in. No account, no sign-up.

This file says what works today, what does not, and why. PLAN.md has the
research, the free-tier numbers and the deploy steps.

## What works today

- **Android client.** `dist/RandomVoice-1.0.apk`, signed, installs on Android 7
  and later. One screen: status line, country line, Call, Hang up.
- **Matching and a real call.** Two clients, over the public MQTT lobby, with no
  account anywhere: they pair, exchange WebRTC signalling, connect, and carry
  audio both ways. Proved several times tonight by running two real clients
  against each other and reading the audio byte counters out of the connection.
- **Country from the connection.** On the browser/Worker path the server reads
  the country from Cloudflare's own view of the socket. On the public-lobby path
  the app reads the peer's public address out of their own ICE candidate and
  looks the country up. A loopback address is refused rather than guessed.
- **Windows client.** `dist/RandomVoice-Windows-1.0.zip` (Electron, 145 MB) and
  `dist/parts/` (the same zip in 8 parts plus "Join and open Random Voice.bat").
  Its shell was run here: window builds, microphone is granted without any
  permission dialog, and two copies held a real call against each other.
- **A Cloudflare Worker** for anyone who does want an account: pairing plus
  server-observed country, free tier, one command to deploy.

## What does not work, and why

- **No free relay without an account or a card.** Tested: Open Relay's public
  TURN with its static credentials produced zero relay candidates (the
  allocation was refused), and a relay-forced call between two clients never
  connected. So on mobile data behind CGNAT a call can fail. The app says so
  out loud ("this network needs a relay server") instead of hanging. Options
  that would fix it all need a signup: Cloudflare TURN (1 TB/month free, card
  on file), Metered's 20 GB free tier (free account), or a self-hosted relay on
  a free VM (account, usually card for verification).
- **The Android app has never run on a phone or an emulator.** There is no
  Android runtime here. The APK builds, signs and passes inspection, and the
  loopback server that feeds its WebView was tested on a desktop JVM, but
  WebView microphone access and TalkBack behaviour are unverified on a device.
- **The Windows exe has never run on Windows.** It is packaged for win32 x64;
  the identical shell was run here under a virtual display, not the exe itself.
- **The Python client does not exist.** aiortc was installed and a Python peer
  was written and run twice against the browser client: it paired over the
  lobby and exchanged SDP, but never reached connected (aiortc stayed in "new",
  zero audio frames). That is the harness failing, not proof that aiortc cannot
  interoperate, and it is unproven either way.
- **Not built:** the wxPython shell, a Tauri shell, the newer control spec
  (spoken states, a two-job skip/end button, an online count available on
  demand, mute, and not re-pairing the same two people straight after a skip),
  and any GitHub publication.

## Layout

    client/          the shared page: index.html, style.css, config.js,
                     app.js, transports.js, vendor/mqtt.min.js
    server-worker/   Cloudflare Worker + Durable Object (src/index.js,
                     wrangler.toml)
    electron/        Windows shell (main.js, --self-test reports what it finds)
    android/         Android shell (src/, AndroidManifest.xml, scripts_build.sh)
    scripts/         build-windows.sh
    dist/            RandomVoice-1.0.apk, RandomVoice-Windows-1.0.zip,
                     parts/ (8 parts + joiner), PLAN.md, connected-screen.png
    PLAN.md          research, free-tier numbers, deploy steps, limits

## Build

    scripts/build-windows.sh        # electron/Random Voice-win32-x64 + zip
    android/scripts_build.sh        # android/build/RandomVoice.apk

Both copy the client in first, so `client/` is the only place the app is
written.

The APK is signed with a private key that is kept outside this repository
(`~/randvoice-keys/randomvoice.jks`, with its password in a separate file the
build reads). Neither is committed, and the password is not in the tree.

Builds up to 1.6 were signed with a key that was published by mistake and is
retired. Releases from 1.7 on use the new key, so Android will refuse them as
an update over an older build: uninstall the old app first, then install.
