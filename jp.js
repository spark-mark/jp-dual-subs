// Pure helpers for turning kuromoji tokens into beginner-friendly pieces:
// word chunks, furigana (readings over kanji) and romaji.
(function (root) {
  const KANJI = /[\u3400-\u9fff\uf900-\ufaff々]/;

  function toHiragana(s) {
    return (s || '').replace(/[\u30a1-\u30f6]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0x60));
  }

  // Join kuromoji tokens into chunks a learner would call "one word":
  // verb/adjective + its endings (だっ+た → だった, 食べ+て+い+る → 食べている).
  function groupTokens(tokens) {
    const chunks = [];
    for (const t of tokens) {
      const pos = t.pos, d1 = t.pos_detail_1;
      const prev = chunks[chunks.length - 1];
      const attach = prev && prev.kind !== 'symbol' && (
        (pos === '助動詞' && prev.kind === 'pred') ||
        (pos === '動詞' && d1 === '非自立') ||
        (pos === '形容詞' && d1 === '非自立') ||
        (pos === '動詞' && d1 === '接尾') ||
        (pos === '名詞' && d1 === '接尾' && prev.kind === 'noun') ||
        (pos === '助詞' && d1 === '接続助詞' && /^(て|で|ちゃ|じゃ|ば)$/.test(t.surface_form) && prev.kind === 'pred')
      );
      const reading = t.reading && t.reading !== '*' ? toHiragana(t.reading) : toHiragana(t.surface_form);
      const piece = {
        surface: t.surface_form, reading, pos, d1,
        base: t.basic_form && t.basic_form !== '*' ? t.basic_form : t.surface_form,
        cform: t.conjugated_form || '',
      };
      if (attach) {
        prev.pieces.push(piece);
        prev.surface += t.surface_form;
      } else {
        chunks.push({
          surface: t.surface_form,
          pieces: [piece],
          kind: pos === '記号' ? 'symbol' : pos === '名詞' ? 'noun' :
                (pos === '動詞' || pos === '形容詞' || pos === '助動詞') ? 'pred' :
                pos === '助詞' ? 'particle' : 'other',
          base: t.basic_form && t.basic_form !== '*' ? t.basic_form : t.surface_form,
        });
      }
    }
    return chunks;
  }

  // Split one piece into [{text, ruby}] so readings sit only over the kanji,
  // e.g. 食べ/たべ → [{text:'食', ruby:'た'}, {text:'べ'}].
  function furigana(surface, reading) {
    if (!KANJI.test(surface) || !reading) return [{ text: surface }];
    const s = surface, r = reading, sh = toHiragana(surface);
    let pre = 0;
    while (pre < s.length && pre < r.length && !KANJI.test(s[pre]) && sh[pre] === r[pre]) pre++;
    let suf = 0;
    while (suf < s.length - pre && suf < r.length - pre &&
           !KANJI.test(s[s.length - 1 - suf]) && sh[s.length - 1 - suf] === r[r.length - 1 - suf]) suf++;
    const out = [];
    if (pre) out.push({ text: s.slice(0, pre) });
    const midS = s.slice(pre, s.length - suf), midR = r.slice(pre, r.length - suf);
    out.push(midR && midR !== toHiragana(midS) ? { text: midS, ruby: midR } : { text: midS });
    if (suf) out.push({ text: s.slice(s.length - suf) });
    return out;
  }

  const ROMA = {
    あ:'a',い:'i',う:'u',え:'e',お:'o',か:'ka',き:'ki',く:'ku',け:'ke',こ:'ko',さ:'sa',し:'shi',す:'su',せ:'se',そ:'so',
    た:'ta',ち:'chi',つ:'tsu',て:'te',と:'to',な:'na',に:'ni',ぬ:'nu',ね:'ne',の:'no',は:'ha',ひ:'hi',ふ:'fu',へ:'he',ほ:'ho',
    ま:'ma',み:'mi',む:'mu',め:'me',も:'mo',や:'ya',ゆ:'yu',よ:'yo',ら:'ra',り:'ri',る:'ru',れ:'re',ろ:'ro',わ:'wa',を:'o',ん:'n',
    が:'ga',ぎ:'gi',ぐ:'gu',げ:'ge',ご:'go',ざ:'za',じ:'ji',ず:'zu',ぜ:'ze',ぞ:'zo',だ:'da',ぢ:'ji',づ:'zu',で:'de',ど:'do',
    ば:'ba',び:'bi',ぶ:'bu',べ:'be',ぼ:'bo',ぱ:'pa',ぴ:'pi',ぷ:'pu',ぺ:'pe',ぽ:'po',ゔ:'vu',
    ぁ:'a',ぃ:'i',ぅ:'u',ぇ:'e',ぉ:'o',ゃ:'ya',ゅ:'yu',ょ:'yo',ゎ:'wa',
  };
  const YOON = { ゃ: 'a', ゅ: 'u', ょ: 'o' };
  const SMALL_V = { ぁ: 'a', ぃ: 'i', ぅ: 'u', ぇ: 'e', ぉ: 'o' };

  function kanaToRomaji(kana) {
    const s = toHiragana(kana);
    let out = '';
    for (let i = 0; i < s.length; i++) {
      const c = s[i], n = s[i + 1];
      if (c === 'っ') {
        const next = romaOf(s, i + 1);
        out += next.text ? (next.text.startsWith('ch') ? 't' : next.text[0]) : '';
        continue;
      }
      if (c === 'ー') { out += out.slice(-1).match(/[aeiou]/) ? out.slice(-1) : '-'; continue; }
      const r = romaOf(s, i);
      if (r.len === 0) { out += c; continue; }
      out += r.text;
      i += r.len - 1;
      void n;
    }
    return out;
  }
  function romaOf(s, i) {
    const c = s[i], n = s[i + 1];
    if (!ROMA[c]) return { text: '', len: 0 };
    let base = ROMA[c];
    if (n && YOON[n] && /[きぎしじちぢにひびぴみり]/.test(c)) {
      const stem = base.slice(0, -1); // ki → k, shi → sh, chi → ch, ji → j
      return { text: (/(sh|ch|j)$/.test(stem) ? stem : stem + 'y') + YOON[n], len: 2 };
    }
    if (n && SMALL_V[n] && /[ふてでうゔ]/.test(c)) {
      return { text: base.slice(0, -1).replace(/^$/, 'w') + SMALL_V[n], len: 2 };
    }
    return { text: base, len: 1 };
  }

  function chunkRomaji(chunk) {
    if (chunk.kind === 'symbol') return chunk.surface.replace(/[、。！？「」『』…]/g, m => ({'、':',','。':'.','！':'!','？':'?','…':'...'}[m] || ''));
    if (chunk.kind === 'particle' && chunk.surface === 'は') return 'wa';
    if (chunk.kind === 'particle' && chunk.surface === 'へ') return 'e';
    return kanaToRomaji(chunk.pieces.map(p => p.reading).join(''));
  }

  // ---------- plain-English grammar breakdown ----------
  const AUX = {
    ない: 'not', ぬ: 'not', ん: 'not', まい: "won't", た: 'past', だ: 'is', です: 'is (polite)',
    ます: 'polite', たい: 'want to', れる: 'passive / can', られる: 'passive / can',
    せる: 'make / let', させる: 'make / let', う: "let's / probably", よう: "let's / probably",
    らしい: 'seems', そうだ: 'looks like', べし: 'should', ようだ: 'seems like', みたい: 'seems like',
  };
  const HELPER = {
    いる: 'ongoing, "-ing"', てる: 'ongoing "-ing", casual ている', でる: 'ongoing "-ing", casual でいる',
    とる: 'ongoing, dialect ている', ちまう: 'completely / oops', てく: 'go on / away', おる: 'ongoing (humble)', しまう: 'completely / oops', ちゃう: 'completely / oops',
    じゃう: 'completely / oops', おく: 'in advance', とく: 'in advance', みる: 'try', くる: 'come / start to',
    いく: 'go on / away', ある: 'has been done', くれる: 'someone does for me', くださる: 'please do',
    もらう: 'have someone do', もらえる: 'can have someone do', いただく: 'have someone do (polite)', あげる: 'do for someone',
    やる: 'do for someone', なる: 'become', すぎる: 'too much', 過ぎる: 'too much', やがる: '(rude)',
    ない: 'not', ほしい: 'want someone to', やすい: 'easy to', にくい: 'hard to', がる: 'shows signs of',
  };
  const PARTICLE = {
    は: 'topic marker ("as for…")', が: 'subject marker', を: 'object marker', に: 'to / at / in (time, place, target)',
    で: 'at (place of action) / by means of', と: 'and / with / quoting', も: 'also / too', の: "'s / of (links nouns)",
    へ: 'toward', か: 'question marker', ね: 'right? / isn\'t it', よ: 'emphasis ("I\'m telling you")',
    から: 'from / because', まで: 'until / up to', より: 'than / from', って: 'quoting ("said…") / topic',
    けど: 'but', けれど: 'but', のに: 'even though', な: 'don\'t (prohibition) / emphasis', わ: 'emphasis (soft)',
    ぞ: 'emphasis (strong)', ぜ: 'emphasis (casual)', さ: 'filler / emphasis', し: 'and also (listing reasons)',
    や: 'and (non-exhaustive list)', など: 'and so on', だけ: 'only', しか: 'only (with negative)',
    ばかり: 'only / nothing but', ほど: 'to the extent', くらい: 'about / at least', ぐらい: 'about / at least',
    でも: 'even / but', ながら: 'while', たり: 'doing things like', かな: 'I wonder', かしら: 'I wonder',
  };

  function pieceNote(p, i) {
    if (i === 0) return '';
    if (p.pos === '助詞') {
      if (p.surface === 'て' || p.surface === 'で') return 'connects';
      if (p.surface === 'ば') return 'if';
      if (p.surface === 'ちゃ' || p.surface === 'じゃ') return 'te + wa (if / must not)';
      return '';
    }
    if (p.pos === '助動詞') {
      if (p.base === 'た' && /仮定/.test(p.cform)) return 'if / when';
      if (p.base === 'た') return 'past';
      if (p.base === 'です') return 'polite';
      if (p.base === 'ます' && p.surface === 'ましょ') return "polite (let's)";
      return AUX[p.base] || '';
    }
    return HELPER[p.base] || '';
  }

  // Structured breakdown for display, e.g. 起きていない →
  // { surface, parts: [{t:'起きる'}, {t:'て', note:'connects'}, …], sum }
  function explainParts(chunk) {
    if (!chunk || chunk.kind === 'symbol') return null;
    if (chunk.kind === 'particle' && chunk.pieces.length === 1) {
      const n = PARTICLE[chunk.surface];
      return n ? { surface: chunk.surface, particle: true, parts: [{ t: n }] } : null;
    }
    if (chunk.kind !== 'pred') {
      // Nouns, adverbs etc.: just say what kind of word it is (Yomitan has the meaning).
      const POS = { 名詞: 'noun', 副詞: 'adverb', 連体詞: 'describes the next noun', 接続詞: 'conjunction (linking word)',
        感動詞: 'interjection', 接頭詞: 'prefix', フィラー: 'filler', 形容詞: 'adjective' };
      const p0 = chunk.pieces[0];
      let label = POS[p0.pos] || '';
      if (p0.pos === '名詞' && p0.d1 === '固有名詞') label = 'name / proper noun';
      if (p0.pos === '名詞' && p0.d1 === '代名詞') label = 'pronoun';
      if (!label) return null;
      return { surface: chunk.surface, simple: true, parts: [{ t: label + ' · Shift+hover for meaning' }] };
    }
    const first = chunk.pieces[0];
    const firstNote = /命令/.test(first.cform) ? 'command form' : '';
    const parts = [{ t: first.base, note: firstNote }];
    chunk.pieces.forEach((p, i) => {
      if (i === 0) return;
      parts.push({ t: p.base === p.surface ? p.surface : p.base, note: pieceNote(p, i) });
    });
    if (parts.length === 1 && !firstNote && first.base === chunk.surface) return null;
    let sum = '';
    if (/(なければ|なくては|なくちゃ|なきゃ|ないと)/.test(chunk.surface) && /(なら|いけ|だめ|ダメ|なきゃ|なくちゃ)/.test(chunk.surface)) sum = 'must';
    else if (/ませんでした$/.test(chunk.surface)) sum = "didn't (polite)";
    return { surface: chunk.surface, parts, sum };
  }

  function explain(chunk) {
    const x = explainParts(chunk);
    if (!x) return '';
    if (x.particle || x.simple) return `${x.surface} = ${x.parts[0].t}`;
    return `${x.surface} = ${x.parts.map(p => p.note ? `${p.t} (${p.note})` : p.t).join(' + ')}${x.sum ? '  →  ' + x.sum : ''}`;
  }

  // ---------- sentence structure: what job each phrase does ----------
  // A phrase is the run of words up to (and including) the particle that ends it;
  // that particle tells you the phrase's job. の just links nouns, so it doesn't end one.
  const ROLE_OF = {
    は: 'topic', も: 'topic', が: 'subject', を: 'object',
    に: 'target', へ: 'target', で: 'place', と: 'with', から: 'from', まで: 'from',
  };
  const ROLE_LABEL = {
    topic: 'topic', subject: 'subject', object: 'object', target: 'to / at / when',
    place: 'where / how', with: 'with / and', from: 'from / until', pred: 'verb / is', end: 'tone', when: 'when', core: 'thing', ending: 'ending',
  };
  function roles(chunks) {
    const out = chunks.map(() => 'other');
    let pending = [];
    const isTime = c => c && c.kind === 'noun' && c.pieces.length === 1 && c.pieces[0].d1 === '副詞可能';
    const flush = r => {
      if (r === 'other' && pending.length === 1 && isTime(chunks[pending[0]])) r = 'when';
      for (const i of pending) out[i] = r; pending = [];
    };
    chunks.forEach((c, i) => {
      if (c.kind === 'symbol') { flush('other'); return; }
      if (c.kind === 'particle') {
        if (c.surface === 'の') { pending.push(i); return; }
        const nx = chunks[i + 1];
        if (/^(じゃ|では)$/.test(c.surface) && nx && nx.kind === 'pred' && /^(ない|ありません|ある)$/.test(nx.pieces[0].base) || (/^(じゃ|では)$/.test(c.surface) && nx && nx.pieces[0].base === 'ある')) {
          flush('pred'); out[i] = 'pred'; return;
        }
        const r = ROLE_OF[c.surface];
        if (r && pending.length) { pending.push(i); flush(r); return; }
        flush('other');
        out[i] = /^(か|ね|よ|な|ぞ|ぜ|わ|さ|かな|かしら|よね)$/.test(c.surface) ? 'end' : 'other';
        return;
      }
      if (c.kind === 'pred') {
        // "B です" / "B だ": the noun before a copula is part of what's being said.
        // Same for する-verbs: 閉店する → 閉店 is the core word.
        const copula = c.pieces[0].pos === '助動詞';
        const suru = c.pieces[0].base === 'する' && pending.length && chunks[pending[pending.length - 1]].kind === 'noun';
        if (suru) { const last = pending.pop(); flush('other'); pending = [last]; flush('pred'); }
        else flush(copula ? 'pred' : 'other');
        out[i] = 'pred';
        return;
      }
      // A time word on its own (明日, さっき…) followed by another word is its own "when" phrase.
      if (pending.length === 1 && isTime(chunks[pending[0]])) flush('when');
      pending.push(i);
    });
    flush('other');
    // Only the sentence's final ending stays green; verbs/adjectives in the middle
    // ("when you enter…", "suspicious-looking …") are background for now.
    let start = 0;
    const closeSentence = end => {
      let last = -1;
      for (let k = end; k >= start; k--) {
        if (out[k] === 'pred') { last = k; break; }
        if (!(chunks[k].kind === 'symbol' || out[k] === 'end' || chunks[k].kind === 'particle')) break;
      }
      let k = last;
      while (k >= start && out[k] === 'pred') k--;
      for (let m = start; m <= k; m++) if (out[m] === 'pred') out[m] = 'other';
    };
    chunks.forEach((c, i) => {
      if (c.kind === 'symbol' && /[。！？!?]/.test(c.surface)) { closeSentence(i); start = i + 1; }
    });
    if (start < chunks.length) closeSentence(chunks.length - 1);
    return out;
  }

  // ---------- micro patterns ----------
  // Each pattern: what it looks like, what it means, and a test that returns the
  // chunk indexes that make it up (or null). level 1 = starter set, learned first.
  const has = (c, pred) => c && c.pieces.some(pred);
  const baseIs = (...b) => p => b.includes(p.base);
  const isCopula = c => c && c.kind === 'pred' && c.pieces[0].pos === '助動詞' && ['だ', 'です'].includes(c.pieces[0].base);
  const lastWord = chunks => { for (let i = chunks.length - 1; i >= 0; i--) if (chunks[i].kind !== 'symbol') return i; return -1; };
  const findChunk = (chunks, fn) => { const out = []; chunks.forEach((c, i) => { if (fn(c, i)) out.push(i); }); return out.length ? out : null; };
  const teThen = (c, ...bases) => {
    if (!c) return false;
    for (let i = 1; i < c.pieces.length; i++) {
      const p = c.pieces[i], prev = c.pieces[i - 1];
      if (bases.includes(p.base) && prev.pos === '助詞' && /^(て|で)$/.test(prev.surface)) return true;
    }
    return false;
  };

  // Particle "jobs" you can learn one at a time. Only learned ones get colours/labels.
  const roleTest = (role, particles) => ch => {
    const r = roles(ch), out = [];
    let i = 0;
    while (i < ch.length) {
      let j = i;
      while (j + 1 < ch.length && r[j + 1] === r[i] && r[i] !== 'other' && ch[j + 1].kind !== 'symbol') j++;
      if (r[i] === role) {
        const ps = []; for (let k = i; k <= j; k++) if (ch[k].kind === 'particle') ps.push(ch[k].surface);
        if (!particles.length || particles.includes(ps[ps.length - 1])) for (let k = i; k <= j; k++) out.push(k);
      }
      i = j + 1;
    }
    return out.length ? out : null;
  };
  const ROLE_ITEMS = [
    { id: 'r-topic', kind: 'role', role: 'topic', particles: ['は'], level: 1, name: 'は', meaning: 'topic — "as for…"',
      formula: [['A', 'topic'], ['は', 'topic']],
      about: 'Marks what the sentence is about. わたしは… = "As for me…". Written は but said "wa".' },
    { id: 'r-pred', kind: 'role', role: 'pred', particles: [], level: 1, name: 'core word + ending', meaning: 'B です, のみます — the end of the sentence',
      formula: [['B / verb', 'core'], ['です / ます', 'ending']],
      about: 'Japanese saves the point for last: the core word (green: コーヒー, どこ, のみ) then the grammar ending (blue: です, じゃないです, ます, ません, ました). Read the end first.' },
    { id: 'r-object', kind: 'role', role: 'object', particles: ['を'], level: 2, name: 'を', meaning: 'object — what the action is done to',
      formula: [['thing', 'object'], ['を', 'object'], ['verb', 'core']],
      about: 'Marks the thing the verb acts on: 水を飲む = drink water. Said "o".' },
    { id: 'r-subject', kind: 'role', role: 'subject', particles: ['が'], level: 2, name: 'が', meaning: 'subject — who / what does it',
      formula: [['who', 'subject'], ['が', 'subject'], ['verb', 'core']],
      about: 'Points at who does something or what something is, often new information: 猫がいる = there\'s a cat.' },
    { id: 'r-target', kind: 'role', role: 'target', particles: ['に', 'へ'], level: 2, name: 'に / へ', meaning: 'to / at / when',
      formula: [['place / time', 'target'], ['に', 'target']],
      about: 'Where something goes or is, or when it happens: 学校に行く (go to school), 七時に (at seven).' },
    { id: 'r-place', kind: 'role', role: 'place', particles: ['で'], level: 2, name: 'で', meaning: 'where / how it happens',
      formula: [['place / tool', 'place'], ['で', 'place']],
      about: 'Where an action happens or what it\'s done with: 学校で勉強する (study at school), 箸で (with chopsticks).' },
    { id: 'r-when', kind: 'role', role: 'when', particles: [], level: 2, name: 'time words', meaning: 'when — today, tomorrow…',
      formula: [['明日 / 今 / さっき', 'when']],
      about: 'Words like 今日 (today), 明日 (tomorrow) or さっき (earlier) set the time, usually near the start, often with no particle.' },
    { id: 'r-with', kind: 'role', role: 'with', particles: ['と'], level: 3, name: 'と', meaning: 'with / and',
      formula: [['A', 'with'], ['と', 'with']], about: 'Together with someone, or "A and B" between nouns: 友達と (with a friend).' },
    { id: 'r-also', kind: 'role', role: 'topic', particles: ['も'], level: 3, name: 'も', meaning: 'also / too',
      formula: [['A', 'topic'], ['も', 'topic']], about: 'Replaces は or が to mean "too": わたしも (me too).' },
    { id: 'r-from', kind: 'role', role: 'from', particles: ['から', 'まで'], level: 3, name: 'から / まで', meaning: 'from / until',
      formula: [['start', 'from'], ['から', 'from'], ['end', 'from'], ['まで', 'from']], about: '東京から大阪まで = from Tokyo to Osaka. 九時から = from nine.' },
  ];
  for (const it of ROLE_ITEMS) it.test = roleTest(it.role, it.particles);

  const PATTERNS = [
    ...ROLE_ITEMS,
    { id: 'wa-desu', level: 1, name: 'A は B です', meaning: 'A is B',
      formula: [['A', 'topic'], ['は', 'topic'], ['B', 'core'], ['です / だ', 'ending']],
      about: 'The most basic sentence: name a topic with は, then say what it is. だ is the casual version of です.',
      test: ch => {
        const i = ch.findIndex(c => c.kind === 'particle' && c.surface === 'は');
        if (i < 1) return null;
        for (let j = i + 2; j < ch.length; j++) if (isCopula(ch[j]) && ch[j - 1].kind === 'noun') return [i - 1, i, j - 1, j];
        return null;
      } },
    { id: 'masu', level: 1, name: '〜ます', meaning: 'polite verb ending',
      formula: [['verb stem', 'core'], ['ます', 'ending']],
      about: 'Polite way to end a verb: 食べる → 食べます. Also ません (not), ました (did), ましょう (let\'s).',
      test: ch => findChunk(ch, c => c.kind === 'pred' && has(c, baseIs('ます'))) },
    { id: 'question-ka', level: 1, name: '〜か', meaning: 'question',
      formula: [['sentence', 'other'], ['か', 'ending']],
      about: 'Put か at the end to turn a sentence into a question. 行きます (I go) → 行きますか (do you go?).',
      test: ch => { const i = lastWord(ch); return i >= 0 && ch[i].kind === 'particle' && ch[i].surface === 'か' ? [i] : null; } },
    { id: 'nai', level: 1, name: '〜ない', meaning: 'not',
      formula: [['verb / adjective', 'core'], ['ない', 'ending']],
      about: 'Makes a verb or adjective negative: 分かる (understand) → 分からない (don\'t understand). Polite version: 〜ません.',
      test: ch => findChunk(ch, c => c.kind === 'pred' && c.pieces.length > 1 &&
        c.pieces.some((p, k) => k > 0 && (p.base === 'ない' || p.base === 'ぬ' || (p.base === 'ん' && p.pos === '助動詞')))) },
    { id: 'past-ta', level: 1, name: '〜た', meaning: 'did (past)',
      formula: [['verb / adjective', 'core'], ['た / だ', 'ending']],
      about: 'Past tense: 食べる → 食べた (ate), 行く → 行った (went). Polite: 〜ました. With です: でした (was).',
      test: ch => findChunk(ch, c => c.kind === 'pred' && c.pieces.some((p, k) => k > 0 && p.base === 'た' && !/仮定/.test(p.cform))) },
    { id: 'te-kudasai', level: 1, name: '〜てください', meaning: 'please do …',
      formula: [['verb て-form', 'core'], ['ください', 'ending']],
      about: 'A polite request: 待つ → 待ってください (please wait). Casual: just the て-form, 待って!',
      test: ch => findChunk(ch, c => teThen(c, 'くださる', 'ください')) },

    { id: 'te-iru', level: 2, name: '〜ている / 〜てる', meaning: '…ing / ongoing state',
      formula: [['verb て-form', 'core'], ['いる', 'ending']],
      about: 'Something happening now or a continuing state: 見る → 見ている (am watching). In speech it shrinks to 見てる.',
      test: ch => findChunk(ch, c => teThen(c, 'いる') || has(c, baseIs('てる', 'でる'))) },
    { id: 'tai', level: 2, name: '〜たい', meaning: 'want to …',
      formula: [['verb stem', 'core'], ['たい', 'ending']],
      about: 'Wanting to do something: 食べる → 食べたい (want to eat). Negative: 食べたくない.',
      test: ch => findChunk(ch, c => c.kind === 'pred' && c.pieces.some((p, k) => k > 0 && p.base === 'たい')) },
    { id: 'no-link', level: 2, name: 'A の B', meaning: "A's B / B of A",
      formula: [['A', 'other'], ['の', 'other'], ['B', 'other']],
      about: 'の links two nouns, a lot like \'s: 私の本 (my book), 砦の制圧 (the stronghold\'s capture).',
      test: ch => {
        const out = new Set();
        ch.forEach((c, i) => { if (c.kind === 'particle' && c.surface === 'の' && i > 0 && ch[i - 1].kind === 'noun' && ch[i + 1] && ch[i + 1].kind === 'noun') [i - 1, i, i + 1].forEach(k => out.add(k)); });
        return out.size ? [...out].sort((x, y) => x - y) : null;
      } },
    { id: 'mashita', level: 2, name: '〜ました / 〜ませんでした', meaning: 'did / didn\'t (polite)',
      formula: [['verb stem', 'core'], ['ました', 'ending']],
      about: 'Polite past: 行きます → 行きました (went). Negative past: 行きませんでした (didn\'t go).',
      test: ch => findChunk(ch, c => /(ました|ませんでした)$/.test(c.surface)) },
    { id: 'volitional', level: 2, name: '〜よう / 〜ましょう', meaning: "let's …",
      formula: [['verb', 'core'], ['よう / ましょう', 'ending']],
      about: 'Suggesting or deciding to do something: 行こう / 行きましょう (let\'s go).',
      test: ch => findChunk(ch, c => c.kind === 'pred' && c.pieces.some((p, k) => k > 0 && p.pos === '助動詞' && (p.base === 'う' || p.base === 'よう'))) },
    { id: 'kara-because', level: 2, name: '〜から', meaning: 'because …',
      formula: [['reason', 'core'], ['から', 'from']],
      about: 'After a verb or adjective, から gives a reason: 寒いから (because it\'s cold). After a noun it means "from".',
      test: ch => findChunk(ch, (c, i) => c.kind === 'particle' && c.surface === 'から' && i > 0 && ch[i - 1].kind === 'pred') },
    { id: 'yo-ne', level: 2, name: '〜よ / 〜ね', meaning: 'tone: telling / checking',
      formula: [['sentence', 'other'], ['よ / ね', 'ending']],
      about: 'よ tells the listener something new ("I\'m telling you"). ね checks they agree ("right?").',
      test: ch => { const i = lastWord(ch); return i >= 0 && ch[i].kind === 'particle' && /^(よ|ね|よね)$/.test(ch[i].surface) ? [i] : null; } },
    { id: 'te-shimau', level: 3, name: '〜てしまう / 〜ちゃう', meaning: 'completely / oops',
      formula: [['verb て-form', 'core'], ['しまう', 'ending']],
      about: 'Finished doing something, often with regret: 食べてしまった / 食べちゃった (I ate it all… oops).',
      test: ch => findChunk(ch, c => has(c, baseIs('しまう', 'ちゃう', 'じゃう', 'ちまう'))) },
    { id: 'tara', level: 3, name: '〜たら', meaning: 'if / when …',
      formula: [['verb past', 'core'], ['ら', 'ending']],
      about: 'Conditions: 雨が降ったら (if it rains / when it rained).',
      test: ch => findChunk(ch, c => c.kind === 'pred' && c.pieces.some(p => p.base === 'た' && /仮定/.test(p.cform))) },
    { id: 'must', level: 3, name: '〜なければならない', meaning: 'must …',
      formula: [['verb ない-form', 'core'], ['ければならない', 'ending']],
      about: 'Literally "if I don\'t, it won\'t do". Casual: 〜なきゃ, 〜なくちゃ.',
      test: ch => findChunk(ch, c => /(なければ|なくては|なくちゃ|なきゃ|ないと)/.test(c.surface) && /(なら|いけ|だめ|ダメ|なきゃ|なくちゃ)/.test(c.surface)) },
  ];
  const PATTERN_BY_ID = Object.fromEntries(PATTERNS.map(p => [p.id, p]));

  // Split the sentence's ending into the core word (green) and the grammar ending (blue),
  // like 飲み|ます, わかり|ませんでした, コーヒー|じゃないです, 待って|ください.
  const ENDING_VERBS = ['くださる', 'ください'];
  function splitPred(chunk, prev) {
    const p = chunk.pieces;
    // The explaining ん / の in なんだ, んです, のだ belongs to the ending, not the core.
    if (chunk.kind === 'noun' && p.length === 1 && /^(ん|の)$/.test(p[0].surface) && p[0].d1 === '非自立') return [{ pieces: p, part: 'ending' }];
    if (chunk.kind === 'noun') return [{ pieces: p, part: 'core' }];
    if (chunk.kind === 'particle') return [{ pieces: p, part: 'ending' }]; // じゃ in じゃないです
    // な linking to ん/の (他人なんだ): part of the ending
    if (p[0].pos === '助動詞' && p[0].surface === 'な') return [{ pieces: p, part: 'ending' }];
    if (prev && prev.kind === 'particle' && /^(じゃ|では)$/.test(prev.surface)) return [{ pieces: p, part: 'ending' }];
    if (p[0].base === 'する' && prev && prev.kind === 'noun') return [{ pieces: p, part: 'ending' }]; // 閉店|する
    if (p[0].pos === '助動詞' && ['だ', 'です'].includes(p[0].base)) return [{ pieces: p, part: 'ending' }];
    if (ENDING_VERBS.includes(p[0].base)) return [{ pieces: p, part: 'ending' }];
    if (p.length === 1) return [{ pieces: p, part: 'core' }];
    // core = the main word; everything after it (ます, ない, た, て+ください…) is the ending
    let cut = 1;
    // keep する-compounds' stem pieces and adjective/verb helpers like すぎる with the core
    while (cut < p.length && p[cut].pos === '動詞' && p[cut].d1 === '接尾') cut++;
    return [{ pieces: p.slice(0, cut), part: 'core' }, { pieces: p.slice(cut), part: 'ending' }];
  }
  function endingLabel(text) {
    const suru = { する: 'do', します: 'do', した: 'did', しました: 'did', しません: "don't", して: 'do' };
    if (suru[text]) return suru[text];
    if (/^(だろ|でしょ)/.test(text) || /(だろう?|でしょう?)$/.test(text)) return 'probably';
    if (/^な?(ん|の)(だ|です|でした|だった)/.test(text)) return /でした|だった/.test(text) ? 'was (explaining)' : 'is (explaining)';
    if (/なければ|なきゃ|なくちゃ/.test(text)) return 'must';
    if (/たら$/.test(text)) return 'if / when';
    if (/ている|てる|ていた|てた/.test(text) && !/ない/.test(text)) return '-ing';
    if (/じゃない|ではない|じゃありません/.test(text)) return /でした|かった/.test(text) ? "wasn't" : "isn't";
    if (/ませんでした/.test(text)) return "didn't";
    if (/ません/.test(text)) return "not";
    if (/ました/.test(text)) return 'did';
    if (/ましょう/.test(text)) return "let's";
    if (/ます/.test(text)) return 'polite';
    if (/ください|くださ/.test(text)) return 'please';
    if (/でした|だった/.test(text)) return 'was';
    if (/です|^だ$/.test(text)) return 'is';
    if (/ない|ん$/.test(text)) return 'not';
    if (/たい/.test(text)) return 'want';
    if (/た$|だ$/.test(text)) return 'did';
    if (/て$|で$/.test(text)) return '-te';
    return 'ending';
  }

  // Hide colours for jobs you haven't started learning (they show as plain 'other').
  function gateRoles(chunks, r, active) {
    const out = r.slice();
    let i = 0;
    while (i < chunks.length) {
      let j = i;
      while (j + 1 < chunks.length && r[j + 1] === r[i] && r[i] !== 'other' && chunks[j + 1].kind !== 'symbol') j++;
      const role = r[i];
      let ok = true;
      if (role === 'pred') ok = active.has('r-pred');
      else if (role === 'when') ok = active.has('r-when');
      else if (role === 'end') ok = (chunks[i].surface === 'か' && active.has('question-ka')) || (/^(よ|ね|よね)$/.test(chunks[i].surface) && active.has('yo-ne'));
      else if (role !== 'other') {
        let p = null; for (let k = j; k >= i; k--) if (chunks[k].kind === 'particle') { p = chunks[k].surface; break; }
        ok = ROLE_ITEMS.some(it => active.has(it.id) && it.role === role && it.particles.includes(p));
      }
      if (!ok) for (let k = i; k <= j; k++) out[k] = 'other';
      i = j + 1;
    }
    return out;
  }

  function findPatterns(chunks) {
    const out = [];
    for (const p of PATTERNS) {
      let idx = null;
      try { idx = p.test(chunks); } catch { idx = null; }
      if (idx && idx.length) out.push({ id: p.id, idx });
    }
    return out;
  }

  // ---------- word meanings (short English gloss under each word) ----------
  const PARTICLE_GLOSS = {
    は: 'topic', が: 'subject', を: 'object', に: 'to / at', へ: 'toward', で: 'at / by', と: 'and / with',
    の: "'s", も: 'also', か: '?', ね: 'right?', よ: '!', から: 'from', まで: 'until', けど: 'but',
    けれど: 'but', って: '(quote)', と言う: 'say', や: 'and', より: 'than', だけ: 'only', しか: 'only', な: '!',
    わ: '!', ぞ: '!', ぜ: '!', さ: '', かな: 'I wonder', よね: 'right?', のに: 'even though', ながら: 'while',
  };
  const TAG = {
    past: 'past', not: 'not', 'want to': 'want', 'ongoing, "-ing"': '-ing', 'ongoing "-ing", casual ている': '-ing',
    'please do': 'please', 'completely / oops': 'oops', 'if / when': 'if', "let's / probably": "let's",
    'passive / can': 'can / is done', try: 'try', 'make / let': 'make', 'too much': 'too much',
    'can have someone do': 'get done', 'have someone do': 'get done', 'someone does for me': 'for me', if: 'if',
  };
  function lookupGloss(G, surface, reading, base) {
    if (!G) return '';
    const e = G[`${surface}|${reading}`] || G[surface] || (base && (G[`${base}|${reading}`] || G[base])) || (reading && G[reading]) || '';
    return Array.isArray(e) ? e[0] : e;
  }
  // Yomitan-style lookup (lookup.js), plugged in once it has loaded.
  let LOOKUP = null;
  function setLookup(f) { LOOKUP = f; }
  const shortGloss = g => g.replace(/\s*\(.*?\)/g, '').trim();
  // Cover a whole chunk with one or more lookups: 待ってください → [待って][ください]
  function lookupChunk(chunk) {
    if (!LOOKUP) return null;
    const text = chunk.surface;
    const parts = [];
    let pos = 0;
    while (pos < text.length && parts.length < 4) {
      const r = LOOKUP(text.slice(pos));
      if (!r) { pos++; continue; }
      parts.push(r); pos += r.len;
    }
    // Kanji spelling missing from the dictionary (分からない)? Try the reading in kana.
    if ((!parts.length || parts[0].len < Math.ceil(text.length / 2)) && chunk.pieces) {
      const kana = toHiragana(chunk.pieces.map(p => p.reading).join(''));
      const r = kana && LOOKUP(kana);
      if (r && r.len >= kana.length - 1) return [r];
    }
    return parts.length ? parts : null;
  }
  function chunkMeaning(chunk) {
    const parts = lookupChunk(chunk);
    if (!parts) return '';
    const [first, ...rest] = parts;
    let g = first.gloss + (first.steps.length ? ` (${first.steps.join(', ')})` : '');
    for (const p of rest) g += ' + ' + shortGloss(p.gloss) + (p.steps.length ? ` (${p.steps.join(', ')})` : '');
    return g;
  }
  // What the ending adds, in Yomitan's terms: 知りたい → "want to", 飲みました → "polite · past"
  function endingSteps(chunk) {
    const parts = lookupChunk(chunk);
    if (!parts) return '';
    const out = [...parts[0].steps];
    for (const p of parts.slice(1)) out.push(shortGloss(p.gloss) + (p.steps.length ? ` (${p.steps.join(', ')})` : ''));
    return tidySteps(out);
  }
  // Meaning first, politeness last: [polite, not, past] → "didn't (polite)"
  function tidySteps(steps) {
    let s = steps.slice();
    const polite = s.includes('polite');
    s = s.filter(x => x !== 'polite');
    const i = s.indexOf('not');
    if (i >= 0 && s[i + 1] === 'past') s.splice(i, 2, "didn't");
    if (!s.length) return polite ? 'polite' : '';
    return s.join(' · ') + (polite ? ' (polite)' : '');
  }
  function coreMeaning(chunk) {
    const parts = lookupChunk(chunk);
    return parts ? parts[0].gloss : '';
  }
  function glossFor(chunks, i, G) {
    const chunk = chunks[i];
    if (!chunk || chunk.kind === 'symbol') return '';
    const first = chunk.pieces[0];
    if (chunk.kind === 'particle') {
      if (chunk.surface === 'から' && chunks[i - 1] && chunks[i - 1].kind === 'pred') return 'because';
      if (chunk.surface === 'と' && chunks[i - 1] && chunks[i - 1].kind === 'pred') return 'when / if';
      return PARTICLE_GLOSS[chunk.surface] != null ? PARTICLE_GLOSS[chunk.surface] : '';
    }
    if (first.pos === '名詞' && first.d1 === '固有名詞' && !lookupGloss(G, chunk.surface, first.reading)) return '(name)';
    // copula: です / だ / でした …
    if (chunk.kind === 'pred' && first.pos === '助動詞' && ['だ', 'です'].includes(first.base)) {
      const s = chunk.surface;
      if (/でした|だった/.test(s)) return 'was';
      if (/ない|じゃ|では/.test(s)) return "isn't";
      if (/でしょ|だろ/.test(s)) return 'probably / right?';
      return 'is';
    }
    if (LOOKUP && chunk.kind !== 'particle') {
      const m = chunkMeaning(chunk);
      if (m) return m;
    }
    if (chunk.kind === 'pred') {
      const baseReading = first.reading; // reading of the stem piece; dictionary form reading may differ, so try base too
      let g = lookupGloss(G, first.base, '', first.base) || lookupGloss(G, first.surface, baseReading, first.base);
      if (!g) {
        // Try the dictionary form spelled in kana, e.g. 分かる → わかる
        const kanaBase = first.base.replace(/^[\u3400-\u9fff々]+/, m => toHiragana(first.reading).slice(0, toHiragana(first.reading).length - (first.surface.length - m.length)));
        g = G && G[kanaBase] || '';
      }
      const x = explainParts(chunk);
      const tags = x && !x.simple ? [...new Set(x.parts.slice(1).map(p => TAG[p.note]).filter(Boolean))] : [];
      if (/命令/.test(first.cform)) tags.push('!');
      return [g, tags.length ? `(${tags.join(', ')})` : ''].filter(Boolean).join(' ');
    }
    // nouns, adverbs, etc.: whole chunk first, then its first piece
    return lookupGloss(G, chunk.surface, chunk.pieces.map(p => p.reading).join(''), chunk.base) ||
      lookupGloss(G, first.surface, first.reading, first.base) || '';
  }

  root.JPDS = { toHiragana, groupTokens, furigana, kanaToRomaji, chunkRomaji, explain, explainParts, roles, ROLE_LABEL, PATTERNS, PATTERN_BY_ID, findPatterns, glossFor, gateRoles, splitPred, endingLabel,
    setLookup, endingSteps, coreMeaning };
  if (typeof module !== 'undefined') module.exports = root.JPDS;
})(typeof window !== 'undefined' ? window : globalThis);
