# Tube Lounge

A TV-friendly web client for browsing and watching videos, packaged as an
umbrelOS app. Arrow keys / TV remote to navigate, Esc or Back to leave the
player. Sponsor segments are skipped automatically using
[SponsorBlock](https://sponsor.ajay.app).

It is a new, independent project. It is **not** SmartTube, and it does not
reuse SmartTube's code.

## How it works

```
browser ──> app_proxy (umbrel) ──> tube-lounge server (Node, no dependencies)
                                       ├── Invidious instance  (search, trending, video streams)
                                       └── SponsorBlock API    (hashed-prefix lookup only)
```

- The server never accepts a user-supplied upstream URL, so it cannot be used
  as an open proxy.
- SponsorBlock only receives the first 4 hex characters of SHA-256(video ID).
- Video bytes stream from the Invidious instance directly to your browser.

## Important: terms and availability

- Video data comes from YouTube via a third-party Invidious instance. That
  instance's operator and YouTube's terms apply. Use this for personal,
  self-hosted viewing only.
- Public Invidious instances come and go. If playback or search fails, change
  `INVIDIOUS_URL` in the store repo's `docker-compose.yml`, or run your own Invidious instance.
- Nothing here has been tested against live YouTube or a live Invidious
  instance. See "Verification status" below.

## Run locally (no Docker)

Requires Node 18.17 or newer. No npm install is needed (zero dependencies).

```bash
npm test                                   # unit + HTTP tests
INVIDIOUS_URL=https://yewtu.be npm start   # then open http://localhost:3000
```

## Build the container

```bash
docker build -t ghcr.io/familiarh/tube-lounge:0.1.0 .
docker push ghcr.io/familiarh/tube-lounge:0.1.0
```

umbrelOS pulls images from a registry, so the image has to be pushed somewhere
public such as GitHub Container Registry.

## Install on umbrelOS

The umbrelOS manifest and compose file live in the separate store repo, not here
(umbrelOS needs a store repo with the app inside a folder named after its ID).
Install from that store: add its GitHub URL in umbrelOS under App Store → ⋯ →
Community App Stores, then install "Tube Lounge".

## Verification status

| Check | Result |
|---|---|
| Unit tests (`npm test`, 7 tests) | Passing locally on Node 22 |
| Syntax check of server and client JS | Passing |
| Container build | **Not run** (no Docker on the machine used to write this) |
| umbrelOS install and `app_proxy` wiring | **Not run**; placeholder image name and proxy block must be filled in |
| Live playback through a real Invidious instance | **Not run** |
| UI in a browser / TV remote | **Not run** |

## Project layout

- `server.js`: HTTP server, API proxy, SponsorBlock logic, static files
- `public/`: single-page UI (`index.html`, `app.js`, `style.css`)
- `test/server.test.js`: tests
- `Dockerfile`: container image
- `.github/workflows/publish.yml`: builds and publishes the image on push to `main`

## License

AGPL-3.0-or-later (see `package.json`). Add a `LICENSE` file before publishing.

## Google sign-in (subscriptions and playlists)

Google sign-in uses Google's device flow: the app shows a code, and you enter it at google.com/device. It needs your own Google Cloud OAuth client:

1. In Google Cloud Console, create a project, enable the YouTube Data API v3, and create an OAuth client of type **TVs and Limited Input devices**.
2. Set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` as environment variables for the server.

Without these, Google sign-in shows "not set up" and everything else still works. Sessions are kept in memory, so restarting the server signs you out of Google. Google's API does not expose watch history, so history still needs an Invidious token.

If Invidious cannot provide a stream, videos play in YouTube's official embedded player instead.
