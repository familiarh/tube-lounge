'use strict';

// Google sign-in for Tube Lounge, using Google's device flow (for TVs and limited-input devices).
// The user enters a short code at google.com/device; this server then polls Google for the result.
// Uses the YouTube Data API read-only scope: subscriptions, playlists and channel uploads.
// Watch history is not available through Google's official API, so it is not offered here.

const crypto = require('node:crypto');
const fs = require('node:fs');

const DEVICE_URL = 'https://oauth2.googleapis.com/device/code';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
const API = 'https://www.googleapis.com/youtube/v3';
const SCOPE = 'https://www.googleapis.com/auth/youtube.readonly';
const COOKIE = 'tl_session';
const SESSION_MS = 30 * 24 * 3600 * 1000;
const TIMEOUT_MS = 10000;
const CHANNEL_ID_RE = /^UC[A-Za-z0-9_-]{22}$/;
const PLAYLIST_ID_RE = /^[A-Za-z0-9_-]{2,64}$/;
const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;

class GoogleError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
    this.expose = true; // the server sends this message to the browser
  }
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

function httpsUrl(v, fallback) {
  return typeof v === 'string' && /^https:\/\//.test(v) ? v : fallback;
}

function thumb(snippet, size) {
  const t = snippet && snippet.thumbnails && snippet.thumbnails[size];
  return httpsUrl(t && t.url, '');
}

// subscriptions item -> channel card
function toChannel(item) {
  const s = item && item.snippet;
  const channelId = s && s.resourceId && s.resourceId.channelId;
  if (!CHANNEL_ID_RE.test(channelId || '')) return null;
  return {
    id: channelId,
    title: String((s && s.title) || ''),
    author: '',
    lengthSeconds: 0,
    thumbnail: thumb(s, 'default'),
  };
}

// playlists item -> playlist card
function toPlaylist(item) {
  const count = Number(item && item.contentDetails && item.contentDetails.itemCount) || 0;
  if (!PLAYLIST_ID_RE.test((item && item.id) || '')) return null;
  return {
    id: item.id,
    title: String((item.snippet && item.snippet.title) || ''),
    author: `${count} video${count === 1 ? '' : 's'}`,
    lengthSeconds: 0,
    thumbnail: '',
  };
}

// playlistItems item -> video card
function toVideo(item) {
  const s = item && item.snippet;
  const videoId = s && s.resourceId && s.resourceId.videoId;
  if (!VIDEO_ID_RE.test(videoId || '')) return null;
  return {
    id: videoId,
    title: String(s.title || ''),
    author: String(s.videoOwnerChannelTitle || s.channelTitle || ''),
    lengthSeconds: 0,
    thumbnail: thumb(s, 'medium'),
  };
}

function createGoogle(opts = {}) {
  const storePath = opts.storePath || '';
  const clientId = opts.clientId || '';
  const clientSecret = opts.clientSecret || '';
  const doFetch = opts.fetch || fetch;
  const clock = opts.now || Date.now;
  const configured = Boolean(clientId && clientSecret);
  const pending = new Map(); // pollId -> { deviceCode, expiresAt, interval }
  const sessions = new Map(); // sessionId -> { access, refresh, expiresAt }

  // Sessions are saved to a file (when storePath is set) so a restart does not sign the user out.
  // The file holds refresh tokens, so it is written with owner-only permissions.
  function loadSessions() {
    if (!storePath) return;
    try {
      const data = JSON.parse(fs.readFileSync(storePath, 'utf8'));
      for (const [sid, s] of Object.entries(data)) {
        if (s && s.expiresAt >= clock()) sessions.set(sid, s);
      }
    } catch {
      // No saved sessions yet (or unreadable): start empty.
    }
  }

  function saveSessions() {
    if (!storePath) return;
    try {
      const tmp = `${storePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(sessions)), { mode: 0o600 });
      fs.renameSync(tmp, storePath);
    } catch (err) {
      // Log the reason only; the file content is never logged.
      console.error(`Could not save Google sessions: ${err.code || err.message}`);
    }
  }

  loadSessions();

  async function postForm(url, params) {
    let r;
    try {
      r = await doFetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        body: new URLSearchParams(params),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new GoogleError(502, 'Google is unreachable');
    }
    const body = await r.json().catch(() => ({}));
    return { status: r.status, body };
  }

  async function getYouTube(access, path, params) {
    let r;
    try {
      r = await doFetch(`${API}/${path}?${new URLSearchParams(params)}`, {
        headers: { authorization: `Bearer ${access}`, accept: 'application/json' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new GoogleError(502, 'Google is unreachable');
    }
    if (r.status === 401) return { unauthorized: true };
    if (!r.ok) {
      // Google's error reason (e.g. accessNotConfigured, quotaExceeded, insufficientPermissions) says what to fix.
      const body = await r.json().catch(() => ({}));
      const reason = (body.error && body.error.errors && body.error.errors[0] && body.error.errors[0].reason) || '';
      console.error(`YouTube API ${path} failed: HTTP ${r.status} ${reason}`.trim());
      throw new GoogleError(502, `YouTube returned ${r.status}${reason ? ` (${reason})` : ''}`);
    }
    return { body: await r.json().catch(() => ({})) };
  }

  function requireConfigured() {
    if (!configured) throw new GoogleError(503, 'Google sign-in is not set up on this server.');
  }

  function requireHeader(req) {
    // Custom header forces a CORS preflight, so other websites cannot make these POSTs.
    if (req.headers['x-requested-with'] !== 'tube-lounge') throw new GoogleError(403, 'Bad request');
  }

  function sessionFrom(req) {
    const sid = parseCookies(req.headers.cookie)[COOKIE];
    const s = sid && sessions.get(sid);
    if (!s || s.expiresAt < clock()) {
      if (sid && sessions.delete(sid)) saveSessions();
      throw new GoogleError(401, 'Sign in with Google first.');
    }
    return { sid, s };
  }

  async function refresh(s) {
    const { status, body } = await postForm(TOKEN_URL, {
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: s.refresh,
      grant_type: 'refresh_token',
    });
    if (status !== 200 || !body.access_token) throw new GoogleError(401, 'Sign in with Google again.');
    s.access = body.access_token;
    saveSessions();
  }

  // Calls the YouTube API; on a 401 refreshes the access token once and retries.
  async function callYouTube(sid, s, path, params) {
    let res = await getYouTube(s.access, path, params);
    if (res.unauthorized) {
      await refresh(s);
      res = await getYouTube(s.access, path, params);
      if (res.unauthorized) {
        sessions.delete(sid);
        saveSessions();
        throw new GoogleError(401, 'Sign in with Google again.');
      }
    }
    return res.body;
  }

  function cookieHeader(value, maxAge) {
    return `${COOKIE}=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}`;
  }

  function ok(body, extra) {
    return { status: 200, body, ...(extra || {}) };
  }

  async function playlistItems(req, id) {
    requireConfigured();
    const { sid, s } = sessionFrom(req);
    const body = await callYouTube(sid, s, 'playlistItems', { part: 'snippet', playlistId: id, maxResults: '50' });
    return ok((body.items || []).map(toVideo).filter(Boolean));
  }

  // Returns a { status, body, headers? } response, or null if the path is not a Google route.
  async function handle(req, url) {
    const p = url.pathname;
    if (!p.startsWith('/api/google/')) return null;

    if (p === '/api/google/status' && req.method === 'GET') {
      let signedIn = false;
      if (configured) {
        const sid = parseCookies(req.headers.cookie)[COOKIE];
        const s = sid && sessions.get(sid);
        signedIn = Boolean(s && s.expiresAt >= clock());
      }
      return ok({ configured, signedIn });
    }

    if (p === '/api/google/device' && req.method === 'POST') {
      requireConfigured();
      requireHeader(req);
      const { status, body } = await postForm(DEVICE_URL, { client_id: clientId, scope: SCOPE });
      if (status !== 200 || !body.device_code) {
        // Log only Google's error code (e.g. invalid_client), never the credentials.
        console.error(`Google device/code failed: HTTP ${status} ${body.error || ''}`.trim());
        throw new GoogleError(502, 'Could not start Google sign-in.');
      }
      const pollId = crypto.randomBytes(16).toString('hex');
      const interval = Number(body.interval) || 5;
      pending.set(pollId, {
        deviceCode: body.device_code,
        expiresAt: clock() + (Number(body.expires_in) || 1800) * 1000,
        interval,
      });
      return ok({
        pollId,
        userCode: String(body.user_code || ''),
        verificationUrl: httpsUrl(body.verification_url, 'https://www.google.com/device'),
        interval,
        expiresIn: Number(body.expires_in) || 1800,
      });
    }

    if (p === '/api/google/poll' && req.method === 'GET') {
      requireConfigured();
      const id = url.searchParams.get('id') || '';
      const entry = pending.get(id);
      if (!entry || entry.expiresAt < clock()) {
        pending.delete(id);
        return ok({ status: 'expired' });
      }
      const { status, body } = await postForm(TOKEN_URL, {
        client_id: clientId,
        client_secret: clientSecret,
        device_code: entry.deviceCode,
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      });
      if (status === 200 && body.access_token) {
        pending.delete(id);
        const sid = crypto.randomBytes(32).toString('hex');
        sessions.set(sid, {
          access: body.access_token,
          refresh: body.refresh_token,
          expiresAt: clock() + SESSION_MS,
        });
        saveSessions();
        return ok({ status: 'done' }, { headers: { 'set-cookie': cookieHeader(sid, SESSION_MS / 1000) } });
      }
      switch (body.error) {
        case 'authorization_pending':
          return ok({ status: 'pending', interval: entry.interval });
        case 'slow_down':
          entry.interval += 5;
          return ok({ status: 'pending', interval: entry.interval });
        case 'access_denied':
          pending.delete(id);
          return ok({ status: 'denied' });
        case 'expired_token':
          pending.delete(id);
          return ok({ status: 'expired' });
        default:
          throw new GoogleError(502, 'Google sign-in failed.');
      }
    }

    if (p === '/api/google/signout' && req.method === 'POST') {
      requireHeader(req);
      const sid = parseCookies(req.headers.cookie)[COOKIE];
      const s = sid && sessions.get(sid);
      if (s) {
        sessions.delete(sid);
        saveSessions();
        // Best effort: tell Google to revoke the token. Failure does not block sign-out.
        try {
          await doFetch(`${REVOKE_URL}?token=${encodeURIComponent(s.refresh || s.access)}`, {
            method: 'POST',
            headers: { 'content-type': 'application/x-www-form-urlencoded' },
            signal: AbortSignal.timeout(TIMEOUT_MS),
          });
        } catch {
          // ignored
        }
      }
      return ok({ ok: true }, { headers: { 'set-cookie': cookieHeader('', 0) } });
    }

    if (req.method !== 'GET') throw new GoogleError(405, 'Method not allowed');

    if (p === '/api/google/subscriptions') {
      requireConfigured();
      const { sid, s } = sessionFrom(req);
      const body = await callYouTube(sid, s, 'subscriptions', { part: 'snippet', mine: 'true', maxResults: '50' });
      return ok((body.items || []).map(toChannel).filter(Boolean));
    }

    if (p === '/api/google/playlists') {
      requireConfigured();
      const { sid, s } = sessionFrom(req);
      const body = await callYouTube(sid, s, 'playlists', {
        part: 'snippet,contentDetails',
        mine: 'true',
        maxResults: '50',
      });
      return ok((body.items || []).map(toPlaylist).filter(Boolean));
    }

    if (p === '/api/google/liked') {
      requireConfigured();
      const { sid, s } = sessionFrom(req);
      // The channel's "likes" playlist holds the videos you liked (SmartTube's favourites).
      const ch = await callYouTube(sid, s, 'channels', { part: 'contentDetails', mine: 'true' });
      const rel = ch.items && ch.items[0] && ch.items[0].contentDetails && ch.items[0].contentDetails.relatedPlaylists;
      const likes = rel && rel.likes;
      if (!PLAYLIST_ID_RE.test(likes || '')) throw new GoogleError(404, 'Liked videos are not available for this account.');
      return playlistItems(req, likes);
    }

    const ch = p.match(/^\/api\/google\/channel\/([^/]+)\/videos$/);
    if (ch) {
      if (!CHANNEL_ID_RE.test(ch[1])) throw new GoogleError(400, 'Invalid channel id');
      // A channel's uploads playlist id is its channel id with "UC" replaced by "UU".
      // This costs 1 quota unit, where a channel search would cost 100.
      return playlistItems(req, 'UU' + ch[1].slice(2));
    }

    const pl = p.match(/^\/api\/google\/playlist\/([^/]+)$/);
    if (pl) {
      if (!PLAYLIST_ID_RE.test(pl[1])) throw new GoogleError(400, 'Invalid playlist id');
      return playlistItems(req, pl[1]);
    }

    throw new GoogleError(404, 'Not found');
  }

  return { handle, configured, _sessions: sessions, _pending: pending };
}

module.exports = {
  createGoogle,
  GoogleError,
  parseCookies,
  toChannel,
  toPlaylist,
  toVideo,
  COOKIE,
  SCOPE,
};
