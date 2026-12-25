/*
 * Words and figures — reading figures and number words back out of text.
 *
 * Finds figures (digits) and number-word expressions (خمسة آلاف دينار, five thousand dinars) in running Arabic and
 * English text and says exactly where each one is. It does not pair or judge them; wf-scan.js does that.
 * Every word it knows comes from wf-data.js, so whatever wf-words.js writes, this file reads back.
 *
 * Offsets are UTF-16 indexes into the caller's own string. Arabic is normalised one token at a time for lookup, so
 * an offset never has to be mapped back through a normalised copy of the text.
 *
 * UMD: module.exports under Node, self.WF.parse in a browser.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./wf-data.js'), require('./wf-words.js'));
  } else {
    root.WF = root.WF || {};
    root.WF.parse = factory(root.WF.data, root.WF.words);
  }
})(typeof self !== 'undefined' ? self : this, function (data, words) {
  'use strict';

  const AR = data.AR;
  const EN = data.EN;
  const CUR = data.CURRENCIES;
  const CODES = Object.keys(CUR);
  const own = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
  const POW = { 3: 10n ** 3n, 6: 10n ** 6n, 9: 10n ** 9n, 12: 10n ** 12n };

  // ---------------------------------------------------------------------------
  // Characters
  // ---------------------------------------------------------------------------

  const AR_FOLD = { 'أ': 'ا', 'إ': 'ا', 'آ': 'ا', 'ٱ': 'ا', 'ى': 'ي', 'ؤ': 'و', 'ئ': 'ي', 'ة': 'ه' };
  const AR_NORM_RE = /[\u064B-\u0652\u0670\u0640أإآٱىؤئة]/g;
  const AR_MARK_RE = /[\u064B-\u065F\u0670\u0640]/;

  // The comparison form of Arabic text: no diacritics or tatweel, one alif, ى→ي, ؤ→و, ئ→ي, ة→ه.
  function normalizeAr(str) {
    if (typeof str !== 'string') throw new TypeError('normalizeAr: expected a string');
    return str.replace(AR_NORM_RE, (c) => AR_FOLD[c] || '');
  }

  const isDigit = (c) => (c >= 48 && c <= 57) || (c >= 0x660 && c <= 0x669) || (c >= 0x6F0 && c <= 0x6F9);
  const LETTER_RE = /[\p{L}\p{M}]/u;
  const isLetterAt = (text, i) => i >= 0 && i < text.length && LETTER_RE.test(text[i]);

  // Spaces that sit inside a line: a run of number words continues across them, a tab (a table cell) does not.
  function isInlineSpace(c) {
    return c === 32 || c === 0xA0 || (c >= 0x2000 && c <= 0x200F) || (c >= 0x202A && c <= 0x202F) ||
      c === 0x205F || c === 0x2060 || (c >= 0x2066 && c <= 0x2069) || c === 0x061C || c === 0xFEFF;
  }
  function skipSpaces(text, i) {
    while (i < text.length && isInlineSpace(text.charCodeAt(i))) i++;
    return i;
  }
  function skipSpacesBack(text, i) {
    while (i > 0 && isInlineSpace(text.charCodeAt(i - 1))) i--;
    return i;
  }

  const OPEN = { '(': ')', '[': ']', '{': '}', '«': '»', '“': '”', '"': '"' };
  const CLOSERS = ')]}»”"';

  // ---------------------------------------------------------------------------
  // Arabic lexicon, built from wf-data.js. One map from normalised form to everything that form can be.
  // ---------------------------------------------------------------------------

  const LEX = new Map();
  function entry(form) {
    const key = normalizeAr(form);
    let e = LEX.get(key);
    if (!e) {
      e = { num: null, nouns: [], adjs: [], word: null };
      LEX.set(key, e);
    }
    return e;
  }
  function addNum(form, num) {
    const e = entry(form);
    if (!e.num) e.num = num;
    return e.num;
  }
  const pair = (v) => (Array.isArray(v) ? v : [v, v]);

  addNum(AR.zero, { kind: 'zero', value: 0 });
  // g: the gender a one or two after its noun agrees with, so سنتان اثنان (two cents) and سنتان اثنتان (two years)
  // can be told apart.
  addNum(AR.one.m, { kind: 'unit', value: 1, one: true, g: 'm' });
  addNum(AR.one.f, { kind: 'unit', value: 1, one: true, g: 'f' });
  // إحدى is a number only inside 11 or 21 … 91; on its own it means "one of" (إحدى الشركات).
  addNum(AR.oneInCompound.f, { kind: 'unit', value: 1, needsFollow: true });
  ['m', 'f'].forEach((g) => {
    addNum(AR.two[g][0], { kind: 'unit', value: 2, two: true, g: g });
    addNum(AR.two[g][1], { kind: 'unit', value: 2, two: true, obl: true, g: g });
    for (let v = 3; v <= 10; v++) addNum(AR.ones[g][v], { kind: 'unit', value: v });
  });
  addNum(AR.eightFemConstruct, { kind: 'unit', value: 8 });
  addNum('ثمانيا', { kind: 'unit', value: 8 });
  // The accusative with tanwin on the alif, as written after يملك، باع، دفع: تسعاً وأربعين حصة، ديناراً واحداً.
  // Never after ال, where الثلاثا and الاربعا are Tuesday and Wednesday written without their hamza.
  addNum('واحداً', { kind: 'unit', value: 1, one: true, g: 'm', acc: true, obl: true, noAl: true });
  [['ثلاثاً', 3], ['أربعاً', 4], ['خمساً', 5], ['ستاً', 6], ['سبعاً', 7], ['تسعاً', 9], ['عشراً', 10]].forEach(([w, v]) => {
    addNum(w, { kind: 'unit', value: v, acc: true, obl: true, noAl: true });
  });
  // The first word of 11 and 12 (أحد عشر، اثنا عشر، اثنتي عشرة) is a number only before عشر / عشرة.
  ['m', 'f'].forEach((g) => {
    [11, 12].forEach((t) => {
      pair(AR.teens[g][t]).forEach((form, k) => {
        addNum(form.split(' ')[0], { kind: 'unit', value: t - 10, teenOnly: true, obl: k === 1 && t === 12 });
      });
    });
  });
  Object.keys(AR.tens).forEach((v) => {
    addNum(AR.tens[v][0], { kind: 'ten', value: Number(v) });
    addNum(AR.tens[v][1], { kind: 'ten', value: Number(v), obl: true });
  });
  Object.keys(AR.hundreds).forEach((sp) => {
    const H = AR.hundreds[sp];
    Object.keys(H).forEach((v) => {
      const value = Number(v);
      if (value === 200) {
        ['free', 'construct'].forEach((kind) => {
          addNum(H[200][kind][0], { kind: 'hundred', value: 200 });
          addNum(H[200][kind][1], { kind: 'hundred', value: 200, obl: true });
        });
      } else addNum(H[v], { kind: 'hundred', value: value });
    });
  });
  // The older spelling of 300, and the other spellings of 800 met in drafts: ثمانيمائة written as one word, and
  // ثمنمائة with its alif dropped as in ثلثمائة.
  ['ثلثمائة', 'ثلثمئة'].forEach((w) => addNum(w, { kind: 'hundred', value: 300 }));
  ['ثمانيمائة', 'ثمانيمئة', 'ثمنمائة', 'ثمنمئة'].forEach((w) => addNum(w, { kind: 'hundred', value: 800 }));

  // Scale words. form: s singular, d dual, dc dual in construct, p plural. The tanwin singular (ألفاً) normalises
  // to the same letters as the dual in construct (ألفا); amb marks that form, and the token's own tanwin or its
  // context settles it.
  AR.scales.forEach((S) => {
    addNum(S.s, { kind: 'scale', exp: S.exp, form: 's' });
    addNum(S.d[0], { kind: 'scale', exp: S.exp, form: 'd' });
    addNum(S.d[1], { kind: 'scale', exp: S.exp, form: 'd', obl: true });
    addNum(S.dc[0], { kind: 'scale', exp: S.exp, form: 'dc' });
    addNum(S.dc[1], { kind: 'scale', exp: S.exp, form: 'dc', obl: true });
    addNum(S.p, { kind: 'scale', exp: S.exp, form: 'p' });
    const a = addNum(S.a, { kind: 'scale', exp: S.exp, form: 's' });
    if (a.form === 'dc') a.amb = true;
  });
  addNum('ألوف', { kind: 'scale', exp: 3, form: 'p' });
  addNum('بليون', { kind: 'scale', exp: 9, form: 's' });
  addNum('بليونان', { kind: 'scale', exp: 9, form: 'd' });
  addNum('بليونين', { kind: 'scale', exp: 9, form: 'd', obl: true });
  addNum('بلايين', { kind: 'scale', exp: 9, form: 'p' });
  ['نصف', 'ربع', 'ثلث', 'ثلثا', 'ثلثي', 'أرباع'].forEach((w) => addNum(w, { kind: 'fraction', value: 0 }));

  // The masculine and feminine stems of the ordinals 11th … 99th (الحادي عشر، الخامسة عشرة، الثالث والعشرون),
  // from the day ordinals in wf-data.js. The عشر or the joined ten after one of them is part of an ordinal.
  const AR_ORDINAL_STEMS = new Set();
  [11].concat([2, 3, 4, 5, 6, 7, 8, 9]).forEach((v) => {
    const stem = normalizeAr(data.CAL.arDayOrdinal[v].split(' ')[0]).replace(/^ال/, '');
    AR_ORDINAL_STEMS.add(stem);
    AR_ORDINAL_STEMS.add(stem + 'ه');
  });

  entry(AR.point).word = 'point';
  entry(AR.only.before).word = 'only';
  entry(AR.only.after.split(' ')[0]).word = 'la';
  entry(AR.only.after.split(' ')[1]).word = 'ghayr';
  entry(AR.and).word = 'and';
  entry('في').word = 'fi';
  Object.keys(AR.percent).forEach((sp) => { entry(AR.percent[sp]).word = 'percent'; });
  // "في المائة": the second word, as a whole token.
  const AR_PERCENT_AFTER_FI = new Set(Object.keys(AR.hundreds).map((sp) => normalizeAr('ال' + AR.hundreds[sp][100])));

  // Nouns. family = key in data.AR_NOUN, or the id in data.NOUNS for a counted thing.
  const FAMILY_OF = new Map();
  Object.keys(data.AR_NOUN).forEach((k) => FAMILY_OF.set(data.AR_NOUN[k], k));
  const ADJ_OF = new Map();
  Object.keys(data.AR_ADJ).forEach((k) => ADJ_OF.set(data.AR_ADJ[k], k));

  function addNounForms(n, family, nounId) {
    const push = (form, f, obl) => entry(form).nouns.push({ family: family, nounId: nounId, form: f, obl: obl });
    push(n.s, 's', false);
    if (n.inv) return;
    push(n.d[0], 'd', false);
    push(n.d[1], 'd', true);
    push(n.p, 'p', false);
    push(n.a, 'a', false);
  }
  function addAdjForms(a, key) {
    const push = (form, obl) => entry(form).adjs.push({ adj: key, obl: obl });
    push(a.s, false);
    push(a.d[0], false);
    push(a.d[1], true);
    push(a.p, false);
    push(a.a, false);
  }
  Object.keys(data.AR_NOUN).forEach((k) => addNounForms(data.AR_NOUN[k], k, null));
  Object.keys(data.AR_ADJ).forEach((k) => addAdjForms(data.AR_ADJ[k], k));
  Object.keys(data.NOUNS).forEach((id) => {
    const n = data.NOUNS[id];
    addNounForms(n.ar, id, id);
    // Aliases carry no form labels. An alias that is another alias (or the singular) plus ان / ين is its dual,
    // and the one it is built on is a singular, so عام واحد and عامين read as 1 and 2; the rest count nothing.
    const list = (n.aliases.ar || []).map((w) => normalizeAr(w));
    const stems = new Set(list.concat([normalizeAr(n.ar.s)]));
    const duals = new Set();
    list.forEach((w) => {
      const m = /^(.+)(ان|ين)$/.exec(w);
      if (m && stems.has(m[1]) && m[1] !== w) duals.add(w);
    });
    list.forEach((w) => {
      const isStem = list.some((x) => x === w + 'ان' || x === w + 'ين');
      const form = duals.has(w) ? 'd' : isStem ? 's' : 'alias';
      entry(w).nouns.push({ family: id, nounId: id, form: form, obl: form === 'd' && /ين$/.test(w) });
    });
  });

  // Which families are main currency units and which are sub-units, and which adjectives go with which noun.
  const MAIN_FAMILIES = new Set();
  const SUB_FAMILIES = new Set();
  const ADJ_FAMILIES = new Map();
  const addAdjFamily = (adjKey, family) => {
    if (!ADJ_FAMILIES.has(adjKey)) ADJ_FAMILIES.set(adjKey, new Set());
    ADJ_FAMILIES.get(adjKey).add(family);
  };
  CODES.forEach((code) => {
    const c = CUR[code].ar;
    MAIN_FAMILIES.add(FAMILY_OF.get(c.main));
    SUB_FAMILIES.add(FAMILY_OF.get(c.sub));
    if (c.adj) addAdjFamily(ADJ_OF.get(c.adj), FAMILY_OF.get(c.main));
  });
  Object.keys(data.NOUNS).forEach((id) => {
    if (data.NOUNS[id].ar.adj) addAdjFamily(ADJ_OF.get(data.NOUNS[id].ar.adj), id);
  });

  // Currency codes that an Arabic main noun (and adjective) or sub-unit noun can stand for.
  function arMainCodes(family, adjKey) {
    return CODES.filter((code) => {
      const c = CUR[code].ar;
      return FAMILY_OF.get(c.main) === family && (!adjKey || (c.adj && ADJ_OF.get(c.adj) === adjKey));
    });
  }
  function arSubCodes(family) {
    return CODES.filter((code) => FAMILY_OF.get(CUR[code].ar.sub) === family);
  }
  const intersect = (a, b) => a.filter((x) => b.indexOf(x) >= 0);
  // The sub-units in one main unit when every currency still possible agrees, else null.
  function perOf(codes) {
    if (!codes.length) return null;
    const per = CUR[codes[0]].per;
    return codes.every((c) => CUR[c].per === per) ? per : null;
  }
  function familyOfCodes(codes, part) {
    if (!codes.length) return null;
    const f = FAMILY_OF.get(CUR[codes[0]].ar[part]);
    return codes.every((c) => FAMILY_OF.get(CUR[c].ar[part]) === f) ? f : null;
  }

  // ---------------------------------------------------------------------------
  // English lexicon
  // ---------------------------------------------------------------------------

  const EN_NUM = new Map();
  EN.ones.forEach((w, v) => {
    EN_NUM.set(w, v === 0 ? { kind: 'zero', value: 0 } : { kind: v < 10 ? 'unit' : 'teen', value: v });
  });
  Object.keys(EN.tens).forEach((v) => EN_NUM.set(EN.tens[v], { kind: 'ten', value: Number(v) }));
  EN_NUM.set(EN.hundred, { kind: 'hundred', value: 100 });
  EN.scales.forEach((S) => EN_NUM.set(S.word, { kind: 'scale', exp: S.exp }));
  // Common misspellings: read for their value, but flagged, so the checker asks a person to look.
  [['fourty', 'ten', 40], ['ninty', 'ten', 90], ['nintey', 'ten', 90], ['forteen', 'teen', 14],
    ['fiveteen', 'teen', 15], ['eightteen', 'teen', 18]].forEach(([w, kind, value]) => {
    EN_NUM.set(w, { kind: kind, value: value, unk: true });
  });
  EN_NUM.set('hundered', { kind: 'hundred', value: 100, unk: true });
  EN_NUM.set('thousend', { kind: 'scale', exp: 3, unk: true });
  ['half', 'halves', 'quarter', 'quarters', 'third', 'thirds'].forEach((w) => EN_NUM.set(w, { kind: 'fraction', value: 0 }));

  // English phrases are matched on the text itself: they hold dots, symbols and spaces (U.S. Dollars, sq. m, US$).
  const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const phraseKey = (s) => s.toLowerCase().replace(/[\s\u00A0]+/g, ' ');
  function phraseRegexes(list) {
    const alts = list.slice().sort((a, b) => b.length - a.length)
      .map((p) => escapeRe(p).replace(/ /g, '[\\s\\u00A0]+'));
    const body = '(?:' + alts.join('|') + ')';
    // First and last characters of every phrase, in both cases: most positions fail on one look-up, before any
    // regular expression runs.
    const ends = (last) => new Set(list.map((p) => p[last ? p.length - 1 : 0])
      .flatMap((c) => [c.toLowerCase(), c.toUpperCase()]));
    return { fwd: new RegExp(body, 'iy'), back: new RegExp(body + '$', 'i'), first: ends(false), last: ends(true) };
  }

  // Currency names and marks: main units, short names, sub-units, aliases (Latin, symbols and Arabic abbreviations).
  const CUR_INFO = new Map();
  function addCur(phrase, code, role) {
    const key = phraseKey(phrase);
    if (!CUR_INFO.has(key)) CUR_INFO.set(key, { main: [], sub: [] });
    const info = CUR_INFO.get(key);
    if (info[role].indexOf(code) < 0) info[role].push(code);
  }
  CODES.forEach((code) => {
    const c = CUR[code];
    c.en.main.concat(c.en.short).forEach((p) => addCur(p, code, 'main'));
    c.en.sub.forEach((p) => addCur(p, code, 'sub'));
    c.aliases.forEach((p) => addCur(p, code, 'main'));
  });
  const CUR_RE = phraseRegexes(Array.from(CUR_INFO.keys()));

  const NOUN_INFO = new Map();
  data.NOUN_ORDER.forEach((id) => {
    const n = data.NOUNS[id];
    n.en.concat(n.aliases.en || []).forEach((p) => {
      const key = phraseKey(p);
      if (!NOUN_INFO.has(key)) NOUN_INFO.set(key, id);
    });
  });
  const NOUN_RE = phraseRegexes(Array.from(NOUN_INFO.keys()));

  const PERCENT_RE = phraseRegexes(EN.percentAliases.concat(['٪']).concat(Object.keys(AR.percent).map((sp) => AR.percent[sp]))
    .concat(Object.keys(AR.hundreds).map((sp) => 'في ال' + AR.hundreds[sp][100])));

  // A phrase from one of the tables above starting exactly at pos, not running on into a letter, or null.
  function matchAt(re, text, pos) {
    if (!re.first.has(text[pos])) return null;
    re.fwd.lastIndex = pos;
    const m = re.fwd.exec(text);
    if (!m) return null;
    const end = pos + m[0].length;
    if (isLetterAt(text, end - 1) && isLetterAt(text, end)) return null;
    return { end: end, key: phraseKey(m[0]) };
  }
  // A phrase ending exactly at pos, not glued to a letter before it.
  function matchBefore(re, text, pos) {
    if (!re.last.has(text[pos - 1])) return null;
    const from = Math.max(0, pos - 40);
    const m = re.back.exec(text.slice(from, pos));
    if (!m) return null;
    const start = pos - m[0].length;
    if (isLetterAt(text, start) && isLetterAt(text, start - 1)) return null;
    return { start: start, key: phraseKey(m[0]) };
  }

  // ---------------------------------------------------------------------------
  // Skip ranges
  // ---------------------------------------------------------------------------

  // The caller's ranges, cleaned, sorted and merged so one forward pass can test them.
  function skipRanges(opts, length) {
    const list = opts && Array.isArray(opts.skip) ? opts.skip : [];
    const out = [];
    list.forEach((r) => {
      if (!r || typeof r !== 'object') return;
      const s = Number(r.start);
      const e = Number(r.end);
      if (Number.isFinite(s) && Number.isFinite(e) && e > s) out.push({ start: Math.max(0, s), end: Math.min(length, e) });
    });
    out.sort((a, b) => a.start - b.start);
    const merged = [];
    out.forEach((r) => {
      const last = merged[merged.length - 1];
      if (last && r.start <= last.end) last.end = Math.max(last.end, r.end);
      else merged.push(r);
    });
    return merged;
  }

  // ---------------------------------------------------------------------------
  // Figures
  // ---------------------------------------------------------------------------

  const DG = '0-9\\u0660-\\u0669\\u06F0-\\u06F9';
  // A candidate: digits, with group separators (a no-break or thin space only before exactly three digits) and the
  // joiners of references, decimals and slash notation between digits. Each candidate is then judged as a whole.
  const FIG_RE = new RegExp('[' + DG + ']+(?:[\\u00A0\\u202F\\u2009][' + DG + ']{3}(?![' + DG + '])|' +
    '[,\\u066C\\u060C.\\u066B/\\\\:\\-][' + DG + ']+)*', 'g');
  const INT_PART = '(\\d{1,3}(?:[,\\u066C\\u060C\\u00A0\\u202F\\u2009]\\d{3})+|\\d+)';
  const FIG_PLAIN = new RegExp('^' + INT_PART + '(?:[.\\u066B](\\d+))?$');
  const FIG_SLASH = new RegExp('^' + INT_PART + '\\/(\\d{3})$');
  const AR_WORD_Y = /[\u0620-\u065F\u0670-\u06D3\u06D5]+/y;
  const BULLETS = '•·◦▪▫●○■□‣⁃∙*-–—►▶✓';

  // A currency mark ending at pos, with at most one space between it and the figure.
  function markBefore(text, pos, minStart) {
    let p = pos;
    if (p > 0 && isInlineSpace(text.charCodeAt(p - 1))) p--;
    const m = matchBefore(CUR_RE, text, p);
    if (!m || m.start < minStart) return null;
    const info = CUR_INFO.get(m.key);
    if (!info || !info.main.length) return null;
    return { start: m.start, end: p, codes: info.main, sub: null };
  }

  // A currency mark starting at pos (after at most one space): an alias or English name, or an Arabic currency noun
  // with its adjective. A sub-unit name (500 فلس, 50 Cents) comes back with sub set and no codes: the figure then
  // counts sub-units, which the caller must know before comparing it with anything.
  function markAfter(text, pos) {
    let p = pos;
    if (p < text.length && isInlineSpace(text.charCodeAt(p))) p++;
    const m = matchAt(CUR_RE, text, p);
    if (m) {
      const info = CUR_INFO.get(m.key);
      if (info.main.length) return { start: p, end: m.end, codes: info.main, sub: null };
      return { start: p, end: m.end, codes: [], sub: familyOfCodes(info.sub, 'sub') };
    }
    AR_WORD_Y.lastIndex = p;
    const w = AR_WORD_Y.exec(text);
    if (!w) return null;
    const e = LEX.get(normalizeAr(w[0]));
    if (!e || !e.nouns.length || e.nouns.some((r) => r.nounId)) return null;
    const main = e.nouns.find((r) => MAIN_FAMILIES.has(r.family));
    if (!main) {
      const sub = e.nouns.find((r) => SUB_FAMILIES.has(r.family));
      return sub ? { start: p, end: p + w[0].length, codes: [], sub: sub.family } : null;
    }
    let end = p + w[0].length;
    let adjKey = null;
    let q = end;
    if (q < text.length && isInlineSpace(text.charCodeAt(q))) q++;
    AR_WORD_Y.lastIndex = q;
    const w2 = AR_WORD_Y.exec(text);
    if (w2) {
      const e2 = LEX.get(normalizeAr(w2[0]));
      const ad = e2 && e2.adjs.find((a) => ADJ_FAMILIES.has(a.adj) && ADJ_FAMILIES.get(a.adj).has(main.family));
      if (ad) {
        adjKey = ad.adj;
        end = q + w2[0].length;
      }
    }
    return { start: p, end: end, codes: arMainCodes(main.family, adjKey), sub: null };
  }

  // The end of a percent sign or percent words after pos (at most one space between), or -1.
  function percentAfter(text, pos) {
    let p = pos;
    if (p < text.length && isInlineSpace(text.charCodeAt(p))) p++;
    const m = matchAt(PERCENT_RE, text, p);
    return m ? m.end : -1;
  }

  // One candidate judged in its context; null when it is not a figure.
  function readFigure(text, s, e, raw, minStart) {
    const latin = words.toLatinDigits(raw);
    let mm = FIG_PLAIN.exec(latin);
    let slash = false;
    if (!mm) {
      mm = FIG_SLASH.exec(latin);
      if (!mm) return null; // references (02/2015/1234/9, 10:30, 2025-26), section numbers (1.2.3), bad grouping
      slash = true;
    }
    const digits = mm[1].replace(/[^0-9]/g, '');
    if (digits.length > 15 || (digits.length > 1 && digits[0] === '0')) return null;

    // Glued to a letter (A12, 25th, م3, B-14) it is part of a code, unless the letter ends a currency mark (BHD12).
    let glued = null;
    if (isLetterAt(text, s - 1)) {
      glued = markBefore(text, s, minStart);
      if (!glued || glued.end !== s) return null;
    } else if ('-/\\'.indexOf(text[s - 1]) >= 0 && isLetterAt(text, s - 2)) return null;
    let after = e;
    if (text[e] === '/' && (text[e + 1] === '-' || text[e + 1] === '=')) after = e + 2; // "500/-": no fils
    if (after === e && isLetterAt(text, e)) {
      const ma = markAfter(text, e);
      if (!ma || ma.start !== e || glued) return null;
      glued = ma;
    } else if (after === e && '-/\\'.indexOf(text[e]) >= 0 && isLetterAt(text, e + 1)) return null;

    let outerStart = s;
    let outerEnd = after;
    let percent = false;
    const pa = glued ? -1 : percentAfter(text, after);
    if (pa >= 0) {
      percent = true;
      outerEnd = pa;
    } else if (text[s - 1] === '%' || text[s - 1] === '٪') {
      percent = true;
      outerStart = s - 1;
    }
    let mark = glued;
    if (!mark && !percent) mark = markBefore(text, s, minStart) || markAfter(text, after);
    if (slash && !(mark && mark.codes.length)) return null; // 500/750 with no currency: a reference or a fraction
    if (mark) {
      outerStart = Math.min(outerStart, mark.start);
      outerEnd = Math.max(outerEnd, mark.end);
    }

    const a = skipSpacesBack(text, outerStart) - 1;
    const b = skipSpaces(text, outerEnd);
    const frac = mm[2] || '';
    const currency = mark && mark.codes.length === 1 ? mark.codes[0] : null;
    const v = Number(digits);
    return {
      start: s, end: e, raw: raw,
      int: digits, frac: frac, percent: percent, currency: currency,
      outerStart: outerStart, outerEnd: outerEnd,
      bracketed: a >= 0 && own(OPEN, text[a]) && text[b] === OPEN[text[a]],
      yearLike: /^\d{4}$/.test(latin) && !mark && !percent && v >= 1900 && v <= 2100,
      listMarker: false,
      subUnit: mark && mark.sub ? mark.sub : null
    };
  }

  // An item number: first on its line (after spaces, bullets or one opening bracket), then . ) - – / or a closing
  // bracket and a space, or alone in the line's first cell. Only small plain whole numbers are item numbers, so an
  // amount standing first in a table row is still an amount.
  function isListMarker(text, f, lineStart) {
    if (f.frac || f.percent || f.outerStart !== f.start || f.outerEnd !== f.end || f.raw.length > 3 ||
      !/^\d+$/.test(words.toLatinDigits(f.raw))) return false;
    let opened = false;
    for (let i = f.start - 1; i >= lineStart; i--) {
      const ch = text[i];
      const c = ch.charCodeAt(0);
      if (isInlineSpace(c) || c === 9 || BULLETS.indexOf(ch) >= 0) continue;
      if (own(OPEN, ch) && !opened) {
        opened = true;
        continue;
      }
      return false;
    }
    const j = skipSpaces(text, f.end);
    if (j >= text.length || text[j] === '\n' || text[j] === '\r' || text[j] === '\t') return true;
    const c = text[f.end];
    if ('.)-–/'.indexOf(c) < 0 && CLOSERS.indexOf(c) < 0) return false;
    const n = text.charCodeAt(f.end + 1);
    return f.end + 1 >= text.length || n === 9 || n === 10 || n === 13 || isInlineSpace(n);
  }

  function findFigures(text, opts) {
    if (typeof text !== 'string') return [];
    const skips = skipRanges(opts, text.length);
    const out = [];
    let si = 0;
    let lineStart = 0;
    let scanned = 0;
    let prevOuterEnd = 0;
    FIG_RE.lastIndex = 0;
    let m;
    while ((m = FIG_RE.exec(text))) {
      const s = m.index;
      const e = s + m[0].length;
      while (si < skips.length && skips[si].end <= s) si++;
      if (si < skips.length && skips[si].start < e) continue;
      const f = readFigure(text, s, e, m[0], prevOuterEnd);
      if (!f) continue;
      for (; scanned < s; scanned++) {
        const c = text.charCodeAt(scanned);
        if (c === 10 || c === 13) lineStart = scanned + 1;
      }
      f.listMarker = isListMarker(text, f, lineStart);
      out.push(f);
      prevOuterEnd = f.outerEnd;
    }
    return out;
  }

  // ---------------------------------------------------------------------------
  // Tokens for number words
  // ---------------------------------------------------------------------------

  const TOKEN_RE = /[\u0620-\u065F\u0670-\u06D3\u06D5]+|[A-Za-z\u00C0-\u024F]+(?:['’-][A-Za-z\u00C0-\u024F]+)*/g;

  // What lies between two tokens: only spaces ('space'), spaces and one comma ('comma'), or anything else.
  function gapKind(text, a, b) {
    let comma = false;
    for (let i = a; i < b; i++) {
      const c = text.charCodeAt(i);
      if (isInlineSpace(c)) continue;
      if (c === 44 && !comma) {
        comma = true;
        continue;
      }
      return 'break';
    }
    return comma ? 'comma' : 'space';
  }

  // Word tokens with what separates each from the one before. A token inside a skip range is dropped and breaks
  // whatever was being read, so a date never lends a word to an amount.
  function tokenize(text, skips) {
    const toks = [];
    let si = 0;
    let prevEnd = 0;
    let broken = true;
    TOKEN_RE.lastIndex = 0;
    let m;
    while ((m = TOKEN_RE.exec(text))) {
      const s = m.index;
      const e = s + m[0].length;
      while (si < skips.length && skips[si].end <= s) si++;
      if (si < skips.length && skips[si].start < e) {
        broken = true;
        continue;
      }
      const c = m[0].charCodeAt(0);
      toks.push({ s: s, e: e, raw: m[0], ar: c >= 0x620 && c <= 0x6FF, gap: broken ? 'break' : gapKind(text, prevEnd, s), an: undefined });
      broken = false;
      prevEnd = e;
    }
    return toks;
  }

  const near = (T, i) => i < T.length && T[i].gap === 'space';
  function tokFrom(T, from, pos) {
    while (from < T.length && T[from].s < pos) from++;
    return from;
  }
  function spacesOnly(text, a, b) {
    for (let i = a; i < b; i++) if (!isInlineSpace(text.charCodeAt(i))) return false;
    return true;
  }

  // ---------------------------------------------------------------------------
  // Arabic tokens
  // ---------------------------------------------------------------------------

  // Drafts repeat the same few hundred words; analysing each spelling once keeps a long draft fast.
  const AR_CACHE = new Map();
  function analyzeAr(raw) {
    let a = AR_CACHE.get(raw);
    if (a) return a;
    a = computeAr(raw);
    if (AR_CACHE.size >= 50000) AR_CACHE.clear();
    AR_CACHE.set(raw, a);
    return a;
  }

  // Where the text after a leading و / ف starts in the raw token: past the letter and any marks on it.
  function afterFirstLetter(raw) {
    let i = 0;
    while (i < raw.length && AR_MARK_RE.test(raw[i])) i++;
    i++;
    while (i < raw.length && AR_MARK_RE.test(raw[i])) i++;
    return i;
  }

  // The lexicon entry for a token, trying the whole token first and then without its proclitics, so واحد stays 1
  // while وخمسمائة, بخمسين, الثلاثين and وبالخمسة are found. joined = a و / ف was taken off.
  function computeAr(raw) {
    const n = normalizeAr(raw);
    const tanwin = raw.indexOf('\u064B') >= 0;
    const found = (e, joined, al) => ({ e: e || null, joined: joined, al: al, tanwin: tanwin,
      joinOff: joined ? afterFirstLetter(raw) : 0 });
    // وأحد (and one, in وأحد عشر) folds to the letters of واحد; the hamza says the و is the conjunction.
    if (/^[وف][\u064B-\u065F\u0670\u0640]*[أإآ]/.test(raw)) {
      const e1 = LEX.get(n.slice(1));
      if (e1) return found(e1, true, false);
    }
    let e = LEX.get(n);
    if (e) return found(e, false, false);
    let s = n;
    let joined = false;
    if (s.length > 1 && (s[0] === 'و' || s[0] === 'ف')) {
      s = s.slice(1);
      joined = true;
      if ((e = LEX.get(s))) return found(e, true, false);
    }
    let ll = false;
    if (s.length > 1 && (s[0] === 'ب' || s[0] === 'ل' || s[0] === 'ك')) {
      ll = s[0] === 'ل' && s[1] === 'ل'; // للخمسة = ل + الخمسة, its alif dropped
      s = s.slice(1);
      if ((e = LEX.get(s))) return found(e, joined, false);
    }
    if (s.length > 2 && s[0] === 'ا' && s[1] === 'ل') {
      if ((e = LEX.get(s.slice(2)))) return found(e, joined, true);
    } else if (ll && s.length > 1) {
      if ((e = LEX.get(s.slice(1)))) return found(e, joined, true);
    }
    return found(null, joined, false);
  }

  function A(T, i) {
    const t = T[i];
    if (!t || !t.ar) return null;
    if (t.an === undefined) t.an = analyzeAr(t.raw);
    return t.an;
  }
  function arWord(T, i) {
    const a = A(T, i);
    return a && a.e && !a.joined ? a.e.word : null;
  }

  // عشر / عشرة written straight after a unit, making 11 … 19.
  function arTailAt(T, i) {
    if (!near(T, i)) return false;
    const a = A(T, i);
    return !!(a && a.e && a.e.num && !a.joined && a.e.num.kind === 'unit' && a.e.num.value === 10);
  }
  // مائة written as its own word after a unit 3 … 9: ثلاث مائة.
  function arHundredAt(T, i) {
    if (!near(T, i)) return false;
    const a = A(T, i);
    return !!(a && a.e && a.e.num && !a.joined && a.e.num.kind === 'hundred' && a.e.num.value === 100);
  }
  // The token a و joins on to the one before, whether written on (وخمسة) or apart (و خمسة): its index, or -1.
  function joinedAt(T, i) {
    if (!near(T, i)) return -1;
    const a = A(T, i);
    if (!a) return -1;
    if (a.joined) return i;
    if (a.e && a.e.word === 'and' && near(T, i + 1)) {
      const b = A(T, i + 1);
      if (b && !b.joined) return i + 1;
    }
    return -1;
  }
  function joinedTenAt(T, i) {
    const j = joinedAt(T, i);
    const a = j >= 0 ? A(T, j) : null;
    return !!(a && a.e && a.e.num && a.e.num.kind === 'ten');
  }

  // The number a token stands for here, or null. Some forms are numbers only in company: أحد and اثنا only before
  // عشر, إحدى only before عشرة or a joined ten.
  function arNumAt(T, i) {
    const a = A(T, i);
    if (!a || !a.e || !a.e.num) return null;
    const n = a.e.num;
    if (a.al && n.kind === 'unit' && n.value === 2) return null; // الاثنين is Monday far more often than "the two"
    if (a.al && n.noAl) return null;
    // أحد is also the classical 1 of 21 … 91 (أحد وعشرون), but الأحد before a joined ten is not.
    if (n.teenOnly && !arTailAt(T, i + 1) && !(n.value === 1 && !a.al && joinedTenAt(T, i + 1))) return null;
    if (n.needsFollow && !arTailAt(T, i + 1) && !joinedTenAt(T, i + 1)) return null;
    return n;
  }
  // A word with no reading of its own here: not a number, not a known noun, not one of the small words.
  function arUnread(T, j) {
    const a = A(T, j);
    if (!a) return false;
    return !a.e;
  }
  // An ordinal stem (الخامس، الحادية، والثالث) at token j.
  function arOrdinalStemAt(T, j) {
    const t = T[j];
    if (!t || !t.ar) return false;
    let s = normalizeAr(t.raw);
    if (s.length > 3 && (s[0] === 'و' || s[0] === 'ف')) s = s.slice(1);
    if (s.length > 3 && (s[0] === 'ب' || s[0] === 'ل' || s[0] === 'ك')) s = s.slice(1);
    if (s.startsWith('ال')) s = s.slice(2);
    else if (s.startsWith('ل')) s = s.slice(1);
    return AR_ORDINAL_STEMS.has(s);
  }
  // The second half of an ordinal 11th … 99th at token i: عشر / عشرة, or a ten joined by و, after an ordinal stem
  // (الخامس عشر، الثالث والعشرون، الحادية و العشرين). Read as a cardinal it would be 10 or the ten alone.
  function arOrdinalTailAt(T, i) {
    if (!near(T, i) || i === 0) return false;
    const a = A(T, i);
    if (!a || !a.e) return false;
    const n = a.e.num;
    if (n && !a.joined && n.kind === 'unit' && n.value === 10) return arOrdinalStemAt(T, i - 1);
    if (n && a.joined && n.kind === 'ten') return arOrdinalStemAt(T, i - 1);
    if (n && !a.joined && n.kind === 'ten' && i >= 2 && near(T, i - 1) && arWord(T, i - 1) === 'and') {
      return arOrdinalStemAt(T, i - 2);
    }
    return false;
  }
  function joinedNumAt(T, i) {
    const j = joinedAt(T, i);
    return j >= 0 && arNumAt(T, j) ? j : -1;
  }
  // A fraction word or a bare plural scale (آلاف الدنانير) never starts a number.
  const arStarts = (n) => n.kind !== 'fraction' && !(n.kind === 'scale' && n.form === 'p');

  // ---------------------------------------------------------------------------
  // Evaluating a run of number words (both languages)
  // ---------------------------------------------------------------------------

  const H_SLOT = 1;
  const T_SLOT = 2;
  const U_SLOT = 4;
  function newRun() {
    return { total: 0n, group: 0, mask: 0, lastExp: 99, lastMult: 0, repeated: false, uncertain: null, obl: false,
      zero: false, count: 0 };
  }
  function flag(st, code) {
    if (!st.uncertain) st.uncertain = code;
  }
  // Units, tens and hundreds add up within a group; each place may be filled once, hundreds first. Arabic puts
  // the unit before the ten (خمسة وعشرون); English puts the ten first.
  function addToGroup(st, v, kind, en) {
    const m = st.mask;
    if (kind === 'hundred') {
      if (m) flag(st, 'ORDER');
      st.mask |= H_SLOT;
    } else if (kind === 'ten') {
      if ((m & T_SLOT) || (en && (m & U_SLOT))) flag(st, 'ORDER');
      st.mask |= T_SLOT;
    } else if (kind === 'teen') {
      if (m & (T_SLOT | U_SLOT)) flag(st, 'ORDER');
      st.mask |= T_SLOT | U_SLOT;
    } else {
      if (m & U_SLOT) flag(st, 'ORDER');
      st.mask |= U_SLOT;
    }
    st.group += v;
  }
  // Scales come largest first. The one exception is the scale said again for a group ending in 01 or 02:
  // مائة ألف وألف (101,000), مائة ألف وألفان (102,000).
  function addScale(st, exp, mult, joined) {
    if (st.group >= 1000) flag(st, 'ORDER');
    if (exp < st.lastExp) {
      st.lastExp = exp;
      st.lastMult = mult;
      st.repeated = false;
    } else if (exp === st.lastExp && joined && !st.repeated && st.group === 0 && mult <= 2 && st.lastMult % 100 === 0) {
      st.repeated = true;
    } else flag(st, 'ORDER');
    st.total += BigInt(mult) * POW[exp];
    st.group = 0;
    st.mask = 0;
  }

  function arScale(st, n, a, joined, T, k) {
    let form = n.form;
    // ألفا without tanwin and with nothing multiplying it is two thousand in construct (ألفا دينار); with tanwin,
    // after a multiplier, or before a joined number it is the singular (عشرون ألفا وخمسمائة).
    if (n.amb) form = a.tanwin || st.group !== 0 || joinedNumAt(T, k + 1) >= 0 ? 's' : 'dc';
    let mult;
    if (form === 'd' || form === 'dc') {
      if (st.group !== 0) flag(st, 'ORDER');
      mult = 2;
    } else {
      // A joined scale stands alone (… وألف); a group before it would have to be its multiplier, written without و.
      if ((form === 'p' && st.group === 0) || (joined && st.group !== 0)) flag(st, 'ORDER');
      mult = st.group || 1;
    }
    addScale(st, n.exp, mult, joined);
  }

  // A run of Arabic number words from token i (arNumAt(T, i) starts one). Between number tokens, a joined token
  // continues the run, and so do عشر after a unit, مائة after a unit, a scale word and a fraction word.
  function readArRun(T, i) {
    const st = newRun();
    let k = i;
    let joined = false;
    let last = i;
    for (;;) {
      const n = arNumAt(T, k);
      if (n.obl) st.obl = true;
      let used = 1;
      if (n.kind === 'unit') {
        if (n.value <= 9 && arTailAt(T, k + 1)) {
          addToGroup(st, 10 + n.value, 'teen', false);
          used = 2;
        } else if (n.value >= 3 && n.value <= 9 && arHundredAt(T, k + 1)) {
          addToGroup(st, n.value * 100, 'hundred', false);
          used = 2;
        } else addToGroup(st, n.value, n.value === 10 ? 'teen' : 'unit', false);
      } else if (n.kind === 'ten' || n.kind === 'hundred') addToGroup(st, n.value, n.kind, false);
      else if (n.kind === 'zero') st.zero = true;
      else if (n.kind === 'fraction') flag(st, 'FRACTION_WORD');
      else arScale(st, n, A(T, k), joined, T, k);
      st.count++;
      last = k + used - 1;
      k += used;
      const j = joinedNumAt(T, k);
      if (j >= 0) {
        k = j;
        joined = true;
        continue;
      }
      if (near(T, k)) {
        const nk = arNumAt(T, k);
        if (nk && !A(T, k).joined && (nk.kind === 'scale' || nk.kind === 'fraction')) {
          joined = false;
          continue;
        }
      }
      break;
    }
    if (st.zero && st.count > 1) flag(st, 'ORDER');
    st.total += BigInt(st.group);
    return { value: st.total, next: k, last: last, uncertain: st.uncertain, obl: st.obl };
  }

  // Digits after فاصلة: each صفر is a 0, then one whole number.
  function readArDecimal(T, k) {
    let digits = '';
    let j = k;
    let last = -1;
    let run = null;
    while (near(T, j)) {
      const n = arNumAt(T, j);
      if (!n || n.kind !== 'zero' || A(T, j).joined) break;
      digits += '0';
      last = j++;
    }
    if (near(T, j)) {
      const n = arNumAt(T, j);
      if (n && n.kind !== 'zero' && arStarts(n) && !A(T, j).joined) {
        run = readArRun(T, j);
        digits += String(run.value);
        last = run.last;
        j = run.next;
      }
    }
    return digits ? { digits: digits, next: j, last: last, uncertain: run && run.uncertain, obl: !!(run && run.obl) } : null;
  }

  // بالمائة, في المائة or a % sign after the number. pos = end of the number so far.
  function arPercentAt(text, T, k, pos) {
    if (near(T, k) && arWord(T, k) === 'percent') return { next: k + 1, end: T[k].e };
    if (near(T, k) && arWord(T, k) === 'fi' && near(T, k + 1) && T[k + 1].ar &&
      AR_PERCENT_AFTER_FI.has(normalizeAr(T[k + 1].raw))) return { next: k + 2, end: T[k + 1].e };
    let p = pos;
    if (isInlineSpace(text.charCodeAt(p))) p++;
    if (text[p] === '%' || text[p] === '٪') return { next: k, end: p + 1 };
    return null;
  }

  // A known noun at token j and an adjective after it that fits it (دينار بحريني، متر مربع).
  function arNounAt(T, j, joinedOk) {
    const a = A(T, j);
    if (!a || !a.e || !a.e.nouns.length || (a.joined && !joinedOk)) return null;
    let roles = a.e.nouns;
    let obl = roles.some((r) => r.obl);
    let next = j + 1;
    let adjKey = null;
    const b = near(T, next) ? A(T, next) : null;
    if (b && b.e && b.e.adjs.length && !b.joined) {
      const fits = (adjName) => (r) => ADJ_FAMILIES.has(adjName) && ADJ_FAMILIES.get(adjName).has(r.family);
      const ad = b.e.adjs.find((x) => roles.some(fits(x.adj)));
      if (ad) {
        adjKey = ad.adj;
        roles = roles.filter(fits(ad.adj));
        obl = obl || ad.obl;
        next++;
      }
    }
    return { roles: roles, adjKey: adjKey, next: next, obl: obl };
  }

  // One and two carried by the noun: دينار (بحريني) واحد = 1; ديناران (بحرينيان) (اثنان) = 2. The trailing اثنان
  // is part of the same 2. filter narrows the readings (a sub-unit after its main unit).
  function readOneTwo(T, j, filter) {
    const np = arNounAt(T, j, true);
    if (!np) return null;
    const roles = filter ? np.roles.filter(filter) : np.roles;
    const k = np.next;
    const duals = roles.filter((r) => r.form === 'd');
    if (duals.length) {
      const res = { value: 2, roles: duals, adjKey: np.adjKey, next: k, numTok: j, obl: np.obl };
      const n = near(T, k) ? arNumAt(T, k) : null;
      if (n && n.two && !A(T, k).joined) {
        res.next = k + 1;
        res.numTok = k;
        res.obl = res.obl || !!n.obl;
        res.roles = agreeing(duals, n.g);
      }
      return res;
    }
    const n = near(T, k) ? arNumAt(T, k) : null;
    if (!n || !n.one || A(T, k).joined) return null;
    // ديناراً واحداً: the accusative one follows the accusative singular.
    const singles = roles.filter((r) => r.form === 's' || (n.acc && r.form === 'a'));
    if (!singles.length) return null;
    return { value: 1, roles: agreeing(singles, n.g), adjKey: np.adjKey, next: k + 1, numTok: k, obl: np.obl || !!n.obl };
  }

  // The gender of a noun reading, and the readings that agree with the one or two after them; all of them when none
  // agrees (عامان اثنان: عام is masculine, its id 'year' is not).
  function roleGender(r) {
    if (r.nounId) return data.NOUNS[r.nounId].ar.g;
    return own(data.AR_NOUN, r.family) ? data.AR_NOUN[r.family].g : null;
  }
  function agreeing(roles, g) {
    const fit = g ? roles.filter((r) => roleGender(r) === g) : [];
    return fit.length ? fit : roles;
  }

  // Which reading of a noun counts: a main currency, then a counted thing, then a sub-unit (سنتين is two years
  // before it is two cents).
  function pickRole(roles) {
    return roles.find((r) => MAIN_FAMILIES.has(r.family)) || roles.find((r) => r.nounId) ||
      roles.find((r) => SUB_FAMILIES.has(r.family)) || roles[0];
  }
  const roleClass = (r) => (MAIN_FAMILIES.has(r.family) ? 'main' : r.nounId ? 'noun' : SUB_FAMILIES.has(r.family) ? 'sub' : null);

  // The other reading of a noun that two units spell alike: درهم is the UAE's main unit and Qatar's sub-unit, سنتان
  // is two years and two cents. The first reading stands; the other is kept as alt for the checker, which takes the
  // one that fits the figure's currency. null when the noun has one reading only.
  function arAltReading(roles, role, value) {
    const cls = roleClass(role);
    const isSub = (r) => SUB_FAMILIES.has(r.family) && arSubCodes(r.family).length > 0;
    const other = cls === 'sub' ? roles.find((r) => r.nounId || MAIN_FAMILIES.has(r.family))
      : roles.find(isSub);
    if (!other) return null;
    if (cls !== 'sub') {
      const codes = arSubCodes(other.family);
      return { int: '0', sub: { value: String(value), per: perOf(codes), family: other.family },
        unit: { kind: 'currency', id: null, family: other.family }, currency: codes.length === 1 ? codes[0] : null };
    }
    if (MAIN_FAMILIES.has(other.family)) {
      const codes = arMainCodes(other.family, null);
      return { int: String(value), sub: null, unit: { kind: 'currency', id: null, family: other.family },
        currency: codes.length === 1 ? codes[0] : null };
    }
    return { int: String(value), sub: null, unit: { kind: 'noun', id: other.nounId, family: other.nounId }, currency: null };
  }

  // A sub-unit part after a main currency noun: … وخمسمائة فلس, … وفلس واحد, … ومائة وفلس واحد.
  function readArSub(T, k, mainCodes) {
    const j = joinedAt(T, k);
    if (j < 0) return null;
    const fits = (r) => SUB_FAMILIES.has(r.family) && intersect(mainCodes, arSubCodes(r.family)).length > 0;
    const n = arNumAt(T, j);
    let value = 0n;
    let run = null;
    let part = null;
    if (n && arStarts(n)) {
      run = readArRun(T, j);
      value = run.value;
      const np = near(T, run.next) ? arNounAt(T, run.next, false) : null;
      if (np && np.roles.some(fits)) part = np;
      else {
        const j2 = joinedAt(T, run.next);
        part = j2 >= 0 ? readOneTwo(T, j2, fits) : null;
        if (!part) return null;
        value += BigInt(part.value);
      }
    } else {
      part = readOneTwo(T, j, fits);
      if (!part) return null;
      value = BigInt(part.value);
    }
    const role = part.roles.find(fits);
    const codes = intersect(mainCodes, arSubCodes(role.family));
    return { value: value, family: role.family, codes: codes, next: part.next,
      numFirst: run ? j : part.numTok, numLast: part.numTok !== undefined ? Math.max(part.numTok, run ? run.last : -1) : run.last,
      obl: !!((run && run.obl) || part.obl), uncertain: run ? run.uncertain : null };
  }

  // A round number with its noun, then the same noun again: مائة حصة وحصة واحدة (101), ألف دينار ودينار (1001),
  // مائة سهم وسهمان (102). The classical way to write 101 and 102 without the bare واحد.
  function readRepeat(T, k, family) {
    const j = joinedAt(T, k);
    const np = j >= 0 ? arNounAt(T, j, true) : null;
    if (!np) return null;
    const roles = np.roles.filter((r) => r.family === family);
    const two = roles.some((r) => r.form === 'd');
    if (!two && !roles.some((r) => r.form === 's')) return null;
    let next = np.next;
    let numTok = j;
    const an = near(T, next) ? A(T, next) : null;
    const n = an && !an.joined ? arNumAt(T, next) : null;
    if (n && (two ? n.two : n.one)) {
      numTok = next;
      next++;
    }
    return { value: two ? 2n : 1n, next: next, numTok: numTok };
  }

  // One Arabic expression starting at token i, or null.
  function readAr(text, T, i) {
    const a0 = A(T, i);
    if (!a0 || !a0.e) return null;
    let k = i;
    let onlyTok = -1;
    if (a0.e.word === 'only' && !a0.joined) {
      if (!near(T, i + 1)) return null;
      onlyTok = i;
      k = i + 1;
    }
    if (arOrdinalTailAt(T, k)) return null;
    let value = 0n;
    let decimal = null;
    let percent = false;
    let uncertain = null;
    let obl = false;
    let numFirst = -1;
    let numLast = -1;
    let noun = null;
    let end;
    let next;
    const take = (r) => {
      if (r.uncertain && !uncertain) uncertain = r.uncertain;
      if (r.obl) obl = true;
    };
    const markNum = (a, b) => {
      if (numFirst < 0 || a < numFirst) numFirst = a;
      if (b > numLast) numLast = b;
    };

    // A fraction word heading the number (نصف مليون، ربع مليون) belongs to it; the value is then not certain.
    const nf = arNumAt(T, k);
    if (nf && nf.kind === 'fraction' && !A(T, k).joined && near(T, k + 1)) {
      const nn = arNumAt(T, k + 1);
      if (nn && arStarts(nn) && !A(T, k + 1).joined) {
        uncertain = 'FRACTION_WORD';
        markNum(k, k);
        k++;
      }
    }
    let first = numFirst >= 0 ? numFirst : k;

    const n0 = arNumAt(T, k);
    if (n0 && arStarts(n0)) {
      // A ten joined on to a word that has no reading (تسعاً وأربعين misspelt, خمسميت وخمسون): the unread word is most
      // likely the first half of the number, so the ten alone is not a certain value.
      let guard = -1;
      if (k === i && a0.joined && n0.kind === 'ten' && i > 0 && near(T, i) && T[i - 1].ar && arUnread(T, i - 1)) {
        guard = i - 1;
        first = guard;
        uncertain = 'UNKNOWN_TOKEN';
      }
      const r = readArRun(T, k);
      value = r.value;
      take(r);
      markNum(guard >= 0 ? guard : k, r.last);
      next = r.next;
      end = T[r.last].e;
      if (near(T, next) && arWord(T, next) === 'point') {
        const d = readArDecimal(T, next + 1);
        if (d) {
          decimal = d.digits;
          take(d);
          markNum(next + 1, d.last);
          end = T[d.last].e;
          next = d.next;
        }
      }
      const p = arPercentAt(text, T, next, end);
      if (p) {
        percent = true;
        end = p.end;
        next = p.next;
      } else {
        const np = near(T, next) ? arNounAt(T, next, false) : null;
        if (np) noun = np;
        else if (decimal === null) {
          // مائة ودينار واحد: a joined one/two form adds to a run that has no noun yet.
          const j = joinedAt(T, next);
          const ot = j >= 0 ? readOneTwo(T, j) : null;
          if (ot) {
            value += BigInt(ot.value);
            noun = ot;
            noun.added = true;
            markNum(ot.numTok, ot.numTok);
          }
        }
      }
    } else {
      if (numFirst >= 0) return null;
      const ot = readOneTwo(T, k);
      if (!ot) return null;
      value = BigInt(ot.value);
      noun = ot;
      markNum(ot.numTok, ot.numTok);
    }

    let unit = null;
    let sub = null;
    let codes = [];
    let alt = null;
    if (noun) {
      obl = obl || noun.obl;
      end = T[noun.next - 1].e;
      next = noun.next;
      const role = pickRole(noun.roles);
      const counted = value;
      let plain = decimal === null && !percent && !noun.adjKey && !noun.added;
      if (MAIN_FAMILIES.has(role.family)) {
        codes = arMainCodes(role.family, noun.adjKey);
        unit = { kind: 'currency', id: null, family: role.family };
        const sp = decimal === null ? readArSub(T, next, codes) : null;
        if (sp) {
          codes = sp.codes;
          sub = { value: String(sp.value), per: perOf(codes), family: sp.family };
          take(sp);
          markNum(sp.numFirst, sp.numLast);
          end = T[sp.next - 1].e;
          next = sp.next;
          plain = false;
        }
      } else if (role.nounId) {
        unit = { kind: 'noun', id: role.nounId, family: role.nounId };
      } else {
        // A sub-unit amount on its own: خمسمائة فلس.
        codes = arSubCodes(role.family);
        unit = { kind: 'currency', id: null, family: role.family };
        sub = { value: String(value), per: perOf(codes), family: role.family };
        value = 0n;
      }
      if (!sub && decimal === null && !percent && !noun.added && value >= 100n && value % 100n === 0n) {
        const rp = readRepeat(T, next, role.family);
        if (rp) {
          value += rp.value;
          markNum(rp.numTok, rp.numTok);
          end = T[rp.next - 1].e;
          next = rp.next;
          plain = false;
        }
      }
      if (plain) alt = arAltReading(noun.roles, role, counted);
    }

    let closed = false;
    if (near(T, next) && arWord(T, next) === 'la' && near(T, next + 1) && arWord(T, next + 1) === 'ghayr') {
      end = T[next + 1].e;
      next += 2;
      closed = true;
    }
    const s0 = onlyTok >= 0 ? onlyTok : first;
    const start = T[s0].s + A(T, s0).joinOff;
    const numStart = T[numFirst].s + A(T, numFirst).joinOff;
    const expr = { start: start, end: end, raw: text.slice(start, end), lang: 'ar', int: String(value), sub: sub,
      decimal: decimal, percent: percent, unit: unit, currency: codes.length === 1 ? codes[0] : null,
      kase: obl ? 'obl' : 'nom', numStart: numStart, numEnd: T[numLast].e, bracketed: false, uncertain: uncertain };
    if (alt) expr.alt = alt;
    return { next: next, open: !percent && !closed, expr: expr };
  }

  // ---------------------------------------------------------------------------
  // English tokens
  // ---------------------------------------------------------------------------

  const ONE = { kind: 'unit', value: 1 };

  // A number word, or a hyphenated pair: twenty-one; one-half reads as one with a fraction flag. Other hyphenated
  // number words (five-hundred, twenty-one-thousand) are read for their value as a sequence, flagged as unusual.
  function enNumOf(lc) {
    const n = EN_NUM.get(lc);
    if (n) return n;
    const parts = lc.split('-');
    if (parts.length < 2 || parts.length > 4) return null;
    const nums = parts.map((p) => EN_NUM.get(p));
    if (nums.some((x) => !x)) return null;
    const p0 = nums[0];
    const p1 = nums[1];
    if (parts.length === 2) {
      if (p0.kind === 'ten' && p1.kind === 'unit') return { kind: 'teen', value: p0.value + p1.value, unk: p0.unk || p1.unk };
      if (p1.kind === 'fraction' && (p0.kind === 'unit' || p0.kind === 'teen' || p0.kind === 'ten')) {
        return { kind: p0.kind, value: p0.value, fraction: true };
      }
    }
    if (nums.some((x) => x.kind === 'fraction' || x.kind === 'zero')) return null;
    if (p0.kind !== 'unit' && p0.kind !== 'teen' && p0.kind !== 'ten') return null;
    const seq = [];
    for (let k = 0; k < nums.length; k++) {
      const x = nums[k];
      if (x.kind === 'ten' && nums[k + 1] && nums[k + 1].kind === 'unit') {
        seq.push({ kind: 'teen', value: x.value + nums[k + 1].value });
        k++;
      } else seq.push(x);
    }
    return seq.length > 1 ? { kind: 'seq', seq: seq, unk: true } : null;
  }
  function E(T, i) {
    const t = T[i];
    if (!t || t.ar) return null;
    if (t.an === undefined) {
      const lc = t.raw.toLowerCase();
      t.an = { lc: lc, num: enNumOf(lc) };
    }
    return t.an;
  }
  const enLc = (T, i) => (E(T, i) ? E(T, i).lc : null);
  const enNumAt = (T, i) => (E(T, i) ? E(T, i).num : null);
  // "a" / "an" stand for one only straight before hundred or a scale word: a thousand dinars.
  function enAOne(T, i) {
    const lc = enLc(T, i);
    if ((lc !== 'a' && lc !== 'an') || !near(T, i + 1)) return false;
    const n = enNumAt(T, i + 1);
    return !!(n && (n.kind === 'hundred' || n.kind === 'scale'));
  }
  function enStartAt(T, i) {
    if (enAOne(T, i)) return true;
    const n = enNumAt(T, i);
    return !!(n && n.kind !== 'fraction' && n.kind !== 'hundred' && n.kind !== 'scale');
  }

  // One number word into the run.
  function enApply(st, n) {
    if (n.kind === 'seq') {
      n.seq.forEach((x) => enApply(st, x));
      return;
    }
    if (n.kind === 'unit' || n.kind === 'teen' || n.kind === 'ten') addToGroup(st, n.value, n.kind, true);
    else if (n.kind === 'hundred') {
      // "hundred" multiplies what came before it: twelve hundred = 1,200.
      if (st.mask & H_SLOT) flag(st, 'ORDER');
      st.group = (st.group || 1) * 100;
      st.mask = H_SLOT;
    } else if (n.kind === 'scale') {
      if (st.group === 0) flag(st, 'ORDER');
      addScale(st, n.exp, st.group || 1, false);
    } else if (n.kind === 'zero') st.zero = true;
    else flag(st, 'FRACTION_WORD');
  }

  // A run of English number words from token i. "and" between two number words is skipped; a comma may follow a
  // scale word (one million, two hundred thousand). A fraction inside the run keeps it going when a scale word
  // follows (two and a half thousand, three quarters of a million), so the whole phrase is one flagged expression.
  function readEnRun(T, i) {
    const st = newRun();
    let k = i;
    let last = i;
    let first = true;
    for (;;) {
      const n = first && enAOne(T, k) ? ONE : enNumAt(T, k);
      first = false;
      if (n.unk) flag(st, 'UNKNOWN_TOKEN');
      if (n.fraction) flag(st, 'FRACTION_WORD');
      enApply(st, n);
      st.count++;
      last = k;
      const wasScale = n.kind === 'scale';
      k++;
      if (n.kind === 'fraction' && near(T, k) && enLc(T, k) === 'of' && enAOne(T, k + 1) && near(T, k + 1)) {
        k += 2;
        continue;
      }
      if (near(T, k) && enNumAt(T, k)) continue;
      if (near(T, k) && enLc(T, k) === 'and' && near(T, k + 1)) {
        if (enNumAt(T, k + 1)) {
          k++;
          continue;
        }
        const lc = enLc(T, k + 1);
        if ((lc === 'a' || lc === 'an') && near(T, k + 2) && enNumAt(T, k + 2) && enNumAt(T, k + 2).kind === 'fraction') {
          flag(st, 'FRACTION_WORD');
          last = k + 2;
          k += 3;
          if (near(T, k) && enNumAt(T, k) && enNumAt(T, k).kind === 'scale') continue;
          break;
        }
      }
      if (wasScale && k < T.length && T[k].gap === 'comma' && enStartAt(T, k) && !enAOne(T, k)) continue;
      break;
    }
    if (st.zero && st.count > 1) flag(st, 'ORDER');
    st.total += BigInt(st.group);
    return { value: st.total, next: k, last: last, uncertain: st.uncertain };
  }

  // Digits after "point", read one by one: twelve point five; three point zero five. A number word that is not a
  // single digit (point twenty-five) is read as a whole but flagged.
  function readEnDecimal(T, k) {
    let digits = '';
    let j = k;
    let uncertain = null;
    while (near(T, j)) {
      const n = enNumAt(T, j);
      if (!n || (n.kind !== 'zero' && n.kind !== 'unit') || n.fraction || n.unk || T[j].raw.indexOf('-') >= 0) break;
      digits += String(n.value);
      j++;
    }
    if (near(T, j) && enStartAt(T, j) && !enAOne(T, j)) {
      const r = readEnRun(T, j);
      digits += String(r.value);
      j = r.next;
      uncertain = 'UNKNOWN_TOKEN';
    }
    return digits ? { digits: digits, next: j, last: j - 1, uncertain: uncertain } : null;
  }

  // A currency name (or alias) starting at token k with only spaces before it.
  function enCurrencyAt(text, T, k) {
    if (!near(T, k) || T[k].ar) return null;
    const m = matchAt(CUR_RE, text, T[k].s);
    return m ? { info: CUR_INFO.get(m.key), end: m.end, next: tokFrom(T, k, m.end) } : null;
  }

  // The sub-unit part after a main currency: "and Five Hundred Fils" or "and Fils Five Hundred".
  function readEnSub(text, T, k, mainCodes) {
    if (!near(T, k) || enLc(T, k) !== 'and' || !near(T, k + 1)) return null;
    const j = k + 1;
    const fit = (c) => (c && intersect(mainCodes, c.info.sub).length ? intersect(mainCodes, c.info.sub) : null);
    if (enStartAt(T, j)) {
      const r = readEnRun(T, j);
      const c = enCurrencyAt(text, T, r.next);
      const codes = fit(c);
      if (!codes || !near(T, r.next)) return null;
      return { value: r.value, codes: codes, end: c.end, next: c.next, numFirst: j, numLast: r.last, uncertain: r.uncertain };
    }
    const c = enCurrencyAt(text, T, j);
    const codes = fit(c);
    if (!codes || c.next >= T.length || !spacesOnly(text, c.end, T[c.next].s) || !enStartAt(T, c.next)) return null;
    const r = readEnRun(T, c.next);
    return { value: r.value, codes: codes, end: T[r.last].e, next: r.next, numFirst: c.next, numLast: r.last,
      uncertain: r.uncertain };
  }

  // A fraction word, optionally after a or an, then (of) a + a scale word, or a bare scale word: the token where the
  // number run starts and the fraction token, or null.
  function enFractionHead(T, i) {
    let f = i;
    const lc = enLc(T, i);
    if ((lc === 'a' || lc === 'an') && near(T, i + 1) && enNumAt(T, i + 1) && enNumAt(T, i + 1).kind === 'fraction') f = i + 1;
    const n = enNumAt(T, f);
    if (!n || n.kind !== 'fraction') return null;
    let s = f + 1;
    if (near(T, s) && enLc(T, s) === 'of' && near(T, s + 1) && enAOne(T, s + 1)) s++;
    if (!near(T, s)) return null;
    const m = enNumAt(T, s);
    return enAOne(T, s) || (m && m.kind === 'scale') ? { fraction: f, run: s } : null;
  }

  // One English expression starting at token i, or null.
  function readEn(text, T, i) {
    if (!E(T, i)) return null;
    let k = i;
    if (enLc(T, i) === 'say') {
      if (!near(T, i + 1)) return null;
      k = i + 1;
    }
    // A fraction heading the number (half a million, a quarter of a million, half million) belongs to it; the
    // value is then not certain.
    const head = enFractionHead(T, k);
    if (head) k = head.run;
    // Currency first: Bahraini Dinars Twelve Thousand …
    let before = null;
    if (!head && !enStartAt(T, k)) {
      const m = matchAt(CUR_RE, text, T[k].s);
      if (!m) return null;
      const kk = tokFrom(T, k, m.end);
      if (kk >= T.length || T[kk].ar || !spacesOnly(text, m.end, T[kk].s) || !enStartAt(T, kk)) return null;
      before = CUR_INFO.get(m.key);
      k = kk;
    }
    const r = readEnRun(T, k);
    let value = r.value;
    let uncertain = head ? 'FRACTION_WORD' : r.uncertain;
    let numFirst = head ? head.fraction : k;
    let numLast = r.last;
    let end = T[r.last].e;
    let next = r.next;
    let decimal = null;
    let percent = false;
    if (near(T, next) && enLc(T, next) === 'point') {
      const d = readEnDecimal(T, next + 1);
      if (d) {
        decimal = d.digits;
        if (d.uncertain && !uncertain) uncertain = d.uncertain;
        numLast = d.last;
        end = T[d.last].e;
        next = d.next;
      }
    }
    const q = skipSpaces(text, end);
    const pm = q - end <= 1 ? matchAt(PERCENT_RE, text, q) : null;
    if (pm) {
      percent = true;
      end = pm.end;
      next = tokFrom(T, next, pm.end);
    }

    let unit = null;
    let sub = null;
    let codes = [];
    let info = before;
    if (!percent && !info) {
      const c = enCurrencyAt(text, T, next);
      if (c) {
        info = c.info;
        end = c.end;
        next = c.next;
      } else if (near(T, next) && !T[next].ar) {
        const nm = matchAt(NOUN_RE, text, T[next].s);
        if (nm) {
          const id = NOUN_INFO.get(nm.key);
          unit = { kind: 'noun', id: id, family: id };
          end = nm.end;
          next = tokFrom(T, next, nm.end);
        }
      }
    }
    let alt = null;
    if (info && info.main.length) {
      codes = info.main;
      unit = { kind: 'currency', id: null, family: familyOfCodes(codes, 'main') };
      if (info.sub.length && decimal === null && !percent) {
        const family = familyOfCodes(info.sub, 'sub');
        alt = { int: '0', sub: { value: String(value), per: perOf(info.sub), family: family },
          unit: { kind: 'currency', id: null, family: family }, currency: info.sub.length === 1 ? info.sub[0] : null };
      }
      const sp = decimal === null && !percent ? readEnSub(text, T, next, codes) : null;
      if (sp) {
        codes = sp.codes;
        sub = { value: String(sp.value), per: perOf(codes), family: familyOfCodes(codes, 'sub') };
        if (sp.uncertain && !uncertain) uncertain = sp.uncertain;
        numFirst = Math.min(numFirst, sp.numFirst);
        numLast = Math.max(numLast, sp.numLast);
        end = sp.end;
        next = sp.next;
        alt = null;
      }
    } else if (info) {
      // A sub-unit amount on its own: Five Hundred Fils; Fils Five Hundred.
      codes = info.sub;
      const family = familyOfCodes(codes, 'sub');
      unit = { kind: 'currency', id: null, family: family };
      sub = { value: String(value), per: perOf(codes), family: family };
      value = 0n;
    }
    let closed = false;
    if (near(T, next) && enLc(T, next) === EN.only) {
      end = T[next].e;
      next++;
      closed = true;
    }
    const start = T[i].s;
    const expr = { start: start, end: end, raw: text.slice(start, end), lang: 'en', int: String(value), sub: sub,
      decimal: decimal, percent: percent, unit: unit, currency: codes.length === 1 ? codes[0] : null, kase: null,
      numStart: T[numFirst].s, numEnd: T[numLast].e, bracketed: false, uncertain: uncertain };
    if (alt) expr.alt = alt;
    return { next: next, open: !percent && !closed, expr: expr };
  }

  // ---------------------------------------------------------------------------
  // Brackets and the public functions
  // ---------------------------------------------------------------------------

  // Bracketed = the bracket holds this expression and nothing else. An expression with no noun of its own may
  // take in up to three unknown words to close the bracket: (خمسون سيارة), (fifty thousand square feet).
  function finish(text, T, res) {
    const x = res.expr;
    const a = skipSpacesBack(text, x.start) - 1;
    if (a < 0 || !own(OPEN, text[a])) return res.next;
    const close = OPEN[text[a]];
    let b = skipSpaces(text, x.end);
    if (text[b] === close) {
      x.bracketed = true;
      return res.next;
    }
    if (!res.open) return res.next;
    let odd = false;
    for (let k = res.next, count = 0; count < 3 && k < T.length && T[k].s === b; count++, k++) {
      if (T[k].ar ? arNumAt(T, k) : enNumAt(T, k)) break;
      if (absorbedOdd(text, T, k, count)) odd = true;
      b = skipSpaces(text, T[k].e);
      if (text[b] === close) {
        x.end = T[k].e;
        x.raw = text.slice(x.start, x.end);
        x.bracketed = true;
        if (!x.unit) x.unit = { kind: 'unknown', id: null, family: null };
        if (odd && !x.uncertain) x.uncertain = 'UNKNOWN_TOKEN';
        return k + 1;
      }
    }
    return res.next;
  }

  // A word taken into the brackets that shows the number was not read in full: one that starts with a number word
  // (وخمسمائةدينار, خمسميت), an English word with a number word in a hyphenated part (five-hundreds), or a currency or
  // noun after another unread word (ألف وخمسميت دينار), which should have followed the number straight away.
  function absorbedOdd(text, T, k, count) {
    const t = T[k];
    if (t.ar) {
      let s = normalizeAr(t.raw);
      if (s.length > 3 && (s[0] === 'و' || s[0] === 'ف')) s = s.slice(1);
      for (let n = s.length - 1; n >= 3; n--) {
        const e = LEX.get(s.slice(0, n));
        if (e && e.num && e.num.kind !== 'fraction') return true;
      }
      const a = A(T, k);
      return count > 0 && !!(a && a.e && a.e.nouns.length);
    }
    const lc = t.raw.toLowerCase();
    if (lc.indexOf('-') >= 0 && lc.split('-').some((p) => EN_NUM.has(p))) return true;
    return count > 0 && !!(matchAt(CUR_RE, text, t.s) || matchAt(NOUN_RE, text, t.s));
  }

  function findWords(text, opts) {
    if (typeof text !== 'string') return [];
    const T = tokenize(text, skipRanges(opts, text.length));
    const out = [];
    let i = 0;
    while (i < T.length) {
      const res = T[i].ar ? readAr(text, T, i) : readEn(text, T, i);
      if (!res) {
        i++;
        continue;
      }
      i = Math.max(i + 1, finish(text, T, res));
      out.push(res.expr);
    }
    return out;
  }

  const isAnySpace = (c) => isInlineSpace(c) || c === 9 || c === 10 || c === 13;

  // str holds exactly one expression (optionally in one pair of brackets); null if it does not.
  function parseWords(str) {
    if (typeof str !== 'string') return null;
    const list = findWords(str);
    if (list.length !== 1) return null;
    const w = list[0];
    let a = 0;
    let b = str.length;
    while (a < b && isAnySpace(str.charCodeAt(a))) a++;
    while (b > a && isAnySpace(str.charCodeAt(b - 1))) b--;
    if (w.start === a && w.end === b) return w;
    if (w.bracketed && own(OPEN, str[a]) && str[b - 1] === OPEN[str[a]] && skipSpaces(str, a + 1) === w.start &&
      skipSpacesBack(str, b - 1) === w.end) return w;
    return null;
  }

  return {
    findFigures: findFigures,
    findWords: findWords,
    parseWords: parseWords,
    normalizeAr: normalizeAr
  };
});
