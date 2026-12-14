'use strict';

// Tube Lounge server: serves the web UI and a small JSON API.
// The API proxies a configured Invidious instance (public JSON API) and the
// SponsorBlock API (hashed-prefix lookup, so the video ID is never sent in full).
// No dependencies: uses Node's built-in http, fetch and crypto.

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { createGoogle } = require('./google.js');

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

// Google sign-in is configured with your own Google Cloud OAuth client (TV / limited-input device type).
const google = createGoogle({
  clientId: readSecret('GOOGLE_CLIENT_ID'),
  clientSecret: readSecret('GOOGLE_CLIENT_SECRET'),
  storePath: process.env.GOOGLE_SESSIONS_FILE || '',
});

const PORT = Number(process.env.PORT) || 3000;
const INVIDIOUS_URL = normalizeBase(process.env.INVIDIOUS_URL || 'https://yewtu.be');
const SPONSORBLOCK_URL = normalizeBase(process.env.SPONSORBLOCK_URL || 'https://sponsor.ajay.app');
const PUBLIC_DIR = path.join(__dirname, 'public');
const FETCH_TIMEOUT_MS = 8000;
const SKIP_CATEGORIES = ['sponsor', 'selfpromo', 'interaction', 'intro', 'outro'];
const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const MAX_DESCRIPTION = 5000;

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
    "default-src 'self'; img-src 'self' https://i.ytimg.com https://yt3.ggpht.com data:; media-src https:; " +
    "style-src 'self'; script-src 'self'; connect-src 'self'; frame-src https://www.youtube-nocookie.com; " +
    "frame-ancestors 'none'",
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function normalizeBase(url) {
  return String(url).replace(/\/+$/, '');
}

function str(v) {
  return typeof v === 'string' ? v : '';
}

function isVideoId(id) {
  return typeof id === 'string' && VIDEO_ID_RE.test(id);
}

// SponsorBlock privacy lookup: only the first 4 hex chars of SHA-256(videoID) are sent.
function sponsorHashPrefix(videoId) {
  return crypto.createHash('sha256').update(videoId).digest('hex').slice(0, 4);
}

// entries: response of /api/skipSegments/{prefix}, i.e. [{ videoID, segments: [{ category, segment: [start, end] }] }]
function filterSegments(entries, videoId, categories = SKIP_CATEGORIES) {
  const entry = (Array.isArray(entries) ? entries : []).find((e) => e && e.videoID === videoId);
  if (!entry || !Array.isArray(entry.segments)) return [];
  return entry.segments
    .filter((s) => s && categories.includes(s.category) && Array.isArray(s.segment) && s.segment.length === 2)
    .map((s) => ({ category: s.category, start: Number(s.segment[0]), end: Number(s.segment[1]) }))
    .filter((s) => Number.isFinite(s.start) && Number.isFinite(s.end) && s.end > s.start)
    .sort((a, b) => a.start - b.start);
}

// Invidious may return relative URLs; make them absolute against the instance.
function absolutize(url, base) {
  if (typeof url !== 'string' || url === '') return '';
  if (/^https?:\/\//.test(url)) return url;
  if (url.startsWith('/')) return base + url;
  return '';
}

function toCard(item) {
  if (!item || item.type !== 'video' || !isVideoId(item.videoId)) return null;
  return {
    id: item.videoId,
    title: str(item.title),
    author: str(item.author),
    lengthSeconds: Number(item.lengthSeconds) || 0,
    thumbnail: `https://i.ytimg.com/vi/${item.videoId}/mqdefault.jpg`,
  };
}

// Keep only muxed video streams the browser can play; MP4 first, then highest resolution.
function pickStreams(formatStreams, base) {
  return (Array.isArray(formatStreams) ? formatStreams : [])
    .map((f) => ({
      url: absolutize(f && f.url, base),
      mime: str(f && f.type),
      height: parseInt(f && f.resolution, 10) || 0,
      quality: str(f && (f.qualityLabel || f.quality)),
    }))
    .filter((s) => s.url && s.mime.startsWith('video/'))
    .sort((a, b) => {
      const mp4 = Number(b.mime.startsWith('video/mp4')) - Number(a.mime.startsWith('video/mp4'));
      return mp4 || b.height - a.height;
    });
}

// Some instances return no muxed formatStreams (only adaptive, split audio/video).
// Fall back to Invidious' latest_version endpoint for muxed MP4 itags, best first.
const MUXED_FALLBACK = [
  { itag: 22, height: 720 },
  { itag: 18, height: 360 },
];

function fallbackStreams(id, base) {
  return MUXED_FALLBACK.map(({ itag, height }) => ({
    url: `${base}/latest_version?${new URLSearchParams({ id, itag: String(itag) })}`,
    mime: 'video/mp4',
    height,
    quality: `${height}p`,
  }));
}

// authed: the request needs the user's Invidious token; 401/403 then means "sign in again".
async function fetchJson(target, { token = null, authed = false } = {}) {
  const headers = { accept: 'application/json', 'user-agent': 'tube-lounge/0.1' };
  if (token) headers.authorization = `Bearer ${token}`;
  let r;
  try {
    r = await fetch(target, { headers, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  } catch {
    throw new HttpError(502, 'Upstream unreachable');
  }
  if (authed && (r.status === 401 || r.status === 403)) {
    throw new HttpError(401, 'Sign-in expired or invalid. Sign in again.');
  }
  if (r.status === 404) throw new HttpError(404, 'Not found');
  if (!r.ok) throw new HttpError(502, `Upstream returned ${r.status}`);
  try {
    return await r.json();
  } catch {
    throw new HttpError(502, 'Upstream returned invalid JSON');
  }
}

// Skipping is best-effort: any SponsorBlock failure just means no skips.
async function loadSegments(id) {
  try {
    const cats = encodeURIComponent(JSON.stringify(SKIP_CATEGORIES));
    const entries = await fetchJson(`${SPONSORBLOCK_URL}/api/skipSegments/${sponsorHashPrefix(id)}?categories=${cats}`);
    return filterSegments(entries, id);
  } catch {
    return [];
  }
}

function sendJson(res, status, body, extraHeaders = {}) {
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...extraHeaders,
  });
  res.end(JSON.stringify(body));
}

const UCID_RE = /^UC[A-Za-z0-9_-]{22}$/;
const PLAYLIST_ID_RE = /^[A-Za-z0-9_-]{2,64}$/;
const TOKEN_RE = /^[\x21-\x7e]{10,2000}$/; // printable ASCII, no spaces

function getToken(req) {
  const t = req.headers['x-invidious-token'];
  if (typeof t !== 'string' || !TOKEN_RE.test(t)) throw new HttpError(401, 'Sign in first.');
  return t;
}

function toChannel(item) {
  if (!item || !UCID_RE.test(item.authorId || '')) return null;
  const thumbs = Array.isArray(item.authorThumbnails) ? item.authorThumbnails : [];
  const last = thumbs[thumbs.length - 1];
  return {
    id: item.authorId,
    title: str(item.author),
    author: '',
    lengthSeconds: 0,
    thumbnail: absolutize(last && last.url, INVIDIOUS_URL),
  };
}

function toPlaylist(item) {
  if (!item || !PLAYLIST_ID_RE.test(item.playlistId || '')) return null;
  const count = Number(item.videoCount) || 0;
  return {
    id: item.playlistId,
    title: str(item.title),
    author: `${count} video${count === 1 ? '' : 's'}`,
    lengthSeconds: 0,
    thumbnail: '',
  };
}

function videoList(body) {
  const items = Array.isArray(body) ? body : body && Array.isArray(body.videos) ? body.videos : [];
  return items.map(toCard).filter(Boolean);
}

async function handleApi(req, url, res) {
  const p = url.pathname;

  if (p === '/api/config') {
    return sendJson(res, 200, { instance: INVIDIOUS_URL });
  }

  if (p === '/api/me/subscriptions') {
    const token = getToken(req);
    const items = await fetchJson(`${INVIDIOUS_URL}/api/v1/auth/subscriptions`, { token, authed: true });
    return sendJson(res, 200, (Array.isArray(items) ? items : []).map(toChannel).filter(Boolean));
  }

  if (p === '/api/me/history') {
    const token = getToken(req);
    const items = await fetchJson(`${INVIDIOUS_URL}/api/v1/auth/history?page=1&max_results=100`, { token, authed: true });
    return sendJson(res, 200, videoList(items));
  }

  if (p === '/api/me/playlists') {
    const token = getToken(req);
    const items = await fetchJson(`${INVIDIOUS_URL}/api/v1/auth/playlists`, { token, authed: true });
    return sendJson(res, 200, (Array.isArray(items) ? items : []).map(toPlaylist).filter(Boolean));
  }

  const ch = p.match(/^\/api\/channel\/([^/]+)\/videos$/);
  if (ch) {
    if (!UCID_RE.test(ch[1])) throw new HttpError(400, 'Invalid channel id');
    const body = await fetchJson(`${INVIDIOUS_URL}/api/v1/channels/${ch[1]}/videos`);
    return sendJson(res, 200, videoList(body));
  }

  const pl = p.match(/^\/api\/playlist\/([^/]+)$/);
  if (pl) {
    if (!PLAYLIST_ID_RE.test(pl[1])) throw new HttpError(400, 'Invalid playlist id');
    const body = await fetchJson(`${INVIDIOUS_URL}/api/v1/playlists/${pl[1]}`);
    return sendJson(res, 200, videoList(body));
  }

  if (p === '/api/search') {
    const q = (url.searchParams.get('q') || '').trim();
    if (!q || q.length > 200) throw new HttpError(400, 'Query must be 1–200 characters');
    const items = await fetchJson(`${INVIDIOUS_URL}/api/v1/search?${new URLSearchParams({ q, type: 'video' })}`);
    return sendJson(res, 200, (Array.isArray(items) ? items : []).map(toCard).filter(Boolean));
  }

  if (p === '/api/trending') {
    const items = await fetchJson(`${INVIDIOUS_URL}/api/v1/trending`);
    return sendJson(res, 200, (Array.isArray(items) ? items : []).map(toCard).filter(Boolean));
  }

  const m = p.match(/^\/api\/(video|skip)\/([^/]+)$/);
  if (!m) throw new HttpError(404, 'Not found');
  const id = m[2];
  if (!isVideoId(id)) throw new HttpError(400, 'Invalid video id');

  if (m[1] === 'video') {
    const v = await fetchJson(`${INVIDIOUS_URL}/api/v1/videos/${id}`);
    return sendJson(res, 200, {
      id,
      title: str(v.title),
      author: str(v.author),
      description: str(v.description).slice(0, MAX_DESCRIPTION),
      lengthSeconds: Number(v.lengthSeconds) || 0,
      streams: pickStreams(v.formatStreams, INVIDIOUS_URL).concat(fallbackStreams(id, INVIDIOUS_URL)),
    });
  }

  return sendJson(res, 200, { segments: await loadSegments(id) });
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
      if (url.pathname.startsWith('/api/')) return await handleApi(req, url, res);
      if (url.pathname === '/healthz') return sendJson(res, 200, { ok: true });
      return await serveStatic(url.pathname, res);
    } catch (err) {
      const known = err instanceof HttpError || err.expose === true;
      if (!known || err.status >= 500) console.error('request failed:', err.message);
      // Do not echo or log tokens: only the generic message above is sent.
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
  sponsorHashPrefix,
  filterSegments,
  absolutize,
  toCard,
  pickStreams,
  fallbackStreams,
  toChannel,
  toPlaylist,
  SKIP_CATEGORIES,
};

if (require.main === module) {
  createServer().listen(PORT, '0.0.0.0', () => {
    console.log(`Tube Lounge listening on :${PORT} (Invidious: ${INVIDIOUS_URL})`);
  });
}
