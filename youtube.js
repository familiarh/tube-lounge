'use strict';

// Browsing (search, trending) through the official YouTube Data API v3, using an API key.
// Quota: search costs 100 units per call, trending 1 unit. The default daily quota is 10,000 units.

const API = 'https://www.googleapis.com/youtube/v3';
const TIMEOUT_MS = 10000;
const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;

class YouTubeError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
    this.expose = true; // the server sends this message to the browser
  }
}

function isVideoId(id) {
  return typeof id === 'string' && VIDEO_ID_RE.test(id);
}

function str(v) {
  return typeof v === 'string' ? v : '';
}

function httpsUrl(v) {
  return typeof v === 'string' && /^https:\/\//.test(v) ? v : '';
}

// ISO 8601 duration (e.g. "PT4M13S") to seconds.
function parseDuration(iso) {
  const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(str(iso));
  if (!m) return 0;
  const n = (i) => (m[i] ? Number(m[i]) : 0);
  return n(1) * 86400 + n(2) * 3600 + n(3) * 60 + n(4);
}

function toCard(videoId, snippet, lengthSeconds) {
  const thumbs = (snippet && snippet.thumbnails) || {};
  const thumb = (thumbs.medium && thumbs.medium.url) || (thumbs.default && thumbs.default.url);
  return {
    id: videoId,
    title: str(snippet && snippet.title),
    author: str(snippet && snippet.channelTitle),
    lengthSeconds: lengthSeconds || 0,
    thumbnail: httpsUrl(thumb),
  };
}

function createYouTubeApi(opts = {}) {
  const apiKey = opts.apiKey || '';
  const region = /^[A-Z]{2}$/.test(opts.region || '') ? opts.region : 'US';
  const doFetch = opts.fetch || fetch;

  async function get(path, params) {
    if (!apiKey) throw new YouTubeError(503, 'YouTube browsing is not set up on this server.');
    let r;
    try {
      r = await doFetch(`${API}/${path}?${new URLSearchParams({ ...params, key: apiKey })}`, {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new YouTubeError(502, 'YouTube is unreachable');
    }
    if (!r.ok) {
      // Google's reason (e.g. quotaExceeded, keyInvalid, accessNotConfigured) says what to fix.
      const body = await r.json().catch(() => ({}));
      const reason = (body.error && body.error.errors && body.error.errors[0] && body.error.errors[0].reason) || '';
      console.error(`YouTube API ${path} failed: HTTP ${r.status} ${reason}`.trim());
      throw new YouTubeError(502, `YouTube returned ${r.status}${reason ? ` (${reason})` : ''}`);
    }
    return r.json().catch(() => ({}));
  }

  async function search(q) {
    const body = await get('search', { part: 'snippet', type: 'video', q, maxResults: '25', regionCode: region });
    return (body.items || [])
      .map((item) => {
        const id = item.id && item.id.videoId;
        return isVideoId(id) ? toCard(id, item.snippet, 0) : null;
      })
      .filter(Boolean);
  }

  async function trending() {
    const body = await get('videos', {
      part: 'snippet,contentDetails',
      chart: 'mostPopular',
      regionCode: region,
      maxResults: '25',
    });
    return (body.items || [])
      .map((item) => (isVideoId(item.id) ? toCard(item.id, item.snippet, parseDuration(item.contentDetails && item.contentDetails.duration)) : null))
      .filter(Boolean);
  }

  return { search, trending, configured: Boolean(apiKey) };
}

module.exports = { createYouTubeApi, isVideoId, parseDuration, toCard, YouTubeError };
