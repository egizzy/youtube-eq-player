'use strict';

// Локальный сервер: поиск по YouTube + прокси аудио, чтобы браузер мог
// декодировать его в Web Audio и применять эквалайзер/скорость/питч.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { Readable } = require('node:stream');
const { URL, URLSearchParams } = require('node:url');
const { Ytdl, Quality } = require('@distube/ytdl-core');

const ROOT = __dirname;
const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '0.0.0.0';
const INFO_TTL = 45 * 60 * 1000;

function readConfig() {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
  } catch (e) {
    return {};
  }
}

const config = readConfig();
const API_KEY = process.env.YOUTUBE_API_KEY || config.youtubeApiKey || '';

// Прокси для запросов к YouTube (если ролик заблокирован в вашем регионе).
// Порядок: YT_PROXY → HTTPS_PROXY/ALL_PROXY → config.json ("proxy") →
// системный прокси Windows (его выставляет большинство VPN/прокси-клиентов).
function detectWindowsProxy() {
  if (process.platform !== 'win32') return '';
  try {
    const { execFileSync } = require('node:child_process');
    const key = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';
    const enabled = execFileSync('reg', ['query', key, '/v', 'ProxyEnable'], { encoding: 'utf8', windowsHide: true });
    if (!/0x1\b/.test(enabled)) return '';
    const server = execFileSync('reg', ['query', key, '/v', 'ProxyServer'], { encoding: 'utf8', windowsHide: true });
    const m = server.match(/ProxyServer\s+REG_SZ\s+(.+)/i);
    if (!m) return '';
    let value = m[1].trim();
    if (value.indexOf('=') >= 0) {
      const parts = {};
      value.split(';').forEach(pair => {
        const i = pair.indexOf('=');
        if (i > 0) parts[pair.slice(0, i).toLowerCase()] = pair.slice(i + 1);
      });
      value = parts.https || parts.http || parts.socks || '';
    }
    if (!value) return '';
    return /^[a-z]+:\/\//i.test(value) ? value : 'http://' + value;
  } catch (e) {
    return '';
  }
}

const PROXY = process.env.YT_PROXY || process.env.HTTPS_PROXY || process.env.ALL_PROXY ||
  config.proxy || detectWindowsProxy();

let ytdl;
try {
  ytdl = new Ytdl(config.cookie ? { cookie: config.cookie } : {});
} catch (err) {
  console.error('Не удалось создать YouTube-клиент:', err.message);
  ytdl = new Ytdl();
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

function sendJson(res, code, data) {
  const body = JSON.stringify(data);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*'
  });
  res.end(body);
}

function serveStatic(req, res, pathname) {
  let rel;
  try {
    rel = decodeURIComponent(pathname);
  } catch (e) {
    res.writeHead(400); res.end('Bad request'); return;
  }
  if (rel === '/' || rel === '') rel = '/index.html';

  const file = path.resolve(ROOT, '.' + rel);
  if (file !== ROOT && !file.startsWith(ROOT + path.sep)) {
    res.writeHead(403); res.end('Forbidden'); return;
  }
  const lower = rel.toLowerCase();
  const base = path.basename(file).toLowerCase();
  // Не отдаём ключ, cookie и служебные файлы.
  if (base === 'config.json' || base.startsWith('.') ||
      lower.indexOf('/node_modules/') === 0 || lower.indexOf('node_modules/') >= 0 ||
      base === 'server.js' || base === 'package.json') {
    res.writeHead(403); res.end('Forbidden'); return;
  }

  fs.stat(file, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Не найдено');
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': 'no-cache'
    });
    fs.createReadStream(file).pipe(res);
  });
}

// --- Поиск ---------------------------------------------------------------

function parseIsoDuration(value) {
  if (!value) return 0;
  const m = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(value);
  if (!m) return 0;
  return (Number(m[1] || 0) * 3600) + (Number(m[2] || 0) * 60) + Number(m[3] || 0);
}

function extractVideoId(input) {
  const raw = String(input || '').trim();
  if (/^[A-Za-z0-9_-]{11}$/.test(raw)) return raw;

  const patterns = [
    /(?:v=|\/shorts\/|\/embed\/|\/live\/|youtu\.be\/)([A-Za-z0-9_-]{11})/,
    /\b([A-Za-z0-9_-]{11})\b/
  ];

  // Сначала ищем явные YouTube URL/параметры.
  const urlMatch = raw.match(/(?:v=|\/shorts\/|\/embed\/|\/live\/|youtu\.be\/)([A-Za-z0-9_-]{11})/);
  if (urlMatch) return urlMatch[1];

  try {
    const u = new URL(raw);
    if (u.hostname === 'youtu.be') {
      const id = u.pathname.slice(1).split('/')[0];
      if (/^[A-Za-z0-9_-]{11}$/.test(id)) return id;
    }
    if (/youtube\.com$/i.test(u.hostname) || /(^|\.)youtube\.com$/i.test(u.hostname)) {
      const v = u.searchParams.get('v');
      if (/^[A-Za-z0-9_-]{11}$/.test(v || '')) return v;
      const m = u.pathname.match(/\/(?:shorts|embed|live)\/([A-Za-z0-9_-]{11})/);
      if (m) return m[1];
    }
  } catch (e) {}

  // Не вытаскиваем случайные 11 символов из обычного текста запроса.
  return '';
}

async function fetchVideoInfo(id) {
  // oEmbed быстрый и надёжный для метаданных; ytdl.getInfo может зависать/падать.
  try {
    const o = await fetchJson('https://noembed.com/embed?url=' + encodeURIComponent('https://www.youtube.com/watch?v=' + id), 8000);
    if (o && !o.error && o.title) {
      const base = {
        id,
        title: o.title || '',
        channel: o.author_name || '',
        durationSec: 0,
        views: 0,
        thumbnail: o.thumbnail_url || 'https://i.ytimg.com/vi/' + id + '/hqdefault.jpg',
        url: 'https://www.youtube.com/watch?v=' + id
      };
      // Пытаемся обогатить длительностью/просмотрами, но не блокируем ответ надолго.
      try {
        const info = await Promise.race([
          getInfo(id),
          new Promise((_, reject) => setTimeout(() => reject(new Error('info timeout')), 2500))
        ]);
        const d = info.videoDetails || {};
        base.durationSec = Number(d.lengthSeconds) || base.durationSec;
        base.views = Number(d.viewCount) || base.views;
        if (d.thumbnails && d.thumbnails.length) base.thumbnail = d.thumbnails[d.thumbnails.length - 1].url;
        base.channel = (d.author && d.author.name) || base.channel;
        base.title = d.title || base.title;
      } catch (e) {}
      return base;
    }
  } catch (e) {}

  try {
    const info = await Promise.race([
      getInfo(id),
      new Promise((_, reject) => setTimeout(() => reject(new Error('info timeout')), 8000))
    ]);
    const d = info.videoDetails || {};
    return {
      id: d.videoId || id,
      title: d.title || '',
      channel: (d.author && d.author.name) || '',
      durationSec: Number(d.lengthSeconds) || 0,
      views: Number(d.viewCount) || 0,
      thumbnail: (d.thumbnails && d.thumbnails.length ? d.thumbnails[d.thumbnails.length - 1].url : '') ||
        'https://i.ytimg.com/vi/' + id + '/hqdefault.jpg',
      url: 'https://www.youtube.com/watch?v=' + (d.videoId || id)
    };
  } catch (e) {}
  return null;
}

async function fetchJson(url, timeoutMs = 15000) {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  return res.json();
}

async function searchViaApi(query, limit) {
  const sParams = new URLSearchParams({
    part: 'snippet', type: 'video', videoCategoryId: '10',
    maxResults: String(Math.min(50, Math.max(limit, 30))), q: query, key: API_KEY
  });
  const search = await fetchJson('https://www.googleapis.com/youtube/v3/search?' + sParams);
  if (search.error) throw new Error(search.error.message || 'YouTube API error');

  const ids = (search.items || []).map(i => i.id && i.id.videoId).filter(Boolean);
  if (!ids.length) return [];

  const dParams = new URLSearchParams({
    part: 'contentDetails,statistics,snippet', id: ids.join(','), key: API_KEY
  });
  const details = await fetchJson('https://www.googleapis.com/youtube/v3/videos?' + dParams);
  if (details.error) throw new Error(details.error.message || 'YouTube API error');

  const byId = {};
  (details.items || []).forEach(v => { byId[v.id] = v; });

  return (search.items || []).map(i => {
    const id = i.id.videoId;
    const full = byId[id] || {};
    const snip = full.snippet || i.snippet || {};
    const thumbs = snip.thumbnails || {};
    const thumb = thumbs.medium || thumbs.default || thumbs.high || {};
    return {
      id: id,
      title: snip.title || '',
      channel: snip.channelTitle || '',
      durationSec: parseIsoDuration((full.contentDetails || {}).duration),
      views: Number((full.statistics || {}).viewCount) || 0,
      thumbnail: thumb.url || 'https://i.ytimg.com/vi/' + id + '/mqdefault.jpg',
      url: 'https://www.youtube.com/watch?v=' + id,
      category: 'music'
    };
  });
}

function normalizeSearchResult(v) {
  const thumbs = v.thumbnails || [];
  const thumb = Array.isArray(thumbs) ? (thumbs[thumbs.length - 1] || {}) : (thumbs.medium || thumbs.default || {});
  const author = v.author && typeof v.author === 'object' ? (v.author.name || '') : (v.author || '');
  return {
    id: v.id,
    title: v.title || '',
    channel: author,
    durationSec: Number(v.lengthSeconds) || 0,
    views: Number(v.viewCount) || 0,
    thumbnail: thumb.url || 'https://i.ytimg.com/vi/' + v.id + '/mqdefault.jpg',
    url: 'https://www.youtube.com/watch?v=' + v.id,
    isLive: Boolean(v.isLive),
    isUpcoming: Boolean(v.isUpcoming)
  };
}

async function searchViaYtdl(query, limit) {
  const raw = await ytdl.search(query, { limit: Math.min(50, Math.max(limit, 30)) });
  return (raw || []).map(normalizeSearchResult);
}

// --- Аудиопоток ----------------------------------------------------------

const infoCache = new Map();

async function getInfo(id) {
  const hit = infoCache.get(id);
  if (hit && Date.now() - hit.time < INFO_TTL) return hit.info;
  const info = await ytdl.getInfo('https://www.youtube.com/watch?v=' + id);
  infoCache.set(id, { time: Date.now(), info });
  if (infoCache.size > 60) infoCache.delete(infoCache.keys().next().value);
  return info;
}

function pickAudioFormat(info) {
  const audio = (info.formats || []).filter(f => f && f.url && f.hasAudio !== false &&
    (!f.mimeType || f.mimeType.startsWith('audio/')));
  // m4a/AAC.decodeAudioData доступен и в Safari; opus — запасной вариант.
  const m4a = audio.find(f => String(f.itag) === '140') || audio.find(f => /mp4/.test(f.mimeType || ''));
  if (m4a) return m4a;
  return audio.sort((a, b) => (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0))[0] || null;
}

// --- Доступные альтернативы заблокированного ролика ----------------------
// Если YouTube отдаёт «видео недоступно» в регионе, ищем другие загрузки
// того же сета/трека, которые действительно можно извлечь в аудио.

const altCache = new Map();
const playCache = new Map();
const WATCH_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0 Safari/537.36';

// 'ok' — можно извлечь аудио, 'blocked' — YouTube явно запретил ролик,
// 'unknown' — не удалось проверить (сеть/таймаут), тогда пробуем поток как обычно.
async function probePlayability(id) {
  const hit = playCache.get(id);
  if (hit && Date.now() - hit.time < hit.ttl) return hit.status;
  let status = 'unknown';
  try {
    const headers = { 'User-Agent': WATCH_UA, 'Accept-Language': 'en-US,en;q=0.9' };
    if (config.cookie) headers.Cookie = config.cookie;
    const res = await fetch('https://www.youtube.com/watch?v=' + id + '&hl=en', {
      headers, signal: AbortSignal.timeout(9000)
    });
    if (res.ok) {
      const html = await res.text();
      const m = html.match(/ytInitialPlayerResponse\s*=\s*(\{.+?\});/s);
      if (m) {
        const data = JSON.parse(m[1]);
        const ps = data.playabilityStatus || {};
        if (ps.status === 'OK') {
          const sd = data.streamingData || {};
          const formats = [].concat(sd.adaptiveFormats || [], sd.formats || []);
          status = formats.some(f => /audio/i.test(String(f.mimeType || f.type || ''))) ? 'ok' : 'blocked';
        } else if (ps.status === 'UNPLAYABLE' || ps.status === 'ERROR' || ps.status === 'LOGIN_REQUIRED') {
          status = 'blocked';
        }
      }
    }
  } catch (e) {}
  playCache.set(id, {
    time: Date.now(),
    status,
    ttl: status === 'ok' ? 30 * 60 * 1000 : 3 * 60 * 1000
  });
  if (playCache.size > 200) playCache.delete(playCache.keys().next().value);
  return status;
}

async function checkPlayable(id) {
  return (await probePlayability(id)) === 'ok';
}

// --- Регион с доступными роликами ----------------------------------------
// Часть видео (например, длинные DJ-миксы) недоступна в регионе пользователя,
// но доступна в других. Публичные Invidious-инстансы дают и поиск, и аудио
// из своего региона, поэтому используем их как источник.

const REGION_FALLBACKS = [
  'https://yt.chocolatemoo53.com'
];
let regionListCache = { time: 0, items: [] };

async function regionCandidates() {
  if (regionListCache.items.length && Date.now() - regionListCache.time < 30 * 60 * 1000) {
    return regionListCache.items;
  }
  const seen = new Set();
  const out = [];
  const push = (u) => {
    u = String(u || '').trim().replace(/\/+$/, '');
    if (!/^https?:\/\//i.test(u)) return;
    if (/\.onion|\.i2p/i.test(u)) return;
    if (seen.has(u)) return;
    seen.add(u);
    out.push(u);
  };
  (config.regionInstances || []).forEach(push);
  REGION_FALLBACKS.forEach(push);
  try {
    const j = await fetchJson('https://api.invidious.io/instances.json?pretty=0&sort_by=type,users', 6000);
    (j || []).forEach(x => {
      const i = x && x[1];
      if (i && i.type === 'https' && i.api !== false) push(i.uri);
    });
  } catch (e) {}
  regionListCache = { time: Date.now(), items: out.slice(0, 8) };
  return regionListCache.items;
}

function regionItem(v, inst) {
  const id = v.videoId || '';
  return {
    id,
    title: v.title || '',
    channel: v.author || '',
    durationSec: Number(v.lengthSeconds) || 0,
    views: Number(v.viewCount) || 0,
    thumbnail: 'https://i.ytimg.com/vi/' + id + '/hqdefault.jpg',
    url: 'https://www.youtube.com/watch?v=' + id,
    region: inst
  };
}

async function searchViaRegion(query, limit) {
  const want = Math.min(50, Math.max(limit, 20));
  let attempts = 0;
  for (const inst of await regionCandidates()) {
    if (++attempts > 3) break;
    try {
      const params = new URLSearchParams({ q: query, type: 'video' });
      const r = await fetch(inst + '/api/v1/search?' + params.toString(), {
        headers: { 'User-Agent': WATCH_UA, 'Accept': 'application/json' },
        signal: AbortSignal.timeout(10000)
      });
      if (!r.ok) continue;
      const j = await r.json();
      if (!Array.isArray(j) || !j.length) continue;
      return j.filter(v => v && v.videoId).slice(0, want).map(v => regionItem(v, inst));
    } catch (e) {}
  }
  return [];
}

// Метаданные ролика из региона (длительность, название, обложка).
async function regionVideoInfo(id) {
  for (const inst of await regionCandidates()) {
    try {
      const r = await fetch(inst + '/api/v1/videos/' + encodeURIComponent(id), {
        headers: { 'User-Agent': WATCH_UA, 'Accept': 'application/json' },
        signal: AbortSignal.timeout(9000)
      });
      if (!r.ok) continue;
      const d = await r.json();
      if (!d || d.error) continue;
      return {
        id,
        title: d.title || '',
        channel: d.author || '',
        durationSec: Number(d.lengthSeconds) || 0,
        views: Number(d.viewCount) || 0,
        thumbnail: 'https://i.ytimg.com/vi/' + id + '/hqdefault.jpg',
        url: 'https://www.youtube.com/watch?v=' + id
      };
    } catch (e) {}
  }
  return null;
}

// --- Рекомендации для «Джема» --------------------------------------------
// YouTube отдаёт похожие ролики в блоке рекомендаций. У ytdl-core этого
// блока нет, поэтому берём его у регионального Invidious-зеркала, а если
// не получилось — ищем другие треки исполнителя.

function parseViewCount(v) {
  if (typeof v.viewCount === 'number' && isFinite(v.viewCount)) return v.viewCount;
  if (typeof v.views === 'number' && isFinite(v.views)) return v.views;
  const txt = String(v.viewCountText || '').replace(/\s+/g, '').replace(',', '.');
  const m = txt.match(/^([\d.]+)([KMB]?)/i);
  if (!m) return 0;
  const mult = { K: 1e3, M: 1e6, B: 1e9 }[(m[2] || '').toUpperCase()] || 1;
  return Math.round(Number(m[1]) * mult);
}

function normalizeRec(v) {
  const id = v && (v.videoId || v.id);
  if (!id || !/^[A-Za-z0-9_-]{11}$/.test(id)) return null;
  const len = Number(v.lengthSeconds != null ? v.lengthSeconds : v.durationSec);
  return {
    id,
    title: v.title || '',
    channel: v.author || v.channel || '',
    durationSec: len > 0 && len < 86400 ? len : 0,
    views: parseViewCount(v),
    thumbnail: 'https://i.ytimg.com/vi/' + id + '/mqdefault.jpg',
    url: 'https://www.youtube.com/watch?v=' + id
  };
}

async function relatedViaRegion(id) {
  let attempts = 0;
  for (const inst of await regionCandidates()) {
    if (++attempts > 3) break;
    try {
      const r = await fetch(inst + '/api/v1/videos/' + encodeURIComponent(id), {
        headers: { 'User-Agent': WATCH_UA, 'Accept': 'application/json' },
        signal: AbortSignal.timeout(7000)
      });
      if (!r.ok) continue;
      const d = await r.json();
      if (!d || d.error) continue;
      const items = (d.recommendedVideos || []).map(normalizeRec).filter(Boolean);
      if (items.length) return items;
    } catch (e) {}
  }
  return [];
}

async function relatedBySearch(id) {
  const info = await fetchVideoInfo(id).catch(() => null);
  if (!info) return [];
  const q = [info.channel, info.title].filter(Boolean).join(' ').trim();
  if (!q) return [];
  const region = await searchViaRegion(q, 20).catch(() => []);
  if (region.length) return region;
  return await searchViaYtdl(q, 20).catch(() => []);
}

// Стрим аудио через инстанс в регионе, где ролик доступен.
// Поддерживает Range, поэтому <audio> умеет перематывать длинные миксы.
async function streamViaRegion(req, res, id) {
  const isHead = req.method === 'HEAD';
  const range = req.headers.range || 'bytes=0-';
  const upstreamRange = isHead ? 'bytes=0-0' : range;
  let attempts = 0;
  for (const inst of await regionCandidates()) {
    if (++attempts > 4) break;
    try {
      const params = new URLSearchParams({ id, itag: '140', local: 'true' });
      const r = await fetch(inst + '/latest_version?' + params.toString(), {
        headers: {
          'User-Agent': WATCH_UA,
          'Referer': inst + '/watch?v=' + id,
          'Accept': '*/*',
          'Range': upstreamRange
        },
        redirect: 'follow',
        signal: AbortSignal.timeout(30000)
      });
      const ct = String(r.headers.get('content-type') || '').toLowerCase();
      if (!r.body || !r.ok || !/audio|octet-stream|mp4/.test(ct)) {
        try { r.body && r.body.cancel(); } catch (e) {}
        continue;
      }
      if (isHead) {
        // Safari может проверять поток через HEAD: отдаём полный размер,
        // не выкачивая сам файл.
        const cr = r.headers.get('content-range') || '';
        const total = Number((cr.split('/')[1] || r.headers.get('content-length') || 0)) || 0;
        const headHeaders = {
          'Content-Type': 'audio/mp4',
          'Cache-Control': 'private, max-age=3600',
          'Accept-Ranges': 'bytes',
          'Access-Control-Allow-Origin': '*'
        };
        if (total) headHeaders['Content-Length'] = total;
        res.writeHead(200, headHeaders);
        res.end();
        try { r.body.cancel(); } catch (e) {}
        return true;
      }
      const headers = {
        'Content-Type': 'audio/mp4',
        'Cache-Control': 'private, max-age=3600',
        'Accept-Ranges': 'bytes',
        'Access-Control-Allow-Origin': '*'
      };
      if (r.status === 206) {
        const cr = r.headers.get('content-range');
        const cl = r.headers.get('content-length');
        if (cr) headers['Content-Range'] = cr;
        if (cl) headers['Content-Length'] = cl;
      }
      res.writeHead(r.status === 206 ? 206 : 200, headers);

      const upstream = Readable.fromWeb(r.body);
      upstream.on('error', () => { try { res.destroy(); } catch (e) {} });
      res.on('close', () => { try { upstream.destroy(); } catch (e) {} });
      upstream.pipe(res);
      return true;
    } catch (e) {}
  }
  return false;
}


function altSearchQueries(title, channel) {
  const clean = String(title || '')
    .replace(/[()[\]{}]/g, ' ')
    .replace(/[|/]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const stop = /^(the|and|with|feat|ft|official|audio|video|visualizer|full|set|live|radio|mix|new|best|hd|hq)$/i;
  const words = clean.split(' ').filter(w => w.length > 2 && !stop.test(w));
  const out = [];
  if (clean) out.push(clean);
  if (words.length >= 3) out.push(words.slice(0, 4).join(' '));
  if (channel) out.push([channel, words.slice(0, 3).join(' ')].filter(Boolean).join(' '));
  return out.filter(Boolean);
}

async function findAlternatives(id, hintTitle, hintChannel) {
  const cached = altCache.get(id);
  if (cached && Date.now() - cached.time < 30 * 60 * 1000) return cached.items;

  let title = hintTitle || '';
  let channel = hintChannel || '';
  if (!title || !channel) {
    const info = await fetchVideoInfo(id).catch(() => null);
    if (info) { title = title || info.title; channel = channel || info.channel; }
  }

  const queries = altSearchQueries(title, channel);
  const cands = new Map();
  for (const q of queries.slice(0, 3)) {
    try {
      const results = await searchViaYtdl(q, 20);
      results.forEach(r => {
        if (!r.id || r.id === id || cands.has(r.id)) return;
        cands.set(r.id, r);
      });
    } catch (e) {}
  }

  const needles = String(title + ' ' + channel).toLowerCase()
    .split(/[^a-zа-я0-9]+/i).filter(w => w.length > 3);
  const scored = Array.from(cands.values()).map(r => {
    const t = String(r.title || '').toLowerCase();
    let score = 0;
    needles.forEach(n => { if (t.indexOf(n) >= 0) score += 3; });
    if (/radio|set|mix|live|festival|full/i.test(r.title || '')) score += 2;
    if ((Number(r.durationSec) || 0) >= 600) score += 2;
    return { item: r, score };
  }).sort((a, b) => b.score - a.score).slice(0, 10);

  const playable = [];
  for (let i = 0; i < scored.length && playable.length < 5; i += 5) {
    const chunk = scored.slice(i, i + 5);
    const checks = await Promise.all(chunk.map(c => checkPlayable(c.item.id)));
    chunk.forEach((c, j) => {
      if (checks[j] && playable.length < 5) playable.push(c.item);
    });
  }

  altCache.set(id, { time: Date.now(), items: playable });
  if (altCache.size > 100) altCache.delete(altCache.keys().next().value);
  return playable;
}

function parseByteRange(header, total) {
  if (!header || !total) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header).trim());
  if (!m) return null;
  let start = m[1] === '' ? null : Number(m[1]);
  let end = m[2] === '' ? null : Number(m[2]);
  if (start === null && end === null) return null;
  if (start === null) {
    // Суффиксный диапазон: bytes=-500 (последние 500 байт).
    start = Math.max(0, total - end);
    end = total - 1;
  } else if (end === null || end >= total) {
    end = total - 1;
  }
  if (!isFinite(start) || !isFinite(end) || start > end || start < 0) return null;
  return { start, end };
}

function streamViaYtdl(req, res, id) {
  return Promise.race([
    getInfo(id),
    new Promise((_, reject) => setTimeout(() => reject(new Error('YouTube не ответил вовремя')), 15000))
  ]).then(info => {
    if (res.writableEnded || res.destroyed) return;
    const format = pickAudioFormat(info);
    const options = format ? { format } : {
      quality: Quality.HighestAudio,
      filter: { hasAudio: true, hasVideo: false }
    };
    const total = Number(format && format.contentLength) || 0;
    const range = parseByteRange(req.headers.range, total);
    if (range) options.range = { start: range.start, end: range.end };

    const headers = {
      'Content-Type': (format && format.mimeType ? format.mimeType.split(';')[0] : 'audio/mpeg'),
      'Cache-Control': 'private, max-age=3600',
      'Accept-Ranges': total ? 'bytes' : 'none',
      'Access-Control-Allow-Origin': '*'
    };
    if (range) {
      headers['Content-Length'] = range.end - range.start + 1;
      headers['Content-Range'] = 'bytes ' + range.start + '-' + range.end + '/' + total;
    } else if (total) {
      headers['Content-Length'] = total;
    }
    res.writeHead(range ? 206 : 200, headers);

    // iOS/Safari иногда проверяет размер через HEAD — отдаём заголовки без тела.
    if (req.method === 'HEAD') { res.end(); return; }

    const stream = ytdl.download(info, options);

    stream.on('error', err => {
      console.error('Ошибка потока', id, err.message);
      if (!res.headersSent) sendJson(res, 502, { error: 'Не удалось получить аудио: ' + err.message });
      else res.destroy();
    });
    res.on('close', () => { if (!res.writableEnded) stream.destroy(); });
    stream.pipe(res);
  });
}

function streamViaYtDlp(req, res, id) {
  const bin = path.join(ROOT, process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp');
  if (!fs.existsSync(bin)) {
    return Promise.reject(new Error('yt-dlp не найден'));
  }

  return new Promise((resolve, reject) => {
    const url = 'https://www.youtube.com/watch?v=' + id;
    // Предпочитаем m4a для Web Audio decodeAudioData.
    const args = [
      '-f', 'bestaudio[ext=m4a]/bestaudio/best',
      '-o', '-',
      '--no-playlist',
      '--no-part',
      '--quiet',
      '--no-warnings'
    ];
    if (config.cookie) args.push('--add-header', 'Cookie: ' + config.cookie);
    if (PROXY) args.push('--proxy', PROXY);
    args.push(url);

    const child = spawn(bin, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    let started = false;

    const killer = setTimeout(() => {
      if (!started) {
        try { child.kill('SIGKILL'); } catch (e) {}
      }
    }, 40000);

    child.stderr.on('data', chunk => { stderr += chunk.toString(); if (stderr.length > 4000) stderr = stderr.slice(-4000); });

    child.stdout.once('data', firstChunk => {
      started = true;
      res.writeHead(200, {
        'Content-Type': 'audio/mp4',
        'Cache-Control': 'private, max-age=3600',
        'Accept-Ranges': 'none',
        'Access-Control-Allow-Origin': '*'
      });
      res.write(firstChunk);
      child.stdout.pipe(res);
      resolve();
    });

    child.on('error', err => {
      if (!started) reject(err);
    });

    child.on('close', code => {
      clearTimeout(killer);
      if (!started) {
        reject(new Error(stderr.trim() || ('yt-dlp exited with code ' + code)));
      } else if (!res.writableEnded) {
        res.destroy();
      }
    });

    res.on('close', () => {
      if (!res.writableEnded) {
        try { child.kill('SIGKILL'); } catch (e) {}
      }
    });
  });
}

function streamAudio(req, res, id) {
  probePlayability(id).then(status => {
    if (res.writableEnded || res.destroyed) return;
    if (status === 'blocked') {
      // Ролик недоступен в нашем регионе — тянем его из региона, где он открыт.
      streamViaRegion(req, res, id).then(ok => {
        if (ok || res.headersSent || res.destroyed) return;
        if (!res.headersSent) sendJson(res, 502, {
          error: 'Ролик недоступен ни локально, ни через региональные зеркала',
          blocked: true
        });
      }).catch(() => {
        if (!res.headersSent) sendJson(res, 502, { error: 'Ошибка регионального потока', blocked: true });
      });
      return;
    }
    startStream(req, res, id);
  }).catch(() => startStream(req, res, id));
}

function startStream(req, res, id) {
  // Если настроен прокси, yt-dlp умеет и HTTP, и SOCKS — начинаем с него.
  var first = PROXY ? streamViaYtDlp : streamViaYtdl;
  var second = PROXY ? streamViaYtdl : streamViaYtDlp;
  first(req, res, id).catch(err => {
    if (res.headersSent || res.destroyed) {
      console.error('Ошибка потока', id, err.message);
      return;
    }
    console.warn('Stream failed, trying fallback:', id, err.message);
    second(req, res, id).catch(err2 => {
      console.error('Ошибка fallback-потока', id, err2.message);
      if (!res.headersSent) sendJson(res, 502, {
        error: 'YouTube не отдал аудио: ' + (err2.message || err.message) +
          (PROXY ? '' : '. Если ролик заблокирован в вашем регионе, укажите proxy в config.json или YT_PROXY.')
      });
      else res.destroy();
    });
  });
}

// --- Маршруты ------------------------------------------------------------

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;

  if (p === '/api/status') {
    sendJson(res, 200, {
      searchEngine: API_KEY ? 'YouTube Data API v3 + ytdl-core' : 'ytdl-core',
      apiKey: Boolean(API_KEY),
      ytIFrameFallback: true
    });
    return;
  }

  if (p === '/api/search') {
    const q = (url.searchParams.get('q') || '').trim();
    if (!q) { sendJson(res, 400, { error: 'Пустой запрос' }); return; }
    const limit = Math.min(50, Math.max(1, Number(url.searchParams.get('limit')) || 30));

    (async () => {
      let items = [];
      let engine = 'ytdl-core';

      const directId = extractVideoId(q);
      if (directId) {
        // Это ссылка/ID: возвращаем именно этот ролик, без «мусорной» текстовой выдачи.
        const direct = await fetchVideoInfo(directId);
        if (direct) {
          if (!direct.durationSec) {
            const ri = await regionVideoInfo(directId).catch(() => null);
            if (ri) {
              direct.durationSec = ri.durationSec || direct.durationSec;
              direct.title = direct.title || ri.title;
              direct.channel = direct.channel || ri.channel;
              direct.thumbnail = ri.thumbnail || direct.thumbnail;
            }
          }
          items.push(direct);
        }
      } else {
        // Ищем сразу в регионе с полным доступом и локально, затем объединяем.
        var localSearch = (async () => {
          if (API_KEY) {
            try { return { items: await searchViaApi(q, limit), engine: 'YouTube Data API v3' }; }
            catch (err) { console.warn('API поиск не сработал, fallback:', err.message); }
          }
          return { items: await searchViaYtdl(q, limit), engine: 'ytdl-core' };
        })();

        const [regionItems, local] = await Promise.all([
          searchViaRegion(q, limit).catch(() => []),
          localSearch.catch(err => {
            console.warn('Локальный поиск не сработал:', err.message);
            return { items: [], engine: 'ytdl-core' };
          })
        ]);

        // Порядок как у YouTube: сначала локальная выдача, затем
        // дополнительные результаты из региона (сеты/миксы) в конце.
        var localIds = new Set((local.items || []).map(function (i) { return i.id; }));
        var regionOnly = regionItems.filter(function (i) { return i && i.id && !localIds.has(i.id); });
        items = (local.items || []).concat(regionOnly);
        engine = local.engine + (regionOnly.length ? ' + регион' : '');
      }

      const seen = new Set();
      const out = [];
      (items || []).forEach(item => {
        if (!item || !item.id || seen.has(item.id)) return;
        seen.add(item.id);
        out.push({
          id: item.id,
          title: item.title || '',
          channel: item.channel || '',
          durationSec: Number(item.durationSec) || 0,
          views: Number(item.views) || 0,
          thumbnail: item.thumbnail || 'https://i.ytimg.com/vi/' + item.id + '/mqdefault.jpg',
          url: item.url || 'https://www.youtube.com/watch?v=' + item.id,
          region: item.region || undefined
        });
      });

      // Не обрезаем региональные «сеты» из конца списка.
      const cap = Math.max(limit, Math.min(80, out.length));
      sendJson(res, 200, {
        items: out.slice(0, cap),
        total: out.length,
        engine
      });
    })().catch(err => sendJson(res, 502, { error: err.message || String(err) }));
    return;
  }

  if (p === '/api/alternatives') {
    const id = (url.searchParams.get('id') || '').trim();
    if (!/^[A-Za-z0-9_-]{11}$/.test(id)) { sendJson(res, 400, { error: 'Некорректный video id' }); return; }
    const title = (url.searchParams.get('title') || '').trim();
    const channel = (url.searchParams.get('channel') || '').trim();
    findAlternatives(id, title, channel)
      .then(items => sendJson(res, 200, { items, total: items.length }))
      .catch(err => sendJson(res, 502, { error: err.message || String(err) }));
    return;
  }

  if (p === '/api/related') {
    const id = (url.searchParams.get('id') || '').trim();
    if (!/^[A-Za-z0-9_-]{11}$/.test(id)) { sendJson(res, 400, { error: 'Некорректный video id' }); return; }
    (async () => {
      let items = await relatedViaRegion(id).catch(() => []);
      let engine = 'YouTube';
      if (!items.length) {
        items = await relatedBySearch(id).catch(() => []);
        engine = 'поиск по треку';
      }
      const seen = new Set([id]);
      const out = [];
      (items || []).forEach(item => {
        const it = normalizeRec(item);
        if (!it || seen.has(it.id)) return;
        seen.add(it.id);
        out.push(it);
      });
      sendJson(res, 200, { items: out.slice(0, 30), total: out.length, engine });
    })().catch(err => sendJson(res, 502, { error: err.message || String(err) }));
    return;
  }

  if (p === '/api/stream') {
    const id = (url.searchParams.get('id') || '').trim();
    if (!/^[A-Za-z0-9_-]{11}$/.test(id)) { sendJson(res, 400, { error: 'Некорректный video id' }); return; }
    streamAudio(req, res, id);
    return;
  }

  if (p.startsWith('/api/')) { sendJson(res, 404, { error: 'Неизвестный API-метод' }); return; }
  serveStatic(req, res, p);
});

server.listen(PORT, HOST, () => {
  const addresses = [];
  Object.values(os.networkInterfaces()).forEach(list => {
    (list || []).forEach(a => {
      if (a && a.family === 'IPv4' && !a.internal) addresses.push(a.address);
    });
  });
  console.log('Плеер: http://localhost:' + PORT);
  addresses.forEach(a => console.log('В сети: http://' + a + ':' + PORT));
  if (addresses.length) {
    console.log('iPhone (та же Wi-Fi): http://' + addresses[0] + ':' + PORT);
    console.log('На iPhone: Safari → Поделиться → «На домашний экран».');
  }
  console.log('Поиск: ' + (API_KEY ? 'YouTube Data API v3' : 'ytdl-core'));
  if (PROXY) console.log('YouTube через прокси: ' + PROXY);
});
