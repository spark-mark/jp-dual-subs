// JP Dual Subs — runs inside every frame (including the video player's iframe).
// It watches for subtitle files the player downloads, parses them and hands
// the lines to ui.js, which draws them.
(() => {
  if (window.__jpDualSubs) return;
  window.__jpDualSubs = true;

  const TAG = '[JP Dual Subs]';
  const SUB_URL = /\.(ass|ssa|vtt|srt)(\?|#|$)/i;
  const SUB_TYPE = /text\/vtt|x-ssa|x-ass|subrip|text\/srt/i;
  const SKIP_STYLE = /sign|song|kara|title|insert|^op|^ed|typeset/i;

  const tracks = { ja: null, en: null };
  const trackAt = { ja: 0, en: 0 };
  // What the player received, kept so the panel's "Copy debug info" can report it.
  const debug = { captured: [], tried: [], messages: [], texts: [] };
  const note = (list, item, max = 40) => { list.push(item); if (list.length > max) list.shift(); };
  const seen = new Set();

  // ---------- parsing ----------
  function parseTime(s) {
    const m = String(s).trim().match(/(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{1,3})/);
    if (!m) return NaN;
    return (+(m[1] || 0)) * 3600 + (+m[2]) * 60 + (+m[3]) + (+m[4]) / Math.pow(10, m[4].length);
  }

  function parseASS(text) {
    const cues = [];
    let inEvents = false, fields = null;
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim();
      if (/^\[.*\]$/.test(line)) { inEvents = /^\[events\]$/i.test(line); continue; }
      if (!inEvents) continue;
      if (/^format:/i.test(line)) {
        fields = line.slice(7).split(',').map(f => f.trim().toLowerCase());
        continue;
      }
      if (!/^dialogue:/i.test(line) || !fields) continue;
      const parts = line.slice(line.indexOf(':') + 1).split(',');
      const head = parts.slice(0, fields.length - 1).map(p => p.trim());
      const body = parts.slice(fields.length - 1).join(',');
      const get = name => head[fields.indexOf(name)];
      if (/\\p[1-9]/.test(body)) continue;                // vector drawings
      if (SKIP_STYLE.test(get('style') || '')) continue;  // signs, songs, karaoke
      const txt = body.replace(/\{[^}]*\}/g, '').replace(/\\N/gi, '\n').replace(/\\h/g, ' ').trim();
      const start = parseTime(get('start')), end = parseTime(get('end'));
      if (txt && !isNaN(start) && !isNaN(end)) cues.push({ start, end, text: txt });
    }
    return cues;
  }

  function parseVTTorSRT(text) {
    const cues = [];
    for (const block of text.replace(/\r/g, '').split(/\n{2,}/)) {
      const lines = block.split('\n');
      const i = lines.findIndex(l => l.includes('-->'));
      if (i < 0) continue;
      const [a, b] = lines[i].split('-->');
      const start = parseTime(a), end = parseTime(b);
      const txt = lines.slice(i + 1).join('\n').replace(/<[^>]+>/g, '').replace(/\{[^}]*\}/g, '').trim();
      if (txt && !isNaN(start) && !isNaN(end)) cues.push({ start, end, text: txt });
    }
    return cues;
  }

  function cleanCues(cues) {
    const keyed = new Map();
    for (const c of cues) keyed.set(c.start + '|' + c.end + '|' + c.text, c);
    return [...keyed.values()].sort((x, y) => x.start - y.start);
  }

  function detectLang(cues) {
    const sample = cues.slice(0, 200).map(c => c.text).join(' ');
    const jp = (sample.match(/[\u3040-\u30ff\u4e00-\u9fff]/g) || []).length;
    const en = (sample.match(/\b(the|you|and|is|to|it|that|what|this|i'm|don't)\b/gi) || []).length;
    const words = (sample.match(/[A-Za-z']+/g) || []).length;
    if (jp > 50 && jp > en) return 'ja';
    if (en >= 3 && en >= words * 0.06) return 'en';
    return null; // some other language — ignore
  }

  function ingest(text, source) {
    if (typeof text !== 'string' || text.length < 50) return;
    const key = text.length + ':' + text.slice(0, 300);
    if (seen.has(key)) return;
    seen.add(key);
    const isASS = /\[script info\]|\[events\]/i.test(text.slice(0, 5000));
    const cues = cleanCues(isASS ? parseASS(text) : parseVTTorSRT(text));
    if (cues.length < 5) return;
    const lang = detectLang(cues);
    console.log(TAG, 'captured', cues.length, 'lines, language:', lang || 'unknown', 'from', source);
    note(debug.captured, { lines: cues.length, lang: lang || 'other', source: String(source).slice(0, 300) });
    if (!lang) return;
    tracks[lang] = cues;
    trackAt[lang] = Date.now();
    // Hand the parsed lines to the UI script (it runs in the extension's own world).
    window.dispatchEvent(new CustomEvent('jpds-cues', { detail: JSON.stringify({ lang, cues }) }));
  }

  function ingestCues(cues, source) {
    ingest('WEBVTT\n\n' + cues.map(c => `${fmt(c.start)} --> ${fmt(c.end)}\n${c.text}`).join('\n\n'), source);
    function fmt(t) { const h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60, s = (t % 60).toFixed(3); return `${h}:${String(m).padStart(2, '0')}:${s.padStart(6, '0')}`; }
  }

  const looksLikeSub = t => /^\uFEFF?\s*(WEBVTT|\[Script Info\])/i.test(t) ||
    /^\uFEFF?\s*\d+\s*\r?\n\d{1,2}:\d{2}:\d{2}[,.]\d{3}\s*-->/.test(t);

  // ---------- network hooks ----------
  const origFetch = window.fetch;
  function fetchSub(url, source) {
    try {
      const abs = new URL(url, location.href).href;
      if (seen.has('url:' + abs)) return;
      seen.add('url:' + abs);
      note(debug.tried, { url: abs.slice(0, 300), source });
      origFetch.call(window, abs).then(r => r.text()).then(t => ingest(t, source + ' ' + abs)).catch(e => note(debug.tried, { url: abs.slice(0, 300), error: String(e) }));
    } catch {}
  }

  // Players usually get a list of every subtitle track before downloading the one you
  // picked. Find subtitle file links in such lists and fetch them ourselves, so both
  // Japanese and English load without switching CC. (Other languages are ignored.)
  const LINK = /https?:\/\/[^"'\s<>\\]+?\.(?:vtt|ass|ssa|srt)(?:\?[^"'\s<>\\]*)?/gi;
  let autoFetched = 0;
  function harvestLinks(text, source) {
    if (typeof text !== 'string' || text.length > 3e6 || !/\.(vtt|ass|ssa|srt)|subtit|caption/i.test(text)) return;
    const clean = text.replace(/\\\//g, '/');
    const found = new Set(clean.match(LINK) || []);
    for (const u of clean.match(/https?:\/\/[^"'\s<>\\]+/gi) || []) if (/subtit|caption|\/subs?\/|[?&](sub|lang)=|\.(vtt|srt|ass|ssa)\b/i.test(u)) found.add(u);
    for (const u of found) {
      if (autoFetched >= 40) return;
      if (seen.has('url:' + u)) continue;
      autoFetched++;
      fetchSub(u, 'track list (' + source + ')');
    }
  }

  // ---------- YouTube ----------
  // YouTube's captions come from /api/timedtext and need a token the player adds itself,
  // so: ask the player to turn Japanese CC on, read what it downloads, then reuse that
  // address (with its token) for the English track — or YouTube's auto-translation.
  const IS_YT = /(^|\.)youtube\.com$/.test(location.hostname);
  const yt = { potUrl: null, videoId: null, gotLang: {}, fetchedOther: false };
  function ytVideoId() { try { return new URL(location.href).searchParams.get('v'); } catch { return null; } }
  function ytPlayer() { return document.getElementById('movie_player'); }
  function ytTracks() {
    try {
      const pr = ytPlayer().getPlayerResponse();
      return (pr && pr.captions && pr.captions.playerCaptionsTracklistRenderer.captionTracks) || [];
    } catch { return []; }
  }
  const pick = (tracks, lang) => tracks.find(t => t.languageCode.startsWith(lang) && t.kind !== 'asr') || tracks.find(t => t.languageCode.startsWith(lang));

  function parseTimedText(text) {
    const cues = [];
    const t = text.trim();
    if (t.startsWith('{')) {
      const j = JSON.parse(t);
      for (const e of j.events || []) {
        if (!e.segs) continue;
        const s = e.segs.map(x => x.utf8 || '').join('').trim();
        if (!s) continue;
        const start = (e.tStartMs || 0) / 1000;
        cues.push({ start, end: start + (e.dDurationMs || 2000) / 1000, text: s });
      }
    } else if (t.startsWith('<')) {
      const doc = new DOMParser().parseFromString(t, 'text/xml');
      for (const p of doc.querySelectorAll('p, text')) {
        const s = (p.textContent || '').trim();
        if (!s) continue;
        const ms = p.hasAttribute('t');
        const start = ms ? +p.getAttribute('t') / 1000 : +p.getAttribute('start');
        const dur = ms ? +p.getAttribute('d') / 1000 : +p.getAttribute('dur');
        cues.push({ start, end: start + (dur || 2), text: s });
      }
    }
    // Auto-generated captions overlap a lot; cut each line off when the next starts.
    cues.sort((a, b) => a.start - b.start);
    for (let i = 0; i < cues.length - 1; i++) if (cues[i].end > cues[i + 1].start) cues[i].end = Math.max(cues[i].start + 0.3, cues[i + 1].start);
    return cues;
  }

  function onTimedText(url, text) {
    let q;
    try { q = new URL(url, location.href).searchParams; } catch { return; }
    if (q.get('v') && q.get('v') !== ytVideoId()) return; // a different video (e.g. a preview)
    let cues = [];
    try { cues = parseTimedText(text); } catch {}
    if (cues.length < 3) return;
    ingestCues(cues, 'youtube ' + (q.get('tlang') ? q.get('lang') + '→' + q.get('tlang') : q.get('lang')));
    if (q.get('pot')) yt.potUrl = url;
    const lang = (q.get('tlang') || q.get('lang') || '').slice(0, 2);
    yt.gotLang[lang] = true;
    ytFetchOther();
  }

  // We have one language with a token; fetch the other one the same way.
  function ytFetchOther() {
    if (!yt.potUrl || yt.fetchedOther) return;
    const tracks = ytTracks();
    const base = new URL(yt.potUrl, location.href);
    const want = yt.gotLang.ja ? (yt.gotLang.en ? null : 'en') : 'ja';
    if (!want) return;
    yt.fetchedOther = true;
    const tr = pick(tracks, want);
    const u = new URL(base);
    u.searchParams.set('fmt', 'json3');
    if (tr) {
      u.searchParams.set('lang', tr.languageCode);
      u.searchParams.delete('tlang');
      if (tr.kind) u.searchParams.set('kind', tr.kind); else u.searchParams.delete('kind');
    } else if (want === 'en') {
      u.searchParams.set('tlang', 'en'); // no English track: YouTube's own translation of the Japanese
    } else return; // no Japanese captions on this video
    origFetch.call(window, u.href).then(r => r.text()).then(t => {
      const cues = parseTimedText(t);
      if (cues.length >= 3) ingestCues(cues, 'youtube ' + want + (tr ? '' : ' (auto-translated)'));
    }).catch(() => {});
  }

  // Turn on Japanese CC through the player so it downloads the captions (with its token).
  function ytEnable(tries = 0) {
    const vid = ytVideoId();
    if (!vid) return;
    const p = ytPlayer();
    let pr = null;
    try { pr = p && p.getPlayerResponse && p.getPlayerResponse(); } catch {}
    if (!pr || !pr.videoDetails || pr.videoDetails.videoId !== vid) {
      if (tries < 40) setTimeout(() => ytEnable(tries + 1), 500);
      return;
    }
    const ja = pick(ytTracks(), 'ja');
    if (!ja) { console.log(TAG, 'this YouTube video has no Japanese captions'); return; }
    try {
      p.loadModule('captions');
      setTimeout(() => {
        try { p.setOption('captions', 'track', { languageCode: ja.languageCode, kind: ja.kind || '' }); } catch {}
      }, 600);
    } catch {}
  }
  if (IS_YT) {
    const start = () => { yt.potUrl = null; yt.gotLang = {}; yt.fetchedOther = false; ytEnable(); };
    window.addEventListener('yt-navigate-finish', start);
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
  }

  if (origFetch) {
    window.fetch = async function (...args) {
      const res = await origFetch.apply(this, args);
      try {
        const url = (args[0] && args[0].url) || String(args[0]);
        const ct = res.headers.get('content-type') || '';
        if (IS_YT) {
          if (url.includes('/api/timedtext')) res.clone().text().then(t => onTimedText(url, t)).catch(() => {});
          return res;
        }
        if (SUB_URL.test(url) || SUB_TYPE.test(ct)) res.clone().text().then(t => ingest(t, 'fetch ' + url)).catch(() => {});
        else if (/json|text\/plain|javascript|mpegurl|text\/html/i.test(ct) || !ct) {
          const len = +res.headers.get('content-length') || 0;
          if (len < 3e6) res.clone().text().then(t => { harvestLinks(t, 'fetch'); if (/subtit|caption|\.vtt|\.ass|\.srt/i.test(t)) note(debug.texts, { url: String(url).slice(0, 200), sample: t.slice(0, 600) }, 10); }).catch(() => {});
        }
      } catch {}
      return res;
    };
  }

  const XO = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__jpdsUrl = String(url);
    this.addEventListener('load', () => {
      try {
        if (this.responseType && this.responseType !== 'text') return;
        const body = this.responseText;
        if (IS_YT) { if (this.__jpdsUrl.includes('/api/timedtext')) onTimedText(this.__jpdsUrl, body); return; }
        if (SUB_URL.test(this.__jpdsUrl) || looksLikeSub(body.slice(0, 300))) ingest(body, 'xhr ' + this.__jpdsUrl);
        else { harvestLinks(body, 'xhr'); if (/subtit|caption|\.vtt|\.ass|\.srt/i.test(body)) note(debug.texts, { url: this.__jpdsUrl.slice(0, 200), sample: body.slice(0, 600) }, 10); }
      } catch {}
    });
    return XO.call(this, method, url, ...rest);
  };

  // Subtitle renderers like JASSUB load the file inside a Web Worker, which the
  // hooks above can't see. Peek at what the page sends to workers instead.
  const URLKEY = ['file', 'url', 'src', 'href', 'link', 'path', 'uri'];
  function scan(v, depth, key) {
    if (depth > 8 || v == null) return;
    if (typeof v === 'string') {
      if (v.length > 200 && looksLikeSub(v.slice(0, 300))) ingest(v, 'passed content');
      else if (v.length < 2000 && SUB_URL.test(v)) fetchSub(v, 'listed url');
      else if (v.length >= 2000) harvestLinks(v, 'object');
      return;
    }
    if (typeof v !== 'object' || ArrayBuffer.isView(v) || v instanceof ArrayBuffer) return;
    // Looks like a subtitle track: a link plus a language/label, or sitting under a subtitles/tracks/captions key.
    if (!Array.isArray(v)) {
      const u = URLKEY.map(k => v[k]).find(x => typeof x === 'string' && x.length < 2000);
      const trackish = /sub|caption|track|cc/i.test(key || '') || ['lang', 'language', 'srclang', 'label', 'kind'].some(k => typeof v[k] === 'string');
      const tag = [v.label, v.lang, v.language, v.srclang, v.name, v.title].filter(x => typeof x === 'string').join(' ');
      const wanted = !tag || /\b(ja|jp|jpn|japanese|en|eng|english)\b|日本|英/i.test(tag);
      if (u && trackish && wanted && !/\.(m3u8|mp4|mpd|ts|jpg|png|webp)(\?|$)/i.test(u) && autoFetched < 40) {
        autoFetched++;
        fetchSub(u, 'track object' + (tag ? ' (' + tag.slice(0, 40) + ')' : ''));
      }
    }
    for (const k in v) { try { scan(v[k], depth + 1, Array.isArray(v) ? key : k); } catch {} }
  }
  // The page around a player often hands it its setup (video + subtitle list) by message.
  window.addEventListener('message', e => {
    try {
      const d = e.data;
      if (!d || (d.jpdsPointer || d.jpdsPage) || IS_YT) return;
      if (typeof d === 'string') { harvestLinks(d, 'message'); note(debug.messages, d.slice(0, 400), 15); }
      else scan(d, 0);
      note(debug.messages, summarize(d), 15);
    } catch {}
  }, true);
  const OW = window.Worker;
  if (OW) {
    const Wrapped = function (url, opts) {
      const w = new OW(url, opts);
      const pm = w.postMessage;
      w.postMessage = function (msg, ...rest) { try { scan(msg, 0); } catch {} return pm.call(this, msg, ...rest); };
      return w;
    };
    Wrapped.prototype = OW.prototype;
    window.Worker = Wrapped;
  }

  // ---------- find the video, also check native <track>s ----------
  function findVideos(root, out = []) {
    for (const el of root.querySelectorAll('*')) {
      if (el.tagName === 'VIDEO') out.push(el);
      if (el.shadowRoot) findVideos(el.shadowRoot, out);
    }
    return out;
  }
  let video = null;
  setInterval(() => {
    const vids = findVideos(document);
    if (!vids.length) return;
    video = vids.sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0];
    for (const v of vids) {
      v.querySelectorAll('track[src]').forEach(t => fetchSub(t.src, 'track'));
      for (const tt of v.textTracks || []) {
        const k = 'tt:' + tt.label + ':' + tt.language + ':' + (tt.cues ? tt.cues.length : 0);
        if (tt.cues && tt.cues.length > 5 && !seen.has(k)) {
          seen.add(k);
          ingestCues([...tt.cues].map(c => ({ start: c.startTime, end: c.endTime, text: c.text || '' })), 'textTrack ' + tt.label);
        }
      }
    }
  }, 1000);

  // Expose a tiny debug handle in the console of the player frame.
  function summarize(v, depth = 0) {
    if (depth > 5) return '…';
    if (v == null || typeof v !== 'object') return typeof v === 'string' ? v.slice(0, 160) : v;
    if (Array.isArray(v)) return v.slice(0, 6).map(x => summarize(x, depth + 1));
    const o = {};
    for (const k of Object.keys(v).slice(0, 25)) { try { o[k] = summarize(v[k], depth + 1); } catch {} }
    return o;
  }
  window.__jpDualSubsDebug = { tracks, ingest, debug };
  window.addEventListener('jpds-debug-request', () => {
    window.dispatchEvent(new CustomEvent('jpds-debug', { detail: JSON.stringify({ frame: location.href.slice(0, 200), ...debug }) }));
  });
  // If the UI script loads after subs were captured, it asks for them again.
  // New episode in the same player: forget subtitles captured before the switch.
  window.addEventListener('jpds-reset', e => {
    const cutoff = +e.detail || Date.now();
    for (const lang of ['ja', 'en']) if (trackAt[lang] < cutoff) { tracks[lang] = null; trackAt[lang] = 0; }
    autoFetched = 0;
    for (const k of [...seen]) if (k.startsWith('url:')) seen.delete(k);
    for (const lang of ['ja', 'en']) if (tracks[lang]) window.dispatchEvent(new CustomEvent('jpds-cues', { detail: JSON.stringify({ lang, cues: tracks[lang] }) }));
  });
  // A subtitle file fetched by the extension itself (e.g. from Jimaku). Replaces the Japanese track.
  window.addEventListener('jpds-inject', e => {
    try {
      const { text, source, replace } = JSON.parse(e.detail);
      if (replace) { tracks.ja = null; trackAt.ja = 0; }
      ingest(text, source || 'injected');
    } catch {}
  });
  window.addEventListener('jpds-ready', () => {
    for (const lang of ['ja', 'en']) if (tracks[lang]) window.dispatchEvent(new CustomEvent('jpds-cues', { detail: JSON.stringify({ lang, cues: tracks[lang] }) }));
  });
})();
