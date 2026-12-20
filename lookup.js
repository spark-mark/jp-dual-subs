// Word lookup that works like Yomitan's: try the longest stretch of text first, undo its
// conjugations with Yomitan's own Japanese rules (yomi/), and accept the first dictionary
// match whose word type fits (a verb ending only counts on a verb, etc.).
import {LanguageTransformer} from './yomi/language-transformer.js';
import {japaneseTransforms} from './yomi/japanese-transforms.js';

const NOUN = 1, VERB = 2, ADJ = 4;

// Yomitan's names for conjugation steps → plain English. Anything not listed shows Yomitan's name.
const FRIENDLY = {
  '-たい': 'want to', '-ます': 'polite', '-た': 'past', 'negative': 'not', '-ん': 'not', '-ぬ': 'not', '-ず': 'without',
  '-て': '-te', '-いる': '-ing', '-しまう': 'completely / oops', '-ちゃう': 'completely / oops', '-ちまう': 'completely / oops',
  '-ば': 'if', '-たら': 'if / when', '-たり': 'things like', 'potential': 'can', 'passive': 'is done to',
  'potential or passive': 'can / is done to', 'causative': 'make / let', 'short causative': 'make / let',
  'imperative': 'command', 'volitional': "let's", 'volitional slang': "let's", '-なさい': 'do it (firm)',
  '-そう': 'looks like', '-すぎる': 'too much', '-過ぎる': 'too much', '-まい': "won't", '-おく': 'in advance',
  '-げ': '-looking', '-がる': 'shows signs of', '-やがる': '(rude)', '-さ': '-ness', '-く': '(as adverb)',
  'imperative negative slang': "don't!", 'n-slang': '(slang)', 'kansai-ben': '(Kansai dialect)',
  '-ゃ': 'if (contraction)', '-ちゃ': 'if (contraction)', '-ねば': 'must', '-き': '(old form)',
  '-え': '(rough command)', '-む': '(old form)', '-ざる': 'not (formal)', '-んばかり': 'as if about to', '-んとする': 'about to',
  '-やしない': 'not at all', '-やしません': 'not at all', 'continuative': '',
};

function toHiragana(s) {
  return s.replace(/[\u30a1-\u30f6]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0x60));
}

export function createLookup(G) {
  const t = new LanguageTransformer();
  t.addDescriptor(japaneseTransforms);
  const V = t.getConditionFlagsFromConditionTypes(['v']);
  const A = t.getConditionFlagsFromConditionTypes(['adj-i']);
  const cache = new Map();

  function entry(key) { const e = G[key]; return e ? { gloss: e[0], mask: e[1] } : null; }

  // Longest match starting at text[0]. Returns {len, base, gloss, steps: [friendly…], rawSteps}
  function lookup(text, maxLen = 14) {
    const k = text.slice(0, maxLen);
    if (cache.has(k)) return cache.get(k);
    let found = null;
    for (let len = Math.min(text.length, maxLen); len > 0 && !found; len--) {
      const sub = text.slice(0, len);
      let best = null;
      for (const c of t.transform(sub)) {
        for (const key of new Set([c.text, toHiragana(c.text)])) {
          const e = entry(key);
          if (!e) continue;
          if (c.trace.length) {
            const okVerb = (c.conditions & V) && (e.mask & VERB);
            const okAdj = (c.conditions & A) && (e.mask & ADJ);
            if (!okVerb && !okAdj) continue;
          }
          if (!best || c.trace.length < best.trace.length) best = { key, e, trace: c.trace };
        }
      }
      if (best) {
        // Steps listed from the dictionary form outwards (起きる → -て → -いる → negative).
        const raw = best.trace.map(f => f.transform);
        found = {
          len, base: best.key, gloss: best.e.gloss, mask: best.e.mask, rawSteps: raw,
          steps: raw.map(s => (s in FRIENDLY ? FRIENDLY[s] : s)).filter(Boolean),
        };
      }
    }
    cache.set(k, found);
    if (cache.size > 5000) cache.clear();
    return found;
  }
  return lookup;
}
