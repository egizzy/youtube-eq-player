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
  var HIST_KEY = 'pwa-eq-player-history';
  var HOST_KEY = 'pwa-eq-player-hosts';
  var HISTORY_MAX = 100;
  // Номер сборки этой версии app.js (должен совпадать с CACHE в sw.js).
  var APP_BUILD = 46;

  // iPhone/iPad: Web Audio приостанавливается, когда экран блокируется,
  // поэтому по умолчанию играем обычным <audio> (фон работает, EQ — нет).
  var IS_IOS = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

  var $ = function (id) { return document.getElementById(id); };
  var els = {
    searchForm: $('searchForm'), searchInput: $('searchInput'), searchEngine: $('searchEngine'),
    searchStatus: $('searchStatus'), results: $('results'), queueAllBtn: $('queueAllBtn'),
    historyItems: $('historyItems'), clearHistoryBtn: $('clearHistoryBtn'),
    jamItems: $('jamItems'), jamStatus: $('jamStatus'), jamSeed: $('jamSeed'),
    jamRefresh: $('jamRefresh'), jamPlayAll: $('jamPlayAll'), jamStop: $('jamStop'),
    jamHint: $('jamHint'), jamCard: $('jamCard'),
    fileInput: $('fileInput'), trackName: $('trackName'), trackMeta: $('trackMeta'),
    cover: $('cover'), sourceBadge: $('sourceBadge'), playlist: $('playlist'),
    seek: $('seek'), curTime: $('curTime'), durTime: $('durTime'), outTime: $('outTime'),
    playBtn: $('playBtn'), prevBtn: $('prevBtn'), nextBtn: $('nextBtn'), stopBtn: $('stopBtn'),
    resetSound: $('resetSound'),
    speed: $('speed'), speedNumber: $('speedNumber'), speedVal: $('speedVal'),
    volume: $('volume'), volumeVal: $('volumeVal'),
    bandCount: $('bandCount'), eqSub: $('eqSub'), preset: $('preset'),
    eqBands: $('eqBands'), eqCard: document.querySelector('.eq-card'),
    eqOffNote: $('eqOffNote'), bgMode: $('bgMode'),
    resetEq: $('resetEq'), helpBtn: $('helpBtn'), helpBox: $('helpBox'), helpMode: $('helpMode'),
    installBanner: $('installBanner'), installBtn: $('installBtn'), closeBanner: $('closeBanner'),
    playerCard: $('playerCard'), miniPlayer: $('miniPlayer'), miniOpen: $('miniOpen'),
    miniCover: $('miniCover'), miniTitle: $('miniTitle'), miniMeta: $('miniMeta'),
    miniPlay: $('miniPlay'), miniNext: $('miniNext'), miniBar: $('miniBar'),
    downloadBtn: $('downloadBtn'), toast: $('toast')
  };

  var S = {
    ctx: null, filters: [], limiter: null, softClip: null, master: null,
    source: null,
    tracks: [], index: -1,
    playing: false, starting: false, offset: 0, anchor: 0, loadSeq: 0,
    manualPause: false, autoPaused: false, endKey: '', interrupted: false,
    endWatchKey: '', endWatchCt: -1, endWatchAt: 0,
    speed: 1, volume: 1, preset: 'flat',
    bandCount: 10, bandFreqs: FREQ_SETS[10].slice(),
    eq: FREQ_SETS[10].map(function () { return 0; }),
    bandInputs: [], bandVals: [],
    results: [], history: [], hostHealth: {},
    // Джем: рекомендации по последним прослушанным трекам.
    jam: { items: [], seeds: [], loading: false, active: false, starting: false, startSeq: 0, builtFor: '', failed: false, refilling: false },
    restoring: true,
    ytPlayer: null, ytMode: false, ytReady: false, ytPoll: null, ytWatch: null,
    audio: null, audioNode: null, streamMode: false,
    // idle | loading | buffering | playing | paused | error
    streamState: 'idle', loadNote: '',
    bgMode: IS_IOS, lastPosState: 0,
    // Офлайн-кэш: трек играет из сохранённого на устройстве файла.
    offlinePlaying: false, offlineUrl: '',
    // Пользователь хочет, чтобы музыка играла (для восстановления после
    // фоновых сбоев iOS, когда приложение снова становится видимым).
    wantPlay: false,
    cloud: false, cloudInst: '', cloudSearchInst: '',
    // Последний удачный источник облачного поиска: 'invidious|https://…' или
    // 'piped|https://…'. Его пробуем первым, остальные — запасные.
    cloudSearchSrc: '', searchSeq: 0,
    // Скачанные в этой сессии треки и текущая загрузка в файл.
    saved: {},
    dl: { seq: 0, id: '', title: '', name: '', loaded: 0, total: 0, ctrl: null, stage: '', lastPaint: 0, lastPct: -2 }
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
  function setStatus(text) { els.searchStatus.textContent = text || ''; }

  // --- Облачный режим (без компьютера) ------------------------------------
  // Если локальный сервер недоступен (приложение открыто со статического
  // хостинга), поиск и аудио идут напрямую с публичного Invidious-зеркала.
  // Компьютер при этом не нужен: достаточно HTTPS-ссылки приложения.

  var CLOUD_PRIMARY = 'https://yt.chocolatemoo53.com';
  // Запасные источники поиска, кроме основного Invidious-зеркала:
  //  - Piped API: независимый от Invidious проект на других серверах, поэтому
  //    выручает, когда зеркала Invidious недоступны или заблокированы;
  //  - другие публичные Invidious-инстансы с CORS (плюс список, который
  //    подтягивается с api.invidious.io).
  // Поиск — «гонка»: кто первым ответил, тот и отдаёт результаты.
  var CLOUD_PIPED = [
    'https://api.piped.private.coffee',
    'https://pipedapi.ducks.party'
  ];
  var CLOUD_INVIDIOUS_KNOWN = [
    'https://invidious.ducks.party'
  ];
  // Максимум, сколько ждём поиск целиком (мс), чтобы «Ищу…» не висело вечно.
  var SEARCH_DEADLINE = 12000;
  var SEARCH_SRC_KEY = 'pwa-eq-search-src';
  var backendPromise = null;
  var cloudExtras = [];
  var cloudExtrasPromise = null;
  try { S.cloudSearchSrc = localStorage.getItem(SEARCH_SRC_KEY) || ''; } catch (e) {}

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
    }).catch(function () { return []; }).then(function (list) {
      // Пустой список (сеть/блокировка) не запоминаем: в следующий раз
      // попробуем получить зеркала заново.
      if (!list || !list.length) cloudExtrasPromise = null;
      return list || [];
    });
    return cloudExtrasPromise;
  }

  function cloudCandidates() {
    return [CLOUD_PRIMARY].concat(cloudExtras);
  }

  // Гонка запросов к зеркалам: первый запрос уходит сразу, остальные —
  // через hedge мс или мгновенно после ошибки предыдущего. Побеждает первый
  // успешный ответ; так поиск не ждёт по 9 секунд каждое мёртвое зеркало.
  // opts.total — общий дедлайн на всю гонку: даже если все запросы зависли,
  // промис завершится null и приложение покажет ошибку, а не «Ищу…» навечно.
  function raceJson(candidates, opts) {
    return new Promise(function (resolve) {
      var queue = (candidates || []).slice();
      var active = 0, done = false, hedgeTimer = null, deadlineTimer = null;
      function finish(v) {
        if (done) return;
        done = true;
        if (hedgeTimer) { clearTimeout(hedgeTimer); hedgeTimer = null; }
        if (deadlineTimer) { clearTimeout(deadlineTimer); deadlineTimer = null; }
        resolve(v);
      }
      function schedule() {
        if (done || !queue.length || hedgeTimer) return;
        hedgeTimer = setTimeout(function () {
          hedgeTimer = null;
          launch();
          schedule();
        }, opts.hedge);
      }
      function maybeEmpty() {
        if (!done && !queue.length && active === 0) finish(null);
      }
      function launch() {
        if (done || !queue.length) return;
        var c = queue.shift();
        active++;
        fetchJson(c.url, opts.timeout).then(function (j) {
          if (done) return;
          active--;
          // Проверка после done: запоздавший ответ не должен ничего запускать.
          if (j && opts.accept(j, c)) { finish({ inst: c.inst, kind: c.kind, data: j }); return; }
          launch();
          maybeEmpty();
        }, function () {
          if (done) return;
          active--;
          launch();
          maybeEmpty();
        });
      }
      if (!queue.length) { finish(null); return; }
      if (opts.total) deadlineTimer = setTimeout(function () { finish(null); }, opts.total);
      launch();
      schedule();
    });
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
    var out = [];
    var start = 0;
    var m = /^https:\/\/yt(?:-comp(\d+))?\.chocolatemoo53\.com$/i.exec(inst);
    // Аудио реально отдают только companion-хосты зеркал chocolatemoo53:
    // остальные Invidious-инстансы отвечают HTML/500 на /latest_version,
    // поэтому не тратим на них первую попытку.
    if (m && m[1]) start = (Number(m[1]) - 1) % CLOUD_COMPANIONS.length;
    for (var i = 0; i < CLOUD_COMPANIONS.length; i++) {
      var host = CLOUD_COMPANIONS[(start + i) % CLOUD_COMPANIONS.length];
      out.push(host + '/companion/latest_version' + q);
    }
    return out;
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

  // Список источников облачного поиска в порядке приоритета: сначала тот,
  // что ответил в прошлый раз, потом основное зеркало, Piped, известные
  // Invidious-инстансы и зеркала из динамического списка.
  function cloudSearchSources() {
    var list = [], seen = {};
    function add(kind, base) {
      base = String(base || '').replace(/\/+$/, '');
      if (!/^https:\/\//i.test(base)) return;
      var key = kind + '|' + base;
      if (seen[key]) return;
      seen[key] = 1;
      list.push({ kind: kind, base: base });
    }
    var pref = S.cloudSearchSrc;
    if (pref && pref.indexOf('|') > 0) {
      var parts = pref.split('|');
      add(parts[0], parts.slice(1).join('|'));
    }
    add('invidious', CLOUD_PRIMARY);
    CLOUD_PIPED.forEach(function (b) { add('piped', b); });
    CLOUD_INVIDIOUS_KNOWN.forEach(function (b) { add('invidious', b); });
    cloudExtras.forEach(function (b) { add('invidious', b); });
    return list;
  }

  function isCompanionInstance(inst) {
    return /^https:\/\/yt(?:-comp\d+)?\.chocolatemoo53\.com$/i.test(String(inst || ''));
  }

  // Удачный источник запоминаем: следующие поиски идут к нему первыми.
  function rememberSearchSource(res) {
    if (!res || !res.kind || !res.inst) return;
    S.cloudSearchSrc = res.kind + '|' + res.inst;
    try { localStorage.setItem(SEARCH_SRC_KEY, S.cloudSearchSrc); } catch (e) {}
    if (res.kind === 'invidious') {
      S.cloudSearchInst = res.inst;
      // Companion-хосты для аудио есть только у зеркал chocolatemoo53 —
      // только их и имеет смысл запоминать как «точку входа» для потока.
      if (isCompanionInstance(res.inst)) S.cloudInst = res.inst;
    }
  }

  function cloudSearchAccept(j, c) {
    if (c && c.kind === 'piped') {
      return !!(j && Array.isArray(j.items) && j.items.some(function (v) {
        return v && /[?&]v=[A-Za-z0-9_-]{11}/.test(String(v.url || ''));
      }));
    }
    return Array.isArray(j) && j.some(function (v) { return v && v.videoId; });
  }

  // Приводим ответ любого источника (Invidious / Piped) к общему виду.
  function cloudSearchResult(res, limit) {
    var items = [], seen = {};
    if (res.kind === 'piped') {
      ((res.data && res.data.items) || []).forEach(function (v) {
        if (!v) return;
        var m = /[?&]v=([A-Za-z0-9_-]{11})/.exec(String(v.url || ''));
        if (!m || seen[m[1]]) return;
        seen[m[1]] = 1;
        items.push({
          id: m[1],
          title: v.title || '',
          channel: v.uploaderName || v.uploader || '',
          durationSec: Math.max(0, Number(v.duration) || 0),
          views: Number(v.views) || 0,
          thumbnail: 'https://i.ytimg.com/vi/' + m[1] + '/mqdefault.jpg',
          url: 'https://www.youtube.com/watch?v=' + m[1],
          // Звук берём через знакомые companion-хосты, а не через Piped.
          region: CLOUD_PRIMARY
        });
      });
    } else {
      (Array.isArray(res.data) ? res.data : []).forEach(function (v) {
        if (!v || !v.videoId || seen[v.videoId]) return;
        seen[v.videoId] = 1;
        items.push(cloudItem(v, res.inst));
      });
    }
    items = items.slice(0, limit);
    if (!items.length) return null;
    rememberSearchSource(res);
    return {
      items: items,
      total: items.length,
      engine: res.kind === 'piped' ? 'облако · Piped' : 'облако · Invidious'
    };
  }

  // Метаданные ролика без Invidious: YouTube oEmbed / noembed (оба с CORS).
  async function cloudOEmbed(id) {
    var watch = 'https://www.youtube.com/watch?v=' + id;
    var res = await raceJson([
      { url: 'https://www.youtube.com/oembed?format=json&url=' + encodeURIComponent(watch), inst: 'oembed' },
      { url: 'https://noembed.com/embed?url=' + encodeURIComponent(watch), inst: 'noembed' }
    ], {
      timeout: 4000, hedge: 900, total: 5000,
      accept: function (j) { return !!(j && j.title); }
    });
    var d = res && res.data;
    if (!d || !d.title) return null;
    return { title: d.title, channel: d.author_name || '' };
  }

  async function cloudVideoInfo(id) {
    function build(inst) {
      return {
        url: inst + '/api/v1/videos/' + encodeURIComponent(id),
        inst: inst,
        kind: 'invidious'
      };
    }
    function accept(d) { return d && !d.error && (d.title || d.lengthSeconds); }
    function invidiousOrder(except) {
      var order = [];
      cloudSearchSources().forEach(function (s) {
        if (s.kind !== 'invidious') return;
        if (order.indexOf(s.base) >= 0) return;
        if (except && except.indexOf(s.base) >= 0) return;
        order.push(s.base);
      });
      return order;
    }
    var order = invidiousOrder(null);
    var res = await raceJson(order.map(build), {
      timeout: 5000, hedge: 1100, total: 7000, accept: accept
    });
    if (!res && !cloudExtras.length) {
      await Promise.race([loadCloudExtras(), delay(1500)]);
      var more = invidiousOrder(order);
      if (more.length) {
        res = await raceJson(more.map(build), {
          timeout: 4500, hedge: 1000, total: 5000, accept: accept
        });
      }
    }
    var d = res && res.data;
    if (d) {
      return {
        id: id,
        title: d.title || '',
        channel: d.author || '',
        durationSec: Number(d.lengthSeconds) || 0,
        views: Number(d.viewCount) || 0,
        thumbnail: 'https://i.ytimg.com/vi/' + id + '/hqdefault.jpg',
        url: 'https://www.youtube.com/watch?v=' + id,
        region: res.inst
      };
    }
    // Зеркала не ответили — хотя бы название и исполнитель через oEmbed.
    var meta = await cloudOEmbed(id);
    if (!meta) return null;
    return {
      id: id,
      title: meta.title,
      channel: meta.channel,
      durationSec: 0,
      views: 0,
      thumbnail: 'https://i.ytimg.com/vi/' + id + '/hqdefault.jpg',
      url: 'https://www.youtube.com/watch?v=' + id,
      region: CLOUD_PRIMARY
    };
  }

  async function cloudSearch(query, limit, opts) {
    limit = Math.min(50, Math.max(1, limit || 30));
    opts = opts || {};
    var reqTimeout = opts.timeout || 5500;
    var hedgeMs = opts.hedge || 1200;
    var startedAt = Date.now();
    var hardEnd = startedAt + (opts.total || SEARCH_DEADLINE);
    var directId = extractVideoIdClient(query);
    if (directId) {
      var info = await cloudVideoInfo(directId);
      return { items: info ? [info] : [], total: info ? 1 : 0, engine: 'облако · Invidious' };
    }

    function build(src) {
      if (src.kind === 'piped') {
        var pp = new URLSearchParams({ q: query, filter: 'videos' });
        return { url: src.base + '/search?' + pp.toString(), inst: src.base, kind: 'piped' };
      }
      var ip = new URLSearchParams({ q: query, type: 'video' });
      return { url: src.base + '/api/v1/search?' + ip.toString(), inst: src.base, kind: 'invidious' };
    }

    var sources = cloudSearchSources();
    // Первый заход ограничен ~8 секундами, чтобы при мёртвых зеркалах
    // успеть обновить их список и повторить, не выходя за общий дедлайн.
    var firstTotal = Math.max(2500, Math.min(8000, hardEnd - startedAt));
    var res = await raceJson(sources.map(build), {
      timeout: reqTimeout, hedge: hedgeMs, total: firstTotal, accept: cloudSearchAccept
    });
    var out = res ? cloudSearchResult(res, limit) : null;
    if (out) return out;

    if (!opts.noExtras) {
      // Список зеркал мог устареть или не успеть загрузиться при старте.
      var leftBefore = hardEnd - Date.now();
      if (leftBefore > 800) {
        await Promise.race([loadCloudExtras(), delay(Math.min(1500, leftBefore - 500))]);
      }
      var tried = {};
      sources.forEach(function (s) { tried[s.kind + '|' + s.base] = 1; });
      var fresh = cloudSearchSources().filter(function (s) { return !tried[s.kind + '|' + s.base]; });
      var left = hardEnd - Date.now();
      if (fresh.length && left > 600) {
        var res2 = await raceJson(fresh.map(build), {
          timeout: Math.min(reqTimeout, 4500), hedge: 1000, total: left, accept: cloudSearchAccept
        });
        out = res2 ? cloudSearchResult(res2, limit) : null;
        if (out) return out;
      }
    }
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
      setTimeout(function () { resolve(window.YT || null); }, 7000);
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
        setTimeout(function () { resolve(S.ytPlayer); }, 7000);
      });
    });
    return S.ytPlayerPromise;
  }

  function onYouTubeStateChange(e) {
    if (!S.ytMode) return;
    var YT = window.YT;
    if (!YT || !YT.PlayerState) return;
    if (e.data === YT.PlayerState.PLAYING) {
      clearTimeout(S.ytWatch); S.ytWatch = null;
      S.streamState = 'playing';
      S.playing = true;
      recordHistoryFromTrack(currentTrack());
      applyTrackMeta();
      clearInterval(S.ytPoll);
      S.ytPoll = setInterval(updateUI, 250);
      updateUI(); updateMediaSession();
    } else if (e.data === YT.PlayerState.BUFFERING) {
      if (S.streamState === 'playing') { S.streamState = 'buffering'; applyTrackMeta(); updateUI(); }
    } else if (e.data === YT.PlayerState.PAUSED) {
      S.playing = false; S.streamState = 'paused'; applyTrackMeta();
      clearInterval(S.ytPoll); updateUI(); updateMediaSession();
    } else if (e.data === YT.PlayerState.ENDED) {
      finishYouTubeEnd();
    }
  }

  function failYouTube(message) {
    clearTimeout(S.ytWatch); S.ytWatch = null;
    clearInterval(S.ytPoll); S.ytPoll = null;
    try { if (S.ytPlayer && S.ytReady) S.ytPlayer.stopVideo(); } catch (e) {}
    S.ytMode = false;
    S.playing = false;
    S.starting = false;
    S.streamState = 'error';
    showError(message || 'Не удалось включить трек. Проверьте интернет и нажмите ▶, чтобы повторить.');
    updateUI();
  }

  function onYouTubeError() {
    if (S.ytMode) {
      failYouTube('Этот ролик заблокирован YouTube в вашем регионе. Включите системный VPN и нажмите play снова.');
    }
  }

  function stopYouTube() {
    clearTimeout(S.ytWatch); S.ytWatch = null;
    clearInterval(S.ytPoll); S.ytPoll = null;
    if (S.ytPlayer && S.ytReady) {
      try { S.ytPlayer.stopVideo(); } catch (e) {}
    }
  }

  // YouTube-плеер (скрытый iframe) — запасной вариант для десктопа.
  // Он не всегда начинает играть сам (автозапуск, буферизация, блокировки),
  // поэтому подстраховываемся: периодически пробуем playVideo(), а если
  // за 9 секунд звук так и не пошёл — показываем ошибку, а не «загрузку».
  function startYouTubeWatchdog(track, token) {
    clearTimeout(S.ytWatch);
    var t0 = Date.now();
    var nextNudge = 700;
    S.ytWatch = setTimeout(function tick() {
      S.ytWatch = null;
      if (!S.ytMode || currentTrack() !== track) return;
      if (token !== undefined && token !== S.loadSeq) return;
      if (S.streamState === 'playing') return;
      var now = Date.now() - t0;
      if (now >= 9000) {
        failYouTube('Не удалось включить трек. Проверьте интернет и нажмите ▶, чтобы повторить.');
        return;
      }
      if (now >= nextNudge) {
        nextNudge = now + 1800;
        try {
          if (S.ytPlayer && S.ytReady && S.ytPlayer.getPlayerState &&
              S.ytPlayer.getPlayerState() !== 1) {
            S.ytPlayer.playVideo();
          }
        } catch (e) {}
      }
      S.ytWatch = setTimeout(tick, 250);
    }, 250);
  }

  async function playYouTube(track, token) {
    var p = await ensureYouTubePlayer();
    if (!p || !S.ytReady) throw new Error('YouTube IFrame API недоступен');
    if (token !== undefined && (token !== S.loadSeq || currentTrack() !== track)) return;
    S.ytMode = true;
    S.streamMode = false;
    S.streamState = 'loading';
    S.loadNote = '';
    applyTrackMeta();
    p.loadVideoById({ videoId: track.youtube.id, startSeconds: S.offset || 0 });
    try { p.setPlaybackRate(S.speed); } catch (e) {}
    try { p.setVolume(Math.round(S.volume * 100)); } catch (e) {}
    startYouTubeWatchdog(track, token);
  }
  function showError(text) {
    els.trackMeta.textContent = text;
    els.trackMeta.classList.remove('loading');
    els.trackMeta.classList.add('error');
  }

  // --- Фоновое воспроизведение (iPhone) -----------------------------------

  // Сессия стала активной не из-за нашего play(): так iOS сообщает, что
  // пользователь нажал Play на наушниках или экране блокировки после паузы.
  function onAudioSessionActive() {
    if (isInterrupted()) return;
    if (S.playing || S.starting) return;
    if (!S.streamMode || !S.audio || !currentTrack()) return;
    var st = S.streamState;
    if (st !== 'paused' && st !== 'error' && st !== 'idle') return;
    // Пауза была ручной (в приложении или с наушников), но раз система сама
    // подняла аудиосессию без нашего участия — это команда «продолжить».
    S.manualPause = false;
    S.autoPaused = false;
    S.wantPlay = true;
    resumeWantedPlayback();
  }

  function initAudioSession() {
    if (!('audioSession' in navigator)) return;
    try { navigator.audioSession.type = 'playback'; } catch (e) {}
    if (S.audioSessionBound) return;
    S.audioSessionBound = true;
    try {
      navigator.audioSession.addEventListener('statechange', function () {
        var st = navigator.audioSession.state;
        if (st === 'interrupted') {
          var wasActive = !!(S.playing || S.starting ||
            S.streamState === 'playing' || S.streamState === 'buffering');
          S.interrupted = true;
          if (S.audio) {
            if (S.streamMode && wasActive) S.autoPaused = true;
            if (S.playing) {
              S.playing = false;
              if (S.streamMode) {
                S.streamState = 'paused';
                S.offset = S.audio.currentTime || 0;
                applyTrackMeta();
              }
            }
            updateUI(); updateMediaSession();
          }
        } else if (st === 'active') {
          // Сначала сверяемся с самим <audio>: возможно, iOS уже сама
          // продолжила воспроизведение (нативное управление без Media Session).
          syncStreamFromAudio();
          if (S.interrupted || S.autoPaused) {
            // Сессия вернулась после звонка/прерывания: продолжаем сами,
            // если пользователь не ставил паузу вручную.
            var wasInterrupted = S.interrupted;
            S.interrupted = false;
            if (S.autoPaused && !S.manualPause) S.wantPlay = true;
            S.autoPaused = false;
            if (S.ctx && S.ctx.state !== 'running') S.ctx.resume().catch(function () {});
            if (wasInterrupted || S.wantPlay) setTimeout(resumeWantedPlayback, 0);
          } else {
            S.interrupted = false;
            if (S.ctx && S.ctx.state !== 'running') S.ctx.resume().catch(function () {});
            setTimeout(onAudioSessionActive, 0);
          }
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
      S.offlinePlaying = false;
      offlineRevokeUrl();
      S.streamState = 'idle';
      S.offset = pos;
      renderTrackInfo();
      updateUI();
      return;
    }

    try { S.audio.pause(); } catch (e) {}
    try { S.audio.removeAttribute('src'); S.audio.load(); } catch (e) {}
    try { if (S.audioNode) S.audioNode.disconnect(); } catch (e) {}
    S.offlinePlaying = false;
    offlineRevokeUrl();
    S.audio = null;
    S.audioNode = null;
    S.streamMode = false;
    S.streamState = 'idle';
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
      S.manualPause = false;
      S.autoPaused = false;
      S.interrupted = false;
      S.wantPlay = true;
      S.playing = true;
      S.streamState = 'playing';
      S.loadNote = '';
      // Safari на iPhone после смены src/выхода из фона может сбросить
      // скорость к 1 — возвращаем выбранную пользователем.
      setStreamRate(sourceRate());
      recordHistoryFromTrack(currentTrack());
      applyTrackMeta();
      updateUI(); updateMediaSession();
    });
    a.addEventListener('waiting', function () {
      if (S.audio !== a || !S.streamMode || S.starting) return;
      if (S.streamState === 'playing') {
        S.streamState = 'buffering';
        applyTrackMeta(); updateUI();
      }
    });
    a.addEventListener('pause', function () {
      if (S.audio !== a || !S.streamMode) return;
      if (S.manualPause) {
        if (S.streamState === 'playing' || S.streamState === 'buffering') {
          S.playing = false;
          S.streamState = 'paused';
          applyTrackMeta();
          updateUI(); updateMediaSession();
        }
        return;
      }
      // Пауза без действия пользователя (Safari на iPhone в конце трека,
      // наушники или системное прерывание). Смотрим только на реально
      // игравший поток: пауза во время загрузки/склейки — не конец трека.
      var wasActive = S.streamState === 'playing' || S.streamState === 'buffering';
      if (!wasActive) {
        // Прерывание уже перевело состояние в 'paused' — обновляем статус
        // в Пункте управления по факту остановки элемента.
        if (isInterrupted()) updateMediaSession();
        return;
      }
      // В самом конце это окончание трека — сразу передаём эстафету
      // следующему, не дожидаясь таймера (в фоне он спит).
      if (!isInterrupted() &&
          (a.ended || streamAtEnd(a, pausedEndTolerance(streamDuration(a))))) {
        finishStreamEnd(a); return;
      }
      // Пауза без нашего участия: кнопка на наушниках/экране блокировки,
      // вынутые наушники или системное прерывание.
      if (isInterrupted()) {
        // Прерывание (звонок, Siri): когда сессия вернётся, продолжим сами.
        S.autoPaused = true;
      } else {
        // Обычная пауза: сама не возобновляется при возврате в приложение,
        // но Play с наушников/экрана блокировки продолжит трек с того же места.
        S.wantPlay = false;
        S.manualPause = true;
        S.autoPaused = false;
      }
      S.playing = false;
      S.streamState = 'paused';
      S.offset = a.currentTime || 0;
      applyTrackMeta();
      updateUI(); updateMediaSession();
      if (!isInterrupted()) checkStreamEnd();
    });
    a.addEventListener('ended', function () {
      if (S.audio !== a || !S.streamMode || S.starting || S.manualPause) return;
      // Событие ended — самый надёжный признак конца, даже если duration
      // у потока оказалась неверной; ключ попытки защищает от повторов.
      finishStreamEnd(a);
    });
    a.addEventListener('timeupdate', function () {
      if (S.audio === a && S.streamMode) {
        checkStreamEnd();
        if (S.audio === a && S.streamMode && !scrubbing) updateUI();
      }
    });
    function onAudioMeta() {
      if (S.audio !== a || !S.streamMode) return;
      var t = currentTrack();
      var id = t && t.youtube && t.youtube.id;
      if (!id || a.dataset.videoId !== id) return;
      var d = Number(a.duration);
      if (!isFinite(d) || d <= 0) return;
      var orig = Number(t.youtube.durationSec) || 0;
      // Не перезаписываем длительность из поиска данными потока: на iOS и
      // потоковых зеркалах duration иногда приходит неверной (от прошлого
      // src, обрезанной или «бесконечной»). Используем её, только если она
      // согласуется с длительностью трека из поиска.
      if (orig > 0 && Math.abs(d - orig) > Math.max(5, orig * 0.15)) return;
      a.dataset.metaId = id;
      a.dataset.metaDur = String(d);
      // В durationSec трека (его показывают история/очередь/плеер) значение
      // из потока не пишем: там должна оставаться длительность из поиска.
      setStreamRate(sourceRate());
      if (S.streamState !== 'loading') applyTrackMeta();
      updateUI();
    }
    a.addEventListener('loadedmetadata', onAudioMeta);
    a.addEventListener('durationchange', onAudioMeta);
    a.addEventListener('canplay', onAudioMeta);
    a.addEventListener('error', function () {
      if (S.audio !== a || !S.streamMode) return;
      // Во время перебора зеркал ошибку обрабатывает startStreamPlayback.
      if (S.starting) return;
      if (S.streamState === 'error') return;
      // Помечаем адрес битым: при следующем ▶ элемент не будет пытаться
      // продолжить сломанный поток, а сразу возьмёт свежее зеркало/кэш.
      try { a.dataset.failedUrl = a.getAttribute('src') || a.dataset.srcOrigin || ''; } catch (e) {}
      S.playing = false;
      S.autoPaused = false;
      // Если обрыв случился в фоне (например, не удалось продолжить поток
      // после паузы), при возврате в приложение сами перезапустим трек
      // с сохранённого места — из кэша или со свежего зеркала.
      S.wantPlay = isPageHidden();
      S.streamState = 'error';
      showError('Поток прервался. Нажмите ▶, чтобы повторить.');
      updateUI();
    });

    if (S.ctx && !S.bgMode) attachAudioNode();
    return a;
  }

  function stopStream(opts) {
    var keep = !!(opts && opts.keepAudio);
    S.streamMode = false;
    S.manualPause = false;
    S.autoPaused = false;
    S.interrupted = false;
    S.endWatchKey = ''; S.endWatchCt = -1; S.endWatchAt = 0;
    if (S.audio && !keep) {
      // На естественном конце трека (ended) pause() уже не нужен; лишний
      // pause перед следующим треком в фоне может погасить аудиосессию iOS.
      var ended = false;
      try {
        ended = !!S.audio.ended ||
          (isFinite(S.audio.duration) && S.audio.duration > 0 &&
           S.audio.currentTime >= S.audio.duration - 0.05);
      } catch (e) {}
      if (!ended) { try { S.audio.pause(); } catch (e) {} }
      // Не вызываем load() с пустым src: часть браузеров (в т.ч. Safari)
      // шлёт после этого событие error, и оно ломает следующую загрузку.
    }
    S.offlinePlaying = false;
    // При немедленном переходе к следующему треку (keepAudio) старый
    // blob-URL освободит startStreamAttempt после подмены src.
    if (!keep) offlineRevokeUrl();
    S.streamState = 'idle';
    S.loadNote = '';
    if (currentTrack()) applyTrackMeta();
  }

  function setStreamRate(rate) {
    if (!S.audio) return;
    // Скорость должна менять и тон (как у AudioBufferSourceNode),
    // поэтому отключаем сохранение высоты тона.
    try { S.audio.preservesPitch = false; } catch (e) {}
    try { S.audio.mozPreservesPitch = false; } catch (e) {}
    try { S.audio.webkitPreservesPitch = false; } catch (e) {}
    // defaultPlaybackRate тоже нужен: при смене src некоторые браузеры
    // (в т.ч. Safari) сбрасывают скорость к нему.
    try { S.audio.defaultPlaybackRate = rate; } catch (e) {}
    try { S.audio.playbackRate = rate; } catch (e) {}
  }

  function metaDuration() {
    var t = currentTrack();
    return (t && t.youtube && Math.max(0, Number(t.youtube.durationSec) || 0)) || 0;
  }

  // Системное прерывание (звонок, Siri, другое приложение) не должно
  // выглядеть как «трек закончился» и переключать музыку.
  function isInterrupted() {
    if (S.interrupted) return true;
    try {
      if (navigator.audioSession && navigator.audioSession.state === 'interrupted') return true;
    } catch (e) {}
    return false;
  }

  // Длительность именно текущего загруженного потока. Пока метаданные нового
  // трека не пришли, a.duration ещё хранит длину предыдущего — не используем её.
  function audioDuration(a) {
    a = a || S.audio;
    if (!a || !a.dataset || !a.dataset.metaId) return 0;
    var t = currentTrack();
    var id = t && t.youtube && t.youtube.id;
    if (!id || a.dataset.metaId !== id || a.dataset.videoId !== id) return 0;
    var d = Number(a.dataset.metaDur);
    return isFinite(d) && d > 0 ? d : 0;
  }

  function streamDuration(a) {
    var dAudio = audioDuration(a);
    var dMeta = metaDuration();
    if (dAudio > 0 && dMeta > 0) {
      // Если поток рапортует длину, сильно отличную от длительности трека
      // (iOS и потоковые зеркала иногда отдают неверный duration) — верим
      // метаданным трека, иначе можно закончить трек раньше времени.
      if (Math.abs(dAudio - dMeta) > Math.max(4, dMeta * 0.12)) return dMeta;
      return dAudio;
    }
    return dAudio || dMeta || 0;
  }

  function streamEndTolerance(d) {
    d = Number(d) || 0;
    return Math.min(2, Math.max(0.75, d * 0.05));
  }

  // Допуск для «естественной паузы» в конце (браузер остановился, не прислав
  // ended): поток может быть на пару секунд короче метаданных.
  function pausedEndTolerance(d) {
    d = Number(d) || 0;
    return Math.min(6, Math.max(2, d * 0.04));
  }

  function streamAtEnd(a, extra) {
    if (!a) return false;
    if (a.ended) return true;
    var d = streamDuration(a);
    return d > 0 && (Number(a.currentTime) || 0) >= d - (extra == null ? 0.04 : extra);
  }

  // Завершаем поток ровно один раз на попытку воспроизведения: pause/ended/
  // timeupdate и общий таймер не должны переключить трек дважды или завершить
  // уже следующий трек запоздавшим событием от предыдущего.
  function finishStreamEnd(a) {
    if (!a || S.audio !== a || !S.streamMode) return;
    var key = a.dataset.playKey || '';
    if (!key || S.endKey === key) return;
    S.endKey = key;
    finishTrack();
  }

  // Некоторые браузеры (особенно iOS Safari) при замедленном воспроизведении
  // потока не присылают ended: полоска доходит до конца, звук пропадает,
  // а следующий трек не включается. Поэтому конец трека проверяем и сами:
  // по длительности, по естественной паузе в конце и по остановке позиции.
  function checkStreamEnd() {
    if (!S.streamMode || !S.audio || S.starting) return;
    var a = S.audio;
    var key = a.dataset.playKey || '';
    if (!key) return;
    if (S.manualPause || isInterrupted()) { S.endWatchKey = ''; return; }
    if (a.ended) { finishStreamEnd(a); return; }
    if (S.streamState !== 'playing' && S.streamState !== 'buffering' &&
        S.streamState !== 'paused') return;
    var ct = Number(a.currentTime) || 0;
    var dAudio = audioDuration(a);
    var dMeta = metaDuration();
    var d = streamDuration(a);
    if (!(d > 0)) return;
    var now = Date.now();
    if (S.endWatchKey !== key) {
      S.endWatchKey = key; S.endWatchCt = ct; S.endWatchAt = now;
    } else if (ct > S.endWatchCt + 0.002) {
      S.endWatchCt = ct; S.endWatchAt = now;
    }
    var pausedAtEnd = S.streamState === 'paused' && a.paused;
    // Дошли до конца по длительности (обычный случай и пропавший ended).
    if (ct >= d - (pausedAtEnd ? pausedEndTolerance(d) : 0.12)) {
      finishStreamEnd(a); return;
    }
    var frozen = now - S.endWatchAt;
    if (frozen < 1200 || ct <= 0.25) return;
    // Ручную паузу и прерывания отсекают проверки выше. Естественная пауза
    // или зависание в самом конце: поток мог замолчать, не дойдя до
    // заявленной длины (например, реальный поток короче метаданных).
    var near = Math.min(2, Math.max(0.5, d * 0.05));
    var nearAudio = dAudio > 0 && ct >= dAudio - near;
    var nearMeta = dMeta > 0 && ct >= dMeta - near;
    if (pausedAtEnd && (nearAudio || nearMeta || ct >= d - pausedEndTolerance(d))) {
      finishStreamEnd(a); return;
    }
    // Играет/буферизуется, но позиция замерла (a.paused при этом false) в
    // конце трека: ждём чуть дольше, чтобы не принять короткую буферизацию
    // за конец, но всё же завершаем трек, даже если ended не пришёл.
    var stuckAfter = S.streamState === 'playing' ? 2000
      : (S.streamState === 'buffering' ? 5000 : 0);
    if (stuckAfter && frozen >= stuckAfter &&
        (ct >= d - Math.max(near, 2.5) || nearAudio || nearMeta)) {
      finishStreamEnd(a);
    }
  }

  function finishYouTubeEnd() {
    if (!S.ytMode || S.streamState === 'loading') return;
    var key = 'yt:' + S.loadSeq;
    if (S.endKey === key) return;
    S.endKey = key;
    clearInterval(S.ytPoll); S.ytPoll = null;
    S.playing = false;
    finishTrack();
  }

  function checkYouTubeEnd() {
    if (!S.ytMode || !S.ytPlayer || !S.ytReady || S.starting || !S.playing) return;
    try {
      var st = S.ytPlayer.getPlayerState();
      var d = S.ytPlayer.getDuration() || 0;
      var ct = S.ytPlayer.getCurrentTime() || 0;
      if (st === 0 || (d > 0 && ct >= d - 0.08)) finishYouTubeEnd();
    } catch (e) {}
  }

  // --- Выбор и проверка зеркал -------------------------------------------

  function delay(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  function loadHostHealth() {
    try {
      var raw = localStorage.getItem(HOST_KEY);
      if (!raw) return;
      var d = JSON.parse(raw);
      if (d && typeof d === 'object' && !Array.isArray(d)) S.hostHealth = d;
    } catch (e) {}
  }

  function saveHostHealth() {
    try {
      var out = {};
      Object.keys(S.hostHealth).forEach(function (k) {
        var e = S.hostHealth[k];
        if (!e) return;
        out[k] = {
          ok: Number(e.ok) || 0,
          latency: Number(e.latency) || 0,
          failAt: Number(e.failAt) || 0
        };
      });
      localStorage.setItem(HOST_KEY, JSON.stringify(out));
    } catch (e) {}
  }

  function cloudHostOf(url) {
    // Понимает и исходный companion-адрес, и прямой videoplayback, на
    // который он редиректит (его отдаёт та же проверка зеркал).
    var m = /^(https:\/\/[^/]+)\/(?:companion\/)?(?:latest_version|videoplayback)/i.exec(url || '');
    return m ? m[1].toLowerCase() : null;
  }

  // Чем выше оценка, тем раньше пробуем хост: быстрые и надёжные — первыми,
  // недавно упавшие — в конец (но не навсегда).
  function hostPenalty(url) {
    var h = cloudHostOf(url);
    if (!h) return 0;
    var e = S.hostHealth[h];
    if (!e) return 0;
    var p = 0;
    var failAt = Number(e.failAt) || 0;
    if (failAt && Date.now() - failAt < 3 * 60 * 1000) {
      p -= 1000 - Math.min(999, (Date.now() - failAt) / 180);
    }
    if (Number(e.ok) > 0) p += 60;
    var lat = Number(e.latency) || 0;
    if (lat > 0) p -= Math.min(45, lat / 100);
    return p;
  }

  function orderCloudUrls(urls) {
    return urls.map(function (u, i) { return { u: u, i: i, p: hostPenalty(u) }; })
      .sort(function (a, b) { return (b.p - a.p) || (a.i - b.i); })
      .map(function (x) { return x.u; });
  }

  function markHostOk(url, ms) {
    var h = cloudHostOf(url);
    if (!h) return;
    var e = S.hostHealth[h] || (S.hostHealth[h] = {});
    e.ok = (Number(e.ok) || 0) + 1;
    e.latency = Math.round(Number(e.latency) ? Number(e.latency) * 0.6 + ms * 0.4 : ms);
    e.failAt = 0;
    saveHostHealth();
  }

  function markHostFail(url) {
    var h = cloudHostOf(url);
    if (!h) return;
    var e = S.hostHealth[h] || (S.hostHealth[h] = {});
    e.failAt = Date.now();
    saveHostHealth();
  }

  // Проверка зеркала: берём только первые ~1 КБ потока и сразу обрываем
  // загрузку. Раньше тело ответа не читалось/не отменялось, и браузер
  // молча качал ПОЛНЫЕ треки с пяти зеркал параллельно — это забивало канал
  // и connection pool, а сам трек так и висел на «загрузке…».
  // Заодно запоминаем прямой URL после редиректа (videoplayback): он
  // начинает играть почти сразу, без повторного медленного 302.
  var PROBE_TIMEOUT = 6000;

  function probeHostUrl(url) {
    return new Promise(function (resolve) {
      var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      var t0 = Date.now();
      var done = false;
      var guard = null;
      function finish(res) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (guard) { clearTimeout(guard); guard = null; }
        if (ctrl) { try { ctrl.abort(); } catch (e) {} }
        resolve(res);
      }
      var timer = setTimeout(function () { finish(null); }, PROBE_TIMEOUT);
      fetch(url, {
        headers: { Range: 'bytes=0-1023' },
        cache: 'no-store',
        signal: ctrl ? ctrl.signal : undefined
      }).then(function (r) {
        if (r.status !== 200 && r.status !== 206) { finish({ ok: false }); return; }
        var ct = String(r.headers.get('content-type') || '');
        if (/text\/html|application\/json/i.test(ct)) { finish({ ok: false }); return; }
        var finalUrl = r.url && r.url !== url ? r.url : '';
        function ok() { finish({ ok: true, ms: Date.now() - t0, url: finalUrl }); }
        if (r.body && r.body.getReader) {
          var rd = r.body.getReader();
          guard = setTimeout(function () { finish({ ok: false }); }, 2500);
          rd.read().then(function (c) {
            if (c && !c.done && c.value && c.value.length) ok();
            else finish({ ok: false });
          }, function () { finish({ ok: false }); });
        } else {
          ok();
        }
      }).catch(function () { finish({ ok: false }); });
    });
  }

  // Заполняет target по мере ответов: pickNextUrl видит уже готовые результаты,
  // не дожидаясь самых медленных хостов. onFirst(u, r) вызывается один раз —
  // как только первое зеркало реально отдало байты.
  function probeCloudHosts(urls, target, onFirst) {
    var map = target || {};
    var firstSent = false;
    return Promise.all(urls.map(function (u) {
      return probeHostUrl(u).then(function (r) {
        if (!r) return;
        map[u] = r;
        if (r.ok && !firstSent) {
          firstSent = true;
          if (onFirst) { try { onFirst(u, r); } catch (e) {} }
        }
      });
    })).then(function () { return map; });
  }

  function pickNextUrl(pending, tried, probeMap) {
    var left = pending.filter(function (u) { return !tried[u]; });
    if (!left.length) return null;
    if (probeMap && Object.keys(probeMap).length) {
      var ok = [], unknown = [], bad = [];
      left.forEach(function (u) {
        var p = probeMap[u];
        if (p && p.ok) ok.push(u);
        else if (!p) unknown.push(u);
        else bad.push(u);
      });
      ok.sort(function (a, b) { return (probeMap[a].ms || 99999) - (probeMap[b].ms || 99999); });
      if (ok.length) return ok[0];
      if (unknown.length) return unknown[0];
      return bad[0];
    }
    return left[0];
  }

  // --- Офлайн-кэш прослушанных треков (IndexedDB) --------------------------
  // Как в SoundCloud: недавно игравшие треки (и следующий в очереди) целиком
  // сохраняются на устройстве. Без интернета приложение открывается из кэша
  // service worker, история доступна, а сохранённые треки играют локально.
  var OFFLINE_DB = 'yt-eq-offline-audio';
  var OFFLINE_STORE = 'tracks';
  var OFFLINE_INDEX_KEY = 'pwa-eq-player-offline-index';
  var OFFLINE_MAX_TRACKS = 15;
  var OFFLINE_MAX_TOTAL = 50 * 1024 * 1024;
  var OFFLINE_MAX_FILE = 25 * 1024 * 1024;
  var OFFLINE_MAX_DUR = 40 * 60;
  var offlineDbPromise = null;
  var offlineIndex = null;
  // Blob-ы сохранённых треков в памяти: позволяют запускать локальную копию
  // синхронно, без await перед audio.play(). В фоне iOS это критично:
  // после окончания трека JS может заснуть на любом await до play().
  var offlineMem = {};
  var offlineWarmStarted = false;
  var offlineQueue = [];
  var offlineWorking = false;
  var offlineFailed = {};

  function offlineLoadIndex() {
    if (offlineIndex) return offlineIndex;
    offlineIndex = {};
    try {
      var raw = localStorage.getItem(OFFLINE_INDEX_KEY);
      var parsed = raw ? JSON.parse(raw) : null;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) offlineIndex = parsed;
    } catch (e) {}
    return offlineIndex;
  }

  function offlineSaveIndex() {
    try { localStorage.setItem(OFFLINE_INDEX_KEY, JSON.stringify(offlineIndex || {})); } catch (e) {}
  }

  function offlineIndexHas(id) {
    return !!(id && offlineLoadIndex()[id]);
  }

  function offlineIdb() {
    if (offlineDbPromise) return offlineDbPromise;
    offlineDbPromise = new Promise(function (resolve, reject) {
      if (!window.indexedDB) { reject(new Error('IndexedDB недоступен')); return; }
      var req;
      try { req = indexedDB.open(OFFLINE_DB, 1); } catch (e) { reject(e); return; }
      req.onupgradeneeded = function () {
        var db = req.result;
        if (!db.objectStoreNames.contains(OFFLINE_STORE)) db.createObjectStore(OFFLINE_STORE, { keyPath: 'id' });
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error || new Error('IndexedDB')); };
    }).catch(function (e) {
      offlineDbPromise = null;
      throw e;
    });
    return offlineDbPromise;
  }

  function offlineGet(id) {
    return offlineIdb().then(function (db) {
      return new Promise(function (resolve) {
        try {
          var tx = db.transaction(OFFLINE_STORE, 'readonly');
          var req = tx.objectStore(OFFLINE_STORE).get(id);
          req.onsuccess = function () { resolve(req.result || null); };
          req.onerror = function () { resolve(null); };
        } catch (e) { resolve(null); }
      });
    }).catch(function () { return null; });
  }

  function offlineDelete(id) {
    if (id) delete offlineMem[id];
    return offlineIdb().then(function (db) {
      return new Promise(function (resolve) {
        try {
          var tx = db.transaction(OFFLINE_STORE, 'readwrite');
          tx.objectStore(OFFLINE_STORE).delete(id);
          tx.oncomplete = function () { resolve(true); };
          tx.onerror = function () { resolve(false); };
          tx.onabort = function () { resolve(false); };
        } catch (e) { resolve(false); }
      });
    }).catch(function () { return false; });
  }

  function offlinePut(rec) {
    return offlineIdb().then(function (db) {
      return new Promise(function (resolve, reject) {
        try {
          var tx = db.transaction(OFFLINE_STORE, 'readwrite');
          tx.objectStore(OFFLINE_STORE).put(rec);
          tx.oncomplete = function () { resolve(true); };
          tx.onerror = function () { reject(tx.error || new Error('IndexedDB')); };
          tx.onabort = function () { reject(tx.error || new Error('IndexedDB')); };
        } catch (e) { reject(e); }
      });
    });
  }

  // Храним не больше 15 треков и ~60 МБ; самые старые вытесняются.
  function offlinePrune() {
    var idx = offlineLoadIndex();
    var ids = Object.keys(idx);
    ids.sort(function (a, b) { return ((idx[b] && idx[b].ts) || 0) - ((idx[a] && idx[a].ts) || 0); });
    var total = 0;
    var removed = false;
    for (var i = 0; i < ids.length; i++) {
      var e = idx[ids[i]] || {};
      var size = Number(e.size) || 0;
      if (i >= OFFLINE_MAX_TRACKS || total + size > OFFLINE_MAX_TOTAL) {
        delete idx[ids[i]];
        delete offlineMem[ids[i]];
        offlineDelete(ids[i]);
        removed = true;
      } else {
        total += size;
      }
    }
    if (removed) offlineSaveIndex();
  }

  function offlineTouch(id) {
    var idx = offlineLoadIndex();
    if (idx[id]) {
      idx[id].ts = Date.now();
      offlineSaveIndex();
    }
  }

  // После запуска приложения заранее поднимаем сохранённые треки из
  // IndexedDB в память. Тогда переключение на них (в т.ч. из фона) идёт
  // синхронно, без ожидания базы перед audio.play().
  function offlineWarmMem() {
    if (offlineWarmStarted) return;
    offlineWarmStarted = true;
    offlineIdb().then(function (db) {
      return new Promise(function (resolve) {
        try {
          var tx = db.transaction(OFFLINE_STORE, 'readonly');
          var req = tx.objectStore(OFFLINE_STORE).getAll();
          req.onsuccess = function () { resolve(req.result || []); };
          req.onerror = function () { resolve([]); };
        } catch (e) { resolve([]); }
      });
    }).then(function (recs) {
      var idx = offlineLoadIndex();
      var changed = false;
      (recs || []).forEach(function (rec) {
        if (!rec || !rec.id || !rec.blob || rec.blob.size < 2048) return;
        var e = idx[rec.id];
        if (!e) return;
        // Записи, сохранённые прежними версиями, тоже проверяем: если файл
        // не совпадает по размеру с записью в индексе или явно оборван по
        // длительности — удаляем, чтобы он не «доигрывал» тишину в конце.
        var sizeMismatch = Number(e.size) > 0 && Math.abs(Number(e.size) - rec.blob.size) > 2048;
        if (sizeMismatch || !offlineLooksComplete(rec.blob.size, rec.durationSec, 0, 0)) {
          delete idx[rec.id];
          changed = true;
          delete offlineMem[rec.id];
          try { offlineDelete(rec.id); } catch (e2) {}
          return;
        }
        offlineMem[rec.id] = rec.blob;
      });
      if (changed) offlineSaveIndex();
    }).catch(function () {
      offlineWarmStarted = false;
    });
  }

  function offlineRevokeUrl() {
    if (S.offlineUrl) {
      try { URL.revokeObjectURL(S.offlineUrl); } catch (e) {}
      S.offlineUrl = '';
    }
  }

  function offlineUiRefresh() {
    try {
      var hc = document.getElementById('historyCard');
      if (hc && !hc.classList.contains('hidden')) renderHistory();
    } catch (e) {}
  }

  function offlineCandidates(track, preferredUrl) {
    var id = track.youtube.id;
    var urls = [];
    function add(u) { if (u && urls.indexOf(u) < 0) urls.push(u); }
    if (preferredUrl && /^(\/|https?:)/i.test(preferredUrl)) add(preferredUrl);
    if (S.cloud) {
      cloudStreamCandidates(id, track.youtube.region).forEach(add);
      return orderCloudUrls(urls);
    }
    add('/api/stream?id=' + encodeURIComponent(id));
    return urls;
  }

  // Аудиопоток itag 140 (m4a, ~129.5 кбит/с) всегда весит ~16186 байт/с.
  // Если загрузка в кэш оборвалась (iOS часто режет её в фоне) и файл
  // сохранился недокачанным, плеер потом «доигрывает» тишину в конце:
  // звук пропадает, а полоска и секунды продолжают идти. Поэтому сверяем
  // размер файла с длительностью, а если в прямом URL после редиректа есть
  // точные clen/dur — сверяем и с ними.
  var OFFLINE_BPS = 16186;

  function offlineUrlNum(u, k) {
    var m = new RegExp('[?&]' + k + '=([^&#]+)').exec(String(u || ''));
    if (!m) return 0;
    var v = Number(decodeURIComponent(m[1]));
    return isFinite(v) && v > 0 ? v : 0;
  }

  function offlineLooksComplete(size, durSec, clen, audioDur) {
    size = Number(size) || 0;
    if (size < 2048) return false;
    if (clen > 0) return Math.abs(size - clen) <= 2048;
    var d = Number(audioDur) || Number(durSec) || 0;
    if (!(d > 0)) return true;
    var expected = d * OFFLINE_BPS;
    var tol = Math.max(expected * 0.025, 2.5 * OFFLINE_BPS);
    return size >= expected - tol && size <= expected + tol;
  }

  // Выбрасываем битую/оборванную копию из памяти, индекса и базы, чтобы
  // трек заново скачался с сети.
  function offlineDropBad(id) {
    if (!id) return;
    delete offlineMem[id];
    delete offlineFailed[id];
    var idx = offlineLoadIndex();
    if (idx[id]) { delete idx[id]; offlineSaveIndex(); }
    try { offlineDelete(id); } catch (e) {}
  }

  // Скачивает один трек целиком и кладёт в IndexedDB. Возвращает true при успехе.
  async function offlineDownload(item) {
    var track = item.track;
    var id = item.id;
    var urls = offlineCandidates(track, item.url);
    for (var i = 0; i < urls.length && i < 4; i++) {
      if (!navigator.onLine) return false;
      if (offlineIndexHas(id)) return true;
      var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      var timer = null;
      try {
        var o = { cache: 'no-store' };
        if (ctrl) {
          o.signal = ctrl.signal;
          timer = setTimeout(function () { try { ctrl.abort(); } catch (e) {} }, 60000);
        }
        var res = await fetch(urls[i], o);
        if (timer) { clearTimeout(timer); timer = null; }
        // Только полный ответ: 206 Partial Content — это кусок файла.
        if (res.status !== 200) continue;
        var len = Number(res.headers.get('content-length')) || 0;
        if (len > OFFLINE_MAX_FILE) return false;
        var ctype = String(res.headers.get('content-type') || '');
        if (/text\/html|application\/json/i.test(ctype)) continue;
        // Прямой URL после редиректа несёт точные размер (clen) и длительность (dur).
        var finalUrl = String(res.url || '');
        var clen = offlineUrlNum(finalUrl, 'clen');
        var udur = offlineUrlNum(finalUrl, 'dur');
        if (clen && clen > OFFLINE_MAX_FILE) return false;
        var blob = await res.blob();
        if (!blob || blob.size < 2048 || blob.size > OFFLINE_MAX_FILE) continue;
        var btype = String(blob.type || ctype || '');
        if (/text\/html|application\/json/i.test(btype)) continue;
        var dur = Number(track.youtube.durationSec) || 0;
        // Совсем маленький файл для длинного трека — скорее всего ошибка зеркала.
        if (dur > 30 && blob.size < 100 * 1024) continue;
        // Оборванная загрузка (сервер закрыл соединение раньше времени или
        // iOS заморозил вкладку) — не сохраняем, иначе в конце трека будет тишина.
        if (len && Math.abs(blob.size - len) > 2048) continue;
        if (!offlineLooksComplete(blob.size, dur, clen, udur)) continue;
        blob = blob.slice(0, blob.size, 'audio/mp4');
        var rec = {
          id: id,
          blob: blob,
          size: blob.size,
          ts: Date.now(),
          title: track.youtube.title || track.name || '',
          channel: track.youtube.channel || '',
          durationSec: dur,
          thumbnail: track.youtube.thumbnail || ''
        };
        await offlinePut(rec);
        offlineMem[id] = rec.blob;
        var idx = offlineLoadIndex();
        idx[id] = {
          id: id, size: rec.size, ts: rec.ts, title: rec.title,
          channel: rec.channel, durationSec: rec.durationSec, thumbnail: rec.thumbnail
        };
        offlineSaveIndex();
        offlinePrune();
        try {
          if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(function () {});
        } catch (e) {}
        offlineUiRefresh();
        return true;
      } catch (e) {
        if (timer) clearTimeout(timer);
      }
    }
    return false;
  }

  function offlinePump() {
    if (offlineWorking || !offlineQueue.length) return;
    // В фоне не качаем тяжёлые треки: это конкурирует с потоком и может
    // мешать фоновому воспроизведению на iOS. Догрузим, когда откроют экран.
    if (document.visibilityState === 'hidden') return;
    var item = offlineQueue.shift();
    offlineWorking = true;
    offlineDownload(item).then(function (ok) {
      if (!ok) offlineFailed[item.id] = Date.now();
    }).catch(function () {
      offlineFailed[item.id] = Date.now();
    }).then(function () {
      offlineWorking = false;
      offlinePump();
    });
  }

  function offlineEnqueue(track, preferredUrl, highPriority) {
    if (!track || !track.youtube || !track.youtube.id) return;
    var id = track.youtube.id;
    if (offlineIndexHas(id)) return;
    if (offlineFailed[id] && Date.now() - offlineFailed[id] < 10 * 60 * 1000) return;
    if (navigator.onLine === false) return;
    var dur = Number(track.youtube.durationSec) || 0;
    if (dur > OFFLINE_MAX_DUR) return; // длинные миксы не кэшируем
    offlineQueue = offlineQueue.filter(function (q) { return q.id !== id; });
    var item = { id: id, track: track, url: preferredUrl || '' };
    if (highPriority) offlineQueue.unshift(item);
    else offlineQueue.push(item);
    offlinePump();
  }

  // Сохраняем только что заигравший трек и заранее подгружаем следующий.
  function offlineScheduleForTrack(track, url) {
    if (!track || track.source !== 'youtube') return;
    offlineEnqueue(track, url && !/^blob:|^offline:/i.test(url) ? url : '', true);
    if (track === currentTrack()) {
      var next = S.tracks[S.index + 1];
      if (next && next.youtube && next.youtube.id !== track.youtube.id) offlineEnqueue(next, '', false);
    }
  }

  // Запускает локальную копию из памяти. Возвращает промис (true — заиграл,
  // false — не подошёл, null — устарело) или null, если копии в памяти нет.
  // Важно: startStreamAttempt (и a.play()) вызывается синхронно, без await.
  function startCachedPlaybackFromMem(track, token) {
    var id = track && track.youtube && track.youtube.id;
    var blob = id ? offlineMem[id] : null;
    if (!blob || blob.size < 2048) return null;
    if (!offlineLooksComplete(blob.size, Number(track.youtube.durationSec) || 0, 0, 0)) {
      offlineDropBad(id);
      return null;
    }
    return startCachedBlob(track, token, blob);
  }

  function startCachedBlob(track, token, blob) {
    var a = ensureAudioElement();
    if (!S.bgMode) attachAudioNode();
    stopSource();
    S.streamMode = true;
    S.offlinePlaying = true;
    offlineRevokeUrl();
    var blobUrl = '';
    try { blobUrl = URL.createObjectURL(blob); } catch (e) { S.offlinePlaying = false; return Promise.resolve(false); }
    S.offlineUrl = blobUrl;
    a.dataset.playKey = String(token);
    a.dataset.srcOrigin = '';
    offlineTouch(track.youtube.id);
    return startStreamAttempt(a, blobUrl, track, token, false, 6000).then(function (res) {
      if (token !== S.loadSeq || currentTrack() !== track || res.status === 'stale') return null;
      if (res.status === 'playing') {
        updateUI();
        offlineScheduleForTrack(track, '');
        return true;
      }
      // Локальная копия не заиграла — убираем её и пробуем сеть.
      try { a.pause(); } catch (e) {}
      offlineRevokeUrl();
      S.offlinePlaying = false;
      if (res.status === 'error') {
        offlineDelete(track.youtube.id);
        var idx1 = offlineLoadIndex();
        if (idx1[track.youtube.id]) { delete idx1[track.youtube.id]; offlineSaveIndex(); }
      }
      return false;
    });
  }

  // Офлайн-фолбэк: памяти ещё нет (например, приложение только что открыли
  // без сети) — читаем копию из IndexedDB. В обычном онлайн-режиме этот путь
  // не используется, чтобы не делать await перед audio.play().
  async function startCachedPlaybackAsync(track, token) {
    var rec = null;
    try { rec = await offlineGet(track.youtube.id); } catch (e) {}
    if (token !== S.loadSeq || currentTrack() !== track) return null;
    var badRec = rec && rec.blob && (
      rec.blob.size < 2048 ||
      (Number(rec.size) > 0 && Math.abs(Number(rec.size) - rec.blob.size) > 2048) ||
      !offlineLooksComplete(rec.blob.size, rec.durationSec || Number(track.youtube.durationSec) || 0, 0, 0)
    );
    if (!rec || !rec.blob || badRec) {
      if (rec) offlineDropBad(track.youtube.id);
      return false;
    }
    offlineMem[track.youtube.id] = rec.blob;
    return await startCachedBlob(track, token, rec.blob);
  }

  function isPageHidden() {
    try { return document.visibilityState === 'hidden'; } catch (e) { return false; }
  }

  // Companion-зеркала на холодную отвечают 2–8 с (302 на видеопоток), поэтому
  // 4.5 с не хватало: первая попытка обрывалась прямо перед стартом звука.
  // Параллельная проверка зеркал обычно находит быстрое за 1–2 с, а этот
  // таймаут — запасной, если проверка не сработала.
  var STREAM_START_TIMEOUT = 7000;
  var STREAM_LOCAL_TIMEOUT = 8000;
  var STREAM_RESUME_TIMEOUT = 3000;
  var STREAM_RESUME_TIMEOUT_BG = 3000;
  var STREAM_TOTAL_BUDGET = 24000;
  var PLAY_GUARD_MS = 32000;
  // В фоне/на экране блокировки iOS даёт сети и таймерам меньше ресурсов:
  // не рубим первое зеркало через 4.5 с, иначе трек переключится, а звук
  // так и не начнётся до открытия приложения.
  var STREAM_START_TIMEOUT_BG = 15000;
  var STREAM_LOCAL_TIMEOUT_BG = 18000;
  var STREAM_TOTAL_BUDGET_BG = 45000;
  var PLAY_GUARD_MS_BG = 75000;

  // Одна попытка запуска потока. Возвращает промис, который всегда
  // разрешается статусом: playing | error | timeout | blocked | stale.
  // play() вызывается синхронно — это важно для пользовательского жеста на iOS.
  function startStreamAttempt(a, url, track, token, resume, timeoutMs, box) {
    var t0 = Date.now();
    if (!resume) {
      a.dataset.videoId = track.youtube.id;
      a.dataset.streamUrl = url;
      // Старые метаданные (и старая duration) к новому src не относятся.
      delete a.dataset.metaId;
      a.dataset.metaDur = '';
      // Присвоение src само запускает загрузку. Вызов load() сразу после
      // него прерывает play() (AbortError) — поэтому его здесь нет.
      a.src = url;
      // Старый blob-URL от предыдущего офлайн-трека теперь можно освободить
      // (новый src уже подставлен).
      if (S.offlineUrl && S.offlineUrl !== url) {
        try { URL.revokeObjectURL(S.offlineUrl); } catch (e) {}
        S.offlineUrl = '';
      }
    }
    setStreamRate(sourceRate());
    a.volume = S.bgMode ? S.volume : 1;
    // При возобновлении уже загруженного элемента не трогаем currentTime:
    // он и так на месте паузы, а лишний seek заставляет заново ходить в сеть.
    if (!resume && S.offset > 0) {
      try { a.currentTime = S.offset; } catch (e) {}
    }

    var done = false, resolveFn;
    var promise = new Promise(function (resolve) { resolveFn = resolve; });
    var hidden = isPageHidden();
    var limit = resume ? (hidden ? STREAM_RESUME_TIMEOUT_BG : STREAM_RESUME_TIMEOUT)
      : (timeoutMs || (S.cloud
        ? (hidden ? STREAM_START_TIMEOUT_BG : STREAM_START_TIMEOUT)
        : (hidden ? STREAM_LOCAL_TIMEOUT_BG : STREAM_LOCAL_TIMEOUT)));
    var timer = null;
    var extraLeft = !resume && (S.cloud || hidden) ? (hidden ? 3 : 2) : 0;
    function armTimer(ms) {
      clearTimeout(timer);
      timer = setTimeout(function () {
        if (done) return;
        if (stale()) { finish('stale'); return; }
        if (!a.paused && a.currentTime > 0.05) { finish('playing'); return; }
        var rs = a.readyState;
        var ahead = 0;
        try {
          var b = a.buffered;
          if (b && b.length) ahead = b.end(b.length - 1) - (a.currentTime || 0);
        } catch (e) {}
        // Медленная мобильная сеть: поток уже реально грузится (есть
        // метаданные/буфер), не обрываем его на полпути к другим зеркалам —
        // даём ещё немного времени, но не бесконечно.
        if (extraLeft > 0 && !a.paused && !a.error &&
            (rs >= 2 || ahead > 0.2 || (isPageHidden() && (rs >= 1 || a.networkState === 2)))) {
          extraLeft--;
          armTimer(isPageHidden() ? 7000 : 3500);
          return;
        }
        finish('timeout');
      }, ms);
    }

    function cleanup() {
      clearTimeout(timer);
      a.removeEventListener('playing', onPlaying);
      a.removeEventListener('error', onErr);
    }
    function finish(status) {
      if (done) return;
      done = true;
      cleanup();
      resolveFn({ status: status, ms: Date.now() - t0 });
    }
    // Отмена попытки снаружи (например, когда проверка нашла более быстрое
    // зеркало): снимаем таймер и слушатели, не помечая зеркало битым.
    if (box) box.cancel = function () { finish('cancelled'); };
    function stale() { return token !== S.loadSeq; }
    function onPlaying() { finish(stale() ? 'stale' : 'playing'); }
    function onErr() { finish(stale() ? 'stale' : 'error'); }

    a.addEventListener('playing', onPlaying);
    a.addEventListener('error', onErr);
    armTimer(limit);

    var played = null;
    try { played = a.play(); } catch (e) { finish('error'); }
    if (played && typeof played.then === 'function') {
      played.then(function () {}, function (err) {
        if (done) return;
        if (stale()) { finish('stale'); return; }
        var name = err && err.name;
        if (name === 'NotAllowedError') { finish('blocked'); return; }
        if (name === 'AbortError') {
          // play() прерван сменой src — пробуем ещё раз, если элемент на паузе.
          setTimeout(function () {
            if (done) return;
            if (stale()) { finish('stale'); return; }
            if (!a.paused) return;
            try {
              var p2 = a.play();
              if (p2 && typeof p2.then === 'function') {
                p2.then(function () {}, function (e2) {
                  if (done) return;
                  if (e2 && e2.name === 'NotAllowedError') finish('blocked');
                  else if (e2 && e2.name !== 'AbortError') finish('error');
                });
              }
            } catch (e) { finish('error'); }
          }, 60);
          return;
        }
        finish('error');
      });
    }
    return promise;
  }

  async function startStreamPlayback(track, token, opts) {
    var a = ensureAudioElement();
    if (!S.bgMode) attachAudioNode();
    stopSource();
    S.streamMode = true;

    // Продолжение после паузы/прерывания: если в элементе уже лежит этот же
    // трек (сеть или blob из кэша), не пересоздаём src и не ждём сеть/базу —
    // просто продолжаем играть с места паузы. Это важно для команды Play с
    // наушников/экрана блокировки: после минуты паузы старое соединение может
    // быть уже мёртвым, поэтому ждём его недолго (3 с) и при неудаче
    // перезапускаем трек с той же позиции из кэша или со свежего зеркала.
    if (opts && opts.nativeResume && !a.error && !a.ended &&
        a.dataset.videoId === track.youtube.id && a.readyState >= 1 &&
        (a.getAttribute('src') || '')) {
      var curSrc0 = a.currentSrc || a.getAttribute('src') || '';
      var at0 = Number(a.currentTime) || 0;
      if (!(S.offset > 0) && at0 > 0.25) S.offset = at0;
      if (S.offset > 0 && Math.abs(at0 - S.offset) > 1) {
        try { a.currentTime = S.offset; } catch (e0) {}
      }
      a.dataset.playKey = String(token);
      S.offlinePlaying = /^blob:/i.test(curSrc0);
      var rn0 = await startStreamAttempt(a, curSrc0, track, token, true);
      if (token !== S.loadSeq || currentTrack() !== track || rn0.status === 'stale') return;
      if (rn0.status === 'playing') {
        try { delete a.dataset.failedUrl; } catch (eD) {}
        if (!S.offlinePlaying) markHostOk(a.dataset.srcOrigin || curSrc0, rn0.ms);
        offlineScheduleForTrack(track, S.offlinePlaying ? '' : (a.dataset.srcOrigin || curSrc0));
        updateUI();
        return;
      }
      if (rn0.status === 'blocked') {
        var beR = new Error('autoplay blocked'); beR.code = 'blocked'; throw beR;
      }
      // Не получилось продолжить — дальше обычный путь (кэш / свежее зеркало).
      try { a.dataset.failedUrl = curSrc0 || a.dataset.srcOrigin || ''; } catch (e1) {}
      try { a.pause(); } catch (e2) {}
      S.offlinePlaying = false;
    }

    // Сначала проверяем офлайн-кэш: если трек уже сохранён на устройстве,
    // играем локальный файл (мгновенный старт и работает без интернета).
    // Копию из памяти запускаем синхронно — БЕЗ await до audio.play():
    // в фоне iOS после окончания трека JS может заснуть на await, и тогда
    // новый трек «переключился», но не заиграл до открытия приложения.
    var cachedMem = startCachedPlaybackFromMem(track, token);
    if (cachedMem) {
      var cached = await cachedMem;
      if (cached === true) return;
      if (cached === null) return;
      S.offlinePlaying = false;
    }
    if (navigator.onLine === false) {
      // Сети нет, а в памяти копии ещё нет (приложение только что открыли) —
      // можно подождать чтение из IndexedDB.
      var cachedOff = await startCachedPlaybackAsync(track, token);
      if (cachedOff === true) return;
      if (cachedOff === null) return;
      S.offlinePlaying = false;
    }
    if (navigator.onLine === false) {
      var offErr = new Error('offline');
      offErr.code = 'offline';
      throw offErr;
    }
    // Ключ этой попытки: по нему сторож конца понимает, что завершился
    // именно текущий поток, а не запоздавшее событие прошлого трека.
    a.dataset.playKey = String(token);
    var attemptTimeout = opts && opts.timeout;
    var budget = (opts && opts.budget) || (isPageHidden() ? STREAM_TOTAL_BUDGET_BG : STREAM_TOTAL_BUDGET);

    var urls = S.cloud
      ? cloudStreamCandidates(track.youtube.id, track.youtube.region)
      : ['/api/stream?id=' + encodeURIComponent(track.youtube.id)];

    var currentSrc = a.getAttribute('src') || '';
    // Тот же трек уже загружен в элемент — продолжаем с места паузы,
    // не перезагружая поток заново. src может быть как исходным адресом
    // зеркала, так и прямым videoplayback после редиректа.
    var tried0 = false;
    var same = a.dataset.videoId === track.youtube.id && currentSrc &&
      (urls.indexOf(currentSrc) >= 0 ||
       (a.dataset.srcOrigin && urls.indexOf(a.dataset.srcOrigin) >= 0)) &&
      a.dataset.failedUrl !== currentSrc &&
      a.dataset.failedUrl !== a.dataset.srcOrigin &&
      a.readyState >= 1;
    // В режиме EQ громкостью управляет master-gain, в фоне — сам элемент.
    a.volume = S.bgMode ? S.volume : 1;

    if (same) {
      if (S.offset > 0) {
        try { a.currentTime = S.offset; } catch (e) {}
      }
      if (token !== S.loadSeq || currentTrack() !== track) return;
      var r0 = await startStreamAttempt(a, currentSrc, track, token, true);
      if (token !== S.loadSeq || currentTrack() !== track || r0.status === 'stale') return;
      if (r0.status === 'playing') {
        markHostOk(currentSrc, r0.ms);
        offlineScheduleForTrack(track, a.dataset.srcOrigin || currentSrc);
        return;
      }
      if (r0.status === 'blocked') {
        var be0 = new Error('autoplay blocked'); be0.code = 'blocked'; throw be0;
      }
      // Возобновить не вышло — перезагружаем трек с зеркал.
      a.dataset.failedUrl = currentSrc;
      markHostFail(currentSrc);
      tried0 = true;
    }

    var pending = S.cloud ? orderCloudUrls(urls) : urls.slice();
    var tried = {};        // испробованные исходные адреса зеркал
    var triedSrc = {};     // испробованные фактические src (включая прямые URL)
    if (tried0 && currentSrc) {
      triedSrc[currentSrc] = 1;
      var o0 = a.dataset.srcOrigin || (urls.indexOf(currentSrc) >= 0 ? currentSrc : '');
      if (o0) { tried[o0] = 1; triedSrc[o0] = 1; }
    }
    var deadline = Date.now() + budget;
    var lastStatus = '';
    var probeMap = {};
    var probeWait = null;
    var deferred = [];     // прямые URL, которые стоит попробовать позже

    // Сразу запускаем параллельную проверку всех зеркал (лёгкий Range-
    // запрос, обрывается после первых байт). Проверяем и в фоне: при
    // автопереходе на заблокированном экране это позволяет за секунду
    // переключиться с медленного зеркала на быстрое, не дожидаясь 15 с.
    if (S.cloud && pending.length > 1) {
      probeWait = new Promise(function (resolve) {
        var done = false;
        function win(u, r) { if (!done) { done = true; resolve({ url: u, res: r }); } }
        probeCloudHosts(pending, probeMap, win).then(function () {
          if (!done) { done = true; resolve(null); }
        });
      });
      probeWait.then(function () {}, function () {});
    }

    function anyProbeOk() {
      for (var k = 0; k < pending.length; k++) {
        var p = probeMap[pending[k]];
        if (p && p.ok) return true;
      }
      return false;
    }

    function offerDirect(orig, src) {
      if (!src || src === orig || triedSrc[src]) return;
      for (var i = 0; i < deferred.length; i++) {
        if (deferred[i].src === src) return;
      }
      deferred.push({ orig: orig, src: src });
    }

    function sourceFor(orig) {
      var p = probeMap[orig];
      if (S.cloud && p && p.ok && p.url && !triedSrc[p.url]) return p.url;
      return orig;
    }

    function takeNext() {
      // Сначала — прямые URL, уже подтверждённые проверкой (например, тот же
      // хост после таймаута медленного 302).
      for (var d = 0; d < deferred.length; d++) {
        var it = deferred[d];
        if (triedSrc[it.src]) continue;
        tried[it.orig] = 1;
        triedSrc[it.src] = 1;
        return { orig: it.orig, src: it.src };
      }
      for (var k = 0; k < pending.length + 1; k++) {
        var orig = pickNextUrl(pending, tried, probeMap);
        if (!orig) return null;
        tried[orig] = 1;
        var src = sourceFor(orig);
        if (triedSrc[src] || triedSrc[orig]) continue;
        triedSrc[src] = 1;
        return { orig: orig, src: src };
      }
      return null;
    }

    // Одна попытка запуска; в облаке на переднем плане — с гонкой против
    // проверки зеркал: как только проверка нашла быстрый рабочий URL,
    // переключаемся на него, не дожидаясь таймаута (до 7 с) текущего.
    async function runAttempt(pick, useProbe) {
      var orig = pick.orig, src = pick.src;
      a.dataset.srcOrigin = orig;
      var box = {};
      var startedAt = Date.now();
      var att = startStreamAttempt(a, src, track, token, false, attemptTimeout, box);
      if (!useProbe) return { res: await att, orig: orig, src: src };

      var race = await new Promise(function (resolve) {
        var settled = false;
        function done(v) { if (!settled) { settled = true; resolve(v); } }
        att.then(function (r) { done({ att: r }); });
        probeWait.then(function (w) {
          if (!w || !w.url) return;
          var wOrig = w.url;
          var wSrc = (w.res && w.res.url) || wOrig;
          if (!wSrc || triedSrc[wSrc] || wSrc === src) return;
          if (cloudHostOf(wOrig) === cloudHostOf(src)) {
            // То же зеркало: если загрузка уже реально идёт (есть метаданные
            // или буфер), не рвём её. Если же за ~1.8 с ничего не пришло,
            // перезапускаем с уже проверенного прямого URL — он минует
            // повторный медленный редирект.
            offerDirect(wOrig, wSrc);
            var rsNow = a.readyState, aheadNow = 0;
            try {
              var bb = a.buffered;
              if (bb && bb.length) aheadNow = bb.end(bb.length - 1) - (a.currentTime || 0);
            } catch (e) {}
            if (rsNow >= 2 || aheadNow > 0.3) return;
            var waitMore = Math.min(1800, 2500) - (Date.now() - startedAt);
            if (waitMore <= 0) { done({ probe: true, orig: wOrig, src: wSrc }); return; }
            setTimeout(function () {
              if (settled) return;
              if (a.readyState >= 2 || (!a.paused && a.currentTime > 0.05)) return;
              done({ probe: true, orig: wOrig, src: wSrc });
            }, waitMore + 400);
            return;
          }
          done({ probe: true, orig: wOrig, src: wSrc });
        }, function () {});
      });

      if (race.att) return { res: race.att, orig: orig, src: src };
      // Проверка нашла более быстрое зеркало — отменяем текущую попытку.
      box.cancel();
      await att;
      if (!a.paused && a.currentTime > 0.05) {
        // Первое зеркало всё же успело заиграть — оставляем его.
        return { res: { status: 'playing', ms: Date.now() - startedAt }, orig: orig, src: src };
      }
      tried[race.orig] = 1;
      triedSrc[race.src] = 1;
      if (token !== S.loadSeq || currentTrack() !== track) {
        return { res: { status: 'stale' }, orig: race.orig, src: race.src };
      }
      if (Date.now() > deadline) {
        return { res: { status: 'timeout', ms: 0 }, orig: race.orig, src: race.src };
      }
      a.dataset.srcOrigin = race.orig;
      var r2 = await startStreamAttempt(a, race.src, track, token, false, attemptTimeout);
      return { res: r2, orig: race.orig, src: race.src };
    }

    var attempts = 0;
    while (attempts < pending.length + 2) {
      if (token !== S.loadSeq || currentTrack() !== track) return;
      if (Date.now() > deadline) break;
      if (attempts > 0 && probeWait && !anyProbeOk()) {
        // Дадим недолго проверке шанс найти быстрое зеркало.
        await Promise.race([probeWait, delay(1000)]);
        if (token !== S.loadSeq || currentTrack() !== track) return;
      }
      var pick = takeNext();
      if (!pick) break;
      attempts++;
      var useProbe = !!(probeWait && !anyProbeOk());
      var run = await runAttempt(pick, useProbe);
      var res = run.res;
      if (token !== S.loadSeq || currentTrack() !== track || !res || res.status === 'stale') return;

      if (res.status === 'playing') {
        delete a.dataset.failedUrl;
        markHostOk(run.orig || run.src, res.ms);
        offlineScheduleForTrack(track, run.orig || run.src);
        return;
      }
      if (res.status === 'blocked') {
        // Зеркало тут ни при чём (iOS не дал запустить звук в фоне) —
        // не помечаем его битым, чтобы после возврата в приложение
        // сразу повторить тот же адрес.
        var be = new Error('autoplay blocked'); be.code = 'blocked'; throw be;
      }
      if (res.status === 'cancelled') continue;
      lastStatus = res.status;
      a.dataset.failedUrl = run.src;
      markHostFail(run.src);
      if (run.orig && run.orig !== run.src) markHostFail(run.orig);
      try { a.pause(); } catch (e) {}
    }

    throw new Error(lastStatus === 'timeout' ? 'зеркала не ответили' : 'поток недоступен');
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

  function fetchTimeout(url, opts, ms) {
    var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var o = {};
    if (opts) for (var k in opts) if (Object.prototype.hasOwnProperty.call(opts, k)) o[k] = opts[k];
    if (ctrl) o.signal = ctrl.signal;
    var timer = setTimeout(function () { if (ctrl) { try { ctrl.abort(); } catch (e) {} } }, ms || 10000);
    return fetch(url, o).then(function (r) { clearTimeout(timer); return r; },
      function (e) { clearTimeout(timer); throw e; });
  }

  function normalizeTitle(s) {
    return String(s || '').toLowerCase()
      .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
      .replace(/[^a-zа-яё0-9]+/gi, ' ')
      .trim();
  }

  var ALT_BAD_WORDS = /\b(slowed|reverb|speed\s*up|sped\s*up|nightcore|8d|bass\s*boost(?:ed)?|remix|cover|karaoke|instrumental|reaction|clips?|shorts|teaser|preview|live|concert|full\s*album|mashup|loop|ai)\b/i;

  // Альтернатива должна быть тем же треком, а не случайным видео с похожим
  // словом в названии: сверяем длительность, ключевые слова и отсеиваем
  // замедления/ремиксы/нарезки.
  function isGoodAlternative(track, cand) {
    if (!cand || !cand.id || cand.id === track.youtube.id) return false;
    var origTitle = (track.youtube && track.youtube.title) || track.name || '';
    var origDur = Number(track.youtube && track.youtube.durationSec) || 0;
    var candDur = Number(cand.durationSec) || 0;
    if (origDur && candDur) {
      if (Math.abs(candDur - origDur) > Math.max(25, origDur * 0.25)) return false;
    }
    if (ALT_BAD_WORDS.test(cand.title || '') && !ALT_BAD_WORDS.test(origTitle)) return false;
    var a = normalizeTitle(origTitle);
    var b = normalizeTitle(cand.title);
    var words = a.split(/\s+/).filter(function (w) { return w.length >= 4; });
    if (words.length) {
      var hit = words.some(function (w) { return b.indexOf(w) >= 0; });
      if (!hit) return false;
    } else if (a && b.indexOf(a) < 0) {
      return false;
    }
    return true;
  }

  async function findAlternative(track) {
    try {
      var title = track.name || (track.youtube && track.youtube.title) || '';
      var channel = (track.youtube && track.youtube.channel) || '';
      if (S.cloud) {
        // В облаке «альтернативная загрузка» — это поиск другого ролика через
        // то же зеркало. Он только затягивал загрузку и подсовывал чужое
        // видео, поэтому в облаке сразу сообщаем об ошибке, без подмены.
        return null;
      }
      var q = new URLSearchParams({
        id: track.youtube.id,
        title: title,
        channel: channel
      });
      var res = await fetchTimeout('/api/alternatives?' + q.toString(), null, 8000);
      if (!res.ok) return null;
      var data = await res.json();
      var items = (data && data.items) || [];
      for (var j = 0; j < items.length; j++) {
        if (isGoodAlternative(track, items[j])) return items[j];
      }
      return null;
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
    els.trackMeta.classList.add('loading');
    await ensureBuffer(track);
    if (token !== S.loadSeq || currentTrack() !== track || !track.buffer) return;
    els.trackMeta.classList.remove('loading');

    if (S.offset >= track.buffer.duration - 0.02) S.offset = 0;

    var src = ctx.createBufferSource();
    src.buffer = track.buffer;
    src.playbackRate.value = sourceRate();
    S.source = src;
    connectSource(src);

    S.playing = true;
    S.streamState = 'playing';
    S.anchor = ctx.currentTime + 0.04;
    src.onended = function () {
      if (S.source === src && S.playing) finishTrack();
    };
    src.start(S.anchor, S.offset);
  }

  async function play(opts) {
    if (S.playing) return;
    var track = currentTrack();
    if (!track) { els.searchInput.focus(); return; }
    initAudioSession();
    // В фоновом режиме YouTube-поток играет напрямую, Web Audio не нужен.
    var needCtx = track.source !== 'youtube' || !S.bgMode;
    var ctx = needCtx ? initAudio() : null;
    if (needCtx && !ctx) return;

    // Новый запуск отменяет предыдущий (например, если пользователь выбрал
    // другой трек, пока предыдущий ещё грузился): старый токен устареет.
    S.wantPlay = true;
    S.starting = true;
    var token = ++S.loadSeq;
    S.manualPause = false;
    S.autoPaused = false;
    S.streamState = 'loading';
    S.loadNote = '';
    if (track.source === 'youtube') S.streamMode = true;
    applyTrackMeta();
    updateUI();
    // Страховка от «вечной загрузки»: если за это время трек так и не
    // заиграл (зависший запрос, молчащий сервер и т.п.) — ошибка и стоп.
    var guard = setTimeout(function () {
      if (token !== S.loadSeq || currentTrack() !== track) return;
      S.loadSeq++;
      S.starting = false;
      S.playing = false;
      S.ytMode = false;
      clearTimeout(S.ytWatch); S.ytWatch = null;
      clearInterval(S.ytPoll); S.ytPoll = null;
      stopStream();
      S.streamMode = false;
      S.streamState = 'error';
      S.loadNote = '';
      // Если приложение было свёрнуто/заблокировано, не хороним запуск:
      // повторим автоматически, когда экран снова откроют.
      S.wantPlay = isPageHidden();
      showError('Долго не удаётся загрузить трек. Проверьте интернет и нажмите ▶, чтобы повторить.');
      updateUI();
    }, isPageHidden() ? PLAY_GUARD_MS_BG : PLAY_GUARD_MS);
    try {
      if (ctx) {
        await ctx.resume().catch(function () {});
        if (S.master) S.master.gain.setTargetAtTime(S.volume, ctx.currentTime, 0.01);
      }
      if (token !== S.loadSeq || currentTrack() !== track) return;
      stopYouTube();
      S.ytMode = false;

      if (track.source === 'youtube') {
        try {
          await startStreamPlayback(track, token, (opts && opts.nativeResume) ? { nativeResume: true } : undefined);
        } catch (streamErr) {
          if (token !== S.loadSeq || currentTrack() !== track) return;
          if (streamErr && streamErr.code === 'blocked') throw streamErr;
          var alt = null;
          // Подмена трека на «похожий» осталась только для локального
          // сервера (yt-dlp). В облаке её нет: только сам трек и быстрая
          // понятная ошибка, если зеркало его не отдаёт.
          if (!S.cloud) {
            S.loadNote = 'поток не отвечает, ищу другую загрузку…';
            applyTrackMeta(); updateUI();
            try { alt = await findAlternative(track); } catch (e) {}
            if (token !== S.loadSeq || currentTrack() !== track) return;
          }
          if (alt) {
            console.warn('Using playable alternative:', alt.id, alt.title);
            var orig = {
              id: track.youtube.id,
              title: track.youtube.title,
              channel: track.youtube.channel,
              thumbnail: track.youtube.thumbnail,
              durationSec: track.youtube.durationSec,
              name: track.name,
              alternativeOf: track.alternativeOf
            };
            applyAlternative(track, alt);
            S.loadNote = 'загружаю альтернативную загрузку…';
            applyTrackMeta(); updateUI();
            try {
              await startStreamPlayback(track, token);
            } catch (e2) {
              if (e2 && e2.code === 'blocked') throw e2;
              alt = null;
              // Возвращаем исходные данные трека, чтобы в плеере не осталось
              // чужое название, если альтернатива не сработала.
              track.youtube.id = orig.id;
              track.youtube.title = orig.title;
              track.youtube.channel = orig.channel;
              track.youtube.thumbnail = orig.thumbnail;
              track.youtube.durationSec = orig.durationSec;
              track.name = orig.name;
              if (orig.alternativeOf === undefined) {
                try { delete track.alternativeOf; } catch (e3) {}
              } else {
                track.alternativeOf = orig.alternativeOf;
              }
              if (token !== S.loadSeq || currentTrack() !== track) return;
              renderTrackInfo(); updateUI();
            }
          }
          if (!alt) {
            if (token !== S.loadSeq || currentTrack() !== track) return;
            if (S.bgMode || S.cloud) {
              // В фоновом режиме iPhone (и в облаке на десктопе, где
              // YouTube-iframe всё равно часто недоступен) не тратим время
              // на скрытый плеер — сразу понятная ошибка.
              throw new Error('stream');
            }
            stopStream();
            S.streamMode = false;
            S.streamState = 'loading';
            S.loadNote = '';
            applyTrackMeta(); updateUI();
            try {
              await playYouTube(track, token);
            } catch (ytErr) {
              throw new Error('stream');
            }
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
        S.playing = false;
        S.loadNote = '';
        var code = String((err && err.code) || (err && err.message) || err);
        var blocked = code === 'blocked' || /autoplay/i.test(code);
        if (blocked && isPageHidden()) {
          // iOS не разрешил запуск в фоне (заблокированный экран). Это не
          // ошибка трека: держим паузу и синхронно пробуем снова, как только
          // приложение снова станет видимым.
          S.streamState = 'paused';
          S.wantPlay = true;
          applyTrackMeta();
          updateUI();
          updateMediaSession();
        } else {
          // Если старый поток не успел замениться новым (например, офлайн
          // без кэша), не оставляем его играть под чужой строкой плеера.
          if (S.audio && !S.audio.paused) { try { S.audio.pause(); } catch (e) {} }
          S.streamState = 'error';
          S.wantPlay = isPageHidden();
          if (blocked) {
            showError('Не удалось запустить звук. Нажмите ▶ ещё раз.');
          } else if (/blocked|unavailable|недоступ|заблок|blocked it/i.test(code)) {
            showError('Ролик недоступен. Попробуйте другой результат или включите VPN.');
          } else if (code === 'offline' || navigator.onLine === false) {
            if (!isPageHidden()) offlinePlayFeedback();
            showError('Нет интернета. Этот трек не сохранён на устройстве — доступны сохранённые треки из истории.');
          } else {
            showError('Не удалось загрузить трек. Проверьте интернет и нажмите ▶, чтобы повторить.');
          }
        }
      }
    } finally {
      clearTimeout(guard);
      if (token === S.loadSeq) {
        S.starting = false;
        updateUI();
      }
    }
  }

  // Сверяет состояние плеера с реальным состоянием <audio>. Нужно после
  // возврата из фона/с экрана блокировки: пока страница спала, iOS могла сама
  // поставить трек на паузу (кнопка на наушниках) или, наоборот, сама
  // продолжить его — без наших обработчиков событий.
  function syncStreamFromAudio() {
    if (!S.streamMode || !S.audio) return false;
    var a = S.audio;
    var t = currentTrack();
    var id = t && t.youtube && t.youtube.id;
    if (!id || a.dataset.videoId !== id) return false;
    // Элемент реально играет — принимаем это состояние, даже если событие
    // 'playing' потерялось, пока страница была заморожена.
    if (!a.paused && !a.ended) {
      if (S.playing && S.streamState === 'playing' && !S.manualPause && S.wantPlay) return false;
      S.starting = false;
      S.playing = true;
      S.streamState = 'playing';
      S.loadNote = '';
      S.manualPause = false;
      S.autoPaused = false;
      S.interrupted = false;
      S.wantPlay = true;
      setStreamRate(sourceRate());
      applyTrackMeta();
      return true;
    }
    // Идёт запуск — не вмешиваемся: play() сам разберётся с таймаутами.
    if (S.starting) return false;
    // Элемент стоит на паузе, а в состоянии всё ещё «играет» — значит,
    // паузу нажали, пока страница спала, и событие 'pause' не обработалось.
    if (S.playing || S.streamState === 'playing' || S.streamState === 'buffering') {
      S.playing = false;
      S.streamState = 'paused';
      S.offset = a.currentTime || 0;
      if (isInterrupted()) {
        // Прерывание (звонок, Siri): после него продолжим сами.
        S.autoPaused = true;
      } else {
        S.autoPaused = false;
        S.manualPause = true;
        S.wantPlay = false;
      }
      applyTrackMeta();
      return true;
    }
    return false;
  }

  // Страховка для фона: если запуск трека не удался, пока экран был
  // заблокирован/приложение свёрнуто (iOS не дал play() или не хватило
  // времени), при возврате в приложение продолжаем с того же трека.
  function resumeWantedPlayback() {
    if (!S.wantPlay || S.manualPause || isInterrupted()) return;
    if (S.playing || S.starting) return;
    if (!currentTrack()) return;
    // Звук уже реально идёт, просто событие playing потерялось — не
    // перезапускаем трек, а синхронизируем состояние интерфейса.
    if (S.streamMode && S.audio && !S.audio.paused && !S.audio.ended) {
      S.playing = true;
      S.streamState = 'playing';
      S.loadNote = '';
      setStreamRate(sourceRate());
      applyTrackMeta();
      updateUI();
      updateMediaSession();
      return;
    }
    // nativeResume: если в элементе уже лежит этот же трек (в т.ч. blob из
    // кэша), продолжаем его без пересоздания src; иначе обычный запуск.
    play({ nativeResume: true });
  }

  function pause() {
    S.wantPlay = false;
    S.autoPaused = false;
    if (S.streamMode && S.audio) {
      S.offset = S.audio.currentTime || 0;
      S.manualPause = true;
      try { S.audio.pause(); } catch (e) {}
      S.playing = false;
      S.streamState = 'paused';
      applyTrackMeta();
      updateUI(); updateMediaSession();
      return;
    }
    if (S.ytMode && S.ytPlayer && S.ytReady) {
      clearTimeout(S.ytWatch); S.ytWatch = null;
      S.offset = currentPos();
      try { S.ytPlayer.pauseVideo(); } catch (e) {}
      S.playing = false; S.streamState = 'paused'; applyTrackMeta(); updateUI(); updateMediaSession();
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

  // Нет интернета и трек не сохранён: нажатие на ▶ даёт отклик —
  // вибрация (где поддерживается) и «вздрагивание» кнопки (работает и на iPhone,
  // где navigator.vibrate недоступен).
  function offlinePlayFeedback() {
    try { if (navigator.vibrate) navigator.vibrate(70); } catch (e) {}
    var btns = [els.playBtn, els.miniPlay];
    for (var i = 0; i < btns.length; i++) {
      var b = btns[i];
      if (!b) continue;
      b.classList.remove('offline-shake');
      void b.offsetWidth;
      b.classList.add('offline-shake');
      (function (btn) {
        setTimeout(function () { btn.classList.remove('offline-shake'); }, 450);
      })(b);
    }
  }

  function togglePlay() {
    if (S.playing) { pause(); return; }
    // Звук уже идёт, просто состояние не успело обновиться — синхронизируем.
    if (!S.starting && S.streamMode && S.audio && !S.audio.paused && !S.audio.ended) {
      S.playing = true;
      S.streamState = 'playing';
      S.manualPause = false;
      applyTrackMeta();
      updateUI();
      updateMediaSession();
      return;
    }
    play({ nativeResume: true });
  }

  // Плеер «в работе»: играет, грузится, стоит на паузе или словил ошибку.
  // Важно для «следующий»/«предыдущий» (в т.ч. с экрана блокировки): после
  // паузы или красной ошибки кнопка должна не просто выбрать трек, а
  // запустить его. После «Стоп» (streamState/idle) — только выбрать.
  function isPlayActive() {
    if (S.playing || S.starting || S.streamMode || S.ytMode) return true;
    var st = S.streamState;
    return st === 'loading' || st === 'buffering' || st === 'paused' || st === 'error';
  }

  function stop() {
    S.wantPlay = false;
    stopYouTube();
    S.ytMode = false;
    stopStream();
    stopAll();
    S.offset = 0;
    updateUI();
    updateMediaSession();
  }

  function finishTrack() {
    // Следующий трек по очереди: selectTrack сам остановит текущий и
    // синхронно запустит новый. Никаких лишних stopStream/pause до этого —
    // на iOS в фоне пауза между треками может оборвать аудиосессию.
    if (S.index >= 0 && S.index < S.tracks.length - 1) {
      selectTrack(S.index + 1, true);
      return;
    }
    stopYouTube();
    S.ytMode = false;
    stopStream({ keepAudio: true });
    stopAll();
    if (S.jam.active) {
      jamContinue();
    } else {
      // Очередь закончилась (или джем выключен): останавливаемся, но ▶
      // должен заново запустить этот трек с начала, а не упираться в конец.
      S.wantPlay = false;
      S.offset = 0;
      if (S.audio) {
        try { S.audio.currentTime = 0; } catch (e) {}
      }
      S.playing = false;
      S.streamState = 'idle';
      applyTrackMeta();
      updateUI();
      updateMediaSession();
    }
  }

  function seekTo(sec) {
    if (S.streamMode && S.audio) {
      var sdur = streamDuration(S.audio);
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
    // В фоновом режиме при автопереходе/переключении не ставим старый поток
    // на паузу: новый src подменится и play() вызовется в том же тике.
    var keepAudio = !!(autoplay && S.bgMode && S.audio && S.streamMode);
    stopYouTube();
    S.ytMode = false;
    stopStream({ keepAudio: keepAudio });
    stopAll();
    if (!S.tracks.length) { S.index = -1; renderTrackInfo(); renderQueue(); renderHistory(); updateUI(); return; }
    S.index = (i + S.tracks.length) % S.tracks.length;
    S.offset = 0;
    renderTrackInfo();
    renderQueue();
    renderHistory();
    markActiveRows();
    updateUI();
    updateMediaSession();
    if (autoplay) play();
  }

  function stepTrack(dir) {
    if (!S.tracks.length) return;
    // «Следующий»/«Предыдущий» всегда запускают выбранный трек — и во время
    // паузы, и после красной ошибки, и после конца очереди, и с экрана
    // блокировки (Media Session).
    selectTrack(S.index + dir, true);
  }

  // --- Скачивание трека в файл (MP3) ---------------------------------------
  // Поток YouTube (m4a/AAC) отдаётся зеркалами с CORS, поэтому сначала
  // скачиваем его в память (с прогрессом), затем декодируем через Web Audio
  // и кодируем в MP3 (Shine WASM в Worker) прямо в браузере — и в облачном
  // режиме тоже. Скачивается только выбранный трек, плеер не переключается.
  // Файл получает имя «Исполнитель - Название.mp3». На iPhone он попадает
  // в «Файлы» → «Загрузки», на компьютере — в «Загрузки».

  var DL_MAX_BYTES = 300 * 1024 * 1024;
  var toastTimer = null;

  function toast(text, opts) {
    opts = opts || {};
    if (!els.toast) return;
    clearTimeout(toastTimer);
    toastTimer = null;
    els.toast.textContent = text || '';
    els.toast.classList.toggle('error', !!opts.error);
    els.toast.classList.toggle('show', !!text);
    if (text && !opts.persist) {
      toastTimer = setTimeout(function () {
        els.toast.classList.remove('show');
      }, opts.ms || 3500);
    }
  }

  function fmtBytes(n) {
    n = Number(n) || 0;
    if (n >= 1048576) return (n / 1048576).toFixed(1).replace('.', ',') + ' МБ';
    return Math.max(1, Math.round(n / 1024)) + ' КБ';
  }

  function sanitizeFileName(s) {
    return String(s || '')
      .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]+/g, ' ')
      .replace(/\s+/g, ' ')
      .replace(/^[\s.]+|[\s.]+$/g, '')
      .slice(0, 110)
      .trim();
  }

  function downloadBaseName(item) {
    var title = String(item.title || 'track').replace(/\s+/g, ' ').trim() || 'track';
    var artist = '';
    try { artist = seedArtist(item) || ''; } catch (e) {}
    var name = title;
    if (artist && title.toLowerCase().indexOf(artist.toLowerCase()) !== 0) {
      name = artist + ' - ' + title;
    }
    return sanitizeFileName(name) || ('track-' + (item.id || 'audio'));
  }

  var MP3_BITRATE = 192;
  var MP3_MAX_SEC = 15 * 60;
  // Shine: quality 0 — самый быстрый режим (без психоакустики), ~50× реального
  // времени на слабом ПК; для 3–4-минутного трека это считанные секунды.
  var MP3_QUALITY = 0;
  var MP3_CHUNK_SEC = 4;

  function paintEncodeProgress(pct, force) {
    var d = S.dl;
    var now = Date.now();
    pct = Math.max(0, Math.min(100, Math.floor(pct)));
    if (!force) {
      if (now - d.lastPaint < 160) return;
      if (pct === d.lastPct && now - d.lastPaint < 700) return;
    }
    d.lastPaint = now;
    d.lastPct = pct;
    toast('Кодирую в MP3: ' + pct + '% · «' + d.title + '»', { persist: true });
  }

  function yieldToUi() {
    return new Promise(function (resolve) { setTimeout(resolve, 0); });
  }

  // Кодируем PCM в MP3 в фоновом Worker (Shine WASM): страница не подвисает,
  // прогресс обновляется по мере готовности кадров.
  function encodePcmWorker(buf, seq) {
    return new Promise(function (resolve, reject) {
      var worker;
      try {
        worker = new Worker('mp3-worker.js', { type: 'module' });
      } catch (e) {
        var we = new Error('worker недоступен');
        we.code = 'worker-unavailable';
        reject(we);
        return;
      }
      var channels = buf.numberOfChannels > 1 ? 2 : 1;
      var sampleRate = buf.sampleRate || 44100;
      var left = buf.getChannelData(0);
      var right = channels === 2 ? buf.getChannelData(1) : null;
      var total = buf.length;
      var step = Math.max(1152, sampleRate * MP3_CHUNK_SEC);
      var out = [];
      var outBytes = 0;
      var off = 0;
      var started = false;
      var over = false;

      function done(err, blob) {
        if (over) return;
        over = true;
        try { worker.terminate(); } catch (e) {}
        if (err) reject(err); else resolve(blob);
      }
      function fail(msg, code) {
        var err = new Error(msg || 'кодировщик MP3 недоступен');
        if (code) err.code = code;
        done(err);
      }
      worker.addEventListener('error', function (ev) {
        if (ev && ev.preventDefault) ev.preventDefault();
        fail((ev && ev.message) || 'кодировщик MP3 не загрузился',
          started ? 'worker-error' : 'worker-load');
      });
      worker.addEventListener('message', function (ev) {
        var m = ev.data || {};
        if (over) return;
        if (m.cmd === 'ready') {
          started = true;
          send();
          return;
        }
        if (m.cmd === 'encoded') {
          var u8 = new Uint8Array(m.data, 0, m.len || 0);
          if (u8.length) { out.push(u8); outBytes += u8.length; }
          off += m.sent || 0;
          paintEncodeProgress(total ? off / total * 100 : 100, off >= total);
          if (seq !== S.dl.seq) { done(new Error('отменено')); return; }
          send();
          return;
        }
        if (m.cmd === 'done') {
          var tail = new Uint8Array(m.data, 0, m.len || 0);
          if (tail.length) { out.push(tail); outBytes += tail.length; }
          if (seq !== S.dl.seq) { done(new Error('отменено')); return; }
          if (!outBytes) { done(new Error('не удалось закодировать MP3')); return; }
          paintEncodeProgress(100, true);
          done(null, new Blob(out, { type: 'audio/mpeg' }));
          return;
        }
        if (m.cmd === 'error') fail(m.message || 'ошибка кодировщика', 'worker-error');
      });
      function send() {
        if (over) return;
        if (off >= total) {
          worker.postMessage({ cmd: 'finish' });
          return;
        }
        var n = Math.min(step, total - off);
        var l = left.slice(off, off + n);
        var r = right ? right.slice(off, off + n) : null;
        var transfer = [l.buffer];
        if (r) transfer.push(r.buffer);
        worker.postMessage({
          cmd: 'chunk', seq: seq, l: l.buffer, r: r ? r.buffer : null, samples: n
        }, transfer);
      }
      worker.postMessage({
        cmd: 'start', sampleRate: sampleRate, channels: channels,
        bitrate: MP3_BITRATE, quality: MP3_QUALITY, total: total
      });
    });
  }

  // Запасной путь для старых браузеров без module Worker: тот же Shine,
  // но в основном потоке, с уступанием очереди между чанками.
  async function encodePcmMainThread(buf, seq) {
    var mod = await import('./shine.js');
    await mod.Shine.initialized;
    var channels = buf.numberOfChannels > 1 ? 2 : 1;
    var sampleRate = buf.sampleRate || 44100;
    var left = buf.getChannelData(0);
    var right = channels === 2 ? buf.getChannelData(1) : null;
    var total = buf.length;
    var step = Math.max(1152, sampleRate * MP3_CHUNK_SEC);
    var enc = new mod.Shine({
      samplerate: sampleRate, bitrate: MP3_BITRATE, channels: channels, quality: MP3_QUALITY
    });
    var out = [];
    var outBytes = 0;
    for (var off = 0; off < total; off += step) {
      var n = Math.min(step, total - off);
      var l = left.subarray(off, off + n);
      var r = right ? right.subarray(off, off + n) : null;
      var e = enc.encode(channels === 2 ? [l, r] : [l]);
      if (e && e.length) { out.push(e); outBytes += e.length; }
      paintEncodeProgress((off + n) / total * 100, off + n >= total);
      await yieldToUi();
      if (seq !== S.dl.seq) throw new Error('отменено');
    }
    var tail = enc.close();
    if (tail && tail.length) { out.push(tail); outBytes += tail.length; }
    if (!outBytes) throw new Error('не удалось закодировать MP3');
    paintEncodeProgress(100, true);
    return new Blob(out, { type: 'audio/mpeg' });
  }

  async function encodePcmToMp3(buf, seq) {
    if (window.Worker) {
      try {
        return await encodePcmWorker(buf, seq);
      } catch (e) {
        if (seq !== S.dl.seq) throw e;
        // Отмена — не повод запускать запасной путь.
        if (e && !e.code) throw e;
      }
    }
    return await encodePcmMainThread(buf, seq);
  }

  // Декодируем m4a через Web Audio в PCM и кодируем в MP3 (Shine WASM)
  // прямо в браузере: так MP3 получается и в облачном режиме, без сервера.
  async function encodeMp3(blob, seq) {
    var d = S.dl;
    d.stage = 'mp3';
    updateDownloadUI();
    toast('Готовлю MP3: декодирую аудио…', { persist: true });
    var arr = await blob.arrayBuffer();
    if (seq !== S.dl.seq) throw new Error('отменено');
    var OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    var AC = window.AudioContext || window.webkitAudioContext;
    var ctx = null;
    try {
      ctx = OAC ? new OAC(2, 1, 44100) : (AC ? new AC() : null);
    } catch (e) {
      try { ctx = AC ? new AC() : null; } catch (e2) { ctx = null; }
    }
    if (!ctx) throw new Error('браузер не умеет декодировать аудио');
    var buf;
    try {
      buf = await decode(ctx, arr);
    } catch (e) {
      throw new Error('не удалось декодировать аудио в MP3');
    } finally {
      try { if (ctx.close) ctx.close(); } catch (e3) {}
    }
    arr = null;
    if (seq !== S.dl.seq) throw new Error('отменено');
    if (!buf || !buf.length || !buf.numberOfChannels) throw new Error('пустое аудио');
    if (buf.duration > MP3_MAX_SEC) {
      throw new Error('трек длиннее 15 минут — для MP3 не хватит памяти');
    }
    paintEncodeProgress(0, true);
    return await encodePcmToMp3(buf, seq);
  }

  function triggerBlobDownload(blob, fileName, type) {
    var out = blob;
    if (type && blob.type !== type) out = new Blob([blob], { type: type });
    var url = URL.createObjectURL(out);
    var a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.rel = 'noopener';
    a.style.display = 'none';
    document.body.appendChild(a);
    try { a.click(); } catch (e) {}
    setTimeout(function () {
      try { if (a.parentNode) a.parentNode.removeChild(a); } catch (e) {}
    }, 1500);
    // Ссылку освобождаем с запасом: Safari на iOS начинает загрузку не сразу.
    setTimeout(function () {
      try { URL.revokeObjectURL(url); } catch (e) {}
    }, 180000);
  }

  function updateDownloadUI() {
    var d = S.dl || {};
    Array.prototype.forEach.call(document.querySelectorAll('[data-dl]'), function (btn) {
      var id = btn.getAttribute('data-dl');
      var active = !!d.id && d.id === id;
      var saved = !!S.saved[id];
      btn.disabled = active;
      btn.classList.toggle('downloading', active);
      btn.classList.toggle('saved', saved && !active);
      var label = active ? '…' : (saved ? '✓' : '↓');
      if (btn.textContent !== label) btn.textContent = label;
      var tip = active
      ? (d.stage === 'mp3' ? 'Кодирование в MP3…' : 'Скачивание…')
      : (saved ? 'Скачать ещё раз' : 'Скачать трек в файл (MP3)');
      if (btn.title !== tip) { btn.title = tip; btn.setAttribute('aria-label', tip); }
    });
    if (els.downloadBtn) {
      var t = currentTrack();
      var yt = t && t.source === 'youtube' && t.youtube && t.youtube.id;
      var activeNow = !!(yt && d.id === yt);
      var savedNow = !!(yt && S.saved[yt]);
      els.downloadBtn.classList.toggle('hidden', !yt);
      els.downloadBtn.disabled = !yt || activeNow;
      els.downloadBtn.classList.toggle('downloading', activeNow);
      els.downloadBtn.classList.toggle('saved', savedNow && !activeNow);
      var l2 = activeNow ? '…' : (savedNow ? '✓' : '↓');
      if (els.downloadBtn.textContent !== l2) els.downloadBtn.textContent = l2;
      var tip2 = activeNow
        ? (d.stage === 'mp3' ? 'Кодирование в MP3…' : 'Скачивание…')
        : (savedNow ? 'Скачать ещё раз' : 'Скачать трек в файл (MP3)');
      if (els.downloadBtn.title !== tip2) {
        els.downloadBtn.title = tip2;
        els.downloadBtn.setAttribute('aria-label', tip2);
      }
    }
  }

  function dlButton(item, cls) {
    var b = document.createElement('button');
    b.type = 'button';
    b.className = cls || 'dl';
    b.setAttribute('data-dl', item.id || '');
    b.textContent = S.saved[item.id] ? '✓' : '↓';
    b.title = S.saved[item.id] ? 'Скачать ещё раз' : 'Скачать трек в файл (MP3)';
    b.setAttribute('aria-label', b.title);
    b.addEventListener('click', function (e) {
      e.preventDefault();
      e.stopPropagation();
      // Скачиваем именно этот трек: снимок полей строки, а не «текущий трек»
      // плеера. Клик по «↓» не запускает и не переключает воспроизведение.
      downloadTrack({
        id: item.id,
        title: item.title || '',
        channel: item.channel || '',
        artist: item.artist || '',
        durationSec: item.durationSec || 0,
        region: item.region || ''
      });
    });
    return b;
  }

  function paintDownloadProgress(force) {
    var d = S.dl;
    var now = Date.now();
    var pct = d.total > 0 ? Math.min(100, Math.floor(d.loaded / d.total * 100)) : -1;
    if (!force) {
      if (now - d.lastPaint < 160) return;
      if (pct >= 0 && pct === d.lastPct && now - d.lastPaint < 700) return;
    }
    d.lastPaint = now;
    d.lastPct = pct;
    var amount = pct >= 0
      ? pct + '% · ' + fmtBytes(d.loaded) + (d.total ? ' из ' + fmtBytes(d.total) : '')
      : fmtBytes(d.loaded);
    toast('Скачивание: ' + amount + ' · «' + d.title + '»', { persist: true });
  }

  async function fetchAudioBlob(url, seq) {
    var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = null;
    var d = S.dl;
    function arm(ms) {
      if (!ctrl) return;
      clearTimeout(timer);
      timer = setTimeout(function () { try { ctrl.abort(); } catch (e) {} }, ms);
    }
    d.ctrl = ctrl;
    arm(45000);
    try {
      var res = await fetch(url, { signal: ctrl ? ctrl.signal : undefined, credentials: 'omit' });
      if (!res.ok) {
        var msg = '';
        try { msg = (await res.text()).slice(0, 100); } catch (e2) {}
        throw new Error('HTTP ' + res.status + (msg ? ' · ' + msg : ''));
      }
      var ctype = String(res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      if (/^(text\/|application\/json)/.test(ctype)) throw new Error('источник вернул не аудио');
      if (!ctype || ctype === 'application/octet-stream' || ctype === 'binary/octet-stream') {
        ctype = 'audio/mp4';
      }
      var total = Number(res.headers.get('content-length')) || 0;
      if (!total) {
        var cr = String(res.headers.get('content-range') || '').match(/\/(\d+)\s*$/);
        if (cr) total = Number(cr[1]) || 0;
      }
      if (total > DL_MAX_BYTES) throw new Error('файл больше 300 МБ');
      d.total = total;
      var blob;
      if (res.body && res.body.getReader) {
        var reader = res.body.getReader();
        var chunks = [], loaded = 0;
        arm(30000);
        while (true) {
          var step = await reader.read();
          if (step.done) break;
          if (seq !== S.dl.seq) {
            try { reader.cancel(); } catch (e3) {}
            throw new Error('отменено');
          }
          arm(30000);
          chunks.push(step.value);
          loaded += step.value.byteLength;
          d.loaded = loaded;
          paintDownloadProgress();
        }
        blob = new Blob(chunks, { type: ctype });
      } else {
        blob = await res.blob();
        d.loaded = blob.size;
      }
      if (!blob.size) throw new Error('пустой файл');
      return { blob: blob, type: ctype };
    } catch (e) {
      if (e && e.name === 'AbortError') throw new Error('источник не отвечает');
      throw e;
    } finally {
      clearTimeout(timer);
      if (S.dl === d) d.ctrl = null;
    }
  }

  async function downloadAudioFile(item, seq) {
    await detectBackend();
    if (seq !== S.dl.seq) throw new Error('отменено');
    var id = item.id;
    // Резервные адреса — это только зеркала того же самого ролика (тот же id).
    // Другой трек или «похожая» загрузка никогда не подставляются.
    var urls = S.cloud
      ? orderCloudUrls(cloudStreamCandidates(id, item.region || ''))
      : ['/api/stream?id=' + encodeURIComponent(id)];
    var lastErr = null;
    for (var i = 0; i < urls.length; i++) {
      if (seq !== S.dl.seq) throw new Error('отменено');
      try {
        return await fetchAudioBlob(urls[i], seq);
      } catch (e) {
        if (seq !== S.dl.seq) throw e;
        lastErr = e;
      }
    }
    throw lastErr || new Error('нет доступных источников');
  }

  function dlErrorText(e) {
    var m = String((e && e.message) || e || '');
    if (/Failed to fetch|NetworkError|Load failed/i.test(m)) return 'нет связи с зеркалом';
    return m.slice(0, 140) || 'неизвестная ошибка';
  }

  // Скачивание никак не трогает плеер, очередь, историю и текущий трек:
  // только загрузка, декодирование и кодирование выбранного пользователем
  // ролика. Если в этот момент уже шла другая загрузка — она отменяется,
  // потому что пользователь выбрал новый трек.
  async function downloadTrack(item) {
    if (!item || !item.id) return;
    var target = {
      id: String(item.id),
      title: item.title || 'Без названия',
      channel: item.channel || '',
      artist: item.artist || '',
      region: item.region || ''
    };
    if (S.dl && S.dl.ctrl) {
      try { S.dl.ctrl.abort(); } catch (e) {}
    }
    var seq = (S.dl.seq || 0) + 1;
    S.dl = {
      seq: seq, id: target.id, title: target.title,
      name: downloadBaseName(target), loaded: 0, total: 0,
      ctrl: null, stage: 'fetch', lastPaint: 0, lastPct: -2
    };
    updateDownloadUI();
    toast('Скачивание: «' + S.dl.title + '»…', { persist: true });
    try {
      var res = await downloadAudioFile(target, seq);
      if (seq !== S.dl.seq) return;
      var mp3 = await encodeMp3(res.blob, seq);
      if (seq !== S.dl.seq) return;
      var fileName = S.dl.name + '.mp3';
      triggerBlobDownload(mp3, fileName, 'audio/mpeg');
      S.saved[target.id] = true;
      S.dl = {
        seq: seq, id: '', title: '', name: '', loaded: 0, total: 0,
        ctrl: null, stage: '', lastPaint: 0, lastPct: -2
      };
      updateDownloadUI();
      toast(IS_IOS
        ? 'Сохранено в «Файлы» → «Загрузки»: ' + fileName
        : 'Файл сохранён: ' + fileName, { ms: 5000 });
    } catch (e) {
      if (seq !== S.dl.seq) return;
      S.dl.id = '';
      S.dl.ctrl = null;
      S.dl.stage = '';
      updateDownloadUI();
      toast('Не удалось скачать: ' + dlErrorText(e), { error: true, ms: 5500 });
    }
  }

  // --- Поиск, очередь и история ------------------------------------------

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
        region: item.region || '',
        artist: item.artist || ''
      }
    };
  }

  // --- История и очередь --------------------------------------------------

  function loadHistory() {
    try {
      var raw = localStorage.getItem(HIST_KEY);
      if (!raw) return;
      var parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return;
      S.history = parsed.filter(function (h) {
        return h && typeof h.id === 'string' && h.id;
      }).map(function (h) {
        return {
          id: h.id,
          title: String(h.title || 'Без названия'),
          channel: String(h.channel || ''),
          durationSec: Number(h.durationSec) || 0,
          thumbnail: String(h.thumbnail || ''),
          views: Number(h.views) || 0,
          region: String(h.region || ''),
          artist: String(h.artist || ''),
          playedAt: Number(h.playedAt) || 0
        };
      }).slice(0, HISTORY_MAX);
    } catch (e) {}
  }

  function saveHistory() {
    try { localStorage.setItem(HIST_KEY, JSON.stringify(S.history)); } catch (e) {}
  }

  function addHistory(item) {
    if (!item || !item.id) return;
    var existing = null;
    S.history = S.history.filter(function (h) {
      if (h.id === item.id) { existing = h; return false; }
      return true;
    });
    S.history.unshift({
      id: item.id,
      title: item.title || (existing && existing.title) || 'Без названия',
      channel: item.channel || (existing && existing.channel) || '',
      durationSec: Number(item.durationSec) || (existing && existing.durationSec) || 0,
      thumbnail: item.thumbnail || (existing && existing.thumbnail) || '',
      views: Number(item.views) || (existing && existing.views) || 0,
      region: item.region || (existing && existing.region) || '',
      artist: item.artist || (existing && existing.artist) || '',
      playedAt: Date.now()
    });
    if (S.history.length > HISTORY_MAX) S.history.length = HISTORY_MAX;
    saveHistory();
    renderHistory();
  }

  function recordHistoryFromTrack(t) {
    if (!t || !t.youtube || !t.youtube.id) return;
    // Повторный play/пауза того же трека не перерисовывает список.
    if (S.history[0] && S.history[0].id === t.youtube.id &&
        Date.now() - S.history[0].playedAt < 45000) return;
    addHistory({
      id: t.youtube.id,
      title: t.youtube.title || t.name,
      channel: t.youtube.channel || '',
      durationSec: Number(t.youtube.durationSec) || 0,
      thumbnail: t.youtube.thumbnail || '',
      views: Number(t.youtube.views) || 0,
      region: t.youtube.region || '',
      artist: t.youtube.artist || ''
    });
  }

  function removeHistory(id) {
    S.history = S.history.filter(function (h) { return h.id !== id; });
    saveHistory();
    renderHistory();
    if (S.jam.active && !S.history.length) stopJam(); else updateJamButtons();
  }

  function clearHistory() {
    if (!S.history.length) return;
    if (typeof confirm === 'function' && !confirm('Очистить историю треков?')) return;
    S.history = [];
    saveHistory();
    renderHistory();
    if (S.jam.active) stopJam(); else updateJamButtons();
  }

  function renderHistory() {
    if (!els.historyItems) return;
    els.historyItems.innerHTML = '';
    if (els.clearHistoryBtn) els.clearHistoryBtn.disabled = !S.history.length;
    if (!S.history.length) {
      var empty = document.createElement('div');
      empty.className = 'empty';
      empty.textContent = 'Пока пусто. Включите любой трек — он появится здесь и будет запускаться в один тап.';
      els.historyItems.appendChild(empty);
      return;
    }
    var cur = currentTrack();
    var curId = cur && cur.youtube ? cur.youtube.id : '';
    S.history.forEach(function (h) {
      var row = document.createElement('div');
      row.className = 'hist-item' + (h.id === curId ? ' active' : '');

      var open = document.createElement('button');
      open.type = 'button';
      open.className = 'hist-open';
      open.title = h.title + (h.channel ? ' — ' + h.channel : '');
      if (h.thumbnail) {
        var img = document.createElement('img');
        img.className = 'hist-thumb';
        img.alt = '';
        img.loading = 'lazy';
        img.src = h.thumbnail;
        img.onerror = function () { img.style.visibility = 'hidden'; };
        open.appendChild(img);
      }
      var text = document.createElement('span');
      text.className = 'hist-text';
      var title = document.createElement('span');
      title.className = 'hist-title';
      title.textContent = h.title;
      var meta = document.createElement('span');
      meta.className = 'hist-meta';
      var parts = [];
      if (h.channel) parts.push(h.channel);
      if (h.durationSec) parts.push(fmtTime(h.durationSec));
      meta.textContent = parts.join(' · ');
      text.appendChild(title);
      text.appendChild(meta);
      open.appendChild(text);
      open.addEventListener('click', function () { playHistoryItem(h.id); });
      row.appendChild(open);

      row.appendChild(dlButton(h, 'hist-dl'));

      var rm = document.createElement('button');
      rm.type = 'button';
      rm.className = 'hist-remove';
      rm.textContent = '×';
      rm.title = 'Убрать из истории';
      rm.setAttribute('aria-label', 'Убрать из истории');
      rm.addEventListener('click', function () { removeHistory(h.id); });
      row.appendChild(rm);
      els.historyItems.appendChild(row);
    });
    updateDownloadUI();
  }

  function playHistoryItem(id) {
    var idx = -1;
    for (var i = 0; i < S.history.length; i++) {
      if (S.history[i].id === id) { idx = i; break; }
    }
    if (idx < 0) return;
    S.jam.active = false;
    // Вся история становится очередью воспроизведения: выбранный трек
    // играет первым, дальше по списку автоматически включается следующий,
    // а кнопки «назад/вперёд» листают историю.
    S.tracks = S.history.map(makeTrack);
    selectTrack(idx, true);
  }

  function playResult(item) {
    S.jam.active = false;
    // Плейлист = текущая выдача поиска: выбранный трек играет первым,
    // следующий/предыдущий и автопереход идут по результатам поиска.
    var list = S.results && S.results.length ? S.results : null;
    if (list && item && item.id) {
      var idx = -1;
      for (var i = 0; i < list.length; i++) {
        if (list[i] && list[i].id === item.id) { idx = i; break; }
      }
      if (idx >= 0) {
        S.tracks = list.map(makeTrack);
        selectTrack(idx, true);
        return;
      }
    }
    // Запасной путь, если список результатов уже сменился.
    for (var k = 0; k < S.tracks.length; k++) {
      if (S.tracks[k].youtube && S.tracks[k].youtube.id === item.id) {
        selectTrack(k, true);
        return;
      }
    }
    S.tracks.push(makeTrack(item));
    selectTrack(S.tracks.length - 1, true);
  }

  function addToQueue(item) {
    for (var i = 0; i < S.tracks.length; i++) {
      if (S.tracks[i].youtube && S.tracks[i].youtube.id === item.id) {
        setStatus('Трек уже в очереди');
        return;
      }
    }
    S.tracks.push(makeTrack(item));
    renderQueue();
    setStatus('Добавлено в очередь · всего ' + S.tracks.length);
  }

  function queueAllResults() {
    if (!S.results.length) return;
    S.tracks = S.results.map(makeTrack);
    selectTrack(0, true);
    setStatus('В очереди ' + S.tracks.length + ' треков');
  }

  // --- Джем: рекомендации по истории --------------------------------------

  function setJamStatus(text) {
    if (els.jamStatus) els.jamStatus.textContent = text || '';
  }

  // Приводим рекомендацию (из Invidious или поиска) к общему виду.
  function recItem(v, inst) {
    var id = v && (v.videoId || v.id);
    if (!id || !/^[A-Za-z0-9_-]{11}$/.test(id)) return null;
    var len = Number(v.lengthSeconds != null ? v.lengthSeconds : v.durationSec);
    var views = Number(v.viewCount != null ? v.viewCount : v.views);
    if (!views && v.viewCountText) {
      var m = String(v.viewCountText).replace(/\s+/g, '').replace(',', '.').match(/^([\d.]+)([KMB]?)/i);
      if (m) views = Math.round(Number(m[1]) * (({ K: 1e3, M: 1e6, B: 1e9 })[(m[2] || '').toUpperCase()] || 1));
    }
    return {
      id: id,
      title: v.title || '',
      channel: v.author || v.channel || '',
      durationSec: len > 0 && len < 86400 ? len : 0,
      views: views || 0,
      thumbnail: 'https://i.ytimg.com/vi/' + id + '/mqdefault.jpg',
      region: inst || ''
    };
  }

  function cloudOrder() {
    var order = [];
    cloudSearchSources().forEach(function (s) {
      if (s.kind === 'invidious' && order.indexOf(s.base) < 0) order.push(s.base);
    });
    if (!order.length) order.push(CLOUD_PRIMARY);
    return order;
  }

  // Облако: блок «похожие видео» из Invidious (это рекомендации самого YouTube).
  async function cloudRelated(id) {
    function build(inst) {
      return { url: inst + '/api/v1/videos/' + encodeURIComponent(id), inst: inst };
    }
    function accept(d) {
      return d && !d.error && Array.isArray(d.recommendedVideos) && d.recommendedVideos.length > 0;
    }
    var order0 = cloudOrder();
    var res = await raceJson(order0.map(build), { timeout: 4500, hedge: 1100, total: 6500, accept: accept });
    if (!res && !cloudExtras.length) {
      await Promise.race([loadCloudExtras(), delay(1500)]);
      var tried = {};
      order0.forEach(function (inst) { tried[inst] = 1; });
      var more = cloudOrder().filter(function (inst) { return !tried[inst]; });
      if (more.length) {
        res = await raceJson(more.map(build), { timeout: 4000, hedge: 900, total: 4500, accept: accept });
      }
    }
    if (!res) return [];
    return (res.data.recommendedVideos || []).map(function (v) { return recItem(v, res.inst); }).filter(Boolean);
  }

  // Локальный сервер: /api/related (регион + поиск по треку как запасной вариант).
  async function localRelated(id) {
    var r = await fetchTimeout('/api/related?id=' + encodeURIComponent(id), null, 12000);
    var d = await r.json();
    if (!r.ok) throw new Error(d.error || 'Ошибка рекомендаций');
    return (d.items || []).map(function (v) { return recItem(v, v.region || ''); }).filter(Boolean);
  }

  async function fetchRelated(id) {
    if (S.cloud) return await cloudRelated(id).catch(function () { return []; });
    return await localRelated(id);
  }

  function jamSeeds() {
    var seeds = [];
    var seen = {};
    for (var i = 0; i < S.history.length && seeds.length < 3; i++) {
      var h = S.history[i];
      if (!h || !h.id || seen[h.id]) continue;
      seen[h.id] = 1;
      seeds.push(h);
    }
    return seeds;
  }

  function artistOf(name) {
    return String(name || '').replace(/\s*-\s*Topic\s*$/i, '').trim();
  }

  // Каналы-лейблы и сборники («Ultra Records», «... VEVO»): по ним искать
  // «другие треки исполнителя» нельзя — там будет случайная музыка.
  function isLabelChannel(name) {
    return /(?:^|\s)(?:records?|music|group|vevo|official|tv|media|entertainment|productions?|label|studio)$/i.test(artistOf(name));
  }

  // Исполнитель трека: из подсказки, из канала или из названия «Артист - Трек».
  function seedArtist(seed) {
    var a = artistOf(seed && seed.artist);
    if (a) return a;
    return trackArtist(seed);
  }

  // Реальный исполнитель конкретного трека. Если канал — лейбл/сборник
  // («Ultra Records», «Disciple», «...VEVO»), берём артиста из названия.
  function trackArtist(item) {
    var ch = artistOf(item && item.channel);
    var m = String((item && item.title) || '').match(/^(.{2,48}?)\s+[-–—]\s+/);
    var prefix = m ? m[1].trim() : '';
    if (ch && !isLabelChannel(ch)) {
      if (!prefix) return ch;
      var a = ch.toLowerCase();
      var p = prefix.toLowerCase();
      if (p.indexOf(a) >= 0 || a.indexOf(p) >= 0) return ch;
      var words = a.split(/[^0-9a-zа-яё]+/i).filter(function (w) { return w.length >= 3; });
      if (words.some(function (w) { return p.indexOf(w) >= 0; })) return ch;
      return prefix;
    }
    if (prefix) return prefix;
    return ch;
  }

  function artistTokens(name) {
    return String(name || '').toLowerCase().split(/[^0-9a-zа-яё]+/i).filter(function (w) { return w.length >= 3; });
  }

  // Насколько кандидат похож на исполнителя исходного трека.
  function artistMatch(item, artist, tokens) {
    if (!artist) return 0;
    var ch = String(item.channel || '').toLowerCase();
    if (ch === artist.toLowerCase()) return 3;
    var hay = ch + ' ' + String(item.title || '').toLowerCase();
    var hits = 0;
    tokens.forEach(function (w) { if (hay.indexOf(w) >= 0) hits++; });
    return hits;
  }

  async function searchItems(q, limit) {
    if (!q) return [];
    if (S.cloud) {
      var cloud = await cloudSearch(q, limit);
      return (cloud.items || []).map(function (x) { return recItem(x, x.region || ''); }).filter(Boolean);
    }
    var r = await fetchTimeout('/api/search?' + new URLSearchParams({ q: q, limit: String(limit) }).toString(), null, 12000);
    var d = await r.json();
    return (d.items || []).map(function (x) { return recItem(x, x.region || ''); }).filter(Boolean);
  }

  // --- Радио «Джем»: рекомендации + похожие исполнители --------------------
  // Как автовоспроизведение в YouTube: берём рекомендации самого YouTube,
  // отбрасываем длинные миксы/подкасты/стримы, а затем «идём по цепочке» —
  // от похожих треков других исполнителей берём их рекомендации. В итоге
  // в подборке и сам исполнитель, и много похожих, но разных артистов.

  function musicSignal(item) {
    var hay = String(item.channel || '') + ' ' + String(item.title || '');
    return /(?:-\s*topic\b|vevo\b|official\s+(?:audio|video|music\s+video|lyric|visuali[sz]er|live)|lyrics?\b|visuali[sz]er|\(audio\)|official\s+audio|\baudio\s*$|\brecords?\b|\bmusic\b|\bost\b|soundtrack|\bremix\b|\bfeat\.?\b|\bft\.?\b|\bmixtape\b)/i.test(hay);
  }

  // Интервью, реакции, обзоры и прочие «говорящие» ролики — не музыка.
  function isTalkNoise(item) {
    var title = String((item && item.title) || '');
    var channel = String((item && item.channel) || '');
    if (/\b(?:with|podcast|show|talks?|radio)\b/i.test(channel)) return true;
    return /\b(interview|interviews|podcast|reacts?|reaction|reactions|review|reviews|ama|vlog|unboxing|tutorial|masterclass|gameplay|walkthrough|trailer|teaser|documentary|behind the scenes|making (?:a|the|of) (?:beat|song|track|music)|sound design(?:ing)?|how to (?:sound|make|produce|mix|master|create|build|record|get)|q\s*&\s*a|talk show|news)\b/i.test(title + ' ' + channel) ||
      /@.*\b(?:tour|concert|festival)\b/i.test(title);
  }

  function channelKey(name) {
    return artistOf(name).toLowerCase();
  }

  function newPool() { return { map: {}, list: [] }; }

  function poolAdd(pool, item, weight, from0) {
    if (!item || !item.id || weight <= 0) return;
    var p = pool.map[item.id];
    if (!p) {
      p = { item: item, score: 0 };
      pool.map[item.id] = p;
      pool.list.push(p);
    }
    p.score += weight;
    if (from0) p.from0 = true;
  }

  // Собирает пул рекомендаций по одному или нескольким «зерновым» трекам.
  async function collectRadio(seeds) {
    var pool = newPool();
    var phase1 = await Promise.all(seeds.map(function (seed) {
      return Promise.all([
        fetchRelated(seed.id).catch(function () { return []; }),
        searchItems(seedArtist(seed) || seed.title || '', 14).catch(function () { return []; })
      ]).then(function (r) { return { seed: seed, recs: r[0], searched: r[1] }; });
    }));

    phase1.forEach(function (p, si) {
      var seed = p.seed;
      var artist = seedArtist(seed);
      var tokens = artistTokens(artist);
      // 1) Рекомендации YouTube к этому треку (порядок YouTube = релевантность).
      p.recs.forEach(function (it, pos) {
        if (!it || !it.id || it.id === seed.id) return;
        var dur = it.durationSec || 0;
        if (dur > 1200) return;
        var am = artistMatch(it, artist, tokens);
        var ok = !isTalkNoise(it) && (am > 0 || musicSignal(it));
        if (!ok) return;
        if (!it.artist) it.artist = trackArtist(it);
        poolAdd(pool, it, (am > 0 ? 3 : 1.6) / (1 + pos * 0.12), si === 0);
      });
      // 2) Другие треки этого же исполнителя.
      p.searched.forEach(function (it, idx) {
        if (!it || !it.id || it.id === seed.id) return;
        if (isTalkNoise(it)) return;
        if (!artistMatch(it, artist, tokens) && !musicSignal(it)) return;
        if (!it.artist) it.artist = trackArtist(it);
        poolAdd(pool, it, 2.2 / (1 + idx * 0.07), si === 0);
      });
    });

    // 3) «Мосты»: похожие треки других исполнителей из уже собранного пула.
    var seedArtists = seeds.map(function (s) { return seedArtist(s).toLowerCase(); });
    var bridgeCandidates = pool.list.slice().sort(function (a, b) {
      var pa = /-\s*topic$/i.test(a.item.channel || '') ? 2 : (/vevo|records/i.test(a.item.channel || '') ? 1 : 0);
      var pb = /-\s*topic$/i.test(b.item.channel || '') ? 2 : (/vevo|records/i.test(b.item.channel || '') ? 1 : 0);
      return (pb - pa) || (b.score - a.score);
    });
    var bridges = [], usedCh = {};
    bridgeCandidates.forEach(function (p) {
      if (bridges.length >= 3) return;
      var ck = String(p.item.artist || trackArtist(p.item) || '').toLowerCase();
      if (!ck || usedCh[ck] || isLabelChannel(ck)) return;
      var same = seedArtists.some(function (a) {
        if (!a) return false;
        return a === ck || a.indexOf(ck) >= 0 || ck.indexOf(a) >= 0;
      });
      if (same) return;
      usedCh[ck] = 1;
      bridges.push(p.item);
    });

    // 4) Рекомендации этих «мостов» — так в подборку попадают новые исполнители.
    if (bridges.length) {
      var lists = await Promise.all(bridges.map(function (b) {
        return fetchRelated(b.id).catch(function () { return []; });
      }));
      lists.forEach(function (items, bi) {
        var b = bridges[bi];
        var artist = seedArtist({ artist: b.artist, channel: b.channel, title: b.title });
        var tokens = artistTokens(artist);
        items.forEach(function (it, pos) {
          if (!it || !it.id || pos > 12) return;
          var dur = it.durationSec || 0;
          if (dur > 1200) return;
          if (isTalkNoise(it)) return;
          var am = artistMatch(it, artist, tokens);
          var ok = am > 0 || musicSignal(it);
          if (!ok) return;
          if (!it.artist) it.artist = trackArtist(it);
          poolAdd(pool, it, (am > 0 ? 2.2 : 1.3) / (1 + pos * 0.12 + bi * 0.08), false);
        });
      });
    }
    return pool;
  }

  // Превращает пул в аккуратный список: не больше 3 треков одного канала,
  // сверху — по последнему треку, ниже — «Для вас».
  // Название без скобок, «Official Video», «feat.» и т.п. — чтобы отсечь
  // перезаливы одного и того же трека с разных каналов.
  function titleKey(title) {
    return String(title || '').toLowerCase()
      .replace(/\[[^\]]*\]|\([^)]*\)/g, ' ')
      .replace(/\b(official|video|music|lyric|lyrics|visuali[sz]er|audio|hd|hq|mv|live|remix|feat|ft|with)\b/g, ' ')
      .replace(/[^0-9a-zа-яё]+/gi, ' ')
      .trim()
      .split(/\s+/).filter(function (w) { return w.length >= 3; }).join(' ');
  }

  function similarTitles(a, b) {
    if (!a || !b) return false;
    if (a === b) return true;
    var wa = a.split(' '), wb = b.split(' ');
    var setB = {};
    wb.forEach(function (w) { setB[w] = 1; });
    var hit = 0;
    wa.forEach(function (w) { if (setB[w]) hit++; });
    var min = Math.min(wa.length, wb.length);
    if (!min) return false;
    return hit / min >= 0.6 && (hit >= 2 || (min === 1 && hit === 1));
  }

  function poolToJamItems(pool, seeds, exclude) {
    var items = pool.list.slice().sort(function (a, b) { return b.score - a.score; });
    var outA = [], outB = [], chCount = {}, byChannel = {}, kept = [];
    items.forEach(function (p) {
      var it = p.item;
      if (!it || !it.id || exclude[it.id]) return;
      var ck = String(it.artist || trackArtist(it) || it.id).toLowerCase();
      if ((chCount[ck] || 0) >= 3) return;
      // Не больше 3 треков с одного канала, даже если это лейбл с разными артистами.
      var chk = String(it.channel || '').toLowerCase();
      if (chk && (byChannel[chk] || 0) >= 3) return;
      // Один и тот же трек не повторяем (перезаливы, lyrics-видео и т.п.).
      var tk = titleKey(it.title);
      if (tk && kept.some(function (k) { return similarTitles(k, tk); })) return;
      var target = null;
      if (p.from0 && outA.length < 14) {
        target = outA;
        it.from = 0;
      } else if (outB.length < 26) {
        target = outB;
        it.from = 1;
      }
      if (!target) return;
      chCount[ck] = (chCount[ck] || 0) + 1;
      if (chk) byChannel[chk] = (byChannel[chk] || 0) + 1;
      if (tk) kept.push(tk);
      target.push(it);
    });
    return outA.concat(outB);
  }

  function historyIds() {
    var hist = {};
    S.history.forEach(function (h) { if (h && h.id) hist[h.id] = 1; });
    return hist;
  }

  async function buildJam() {
    if (S.jam.loading) return;
    var seeds = jamSeeds();
    S.jam.seeds = seeds;
    S.jam.builtFor = seeds.length ? seeds[0].id : '';
    if (!seeds.length) {
      S.jam.items = [];
      S.jam.failed = false;
      setJamStatus('');
      renderJam();
      return;
    }
    S.jam.loading = true;
    setJamStatus('Подбираю треки: похожие и новых исполнителей…');
    renderJam();
    try {
      await detectBackend();
      if (els.searchEngine && !els.searchEngine.textContent) els.searchEngine.textContent = S.cloud ? 'облако · Invidious' : 'ytdl-core';
      if (S.cloud) loadCloudExtras();
      var pool = await collectRadio(seeds);
      S.jam.items = poolToJamItems(pool, seeds, historyIds());
      S.jam.failed = !S.jam.items.length;
      setJamStatus(S.jam.items.length
        ? 'Треков в джеме: ' + S.jam.items.length
        : 'Пока не удалось подобрать похожие треки. Нажмите «Обновить».');
    } catch (e) {
      S.jam.items = [];
      S.jam.failed = true;
      setJamStatus('Не удалось подобрать рекомендации: ' + String((e && e.message) || e));
    }
    S.jam.loading = false;
    renderJam();
  }

  // Окно джема: пока выключен — только кнопка «Включить джем»; при включении
  // окно сжимается в строку, а список рекомендаций разворачивается.
  function updateJamButtons() {
    var hasSeeds = !!(S.history && S.history.length);
    if (els.jamCard) els.jamCard.classList.toggle('jam-on', !!(S.jam.active || S.jam.loading || S.jam.starting));
    if (els.jamPlayAll) els.jamPlayAll.disabled = S.jam.loading || !hasSeeds;
    if (els.jamRefresh) els.jamRefresh.disabled = S.jam.loading || !hasSeeds;
    if (els.jamHint) {
      els.jamHint.textContent = hasSeeds
        ? 'Похожие треки и новые исполнители по вашей истории'
        : 'Включите пару треков в поиске — и джем подберёт похожие';
    }
  }

  // Подсветка выбранного (играющего) трека во всех списках: поиск, джем, история.
  function markActiveRows() {
    updateJamButtons();
    var cur = currentTrack();
    var id = cur && cur.youtube ? cur.youtube.id : '';
    if (els.jamItems) {
      Array.prototype.forEach.call(els.jamItems.querySelectorAll('.result-row'), function (r) {
        r.classList.toggle('active', !!id && r.getAttribute('data-id') === id);
      });
    }
    if (els.results) {
      Array.prototype.forEach.call(els.results.querySelectorAll('li[data-id]'), function (r) {
        r.classList.toggle('active', !!id && r.getAttribute('data-id') === id);
      });
    }
  }

  function jamRow(item) {
    var row = document.createElement('div');
    row.className = 'result-row';
    row.setAttribute('data-id', item.id);
    var open = document.createElement('button');
    open.type = 'button';
    open.className = 'result-open';
    open.title = 'Слушать: ' + (item.title || 'Без названия');
    open.setAttribute('aria-label', 'Слушать: ' + (item.title || 'Без названия'));
    open.addEventListener('click', function () { playJamItem(item); });
    var img = document.createElement('img');
    img.className = 'result-thumb';
    img.alt = '';
    img.loading = 'lazy';
    img.src = item.thumbnail || 'https://i.ytimg.com/vi/' + item.id + '/mqdefault.jpg';
    img.onerror = function () { img.style.visibility = 'hidden'; };
    open.appendChild(img);

    var body = document.createElement('div');
    body.className = 'result-body';
    var title = document.createElement('div');
    title.className = 'result-title';
    title.textContent = item.title || 'Без названия';
    title.title = item.title || '';
    var meta = document.createElement('div');
    meta.className = 'result-meta';
    meta.textContent = [
      item.channel || '',
      item.durationSec ? fmtTime(item.durationSec) : '',
      item.views ? fmtViews(item.views) : ''
    ].filter(Boolean).join(' · ');
    body.appendChild(title);
    body.appendChild(meta);
    open.appendChild(body);
    row.appendChild(open);

    var actions = document.createElement('div');
    actions.className = 'result-actions';
    actions.appendChild(dlButton(item, 'dl'));
    row.appendChild(actions);
    return row;
  }

  function renderJam() {
    if (!els.jamItems) return;
    var keepScroll = els.jamItems.scrollTop;
    els.jamItems.innerHTML = '';
    updateJamButtons();
    var seeds = S.jam.seeds;
    if (els.jamSeed) {
      els.jamSeed.textContent = seeds.length
        ? 'На основе: ' + seeds.map(function (s) { return s.title || 'трек'; }).join(' · ')
        : 'Рекомендации по трекам из истории';
    }
    if (S.jam.loading) {
      var loading = document.createElement('div');
      loading.className = 'jam-empty';
      loading.textContent = 'Подбираю треки по вашей истории…';
      els.jamItems.appendChild(loading);
      return;
    }
    if (!seeds.length) {
      var empty = document.createElement('div');
      empty.className = 'jam-empty';
      empty.textContent = 'Джем подбирает музыку по тому, что вы уже слушали. Включите пару треков — и рекомендации появятся здесь.';
      var go = document.createElement('button');
      go.type = 'button';
      go.className = 'mini-btn accent';
      go.textContent = 'Перейти к поиску';
      go.addEventListener('click', function () {
        showView('searchCard');
        if (els.searchInput) els.searchInput.focus();
      });
      empty.appendChild(document.createElement('br'));
      empty.appendChild(go);
      els.jamItems.appendChild(empty);
      return;
    }
    if (!S.jam.items.length) {
      var none = document.createElement('div');
      none.className = 'jam-empty';
      none.textContent = 'Похожих треков пока не нашлось. Нажмите «Обновить» или послушайте ещё пару треков.';
      els.jamItems.appendChild(none);
      return;
    }
    var curSection = '';
    S.jam.items.forEach(function (item) {
      var sec = item.from === 0 && seeds[0] ? ('Похожие на «' + (seeds[0].title || 'трек') + '»') : 'Для вас';
      if (sec !== curSection) {
        curSection = sec;
        var h = document.createElement('div');
        h.className = 'jam-section';
        h.textContent = sec;
        els.jamItems.appendChild(h);
      }
      els.jamItems.appendChild(jamRow(item));
    });
    updateDownloadUI();
    markActiveRows();
    els.jamItems.scrollTop = keepScroll;
  }

  function playJamItem(item) {
    S.jam.active = true;
    // Плейлист = вся подборка джема, начиная с выбранного трека: следующий
    // и предыдущий листают рекомендации, а в конце джем сам продолжит подбор.
    if (S.jam.items && S.jam.items.length) {
      for (var j = 0; j < S.jam.items.length; j++) {
        if (S.jam.items[j] && S.jam.items[j].id === item.id) {
          S.tracks = S.jam.items.map(makeTrack);
          selectTrack(j, true);
          return;
        }
      }
    }
    var found = -1;
    for (var i = 0; i < S.tracks.length; i++) {
      if (S.tracks[i].youtube && S.tracks[i].youtube.id === item.id) { found = i; break; }
    }
    if (found < 0) { S.tracks.push(makeTrack(item)); found = S.tracks.length - 1; }
    selectTrack(found, true);
  }

  async function startJam() {
    if (S.jam.loading) return;
    var seeds = jamSeeds();
    if (!seeds.length) {
      showView('searchCard');
      if (els.searchInput) els.searchInput.focus();
      return;
    }
    var token = ++S.jam.startSeq;
    // Сразу разворачиваем окно: пока идёт подбор, виден статус загрузки.
    S.jam.starting = true;
    renderJam();
    if (!S.jam.items.length || S.jam.builtFor !== seeds[0].id) {
      await buildJam();
    }
    // Пока подбирали треки, пользователь мог нажать «Выключить».
    if (token !== S.jam.startSeq) return;
    S.jam.starting = false;
    if (!S.jam.items.length) {
      S.jam.active = false;
      renderJam();
      return;
    }
    S.jam.active = true;
    S.tracks = S.jam.items.map(makeTrack);
    S.index = -1;
    selectTrack(0, true);
  }

  // «Выключить»: останавливаем воспроизведение и сворачиваем окно джема.
  function stopJam() {
    S.jam.startSeq++;
    S.jam.starting = false;
    var wasActive = S.jam.active;
    S.jam.active = false;
    if (wasActive) stop();
    setJamStatus('');
    renderJam();
  }

  // Когда джем доиграл очередь, берём рекомендации к последнему треку и продолжаем.
  async function jamContinue() {
    if (S.jam.refilling) return;
    S.jam.refilling = true;
    var last = currentTrack();
    var seedId = last && last.youtube ? last.youtube.id : (S.jam.seeds[0] && S.jam.seeds[0].id);
    S.streamState = 'loading';
    S.loadNote = 'подбираю продолжение джема…';
    applyTrackMeta();
    updateUI();
    var items = [];
    try {
      if (seedId) {
        var pool = await collectRadio([{
          id: seedId,
          channel: (last && last.youtube && last.youtube.channel) || '',
          artist: (last && last.youtube && last.youtube.artist) || '',
          title: (last && last.youtube && last.youtube.title) || ''
        }]);
        var haveNow = {};
        S.tracks.forEach(function (t) { if (t.youtube) haveNow[t.youtube.id] = 1; });
        S.history.forEach(function (h) { if (h && h.id) haveNow[h.id] = 1; });
        items = poolToJamItems(pool, [], haveNow);
      }
    } catch (e) {}
    S.jam.refilling = false;
    var have = {};
    S.tracks.forEach(function (t) { if (t.youtube) have[t.youtube.id] = 1; });
    var fresh = items.filter(function (it) { return it && it.id && !have[it.id]; }).slice(0, 12);
    if (!fresh.length) {
      S.jam.active = false;
      S.streamState = 'idle';
      S.loadNote = '';
      applyTrackMeta();
      updateUI();
      updateMediaSession();
      renderJam();
      setJamStatus('Джем завершён. Нажмите «Обновить», чтобы подобрать новые треки.');
      return;
    }
    var startIndex = S.tracks.length;
    fresh.forEach(function (it) {
      it.from = 1;
      S.tracks.push(makeTrack(it));
      S.jam.items.push(it);
    });
    setJamStatus('Джем продолжает · треков в очереди: ' + S.tracks.length);
    renderJam();
    selectTrack(startIndex, true);
  }

  function showView(id) {
    ['searchCard', 'jamCard', 'historyCard'].forEach(function (pid) {
      var el = document.getElementById(pid);
      if (el) el.classList.toggle('hidden', pid !== id);
    });
    Array.prototype.forEach.call(document.querySelectorAll('[data-view]'), function (btn) {
      btn.classList.toggle('active', btn.getAttribute('data-view') === id);
    });
    if (id === 'historyCard') renderHistory();
    if (id === 'jamCard') {
      var seeds = jamSeeds();
      S.jam.seeds = seeds;
      renderJam();
      // Если джем включён, а в истории появился новый трек — пересобираем подборку.
      if (S.jam.active && !S.jam.loading && seeds.length && S.jam.builtFor !== seeds[0].id) buildJam();
    }
  }

  async function runSearch(query) {
    query = String(query || '').trim();
    if (!query) return;
    showView('searchCard');
    var seq = ++S.searchSeq;
    setStatus('Ищу…');
    els.results.innerHTML = '';
    S.results = [];
    if (els.queueAllBtn) els.queueAllBtn.classList.add('hidden');
    // Если поиск затянулся, показываем, что приложение не зависло, а
    // перебирает запасные зеркала.
    var slowTimer = setTimeout(function () {
      if (seq === S.searchSeq) setStatus('Ищу… основное зеркало не отвечает, пробую запасные');
    }, 2500);
    try {
      await detectBackend();
      if (seq !== S.searchSeq) return;
      if (S.cloud) {
        var cloud = await cloudSearch(query, 40);
        if (seq !== S.searchSeq) return;
        S.results = cloud.items || [];
        renderResults();
        if (cloud.engine && els.searchEngine) els.searchEngine.textContent = cloud.engine;
        setStatus((cloud.engine || 'облако') + ' · найдено ' + S.results.length);
        return;
      }
      var params = new URLSearchParams({ q: query, limit: '40' });
      var res = await fetchTimeout('/api/search?' + params.toString(), null, 20000);
      var data = await res.json();
      if (seq !== S.searchSeq) return;
      if (!res.ok) throw new Error(data.error || 'Ошибка поиска');
      S.results = data.items || [];
      renderResults();
      setStatus((data.engine || 'YouTube') + ' · найдено ' + (data.total || S.results.length));
    } catch (err) {
      if (seq !== S.searchSeq) return;
      setStatus('Ошибка поиска: ' + String((err && err.message) || err) +
        (S.cloud ? '' : '. Запустите npm start.'));
    } finally {
      clearTimeout(slowTimer);
    }
  }

  function renderResults() {
    els.results.innerHTML = '';
    S.results.forEach(function (item) {
      var li = document.createElement('li');
      li.setAttribute('data-id', item.id);
      // Вся строка трека (кроме кнопки загрузки) запускает воспроизведение.
      var open = document.createElement('button');
      open.type = 'button';
      open.className = 'result-open';
      open.title = 'Слушать: ' + item.title;
      open.setAttribute('aria-label', 'Слушать: ' + item.title);
      open.addEventListener('click', function () { playResult(item); });
      var img = document.createElement('img');
      img.className = 'result-thumb';
      img.alt = '';
      img.src = item.thumbnail || 'https://i.ytimg.com/vi/' + item.id + '/mqdefault.jpg';
      open.appendChild(img);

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
      open.appendChild(body);
      li.appendChild(open);

      var actions = document.createElement('div');
      actions.className = 'result-actions';
      actions.appendChild(dlButton(item, 'dl'));
      li.appendChild(actions);
      els.results.appendChild(li);
    });
    updateDownloadUI();
    markActiveRows();
    if (S.results.length && els.queueAllBtn) els.queueAllBtn.classList.remove('hidden');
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

  els.fileInput && els.fileInput.addEventListener('change', function (e) {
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
    if (!els.eqBands) return;
    els.eqBands.innerHTML = '';
    S.bandInputs = [];
    S.bandVals = [];
    if (els.eqSub) els.eqSub.textContent = S.bandCount + ' полос · −12…+12 дБ · лимитер включён';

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
        if (els.preset) els.preset.value = 'custom';
        val.textContent = fmtDb(S.eq[i]);
        applyAudioSettings();
        saveSettings();
      });
    });
  }

  function isLoadingState() {
    return S.streamState === 'loading' || S.streamState === 'buffering';
  }

  // Текст под названием трека: явно показывает, что происходит —
  // «загрузка…», «буферизация…», «поток», «пауза» или ошибка.
  function applyTrackMeta() {
    var t = currentTrack();
    if (!t || t.source !== 'youtube') return;
    if (S.streamState === 'error') {
      els.trackMeta.classList.add('error');
      els.trackMeta.classList.remove('loading');
      return;
    }
    els.trackMeta.classList.remove('error');
    els.trackMeta.classList.toggle('loading', isLoadingState());
    var state = S.streamState;
    var head = t.youtube.channel || 'YouTube';
    var text;
    if (S.ytMode) {
      var ylabel;
      if (state === 'loading') ylabel = 'загрузка…';
      else if (state === 'buffering') ylabel = 'буферизация…';
      else if (state === 'paused') ylabel = 'пауза';
      else if (state === 'playing') ylabel = 'YouTube-плеер';
      else ylabel = 'YouTube-плеер';
      var ydur = 0;
      try { ydur = S.ytPlayer && S.ytReady ? (S.ytPlayer.getDuration() || 0) : 0; } catch (e) {}
      text = head + ' · ' + ylabel + (state === 'loading' || state === 'buffering' ? '' :
        ' · ' + fmtTime(ydur || (t.youtube.durationSec || 0)));
    } else if (S.streamMode || state === 'loading' || state === 'buffering' ||
               state === 'playing' || state === 'paused') {
      var label;
      if (state === 'loading') label = S.loadNote || 'загрузка…';
      else if (state === 'buffering') label = 'буферизация…';
      else if (state === 'paused') label = 'пауза';
      else label = S.offlinePlaying ? 'офлайн' : (S.bgMode ? 'поток (фон)' : 'поток');
      var sdur = S.audio ? streamDuration(S.audio) : 0;
      text = head + ' · ' + label + ' · ' + fmtTime(sdur || (t.youtube.durationSec || 0));
      if (t.alternativeOf) text += ' · альтернативная загрузка';
    } else {
      var b = t.buffer;
      text = head + ' · ' + (b ? Math.round(b.sampleRate / 1000) + ' кГц · ' : '') +
        fmtTime(b ? b.duration : (t.youtube.durationSec || 0));
    }
    els.trackMeta.textContent = text;
  }

  function renderTrackInfo() {
    var t = currentTrack();
    els.cover.innerHTML = '';
    if (!t) {
      els.trackName.textContent = 'Трек не выбран';
      els.trackMeta.textContent = 'Найдите трек и нажмите ▶';
      els.trackMeta.classList.remove('error', 'loading');
      if (els.sourceBadge) els.sourceBadge.textContent = '';
      els.cover.textContent = '♪';
      document.title = 'Музыка — поиск, джем и история';
      updateDownloadUI();
      renderMini();
      return;
    }
    els.trackName.textContent = t.name;
    if (els.sourceBadge) els.sourceBadge.textContent = t.source === 'youtube' ? 'YouTube' : 'файл';
    var b = t.buffer;
    if (t.source === 'youtube') {
      if (t.youtube.thumbnail) {
        var img = document.createElement('img');
        img.alt = '';
        img.src = t.youtube.thumbnail;
        img.onerror = function () { els.cover.textContent = '♪'; };
        els.cover.appendChild(img);
      } else {
        els.cover.textContent = '♪';
      }
      applyTrackMeta();
    } else {
      els.trackMeta.classList.remove('error', 'loading');
      els.trackMeta.textContent = b
        ? b.numberOfChannels + ' кан. · ' + Math.round(b.sampleRate / 1000) + ' кГц · ' + fmtTime(b.duration)
        : 'файл';
      els.cover.textContent = '♪';
    }
    document.title = t.name + ' — Музыка';
    updateDownloadUI();
    renderMini();
  }

  function renderQueue() {
    if (!els.playlist) return;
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
      btn.addEventListener('click', function () { selectTrack(i, isPlayActive()); });
      li.appendChild(btn);
      els.playlist.appendChild(li);
    });
  }

  function renderControlValues() {
    if (els.speedNumber) els.speedNumber.value = S.speed.toFixed(2);
    if (els.speedVal) els.speedVal.textContent = S.speed.toFixed(2) + '×';
    if (els.volumeVal) els.volumeVal.textContent = Math.round(S.volume * 100) + '%';
    S.bandVals.forEach(function (v, i) { v.textContent = fmtDb(S.eq[i] || 0); });
    Array.prototype.forEach.call(document.querySelectorAll('[data-speed]'), function (btn) {
      btn.className = Math.abs(Number(btn.getAttribute('data-speed')) - S.speed) < 0.005 ? 'active' : '';
    });
  }

  function syncControls() {
    if (els.speed) els.speed.value = S.speed;
    if (els.speedNumber) els.speedNumber.value = S.speed.toFixed(2);
    if (els.volume) els.volume.value = Math.round(S.volume * 100);
    if (els.bandCount) els.bandCount.value = String(S.bandCount);
    if (els.preset) els.preset.value = S.preset;
    S.bandInputs.forEach(function (inp, i) { inp.value = S.eq[i] || 0; });
    renderControlValues();
  }

  function applyPreset(name) {
    if (!PRESETS_10[name]) return;
    S.eq = presetForCount(name, S.bandCount);
    S.preset = name;
    S.bandInputs.forEach(function (inp, i) { inp.value = S.eq[i]; });
    if (els.preset) els.preset.value = name;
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
    if (els.miniTitle.textContent !== t.name) els.miniTitle.textContent = t.name;
    var meta = t.youtube ? (t.youtube.channel || 'YouTube') : 'файл';
    if (t.source === 'youtube') {
      if (S.streamState === 'loading') meta += ' · загрузка…';
      else if (S.streamState === 'buffering') meta += ' · буферизация…';
      else if (S.streamState === 'paused' && (S.streamMode || S.ytMode)) meta += ' · пауза';
      else if (S.streamState === 'playing' && (S.streamMode || S.ytMode)) {
        meta += S.bgMode ? ' · поток (фон)' : ' · поток';
      } else if (S.bgMode) meta += ' · фон';
    }
    if (els.miniMeta.textContent !== meta) els.miniMeta.textContent = meta;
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
    var busy = isLoadingState();
    els.miniPlay.textContent = S.playing ? '⏸' : '▶';
    els.miniPlay.classList.toggle('loading', busy);
    els.miniPlay.setAttribute('aria-label', busy ? 'Загрузка' : (S.playing ? 'Пауза' : 'Воспроизвести'));
    var dur = 0, pos = 0;
    if (S.streamMode && S.audio) {
      dur = streamDuration(S.audio);
      pos = (S.streamState === 'loading' && !audioDuration(S.audio)) ? 0 : (S.audio.currentTime || 0);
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
      dur = streamDuration(S.audio);
      pos = (S.streamState === 'loading' && !audioDuration(S.audio)) ? 0 : (S.audio.currentTime || 0);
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
    var dur = buffer ? buffer.duration
      : (track && track.youtube ? (track.youtube.durationSec || 0) : 0);
    var pos = currentPos();
    if (S.streamMode && S.audio) {
      dur = streamDuration(S.audio);
      // Пока грузится новый трек, currentTime ещё может быть от предыдущего.
      pos = (S.streamState === 'loading' && !audioDuration(S.audio)) ? 0 : (S.audio.currentTime || 0);
    } else if (S.ytMode && S.ytPlayer && S.ytReady) {
      try { dur = S.ytPlayer.getDuration() || dur; } catch (e) {}
      try { pos = S.ytPlayer.getCurrentTime() || pos; } catch (e) {}
    }
    if (!scrubbing) els.curTime.textContent = fmtTime(pos);
    els.durTime.textContent = fmtTime(dur);
    var outRate = sourceRate();
    var outDur = fmtTime(dur / Math.max(outRate, 0.01));
    var busy = isLoadingState();
    els.outTime.textContent = busy
      ? (S.streamState === 'buffering' ? 'буферизация…' : 'загрузка…')
      : (S.ytMode ? 'YouTube' : (S.streamMode ? 'поток · выход ' + outDur : 'выход ' + outDur));
    if (!scrubbing) els.seek.value = dur ? Math.round(pos / dur * 1000) : 0;
    els.playBtn.textContent = S.playing ? '⏸' : '▶';
    els.playBtn.classList.toggle('loading', busy);
    els.playBtn.setAttribute('aria-label', busy ? 'Загрузка' : (S.playing ? 'Пауза' : 'Воспроизвести'));
    renderMini();
    updatePositionState();
  }

  function commitSeek() {
    if (S.streamMode && S.audio) {
      var sdur = streamDuration(S.audio);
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
      // Статус в Пункте управления должен совпадать с реальным <audio>:
      // play/pause в фоне iOS выполняет сама, без наших обработчиков.
      var msPlaying = S.playing;
      if (S.streamMode && S.audio) {
        msPlaying = !S.audio.paused && !S.audio.ended;
      } else if (S.starting || (S.wantPlay && S.streamState === 'loading')) {
        msPlaying = true;
      }
      navigator.mediaSession.playbackState = msPlaying ? 'playing' : 'paused';
      // На iOS обработчики надёжно подхватываются, когда аудиосессия уже
      // активна (трек играет), поэтому обновляем их при каждой смене трека
      // и статуса, а не только один раз при загрузке страницы.
      setupMediaSession();
      updatePositionState();
    } catch (e) {}
  }

  function setupMediaSession() {
    if (!('mediaSession' in navigator)) return;
    function bind(action, handler) {
      try { navigator.mediaSession.setActionHandler(action, handler); } catch (e) {}
    }
    // ВАЖНО: play/pause здесь намеренно НЕ перехватываем. Если назначить на
    // них свои обработчики, iOS перестаёт управлять <audio> сама: после
    // паузы в фоне (наушники/экран блокировки) страница засыпает, и нажатие
    // Play не возобновляет звук, а карточка плеера может пропасть. Без
    // обработчиков система сама ставит элемент на паузу и сама продолжает
    // его с того же места — даже если JS приложения заморожен. Наши события
    // 'pause'/'playing' и syncStreamFromAudio() затем синхронизируют интерфейс.
    bind('stop', stop);
    bind('previoustrack', function () { stepTrack(-1); });
    bind('nexttrack', function () { stepTrack(1); });
    // ВАЖНО: seekbackward/seekforward здесь не регистрируем и вообще не
    // трогаем. На iPhone (экран блокировки / Пункт управления) наличие этих
    // двух обработчиков заставляет iOS показывать круговые стрелки «±10 с»
    // ВМЕСТО кнопок переключения треков. Без них остаются «назад»/«вперёд».
    bind('seekto', function (d) {
      if (d && typeof d.seekTime === 'number') seekTo(d.seekTime);
    });
  }

  // --- События ------------------------------------------------------------

  els.searchForm.addEventListener('submit', function (e) {
    e.preventDefault();
    runSearch(els.searchInput.value);
  });
  if (els.queueAllBtn) els.queueAllBtn.addEventListener('click', queueAllResults);
  if (els.clearHistoryBtn) els.clearHistoryBtn.addEventListener('click', clearHistory);
  if (els.jamRefresh) els.jamRefresh.addEventListener('click', function () { buildJam(); });
  if (els.jamPlayAll) els.jamPlayAll.addEventListener('click', function () { startJam(); });
  if (els.jamStop) els.jamStop.addEventListener('click', stopJam);
  els.playBtn.addEventListener('click', togglePlay);
  els.prevBtn.addEventListener('click', function () { stepTrack(-1); });
  els.nextBtn.addEventListener('click', function () { stepTrack(1); });
  els.stopBtn.addEventListener('click', stop);
  if (els.downloadBtn) {
    els.downloadBtn.addEventListener('click', function () {
      var t = currentTrack();
      if (!t || t.source !== 'youtube' || !t.youtube) return;
      downloadTrack({
        id: t.youtube.id,
        title: t.youtube.title || t.name,
        channel: t.youtube.channel || '',
        artist: t.youtube.artist || '',
        region: t.youtube.region || ''
      });
    });
  }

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

  // Переключение «Поиск / История». Плеер всегда виден снизу,
  // отдельной вкладки и прокрутки страницы нет.
  Array.prototype.forEach.call(document.querySelectorAll('[data-view]'), function (btn) {
    btn.addEventListener('click', function () { showView(btn.getAttribute('data-view')); });
  });

  if (els.resetSound) {
    els.resetSound.addEventListener('click', function () {
      S.speed = 1;
      syncControls(); reanchor(); updateUI(); saveSettings();
    });
  }

  els.speed.addEventListener('input', function () {
    if (S.restoring) return;
    S.speed = clamp(Number(els.speed.value), 0.25, 3);
    renderControlValues(); reanchor(); updateUI(); saveSettings();
  });
  if (els.speedVal) {
    els.speedVal.addEventListener('click', function () {
      S.speed = 1;
      syncControls(); reanchor(); updateUI(); saveSettings();
    });
  }
  if (els.speedNumber) {
    els.speedNumber.addEventListener('change', function () {
      if (S.restoring) return;
      var v = Number(els.speedNumber.value);
      if (!isFinite(v)) { syncControls(); return; }
      S.speed = clamp(v, 0.25, 3);
      syncControls(); reanchor(); updateUI(); saveSettings();
    });
  }
  Array.prototype.forEach.call(document.querySelectorAll('[data-speed]'), function (btn) {
    btn.addEventListener('click', function () {
      S.speed = clamp(Number(btn.getAttribute('data-speed')), 0.25, 3);
      syncControls(); reanchor(); updateUI(); saveSettings();
    });
  });
  if (els.volume) {
    els.volume.addEventListener('input', function () {
      if (S.restoring) return;
      S.volume = Number(els.volume.value) / 100;
      renderControlValues(); applyAudioSettings();
      if (S.ytMode && S.ytPlayer && S.ytReady) { try { S.ytPlayer.setVolume(Math.round(S.volume * 100)); } catch (e) {} }
      saveSettings();
    });
  }

  if (els.bandCount) {
    els.bandCount.addEventListener('change', function () {
      if (S.restoring) return;
      changeBandCount(Number(els.bandCount.value));
    });
  }
  if (els.preset) {
    els.preset.addEventListener('change', function () {
      if (S.restoring) return;
      applyPreset(els.preset.value);
    });
  }
  if (els.resetEq) els.resetEq.addEventListener('click', function () { applyPreset('flat'); });

  els.seek.addEventListener('pointerdown', function () { if (!S.restoring) scrubbing = true; });
  els.seek.addEventListener('input', function () {
    if (S.restoring) return;
    scrubbing = true;
    if (S.streamMode && S.audio) {
      var sdur2 = streamDuration(S.audio);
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
    setupMediaSession();
    if (S.ctx && S.ctx.state !== 'running') S.ctx.resume().catch(function () {});
    offlineWarmMem();
    syncStreamFromAudio();
    resumeWantedPlayback();
    updateUI();
    updateMediaSession();
    // Отложенные офлайн-загрузки (в фоне мы их не запускали) — после того,
    // как звук уже пошёл.
    setTimeout(offlinePump, 800);
  });

  // PWA на iOS не перезагружает страницу при возврате из фона/с экрана
  // блокировки: обработчики Media Session могли слететь, а запуск —
  // прерваться. Перепривязываем их и дозапускаем трек, если он «должен играть».
  window.addEventListener('pageshow', function () {
    initAudioSession();
    setupMediaSession();
    if (isPageHidden()) return;
    syncStreamFromAudio();
    resumeWantedPlayback();
    updateUI();
    updateMediaSession();
  });
  window.addEventListener('focus', function () {
    setupMediaSession();
    if (isPageHidden()) return;
    syncStreamFromAudio();
    if (!S.playing) resumeWantedPlayback();
    updateUI();
    updateMediaSession();
  });

  if (els.helpBtn && els.helpBox) {
    els.helpBtn.addEventListener('click', function () { els.helpBox.classList.toggle('hidden'); });
  }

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
    } else if (els.helpBox) {
      els.helpBox.classList.remove('hidden');
    } else {
      alert('Откройте меню браузера и выберите «Установить на экран» или «На домашний экран».');
    }
  });
  els.closeBanner.addEventListener('click', function () { els.installBanner.classList.add('hidden'); });

  if ('serviceWorker' in navigator && /^https?:/.test(location.protocol)) {
    window.addEventListener('load', function () {
      var hadController = !!navigator.serviceWorker.controller;
      var pendingUpdate = false;

      function isBusy() {
        return !!(S.playing || S.starting || S.streamMode || S.ytMode);
      }

      function reloadNow() {
        if (isBusy()) { pendingUpdate = true; return; }
        // Никогда не перезагружаем страницу в фоне/на экране блокировки:
        // иначе плеер и очередь внезапно исчезают, а музыка обрывается.
        if (isPageHidden()) { pendingUpdate = true; return; }
        // Защита от зацикливания: не чаще одного принудительного обновления
        // за 30 секунд (вдруг сеть отдала старый index.html).
        var last = 0;
        try { last = Number(sessionStorage.getItem('pwa-eq-reload')) || 0; } catch (e) {}
        if (Date.now() - last < 30000) return;
        try { sessionStorage.setItem('pwa-eq-reload', String(Date.now())); } catch (e) {}
        location.reload();
      }

      // Если новая версия уже лежит на сервере, а PWA была возвращена из фона
      // (iOS не перезагружает страницу сам), подтягиваем обновление сами —
      // как только ничего не играет. Иначе на экране блокировки остаются
      // старые кнопки/обработчики.
      function checkForUpdate() {
        if (document.visibilityState === 'hidden') return;
        try {
          var p = navigator.serviceWorker.getRegistration();
          if (p && p.then) p.then(function (reg) { if (reg && reg.update) reg.update(); }).catch(function () {});
        } catch (e) {}
        fetch('./sw.js?t=' + Date.now(), { cache: 'no-store' }).then(function (r) {
          return r.text();
        }).then(function (txt) {
          var m = txt.match(/yt-eq-player-v(\d+)/);
          if (!m) return;
          if (Number(m[1]) > APP_BUILD) {
            if (isBusy()) { pendingUpdate = true; return; }
            reloadNow();
          }
        }).catch(function () {});
      }

      navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).then(function (reg) {
        // Проверяем обновление при каждом запуске PWA, не дожидаясь
        // многочасового кэша браузера.
        try { reg.update(); } catch (e) {}
        checkForUpdate();
      }).catch(function (err) {
        console.warn('Service worker не зарегистрирован', err);
      });
      navigator.serviceWorker.addEventListener('controllerchange', function () {
        // Первая установка SW (страницы ещё не были под его контролем) —
        // просто запоминаем. А при обновлении, если ничего не играет,
        // перезагружаемся, чтобы сразу работать на новой версии.
        if (!hadController) { hadController = true; return; }
        if (isBusy()) { pendingUpdate = true; return; }
        reloadNow();
      });
      document.addEventListener('visibilitychange', function () {
        if (document.visibilityState === 'visible') checkForUpdate();
      });
      window.addEventListener('online', checkForUpdate);
      window.addEventListener('pageshow', checkForUpdate);
      setInterval(function () {
        if (pendingUpdate) {
          pendingUpdate = false;
          if (!isBusy()) reloadNow();
        }
      }, 5000);
      setInterval(checkForUpdate, 300000);
    });
  }

  // --- Старт --------------------------------------------------------------

  window.addEventListener('load', function () {
    syncControls();
    setTimeout(function () { S.restoring = false; }, 0);
  });
  setTimeout(function () { S.restoring = false; }, 1500);

  loadSettings();
  loadHostHealth();
  if (location.hash === '#debug') {
    window.__S = S; window.__offlineMem = offlineMem; window.__syncStream = syncStreamFromAudio;
  }
  document.body.classList.toggle('ios', IS_IOS);
  loadHistory();
  buildBands();
  syncControls();
  renderHistory();
  renderJam();
  renderTrackInfo();
  renderQueue();
  updateUI();
  initStatus();
  setupMediaSession();
  applyBgMode();
  initAudioSession();
  setTimeout(offlineWarmMem, 600);
  setInterval(updateUI, 120);
  // Сторож конца трека: страховка от пропущенного ended/ENDED на медленной
  // скорости и в фоновых браузерах, чтобы всегда включался следующий трек.
  setInterval(function () { checkStreamEnd(); checkYouTubeEnd(); }, 120);

  if (/iPad|iPhone|iPod/.test(navigator.userAgent) && !navigator.standalone) {
    els.installBtn.textContent = 'Как установить на экран';
    els.installBanner.classList.remove('hidden');
  }
})();
