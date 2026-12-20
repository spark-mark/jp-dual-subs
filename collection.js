// "My patterns" page: every pattern, the real lines it showed up in, and which ones you're learning.
const J = window.JPDS;
let log = {}, settings = {}, selected = null;

const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

function showName(ex) {
  let t = (ex.title || '').replace(/^Watch\s+/i, '').replace(/\s+[·|\-–—]\s+[^·|\-–—]*$/, '').trim();
  let ep = '';
  try { ep = new URL(ex.url).searchParams.get('ep') || ''; } catch {}
  return [t || 'Unknown show', ep && `ep ${ep}`].filter(Boolean).join(' · ');
}
const clock = s => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

function active() { return new Set(settings.activePatterns || []); }

function renderSide() {
  const act = active();
  const learning = document.getElementById('learning'), upnext = document.getElementById('upnext');
  learning.textContent = ''; upnext.textContent = '';
  const sorted = [...J.PATTERNS].sort((a, b) => a.level - b.level);
  for (const p of sorted) {
    const rec = log[p.id] || { count: 0 };
    const li = el('li', 'item' + (p.id === selected ? ' sel' : ''));
    const left = el('div');
    left.append(el('div', 'name', p.name), el('div', 'mean', p.meaning));
    li.append(left, el('span', 'count', act.has(p.id) ? String(rec.count) : `seen ${rec.count}×`));
    li.addEventListener('click', () => { selected = p.id; render(); });
    (act.has(p.id) ? learning : upnext).appendChild(li);
  }
  if (!learning.children.length) learning.appendChild(el('li', 'hint', 'Nothing yet — pick one from Up next.'));
}

function renderDetail() {
  const main = document.getElementById('detail');
  main.textContent = '';
  const p = J.PATTERN_BY_ID[selected];
  if (!p) { main.appendChild(el('div', 'empty', 'Pick a pattern on the left.')); return; }
  const rec = log[p.id] || { count: 0, examples: [] };
  const isOn = active().has(p.id);

  const top = el('div', 'top');
  const head = el('div');
  head.append(el('h2', 'name', p.name), el('div', 'mean', p.meaning));
  const tog = el('div', 'toggle' + (isOn ? ' on' : ''));
  tog.append(el('span', null, isOn ? 'Learning' : 'Start learning'), el('span', 'switch'));
  tog.title = 'Learning patterns get chips under the subtitles';
  tog.addEventListener('click', async () => {
    const set = active();
    if (set.has(p.id)) set.delete(p.id); else set.add(p.id);
    settings.activePatterns = [...set];
    await chrome.storage.local.set({ settings });
  });
  top.append(head, tog);
  main.appendChild(top);
  main.appendChild(el('p', 'about', p.about));

  const f = el('div', 'formula');
  p.formula.forEach(([text, role], i) => {
    if (i) f.appendChild(el('span', 'plus', '+'));
    f.appendChild(el('span', `piece jp r-${role}`, text));
  });
  main.appendChild(f);

  const exh = el('div', 'exhead');
  exh.append(el('h3', null, 'From your shows'), el('span', null, `${rec.count} line${rec.count === 1 ? '' : 's'}`));
  main.appendChild(exh);

  const list = el('div', 'examples');
  if (!rec.examples || !rec.examples.length) {
    list.appendChild(el('div', 'none', 'No lines yet. Keep watching with Japanese subtitles on — lines with this pattern are saved here automatically.'));
  }
  for (const ex of rec.examples || []) {
    const card = el('div', 'ex');
    const ja = el('div', 'ex-ja');
    const hl = new Set(ex.hl || []);
    // Neighbouring highlighted words share one box.
    let box = null;
    (ex.parts || [[ex.ja, 'other']]).forEach(([surface, role], i) => {
      const w = el('span', `w r-${role}`, surface);
      if (hl.has(i)) {
        if (!box) { box = el('span', 'hl'); ja.appendChild(box); }
        box.appendChild(w);
      } else { box = null; ja.appendChild(w); }
    });
    card.appendChild(ja);
    if (ex.en) card.appendChild(el('div', 'ex-en', ex.en.replace(/\n/g, ' ')));
    const meta = el('div', 'ex-meta');
    const label = `${showName(ex)} · ${clock(ex.t || 0)}`;
    if (ex.url) { const a = el('a', null, label); a.href = ex.url; a.target = '_blank'; meta.appendChild(a); }
    else meta.textContent = label;
    card.appendChild(meta);
    list.appendChild(card);
  }
  main.appendChild(list);
}

function render() { renderSide(); renderDetail(); }

async function load() {
  const r = await chrome.storage.local.get(['patternLog', 'settings']);
  log = r.patternLog || {};
  settings = r.settings || {};
  if (!settings.activePatterns) settings.activePatterns = J.PATTERNS.filter(p => p.level === 1).map(p => p.id);
  if (!selected) selected = (settings.activePatterns[0]) || J.PATTERNS[0].id;
  render();
}
chrome.storage.onChanged.addListener((ch, area) => { if (area === 'local' && (ch.patternLog || ch.settings)) load(); });
load();
