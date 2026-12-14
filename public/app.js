(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const grid = $('grid');
  const status = $('status');
  const player = $('player');
  const embed = $('embed');

  let currentId = null;
  let lastOpenedId = null;
  let listToken = 0;
  let googleSignedIn = false;
  let googleConfigured = false;

  // ---------- helpers ----------

  function setStatus(text) {
    status.textContent = text || '';
  }

  async function api(path) {
    const res = await fetch(path, { headers: { accept: 'application/json' } });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || `Request failed (${res.status})`);
    return body;
  }

  function fmtTime(total) {
    const s = Math.max(0, Math.floor(Number(total) || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = String(s % 60).padStart(2, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
  }

  // items: {id, title, author, lengthSeconds, thumbnail}. onClick gets (id, item).
  function renderCards(items, onClick) {
    grid.textContent = '';
    if (!items.length) {
      setStatus('Nothing to show.');
      return;
    }
    setStatus('');
    for (const v of items) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'card';
      card.dataset.id = v.id;

      if (v.thumbnail) {
        const img = document.createElement('img');
        img.src = v.thumbnail;
        img.alt = '';
        img.loading = 'lazy';
        card.append(img);
      }

      const title = document.createElement('div');
      title.className = 'card-title';
      title.textContent = v.title;

      const meta = document.createElement('div');
      meta.className = 'card-meta';
      meta.textContent = v.lengthSeconds ? `${v.author} · ${fmtTime(v.lengthSeconds)}` : v.author;

      card.append(title, meta);
      card.addEventListener('click', () => onClick(v.id, v));
      grid.append(card);
    }
    grid.querySelector('.card').focus();
  }

  // Each list load gets a token so a slow earlier request cannot overwrite a newer view.
  async function loadList(path, label, render) {
    const token = ++listToken;
    setStatus(`Loading ${label}…`);
    grid.textContent = '';
    try {
      const items = await api(path);
      if (token !== listToken) return;
      render(items);
    } catch (err) {
      if (token === listToken) setStatus(err.message);
    }
  }

  function showVideos(path, label) {
    return loadList(path, label, (items) => renderCards(items, (id, item) => openVideo(id, item)));
  }

  // ---------- library views (Google sign-in) ----------

  function openChannel(ucid, item) {
    setActiveNav(null);
    showVideos(`/api/google/channel/${encodeURIComponent(ucid)}/videos`, item.title || 'channel');
  }

  function openPlaylist(id, item) {
    setActiveNav(null);
    showVideos(`/api/google/playlist/${encodeURIComponent(id)}`, item.title || 'playlist');
  }

  function showSubscriptions() {
    loadList('/api/google/subscriptions', 'subscriptions', (items) => renderCards(items, (id, item) => openChannel(id, item)));
  }

  function showPlaylists() {
    loadList('/api/google/playlists', 'playlists', (items) => renderCards(items, (id, item) => openPlaylist(id, item)));
  }

  // ---------- playback (YouTube's official embedded player) ----------

  // SponsorBlock skipping: the IFrame API reports the playback time to this page,
  // and we seek past each sponsor segment once.
  const YT_ORIGIN = 'https://www.youtube-nocookie.com';
  let skipSegments = [];
  let skipped = new Set();

  async function loadSkipSegments(id) {
    skipSegments = [];
    skipped = new Set();
    try {
      const segs = await api(`/api/skip/${encodeURIComponent(id)}`);
      if (currentId === id) skipSegments = segs;
    } catch {
      // SponsorBlock is optional: playback continues without skipping.
    }
  }

  function postToPlayer(func, args) {
    if (!embed.contentWindow) return;
    embed.contentWindow.postMessage(JSON.stringify({ event: 'command', func, args: args || [] }), YT_ORIGIN);
  }

  function checkSkip(t) {
    for (const seg of skipSegments) {
      if (t >= seg.start && t < seg.end - 0.3 && !skipped.has(seg.start)) {
        skipped.add(seg.start);
        postToPlayer('seekTo', [seg.end, true]);
        return;
      }
    }
  }

  window.addEventListener('message', (e) => {
    if (e.source !== embed.contentWindow || e.origin !== YT_ORIGIN) return;
    let data = e.data;
    if (typeof data === 'string') {
      try { data = JSON.parse(data); } catch { return; }
    }
    if (data && data.event === 'infoDelivery' && data.info && typeof data.info.currentTime === 'number') {
      checkSkip(data.info.currentTime);
    }
  });

  embed.addEventListener('load', () => {
    if (!currentId || !embed.contentWindow) return;
    embed.contentWindow.postMessage(JSON.stringify({ event: 'listening' }), YT_ORIGIN);
  });

  function openVideo(id, item) {
    currentId = id;
    lastOpenedId = id;
    setStatus('');
    $('p-title').textContent = (item && item.title) || '';
    $('p-author').textContent = (item && item.author) || '';
    embed.src = `${YT_ORIGIN}/embed/${encodeURIComponent(id)}?autoplay=1&rel=0&enablejsapi=1&origin=${encodeURIComponent(location.origin)}`;
    loadSkipSegments(id);
    embed.hidden = false;
    player.hidden = false;
    $('close-btn').focus();
  }

  function closePlayer() {
    currentId = null;
    skipSegments = [];
    skipped = new Set();
    embed.removeAttribute('src');
    embed.hidden = true;
    player.hidden = true;
    const card = grid.querySelector(`.card[data-id="${CSS.escape(lastOpenedId || '')}"]`);
    (card || grid.querySelector('.card') || $('nav-home')).focus();
  }

  // ---------- keyboard / remote ----------

  function moveFocus(delta) {
    const cards = [...grid.querySelectorAll('.card')];
    if (!cards.length) return;
    const i = cards.indexOf(document.activeElement);
    const next = Math.min(cards.length - 1, Math.max(0, (i < 0 ? 0 : i) + delta));
    cards[next].focus();
    cards[next].scrollIntoView({ block: 'nearest' });
  }

  function cardsPerRow() {
    const cards = [...grid.querySelectorAll('.card')];
    if (!cards.length) return 1;
    const top = cards[0].offsetTop;
    return cards.filter((c) => c.offsetTop === top).length || 1;
  }

  document.addEventListener('keydown', (e) => {
    const tag = e.target.tagName;
    if (tag === 'INPUT') {
      if (e.key === 'Escape') e.target.blur();
      return;
    }

    if (!player.hidden) {
      // The embedded player handles its own keys; only Back leaves it.
      if (e.key === 'Escape' || e.key === 'Backspace') {
        if (tag !== 'IFRAME') {
          e.preventDefault();
          closePlayer();
        }
      }
      return;
    }

    if (e.key === 'ArrowLeft') {
      const cards = [...grid.querySelectorAll('.card')];
      const i = cards.indexOf(document.activeElement);
      if (i >= 0 && i % cardsPerRow() === 0) {
        e.preventDefault();
        document.querySelector('.nav-item[aria-current="page"]').focus();
        return;
      }
    }
    if (e.key === 'ArrowRight') { e.preventDefault(); moveFocus(1); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); moveFocus(-1); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); moveFocus(cardsPerRow()); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); moveFocus(-cardsPerRow()); }
  });

  // ---------- menu ----------

  function setActiveNav(id) {
    for (const b of document.querySelectorAll('.nav-item')) {
      if (b.id === id) b.setAttribute('aria-current', 'page');
      else b.removeAttribute('aria-current');
    }
  }

  function showAccountPanel(show) {
    $('account').hidden = !show;
    grid.hidden = show;
    status.hidden = show;
  }

  function runSearch() {
    const q = $('q').value.trim();
    if (!q) return;
    showAccountPanel(false);
    setActiveNav('nav-search');
    showVideos(`/api/search?q=${encodeURIComponent(q)}`, 'results');
  }

  $('nav-home').addEventListener('click', () => {
    showAccountPanel(false);
    setActiveNav('nav-home');
    showVideos('/api/trending', 'home');
  });
  $('nav-trending').addEventListener('click', () => {
    showAccountPanel(false);
    setActiveNav('nav-trending');
    showVideos('/api/trending', 'trending');
  });
  $('nav-search').addEventListener('click', () => $('q').focus());

  $('nav-subs').addEventListener('click', () => {
    showAccountPanel(false);
    setActiveNav('nav-subs');
    showSubscriptions();
  });

  $('nav-liked').addEventListener('click', () => {
    showAccountPanel(false);
    setActiveNav('nav-liked');
    showVideos('/api/google/liked', 'liked videos');
  });

  $('nav-playlists').addEventListener('click', () => {
    showAccountPanel(false);
    setActiveNav('nav-playlists');
    showPlaylists();
  });

  // ---------- Google sign-in ----------

  function refreshAccountUi() {
    for (const id of ['nav-subs', 'nav-liked', 'nav-playlists']) {
      $(id).disabled = !googleSignedIn;
    }
    $('account-label').textContent = googleSignedIn ? 'Account (Google)' : 'Sign in';
  }

  async function refreshGoogleStatus() {
    try {
      const s = await fetch('/api/google/status').then((r) => r.json());
      googleConfigured = Boolean(s.configured);
      googleSignedIn = Boolean(s.signedIn);
    } catch {
      googleConfigured = false;
      googleSignedIn = false;
    }
    let text = 'Not signed in.';
    if (!googleConfigured) text = 'Google sign-in is not set up on this server.';
    else if (googleSignedIn) text = 'Signed in with Google.';
    $('google-status').textContent = text;
    $('google-signin').hidden = !googleConfigured || googleSignedIn;
    $('google-signout').hidden = !googleSignedIn;
    refreshAccountUi();
  }

  let googlePollId = null;

  async function pollGoogle(pollId, interval, deadline) {
    if (googlePollId !== pollId) return; // sign-in was cancelled or restarted
    if (Date.now() > deadline) {
      $('google-code').hidden = true;
      $('google-status').textContent = 'Sign-in expired. Try again.';
      googlePollId = null;
      return;
    }
    let body;
    try {
      const r = await fetch(`/api/google/poll?id=${encodeURIComponent(pollId)}`);
      body = await r.json();
      if (!r.ok) throw new Error(body.error || 'Sign-in failed.');
    } catch (err) {
      $('google-code').hidden = true;
      $('google-status').textContent = err.message;
      googlePollId = null;
      return;
    }
    if (body.status === 'pending') {
      setTimeout(() => pollGoogle(pollId, body.interval || interval, deadline), (body.interval || interval) * 1000);
      return;
    }
    $('google-code').hidden = true;
    googlePollId = null;
    if (body.status === 'done') {
      await refreshGoogleStatus();
      return;
    }
    $('google-status').textContent = body.status === 'denied' ? 'Sign-in was cancelled.' : 'Sign-in expired. Try again.';
  }

  $('google-signin').addEventListener('click', async () => {
    $('google-signin').disabled = true;
    try {
      const r = await fetch('/api/google/device', {
        method: 'POST',
        headers: { 'x-requested-with': 'tube-lounge' },
      });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(body.error || 'Could not start Google sign-in.');
      $('google-url').href = body.verificationUrl;
      $('google-url').textContent = body.verificationUrl;
      $('google-usercode').textContent = body.userCode;
      $('google-code').hidden = false;
      $('google-status').textContent = 'Waiting for approval…';
      googlePollId = body.pollId;
      pollGoogle(body.pollId, body.interval || 5, Date.now() + (body.expiresIn || 1800) * 1000);
    } catch (err) {
      $('google-status').textContent = err.message;
    } finally {
      $('google-signin').disabled = false;
    }
  });

  $('google-signout').addEventListener('click', async () => {
    googlePollId = null;
    try {
      await fetch('/api/google/signout', { method: 'POST', headers: { 'x-requested-with': 'tube-lounge' } });
    } catch { /* state is refreshed below */ }
    await refreshGoogleStatus();
  });

  $('nav-account').addEventListener('click', () => {
    setActiveNav('nav-account');
    showAccountPanel(true);
    refreshGoogleStatus();
  });

  $('close-btn').addEventListener('click', closePlayer);

  $('search-form').addEventListener('submit', (e) => {
    e.preventDefault();
    runSearch();
  });

  // Arrow keys: right from the menu enters the grid.
  document.querySelector('.sidebar').addEventListener('keydown', (e) => {
    if (e.key === 'ArrowRight' && grid.querySelector('.card')) {
      e.preventDefault();
      grid.querySelector('.card').focus();
    }
  });

  refreshGoogleStatus();
  showVideos('/api/trending', 'home');
  setActiveNav('nav-home');
})();
