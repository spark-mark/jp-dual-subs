// JP Dual Subs — UI. Runs in the extension's isolated world in every frame,
// but does nothing until hook.js hands it subtitle lines.
(() => {
  if (window.__jpdsUI) return;
  window.__jpdsUI = true;
  const J = window.JPDS;

  // ---------- settings (shared across sites via chrome.storage) ----------
  const defaults = {
    visible: true, showJa: true, enMode: 'always', furigana: true, romaji: false,
    step: false, top: true, offset: 0, sizeJa: 1, sizeEn: 1, grammar: false, pausedGrammar: false, colors: true, labelMode: 'roles', patterns: true, schema: 4,
    activePatterns: ['r-topic', 'r-pred', 'r-object', 'wa-desu', 'question-ka', 'masu', 'nai', 'mashita'],
    anchorTop: 24, anchorBottom: 78,
  };
  const settings = { ...defaults };
  chrome.storage.local.get('settings').then(r => { Object.assign(settings, r.settings || {});
    if (r.settings && r.settings.size && r.settings.sizeJa == null) settings.sizeJa = settings.sizeEn = r.settings.size;
    if (r.settings && r.settings.labelMode == null && r.settings.labels === false) settings.labelMode = 'off';
    if (!r.settings || r.settings.schema !== 4) {
      // Simplified setup: only what you've learned is coloured; hover shows meanings.
      Object.assign(settings, { schema: 4, labelMode: 'roles', grammar: false, pausedGrammar: false,
        activePatterns: defaults.activePatterns.slice() });
      save();
    }
    applyLayout(); dirty(); refreshPanel(); }).catch(() => {});
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area === 'local' && ch.settings && ch.settings.newValue) {
      Object.assign(settings, ch.settings.newValue); applyLayout(); dirty(); refreshPanel();
    }
  });
  const save = () => chrome.storage.local.set({ settings: { ...settings } }).catch(() => {});

  const tracks = { ja: null, en: null };
  let jaShift = 0; // automatic: how far the Japanese file is off from the English one (seconds)

  // Line up the Japanese track with the English one by finding the time shift
  // where the most line start times match up.
  function autoSync() {
    const ja = tracks.ja, en = tracks.en;
    if (!ja || !en || ja.length < 10 || en.length < 10) return;
    const enStarts = en.map(c => c.start);
    const score = (shift, tol) => {
      let n = 0, j = 0;
      for (const c of ja) {
        const t = c.start - shift;
        while (j < enStarts.length - 1 && enStarts[j + 1] <= t) j++;
        if (Math.abs(enStarts[j] - t) <= tol || (enStarts[j + 1] !== undefined && Math.abs(enStarts[j + 1] - t) <= tol)) n++;
      }
      return n;
    };
    let best = 0, bestScore = score(0, 0.3);
    const zeroScore = bestScore;
    for (let sft = -20; sft <= 20; sft += 0.1) { const sc = score(sft, 0.3); if (sc > bestScore) { bestScore = sc; best = sft; } }
    // Refine: median of the exact differences between matched lines.
    const diffs = [];
    let j = 0;
    for (const c of ja) {
      const t = c.start - best;
      while (j < enStarts.length - 1 && enStarts[j + 1] <= t) j++;
      const cand = [enStarts[j], enStarts[j + 1]].filter(x => x !== undefined);
      const near = cand.reduce((p, x) => Math.abs(x - t) < Math.abs(p - t) ? x : p, cand[0]);
      if (Math.abs(near - t) <= 0.35) diffs.push(c.start - near);
    }
    if (diffs.length) { diffs.sort((x, y) => x - y); best = diffs[Math.floor(diffs.length / 2)]; }
    best = Math.round(best * 100) / 100;
    if (Math.abs(best) < 0.1 || bestScore < Math.max(8, ja.length * 0.2) || bestScore < zeroScore * 1.3) {
      console.log('[JP Dual Subs] auto-sync: no clear shift (best', best, 'score', bestScore, 'vs', zeroScore, ')');
      return;
    }
    jaShift = best;
    refreshPanel();
    console.log('[JP Dual Subs] auto-sync: Japanese shifted by', best, 's (', bestScore, 'of', ja.length, 'lines matched)');
    toast(`Synced Japanese to English (${best > 0 ? '+' : ''}${best.toFixed(2)} s) · fine-tune in the 字 panel`);
  }

  // ---------- tokenizer (loaded only once Japanese subs show up) ----------
  let tokenizer = null, tokenizerLoading = false, G = null;
  function loadGloss() {
    if (G) return;
    fetch(chrome.runtime.getURL('gloss.json')).then(r => r.json()).then(d => {
      G = d; dirty();
      // Yomitan's conjugation rules for meanings (loaded as a module from the extension).
      return import(chrome.runtime.getURL('lookup.js')).then(m => { J.setLookup(m.createLookup(G)); dirty(); });
    })
      .catch(e => console.warn('[JP Dual Subs] could not load meanings', e));
  }
  const chunkCache = new Map();
  function loadTokenizer() {
    if (tokenizer || tokenizerLoading) return;
    tokenizerLoading = true;
    loadGloss();
    chrome.runtime.sendMessage({ type: 'load-kuromoji' }).then(res => {
      if (!res || !res.ok || !window.kuromoji) throw new Error(res && res.error || 'kuromoji missing');
      window.kuromoji.builder({ dicPath: chrome.runtime.getURL('dict/') }).build((err, tk) => {
        if (err) { console.warn('[JP Dual Subs] word splitter failed', err); toast('Word splitter failed to load — plain text only'); return; }
        tokenizer = tk;
        console.log('[JP Dual Subs] word splitter ready');
        dirty();
      });
    }).catch(e => { console.warn('[JP Dual Subs] could not load word splitter', e); });
  }
  function chunksFor(line) {
    if (!tokenizer) return null;
    let c = chunkCache.get(line);
    if (!c) { c = J.groupTokens(tokenizer.tokenize(line)); chunkCache.set(line, c); }
    return c;
  }

  // ---------- memory: remember Japanese/English pairs between page loads ----------
  // Each captured track is saved under a fingerprint of its lines and linked to the
  // other language from the same episode. When the player later loads either one,
  // the other is restored without switching CC.
  const MAX_SAVED_TRACKS = 40;
  function fingerprint(cues) {
    let h = 2166136261;
    const str = cues.length + '|' + cues.slice(0, 60).map(c => c.start.toFixed(2) + c.text).join('|');
    for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
    return (h >>> 0).toString(36);
  }
  const fp = { ja: null, en: null };
  async function rememberTrack(lang, cues) {
    try {
      const h = fingerprint(cues);
      fp[lang] = h;
      const other = lang === 'ja' ? 'en' : 'ja';
      const { trackIndex = [] } = await chrome.storage.local.get('trackIndex');
      const rec = (await chrome.storage.local.get('trk:' + h))['trk:' + h] || { lang, cues };
      if (fp[other]) rec.partner = fp[other];
      const writes = { ['trk:' + h]: rec };
      if (fp[other]) {
        const o = (await chrome.storage.local.get('trk:' + fp[other]))['trk:' + fp[other]];
        if (o) { o.partner = h; writes['trk:' + fp[other]] = o; }
      }
      const idx = [h, ...trackIndex.filter(x => x !== h)];
      const drop = idx.splice(MAX_SAVED_TRACKS);
      writes.trackIndex = idx;
      await chrome.storage.local.set(writes);
      if (drop.length) await chrome.storage.local.remove(drop.map(x => 'trk:' + x));
      // Restore the other language if we've seen this episode before.
      if (!tracks[other] && rec.partner) {
        const p = (await chrome.storage.local.get('trk:' + rec.partner))['trk:' + rec.partner];
        if (p && p.lang === other && !tracks[other]) {
          tracks[other] = p.cues;
          fp[other] = rec.partner;
          if (other === 'ja') loadTokenizer();
          jaShift = 0; autoSync(); dirty();
          toast(`Restored ${other === 'ja' ? '日本語' : 'English'} subtitles from last time` +
            (jaShift ? ` · Japanese synced ${jaShift > 0 ? '+' : ''}${jaShift.toFixed(2)} s` : ''));
        }
      }
    } catch (err) { console.warn('[JP Dual Subs] could not save subtitles', err); }
  }

  window.addEventListener('jpds-cues', e => {
    try {
      const { lang, cues } = JSON.parse(e.detail);
      const fresh = !tracks[lang];
      tracks[lang] = cues;
      ensureUI();
      if (lang === 'ja') loadTokenizer();
      if (fresh) {
        const other = lang === 'ja' ? 'en' : 'ja';
        toast((lang === 'ja' ? '日本語' : 'English') + ` subtitles loaded (${cues.length} lines)` +
          (tracks[other] ? ' · move the mouse and click 字 for controls' : ` — switch the player's CC to ${other === 'ja' ? 'Japanese' : 'English'} once to load that too`));
      }
      if (fresh && tracks.ja && tracks.en) { jaShift = 0; autoSync(); }
      if (fresh) rememberTrack(lang, cues);
      updateNativeCaptions();
      maybeJimaku();
      dirty();
    } catch (err) { console.warn('[JP Dual Subs]', err); }
  });

  // ---------- video ----------
  let video = null;
  function findVideos(root, out = []) {
    for (const el of root.querySelectorAll('*')) {
      if (el.tagName === 'VIDEO') out.push(el);
      if (el.shadowRoot) findVideos(el.shadowRoot, out);
    }
    return out;
  }
  function refreshVideo() {
    const vids = findVideos(document);
    const best = vids.sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0] || null;
    if (best && best !== video) {
      video = best;
      video.addEventListener('seeking', () => { lastPaused = -1; held = -1; dirty(); });
    }
  }

  // ---------- overlay ----------
  let box, jaEl, roEl, ptEl, grEl, enEl, lineWords = [], hoverChip = null, hintEl, toastEl, css, hoverChunk = null, hoverEl = null, tipEl, lastForward = 0;

  function hitTest(x, y) {
    if (!jaEl) return;
    const root = jaEl.getRootNode();
    const els = (root.elementsFromPoint ? root : document).elementsFromPoint(x, y);
    const chip = els.find(el => el.classList && el.classList.contains('jpds-chip')) || null;
    if (chip !== hoverChip) {
      if (hoverChip) hoverChip.classList.remove('jpds-hov');
      hoverChip = chip;
      if (chip) chip.classList.add('jpds-hov');
      highlightPattern(chip ? chip.__hits : null);
    }
    const w = els.find(el => el.classList && el.classList.contains('jpds-w') && jaEl.contains(el)) || null;
    if (w === hoverEl) return;
    if (hoverEl) hoverEl.classList.remove('jpds-hov');
    hoverEl = w;
    if (w) w.classList.add('jpds-hov');
    hoverChunk = w ? w.__chunk : null;
    swapLabel(w);
    renderTip();
  }
  function ensureUI() {
    if (box) return;
    css = document.createElement('style');
    css.textContent = `
      #jpds-box{position:fixed;left:0;right:0;height:0;z-index:2147483647;
        text-align:center;pointer-events:none;font-family:"Hiragino Sans","Noto Sans JP","Yu Gothic",sans-serif}
      /* Both languages hang off one fixed line: Japanese grows upward, English downward,
         so a line count change in one never moves the other. */
      #jpds-box .jpds-stack{position:absolute;left:50%;transform:translateX(-50%);width:max-content;max-width:calc(var(--jpds-w,100vw) * .94)}
      #jpds-box .jpds-stack-ja{bottom:2px}
      #jpds-box .jpds-stack-en{top:2px}
      #jpds-box .jpds-stack-ja .jpds-line:last-child,#jpds-box .jpds-stack-ja .jpds-line:has(+ .jpds-line:empty){margin-bottom:0}
      #jpds-box .jpds-stack-en .jpds-en{margin-top:0}
      #jpds-box .jpds-line{display:block;width:fit-content;margin:4px auto;padding:2px 12px;border-radius:6px;
        background:rgba(0,0,0,.66);white-space:pre-line;pointer-events:auto;user-select:text;cursor:text;
        text-shadow:0 0 3px #000,0 0 3px #000;line-height:1.5}
      #jpds-box .jpds-line:empty{display:none}
      #jpds-box .jpds-ja{color:#fff;font-weight:600}
      #jpds-box .jpds-ro{color:#c9e7ff;font-family:system-ui,sans-serif;font-weight:500}
      #jpds-box .jpds-en{color:#ffd479;font-family:system-ui,sans-serif}
      #jpds-box .jpds-gr{white-space:normal;padding:6px 12px;font-family:"Hiragino Sans","Noto Sans JP",system-ui,sans-serif;text-shadow:none}
      #jpds-box .jpds-gr-row{display:flex;flex-wrap:wrap;align-items:baseline;justify-content:center;gap:.15em .45em;margin:2px 0}
      #jpds-box .jpds-gr-head{color:#fff;font-weight:700}
      #jpds-box .jpds-gr-op{color:rgba(255,255,255,.4)}
      #jpds-box .jpds-gr-part{display:inline-flex;align-items:baseline;gap:.3em}
      #jpds-box .jpds-gr-word{color:#b9f5c6;font-weight:600}
      #jpds-box .jpds-gr-note{color:rgba(255,255,255,.62);font:500 .82em system-ui,-apple-system,sans-serif}
      #jpds-box .jpds-gr-sum{color:#ffd479;font:600 .85em system-ui,-apple-system,sans-serif;margin-left:.3em}
      #jpds-box .jpds-w{display:inline-block;margin:0 .16em;padding:0 .06em;border-radius:4px;border-bottom:2px solid rgba(255,255,255,.28)}
      #jpds-box .jpds-w:hover,#jpds-box .jpds-w.jpds-hov{background:rgba(255,255,255,.18)}
      #jpds-box .jpds-w.jpds-particle{color:#8fd3ff;border-bottom-color:rgba(143,211,255,.35)}
      #jpds-box .jpds-w.jpds-symbol{border-bottom:none;margin:0}
      /* Sentence-structure colours (each phrase coloured by its job) */
      /* Inline boxes only (no flex/block): Yomitan treats those as line breaks and would stop mid-word. */
      #jpds-box .jpds-ph{display:inline-block;vertical-align:bottom;position:relative;text-align:center}
      #jpds-box.jpds-labels .jpds-ph{padding-bottom:max(14px,.4em)}
      #jpds-box .jpds-ph-words{white-space:nowrap}
      #jpds-box .jpds-ph + .jpds-ph .jpds-w.jpds-split{margin-left:0}
      #jpds-box .jpds-w.jpds-split{margin-right:.02em;margin-left:.02em}
      #jpds-box .jpds-ph-label.jpds-ph-label-hov{opacity:1;color:#fff;font-weight:600;background:rgba(14,14,18,.94);padding:0 7px;border-radius:5px;z-index:2}
      /* Labels float in a reserved slot under the phrase, so a long meaning never moves the words. */
      #jpds-box .jpds-ph-label{position:absolute;left:50%;bottom:0;transform:translateX(-50%);white-space:nowrap;display:block;user-select:none;color:inherit;
        font:600 max(10px,.3em)/1.3 system-ui,-apple-system,sans-serif;letter-spacing:.02em;opacity:.9;text-shadow:none;pointer-events:none}
      #jpds-box .jpds-ph .jpds-w.jpds-particle{color:inherit;border-bottom-color:currentColor;opacity:.85}
      #jpds-box .jpds-ph .jpds-w{border-bottom-color:currentColor}
      /* Your notes' frame: red topic, green core word, blue ending; then one new colour per particle learned. */
      #jpds-box .jpds-r-topic{color:#ff8a80} #jpds-box .jpds-r-core{color:#8be08f} #jpds-box .jpds-r-ending{color:#6ec1ff}
      #jpds-box .jpds-r-object{color:#ffb74d} #jpds-box .jpds-r-subject{color:#f7a1c4}
      #jpds-box .jpds-r-target{color:#d39ef0} #jpds-box .jpds-r-place{color:#4dd9e8}
      #jpds-box .jpds-r-with{color:#b8a6f5} #jpds-box .jpds-r-from{color:#d7b98e} #jpds-box .jpds-r-when{color:#fff176}
      #jpds-box .jpds-r-other{color:#fff}
      #jpds-box .jpds-r-other .jpds-w{border-bottom-color:rgba(255,255,255,.28)}
      /* Pattern chips: a fixed-height row so chips coming and going never move the subtitles */
      #jpds-box .jpds-pt{display:flex;justify-content:center;gap:6px;margin:4px auto 0;overflow:hidden;
        font:500 12px/22px system-ui,-apple-system,sans-serif}
      #jpds-box .jpds-pt.jpds-off,#jpds-box .jpds-pt:empty{display:none}
      #jpds-box .jpds-chip{pointer-events:auto;padding:0 10px;border-radius:11px;background:rgba(20,20,26,.82);
        border:1px solid rgba(255,214,121,.45);color:#ffe3a3;white-space:nowrap;cursor:default;text-shadow:none}
      #jpds-box .jpds-chip b{font:600 13px "Hiragino Sans","Noto Sans JP",sans-serif;color:#fff;margin-right:6px}
      #jpds-box .jpds-chip.jpds-hov{background:rgba(255,214,121,.22);border-color:#ffd479}
      #jpds-box .jpds-w.jpds-pat-hl{background:rgba(255,214,121,.28);box-shadow:0 0 0 2px rgba(255,214,121,.65);border-radius:5px}
      #jpds-box .jpds-cell{display:inline-block;position:relative;vertical-align:bottom;margin:0 .1em;padding-bottom:max(15px,.42em);text-align:center}
      #jpds-box .jpds-cell .jpds-w{margin:0}
      #jpds-box .jpds-gloss{position:absolute;left:50%;bottom:0;transform:translateX(-50%);display:block;
        font:500 max(11px,.34em)/1.25 system-ui,-apple-system,sans-serif;color:rgba(255,255,255,.82);
        text-shadow:none;white-space:nowrap;text-align:center;user-select:none;pointer-events:none}
      #jpds-box .jpds-ph .jpds-gloss{color:currentColor;opacity:.85}
      #jpds-box .jpds-gloss-p{font-style:italic;opacity:.7}
      #jpds-box rt{font-size:.5em;font-weight:500;color:#ffe9a8;user-select:none}
      #jpds-box .jpds-hint{color:#bbb;font:12px system-ui,sans-serif;background:rgba(0,0,0,.5);padding:2px 10px;border-radius:6px;
        width:fit-content;margin:2px auto}
      #jpds-box .jpds-hint:empty{display:none}
      #jpds-tip{position:fixed;z-index:2147483647;pointer-events:none;display:none;width:max-content;max-width:min(640px,92vw);padding:8px 12px;border-radius:10px;
        background:rgba(16,16,20,.94);border:1px solid rgba(255,255,255,.12);box-shadow:0 8px 24px rgba(0,0,0,.45);
        font:500 15px/1.4 "Hiragino Sans","Noto Sans JP",system-ui,sans-serif;color:#eee;transform:translateX(-50%)}
      #jpds-tip.jpds-above{transform:translate(-50%,-100%)}
      #jpds-tip .jpds-gr-row{display:flex;flex-wrap:wrap;align-items:baseline;gap:.15em .45em}
      #jpds-tip .jpds-gr-head{color:#fff;font-weight:700}
      #jpds-tip .jpds-gr-op{color:rgba(255,255,255,.4)}
      #jpds-tip .jpds-gr-part{display:inline-flex;align-items:baseline;gap:.3em}
      #jpds-tip .jpds-gr-word{color:#b9f5c6;font-weight:600}
      #jpds-tip .jpds-gr-note{color:rgba(255,255,255,.65);font:500 .85em system-ui,-apple-system,sans-serif}
      #jpds-tip .jpds-gr-sum{color:#ffd479;font:600 .88em system-ui,-apple-system,sans-serif;margin-left:.3em}
      #jpds-toast{position:fixed;right:12px;top:12px;z-index:2147483647;background:rgba(20,20,20,.92);color:#fff;
        font:13px/1.45 system-ui,sans-serif;padding:8px 12px;border-radius:8px;max-width:360px;pointer-events:none;
        transition:opacity .3s;opacity:0;white-space:pre-line}`;
    box = document.createElement('div'); box.id = 'jpds-box';
    jaEl = document.createElement('div'); jaEl.className = 'jpds-line jpds-ja'; jaEl.lang = 'ja';
    roEl = document.createElement('div'); roEl.className = 'jpds-line jpds-ro';
    grEl = document.createElement('div'); grEl.className = 'jpds-line jpds-gr';
    ptEl = document.createElement('div'); ptEl.className = 'jpds-pt';
    enEl = document.createElement('div'); enEl.className = 'jpds-line jpds-en'; enEl.lang = 'en';
    hintEl = document.createElement('div'); hintEl.className = 'jpds-hint';
    const jaStack = document.createElement('div'); jaStack.className = 'jpds-stack jpds-stack-ja';
    const enStack = document.createElement('div'); enStack.className = 'jpds-stack jpds-stack-en';
    jaStack.append(jaEl, roEl);
    enStack.append(enEl, ptEl, grEl, hintEl);
    box.append(jaStack, enStack);
    // Plain hover over a word shows its breakdown (Shift + hover is still Yomitan).
    // The player can lay invisible layers over everything, so instead of relying on
    // hover events we check what's under the pointer ourselves.
    let pending = null;
    const queue = (x, y) => {
      if (pending) return;
      pending = requestAnimationFrame(() => { pending = null; hitTest(x, y); });
    };
    window.addEventListener('pointermove', e => queue(e.clientX, e.clientY), true);
    window.addEventListener('mousemove', e => queue(e.clientX, e.clientY), true);
    // Mouse position forwarded by the page around the player (see bottom of file).
    window.addEventListener('message', e => {
      const d = e.data;
      if (d && d.jpdsPointer) { lastForward = Date.now(); queue(d.jpdsPointer[0], d.jpdsPointer[1]); }
    });
    toastEl = document.createElement('div'); toastEl.id = 'jpds-toast';
    tipEl = document.createElement('div'); tipEl.id = 'jpds-tip';
    buildPanel();
    mount();
    document.addEventListener('fullscreenchange', mount);
    document.addEventListener('webkitfullscreenchange', mount);
    applyLayout();
    setInterval(refreshVideo, 1000);
    refreshVideo();
    requestAnimationFrame(tick);
  }

  function fullscreenHost() {
    let el = document.fullscreenElement || document.webkitFullscreenElement;
    while (el && el.shadowRoot && el.shadowRoot.fullscreenElement) el = el.shadowRoot.fullscreenElement;
    if (!el) return null;
    return el.tagName === 'VIDEO' ? el.parentElement : el;
  }
  function mount() {
    const parent = fullscreenHost() || document.body || document.documentElement;
    if (!parent || !box) return;
    if (!css.isConnected) (document.head || document.documentElement).appendChild(css);
    parent.appendChild(box);
    parent.appendChild(toastEl);
    parent.appendChild(tipEl);
    if (panel) parent.appendChild(panel);
    const root = parent.getRootNode();
    if (root instanceof ShadowRoot && !root.querySelector('#jpds-css-copy')) {
      const c2 = css.cloneNode(true); c2.id = 'jpds-css-copy'; root.appendChild(c2);
    }
  }

  const IS_YT = /(^|\.)youtube\.com$/.test(location.hostname);
  let ytCss = null;
  function updateNativeCaptions() {
    if (!IS_YT) return;
    if (!ytCss) { ytCss = document.createElement('style'); ytCss.id = 'jpds-yt'; (document.head || document.documentElement).appendChild(ytCss); }
    ytCss.textContent = settings.visible && (tracks.ja || tracks.en) ? '.ytp-caption-window-container{display:none !important}' : '';
  }
  function applyLayout() {
    updateNativeCaptions();
    if (!box) return;
    box.style.display = settings.visible ? '' : 'none';
    box.classList.toggle('jpds-labels', settings.labelMode === 'roles' && settings.colors);
    lastRect = ''; // re-place against the video on the next frame
    jaEl.style.fontSize = `calc(clamp(18px, 3vw, 40px) * ${settings.sizeJa})`;
    roEl.style.fontSize = `calc(clamp(13px, 1.8vw, 24px) * ${settings.sizeJa})`;
    grEl.style.fontSize = `calc(clamp(12px, 1.5vw, 20px) * ${settings.sizeJa})`;
    enEl.style.fontSize = `calc(clamp(14px, 2vw, 28px) * ${settings.sizeEn})`;
  }

  // ---------- rendering ----------
  // The green core word: say which kind it is.
  function coreLabel(c) {
    const p = c.pieces[0];
    if (c.kind === 'noun' || p.pos === '名詞') return 'thing';
    if (p.pos === '形容詞') return 'adjective';
    return 'verb';
  }
  function renderJa(text) {
    jaEl.textContent = '';
    lineWords = [];
    if (!text) return;
    const lines = text.split('\n');
    lines.forEach((line, li) => {
      if (li) jaEl.appendChild(document.createElement('br'));
      const chunks = chunksFor(line);
      if (!chunks) { jaEl.appendChild(document.createTextNode(line)); return; }
      const words = []; lineWords.push({ chunks, words });
      const roles = settings.colors ? J.gateRoles(chunks, J.roles(chunks), new Set(settings.activePatterns || [])) : null;
      let phrase = null, phraseRole = null, phraseWords = null;
      const lineEl = jaEl;
      const endingPhrases = [];
      chunks.forEach((c, ci) => {
        const role = roles ? roles[ci] : null;
        // The sentence ending splits into core word (green) + grammar ending (blue).
        const segs = role === 'pred' ? J.splitPred(c, chunks[ci - 1]) : [{ pieces: c.pieces, part: null }];
        words[ci] = [];
        for (const seg of segs) {
          const segRole = !roles ? null : role === 'pred' ? seg.part : role === 'end' ? 'ending' : role;
          let target = lineEl;
          if (roles) {
            // Group neighbouring pieces with the same job into one phrase (with an optional label under it).
            if (!phrase || segRole !== phraseRole || segRole === 'other' || c.kind === 'symbol') {
              phrase = document.createElement('span');
              phrase.className = `jpds-ph jpds-r-${segRole}`;
              phrase.__text = '';
              phraseWords = document.createElement('span'); phraseWords.className = 'jpds-ph-words';
              phrase.appendChild(phraseWords);
              if (settings.labelMode === 'roles') {
                // Always a label row (blank for unlearned words) so hovering can show a meaning there.
                const lab = document.createElement('rt'); lab.className = 'jpds-ph-label';
                lab.textContent = c.kind === 'symbol' || segRole === 'other' ? '\u00a0' : segRole === 'core' ? coreLabel(c) : (J.ROLE_LABEL[segRole] || '\u00a0');
                lab.__orig = lab.textContent;
                phrase.appendChild(lab);
                phrase.__lab = lab;
              }
              if (segRole === 'ending') endingPhrases.push(phrase);
              phraseRole = segRole;
              lineEl.appendChild(phrase);
            }
            target = phraseWords;
            phrase.__text += seg.pieces.map(p => p.surface).join('');
            if (seg.part === 'ending' && segs.length > 1) (phrase.__verbs = phrase.__verbs || []).push(c);
          }
          const w = document.createElement('span');
          w.__chunk = c; w.__chunks = chunks; w.__ci = ci; w.__part = segs.length > 1 ? seg.part : null;
          w.__segText = seg.pieces.map(p => p.surface).join('');
          w.className = 'jpds-w' + (c.kind === 'particle' ? ' jpds-particle' : c.kind === 'symbol' ? ' jpds-symbol' : '') + (segs.length > 1 ? ' jpds-split' : '');
          for (const p of seg.pieces) {
            for (const part of (settings.furigana ? J.furigana(p.surface, p.reading) : [{ text: p.surface }])) {
              if (part.ruby) {
                const r = document.createElement('ruby');
                r.appendChild(document.createTextNode(part.text));
                const rt = document.createElement('rt'); rt.textContent = part.ruby;
                r.appendChild(rt);
                w.appendChild(r);
              } else {
                w.appendChild(document.createTextNode(part.text));
              }
            }
          }
          if (settings.labelMode === 'gloss' && seg === segs[0]) {
            // Meaning under each word: a little column of word + gloss.
            const cell = document.createElement('span'); cell.className = 'jpds-cell';
            const lab = document.createElement('rt'); lab.className = 'jpds-gloss' + (c.kind === 'particle' ? ' jpds-gloss-p' : '');
            lab.textContent = J.glossFor(chunks, ci, G) || '\u00a0';
            cell.append(w, lab);
            target.appendChild(cell);
          } else {
            target.appendChild(w);
          }
          words[ci].push(w);
        }
      });
      // Name each ending by what it does: is / isn't / did / polite / please, plus ? for か.
      for (const ph of endingPhrases) {
        if (!ph.__lab) continue;
        const t = ph.__text, q = /か$/.test(t), body = t.replace(/か$/, '');
        // Verb endings: Yomitan's conjugation steps. です/だ-type endings: the small built-in list.
        const fromYomitan = ph.__verbs ? ph.__verbs.map(c => J.endingSteps(c)).filter(Boolean).join(' · ') : '';
        ph.__lab.textContent = ph.__lab.__orig = (fromYomitan || (body ? J.endingLabel(body) : '')) + (q ? '?' : '') || '\u00a0';
      }
    });
  }
  function romajiFor(text) {
    if (!text || !tokenizer) return '';
    return text.split('\n').map(line => (chunksFor(line) || []).map(J.chunkRomaji).filter(Boolean).join(' ')).join('\n');
  }

  // Shows the hovered word's breakdown; while paused, every verb/adjective in the line.
  let currentJa = '';
  function grammarRow(x) {
    const row = document.createElement('div'); row.className = 'jpds-gr-row';
    const head = document.createElement('span'); head.className = 'jpds-gr-head'; head.textContent = x.surface;
    row.appendChild(head);
    if (x.particle || x.simple) {
      const n = document.createElement('span'); n.className = 'jpds-gr-note'; n.textContent = x.parts[0].t;
      row.appendChild(n);
      return row;
    }
    const eq = document.createElement('span'); eq.className = 'jpds-gr-op'; eq.textContent = '=';
    row.appendChild(eq);
    x.parts.forEach((p, i) => {
      if (i) { const plus = document.createElement('span'); plus.className = 'jpds-gr-op'; plus.textContent = '+'; row.appendChild(plus); }
      const part = document.createElement('span'); part.className = 'jpds-gr-part';
      const t = document.createElement('span'); t.className = 'jpds-gr-word'; t.textContent = p.t; part.appendChild(t);
      if (p.note) { const n = document.createElement('span'); n.className = 'jpds-gr-note'; n.textContent = p.note; part.appendChild(n); }
      row.appendChild(part);
    });
    if (x.sum) { const s2 = document.createElement('span'); s2.className = 'jpds-gr-sum'; s2.textContent = '→ ' + x.sum; row.appendChild(s2); }
    return row;
  }
  function renderTip() {
    if (!tipEl) return;
    const x = settings.grammar && hoverChunk ? J.explainParts(hoverChunk) : null;
    if (!x || !hoverEl) { tipEl.style.display = 'none'; return; }
    tipEl.textContent = '';
    tipEl.appendChild(grammarRow(x));
    const r = hoverEl.getBoundingClientRect();
    tipEl.style.display = 'block';
    tipEl.style.fontSize = `calc(15px * ${Math.max(0.8, settings.sizeJa)})`;
    tipEl.style.left = `${Math.min(Math.max(r.left + r.width / 2, 140), innerWidth - 140)}px`;
    const above = !settings.top;
    tipEl.classList.toggle('jpds-above', above);
    tipEl.style.top = above ? `${r.top - 10}px` : `${r.bottom + 10}px`;
  }

  function renderGrammar() {
    if (!grEl) return;
    grEl.textContent = '';
    if (!settings.grammar || !tokenizer || !currentJa) return;
    const rows = [];
    if (settings.pausedGrammar && video && video.paused) {
      for (const line of currentJa.split('\n')) for (const c of chunksFor(line) || []) {
        if (c.kind !== 'pred') continue;
        const x = J.explainParts(c);
        if (x) rows.push(x);
      }
    }
    for (const x of rows) grEl.appendChild(grammarRow(x));
  }

  // In "jobs" mode, hovering a word swaps its phrase's label for that word's meaning.
  let swapped = null;
  function swapLabel(w) {
    if (swapped) { swapped.textContent = swapped.__orig; swapped.classList.remove('jpds-ph-label-hov'); swapped = null; }
    if (!w || settings.labelMode !== 'roles') return;
    const ph = w.closest('.jpds-ph');
    const lab = ph && ph.querySelector('.jpds-ph-label');
    if (!lab) return;
    let g = J.glossFor(w.__chunks, w.__ci, G);
    // Half of a split verb: 知り → "to know", たい → "want to"
    if (w.__part === 'core') g = J.coreMeaning(w.__chunk) || g.replace(/\s*\(.*\)$/, '');
    else if (w.__part === 'ending') g = J.endingSteps(w.__chunk) || J.endingLabel(w.__segText);
    if (!g) return;
    lab.textContent = g;
    lab.classList.add('jpds-ph-label-hov');
    swapped = lab;
  }

  // ---------- pattern chips + collection ----------
  function highlightPattern(hits) {
    for (const el of jaEl.querySelectorAll('.jpds-pat-hl')) el.classList.remove('jpds-pat-hl');
    if (hits) for (const w of hits) w && w.classList.add('jpds-pat-hl');
  }
  function renderPatterns() {
    if (!ptEl) return;
    ptEl.textContent = ''; hoverChip = null;
    ptEl.classList.toggle('jpds-off', !settings.patterns || !tokenizer || !settings.showJa);
    if (!settings.patterns || !tokenizer) return;
    const active = new Set(settings.activePatterns || []);
    const seen = new Map();
    for (const { chunks, words } of lineWords) {
      for (const m of J.findPatterns(chunks)) {
        if (!active.has(m.id) || J.PATTERN_BY_ID[m.id].kind === 'role') continue;
        const hits = m.idx.flatMap(i => words[i] || []);
        if (seen.has(m.id)) { seen.get(m.id).push(...hits); continue; }
        seen.set(m.id, hits);
      }
    }
    for (const [id, hits] of seen) {
      const p = J.PATTERN_BY_ID[id];
      const chip = document.createElement('span'); chip.className = 'jpds-chip';
      const b = document.createElement('b'); b.textContent = p.name;
      chip.append(b, document.createTextNode(p.meaning));
      chip.__hits = hits;
      ptEl.appendChild(chip);
    }
  }

  // Page title/URL come from the page around the player (sent down by the top frame).
  let pageInfo = { title: '', url: '' };
  window.addEventListener('message', e => {
    if (!e.data || !e.data.jpdsPage) return;
    const prev = pageInfo.url;
    pageInfo = e.data.jpdsPage;
    if (prev && pageInfo.url && prev !== pageInfo.url) resetEpisode();
  });

  // The site switched episodes without reloading the player: drop the old subtitles.
  function resetEpisode() {
    tracks.ja = tracks.en = null;
    fp.ja = fp.en = null;
    jaShift = 0; held = -1; lastPaused = -1;
    clearTimeout(saveTimer);
    clearTimeout(jimakuTimer); jimaku.entries = []; jimaku.files = []; jimaku.entry = jimaku.file = null; jimaku.status = '';
    updateNativeCaptions();
    dirty(); refreshPanel();
    toast('New episode — loading its subtitles…');
    // Keep anything captured in the last couple of seconds (that's already the new episode).
    window.dispatchEvent(new CustomEvent('jpds-reset', { detail: String(Date.now() - 2500) }));
  }

  let saveTimer = null, saveChain = Promise.resolve();
  function scheduleSave(jaText, enText) {
    clearTimeout(saveTimer);
    if (!jaText || !tokenizer) return;
    // Only lines that stay on screen a moment count (skips seeking past them).
    saveTimer = setTimeout(() => { saveChain = saveChain.then(() => savePatterns(jaText, enText)).catch(() => {}); }, 800);
  }
  async function savePatterns(jaText, enText) {
    const found = [];
    for (const line of jaText.split('\n')) {
      const chunks = chunksFor(line);
      if (!chunks) continue;
      const roles = J.roles(chunks);
      for (const m of J.findPatterns(chunks)) found.push({ id: m.id, line, chunks, roles, idx: m.idx });
    }
    if (!found.length) return;
    const { patternLog = {} } = await chrome.storage.local.get('patternLog');
    let changed = false;
    for (const f of found) {
      const rec = patternLog[f.id] || (patternLog[f.id] = { count: 0, examples: [] });
      if (rec.examples.some(x => x.ja === f.line)) continue;
      rec.count++;
      rec.examples.unshift({
        ja: f.line, en: enText || '', parts: f.chunks.map((c, i) => [c.surface, f.roles[i]]), hl: f.idx,
        title: pageInfo.title, url: pageInfo.url, t: video ? Math.round(video.currentTime) : 0, at: Date.now(),
      });
      rec.examples.length = Math.min(rec.examples.length, 60);
      changed = true;
    }
    if (changed) await chrome.storage.local.set({ patternLog });
  }

  // ---------- timing / step mode ----------
  let held = -1, lastPaused = -1, renderKey = '';
  const dirty = () => { renderKey = ''; };

  function cueIndexAt(cues, t) {
    if (!cues) return -1;
    for (let i = 0; i < cues.length; i++) {
      if (cues[i].start > t) break;
      if (t < cues[i].end) return i;
    }
    return -1;
  }
  function lastCueBefore(cues, t) {
    let idx = -1;
    if (cues) for (let i = 0; i < cues.length && cues[i].start <= t; i++) idx = i;
    return idx;
  }
  function textOverlapping(cues, a, b) {
    if (!cues) return '';
    return cues.filter(c => c.start < b && c.end > a).map(c => c.text).join('\n');
  }
  function activeText(cues, t) {
    if (!cues) return '';
    const out = [];
    for (const c of cues) { if (c.start > t) break; if (t < c.end) out.push(c.text); }
    return out.join('\n');
  }

  // Place subtitles, panel and notes over the video itself (on YouTube it doesn't fill the window).
  let lastRect = '';
  function placeOverVideo() {
    let r = { left: 0, top: 0, width: innerWidth, height: innerHeight };
    if (video && !fullscreenHost()) {
      const b = video.getBoundingClientRect();
      if (b.width > 120 && b.height > 80) r = b;
    }
    const key = [r.left, r.top, r.width, r.height, settings.top, settings.anchorTop, settings.anchorBottom].map(x => typeof x === 'number' ? Math.round(x) : x).join(',');
    if (key === lastRect) return;
    lastRect = key;
    const pct = settings.top ? settings.anchorTop : settings.anchorBottom;
    box.style.left = `${r.left}px`; box.style.right = 'auto'; box.style.width = `${r.width}px`;
    box.style.top = `${r.top + r.height * pct / 100}px`;
    box.style.setProperty('--jpds-w', `${r.width}px`);
    if (panel) { panel.style.left = `${r.left + 14}px`; panel.style.top = `${r.top + 14}px`; }
    if (toastEl) { toastEl.style.right = `${Math.max(12, innerWidth - (r.left + r.width) + 12)}px`; toastEl.style.top = `${r.top + 12}px`; }
  }

  function tick() {
    requestAnimationFrame(tick);
    if (box) placeOverVideo();
    if (!video || !settings.visible) return;
    const sh = jaShift + settings.offset;
    const t = video.currentTime + sh;
    const tEn = video.currentTime;
    const ja = tracks.ja;
    const ci = cueIndexAt(ja, t);

    if (settings.step && ja && !video.paused && ci >= 0 && ci !== lastPaused && t >= ja[ci].end - 0.15) {
      video.pause();
      held = ci; lastPaused = ci;
    }
    if (!video.paused && held >= 0 && ci !== held) held = -1;

    let jaText, enText;
    const showHeld = video.paused && held >= 0 && ja && ja[held];
    if (showHeld) {
      jaText = ja[held].text;
      enText = textOverlapping(tracks.en, ja[held].start - sh, ja[held].end - sh);
    } else {
      jaText = activeText(ja, t);
      enText = activeText(tracks.en, tEn);
    }
    if (!settings.showJa) jaText = '';
    if (settings.enMode === 'off' || (settings.enMode === 'paused' && !video.paused)) enText = '';
    const roText = settings.romaji && settings.showJa ? romajiFor(jaText) : '';
    const hint = '';

    const key = [jaText, enText, roText, hint, settings.furigana, settings.colors, settings.labelMode, !!G, settings.patterns, (settings.activePatterns || []).join(','), settings.grammar, settings.pausedGrammar, !!tokenizer, video.paused].join('\u0001');
    if (key === renderKey) return;
    renderKey = key;
    if (jaText !== currentJa) { hoverChunk = null; hoverEl = null; swapped = null; renderTip(); }
    currentJa = jaText;
    renderJa(jaText);
    renderPatterns();
    scheduleSave(jaText, enText);
    renderGrammar();
    roEl.textContent = roText;
    enEl.textContent = enText;
    hintEl.textContent = hint;
  }

  function jumpTo(idx) {
    const ja = tracks.ja;
    if (!ja || !video || idx < 0 || idx >= ja.length) return;
    lastPaused = -1; held = -1;
    video.currentTime = Math.max(0, ja[idx].start - jaShift - settings.offset - 0.1);
    video.play().catch(() => {});
  }
  function currentIdx() {
    if (!video) return -1;
    const t = video.currentTime + jaShift + settings.offset;
    if (held >= 0) return held;
    const ci = cueIndexAt(tracks.ja, t);
    return ci >= 0 ? ci : lastCueBefore(tracks.ja, t);
  }

  let toastTimer;
  function toast(msg) {
    if (!toastEl) return;
    toastEl.textContent = msg;
    toastEl.style.opacity = '1';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toastEl.style.opacity = '0'; }, 4000);
  }

  // ---------- actions (shared by the control panel and the keyboard) ----------
  const EN_MODES = { always: 'paused', paused: 'off', off: 'always' };
  const EN_LABEL = { always: 'English: always', paused: 'English: only when paused', off: 'English: off' };
  const onOff = v => (v ? 'on' : 'off');
  const clampSize = v => Math.min(2.5, Math.max(0.5, +v.toFixed(1)));
  const ACTIONS = {
    step: () => { settings.step = !settings.step; lastPaused = -1; toast(settings.step ? 'Step mode on — pauses after each line' : 'Step mode off'); },
    replay: () => jumpTo(currentIdx()),
    back: () => jumpTo(Math.max(0, currentIdx() - 1)),
    next: () => { held = -1; video && video.play().catch(() => {}); },
    furigana: () => { settings.furigana = !settings.furigana; toast('Furigana ' + onOff(settings.furigana)); },
    grammar: () => { settings.grammar = !settings.grammar; toast('Grammar breakdown ' + onOff(settings.grammar)); },
    romaji: () => { settings.romaji = !settings.romaji; toast('Romaji ' + onOff(settings.romaji)); },
    english: () => { settings.enMode = EN_MODES[settings.enMode] || 'always'; toast(EN_LABEL[settings.enMode]); },
    japanese: () => { settings.showJa = !settings.showJa; toast('Japanese ' + onOff(settings.showJa)); },
    visible: () => { settings.visible = !settings.visible; toast('Dual subs ' + onOff(settings.visible)); },
    position: () => { settings.top = !settings.top; toast('Subs at ' + (settings.top ? 'top' : 'bottom')); },
    earlier: () => { settings.offset = +(settings.offset + 0.25).toFixed(2); toast(`Japanese earlier (${settings.offset}s)`); },
    later: () => { settings.offset = +(settings.offset - 0.25).toFixed(2); toast(`Japanese later (${settings.offset}s)`); },
    resetTiming: () => { settings.offset = 0; toast('Manual timing reset'); },
    resync: () => { jaShift = 0; autoSync(); if (!jaShift) toast('Auto-sync: no shift needed'); },
    jaSmaller: () => { settings.sizeJa = clampSize(settings.sizeJa - 0.1); },
    jaBigger: () => { settings.sizeJa = clampSize(settings.sizeJa + 0.1); },
    enSmaller: () => { settings.sizeEn = clampSize(settings.sizeEn - 0.1); },
    enBigger: () => { settings.sizeEn = clampSize(settings.sizeEn + 0.1); },
    smaller: () => { settings.sizeJa = clampSize(settings.sizeJa - 0.1); settings.sizeEn = clampSize(settings.sizeEn - 0.1); toast('Smaller text'); },
    bigger: () => { settings.sizeJa = clampSize(settings.sizeJa + 0.1); settings.sizeEn = clampSize(settings.sizeEn + 0.1); toast('Bigger text'); },
    higher: () => { const k = settings.top ? 'anchorTop' : 'anchorBottom'; settings[k] = Math.max(8, settings[k] - 2); },
    lower: () => { const k = settings.top ? 'anchorTop' : 'anchorBottom'; settings[k] = Math.min(92, settings[k] + 2); },
    pausedGrammar: () => { settings.pausedGrammar = !settings.pausedGrammar; },
    patterns: () => { settings.patterns = !settings.patterns; toast('Pattern chips ' + onOff(settings.patterns)); },
    jimakuFind: () => { jimakuFind(true); },
    copyDebug: () => {
      window.addEventListener('jpds-debug', e => {
        const info = JSON.stringify({ loaded: { ja: !!tracks.ja, en: !!tracks.en }, page: pageInfo, ...JSON.parse(e.detail) }, null, 1);
        copyText(info).then(ok => toast(ok ? 'Debug info copied — paste it to Claude' : 'Couldn\'t copy — select the text in the panel and copy it'))
          .catch(() => {});
        if (panelEls.debugBox) { panelEls.debugBox.value = info; panelEls.debugBox.style.display = 'block'; }
      }, { once: true });
      window.dispatchEvent(new CustomEvent('jpds-debug-request'));
    },
    openCollection: () => { chrome.runtime.sendMessage({ type: 'open-collection' }).catch(() => {}); },
    colors: () => { settings.colors = !settings.colors; toast('Structure colours ' + onOff(settings.colors)); },
    labels: () => {
      settings.labelMode = { gloss: 'roles', roles: 'off', off: 'gloss' }[settings.labelMode] || 'gloss';
      toast({ gloss: 'Under words: meanings', roles: 'Under phrases: their job (topic, object…)', off: 'Labels off' }[settings.labelMode]);
    },
  };
  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch {}
    try {
      const ta = document.createElement('textarea'); ta.value = text; ta.style.cssText = 'position:fixed;opacity:0';
      document.body.appendChild(ta); ta.select(); const ok = document.execCommand('copy'); ta.remove(); return ok;
    } catch { return false; }
  }
  function run(name) {
    if (!ACTIONS[name]) return;
    ACTIONS[name]();
    save(); applyLayout(); dirty(); refreshPanel();
  }

  // Keyboard: Alt / Option + key, with the player focused.
  const KEYMAP = {
    KeyT: 'step', KeyR: 'replay', KeyB: 'back', KeyN: 'next', KeyF: 'furigana', KeyG: 'grammar',
    KeyK: 'romaji', KeyC: 'colors', KeyL: 'labels', KeyE: 'english', KeyJ: 'japanese', KeyS: 'visible', KeyP: 'position',
    BracketLeft: 'earlier', BracketRight: 'later', Digit0: 'resetTiming', KeyY: 'resync',
    Minus: 'smaller', Equal: 'bigger',
  };
  const KEYLABEL = {};
  for (const [code, name] of Object.entries(KEYMAP)) {
    KEYLABEL[name] = '⌥' + (code.startsWith('Key') ? code.slice(3) : code.startsWith('Digit') ? code.slice(5) :
      { BracketLeft: '[', BracketRight: ']', Minus: '-', Equal: '=' }[code]);
  }
  window.addEventListener('keydown', e => {
    if (!e.altKey || !box) return;
    const name = KEYMAP[e.code];
    if (!name) return;
    e.preventDefault(); e.stopPropagation();
    run(name);
  }, true);

  // ---------- control panel ----------
  // A small "字" button in the player's top-left corner. It shows when you move the
  // mouse (like the player's own controls) and opens a panel with every option.
  let panel, panelBtn, panelBody, panelOpen = false, idleTimer, panelEls = {};
  const PANEL_CSS = `
    #jpds-panel{position:fixed;left:14px;top:14px;z-index:2147483647;font:13px/1.25 system-ui,-apple-system,sans-serif;color:#ececf1;
      transition:opacity .25s;opacity:0;pointer-events:none;user-select:none;-webkit-font-smoothing:antialiased}
    #jpds-panel.jpds-show{opacity:1;pointer-events:auto}
    #jpds-panel *{box-sizing:border-box}
    #jpds-panel .jpds-fab{width:36px;height:36px;border-radius:50%;border:1px solid rgba(255,255,255,.16);background:rgba(16,16,20,.78);
      color:#fff;font:600 16px "Hiragino Sans","Noto Sans JP",sans-serif;cursor:pointer;backdrop-filter:blur(10px);
      display:flex;align-items:center;justify-content:center;padding:0}
    #jpds-panel .jpds-fab:hover,#jpds-panel.jpds-open .jpds-fab{background:rgba(44,44,52,.92)}
    #jpds-panel .jpds-body{display:none;margin-top:8px;width:284px;padding:6px 16px 16px;border-radius:14px;background:rgba(16,16,20,.9);
      border:1px solid rgba(255,255,255,.1);backdrop-filter:blur(14px);box-shadow:0 10px 32px rgba(0,0,0,.5)}
    #jpds-panel.jpds-open .jpds-body{display:block}
    #jpds-panel .jpds-body{max-height:calc(100vh - 72px);overflow-y:auto;scrollbar-width:thin}
    #jpds-panel .jpds-sec{color:#9a9aa6;font-size:12px;font-weight:600;margin:20px 0 8px}
    #jpds-panel .jpds-sec:first-child{margin-top:8px}
    #jpds-panel .jpds-body{position:relative}
    #jpds-panel .jpds-info{position:absolute;top:12px;right:14px;width:20px;height:20px;border-radius:50%;border:1px solid rgba(255,255,255,.22);
      color:#a9a9b4;font:600 12px/18px Georgia,serif;text-align:center;cursor:help}
    #jpds-panel .jpds-info:hover{color:#fff;border-color:rgba(255,255,255,.5)}
    #jpds-panel .jpds-info-pop{display:none;position:absolute;top:26px;right:-4px;width:250px;padding:12px 14px;border-radius:10px;
      background:#1d1d23;border:1px solid rgba(255,255,255,.14);box-shadow:0 10px 28px rgba(0,0,0,.5);
      font:400 12px/1.5 system-ui,-apple-system,sans-serif;color:#c9c9d2;text-align:left;cursor:default;z-index:2}
    #jpds-panel .jpds-info:hover .jpds-info-pop,#jpds-panel .jpds-info.jpds-pin .jpds-info-pop{display:block}
    #jpds-panel .jpds-info-pop b{color:#fff;font-weight:600}
    #jpds-panel .jpds-info-pop p{margin:0 0 8px}
    #jpds-panel .jpds-info-pop p:last-child{margin:0}
    #jpds-panel kbd{font:500 11px system-ui,sans-serif;padding:1px 5px;border-radius:4px;background:rgba(255,255,255,.1);border:1px solid rgba(255,255,255,.14);color:#eee}
    #jpds-panel .jpds-grid{display:grid;gap:6px}
    #jpds-panel .jpds-g3{grid-template-columns:repeat(3,1fr)}
    #jpds-panel .jpds-g2{grid-template-columns:1fr 1fr}
    #jpds-panel button{font:inherit;color:inherit;cursor:pointer}
    #jpds-panel .jpds-b{height:32px;padding:0 8px;border-radius:8px;border:1px solid rgba(255,255,255,.09);background:rgba(255,255,255,.05);
      white-space:nowrap;overflow:hidden;text-overflow:ellipsis;transition:background .15s,border-color .15s,color .15s}
    #jpds-panel .jpds-b:hover{background:rgba(255,255,255,.11)}
    #jpds-panel .jpds-b.jpds-on{background:rgba(143,211,255,.16);border-color:rgba(143,211,255,.55);color:#bfe6ff}
    #jpds-panel .jpds-switchrow{display:flex;align-items:center;justify-content:space-between;height:32px;margin-bottom:6px;cursor:pointer}
    #jpds-panel .jpds-switch{width:34px;height:20px;border-radius:10px;background:rgba(255,255,255,.18);position:relative;transition:background .15s;flex:none}
    #jpds-panel .jpds-switch::after{content:"";position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:50%;background:#fff;transition:transform .15s}
    #jpds-panel .jpds-switch.jpds-on{background:#4aa8f0}
    #jpds-panel .jpds-switch.jpds-on::after{transform:translateX(14px)}
    #jpds-panel .jpds-stepper{display:flex;align-items:center;height:32px;border-radius:8px;border:1px solid rgba(255,255,255,.09);background:rgba(255,255,255,.05);overflow:hidden}
    #jpds-panel .jpds-stepper .jpds-sb{width:34px;height:100%;border:0;background:transparent;font-size:16px;line-height:1;flex:none}
    #jpds-panel .jpds-stepper .jpds-sb:hover{background:rgba(255,255,255,.11)}
    #jpds-panel .jpds-stepper .jpds-val{flex:1;text-align:center;font-variant-numeric:tabular-nums;color:#d6d6de}
    #jpds-panel .jpds-label{font-size:12px;color:#a9a9b4}
    #jpds-panel .jpds-line2{display:grid;grid-template-columns:auto 1fr;gap:6px 10px;align-items:center}
    #jpds-panel .jpds-seg{display:grid;grid-template-columns:1fr 1fr;height:32px;border-radius:8px;border:1px solid rgba(255,255,255,.09);background:rgba(255,255,255,.05);padding:2px;gap:2px}
    #jpds-panel .jpds-seg button{border:0;border-radius:6px;background:transparent;color:#a9a9b4;font-size:12px}
    #jpds-panel .jpds-seg button.jpds-on{background:rgba(255,255,255,.14);color:#fff}
    #jpds-panel .jpds-keyrow{display:grid;grid-template-columns:1fr auto;gap:6px}
    #jpds-panel .jpds-input{height:32px;border-radius:8px;border:1px solid rgba(255,255,255,.12);background:rgba(0,0,0,.35);color:#eee;padding:0 10px;font:inherit;min-width:0;user-select:text}
    #jpds-panel .jpds-keydone{display:none;color:#9a9aa6;font-size:12px}
    #jpds-panel .jpds-keydone::before{content:"Key saved ✓ · "}
    #jpds-panel .jpds-link{border:0;background:none;color:#8fd3ff;padding:0;font:inherit;font-size:12px;cursor:pointer;text-decoration:underline}
    #jpds-panel .jpds-jstatus{color:#c9c9d2;font-size:12px;margin:6px 0 0;line-height:1.4}
    #jpds-panel .jpds-jstatus:empty{display:none}
    #jpds-panel .jpds-select{display:none;width:100%;height:30px;margin-top:6px;border-radius:8px;border:1px solid rgba(255,255,255,.12);background:#1d1d23;color:#eee;font:inherit;font-size:12px;padding:0 6px}
    #jpds-panel .jpds-select.jpds-has{display:block}
    #jpds-panel .jpds-debug{display:none;width:100%;height:120px;margin-top:6px;border-radius:8px;border:1px solid rgba(255,255,255,.12);background:rgba(0,0,0,.4);color:#ccc;font:11px/1.35 ui-monospace,monospace;padding:6px;resize:vertical;user-select:text}
    #jpds-panel .jpds-tip{color:#7d7d89;font-size:11px;margin-top:12px;line-height:1.45}
    #jpds-panel .jpds-tip b{color:#a9a9b4;font-weight:600}`;

  function buildPanel() {
    if (panel) return;
    css.textContent += PANEL_CSS; // ride along with the main stylesheet (also copied into fullscreen shadow roots)
    panel = document.createElement('div'); panel.id = 'jpds-panel';
    panelBtn = document.createElement('button'); panelBtn.className = 'jpds-fab'; panelBtn.textContent = '字';
    panelBtn.title = 'JP Dual Subs';
    panelBtn.addEventListener('click', () => { panelOpen = !panelOpen; panel.classList.toggle('jpds-open', panelOpen); showPanel(); });
    panelBody = document.createElement('div'); panelBody.className = 'jpds-body';
    panel.append(panelBtn, panelBody);

    const el = (tag, cls, parent, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; (parent || panelBody).appendChild(e); return e; };
    const tipFor = (name, tip) => (tip || '') + (KEYLABEL[name] ? `  (${KEYLABEL[name]})` : '');
    const btn = (parent, label, name, tip, cls = 'jpds-b') => {
      const b = el('button', cls, parent, label); b.title = tipFor(name, tip);
      b.addEventListener('click', () => run(name)); panelEls[name] = b; return b;
    };
    const stepper = (parent, minus, plus, valKey, tipMinus, tipPlus, minusLabel = '−', plusLabel = '+') => {
      const st = el('div', 'jpds-stepper', parent);
      btn(st, minusLabel, minus, tipMinus, 'jpds-sb');
      panelEls[valKey] = el('span', 'jpds-val', st);
      btn(st, plusLabel, plus, tipPlus, 'jpds-sb');
      return st;
    };

    const info = el('div', 'jpds-info', null, 'i');
    const pop = el('div', 'jpds-info-pop', info);
    info.addEventListener('click', () => info.classList.toggle('jpds-pin'));
    pop.innerHTML =
      '<p><b>Hover</b> a word to see what it is and how it\'s built.</p>' +
      '<p><b>Shift + hover</b> a word\'s first character for the Yomitan dictionary.</p>' +
      '<p><b>Step mode</b> pauses after each line. <kbd>⌥R</kbd> replay · <kbd>⌥B</kbd> back · <kbd>⌥N</kbd> next</p>' +
      '<p>Hover any button to see its keyboard shortcut.</p>';
    el('div', 'jpds-sec', null, 'Step by step');
    const sw = el('div', 'jpds-switchrow');
    sw.title = tipFor('step', 'Pause at the end of every line');
    el('span', null, sw, 'Pause after each line');
    panelEls.step = el('span', 'jpds-switch', sw);
    sw.addEventListener('click', () => run('step'));
    let g = el('div', 'jpds-grid jpds-g3');
    btn(g, '⏮ Back', 'back', 'Previous line'); btn(g, '↺ Replay', 'replay', 'Replay this line'); btn(g, 'Next ⏭', 'next', 'Continue');

    el('div', 'jpds-sec', null, 'Show');
    g = el('div', 'jpds-grid jpds-g3');
    btn(g, '日本語', 'japanese', 'Japanese line'); btn(g, 'ふりがな', 'furigana', 'Readings over kanji'); btn(g, 'Romaji', 'romaji', 'Reading in English letters');
    g = el('div', 'jpds-grid jpds-g3'); g.style.marginTop = '6px';
    btn(g, 'Colours', 'colors', 'Colour each phrase by its job in the sentence');
    btn(g, 'Meanings', 'labels', 'Under each word: meanings → phrase jobs → off');
    btn(g, 'Grammar', 'grammar', 'Hover a word for its breakdown');
    g = el('div', 'jpds-grid'); g.style.marginTop = '6px';
    btn(g, 'English', 'english', 'English: always → only when paused → off');

    const sw2 = el('div', 'jpds-switchrow'); sw2.style.marginTop = '8px'; sw2.style.marginBottom = '0';
    sw2.title = 'When paused, list the breakdown of every verb in the line';
    el('span', null, sw2, 'Explain whole line when paused');
    panelEls.pausedGrammar = el('span', 'jpds-switch', sw2);
    sw2.addEventListener('click', () => run('pausedGrammar'));

    el('div', 'jpds-sec', null, 'Patterns');
    g = el('div', 'jpds-grid jpds-g2');
    btn(g, 'Pattern chips', 'patterns', 'Tag lines that use a pattern you\'re learning');
    btn(g, 'My patterns ↗', 'openCollection', 'Open your pattern collection');

    el('div', 'jpds-sec', null, 'Layout');
    g = el('div', 'jpds-line2');
    el('span', 'jpds-label', g, '日本語 size');
    stepper(g, 'jaSmaller', 'jaBigger', 'sizeJaVal', 'Smaller Japanese', 'Bigger Japanese');
    el('span', 'jpds-label', g, 'English size');
    stepper(g, 'enSmaller', 'enBigger', 'sizeEnVal', 'Smaller English', 'Bigger English');
    el('span', 'jpds-label', g, 'Height');
    stepper(g, 'higher', 'lower', 'heightVal', 'Move subtitles up', 'Move subtitles down', '↑', '↓');
    el('span', 'jpds-label', g, 'Position');
    const seg = el('div', 'jpds-seg', g);
    panelEls.posTop = el('button', null, seg, 'Top'); panelEls.posBottom = el('button', null, seg, 'Bottom');
    panelEls.posTop.title = panelEls.posBottom.title = tipFor('position', 'Where the subtitles sit');
    panelEls.posTop.addEventListener('click', () => { if (!settings.top) run('position'); });
    panelEls.posBottom.addEventListener('click', () => { if (settings.top) run('position'); });

    el('div', 'jpds-sec', null, 'Japanese timing');
    g = el('div', 'jpds-line2');
    el('span', 'jpds-label', g, 'Shift');
    stepper(g, 'later', 'earlier', 'timeVal', 'Japanese later', 'Japanese earlier', '◀', '▶');
    g = el('div', 'jpds-grid jpds-g2'); g.style.marginTop = '6px';
    btn(g, 'Auto-sync', 'resync', 'Line Japanese up with English again'); btn(g, 'Reset', 'resetTiming', 'Clear your manual adjustment');

    el('div', 'jpds-sec', null, 'Japanese from Jimaku');
    const jw = el('div', 'jpds-jimaku');
    const keyRow = el('div', 'jpds-keyrow', jw);
    const keyIn = el('input', 'jpds-input', keyRow);
    keyIn.type = 'password'; keyIn.placeholder = 'Paste your Jimaku API key'; keyIn.autocomplete = 'off';
    for (const ev of ['keydown', 'keyup', 'keypress']) keyIn.addEventListener(ev, e => e.stopPropagation(), true);
    const keySave = el('button', 'jpds-b', keyRow, 'Save');
    keySave.addEventListener('click', async () => {
      const v = keyIn.value.trim();
      if (!v) return;
      await chrome.storage.local.set({ jimakuKey: v });
      keyIn.value = '';
      jimakuStatus('Checking key…');
      const r = await chrome.runtime.sendMessage({ type: 'jimaku-test' }).catch(e => ({ ok: false, error: String(e) }));
      jimakuStatus(r.ok ? 'Key saved ✓' : 'Key didn\'t work: ' + r.error);
      refreshPanel();
      if (r.ok && tracks.en && !tracks.ja) jimakuFind(true); // this episode is missing Japanese: look now
    });
    panelEls.keyRow = keyRow;
    panelEls.keyDone = el('div', 'jpds-keydone', jw);
    const forget = el('button', 'jpds-link', panelEls.keyDone, 'change key');
    forget.addEventListener('click', async () => { await chrome.storage.local.remove('jimakuKey'); jimakuStatus('Key removed'); refreshPanel(); });
    panelEls.jStatus = el('div', 'jpds-jstatus', jw);
    panelEls.jEntry = el('select', 'jpds-select', jw);
    panelEls.jEntry.title = 'Show on Jimaku';
    panelEls.jEntry.addEventListener('change', () => jimakuPickEntry(panelEls.jEntry.value));
    panelEls.jFile = el('select', 'jpds-select', jw);
    panelEls.jFile.title = 'Subtitle file';
    panelEls.jFile.addEventListener('change', () => jimakuPickFile(panelEls.jFile.value));
    g = el('div', 'jpds-grid'); g.style.marginTop = '6px';
    btn(g, 'Find on Jimaku', 'jimakuFind', 'Look for Japanese subtitles for this episode on jimaku.cc');

    el('div', 'jpds-sec', null, 'Help');
    g = el('div', 'jpds-grid');
    btn(g, 'Copy debug info', 'copyDebug', 'Copies what the player received, to send to Claude if subtitles don\'t load');
    panelEls.debugBox = el('textarea', 'jpds-debug', g);
    panelEls.debugBox.readOnly = true;


    for (const ev of ['click', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'dblclick'])
      panel.addEventListener(ev, e => e.stopPropagation());
    panel.addEventListener('mouseenter', () => { panel.__hover = true; showPanel(); });
    panel.addEventListener('mouseleave', () => { panel.__hover = false; showPanel(); });
    document.addEventListener('mousemove', showPanel, true);
    refreshPanel();
  }

  function showPanel() {
    if (!panel) return;
    panel.classList.add('jpds-show');
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => { if (!panelOpen && !panel.__hover) panel.classList.remove('jpds-show'); }, 2500);
  }

  function refreshPanel() {
    if (!panel) return;
    const on = (name, v) => panelEls[name] && panelEls[name].classList.toggle('jpds-on', !!v);
    on('step', settings.step); on('furigana', settings.furigana); on('romaji', settings.romaji);
    on('grammar', settings.grammar); on('japanese', settings.showJa); on('english', settings.enMode !== 'off');
    on('posTop', settings.top); on('posBottom', !settings.top);
    panelEls.english.textContent = { always: 'English', paused: 'English · paused', off: 'English' }[settings.enMode];
    panelEls.english.title = EN_LABEL[settings.enMode] + ' — click to change  (⌥E)';
    panelEls.sizeJaVal.textContent = `${Math.round(settings.sizeJa * 100)}%`;
    panelEls.sizeEnVal.textContent = `${Math.round(settings.sizeEn * 100)}%`;
    panelEls.heightVal.textContent = `${settings.top ? settings.anchorTop : settings.anchorBottom}%`;
    chrome.storage.local.get('jimakuKey').then(({ jimakuKey }) => {
      if (!panelEls.keyRow) return;
      panelEls.keyRow.style.display = jimakuKey ? 'none' : '';
      panelEls.keyDone.style.display = jimakuKey ? 'block' : 'none';
    }).catch(() => {});
    if (panelEls.jStatus) {
      panelEls.jStatus.textContent = jimaku.status;
      const fill = (sel, items, val, label) => {
        sel.textContent = '';
        for (const it of items) { const o = document.createElement('option'); o.value = it.v; o.textContent = it.t; sel.appendChild(o); }
        sel.value = val; sel.classList.toggle('jpds-has', items.length > 1);
      };
      fill(panelEls.jEntry, jimaku.entries.map(e => ({ v: String(e.id), t: e.name + (e.jp ? ` (${e.jp})` : '') })), jimaku.entry ? String(jimaku.entry.id) : '');
      fill(panelEls.jFile, jimaku.files.map(f => ({ v: f.url, t: f.name })), jimaku.file ? jimaku.file.url : '');
    }
    on('pausedGrammar', settings.pausedGrammar); on('patterns', settings.patterns); on('colors', settings.colors); on('labels', settings.labelMode !== 'off');
    panelEls.labels.textContent = { gloss: 'Meanings', roles: 'Jobs', off: 'Labels off' }[settings.labelMode] || 'Meanings';
    const total = jaShift + settings.offset;
    panelEls.timeVal.textContent = `${total > 0 ? '+' : total < 0 ? '−' : ''}${Math.abs(total).toFixed(2)} s`;
  }

  // ---------- Jimaku: Japanese subtitles when the site has none ----------
  // When English loads but no Japanese shows up, ask the background script to find this
  // show + episode on jimaku.cc (needs the user's free API key, stored in this browser only).
  const jimaku = { tried: '', busy: false, entries: [], entry: null, files: [], file: null, episode: null, status: '' };
  let jimakuTimer = null;
  function jimakuStatus(s) { jimaku.status = s; refreshPanel(); }
  function injectJa(text, source) {
    window.dispatchEvent(new CustomEvent('jpds-inject', { detail: JSON.stringify({ text, source, replace: true }) }));
  }
  async function jimakuFind(manual) {
    if (IS_YT || jimaku.busy) return;
    const { jimakuKey } = await chrome.storage.local.get('jimakuKey');
    if (!jimakuKey) { if (manual) jimakuStatus('Add your Jimaku key first'); return; }
    const pageKey = pageInfo.url || location.href;
    if (!manual && jimaku.tried === pageKey) return;
    jimaku.tried = pageKey; jimaku.busy = true;
    jimakuStatus('Searching Jimaku…');
    try {
      const r = await chrome.runtime.sendMessage({ type: 'jimaku-find', title: pageInfo.title || document.title, url: pageKey });
      jimaku.entries = r.entries || []; jimaku.entry = r.entry || null; jimaku.episode = r.episode ?? null;
      jimaku.files = r.files || []; jimaku.file = r.file || null;
      if (r.ok) {
        injectJa(r.text, 'jimaku ' + r.file.name);
        jimakuStatus(`Loaded from Jimaku: ${r.entry.name}, ep ${r.episode ?? '?'}`);
        toast('Japanese subtitles loaded from Jimaku — check the 字 panel if it\'s the wrong show');
      } else jimakuStatus(r.error || 'Nothing found on Jimaku');
    } catch (e) { jimakuStatus('Jimaku error: ' + e.message); }
    jimaku.busy = false;
    refreshPanel();
  }
  async function jimakuPickEntry(id) {
    const entry = jimaku.entries.find(e => String(e.id) === String(id));
    if (!entry) return;
    jimaku.entry = entry; jimakuStatus('Loading…');
    const r = await chrome.runtime.sendMessage({ type: 'jimaku-files', entryId: entry.id, episode: jimaku.episode });
    jimaku.files = r.files || []; jimaku.file = r.file || null;
    if (r.ok) { injectJa(r.text, 'jimaku ' + r.file.name); jimakuStatus(`Loaded from Jimaku: ${entry.name}, ep ${jimaku.episode ?? '?'}`); }
    else jimakuStatus(r.error);
  }
  async function jimakuPickFile(url) {
    const f = jimaku.files.find(x => x.url === url);
    if (!f) return;
    jimaku.file = f; jimakuStatus('Loading…');
    const r = await chrome.runtime.sendMessage({ type: 'jimaku-download', url: f.url });
    if (r.ok) { injectJa(r.text, 'jimaku ' + f.name); jimakuStatus(`Loaded: ${f.name}`); } else jimakuStatus(r.error);
  }
  // Wait a few seconds after English arrives; if Japanese still hasn't, look on Jimaku.
  function maybeJimaku() {
    clearTimeout(jimakuTimer);
    if (IS_YT || tracks.ja || !tracks.en) return;
    jimakuTimer = setTimeout(() => { if (!tracks.ja && tracks.en) jimakuFind(false); }, 6000);
  }

  // ---------- page info for the collection ----------
  // Some sites put their player inside a shadow root, so look there for frames too.
  function allFrames(root = document, out = []) {
    for (const el of root.querySelectorAll('*')) {
      if (el.tagName === 'IFRAME') out.push(el);
      if (el.shadowRoot) allFrames(el.shadowRoot, out);
    }
    return out;
  }
  function sendPageInfo(info) {
    for (const f of allFrames()) { try { f.contentWindow.postMessage({ jpdsPage: info }, '*'); } catch {} }
  }
  if (window.top === window) {
    const info = () => ({ title: document.title, url: location.href });
    setInterval(() => sendPageInfo(info()), 3000);
    let lastHref = location.href;
    pageInfo = info();
    setInterval(() => {
      if (location.href === lastHref) { if (document.title !== pageInfo.title) pageInfo = info(); return; }
      lastHref = location.href;
      pageInfo = info();
      sendPageInfo(pageInfo);
      if (box) resetEpisode(); // the player lives in this page (YouTube): new video, new subtitles
    }, 500);
    window.addEventListener('load', () => sendPageInfo(info()));
  } else {
    window.addEventListener('message', e => { if (e.data && e.data.jpdsPage && !box) sendPageInfo(e.data.jpdsPage); });
  }

  // ---------- pointer forwarding ----------
  // Some sites cover the player's iframe with an invisible layer, so the player never
  // gets mouse movement. Every frame passes the pointer position down to any iframe
  // underneath it; the frame that has subtitles uses it to find the hovered word.
  let fwdPending = null, fwdLast = null;
  function forwardPointer(e) {
    fwdLast = [e.clientX, e.clientY];
    if (fwdPending) return;
    fwdPending = requestAnimationFrame(() => {
      fwdPending = null;
      const [x, y] = fwdLast;
      let els;
      try {
        els = document.elementsFromPoint(x, y);
        // Dig into shadow roots (the element under the mouse may be a shadow host)
        for (let guard = 0; guard < 5; guard++) {
          const host = els.find(e => e.shadowRoot);
          if (!host) break;
          const inner = host.shadowRoot.elementsFromPoint(x, y).filter(e => !els.includes(e));
          if (!inner.length) break;
          els = inner.concat(els);
        }
      } catch { return; }
      const top = els[0];
      for (const el of els) {
        if (el.tagName !== 'IFRAME') continue;
        if (el === top) return; // the iframe gets real events already
        const r = el.getBoundingClientRect();
        try { el.contentWindow.postMessage({ jpdsPointer: [x - r.left - el.clientLeft, y - r.top - el.clientTop] }, '*'); } catch {}
        return;
      }
    });
  }
  window.addEventListener('mousemove', forwardPointer, true);
  // Forwarded positions arriving here are passed further down too (nested players).
  window.addEventListener('message', e => {
    const d = e.data;
    if (!d || !d.jpdsPointer || box) return;
    forwardPointer({ clientX: d.jpdsPointer[0], clientY: d.jpdsPointer[1] });
  });

  // Ask hook.js for anything it captured before this script was ready.
  window.dispatchEvent(new CustomEvent('jpds-ready'));
})();
