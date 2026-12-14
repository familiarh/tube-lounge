'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const {
  createServer,
  isVideoId,
  sponsorHashPrefix,
  filterSegments,
  absolutize,
  toCard,
  pickStreams,
  fallbackStreams,
  toChannel,
  toPlaylist,
  readSecret,
} = require('../server.js');
const fsSync = require('node:fs');
const os = require('node:os');
const nodePath = require('node:path');

test('readSecret reads from NAME_FILE when set, else from NAME', () => {
  const dir = fsSync.mkdtempSync(nodePath.join(os.tmpdir(), 'tl-secret-'));
  const file = nodePath.join(dir, 'id');
  fsSync.writeFileSync(file, 'from-file\n');
  assert.equal(readSecret('GOOGLE_CLIENT_ID', { GOOGLE_CLIENT_ID_FILE: file, GOOGLE_CLIENT_ID: 'from-env' }), 'from-file');
  assert.equal(readSecret('GOOGLE_CLIENT_ID', { GOOGLE_CLIENT_ID: 'from-env' }), 'from-env');
  assert.equal(readSecret('GOOGLE_CLIENT_ID', { GOOGLE_CLIENT_ID_FILE: nodePath.join(dir, 'missing') }), '');
  assert.equal(readSecret('GOOGLE_CLIENT_ID', {}), '');
});

test('toChannel requires a valid UC channel id', () => {
  assert.equal(toChannel({ authorId: 'bad', author: 'X' }), null);
  const c = toChannel({
    authorId: 'UCSJ4gkVC6NrvII8umztf0Ow',
    author: 'Lofi Girl',
    authorThumbnails: [{ url: '/ggpht/a' }, { url: '/ggpht/b' }],
  });
  assert.equal(c.id, 'UCSJ4gkVC6NrvII8umztf0Ow');
  assert.equal(c.title, 'Lofi Girl');
});

test('toPlaylist maps id, title and video count', () => {
  assert.equal(toPlaylist({ playlistId: '../x', title: 'x' }), null);
  const p = toPlaylist({ playlistId: 'PL123abc', title: 'Watch later', videoCount: 1 });
  assert.equal(p.id, 'PL123abc');
  assert.equal(p.author, '1 video');
});

test('fallbackStreams builds muxed latest_version URLs, best first', () => {
  const s = fallbackStreams('dQw4w9WgXcQ', 'https://inv.example');
  assert.deepEqual(
    s.map((x) => x.url),
    [
      'https://inv.example/latest_version?id=dQw4w9WgXcQ&itag=22',
      'https://inv.example/latest_version?id=dQw4w9WgXcQ&itag=18',
    ]
  );
  assert.ok(s.every((x) => x.mime === 'video/mp4'));
});

test('isVideoId accepts only 11-char YouTube ids', () => {
  assert.equal(isVideoId('dQw4w9WgXcQ'), true);
  assert.equal(isVideoId('short'), false);
  assert.equal(isVideoId('../../etc/x'), false);
  assert.equal(isVideoId(undefined), false);
});

test('sponsorHashPrefix sends only the first 4 hex chars of SHA-256', () => {
  const expected = crypto.createHash('sha256').update('dQw4w9WgXcQ').digest('hex').slice(0, 4);
  assert.equal(sponsorHashPrefix('dQw4w9WgXcQ'), expected);
  assert.equal(sponsorHashPrefix('dQw4w9WgXcQ').length, 4);
});

test('filterSegments keeps only the requested video, categories and valid ranges', () => {
  const entries = [
    {
      videoID: 'other0000AA',
      segments: [{ category: 'sponsor', segment: [0, 5] }],
    },
    {
      videoID: 'dQw4w9WgXcQ',
      segments: [
        { category: 'sponsor', segment: [30, 45] },
        { category: 'music_offtopic', segment: [1, 2] }, // not in skip list
        { category: 'intro', segment: [10, 10] }, // empty range
        { category: 'outro', segment: ['x', 9] }, // not numeric
        { category: 'selfpromo', segment: [5, 8] },
      ],
    },
  ];
  assert.deepEqual(filterSegments(entries, 'dQw4w9WgXcQ'), [
    { category: 'selfpromo', start: 5, end: 8 },
    { category: 'sponsor', start: 30, end: 45 },
  ]);
  assert.deepEqual(filterSegments(null, 'dQw4w9WgXcQ'), []);
});

test('absolutize prefixes relative URLs and rejects odd schemes', () => {
  assert.equal(absolutize('/latest_version?id=1', 'https://inv.example'), 'https://inv.example/latest_version?id=1');
  assert.equal(absolutize('https://r.example/x', 'https://inv.example'), 'https://r.example/x');
  assert.equal(absolutize('javascript:alert(1)', 'https://inv.example'), '');
  assert.equal(absolutize(undefined, 'https://inv.example'), '');
});

test('toCard maps only video items', () => {
  assert.equal(toCard({ type: 'channel', videoId: 'dQw4w9WgXcQ' }), null);
  assert.equal(toCard({ type: 'video', videoId: 'bad' }), null);
  const card = toCard({ type: 'video', videoId: 'dQw4w9WgXcQ', title: 'T', author: 'A', lengthSeconds: 212 });
  assert.equal(card.id, 'dQw4w9WgXcQ');
  assert.equal(card.lengthSeconds, 212);
  assert.match(card.thumbnail, /^https:\/\/i\.ytimg\.com\/vi\/dQw4w9WgXcQ\//);
});

test('pickStreams keeps muxed video, prefers mp4 then height', () => {
  const streams = pickStreams(
    [
      { url: '/a.webm', type: 'video/webm; codecs="vp9"', resolution: '1080p' },
      { url: 'https://x/b.mp4', type: 'video/mp4; codecs="avc1"', resolution: '360p' },
      { url: 'https://x/c.mp4', type: 'video/mp4; codecs="avc1"', resolution: '720p' },
      { url: 'https://x/d.m4a', type: 'audio/mp4', resolution: '' },
      { type: 'video/mp4' },
    ],
    'https://inv.example'
  );
  assert.deepEqual(
    streams.map((s) => s.url),
    ['https://x/c.mp4', 'https://x/b.mp4', 'https://inv.example/a.webm']
  );
});

test('HTTP: validation and static-serving guards', async (t) => {
  const server = createServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;

  assert.equal((await fetch(`${base}/healthz`)).status, 200);
  assert.equal((await fetch(`${base}/api/video/not-an-id`)).status, 400);
  assert.equal((await fetch(`${base}/api/search`)).status, 400);
  assert.equal((await fetch(`${base}/api/search?q=${'a'.repeat(201)}`)).status, 400);
  assert.equal((await fetch(`${base}/api/nope`)).status, 404);
  assert.equal((await fetch(`${base}/..%2Fserver.js`)).status, 404);
  assert.equal((await fetch(`${base}/%E0%A4%A`)).status, 400);
  assert.equal((await fetch(`${base}/api/me/history`)).status, 401);
  assert.equal(
    (await fetch(`${base}/api/me/subscriptions`, { headers: { 'x-invidious-token': 'short' } })).status,
    401
  );
  assert.equal((await fetch(`${base}/api/channel/not-a-channel/videos`)).status, 400);
  const cfg = await fetch(`${base}/api/config`);
  assert.equal(cfg.status, 200);
  assert.match((await cfg.json()).instance, /^https?:\/\//);
  const post = await fetch(`${base}/`, { method: 'POST' });
  assert.equal(post.status, 405);
  const index = await fetch(`${base}/`);
  assert.equal(index.status, 200);
  assert.match(index.headers.get('content-security-policy'), /default-src 'self'/);
});
