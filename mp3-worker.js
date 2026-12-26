// Фоновый кодировщик MP3 для скачивания треков.
// Работает в module Worker: получает PCM-чанки (Float32, 44.1 кГц), кодирует
// их WASM-энкодером Shine (quality 0 — самый быстрый режим, 192 кбит/с)
// и возвращает готовые MP3-кадры. Страница при этом не подвисает.
// Shine: https://github.com/toots/shine (LGPL-2.0-or-later), см. LICENSE-shine.txt.

import { Shine } from './shine.js';

let enc = null;
let channels = 2;

self.onmessage = async function (ev) {
  const m = ev.data || {};
  try {
    if (m.cmd === 'start') {
      if (enc) {
        try { enc.close(); } catch (e) {}
        enc = null;
      }
      await Shine.initialized;
      channels = m.channels === 1 ? 1 : 2;
      enc = new Shine({
        samplerate: m.sampleRate,
        bitrate: m.bitrate,
        channels: channels,
        quality: m.quality
      });
      self.postMessage({ cmd: 'ready' });
      return;
    }
    if (m.cmd === 'chunk') {
      if (!enc) throw new Error('кодировщик не запущен');
      const l = new Float32Array(m.l);
      const r = channels === 2 ? new Float32Array(m.r) : null;
      const e = enc.encode(channels === 2 ? [l, r] : [l]);
      const len = e ? e.length : 0;
      const buf = len ? e.buffer : new ArrayBuffer(0);
      self.postMessage({ cmd: 'encoded', data: buf, len: len, sent: l.length }, [buf]);
      return;
    }
    if (m.cmd === 'finish') {
      if (!enc) throw new Error('кодировщик не запущен');
      const t = enc.close();
      enc = null;
      const len = t ? t.length : 0;
      const buf = len ? t.buffer : new ArrayBuffer(0);
      self.postMessage({ cmd: 'done', data: buf, len: len }, [buf]);
      return;
    }
  } catch (err) {
    self.postMessage({ cmd: 'error', message: String((err && err.message) || err) });
  }
};
