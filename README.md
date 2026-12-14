# Tube Lounge

A TV-friendly web client for browsing and watching YouTube, packaged as an
umbrelOS app. Arrow keys or a TV remote navigate; Esc or Back leaves the player.

It is a new, independent project. It is **not** SmartTube, and it does not
reuse SmartTube's code.

## How it works

```
browser ──> app_proxy (umbrel) ──> tube-lounge server (Node, no dependencies)
                                       ├── YouTube Data API v3  (search, trending; API key)
                                       ├── SponsorBlock API     (4-character hash prefix only)
                                       └── YouTube Data API v3  (subscriptions, playlists, liked videos; Google sign-in)
```

- Playback uses YouTube's official embedded player (`youtube-nocookie.com`).
- The server never accepts a user-supplied upstream URL, so it cannot be used
  as an open proxy.
- Secrets are read from files (`NAME_FILE`) or environment variables (`NAME`).

## Terms

Tube Lounge uses the official YouTube Data API and the official embedded
player. Use of YouTube is governed by [YouTube's Terms of Service](https://www.youtube.com/t/terms).
Personal, self-hosted use only.

## Configuration

| Variable | Purpose |
|---|---|
| `YOUTUBE_API_KEY` (or `YOUTUBE_API_KEY_FILE`) | Search and trending. Create a key in Google Cloud Console with the YouTube Data API v3 enabled. |
| `YOUTUBE_REGION` | Two-letter region code for search and trending. Default `US`. |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` (or `_FILE` variants) | Google sign-in (subscriptions, playlists, liked videos). |
| `SPONSORBLOCK_URL` | SponsorBlock API base. Default `https://sponsor.ajay.app`. Sponsor segments are skipped in the player. |
| `GOOGLE_SESSIONS_FILE` | Where signed-in sessions are saved, so restarts keep you signed in. Keep it on a persistent volume. |

The YouTube Data API has a daily quota (10,000 units by default). A search costs
100 units, so heavy searching can use up the quota for the day.

## Run locally (no Docker)

Requires Node 18.17 or newer. No npm install is needed (zero dependencies).

```bash
npm test                                   # unit + HTTP tests
YOUTUBE_API_KEY=your-key npm start         # then open http://localhost:3000
```

## Build the container

```bash
docker build -t ghcr.io/familiarh/tube-lounge:0.1.0 .
docker push ghcr.io/familiarh/tube-lounge:0.1.0
```

The GitHub Actions workflow in `.github/workflows/publish.yml` builds and
publishes the image on each push to `main`.

## Install on umbrelOS

The umbrelOS manifest and compose file live in the separate store repo, not here.
Add the store's GitHub URL in umbrelOS under App Store → ⋯ → Community App Stores,
then install "Tube Lounge".

## Verification status

| Check | Result |
|---|---|
| Unit and HTTP tests (`npm test`, 17 tests) | Passing locally on Node 22 |
| Container build | Built by GitHub Actions on push |
| Browsing with a real YouTube API key | **Not run** |

## Project layout

- `server.js`: HTTP server, JSON API, static files
- `youtube.js`: search and trending through the YouTube Data API
- `google.js`: Google device sign-in and the library routes
- `sponsorblock.js`: SponsorBlock segment lookup (sends only a 4-character hash prefix)
- `public/`: single-page UI (`index.html`, `app.js`, `style.css`)
- `test/`: tests
- `Dockerfile`: container image
- `.github/workflows/publish.yml`: builds and publishes the image on push to `main`

## Privacy and terms

- [Privacy policy](PRIVACY.md)
- [Terms of service](TERMS.md)

## Credits

- Tube Lounge was inspired by [SmartTube](https://github.com/yuliskov/smarttube)
  by yuliskov (MIT licence). Tube Lounge does not include SmartTube's code.
- Video data and playback come from YouTube's official APIs and embedded
  player. Sponsor segments come from [SponsorBlock](https://sponsor.ajay.app).

## License

AGPL-3.0-or-later (see `package.json`). Add a `LICENSE` file before publishing.
