'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createSponsorBlock, sponsorHashPrefix, filterSegments } = require('../sponsorblock.js');

test('sponsorHashPrefix is the first 4 hex chars of SHA-256(video id)', () => {
  const expected = crypto.createHash('sha256').update('dQw4w9WgXcQ').digest('hex').slice(0, 4);
  assert.equal(sponsorHashPrefix('dQw4w9WgXcQ'), expected);
  assert.equal(sponsorHashPrefix('dQw4w9WgXcQ').length, 4);
});

test('filterSegments keeps only skip actions for the requested video, sorted', () => {
  const entries = [
    { videoID: 'other0000AA', segments: [{ segment: [1, 2], category: 'sponsor', actionType: 'skip' }] },
    {
      videoID: 'dQw4w9WgXcQ',
      segments: [
        { segment: [50, 60], category: 'sponsor', actionType: 'skip' },
        { segment: [5, 9], category: 'intro', actionType: 'skip' },
        { segment: [70, 80], category: 'music_offtopic', actionType: 'mute' },
        { segment: [30, 30], category: 'sponsor', actionType: 'skip' },
        { segment: ['x', 4], category: 'sponsor', actionType: 'skip' },
      ],
    },
  ];
  assert.deepEqual(filterSegments(entries, 'dQw4w9WgXcQ'), [
    { category: 'intro', start: 5, end: 9 },
    { category: 'sponsor', start: 50, end: 60 },
  ]);
  assert.deepEqual(filterSegments(null, 'dQw4w9WgXcQ'), []);
});

test('segments() queries only the hash prefix and returns [] when SponsorBlock fails', async () => {
  const seen = [];
  const ok = createSponsorBlock({
    baseUrl: 'https://sb.example/',
    fetch: async (url) => {
      seen.push(String(url));
      return new Response(JSON.stringify([{ videoID: 'dQw4w9WgXcQ', segments: [{ segment: [1, 3], category: 'sponsor', actionType: 'skip' }] }]), { status: 200 });
    },
  });
  const segs = await ok.segments('dQw4w9WgXcQ');
  assert.deepEqual(segs, [{ category: 'sponsor', start: 1, end: 3 }]);
  assert.match(seen[0], new RegExp(`^https://sb\.example/api/skipSegments/${sponsorHashPrefix('dQw4w9WgXcQ')}\?`));
  assert.ok(!seen[0].includes('dQw4w9WgXcQ'), 'full video id must not be sent');

  const down = createSponsorBlock({ fetch: async () => new Response('', { status: 500 }) });
  assert.deepEqual(await down.segments('dQw4w9WgXcQ'), []);
});
