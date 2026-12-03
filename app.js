(function () {
  'use strict';

  var FREQ_SETS = {
    10: [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000],
    15: [20, 31.5, 50, 80, 125, 200, 315, 500, 800, 1250, 2000, 3150, 5000, 8000, 12500],
    31: [20, 25, 31.5, 40, 50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500,
         630, 800, 1000, 1250, 1600, 2000, 2500, 3150, 4000, 5000, 6300,
         8000, 10000, 12500, 16000, 20000]
  };

  var PRESETS_10 = {
    flat: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    rock: [6, 4, 1, -2, -3, 1, 4, 5, 5, 4],
    pop: [-2, 1, 4, 5, 2, -1, -2, -2, -1, 0],
    jazz: [4, 3, 1, 2, -1, -2, 0, 2, 3, 4],
    classical: [5, 4, 3, 1, -1, -2, 0, 2, 4, 5],
    bass: [9, 7, 5, 3, 1, 0, 0, 0, 0, 0],
    vocal: [-3, -2, 0, 2, 5, 6, 5, 3, 1, -1]
  };

  var STORE_KEY = 'pwa-eq-player-settings';
  var PLAY_KEY = 'pwa-eq-player-playlists';

  // iPhone/iPad: Web Audio приостанавливается, когда экран блокируется,
  // поэтому по умолчанию играем обычным <audio> (фон работает, EQ — нет).
  var IS_IOS = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

  var $ = function (id) { return document.getElementById(id); };
  var els = {
    searchForm: $('searchForm'), searchInput: $('searchInput'), searchEngine: $('searchEngine'),
    searchStatus: $('searchStatus'), results: $('results'), queueAllBtn: $('queueAllBtn'),
    newPlaylistBtn: $('newPlaylistBtn'), playlistTabs: $('playlistTabs'), addTarget: $('addTarget'),
    playPlaylistBtn: $('playPlaylistBtn'), saveCurrentBtn: $('saveCurrentBtn'),
    renamePlaylistBtn: $('renamePlaylistBtn'), deletePlaylistBtn: $('deletePlaylistBtn'),
    playlistItems: $('playlistItems'),
    fileInput: $('fileInput'), trackName: $('trackName'), trackMeta: $('trackMeta'),
    cover: $('cover'), sourceBadge: $('sourceBadge'), playlist: $('playlist'),
    seek: $('seek'), curTime: $('curTime'), durTime: $('durTime'), outTime: $('outTime'),
    playBtn: $('playBtn'), prevBtn: $('prevBtn'), nextBtn: $('nextBtn'), stopBtn: $('stopBtn'),
    resetSound: $('resetSound'),
    speed: $('speed'), speedNumber: $('speedNumber'),
    volume: $('volume'), volumeVal: $('volumeVal'),
    bandCount: $('bandCount'), eqSub: $('eqSub'), preset: $('preset'),
    eqBands: $('eqBands'), eqCard: document.querySelector('.eq-card'),
    eqOffNote: $('eqOffNote'), bgMode: $('bgMode'),
    resetEq: $('resetEq'), helpBtn: $('helpBtn'), helpBox: $('helpBox'), helpMode: $('helpMode'),
    installBanner: $('installBanner'), installBtn: $('installBtn'), closeBanner: $('closeBanner'),
    playerCard: $('playerCard'), miniPlayer: $('miniPlayer'), miniOpen: $('miniOpen'),
    miniCover: $('miniCover'), miniTitle: $('miniTitle'), miniMeta: $('miniMeta'),
    miniPlay: $('miniPlay'), miniNext: $('miniNext'), miniBar: $('miniBar')
  };

  var S = {
    ctx: null, filters: [], limiter: null, softClip: null, master: null,
    source: null,
    tracks: [], index: -1,
    playing: false, starting: false, offset: 0, anchor: 0, loadSeq: 0,
    speed: 1, volume: 1, preset: 'flat',
    bandCount: 10, bandFreqs: FREQ_SETS[10].slice(),
    eq: FREQ_SETS[10].map(function () { return 0; }),
    bandInputs: [], bandVals: [],
    results: [], playlists: [], activePlaylistId: null,
    restoring: true,
    ytPlayer: null, ytMode: false, ytReady: false, ytPoll: null,
    audio: null, audioNode: null, streamMode: false,
    bgMode: IS_IOS, lastPosState: 0,
    cloud: false, cloudInst: ''
  };

  function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
  function clamp(v, a, b) { return Math.min(b, Math.max(a, v)); }
  function dbToGain(db) { return Math.pow(10, db / 20); }
  function fmtDb(v) { return (v > 0 ? '+' : '') + v; }
  function fmtTime(sec) {
    if (!isFinite(sec) || sec < 0) sec = 0;
    var m = Math.floor(sec / 60);
    var s = Math.floor(sec % 60);
    return m + ':' + (s < 10 ? '0' : '') + s;
  }
  function labelFreq(f) { return f >= 1000 ? (f / 1000).toFixed(f < 10000 ? 1 : 0).replace(/\.0$/, '') + 'k' : String(f); }
  function fmtViews(n) {
    n = Number(n) || 0;
    if (n >= 1000000) return (n / 1000000).toFixed(1).replace(/\.0$/, '') + 'M';
    if (n >= 1000) return Math.round(n / 1000) + 'K';
    return String(n);
  }
  function currentTrack() { return S.tracks[S.index] || null; }
  function currentBuffer() { var t = currentTrack(); return t ? t.buffer : null; }
  function activePlaylist() {
    for (var i = 0; i < S.playlists.length; i++) {
      if (S.playlists[i].id === S.activePlaylistId) return S.playlists[i];
    }
    return S.playlists[0] || null;
  }
  function setStatus(text) { els.searchStatus.textContent = text || ''; }

  // --- Облачный режим (без компьютера) ------------------------------------
  // Если локальный сервер недоступен (приложение открыто со статического
  // хостинга), поиск и аудио идут напрямую с публичного Invidious-зеркала.
  // Компьютер при этом не нужен: достаточно HTTPS-ссылки приложения.

  var CLOUD_PRIMARY = 'https://yt.chocolatemoo53.com';
  var backendPromise = null;
  var cloudExtras = [];
  var cloudExtrasPromise = null;

  function fetchJson(url, timeoutMs) {
    return new Promise(function (resolve, reject) {
      var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      var timer = setTimeout(function () {
        if (ctrl) { try { ctrl.abort(); } catch (e) {} }
        reject(new Error('timeout'));
      }, timeoutMs || 12000);
      fetch(url, { signal: ctrl ? ctrl.signal : undefined, cache: 'no-store' })
        .then(function (r) {
          if (!r.ok) throw new Error('HTTP ' + r.status);
          return r.json();
        })
        .then(function (j) { clearTimeout(timer); resolve(j); },
              function (e) { clearTimeout(timer); reject(e); });
    });
  }

  // Определяем, есть ли рядом локальный сервер. Если нет — облако.
  function detectBackend() {
    if (backendPromise) return backendPromise;
    var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = setTimeout(function () {
      if (ctrl) { try { ctrl.abort(); } catch (e) {} }
    }, 3500);
    backendPromise = fetch('./api/status', {
      cache: 'no-store',
      signal: ctrl ? ctrl.signal : undefined
    }).then(function (r) {
      if (!r.ok) throw new Error('no api');
      return r.json();
    }).then(function (d) {
      clearTimeout(timer);
      if (!d || !d.searchEngine) throw new Error('no api');
      S.cloud = false;
      return d;
    }).catch(function () {
      clearTimeout(timer);
      S.cloud = true;
      return { searchEngine: 'облако · Invidious', apiKey: false };
    });
    return backendPromise;
  }

  function loadCloudExtras() {
    if (cloudExtrasPromise) return cloudExtrasPromise;
    cloudExtrasPromise = fetchJson(
      'https://api.invidious.io/instances.json?pretty=0&sort_by=type,users', 7000
    ).then(function (j) {
      var out = [], seen = {};
      (j || []).forEach(function (x) {
        var i = x && x[1];
        var u = i && i.uri;
        if (!i || i.type !== 'https' || i.api === false || !u) return;
        u = String(u).replace(/\/+$/, '');
        if (/\.onion|\.i2p/i.test(u) || seen[u] || u === CLOUD_PRIMARY) return;
        seen[u] = 1;
        out.push(u);
      });
      cloudExtras = out.slice(0, 8);
      return cloudExtras;
    }).catch(function () { return []; });
    return cloudExtrasPromise;
  }

  function cloudCandidates() {
    return [CLOUD_PRIMARY].concat(cloudExtras);
  }

  function extractVideoIdClient(q) {
    q = String(q || '').trim();
    if (/^[A-Za-z0-9_-]{11}$/.test(q)) return q;
    var m = q.match(/(?:[?&]v=|\/shorts\/|\/embed\/|\/live\/|youtu\.be\/)([A-Za-z0-9_-]{11})/);
    return m ? m[1] : null;
  }

  // Companion-хосты зеркала отдают аудио с CORS и Range, поэтому работают
  // и обычный <audio>, и Web Audio (EQ). Основной /latest_version иногда
  // редиректит без CORS-заголовка — идём сразу на companion.
  var CLOUD_COMPANIONS = [
    'https://yt-comp1.chocolatemoo53.com',
    'https://yt-comp2.chocolatemoo53.com',
    'https://yt-comp3.chocolatemoo53.com',
    'https://yt-comp4.chocolatemoo53.com',
    'https://yt-comp5.chocolatemoo53.com',
    'https://yt-comp6.chocolatemoo53.com'
  ];

  function cloudStreamCandidates(id, inst) {
    inst = String(inst || S.cloudInst || CLOUD_PRIMARY).replace(/\/+$/, '');
    var q = '?id=' + encodeURIComponent(id) + '&itag=140&local=true';
    if (/^https:\/\/yt(?:-comp\d+)?\.chocolatemoo53\.com$/i.test(inst)) {
      var m = /^https:\/\/yt-comp(\d+)\./i.exec(inst);
      var start = m ? (Number(m[1]) - 1) % CLOUD_COMPANIONS.length : 0;
      var out = [];
      for (var i = 0; i < CLOUD_COMPANIONS.length; i++) {
        out.push(CLOUD_COMPANIONS[(start + i) % CLOUD_COMPANIONS.length] +
          '/companion/latest_version' + q);
      }
      return out;
    }
    return [inst + '/latest_version' + q];
  }

  function cloudStreamUrl(id, inst) {
    return cloudStreamCandidates(id, inst)[0];
  }

  function cloudItem(v, inst) {
    return {
      id: v.videoId,
      title: v.title || '',
      channel: v.author || '',
      durationSec: Number(v.lengthSeconds) || 0,
      views: Number(v.viewCount) || 0,
      thumbnail: 'https://i.ytimg.com/vi/' + v.videoId + '/mqdefault.jpg',
      url: 'https://www.youtube.com/watch?v=' + v.videoId,
      region: inst
    };
  }

  async function cloudVideoInfo(id) {
    var tried = {}, attempts = 0;
    async function tryList(list) {
      for (var i = 0; i < list.length && attempts < 4; i++) {
        var inst = list[i];
        if (tried[inst]) continue;
        tried[inst] = 1;
        attempts++;
        try {
          var d = await fetchJson(inst + '/api/v1/videos/' + encodeURIComponent(id), 9000);
          if (!d || d.error) continue;
          return {
            id: id,
            title: d.title || '',
            channel: d.author || '',
            durationSec: Number(d.lengthSeconds) || 0,
            views: Number(d.viewCount) || 0,
            thumbnail: 'https://i.ytimg.com/vi/' + id + '/hqdefault.jpg',
            url: 'https://www.youtube.com/watch?v=' + id,
            region: inst
          };
        } catch (e) {}
      }
      return null;
    }
    var out = await tryList(cloudCandidates());
    if (!out && !cloudExtras.length) {
      await loadCloudExtras();
      out = await tryList(cloudCandidates());
    }
    return out;
  }

  async function cloudSearch(query, limit) {
    limit = Math.min(50, Math.max(1, limit || 30));
    var directId = extractVideoIdClient(query);
    if (directId) {
      var info = await cloudVideoInfo(directId);
      return { items: info ? [info] : [], total: info ? 1 : 0, engine: 'облако · Invidious' };
    }

    var tried = {}, attempts = 0;
    async function tryList(list) {
      for (var i = 0; i < list.length && attempts < 4; i++) {
        var inst = list[i];
        if (tried[inst]) continue;
        tried[inst] = 1;
        attempts++;
        try {
          var params = new URLSearchParams({ q: query, type: 'video' });
          var j = await fetchJson(inst + '/api/v1/search?' + params.toString(), 9000);
          if (!Array.isArray(j) || !j.length) continue;
          var items = j.filter(function (v) { return v && v.videoId; })
            .slice(0, limit)
            .map(function (v) { return cloudItem(v, inst); });
          if (!items.length) continue;
          S.cloudInst = inst;
          return { items: items, total: items.length, engine: 'облако · Invidious' };
        } catch (e) {}
      }
      return null;
    }

    var out = await tryList(cloudCandidates());
    if (!out && !cloudExtras.length) {
      await loadCloudExtras();
      out = await tryList(cloudCandidates());
    }
    if (out) return out;
    throw new Error('Поиск временно недоступен. Попробуйте ещё раз.');
  }

  function ensureYouTubePlayer() {
    if (S.ytPlayerPromise) return S.ytPlayerPromise;
    S.ytPlayerPromise = new Promise(function (resolve) {
      if (window.YT && window.YT.Player) { resolve(window.YT); return; }
      var prev = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = function () {
        if (typeof prev === 'function') try { prev(); } catch (e) {}
        resolve(window.YT);
      };
      if (!document.querySelector('script[src*="youtube.com/iframe_api"]')) {
        var s = document.createElement('script');
        s.src = 'https://www.youtube.com/iframe_api';
        s.async = true;
        document.head.appendChild(s);
      }
      setTimeout(function () { resolve(window.YT || null); }, 10000);
    }).then(function (YT) {
      if (!YT || !YT.Player) return null;
      if (S.ytPlayer) return S.ytPlayer;
      var host = document.getElementById('ytHost');
      if (!host) {
        host = document.createElement('div');
        host.id = 'ytHost';
        host.style.cssText = 'position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0;pointer-events:none';
        host.innerHTML = '<div id="ytPlayerFrame"></div>';
        document.body.appendChild(host);
      }
      return new Promise(function (resolve) {
        S.ytPlayer = new YT.Player('ytPlayerFrame', {
          width: 1, height: 1, videoId: '',
          playerVars: { autoplay: 0, controls: 0, disablekb: 1, rel: 0, modestbranding: 1, playsinline: 1, origin: location.origin },
          events: {
            onReady: function () { S.ytReady = true; resolve(S.ytPlayer); },
            onStateChange: onYouTubeStateChange,
            onError: onYouTubeError
          }
        });
        setTimeout(function () { resolve(S.ytPlayer); }, 8000);
      });
    });
    return S.ytPlayerPromise;
  }

  function onYouTubeStateChange(e) {
    if (!S.ytMode) return;
    var YT = window.YT;
    if (!YT || !YT.PlayerState) return;
    if (e.data === YT.PlayerState.PLAYING) {
      S.playing = true;
      clearInterval(S.ytPoll);
      S.ytPoll = setInterval(updateUI, 250);
      updateUI(); updateMediaSession();
    } else if (e.data === YT.PlayerState.PAUSED) {
      S.playing = false; clearInterval(S.ytPoll); updateUI(); updateMediaSession();
    } else if (e.data === YT.PlayerState.ENDED) {
      S.playing = false; clearInterval(S.ytPoll); finishTrack();
    }
  }

  function onYouTubeError() {
    if (S.ytMode) {
      showError('Этот ролик заблокирован YouTube в вашем регионе. Включите системный VPN и нажмите play снова.');
    }
  }

  function stopYouTube() {
    clearInterval(S.ytPoll); S.ytPoll = null;
    if (S.ytPlayer && S.ytReady) {
      try { S.ytPlayer.stopVideo(); } catch (e) {}
    }
  }

  async function playYouTube(track) {
    var p = await ensureYouTubePlayer();
    if (!p || !S.ytReady) throw new Error('YouTube IFrame API недоступен');
    S.ytMode = true;
    p.loadVideoById({ videoId: track.youtube.id, startSeconds: S.offset || 0 });
    try { p.setPlaybackRate(S.speed); } catch (e) {}
    try { p.setVolume(Math.round(S.volume * 100)); } catch (e) {}
  }
  function showError(text) {
    els.trackMeta.textContent = text;
    els.trackMeta.classList.add('error');
  }

  // --- Фоновое воспроизведение (iPhone) -----------------------------------

  function initAudioSession() {
    if (!('audioSession' in navigator)) return;
    try { navigator.audioSession.type = 'playback'; } catch (e) {}
    if (S.audioSessionBound) return;
    S.audioSessionBound = true;
    try {
      navigator.audioSession.addEventListener('statechange', function () {
        var st = navigator.audioSession.state;
        if (st === 'interrupted') {
          if (S.audio) { S.playing = false; updateUI(); updateMediaSession(); }
        } else if (st === 'active' && S.ctx && S.ctx.state !== 'running') {
          S.ctx.resume().catch(function () {});
        }
      });
    } catch (e) {}
  }

  function applyBgMode() {
    var on = !!S.bgMode;
    if (els.bgMode) els.bgMode.checked = on;
    if (els.eqCard) els.eqCard.classList.toggle('eq-off', on);
    if (els.eqOffNote) els.eqOffNote.classList.toggle('hidden', !on);
    // Не 'bg-mode': этот класс есть у строки-переключателя, и правило
    // .bg-mode { display: none } скрывало весь body на iPhone.
    document.body.classList.toggle('bg-on', on);
    updateUI();
  }

  // Переключение маршрута: <audio> напрямую (фон) или через Web Audio (EQ).
  // MediaElementSource нельзя отвязать от элемента, поэтому создаём новый.
  function setBgMode(on) {
    on = !!on;
    if (S.bgMode === on) return;
    var wasStream = !!(S.streamMode && S.audio);
    var wasPlaying = S.playing;
    var pos = wasStream ? (S.audio.currentTime || 0) : (S.offset || 0);

    S.bgMode = on;
    saveSettings();
    applyBgMode();

    if (!wasStream) {
      if (S.audio) { try { S.audio.pause(); } catch (e) {} }
      try { if (S.audioNode) S.audioNode.disconnect(); } catch (e) {}
      S.audio = null;
      S.audioNode = null;
      S.streamMode = false;
      S.offset = pos;
      renderTrackInfo();
      updateUI();
      return;
    }

    try { S.audio.pause(); } catch (e) {}
    try { S.audio.removeAttribute('src'); S.audio.load(); } catch (e) {}
    try { if (S.audioNode) S.audioNode.disconnect(); } catch (e) {}
    S.audio = null;
    S.audioNode = null;
    S.streamMode = false;
    S.offset = pos;
    S.playing = false;
    renderTrackInfo();
    if (wasPlaying) play();
    else updateUI();
  }

  // --- Web Audio: многополосный EQ → лимитер → громкость --

  function initAudio() {
    if (S.ctx) return S.ctx;
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) { showError('Браузер не поддерживает Web Audio'); return null; }
    var ctx = new AC({ latencyHint: 'interactive' });
    S.ctx = ctx;

    // Лимитер с lookahead: при плоском EQ почти не вмешивается, но не даёт
    // поднятым полосам уйти в клиппинг.
    S.limiter = ctx.createDynamicsCompressor();
    S.limiter.threshold.value = -1.5;
    S.limiter.knee.value = 0;
    S.limiter.ratio.value = 20;
    S.limiter.attack.value = 0.001;
    S.limiter.release.value = 0.12;

    // Последняя страховка: линейная до 0.95, мягкое насыщение выше.
    S.softClip = ctx.createWaveShaper();
    S.softClip.oversample = '4x';
    var curve = new Float32Array(4096);
    for (var i = 0; i < curve.length; i++) {
      var x = i / (curve.length - 1) * 2 - 1;
      var a = Math.abs(x);
      curve[i] = a <= 0.95 ? x
        : Math.sign(x) * (0.95 + 0.05 * Math.tanh((a - 0.95) / 0.05));
    }
    S.softClip.curve = curve;

    S.master = ctx.createGain();
    S.limiter.connect(S.softClip);
    S.softClip.connect(S.master);
    S.master.connect(ctx.destination);

    rebuildFilters();
    applyAudioSettings();
    if (S.audio) attachAudioNode();
    return ctx;
  }

  function rebuildFilters() {
    if (!S.ctx) return;
    S.filters.forEach(function (f) { try { f.disconnect(); } catch (e) {} });

    var freqs = S.bandFreqs;
    var q = S.bandCount === 31 ? 4.3 : (S.bandCount === 15 ? 2.7 : 1.4);
    S.filters = freqs.map(function (f, i) {
      var b = S.ctx.createBiquadFilter();
      b.type = i === 0 ? 'lowshelf' : i === freqs.length - 1 ? 'highshelf' : 'peaking';
      b.frequency.value = f;
      if (b.type === 'peaking') b.Q.value = q;
      return b;
    });

    var node = S.filters[0];
    for (var j = 1; j < S.filters.length; j++) {
      node.connect(S.filters[j]);
      node = S.filters[j];
    }
    node.connect(S.limiter);
    if (S.source) {
      try { S.source.disconnect(); } catch (e) {}
      S.source.connect(S.filters[0]);
    }
    if (S.audioNode) {
      try { S.audioNode.disconnect(); } catch (e) {}
      S.audioNode.connect(S.filters[0]);
    }
    applyAudioSettings();
  }

  function applyAudioSettings() {
    // В фоновом режиме звук идёт напрямую через <audio>, без Web Audio.
    if (S.audio && S.bgMode) {
      try { S.audio.volume = S.volume; } catch (e) {}
    }
    if (!S.ctx) return;
    var t = S.ctx.currentTime;
    S.master.gain.setTargetAtTime(S.volume, t, 0.01);
    S.filters.forEach(function (f, i) {
      f.gain.setTargetAtTime(S.eq[i] || 0, t, 0.01);
    });
  }

  function sourceRate() { return S.speed; }

  function connectSource(src) {
    if (!S.filters.length) rebuildFilters();
    try { src.disconnect(); } catch (e) {}
    src.connect(S.filters[0]);
  }

  function stopSource() {
    if (S.source) {
      var src = S.source;
      S.source = null;
      try { src.onended = null; } catch (e) {}
      try { src.stop(0); } catch (e) {}
      try { src.disconnect(); } catch (e) {}
    }

  }

  function stopAll() {
    S.loadSeq++;
    S.starting = false;
    stopSource();
    S.playing = false;
  }

  // --- Потоковое воспроизведение YouTube через <audio> ---------------------
  // Длинные миксы нельзя целиком декодировать в AudioBuffer (это гигабайты
  // памяти), поэтому играем поток и заводим его в тот же EQ через
  // MediaElementSource.

  function attachAudioNode() {
    if (S.bgMode) return;
    if (!S.ctx || !S.audio) return;
    if (!S.audioNode) {
      try { S.audioNode = S.ctx.createMediaElementSource(S.audio); } catch (e) { return; }
    }
    if (!S.filters.length) rebuildFilters();
    try { S.audioNode.disconnect(); } catch (e) {}
    S.audioNode.connect(S.filters[0]);
  }

  function ensureAudioElement() {
    if (S.audio) return S.audio;
    var a = new Audio();
    a.preload = 'auto';
    a.setAttribute('playsinline', '');
    // Для Web Audio (EQ) нужен CORS-доступ к аудио. В фоновом режиме
    // элемент играет напрямую, поэтому CORS не требуется.
    if (!S.bgMode) { try { a.crossOrigin = 'anonymous'; } catch (e) {} }
    S.audio = a;
    if (location.hash === '#debug') window.__audio = a;

    a.addEventListener('playing', function () {
      if (S.audio !== a || !S.streamMode) return;
      S.playing = true;
      updateUI(); updateMediaSession();
    });
    a.addEventListener('pause', function () {
      if (S.audio !== a || !S.streamMode) return;
      S.playing = false;
      updateUI(); updateMediaSession();
    });
    a.addEventListener('ended', function () {
      if (S.audio !== a || !S.streamMode) return;
      finishTrack();
    });
    a.addEventListener('timeupdate', function () {
      if (S.audio === a && S.streamMode && !scrubbing) updateUI();
    });
    a.addEventListener('loadedmetadata', function () {
      if (S.audio !== a || !S.streamMode) return;
      var t = currentTrack();
      if (t && t.youtube && isFinite(a.duration) && a.duration > 0) {
        t.youtube.durationSec = Math.round(a.duration);
        renderTrackInfo(); updateUI();
      }
    });
    a.addEventListener('error', function () {
      if (S.audio !== a || !S.streamMode) return;
      S.playing = false;
      showError('Не удалось воспроизвести поток: ' + (a.error ? a.error.message : 'ошибка сети'));
      updateUI();
    });

    if (S.ctx && !S.bgMode) attachAudioNode();
    return a;
  }

  function stopStream() {
    S.streamMode = false;
    if (S.audio) {
      try { S.audio.pause(); } catch (e) {}
      try { S.audio.removeAttribute('src'); S.audio.load(); } catch (e) {}
      try { delete S.audio.dataset.videoId; } catch (e) {}
    }
  }

  function waitForPlayback(a, timeoutMs) {
    return new Promise(function (resolve, reject) {
      var done = false;
      function cleanup() {
        a.removeEventListener('playing', ok);
        a.removeEventListener('error', bad);
        clearTimeout(timer);
      }
      function ok() { if (!done) { done = true; cleanup(); resolve(); } }
      function bad() { if (!done) { done = true; cleanup(); reject(new Error('поток недоступен')); } }
      var timer = setTimeout(function () { if (!done) { done = true; cleanup(); resolve(); } }, timeoutMs);
      a.addEventListener('playing', ok);
      a.addEventListener('error', bad);
    });
  }

  function setStreamRate(rate) {
    if (!S.audio) return;
    // Скорость должна менять и тон (как у AudioBufferSourceNode),
    // поэтому отключаем сохранение высоты тона.
    try { S.audio.preservesPitch = false; } catch (e) {}
    try { S.audio.mozPreservesPitch = false; } catch (e) {}
    try { S.audio.webkitPreservesPitch = false; } catch (e) {}
    try { S.audio.playbackRate = rate; } catch (e) {}
  }

  async function startStreamPlayback(track, token) {
    var a = ensureAudioElement();
    if (!S.bgMode) attachAudioNode();
    stopSource();
    S.streamMode = true;

    var urls = S.cloud
      ? cloudStreamCandidates(track.youtube.id, track.youtube.region)
      : ['/api/stream?id=' + encodeURIComponent(track.youtube.id)];

    var currentSrc = a.getAttribute('src') || '';
    var same = a.dataset.videoId === track.youtube.id && currentSrc &&
      urls.indexOf(currentSrc) >= 0 && a.dataset.failedUrl !== currentSrc;

    setStreamRate(sourceRate());
    // В режиме EQ громкостью управляет master-gain, в фоне — сам элемент.
    a.volume = S.bgMode ? S.volume : 1;

    if (same) {
      if (S.offset > 0) {
        try { a.currentTime = S.offset; } catch (e) {}
      }
      if (token !== S.loadSeq || currentTrack() !== track) return;
      var startedSame = waitForPlayback(a, 45000);
      var pSame = a.play();
      if (pSame && pSame.catch) pSame.catch(function () {});
      await startedSame;
      if (token !== S.loadSeq || currentTrack() !== track) return;
      S.playing = !a.paused;
      return;
    }

    // Если предыдущая попытка упала, начинаем со следующего зеркала.
    var startIdx = 0;
    if (currentSrc) {
      var at = urls.indexOf(currentSrc);
      if (at >= 0) startIdx = at + (a.dataset.failedUrl === currentSrc ? 1 : 0);
    }

    var lastErr = null;
    for (var i = 0; i < urls.length; i++) {
      var url = urls[(startIdx + i) % urls.length];
      a.dataset.videoId = track.youtube.id;
      a.dataset.streamUrl = url;
      a.src = url;
      try { a.load(); } catch (e) {}
      setStreamRate(sourceRate());
      a.volume = S.bgMode ? S.volume : 1;
      if (S.offset > 0) {
        try { a.currentTime = S.offset; } catch (e) {}
      }
      if (token !== S.loadSeq || currentTrack() !== track) return;

      try {
        var started = waitForPlayback(a, 45000);
        var p = a.play();
        if (p && p.catch) p.catch(function () {});
        await started;
        if (token !== S.loadSeq || currentTrack() !== track) return;
        delete a.dataset.failedUrl;
        S.playing = !a.paused;
        return;
      } catch (e) {
        lastErr = e;
        a.dataset.failedUrl = url;
        try { a.pause(); } catch (e2) {}
      }
    }
    throw lastErr || new Error('поток недоступен');
  }


  function currentPos() {
    var track = currentTrack();
    if (S.streamMode && S.audio) {
      return S.audio.currentTime || 0;
    }
    if (S.ytMode && S.ytPlayer && S.ytReady) {
      try { return S.ytPlayer.getCurrentTime() || 0; } catch (e) {}
    }
    var buffer = currentBuffer();
    if (!buffer) return 0;
    if (!S.playing || !S.ctx || !S.source) return S.offset;
    return Math.min(buffer.duration, S.offset + Math.max(0, S.ctx.currentTime - S.anchor) * sourceRate());
  }

  async function ensureBuffer(track) {
    if (track.buffer) return track.buffer;
    var ctx = initAudio();
    if (!ctx) throw new Error('Web Audio недоступен');
    var bytes;
    if (track.source === 'youtube') {
      var streamUrl = S.cloud
        ? cloudStreamUrl(track.youtube.id, track.youtube.region)
        : '/api/stream?id=' + encodeURIComponent(track.youtube.id);
      var res = await fetch(streamUrl);
      if (!res.ok) {
        var text = await res.text();
        var msg = text;
        try { msg = JSON.parse(text).error || text; } catch (e) {}
        throw new Error(msg);
      }
      bytes = await res.arrayBuffer();
    } else if (track.file) {
      bytes = await track.file.arrayBuffer();
    } else {
      throw new Error('Нет источника аудио');
    }
    track.buffer = await decode(ctx, bytes);
    return track.buffer;
  }

  async function findAlternative(track) {
    try {
      var title = track.name || (track.youtube && track.youtube.title) || '';
      var channel = (track.youtube && track.youtube.channel) || '';
      if (S.cloud) {
        // В облаке ищем другую загрузку того же трека через то же зеркало.
        var queries = [];
        if (title) queries.push(title);
        if (channel && title) queries.push(channel + ' ' + title);
        for (var qi = 0; qi < queries.length; qi++) {
          var found = await cloudSearch(queries[qi], 12);
          var list = (found && found.items) || [];
          for (var i = 0; i < list.length; i++) {
            if (list[i] && list[i].id && list[i].id !== track.youtube.id) return list[i];
          }
        }
        return null;
      }
      var q = new URLSearchParams({
        id: track.youtube.id,
        title: title,
        channel: channel
      });
      var res = await fetch('/api/alternatives?' + q.toString());
      if (!res.ok) return null;
      var data = await res.json();
      return (data.items && data.items[0]) || null;
    } catch (e) {
      return null;
    }
  }

  function applyAlternative(track, alt) {
    if (!track.alternativeOf) {
      track.alternativeOf = { id: track.youtube.id, title: track.name };
    }
    track.youtube.id = alt.id;
    track.youtube.title = alt.title || track.youtube.title;
    track.youtube.channel = alt.channel || track.youtube.channel;
    track.youtube.thumbnail = alt.thumbnail || track.youtube.thumbnail;
    track.youtube.durationSec = alt.durationSec || track.youtube.durationSec;
    track.name = alt.title || track.name;
    track.buffer = null;
  }

  async function playBuffer(track, ctx, token) {
    els.trackMeta.textContent = 'Декодирую файл…';
    els.trackMeta.classList.remove('error');
    await ensureBuffer(track);
    if (token !== S.loadSeq || currentTrack() !== track || !track.buffer) return;

    if (S.offset >= track.buffer.duration - 0.02) S.offset = 0;

    var src = ctx.createBufferSource();
    src.buffer = track.buffer;
    src.playbackRate.value = sourceRate();
    S.source = src;
    connectSource(src);

    S.playing = true;
    S.anchor = ctx.currentTime + 0.04;
    src.onended = function () {
      if (S.source === src && S.playing) finishTrack();
    };
    src.start(S.anchor, S.offset);
  }

  async function play() {
    if (S.starting || S.playing) return;
    var track = currentTrack();
    if (!track) { els.searchInput.focus(); return; }
    initAudioSession();
    // В фоновом режиме YouTube-поток играет напрямую, Web Audio не нужен.
    var needCtx = track.source !== 'youtube' || !S.bgMode;
    var ctx = needCtx ? initAudio() : null;
    if (needCtx && !ctx) return;

    S.starting = true;
    var token = ++S.loadSeq;
    try {
      if (ctx) {
        await ctx.resume().catch(function () {});
        if (S.master) S.master.gain.setTargetAtTime(S.volume, ctx.currentTime, 0.01);
      }
      stopYouTube();
      S.ytMode = false;

      if (track.source === 'youtube') {
        els.trackMeta.textContent = 'Загружаю поток с YouTube…';
        els.trackMeta.classList.remove('error');
        try {
          await startStreamPlayback(track, token);
        } catch (streamErr) {
          if (token !== S.loadSeq || currentTrack() !== track) return;
          // Поток из региона не сработал — ищем доступную альтернативу.
          els.trackMeta.textContent = 'Поток недоступен. Ищу доступную загрузку…';
          var alt = null;
          try { alt = await findAlternative(track); } catch (e) {}
          if (token !== S.loadSeq || currentTrack() !== track) return;
          if (alt) {
            console.warn('Using playable alternative:', alt.id, alt.title);
            applyAlternative(track, alt);
            try {
              await startStreamPlayback(track, token);
            } catch (e2) {
              alt = null;
            }
          }
          if (!alt) {
            stopStream();
            els.trackMeta.textContent = 'Поток недоступен, включаю YouTube-плеер…';
            els.trackMeta.classList.remove('error');
            await playYouTube(track);
          }
        }
      } else {
        await playBuffer(track, ctx, token);
      }

      if (token !== S.loadSeq || currentTrack() !== track) return;
      renderTrackInfo();
      updateUI();
      updateMediaSession();
    } catch (err) {
      if (token === S.loadSeq) {
        var msg = String((err && err.message) || err);
        if (/blocked|unavailable|недоступ|заблок|blocked it/i.test(msg)) {
          showError('Ролик недоступен. Попробуйте другой результат или включите VPN.');
        } else {
          showError(msg);
        }
      }
    } finally {
      S.starting = false;
      updateUI();
    }
  }

  function pause() {
    if (S.streamMode && S.audio) {
      S.offset = S.audio.currentTime || 0;
      try { S.audio.pause(); } catch (e) {}
      S.playing = false;
      updateUI(); updateMediaSession();
      return;
    }
    if (S.ytMode && S.ytPlayer && S.ytReady) {
      try { S.ytPlayer.pauseVideo(); } catch (e) {}
      S.playing = false; updateUI(); updateMediaSession();
      return;
    }
    if (!S.playing) return;
    var pos = currentPos();
    stopAll();
    var buffer = currentBuffer();
    S.offset = buffer && pos >= buffer.duration ? 0 : pos;
    updateUI();
    updateMediaSession();
  }

  function togglePlay() { S.playing ? pause() : play(); }

  function stop() {
    stopYouTube();
    S.ytMode = false;
    stopStream();
    stopAll();
    S.offset = 0;
    updateUI();
    updateMediaSession();
  }

  function finishTrack() {
    stopYouTube();
    S.ytMode = false;
    stopStream();
    stopAll();
    if (S.index >= 0 && S.index < S.tracks.length - 1) {
      selectTrack(S.index + 1, true);
    } else {
      S.offset = 0;
      updateUI();
      updateMediaSession();
    }
  }

  function seekTo(sec) {
    if (S.streamMode && S.audio) {
      var sdur = isFinite(S.audio.duration) ? S.audio.duration : 0;
      var starget = clamp(sec, 0, sdur || sec);
      try { S.audio.currentTime = starget; } catch (e) {}
      S.offset = starget;
      updateUI();
      return;
    }
    if (S.ytMode && S.ytPlayer && S.ytReady) {
      var dur = 0;
      try { dur = S.ytPlayer.getDuration() || 0; } catch (e) {}
      var target = clamp(sec, 0, dur || sec);
      try { S.ytPlayer.seekTo(target, true); } catch (e) {}
      S.offset = target;
      updateUI();
      return;
    }
    var buffer = currentBuffer();
    if (!buffer) return;
    var wasPlaying = S.playing;
    stopAll();
    S.offset = clamp(sec, 0, buffer.duration);
    if (wasPlaying) play();
    updateUI();
  }

  function reanchor() {
    if (S.streamMode && S.audio) {
      setStreamRate(sourceRate());
      return;
    }
    if (S.ytMode && S.ytPlayer && S.ytReady) {
      try { S.ytPlayer.setPlaybackRate(S.speed); } catch (e) {}
      try { S.ytPlayer.setVolume(Math.round(S.volume * 100)); } catch (e) {}
      return;
    }
    if (!S.playing || !S.ctx || !S.source) return;
    var pos = currentPos();
    S.offset = pos;
    S.anchor = S.ctx.currentTime;
    S.source.playbackRate.setTargetAtTime(sourceRate(), S.ctx.currentTime, 0.01);
  }

  function selectTrack(i, autoplay) {
    stopYouTube();
    S.ytMode = false;
    stopStream();
    stopAll();
    if (!S.tracks.length) { S.index = -1; renderTrackInfo(); renderQueue(); updateUI(); return; }
    S.index = (i + S.tracks.length) % S.tracks.length;
    S.offset = 0;
    renderTrackInfo();
    renderQueue();
    updateUI();
    updateMediaSession();
    if (autoplay) play();
  }

  function stepTrack(dir) {
    if (!S.tracks.length) return;
    var wasPlaying = S.playing;
    selectTrack(S.index + dir, wasPlaying);
  }

  // --- Поиск и плейлисты --------------------------------------------------

  function makeTrack(item) {
    return {
      uid: uid(),
      name: item.title || 'Без названия',
      source: 'youtube',
      buffer: null,
      youtube: {
        id: item.id,
        title: item.title || '',
        channel: item.channel || '',
        durationSec: Number(item.durationSec) || 0,
        thumbnail: item.thumbnail || '',
        views: Number(item.views) || 0,
        region: item.region || ''
      }
    };
  }

  function playlistItemFromResult(item) {
    return {
      uid: uid(),
      id: item.id,
      title: item.title,
      channel: item.channel || '',
      durationSec: Number(item.durationSec) || 0,
      thumbnail: item.thumbnail || '',
      views: Number(item.views) || 0,
      region: item.region || ''
    };
  }

  function loadPlaylists() {
    try {
      var raw = localStorage.getItem(PLAY_KEY);
      if (raw) {
        var parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length) S.playlists = parsed;
      }
    } catch (e) {}
    if (!S.playlists.length) S.playlists = [{ id: uid(), name: 'Мой плейлист', tracks: [] }];
    try {
      var settings = JSON.parse(localStorage.getItem(STORE_KEY) || '{}');
      if (settings.activePlaylistId) S.activePlaylistId = settings.activePlaylistId;
    } catch (e) {}
    var found = S.playlists.some(function (p) { return p.id === S.activePlaylistId; });
    if (!found) S.activePlaylistId = S.playlists[0].id;
  }

  function savePlaylists() {
    try { localStorage.setItem(PLAY_KEY, JSON.stringify(S.playlists)); } catch (e) {}
    saveSettings();
  }

  function renderPlaylists() {
    els.playlistTabs.innerHTML = '';
    S.playlists.forEach(function (pl) {
      var b = document.createElement('button');
      b.type = 'button';
      b.textContent = pl.name + ' (' + pl.tracks.length + ')';
      if (pl.id === S.activePlaylistId) b.className = 'active';
      b.addEventListener('click', function () {
        S.activePlaylistId = pl.id;
        saveSettings();
        renderPlaylists();
      });
      els.playlistTabs.appendChild(b);
    });

    els.addTarget.innerHTML = '';
    S.playlists.forEach(function (pl) {
      var o = document.createElement('option');
      o.value = pl.id;
      o.textContent = pl.name;
      els.addTarget.appendChild(o);
    });
    if (activePlaylist()) els.addTarget.value = activePlaylist().id;

    els.playlistItems.innerHTML = '';
    var pl = activePlaylist();
    if (!pl || !pl.tracks.length) {
      var empty = document.createElement('div');
      empty.className = 'empty';
      empty.textContent = 'Пусто. Добавляйте треки кнопкой + в результатах поиска.';
      els.playlistItems.appendChild(empty);
      return;
    }

    pl.tracks.forEach(function (item, i) {
      var row = document.createElement('div');
      row.className = 'pl-item';
      var title = document.createElement('button');
      title.type = 'button';
      title.className = 'pl-title';
      title.textContent = (i + 1) + '. ' + item.title;
      var cur = currentTrack();
      if (cur && cur.youtube && cur.youtube.id === item.id) title.className += ' active';
      title.title = item.title + (item.channel ? ' — ' + item.channel : '');
      title.addEventListener('click', function () { playPlaylistItem(i); });
      row.appendChild(title);



      [['▲', function () { movePlaylistItem(i, -1); }],
       ['▼', function () { movePlaylistItem(i, 1); }],
       ['×', function () { removePlaylistItem(i); }]].forEach(function (spec) {
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = spec[0];
        btn.addEventListener('click', spec[1]);
        row.appendChild(btn);
      });
      els.playlistItems.appendChild(row);
    });
  }

  function movePlaylistItem(i, dir) {
    var pl = activePlaylist();
    if (!pl) return;
    var j = i + dir;
    if (j < 0 || j >= pl.tracks.length) return;
    var tmp = pl.tracks[i];
    pl.tracks[i] = pl.tracks[j];
    pl.tracks[j] = tmp;
    savePlaylists();
    renderPlaylists();
  }

  function removePlaylistItem(i) {
    var pl = activePlaylist();
    if (!pl) return;
    pl.tracks.splice(i, 1);
    savePlaylists();
    renderPlaylists();
  }

  function playPlaylistItem(i) {
    var pl = activePlaylist();
    if (!pl || !pl.tracks[i]) return;
    var item = pl.tracks[i];
    var found = -1;
    for (var k = 0; k < S.tracks.length; k++) {
      if (S.tracks[k].youtube && S.tracks[k].youtube.id === item.id) { found = k; break; }
    }
    if (found < 0) {
      S.tracks.push(makeTrack(item));
      found = S.tracks.length - 1;
    }
    selectTrack(found, true);
  }

  function addToPlaylist(item, targetId) {
    var pl = null;
    for (var i = 0; i < S.playlists.length; i++) {
      if (S.playlists[i].id === targetId) pl = S.playlists[i];
    }
    if (!pl) pl = activePlaylist();
    if (!pl) return;
    for (var j = 0; j < pl.tracks.length; j++) {
      if (pl.tracks[j].id === item.id) { setStatus('Уже есть в «' + pl.name + '»'); return; }
    }
    pl.tracks.push(playlistItemFromResult(item));
    savePlaylists();
    renderPlaylists();
    setStatus('Добавлено в «' + pl.name + '»');
  }

  function playResult(item) {
    S.tracks.push(makeTrack(item));
    selectTrack(S.tracks.length - 1, true);
  }

  function queueAllResults() {
    if (!S.results.length) return;
    S.tracks = S.results.map(makeTrack);
    selectTrack(0, true);
    setStatus('В очереди ' + S.tracks.length + ' треков');
  }

  function playWholePlaylist() {
    var pl = activePlaylist();
    if (!pl || !pl.tracks.length) { setStatus('Плейлист пуст'); return; }
    S.tracks = pl.tracks.map(makeTrack);
    selectTrack(0, true);
  }

  function saveCurrentToPlaylist() {
    var t = currentTrack();
    if (!t || !t.youtube) { setStatus('Текущий трек — локальный файл'); return; }
    addToPlaylist(t.youtube, (activePlaylist() || {}).id);
  }

  async function runSearch(query) {
    query = String(query || '').trim();
    if (!query) return;
    setStatus('Ищу…');
    els.results.innerHTML = '';
    S.results = [];
    els.queueAllBtn.classList.add('hidden');
    try {
      await detectBackend();
      if (S.cloud) {
        var cloud = await cloudSearch(query, 40);
        S.results = cloud.items || [];
        renderResults();
        setStatus((cloud.engine || 'облако') + ' · найдено ' + S.results.length);
        return;
      }
      var params = new URLSearchParams({ q: query, limit: '40' });
      var res = await fetch('/api/search?' + params.toString());
      var data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Ошибка поиска');
      S.results = data.items || [];
      renderResults();
      setStatus((data.engine || 'YouTube') + ' · найдено ' + (data.total || S.results.length));
    } catch (err) {
      setStatus('Ошибка поиска: ' + String((err && err.message) || err) +
        (S.cloud ? '' : '. Запустите npm start.'));
    }
  }

  function renderResults() {
    els.results.innerHTML = '';
    S.results.forEach(function (item) {
      var li = document.createElement('li');
      var img = document.createElement('img');
      img.className = 'result-thumb';
      img.alt = '';
      img.src = item.thumbnail || 'https://i.ytimg.com/vi/' + item.id + '/mqdefault.jpg';
      li.appendChild(img);

      var body = document.createElement('div');
      body.className = 'result-body';
      var title = document.createElement('div');
      title.className = 'result-title';
      title.textContent = item.title;
      title.title = item.title;
      var meta = document.createElement('div');
      meta.className = 'result-meta';
      meta.textContent = (item.channel || '') + ' · ' + fmtTime(item.durationSec || 0) +
        (item.views ? ' · ' + fmtViews(item.views) : '') +
        (item.region ? ' · регион' : '');
      body.appendChild(title);
      body.appendChild(meta);
      li.appendChild(body);

      var actions = document.createElement('div');
      actions.className = 'result-actions';
      var play = document.createElement('button');
      play.type = 'button';
      play.textContent = '▶';
      play.title = 'Слушать';
      play.addEventListener('click', function () { playResult(item); });
      var add = document.createElement('button');
      add.type = 'button';
      add.textContent = '+';
      add.title = 'Добавить в плейлист';
      add.addEventListener('click', function () { addToPlaylist(item, els.addTarget.value); });
      actions.appendChild(play);
      actions.appendChild(add);
      li.appendChild(actions);
      els.results.appendChild(li);
    });
    if (S.results.length) els.queueAllBtn.classList.remove('hidden');
  }

  function initStatus() {
    detectBackend().then(function (d) {
      els.searchEngine.textContent = d.searchEngine || 'YouTube';
      document.body.classList.toggle('cloud', !!S.cloud);
      if (S.cloud) loadCloudExtras();
      if (els.helpMode) {
        els.helpMode.innerHTML = S.cloud
          ? '<b>Облачный режим.</b> Компьютер не нужен: поиск и звук идут напрямую с публичного зеркала YouTube. Откройте ссылку на телефоне и добавьте её на домашний экран.'
          : '<b>Локальный режим.</b> Поиск и звук идут через сервер на этом компьютере.';
      }
    });
  }

  // --- Файлы --------------------------------------------------------------

  function decode(ctx, arr) {
    return new Promise(function (resolve, reject) {
      var done = false;
      function ok(b) { if (!done) { done = true; resolve(b); } }
      function bad(e) { if (!done) { done = true; reject(e); } }
      var p;
      try { p = ctx.decodeAudioData(arr, ok, bad); } catch (e) { bad(e); return; }
      if (p && typeof p.then === 'function') p.then(ok, bad);
    });
  }

  els.fileInput.addEventListener('change', function (e) {
    var files = Array.prototype.slice.call(e.target.files || []);
    e.target.value = '';
    if (!files.length) return;
    var ctx = initAudio();
    if (!ctx) return;
    var hadTrack = S.index >= 0;
    els.trackMeta.textContent = 'Загружаю и декодирую…';
    (async function () {
      var added = 0;
      for (var i = 0; i < files.length; i++) {
        try {
          var buf = await decode(ctx, await files[i].arrayBuffer());
          S.tracks.push({ uid: uid(), name: files[i].name, source: 'file', file: files[i], buffer: buf });
          added++;
        } catch (err) {
          console.warn('Не удалось прочитать файл', files[i].name, err);
        }
      }
      if (!added) { showError('Не удалось прочитать ни одного файла'); return; }
      renderQueue();
      if (!hadTrack) selectTrack(0, false);
      else renderTrackInfo();
      setStatus('Загружено файлов: ' + added);
    })();
  });

  // --- Эквалайзер ---------------------------------------------------------

  function interpolateCurve(values, fromFreqs, toFreqs) {
    return toFreqs.map(function (f) {
      if (f <= fromFreqs[0]) return Math.round(values[0]);
      var last = fromFreqs.length - 1;
      if (f >= fromFreqs[last]) return Math.round(values[last]);
      for (var i = 0; i < last; i++) {
        if (fromFreqs[i] <= f && f <= fromFreqs[i + 1]) {
          var t = (Math.log(f) - Math.log(fromFreqs[i])) /
                  (Math.log(fromFreqs[i + 1]) - Math.log(fromFreqs[i]));
          return Math.round(values[i] * (1 - t) + values[i + 1] * t);
        }
      }
      return 0;
    });
  }

  function presetForCount(name, count) {
    var base = PRESETS_10[name] || PRESETS_10.flat;
    if (count === 10) return base.slice();
    return interpolateCurve(base, FREQ_SETS[10], FREQ_SETS[count]);
  }

  function buildBands() {
    els.eqBands.innerHTML = '';
    S.bandInputs = [];
    S.bandVals = [];
    els.eqSub.textContent = S.bandCount + ' полос · −12…+12 дБ · лимитер включён';

    S.bandFreqs.forEach(function (f, i) {
      var band = document.createElement('div');
      band.className = 'band';
      var vertical = document.createElement('div');
      vertical.className = 'vertical';
      var input = document.createElement('input');
      input.type = 'range';
      input.className = 'vertical-range';
      input.min = '-12'; input.max = '12'; input.step = '1'; input.value = String(S.eq[i] || 0);
      input.setAttribute('aria-label', labelFreq(f) + ' Гц');
      vertical.appendChild(input);

      var freq = document.createElement('span');
      freq.className = 'band-freq';
      freq.textContent = labelFreq(f);
      var val = document.createElement('span');
      val.className = 'band-value';
      val.textContent = fmtDb(S.eq[i] || 0);

      band.appendChild(vertical);
      band.appendChild(freq);
      band.appendChild(val);
      els.eqBands.appendChild(band);
      S.bandInputs.push(input);
      S.bandVals.push(val);

      input.addEventListener('input', function () {
        if (S.restoring) return;
        S.eq[i] = Number(input.value);
        S.preset = 'custom';
        els.preset.value = 'custom';
        val.textContent = fmtDb(S.eq[i]);
        applyAudioSettings();
        saveSettings();
      });
    });
  }

  function renderTrackInfo() {
    var t = currentTrack();
    els.cover.innerHTML = '';
    els.trackMeta.classList.remove('error');
    if (!t) {
      els.trackName.textContent = 'Трек не загружен';
      els.trackMeta.textContent = 'Найдите трек выше или загрузите файл';
      els.sourceBadge.textContent = '';
      els.cover.textContent = '♪';
      document.title = 'Музыкальный плеер — поиск YouTube, EQ, скорость';
      renderMini();
      return;
    }
    els.trackName.textContent = t.name;
    els.sourceBadge.textContent = t.source === 'youtube' ? 'YouTube' : 'файл';
    var b = t.buffer;
    if (t.source === 'youtube') {
      if (S.streamMode && S.audio && currentTrack() === t) {
        var sdur = isFinite(S.audio.duration) ? S.audio.duration : 0;
        els.trackMeta.textContent = (t.youtube.channel || 'YouTube') + ' · ' +
          (S.bgMode ? 'поток (фон)' : 'поток') + ' · ' +
          fmtTime(sdur || (t.youtube.durationSec || 0));
      } else if (S.ytMode && currentTrack() === t) {
        var dur = 0;
        try { dur = S.ytPlayer && S.ytReady ? (S.ytPlayer.getDuration() || 0) : 0; } catch (e) {}
        els.trackMeta.textContent = (t.youtube.channel || 'YouTube') + ' · YouTube-плеер · ' +
          fmtTime(dur || (t.youtube.durationSec || 0));
      } else {
        els.trackMeta.textContent = (t.youtube.channel || 'YouTube') + ' · ' +
          (b ? Math.round(b.sampleRate / 1000) + ' кГц · ' : '') +
          fmtTime(b ? b.duration : (t.youtube.durationSec || 0));
      }
      if (t.alternativeOf) els.trackMeta.textContent += ' · альтернативная загрузка';
      if (t.youtube.thumbnail) {
        var img = document.createElement('img');
        img.alt = '';
        img.src = t.youtube.thumbnail;
        img.onerror = function () { els.cover.textContent = '♪'; };
        els.cover.appendChild(img);
      } else {
        els.cover.textContent = '♪';
      }
    } else {
      els.trackMeta.textContent = b
        ? b.numberOfChannels + ' кан. · ' + Math.round(b.sampleRate / 1000) + ' кГц · ' + fmtTime(b.duration)
        : 'файл';
      els.cover.textContent = '♪';
    }
    document.title = t.name + ' — YouTube EQ';
    renderMini();
  }

  function renderQueue() {
    els.playlist.innerHTML = '';
    if (S.tracks.length < 2) { els.playlist.classList.add('hidden'); return; }
    els.playlist.classList.remove('hidden');
    S.tracks.forEach(function (t, i) {
      var li = document.createElement('li');
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = (i + 1) + '. ' + t.name;
      btn.title = t.name;
      if (i === S.index) btn.className = 'active';
      btn.addEventListener('click', function () { selectTrack(i, S.playing); });
      li.appendChild(btn);
      els.playlist.appendChild(li);
    });
  }

  function renderControlValues() {
    els.speedNumber.value = S.speed.toFixed(2);
    els.volumeVal.textContent = Math.round(S.volume * 100) + '%';
    S.bandVals.forEach(function (v, i) { v.textContent = fmtDb(S.eq[i] || 0); });
    Array.prototype.forEach.call(document.querySelectorAll('[data-speed]'), function (btn) {
      btn.className = Math.abs(Number(btn.getAttribute('data-speed')) - S.speed) < 0.005 ? 'active' : '';
    });
  }

  function syncControls() {
    els.speed.value = S.speed;
    els.speedNumber.value = S.speed.toFixed(2);
    els.volume.value = Math.round(S.volume * 100);
    els.bandCount.value = String(S.bandCount);
    els.preset.value = S.preset;
    S.bandInputs.forEach(function (inp, i) { inp.value = S.eq[i] || 0; });
    renderControlValues();
  }

  function applyPreset(name) {
    if (!PRESETS_10[name]) return;
    S.eq = presetForCount(name, S.bandCount);
    S.preset = name;
    S.bandInputs.forEach(function (inp, i) { inp.value = S.eq[i]; });
    els.preset.value = name;
    renderControlValues();
    applyAudioSettings();
    saveSettings();
  }

  function changeBandCount(count) {
    if (!FREQ_SETS[count] || count === S.bandCount) return;
    var oldFreqs = S.bandFreqs.slice();
    var oldEq = S.eq.slice();
    S.bandCount = count;
    S.bandFreqs = FREQ_SETS[count].slice();
    S.eq = interpolateCurve(oldEq, oldFreqs, S.bandFreqs);
    rebuildFilters();
    buildBands();
    syncControls();
    saveSettings();
  }

  function saveSettings() {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify({
        speed: S.speed, volume: S.volume,
        eq: S.eq, preset: S.preset,
        bandCount: S.bandCount,
        activePlaylistId: S.activePlaylistId,
        bgMode: S.bgMode
      }));
    } catch (e) {}
  }

  function loadSettings() {
    try {
      var raw = localStorage.getItem(STORE_KEY);
      if (!raw) return;
      var d = JSON.parse(raw);
      if (typeof d.speed === 'number') S.speed = clamp(d.speed, 0.25, 3);
      if (typeof d.volume === 'number') S.volume = clamp(d.volume, 0, 1);
      if (typeof d.bgMode === 'boolean') S.bgMode = d.bgMode;
      if (FREQ_SETS[d.bandCount]) {
        S.bandCount = d.bandCount;
        S.bandFreqs = FREQ_SETS[d.bandCount].slice();
      }
      if (Array.isArray(d.eq) && d.eq.length === 10) {
        S.eq = interpolateCurve(d.eq, FREQ_SETS[10], S.bandFreqs);
      } else if (Array.isArray(d.eq) && d.eq.length === S.bandFreqs.length) {
        S.eq = d.eq.map(function (v) { return clamp(Number(v) || 0, -12, 12); });
      }
      S.preset = PRESETS_10[d.preset] ? d.preset : 'custom';
    } catch (e) {}
  }

  var scrubbing = false;

  function renderMini() {
    if (!els.miniPlayer) return;
    var t = currentTrack();
    if (!t) { els.miniPlayer.classList.add('hidden'); return; }
    els.miniPlayer.classList.remove('hidden');
    els.miniTitle.textContent = t.name;
    var meta = t.youtube ? (t.youtube.channel || 'YouTube') : 'файл';
    if (S.bgMode) meta += ' · фон';
    els.miniMeta.textContent = meta;
    if (els.miniCover) {
      var wantSrc = t.youtube && t.youtube.thumbnail ? t.youtube.thumbnail : '';
      var cur = els.miniCover.querySelector('img');
      if (wantSrc) {
        if (!cur) {
          cur = document.createElement('img');
          cur.alt = '';
          cur.onerror = function () { els.miniCover.textContent = '♪'; };
          els.miniCover.textContent = '';
          els.miniCover.appendChild(cur);
        }
        if (cur.getAttribute('src') !== wantSrc) cur.src = wantSrc;
      } else if (cur) {
        els.miniCover.innerHTML = '';
        els.miniCover.textContent = '♪';
      }
    }
    els.miniPlay.textContent = S.playing ? '⏸' : '▶';
    els.miniPlay.setAttribute('aria-label', S.playing ? 'Пауза' : 'Воспроизвести');
    var dur = 0, pos = 0;
    if (S.streamMode && S.audio) {
      dur = isFinite(S.audio.duration) ? S.audio.duration : 0;
      pos = S.audio.currentTime || 0;
    } else if (S.ytMode && S.ytPlayer && S.ytReady) {
      try { dur = S.ytPlayer.getDuration() || 0; pos = S.ytPlayer.getCurrentTime() || 0; } catch (e) {}
    } else {
      var b = currentBuffer();
      dur = b ? b.duration : 0;
      pos = currentPos();
    }
    els.miniBar.style.width = dur ? Math.min(100, Math.max(0, pos / dur * 100)) + '%' : '0%';
  }

  function updatePositionState() {
    if (!('mediaSession' in navigator) || !navigator.mediaSession.setPositionState) return;
    var now = Date.now();
    if (now - S.lastPosState < 900) return;
    var dur = 0, pos = 0;
    if (S.streamMode && S.audio) {
      dur = isFinite(S.audio.duration) ? S.audio.duration : 0;
      pos = S.audio.currentTime || 0;
    } else if (S.ytMode && S.ytPlayer && S.ytReady) {
      try { dur = S.ytPlayer.getDuration() || 0; pos = S.ytPlayer.getCurrentTime() || 0; } catch (e) {}
    } else {
      var b = currentBuffer();
      dur = b ? b.duration : 0;
      pos = currentPos();
    }
    if (!dur || !isFinite(dur) || dur <= 0) return;
    S.lastPosState = now;
    try {
      navigator.mediaSession.setPositionState({
        duration: dur,
        playbackRate: sourceRate(),
        position: Math.min(Math.max(0, pos), dur)
      });
    } catch (e) {}
  }

  function updateUI() {
    var track = currentTrack();
    var buffer = currentBuffer();
    var dur = buffer ? buffer.duration : 0;
    var pos = currentPos();
    if (S.streamMode && S.audio) {
      dur = isFinite(S.audio.duration) ? S.audio.duration
        : (track && track.youtube ? (track.youtube.durationSec || 0) : 0);
      pos = S.audio.currentTime || 0;
    } else if (S.ytMode && S.ytPlayer && S.ytReady) {
      try { dur = S.ytPlayer.getDuration() || dur; } catch (e) {}
      try { pos = S.ytPlayer.getCurrentTime() || pos; } catch (e) {}
    }
    if (!scrubbing) els.curTime.textContent = fmtTime(pos);
    els.durTime.textContent = fmtTime(dur);
    var outRate = sourceRate();
    var outDur = fmtTime(dur / Math.max(outRate, 0.01));
    els.outTime.textContent = S.ytMode ? 'YouTube'
      : (S.streamMode ? 'поток · выход ' + outDur : 'выход ' + outDur);
    if (!scrubbing) els.seek.value = dur ? Math.round(pos / dur * 1000) : 0;
    els.playBtn.textContent = S.playing ? '⏸' : '▶';
    els.playBtn.setAttribute('aria-label', S.playing ? 'Пауза' : 'Воспроизвести');
    renderMini();
    updatePositionState();
  }

  function commitSeek() {
    if (S.streamMode && S.audio) {
      var sdur = isFinite(S.audio.duration) ? S.audio.duration : 0;
      if (sdur) seekTo(Number(els.seek.value) / 1000 * sdur);
      return;
    }
    if (S.ytMode && S.ytPlayer && S.ytReady) {
      var dur = 0;
      try { dur = S.ytPlayer.getDuration() || 0; } catch (e) {}
      if (dur) seekTo(Number(els.seek.value) / 1000 * dur);
      return;
    }
    if (!currentBuffer()) return;
    seekTo(Number(els.seek.value) / 1000 * currentBuffer().duration);
  }

  function updateMediaSession() {
    if (!('mediaSession' in navigator) || !window.MediaMetadata) return;
    var t = currentTrack();
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: t ? t.name : 'Плеер',
        artist: t && t.youtube ? t.youtube.channel : '',
        album: 'YouTube',
        artwork: t && t.youtube && t.youtube.thumbnail
          ? [
              { src: t.youtube.thumbnail, sizes: '480x360', type: 'image/jpeg' },
              { src: t.youtube.thumbnail, sizes: '512x512', type: 'image/jpeg' }
            ] : []
      });
      navigator.mediaSession.playbackState = S.playing ? 'playing' : 'paused';
      updatePositionState();
    } catch (e) {}
  }

  function setupMediaSession() {
    if (!('mediaSession' in navigator)) return;
    function bind(action, handler) {
      try { navigator.mediaSession.setActionHandler(action, handler); } catch (e) {}
    }
    bind('play', function () { play(); });
    bind('pause', pause);
    bind('stop', stop);
    bind('previoustrack', function () { stepTrack(-1); });
    bind('nexttrack', function () { stepTrack(1); });
    bind('seekbackward', function (d) { seekTo(currentPos() - ((d && d.seekOffset) || 10)); });
    bind('seekforward', function (d) { seekTo(currentPos() + ((d && d.seekOffset) || 10)); });
    bind('seekto', function (d) {
      if (d && typeof d.seekTime === 'number') seekTo(d.seekTime);
    });
  }

  // --- События ------------------------------------------------------------

  els.searchForm.addEventListener('submit', function (e) {
    e.preventDefault();
    runSearch(els.searchInput.value);
  });
  els.queueAllBtn.addEventListener('click', queueAllResults);
  els.newPlaylistBtn.addEventListener('click', function () {
    var name = prompt('Название плейлиста', 'Плейлист ' + (S.playlists.length + 1));
    if (!name || !name.trim()) return;
    var pl = { id: uid(), name: name.trim().slice(0, 60), tracks: [] };
    S.playlists.push(pl);
    S.activePlaylistId = pl.id;
    savePlaylists();
    renderPlaylists();
  });
  els.renamePlaylistBtn.addEventListener('click', function () {
    var pl = activePlaylist();
    if (!pl) return;
    var name = prompt('Новое название', pl.name);
    if (!name || !name.trim()) return;
    pl.name = name.trim().slice(0, 60);
    savePlaylists();
    renderPlaylists();
  });
  els.deletePlaylistBtn.addEventListener('click', function () {
    var pl = activePlaylist();
    if (!pl || !confirm('Удалить плейлист «' + pl.name + '»?')) return;
    S.playlists = S.playlists.filter(function (p) { return p.id !== pl.id; });
    if (!S.playlists.length) S.playlists = [{ id: uid(), name: 'Мой плейлист', tracks: [] }];
    S.activePlaylistId = S.playlists[0].id;
    savePlaylists();
    renderPlaylists();
  });
  els.playPlaylistBtn.addEventListener('click', playWholePlaylist);
  els.saveCurrentBtn.addEventListener('click', saveCurrentToPlaylist);
  els.addTarget.addEventListener('change', function () {
    if (S.restoring) return;
    S.activePlaylistId = els.addTarget.value;
    saveSettings();
    renderPlaylists();
  });

  els.playBtn.addEventListener('click', togglePlay);
  els.prevBtn.addEventListener('click', function () { stepTrack(-1); });
  els.nextBtn.addEventListener('click', function () { stepTrack(1); });
  els.stopBtn.addEventListener('click', stop);

  if (els.bgMode) {
    els.bgMode.addEventListener('change', function () { setBgMode(els.bgMode.checked); });
  }
  if (els.miniPlay) els.miniPlay.addEventListener('click', togglePlay);
  if (els.miniNext) els.miniNext.addEventListener('click', function () { stepTrack(1); });
  if (els.miniOpen) {
    els.miniOpen.addEventListener('click', function () {
      if (els.playerCard) els.playerCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }

  // Мобильная навигация по разделам.
  var sectionButtons = Array.prototype.slice.call(document.querySelectorAll('[data-goto]'));
  sectionButtons.forEach(function (btn) {
    btn.addEventListener('click', function () {
      var target = document.getElementById(btn.getAttribute('data-goto'));
      if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  });
  if (sectionButtons.length && 'IntersectionObserver' in window) {
    var navMap = {};
    sectionButtons.forEach(function (b) { navMap[b.getAttribute('data-goto')] = b; });
    var navObserver = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        if (!en.isIntersecting) return;
        sectionButtons.forEach(function (b) {
          b.classList.toggle('active', b === navMap[en.target.id]);
        });
      });
    }, { rootMargin: '-15% 0px -70% 0px', threshold: 0 });
    sectionButtons.forEach(function (b) {
      var el = document.getElementById(b.getAttribute('data-goto'));
      if (el) navObserver.observe(el);
    });
  }

  els.resetSound.addEventListener('click', function () {
    S.speed = 1;
    syncControls(); reanchor(); updateUI(); saveSettings();
  });

  els.speed.addEventListener('input', function () {
    if (S.restoring) return;
    S.speed = clamp(Number(els.speed.value), 0.25, 3);
    renderControlValues(); reanchor(); updateUI(); saveSettings();
  });
  els.speedNumber.addEventListener('change', function () {
    if (S.restoring) return;
    var v = Number(els.speedNumber.value);
    if (!isFinite(v)) { syncControls(); return; }
    S.speed = clamp(v, 0.25, 3);
    syncControls(); reanchor(); updateUI(); saveSettings();
  });
  Array.prototype.forEach.call(document.querySelectorAll('[data-speed]'), function (btn) {
    btn.addEventListener('click', function () {
      S.speed = clamp(Number(btn.getAttribute('data-speed')), 0.25, 3);
      syncControls(); reanchor(); updateUI(); saveSettings();
    });
  });
  els.volume.addEventListener('input', function () {
    if (S.restoring) return;
    S.volume = Number(els.volume.value) / 100;
    renderControlValues(); applyAudioSettings();
    if (S.ytMode && S.ytPlayer && S.ytReady) { try { S.ytPlayer.setVolume(Math.round(S.volume * 100)); } catch (e) {} }
    saveSettings();
  });

  els.bandCount.addEventListener('change', function () {
    if (S.restoring) return;
    changeBandCount(Number(els.bandCount.value));
  });
  els.preset.addEventListener('change', function () {
    if (S.restoring) return;
    applyPreset(els.preset.value);
  });
  els.resetEq.addEventListener('click', function () { applyPreset('flat'); });

  els.seek.addEventListener('pointerdown', function () { if (!S.restoring) scrubbing = true; });
  els.seek.addEventListener('input', function () {
    if (S.restoring) return;
    scrubbing = true;
    if (S.streamMode && S.audio) {
      var sdur2 = isFinite(S.audio.duration) ? S.audio.duration : 0;
      if (sdur2) els.curTime.textContent = fmtTime(Number(els.seek.value) / 1000 * sdur2);
      return;
    }
    var dur = 0;
    if (S.ytMode && S.ytPlayer && S.ytReady) { try { dur = S.ytPlayer.getDuration() || 0; } catch (e) {} }
    else if (currentBuffer()) dur = currentBuffer().duration;
    if (dur) els.curTime.textContent = fmtTime(Number(els.seek.value) / 1000 * dur);
  });
  els.seek.addEventListener('change', function () {
    if (S.restoring) return;
    scrubbing = false;
    commitSeek();
  });

  document.addEventListener('keydown', function (e) {
    var tag = e.target && e.target.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
    if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
    else if (e.code === 'ArrowLeft') { e.preventDefault(); seekTo(currentPos() - 5); }
    else if (e.code === 'ArrowRight') { e.preventDefault(); seekTo(currentPos() + 5); }
  });

  document.addEventListener('visibilitychange', function () {
    if (document.hidden) {
      // Не ставим на паузу: музыка должна играть при выключенном экране.
      return;
    }
    // Вернулись на страницу — на всякий случай возобновляем аудиоконтекст
    // (актуально для EQ-режима; в фоновом режиме Web Audio не используется).
    initAudioSession();
    if (S.ctx && S.ctx.state !== 'running') S.ctx.resume().catch(function () {});
    updateUI();
    updateMediaSession();
  });

  els.helpBtn.addEventListener('click', function () { els.helpBox.classList.toggle('hidden'); });

  // --- PWA ----------------------------------------------------------------

  var deferredPrompt = null;
  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault();
    deferredPrompt = e;
    els.installBanner.classList.remove('hidden');
  });
  els.installBtn.addEventListener('click', async function () {
    if (deferredPrompt) {
      deferredPrompt.prompt();
      try { await deferredPrompt.userChoice; } catch (e) {}
      deferredPrompt = null;
      els.installBanner.classList.add('hidden');
    } else {
      els.helpBox.classList.remove('hidden');
    }
  });
  els.closeBanner.addEventListener('click', function () { els.installBanner.classList.add('hidden'); });

  if ('serviceWorker' in navigator && /^https?:/.test(location.protocol)) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('./sw.js').catch(function (err) {
        console.warn('Service worker не зарегистрирован', err);
      });
    });
  }

  // --- Старт --------------------------------------------------------------

  window.addEventListener('load', function () {
    syncControls();
    setTimeout(function () { S.restoring = false; }, 0);
  });
  setTimeout(function () { S.restoring = false; }, 1500);

  loadSettings();
  if (location.hash === '#debug') window.__S = S;
  document.body.classList.toggle('ios', IS_IOS);
  loadPlaylists();
  buildBands();
  syncControls();
  renderPlaylists();
  renderTrackInfo();
  renderQueue();
  updateUI();
  initStatus();
  setupMediaSession();
  applyBgMode();
  initAudioSession();
  setInterval(updateUI, 120);

  if (/iPad|iPhone|iPod/.test(navigator.userAgent) && !navigator.standalone) {
    els.installBtn.textContent = 'Как установить на экран';
    els.installBanner.classList.remove('hidden');
  }
})();
