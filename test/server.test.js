'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fsSync = require('node:fs');
const os = require('node:os');
const nodePath = require('node:path');
const { createServer, readSecret, isVideoId } = require('../server.js');
const { createYouTubeApi, parseDuration, toCard } = require('../youtube.js');

test('isVideoId accepts only 11-char YouTube ids', () => {
  assert.equal(isVideoId('dQw4w9WgXcQ'), true);
  assert.equal(isVideoId('short'), false);
  assert.equal(isVideoId('../../etc/x'), false);
  assert.equal(isVideoId(undefined), false);
});

test('readSecret reads from NAME_FILE when set, else from NAME', () => {
  const dir = fsSync.mkdtempSync(nodePath.join(os.tmpdir(), 'tl-secret-'));
  const file = nodePath.join(dir, 'id');
  fsSync.writeFileSync(file, 'from-file\n');
  assert.equal(readSecret('GOOGLE_CLIENT_ID', { GOOGLE_CLIENT_ID_FILE: file, GOOGLE_CLIENT_ID: 'from-env' }), 'from-file');
  assert.equal(readSecret('GOOGLE_CLIENT_ID', { GOOGLE_CLIENT_ID: 'from-env' }), 'from-env');
  assert.equal(readSecret('GOOGLE_CLIENT_ID', { GOOGLE_CLIENT_ID_FILE: nodePath.join(dir, 'missing') }), '');
  assert.equal(readSecret('GOOGLE_CLIENT_ID', {}), '');
});

test('parseDuration converts ISO 8601 durations to seconds', () => {
  assert.equal(parseDuration('PT4M13S'), 253);
  assert.equal(parseDuration('PT1H2M3S'), 3723);
  assert.equal(parseDuration('P1DT1S'), 86401);
  assert.equal(parseDuration('garbage'), 0);
});

test('toCard keeps only https thumbnails', () => {
  const card = toCard('dQw4w9WgXcQ', { title: 'T', channelTitle: 'C', thumbnails: { medium: { url: 'http://x/y.jpg' } } }, 10);
  assert.equal(card.thumbnail, '');
  const ok = toCard('dQw4w9WgXcQ', { title: 'T', channelTitle: 'C', thumbnails: { medium: { url: 'https://i.ytimg.com/a.jpg' } } }, 10);
  assert.equal(ok.thumbnail, 'https://i.ytimg.com/a.jpg');
  assert.equal(ok.lengthSeconds, 10);
});

test('search maps YouTube results and skips items without a valid video id', async () => {
  const fetchImpl = async (url) => {
    assert.match(String(url), /key=KEY123/);
    return new Response(
      JSON.stringify({
        items: [
          { id: { videoId: 'dQw4w9WgXcQ' }, snippet: { title: 'Hit', channelTitle: 'Band', thumbnails: { medium: { url: 'https://i.ytimg.com/h.jpg' } } } },
          { id: { channelId: 'UC123' }, snippet: { title: 'Channel' } },
        ],
      }),
      { status: 200 }
    );
  };
  const yt = createYouTubeApi({ apiKey: 'KEY123', fetch: fetchImpl });
  const results = await yt.search('music');
  assert.equal(results.length, 1);
  assert.equal(results[0].id, 'dQw4w9WgXcQ');
  assert.equal(results[0].author, 'Band');
});

test('trending reads durations and reports YouTube errors with their reason', async () => {
  const okFetch = async () =>
    new Response(
      JSON.stringify({ items: [{ id: 'dQw4w9WgXcQ', snippet: { title: 'T', channelTitle: 'C' }, contentDetails: { duration: 'PT2M' } }] }),
      { status: 200 }
    );
  const trend = await createYouTubeApi({ apiKey: 'K', fetch: okFetch }).trending();
  assert.equal(trend[0].lengthSeconds, 120);

  const errFetch = async () =>
    new Response(JSON.stringify({ error: { errors: [{ reason: 'quotaExceeded' }] } }), { status: 403 });
  await assert.rejects(
    createYouTubeApi({ apiKey: 'K', fetch: errFetch }).search('x'),
    (err) => err.status === 502 && /403 \(quotaExceeded\)/.test(err.message)
  );
});

test('without an API key, browsing reports 503 instead of calling YouTube', async () => {
  await assert.rejects(createYouTubeApi({}).search('x'), (err) => err.status === 503);
});

test('HTTP: validation, unknown routes and static-serving guards', async (t) => {
  const server = createServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;

  assert.equal((await fetch(`${base}/healthz`)).status, 200);
  assert.equal((await fetch(`${base}/api/search`)).status, 400);
  assert.equal((await fetch(`${base}/api/search?q=${'a'.repeat(201)}`)).status, 400);
  assert.equal((await fetch(`${base}/api/nope`)).status, 404);
  assert.equal((await fetch(`${base}/..%2Fserver.js`)).status, 404);
  assert.equal((await fetch(`${base}/%E0%A4%A`)).status, 400);
  // Without Google credentials the library reports 503; with credentials but no session it reports 401.
  assert.ok([401, 503].includes((await fetch(`${base}/api/google/subscriptions`)).status));
  const status = await fetch(`${base}/api/google/status`);
  assert.equal(status.status, 200);
  const post = await fetch(`${base}/`, { method: 'POST' });
  assert.equal(post.status, 405);
  const index = await fetch(`${base}/`);
  assert.equal(index.status, 200);
  assert.match(index.headers.get('content-security-policy'), /default-src 'self'/);
});
