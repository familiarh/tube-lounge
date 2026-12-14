'use strict';

// Tube Lounge server: serves the web UI and a small JSON API.
// Browsing (search, trending) uses the YouTube Data API with an API key.
// The library (subscriptions, playlists, liked videos) uses Google sign-in.
// Playback uses YouTube's official embedded player. No dependencies.

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { createGoogle } = require('./google.js');
const { createYouTubeApi, isVideoId } = require('./youtube.js');
const { createSponsorBlock } = require('./sponsorblock.js');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'content-security-policy':
    "default-src 'self'; img-src 'self' https://i.ytimg.com https://yt3.ggpht.com data:; " +
    "style-src 'self'; script-src 'self'; connect-src 'self'; frame-src https://www.youtube-nocookie.com; " +
    "frame-ancestors 'none'",
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// A secret comes from NAME_FILE (a file, e.g. in a Docker volume) if set, otherwise from NAME.
// Keeping it in a file means it never has to be written into a compose file or a repo.
function readSecret(name, env = process.env) {
  const file = env[`${name}_FILE`];
  if (file) {
    try {
      return fs.readFileSync(file, 'utf8').trim();
    } catch {
      return '';
    }
  }
  return env[name] || '';
}

const google = createGoogle({
  clientId: readSecret('GOOGLE_CLIENT_ID'),
  clientSecret: readSecret('GOOGLE_CLIENT_SECRET'),
  storePath: process.env.GOOGLE_SESSIONS_FILE || '',
});

const sponsorBlock = createSponsorBlock({
  baseUrl: process.env.SPONSORBLOCK_URL || 'https://sponsor.ajay.app',
});

const youtube = createYouTubeApi({
  apiKey: readSecret('YOUTUBE_API_KEY'),
  region: process.env.YOUTUBE_REGION || 'US',
});

function sendJson(res, status, body, extraHeaders = {}) {
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...extraHeaders,
  });
  res.end(JSON.stringify(body));
}

async function handleApi(url, res) {
  const p = url.pathname;

  if (p === '/api/search') {
    const q = (url.searchParams.get('q') || '').trim();
    if (!q || q.length > 200) throw new HttpError(400, 'Query must be 1–200 characters');
    return sendJson(res, 200, await youtube.search(q));
  }

  if (p === '/api/trending') {
    return sendJson(res, 200, await youtube.trending());
  }

  const skip = p.match(/^\/api\/skip\/([^/]+)$/);
  if (skip) {
    const id = decodeURIComponent(skip[1]);
    if (!isVideoId(id)) throw new HttpError(400, 'Invalid video id');
    return sendJson(res, 200, await sponsorBlock.segments(id));
  }

  throw new HttpError(404, 'Not found');
}

async function serveStatic(pathname, res) {
  let rel;
  try {
    rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname.slice(1));
  } catch {
    throw new HttpError(400, 'Bad path');
  }
  const file = path.resolve(PUBLIC_DIR, rel);
  if (!file.startsWith(PUBLIC_DIR + path.sep)) throw new HttpError(404, 'Not found');

  let data;
  try {
    data = await fs.promises.readFile(file);
  } catch {
    throw new HttpError(404, 'Not found');
  }
  res.writeHead(200, {
    ...SECURITY_HEADERS,
    'content-type': MIME[path.extname(file)] || 'application/octet-stream',
    'cache-control': 'public, max-age=300',
  });
  res.end(data);
}

function createServer() {
  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      // Google sign-in has the only POST routes (device start, sign-out).
      if (url.pathname.startsWith('/api/google/')) {
        const r = await google.handle(req, url);
        return sendJson(res, r.status, r.body, r.headers || {});
      }
      if (req.method !== 'GET') {
        res.writeHead(405, { ...SECURITY_HEADERS, allow: 'GET', 'content-type': 'text/plain' });
        return res.end('Method not allowed');
      }
      if (url.pathname.startsWith('/api/')) return await handleApi(url, res);
      if (url.pathname === '/healthz') return sendJson(res, 200, { ok: true });
      return await serveStatic(url.pathname, res);
    } catch (err) {
      const known = err instanceof HttpError || err.expose === true;
      if (!known || err.status >= 500) console.error('request failed:', err.message);
      if (!res.headersSent) {
        sendJson(res, known ? err.status : 502, { error: known ? err.message : 'Upstream service unavailable' });
      }
    }
  });
}

module.exports = {
  createServer,
  readSecret,
  isVideoId,
};

if (require.main === module) {
  createServer().listen(PORT, '0.0.0.0', () => {
    console.log(`Tube Lounge listening on :${PORT}`);
  });
}
