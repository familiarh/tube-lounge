'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createGoogle, parseCookies, toChannel, toPlaylist, toVideo, COOKIE } = require('../google.js');

// A fake Google: device code, token polling (pending once, then success), and the YouTube subscriptions list.
function fakeGoogle() {
  const calls = [];
  let polls = 0;
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    const u = String(url);
    const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (u === 'https://oauth2.googleapis.com/device/code') {
      return json(200, {
        device_code: 'DEV-123',
        user_code: 'ABCD-EFGH',
        verification_url: 'https://www.google.com/device',
        expires_in: 1800,
        interval: 5,
      });
    }
    if (u === 'https://oauth2.googleapis.com/token') {
      polls += 1;
      if (polls === 1) return json(428, { error: 'authorization_pending' });
      return json(200, { access_token: 'ACCESS-1', refresh_token: 'REFRESH-1', expires_in: 3600 });
    }
    if (u.startsWith('https://www.googleapis.com/youtube/v3/subscriptions')) {
      const auth = init.headers && init.headers.authorization;
      if (auth !== 'Bearer ACCESS-1') return json(401, { error: 'unauthorized' });
      return json(200, {
        items: [
          {
            snippet: {
              title: 'Lofi Girl',
              resourceId: { channelId: 'UCSJ4gkVC6NrvII8umztf0Ow' },
              thumbnails: { default: { url: 'https://i.ytimg.com/a.jpg' } },
            },
          },
        ],
      });
    }
    if (u.startsWith('https://oauth2.googleapis.com/revoke')) return new Response('', { status: 200 });
    if (u.startsWith('https://www.googleapis.com/youtube/v3/channels')) {
      return json(200, { items: [{ contentDetails: { relatedPlaylists: { likes: 'LLTESTLIKES1234567' } } }] });
    }
    if (u.startsWith('https://www.googleapis.com/youtube/v3/playlistItems')) {
      return json(200, {
        items: [{ snippet: { title: 'A liked video', videoOwnerChannelTitle: 'Some Channel', resourceId: { videoId: 'dQw4w9WgXcQ' }, thumbnails: { medium: { url: 'https://i.ytimg.com/b.jpg' } } } }],
      });
    }
    return json(404, {});
  };
  return { fetchImpl, calls };
}

function req(method, path, headers = {}) {
  return { method, url: path, headers };
}

test('parseCookies reads the session cookie', () => {
  assert.equal(parseCookies(`a=1; ${COOKIE}=abc123; b=2`)[COOKIE], 'abc123');
  assert.deepEqual(parseCookies(undefined), {});
});

test('mappers accept only valid ids and https thumbnails', () => {
  assert.equal(toChannel({ snippet: { resourceId: { channelId: 'nope' } } }), null);
  assert.equal(toPlaylist({ id: '../x' }), null);
  assert.equal(toVideo({ snippet: { resourceId: { videoId: 'bad' } } }), null);
  const v = toVideo({
    snippet: {
      title: 'T',
      channelTitle: 'C',
      resourceId: { videoId: 'dQw4w9WgXcQ' },
      thumbnails: { medium: { url: 'http://insecure.example/x.jpg' } },
    },
  });
  assert.equal(v.id, 'dQw4w9WgXcQ');
  assert.equal(v.thumbnail, '');
});

test('device flow: start, pending, done, then library with the session cookie', async () => {
  const { fetchImpl } = fakeGoogle();
  const g = createGoogle({ clientId: 'id', clientSecret: 'secret', fetch: fetchImpl, now: () => 1000 });

  const start = await g.handle(
    req('POST', '/api/google/device', { 'x-requested-with': 'tube-lounge' }),
    new URL('http://x/api/google/device')
  );
  assert.equal(start.status, 200);
  assert.equal(start.body.userCode, 'ABCD-EFGH');
  assert.equal(start.body.verificationUrl, 'https://www.google.com/device');
  const pollId = start.body.pollId;

  const pending = await g.handle(req('GET', '/x'), new URL(`http://x/api/google/poll?id=${pollId}`));
  assert.equal(pending.body.status, 'pending');

  const done = await g.handle(req('GET', '/x'), new URL(`http://x/api/google/poll?id=${pollId}`));
  assert.equal(done.body.status, 'done');
  const setCookie = done.headers['set-cookie'];
  assert.match(setCookie, new RegExp(`^${COOKIE}=[a-f0-9]{64}; HttpOnly; SameSite=Strict`));
  const cookie = setCookie.split(';')[0];

  const status = await g.handle(req('GET', '/x', { cookie }), new URL('http://x/api/google/status'));
  assert.deepEqual(status.body, { configured: true, signedIn: true });

  const subs = await g.handle(req('GET', '/x', { cookie }), new URL('http://x/api/google/subscriptions'));
  assert.deepEqual(subs.body, [
    {
      id: 'UCSJ4gkVC6NrvII8umztf0Ow',
      title: 'Lofi Girl',
      author: '',
      lengthSeconds: 0,
      thumbnail: 'https://i.ytimg.com/a.jpg',
    },
  ]);

  // Without a session cookie the library is refused.
  await assert.rejects(
    g.handle(req('GET', '/x'), new URL('http://x/api/google/subscriptions')),
    (err) => err.status === 401
  );
});

test('starting sign-in is refused without the custom header (blocks cross-site POSTs)', async () => {
  const { fetchImpl } = fakeGoogle();
  const g = createGoogle({ clientId: 'id', clientSecret: 'secret', fetch: fetchImpl });
  await assert.rejects(
    g.handle(req('POST', '/x', {}), new URL('http://x/api/google/device')),
    (err) => err.status === 403
  );
});

test('not configured: sign-in reports 503 and status shows configured=false', async () => {
  const g = createGoogle({});
  const status = await g.handle(req('GET', '/x'), new URL('http://x/api/google/status'));
  assert.deepEqual(status.body, { configured: false, signedIn: false });
  await assert.rejects(
    g.handle(req('POST', '/x', { 'x-requested-with': 'tube-lounge' }), new URL('http://x/api/google/device')),
    (err) => err.status === 503
  );
});

test('sign-out clears the session and the cookie', async () => {
  const { fetchImpl } = fakeGoogle();
  const g = createGoogle({ clientId: 'id', clientSecret: 'secret', fetch: fetchImpl, now: () => 1000 });
  const start = await g.handle(
    req('POST', '/x', { 'x-requested-with': 'tube-lounge' }),
    new URL('http://x/api/google/device')
  );
  await g.handle(req('GET', '/x'), new URL(`http://x/api/google/poll?id=${start.body.pollId}`));
  const done = await g.handle(req('GET', '/x'), new URL(`http://x/api/google/poll?id=${start.body.pollId}`));
  const cookie = done.headers['set-cookie'].split(';')[0];

  const out = await g.handle(
    req('POST', '/x', { cookie, 'x-requested-with': 'tube-lounge' }),
    new URL('http://x/api/google/signout')
  );
  assert.match(out.headers['set-cookie'], /Max-Age=0/);
  const status = await g.handle(req('GET', '/x', { cookie }), new URL('http://x/api/google/status'));
  assert.equal(status.body.signedIn, false);
});

test('sessions survive a restart when storePath is set', async () => {
  const fsSync = require('node:fs');
  const os = require('node:os');
  const nodePath = require('node:path');
  const dir = fsSync.mkdtempSync(nodePath.join(os.tmpdir(), 'tl-sessions-'));
  const storePath = nodePath.join(dir, 'sessions.json');
  const { fetchImpl } = fakeGoogle();

  const first = createGoogle({ clientId: 'id', clientSecret: 'secret', fetch: fetchImpl, now: () => 1000, storePath });
  const start = await first.handle(
    req('POST', '/x', { 'x-requested-with': 'tube-lounge' }),
    new URL('http://x/api/google/device')
  );
  await first.handle(req('GET', '/x'), new URL(`http://x/api/google/poll?id=${start.body.pollId}`));
  const done = await first.handle(req('GET', '/x'), new URL(`http://x/api/google/poll?id=${start.body.pollId}`));
  const cookie = done.headers['set-cookie'].split(';')[0];

  // The file exists and is owner-only.
  // Owner-only permissions apply on Linux (the umbrel); Windows does not model them.
  if (process.platform !== 'win32') {
    assert.equal(fsSync.statSync(storePath).mode & 0o777, 0o600);
  }

  // A new instance (as after a restart) still knows the session.
  const second = createGoogle({ clientId: 'id', clientSecret: 'secret', fetch: fetchImpl, now: () => 2000, storePath });
  const status = await second.handle(req('GET', '/x', { cookie }), new URL('http://x/api/google/status'));
  assert.equal(status.body.signedIn, true);
});

test('liked videos: reads the likes playlist from the channel and lists it', async () => {
  const { fetchImpl, calls } = fakeGoogle();
  const g = createGoogle({ clientId: 'id', clientSecret: 'secret', fetch: fetchImpl, now: () => 1000 });
  const start = await g.handle(req('POST', '/x', { 'x-requested-with': 'tube-lounge' }), new URL('http://x/api/google/device'));
  await g.handle(req('GET', '/x'), new URL(`http://x/api/google/poll?id=${start.body.pollId}`));
  const done = await g.handle(req('GET', '/x'), new URL(`http://x/api/google/poll?id=${start.body.pollId}`));
  const cookie = done.headers['set-cookie'].split(';')[0];
  const liked = await g.handle(req('GET', '/x', { cookie }), new URL('http://x/api/google/liked'));
  assert.equal(liked.body[0].id, 'dQw4w9WgXcQ');
  const listCall = calls.find((c) => c.url.includes('playlistItems'));
  assert.match(listCall.url, /playlistId=LLTESTLIKES1234567/);
});

test('YouTube 403 is reported with the Google reason', async () => {
  const fetchImpl = async (url) => {
    const u = String(url);
    if (u === 'https://oauth2.googleapis.com/device/code') {
      return new Response(JSON.stringify({ device_code: 'D', user_code: 'U', expires_in: 1800, interval: 5 }), { status: 200 });
    }
    if (u === 'https://oauth2.googleapis.com/token') {
      return new Response(JSON.stringify({ access_token: 'A', refresh_token: 'R', expires_in: 3600 }), { status: 200 });
    }
    return new Response(JSON.stringify({ error: { errors: [{ reason: 'accessNotConfigured' }] } }), { status: 403 });
  };
  const g = createGoogle({ clientId: 'id', clientSecret: 'secret', fetch: fetchImpl, now: () => 1000 });
  const start = await g.handle(req('POST', '/x', { 'x-requested-with': 'tube-lounge' }), new URL('http://x/api/google/device'));
  await g.handle(req('GET', '/x'), new URL(`http://x/api/google/poll?id=${start.body.pollId}`));
  const done = await g.handle(req('GET', '/x'), new URL(`http://x/api/google/poll?id=${start.body.pollId}`));
  const cookie = done.headers['set-cookie'].split(';')[0];
  await assert.rejects(
    g.handle(req('GET', '/x', { cookie }), new URL('http://x/api/google/playlists')),
    (err) => err.status === 502 && /403 \(accessNotConfigured\)/.test(err.message)
  );
});
