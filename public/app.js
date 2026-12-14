(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const grid = $('grid');
  const status = $('status');
  const player = $('player');
  const video = $('video');
  const toast = $('toast');
  const SEEK_STEP = 10;
  const TOKEN_KEY = 'tubelounge.token';

  let segments = [];
  let streamList = [];
  let streamIndex = 0;
  let currentId = null;
  let lastOpenedId = null;
  let toastTimer = null;
  let loadToken = 0;
  let listToken = 0;

  // ---------- account token (kept in this browser only) ----------

  function getToken() {
    try { return localStorage.getItem(TOKEN_KEY) || ''; } catch { return ''; }
  }

  function setToken(value) {
    try {
      if (value) localStorage.setItem(TOKEN_KEY, value);
      else localStorage.removeItem(TOKEN_KEY);
    } catch { /* storage unavailable: stay signed out */ }
    refreshAccountUi();
  }

  function refreshAccountUi() {
    const signedIn = Boolean(getToken());
    for (const b of document.querySelectorAll('.needs-login')) b.disabled = !signedIn;
    $('account-label').textContent = signedIn ? 'Account (signed in)' : 'Sign in';
  }

  // ---------- helpers ----------

  function setStatus(text) {
    status.textContent = text || '';
  }

  async function api(path) {
    const headers = { accept: 'application/json' };
    const token = getToken();
    if (token) headers['x-invidious-token'] = token;
    const res = await fetch(path, { headers });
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

  function showToast(text) {
    toast.textContent = text;
    toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toast.hidden = true; }, 2000);
  }

  // items: {id, title, author, lengthSeconds, thumbnail}. onClick gets the item's id.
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
      meta.textContent = v.lengthSeconds
        ? `${v.author} · ${fmtTime(v.lengthSeconds)}`
        : v.author;

      card.append(title, meta);
      card.addEventListener('click', () => onClick(v.id, v));
      grid.append(card);
    }
    grid.querySelector('.card').focus();
  }

  // Each list load gets a token so a slow earlier request cannot overwrite a newer view.
  async function loadList(path, label, render = renderCards) {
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

  const openVideoCards = (id) => openVideo(id);

  function showVideos(path, label) {
    return loadList(path, label, (items) => renderCards(items, openVideoCards));
  }

  // ---------- library views ----------

  function openChannel(ucid, item) {
    setActiveNav(null);
    showVideos(`/api/channel/${encodeURIComponent(ucid)}/videos`, item.title || 'channel');
  }

  function openPlaylist(id, item) {
    setActiveNav(null);
    showVideos(`/api/playlist/${encodeURIComponent(id)}`, item.title || 'playlist');
  }

  // ---------- playback ----------

  async function openVideo(id) {
    const token = ++loadToken;
    currentId = id;
    lastOpenedId = id;
    segments = [];
    setStatus('');

    let info;
    try {
      info = await api(`/api/video/${encodeURIComponent(id)}`);
    } catch (err) {
      setStatus(err.message);
      return;
    }
    if (token !== loadToken) return;

    const playable = info.streams.filter((s) => video.canPlayType(s.mime) !== '');
    streamList = playable.length ? playable : info.streams;
    if (!streamList.length) {
      setStatus('No playable stream for this video.');
      return;
    }

    $('p-title').textContent = info.title;
    $('p-author').textContent = info.author;
    $('p-desc').textContent = info.description;
    player.hidden = false;
    $('close-btn').focus();
    playStream(0);

    try {
      const body = await api(`/api/skip/${encodeURIComponent(id)}`);
      if (token === loadToken) segments = body.segments || [];
    } catch {
      // Skipping is optional; playback continues without it.
    }
  }

  function playStream(i) {
    if (i >= streamList.length) {
      setStatus('Playback failed: no stream could be played.');
      player.hidden = true;
      return;
    }
    streamIndex = i;
    video.src = streamList[i].url;
    video.play().catch(() => {});
  }

  // If one stream fails (blocked, expired or unsupported), try the next one.
  video.addEventListener('error', () => {
    if (currentId) playStream(streamIndex + 1);
  });

  function closePlayer() {
    loadToken++;
    currentId = null;
    segments = [];
    streamList = [];
    video.pause();
    video.removeAttribute('src');
    video.load();
    player.hidden = true;
    const card = grid.querySelector(`.card[data-id="${CSS.escape(lastOpenedId || '')}"]`);
    (card || grid.querySelector('.card') || $('nav-home')).focus();
  }

  video.addEventListener('timeupdate', () => {
    if (!currentId) return;
    const t = video.currentTime;
    for (const s of segments) {
      if (t >= s.start && t < s.end - 0.2) {
        video.currentTime = s.end;
        showToast(`Skipped ${s.category.replace('_', ' ')}`);
        break;
      }
    }
  });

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
      const onButton = tag === 'BUTTON';
      if (e.key === 'Escape' || e.key === 'Backspace') {
        e.preventDefault();
        closePlayer();
      } else if (e.key === ' ' && !onButton) {
        e.preventDefault();
        if (video.paused) video.play();
        else video.pause();
      } else if (e.key === 'ArrowRight' && !onButton) {
        video.currentTime = Math.min(video.duration || Infinity, video.currentTime + SEEK_STEP);
      } else if (e.key === 'ArrowLeft' && !onButton) {
        video.currentTime = Math.max(0, video.currentTime - SEEK_STEP);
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

  $('nav-history').addEventListener('click', () => {
    showAccountPanel(false);
    setActiveNav('nav-history');
    showVideos('/api/me/history', 'history');
  });

  $('nav-subs').addEventListener('click', () => {
    showAccountPanel(false);
    setActiveNav('nav-subs');
    loadList('/api/me/subscriptions', 'subscriptions', (items) => renderCards(items, openChannel));
  });

  $('nav-playlists').addEventListener('click', () => {
    showAccountPanel(false);
    setActiveNav('nav-playlists');
    loadList('/api/me/playlists', 'playlists', (items) => renderCards(items, openPlaylist));
  });

  $('nav-account').addEventListener('click', async () => {
    setActiveNav('nav-account');
    showAccountPanel(true);
    $('token-input').value = '';
    $('account-status').textContent = getToken() ? 'Signed in on this browser.' : '';
    try {
      const cfg = await fetch('/api/config').then((r) => r.json());
      const link = $('instance-link');
      link.href = cfg.instance;
      link.textContent = cfg.instance;
    } catch { /* link stays as a placeholder */ }
    $('token-input').focus();
  });

  $('token-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const value = $('token-input').value.trim();
    if (value.length < 10 || /\s/.test(value)) {
      $('account-status').textContent = 'That does not look like a token. Paste the whole token with no spaces.';
      return;
    }
    setToken(value);
    $('token-input').value = '';
    $('account-status').textContent = 'Saved. Library sections are now available.';
  });

  $('signout-btn').addEventListener('click', () => {
    setToken('');
    $('account-status').textContent = 'Signed out on this browser.';
  });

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

  refreshAccountUi();
  showVideos('/api/trending', 'home');
  setActiveNav('nav-home');
})();
