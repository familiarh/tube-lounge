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
  `INVIDIOUS_URL` in `docker-compose.yml`, or run your own Invidious instance.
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
docker build -t ghcr.io/TODO-your-github/tube-lounge:0.1.0 .
docker push ghcr.io/TODO-your-github/tube-lounge:0.1.0
```

umbrelOS pulls images from a registry, so the image has to be pushed somewhere
public such as GitHub Container Registry.

## Install on umbrelOS

1. Replace the `TODO-*` placeholders in `umbrel-app.yml` and `docker-compose.yml`.
2. Replace the `app_proxy` block with the exact block from the official
   [umbrel-apps](https://github.com/getumbrel/umbrel-apps) template for your
   umbrelOS version.
3. Either:
   - **Community store:** add a community app store that points at a repo
     containing this folder, then install "Tube Lounge" from the store; or
   - **Dev install (advanced):** copy this folder to your umbrel under
     `~/umbrel/app-stores/<store>/tube-lounge` (following the umbrel
     community-store layout) and install from the umbrel UI.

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
- `Dockerfile`, `docker-compose.yml`, `umbrel-app.yml`: packaging

## License

AGPL-3.0-or-later (see `package.json`). Add a `LICENSE` file before publishing.
