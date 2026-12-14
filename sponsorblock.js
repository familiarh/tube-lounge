'use strict';

// SponsorBlock segments for a video. Only the first 4 hex characters of SHA-256(video ID)
// are sent, so SponsorBlock never sees the full video ID in this lookup.

const crypto = require('node:crypto');

const CATEGORIES = ['sponsor', 'selfpromo', 'interaction', 'intro', 'outro'];
const TIMEOUT_MS = 5000;

function sponsorHashPrefix(videoId) {
  return crypto.createHash('sha256').update(videoId).digest('hex').slice(0, 4);
}

// Keeps only skip segments for the requested video, with sane times.
function filterSegments(entries, videoId) {
  const entry = (Array.isArray(entries) ? entries : []).find((e) => e && e.videoID === videoId);
  if (!entry || !Array.isArray(entry.segments)) return [];
  return entry.segments
    .filter((s) => s && s.actionType === 'skip' && Array.isArray(s.segment) && s.segment.length === 2)
    .map((s) => ({ category: String(s.category || ''), start: Number(s.segment[0]), end: Number(s.segment[1]) }))
    .filter((s) => Number.isFinite(s.start) && Number.isFinite(s.end) && s.end > s.start)
    .sort((a, b) => a.start - b.start);
}

function createSponsorBlock(opts = {}) {
  const baseUrl = (opts.baseUrl || 'https://sponsor.ajay.app').replace(/\/+$/, '');
  const doFetch = opts.fetch || fetch;

  // Returns [] when SponsorBlock is unreachable: skipping is optional, playback must not fail.
  async function segments(videoId) {
    const prefix = sponsorHashPrefix(videoId);
    const url = `${baseUrl}/api/skipSegments/${prefix}?categories=${encodeURIComponent(JSON.stringify(CATEGORIES))}`;
    try {
      const r = await doFetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!r.ok) return [];
      return filterSegments(await r.json(), videoId);
    } catch {
      return [];
    }
  }

  return { segments };
}

module.exports = { createSponsorBlock, sponsorHashPrefix, filterSegments, CATEGORIES };
