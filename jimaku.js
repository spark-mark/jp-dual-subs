// Jimaku (jimaku.cc) client, run in the background script so it isn't blocked by the
// video site. The API key is stored only in this browser (chrome.storage.local, "jimakuKey").
// API: https://jimaku.cc/api — key in the Authorization header,
//   GET entries/search?query=…&anime=true   → [{id, name, english_name, japanese_name, anilist_id}]
//   GET entries/{id}/files?episode=N         → [{name, url, size}]
(function (root) {
  const BASE = 'https://jimaku.cc/api/';
  const SUB_EXT = /\.(srt|ass|ssa|vtt)$/i;

  async function key() {
    const { jimakuKey } = await chrome.storage.local.get('jimakuKey');
    if (!jimakuKey) throw new Error('No Jimaku key yet — add one in the 字 panel');
    return jimakuKey.trim();
  }
  async function api(path) {
    const r = await fetch(BASE + path, { headers: { Authorization: await key(), 'X-Client-ID': 'jp-dual-subs' } });
    const text = await r.text();
    let body; try { body = JSON.parse(text); } catch { body = null; }
    if (!r.ok) throw new Error((body && (body.error || body.message)) || `Jimaku said ${r.status}`);
    return body;
  }

  // ---- working out the show, season and episode from the page ----
  function cleanTitle(t) {
    return (t || '')
      .replace(/^\s*watch\s+/i, '')
      .replace(/\s+(?:Â·|Â\||â€”|â€“)\s+.*$/, '') // garbled separators from badly encoded pages
      .replace(/\s+[·|\-–—]\s+[^·|\-–—]*$/, '') // " · SiteName"
      .replace(/\b(episode|ep)\.?\s*\d+\b/ig, '')
      .replace(/\((sub|dub|uncensored)\)/ig, '')
      .replace(/['’‘`´]/g, '').replace(/[-–—:]/g, ' ').replace(/\s+/g, ' ').trim();
  }
  function seasonOf(t) {
    const m = (t || '').match(/\bseason\s*(\d+)\b|\b(\d+)(?:st|nd|rd|th)\s+season\b|\bs(\d+)\b|\bpart\s*(\d+)\b|第(\d+)期/i);
    return m ? +(m[1] || m[2] || m[3] || m[4] || m[5]) : 1;
  }
  function stripSeason(t) {
    return t.replace(/\bseason\s*\d+\b|\b\d+(?:st|nd|rd|th)\s+season\b|\bs\d+\b|\bpart\s*\d+\b/ig, '').replace(/\s+/g, ' ').trim();
  }
  function episodeOf(url, title) {
    try {
      const u = new URL(url);
      for (const k of ['ep', 'episode', 'e']) { const v = u.searchParams.get(k); if (v && /^\d+$/.test(v)) return +v; }
      const m = u.pathname.match(/(?:episode|ep)[-_/]?(\d+)/i);
      if (m) return +m[1];
    } catch {}
    const m = (title || '').match(/\b(?:episode|ep)\.?\s*(\d+)\b/i);
    return m ? +m[1] : null;
  }

  // Score how well a Jimaku entry fits the title and season.
  function score(entry, wantTitle, season) {
    const names = [entry.english_name, entry.name, entry.japanese_name].filter(Boolean).map(s => s.toLowerCase());
    const base = stripSeason(wantTitle).toLowerCase();
    let s = 0;
    if (names.some(n => n.includes(base) || base.includes(stripSeason(n)))) s += 5;
    const entrySeason = Math.max(...names.map(seasonOf));
    const hasSeasonMark = names.some(n => seasonOf(n) > 1);
    if (season > 1) s += entrySeason === season ? 10 : (hasSeasonMark ? -5 : -2);
    else s += hasSeasonMark ? -5 : 2;
    if (/movie|ova|special|劇場版/i.test(names.join(' ')) && !/movie|ova|special/i.test(wantTitle)) s -= 4;
    return s;
  }

  async function search(title) {
    const want = cleanTitle(title);
    const season = seasonOf(want);
    const queries = [...new Set([want, stripSeason(want)])].filter(Boolean);
    const seen = new Map();
    for (const q of queries) {
      const res = await api('entries/search?' + new URLSearchParams({ query: q, anime: 'true' }));
      for (const e of res || []) seen.set(e.id, e);
      if (seen.size >= 3) break;
    }
    return [...seen.values()]
      .map(e => ({ e, s: score(e, want, season) }))
      .sort((a, b) => b.s - a.s)
      .slice(0, 8)
      .map(({ e }) => ({ id: e.id, name: e.english_name || e.name, jp: e.japanese_name || '' }));
  }

  async function files(entryId, episode) {
    const q = episode ? '?' + new URLSearchParams({ episode: String(episode) }) : '';
    const list = await api(`entries/${entryId}/files${q}`);
    // Plain subtitle files only (zip/7z archives can't be read here); simplest formats first.
    return (list || []).filter(f => SUB_EXT.test(f.name))
      .sort((a, b) => (/\.srt$/i.test(b.name) - /\.srt$/i.test(a.name)) || (/web|netflix|nf/i.test(b.name) - /web|netflix|nf/i.test(a.name)))
      .map(f => ({ name: f.name, url: f.url }));
  }

  async function download(url) {
    const r = await fetch(url, { headers: { Authorization: await key() } });
    if (!r.ok) throw new Error(`Download failed (${r.status})`);
    return await r.text();
  }

  async function handle(msg) {
    if (msg.type === 'jimaku-find') {
      const episode = episodeOf(msg.url, msg.title);
      const entries = await search(msg.title);
      if (!entries.length) return { ok: false, error: 'Jimaku doesn\'t have this show yet', entries };
      for (const entry of entries.slice(0, 3)) {
        const fl = await files(entry.id, episode);
        if (fl.length) return { ok: true, entries, entry, episode, files: fl, file: fl[0], text: await download(fl[0].url) };
      }
      return { ok: false, error: `Found the show, but no Japanese file for episode ${episode ?? '?'}`, entries, episode };
    }
    if (msg.type === 'jimaku-files') {
      const fl = await files(msg.entryId, msg.episode);
      if (!fl.length) return { ok: false, error: 'No subtitle files for this episode', files: [] };
      return { ok: true, files: fl, file: fl[0], text: await download(fl[0].url) };
    }
    if (msg.type === 'jimaku-download') return { ok: true, text: await download(msg.url) };
    if (msg.type === 'jimaku-test') { await api('entries/search?' + new URLSearchParams({ query: 'test', anime: 'true' })); return { ok: true }; }
    return { ok: false, error: 'unknown request' };
  }

  root.JIMAKU = { handle, cleanTitle, seasonOf, stripSeason, episodeOf, score };
})(typeof self !== 'undefined' ? self : globalThis);
