/*
 * Words and figures — the draft checker.
 *
 * Reads a draft as lines ("units") and tests, inside each line, only what arithmetic and the calendar can prove:
 * an amount or count in words against the figure beside it, a weekday against its date, a Hijri date against the
 * Gregorian date beside it, a table's total row against the rows above it, and dates that cannot exist.
 *
 * Precision comes before coverage. Two things are compared only when the draft puts them together; a pair that may
 * not belong together is dropped rather than reported; anything that cannot be settled is a 'check' for a person,
 * never a 'mismatch'. A false alarm costs the user's trust, a missed slip costs nothing they had before.
 *
 * describe() is the only place that builds the sentences a person reads, so the page and the command line say the
 * same thing, in English and in Arabic.
 *
 * UMD: module.exports under Node, self.WF.scan in a browser.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./wf-data.js'), require('./wf-words.js'), require('./wf-parse.js'),
      require('./wf-dates.js'));
  } else {
    root.WF = root.WF || {};
    root.WF.scan = factory(root.WF.data, root.WF.words, root.WF.parse, root.WF.dates);
  }
})(typeof self !== 'undefined' ? self : this, function (data, words, parse, dates) {
  'use strict';

  const CUR = data.CURRENCIES;
  const CAL = data.CAL;
  const own = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

  const TYPES = ['words', 'weekday', 'hijri', 'total', 'date'];
  // The option names of opts.checks, in the order of the spec; 'totals' and 'dates' run the 'total' and 'date' types.
  const CHECKS = ['words', 'weekday', 'hijri', 'totals', 'dates'];

  // How far apart two things may be and still be read as one statement.
  const WORDS_GAP_MAX = 60;
  const WEEKDAY_GAP_MAX = 40;
  const HIJRI_GAP_MAX = 30;

  // ---------------------------------------------------------------------------
  // Characters and gap tokens
  // ---------------------------------------------------------------------------

  // Spaces as a draft carries them: ordinary, no-break and thin spaces, tabs, and the invisible direction marks and
  // zero-width characters that Word leaves around figures in Arabic text.
  function isSpace(c) {
    return c === 32 || c === 9 || c === 0xA0 || c === 0x1680 || (c >= 0x2000 && c <= 0x200F) ||
      (c >= 0x202A && c <= 0x202F) || c === 0x205F || c === 0x2060 || (c >= 0x2066 && c <= 0x2069) ||
      c === 0x061C || c === 0x3000 || c === 0xFEFF;
  }
  function isBlank(text, a, b) {
    for (let i = a; i < b; i++) if (!isSpace(text.charCodeAt(i))) return false;
    return true;
  }

  const LETTER_RE = /[\p{L}\p{M}]/u;
  const DIGIT_RE = /\p{Nd}/u;
  const ARABIC_LETTER_RE = /[\u0620-\u064A\u066E-\u06D3\u06FA-\u06FF]/;
  const LATIN_LETTER_RE = /[A-Za-z\u00C0-\u024F]/;
  // Currency and unit symbols, read as words of their own.
  const SYMBOLS = '$€£%٪²';

  // Comparison form of a word: Arabic folded as wf-parse folds it, Latin lower-cased.
  const wordKey = (w) => parse.normalizeAr(w).toLowerCase();

  // The words and symbols of a stretch of text, with the given punctuation and every space ignored; null as soon as
  // anything else turns up (a digit, a stray symbol), because then the stretch is not filler.
  function gapTokens(str, punct) {
    const out = [];
    let i = 0;
    while (i < str.length) {
      const ch = str[i];
      if (isSpace(str.charCodeAt(i)) || punct.indexOf(ch) >= 0) {
        i++;
        continue;
      }
      if (SYMBOLS.indexOf(ch) >= 0) {
        out.push(ch);
        i++;
        continue;
      }
      if (!LETTER_RE.test(ch)) return null;
      let j = i + 1;
      while (j < str.length && LETTER_RE.test(str[j])) j++;
      out.push(wordKey(str.slice(i, j)));
      i = j;
    }
    return out;
  }

  // The words of a phrase from the tables: letters and symbols only, so "B.D.", "U.S. Dollars" and "د.ب" match
  // however the draft punctuates them.
  function phraseTokens(p) {
    const out = [];
    const re = /[\p{L}\p{M}]+|[$€£%٪²]/gu;
    let m;
    while ((m = re.exec(p))) out.push(wordKey(m[0]));
    return out;
  }

  // A phrase set: first word -> the phrases (as word lists) that start with it.
  function phraseSet(list) {
    const set = new Map();
    list.forEach((p) => {
      const t = phraseTokens(p);
      if (!t.length) return;
      if (!set.has(t[0])) set.set(t[0], []);
      set.get(t[0]).push(t);
    });
    return set;
  }

  // An Arabic word also matches without its article: الدينار is دينار, التاريخ is تاريخ.
  function variants(tok) {
    return tok.length > 3 && tok[0] === 'ا' && tok[1] === 'ل' ? [tok, tok.slice(2)] : [tok];
  }

  // True when the words can be read, end to end, as phrases of the set.
  function covered(tokens, set) {
    const n = tokens.length;
    const reach = new Array(n + 1).fill(false);
    reach[0] = true;
    for (let i = 0; i < n; i++) {
      if (!reach[i]) continue;
      variants(tokens[i]).forEach((v) => {
        (set.get(v) || []).forEach((ph) => {
          if (i + ph.length > n) return;
          for (let k = 1; k < ph.length; k++) if (variants(tokens[i + k]).indexOf(ph[k]) < 0) return;
          reach[i + ph.length] = true;
        });
      });
    }
    return reach[n];
  }

  function gapAllowed(str, rule) {
    if (str.length > rule.max) return false;
    const t = gapTokens(str, rule.punct);
    return t !== null && covered(t, rule.words);
  }

  // What may stand between a figure and its words: brackets and light punctuation, a few fillers, and the unit
  // itself ("50 shares (fifty)", "500 (خمسمائة) دينار").
  const unitPhrases = [];
  const arForms = (n) => (n.inv ? [n.s] : [n.s, n.d[0], n.d[1], n.p, n.a]);
  Object.keys(data.AR_NOUN).forEach((k) => unitPhrases.push.apply(unitPhrases, arForms(data.AR_NOUN[k])));
  Object.keys(data.AR_ADJ).forEach((k) => unitPhrases.push.apply(unitPhrases, arForms(data.AR_ADJ[k])));
  Object.keys(CUR).forEach((code) => {
    const c = CUR[code];
    unitPhrases.push.apply(unitPhrases, c.aliases.concat(c.en.main, c.en.short, c.en.sub, [c.ar.abbr]));
  });
  Object.keys(data.NOUNS).forEach((id) => {
    const n = data.NOUNS[id];
    unitPhrases.push.apply(unitPhrases, arForms(n.ar).concat(n.ar.adj ? arForms(n.ar.adj) : [], n.aliases.ar || [],
      n.en, n.aliases.en || []));
  });
  unitPhrases.push.apply(unitPhrases, data.EN.percentAliases.concat(['٪']));
  Object.keys(data.AR.percent).forEach((sp) => unitPhrases.push(data.AR.percent[sp], 'في ال' + data.AR.hundreds[sp][100]));

  const WORDS_GAP = {
    max: WORDS_GAP_MAX,
    // ؛ is the Arabic semicolon, the same mark as ; for this purpose.
    punct: '()[]{}«»“”",،;؛:-–—/=.',
    words: phraseSet(['فقط', 'أي', 'اي', 'بما', 'only', 'say', 'i.e.', 'ie'].concat(unitPhrases))
  };
  const WEEKDAY_GAP = {
    max: WEEKDAY_GAP_MAX,
    punct: ',،-–—:()',
    words: phraseSet(['الموافق', 'الموافق لـ', 'الموافق ل', 'المصادف', 'الواقع', 'في', 'بتاريخ', 'يوم', 'تاريخ',
      'the', 'on', 'of', 'dated', 'day'])
  };
  const HIJRI_GAP = {
    max: HIJRI_GAP_MAX,
    punct: ',،-–—/()',
    words: phraseSet(['الموافق', 'الموافق لـ', 'الموافق ل', 'المصادف', 'الموافق ليوم', 'corresponding to',
      'which corresponds to', 'equivalent to'])
  };

  // The language a stretch of the draft is written in, by its letters; suggestions to paste go back in it.
  function langOf(str) {
    let ar = 0;
    let en = 0;
    for (let i = 0; i < str.length; i++) {
      if (ARABIC_LETTER_RE.test(str[i])) ar++;
      else if (LATIN_LETTER_RE.test(str[i])) en++;
    }
    return ar > en ? 'ar' : 'en';
  }

  // ---------------------------------------------------------------------------
  // Units
  // ---------------------------------------------------------------------------

  function splitLines(text) {
    const lines = [];
    let s = 0;
    for (let i = 0; i <= text.length; i++) {
      const c = i < text.length ? text.charCodeAt(i) : -1;
      if (c === 10 || c === 13 || c === -1) {
        lines.push({ start: s, end: i });
        if (c === 13 && text.charCodeAt(i + 1) === 10) i++;
        s = i + 1;
      }
    }
    return lines;
  }

  function cellsOf(text, start, end) {
    const cells = [];
    let s = start;
    for (let i = start; i <= end; i++) {
      if (i === end || text.charCodeAt(i) === 9) {
        cells.push({ start: s, end: i });
        s = i + 1;
      }
    }
    return cells;
  }

  function hasTab(text, x) {
    for (let i = x.start; i < x.end; i++) if (text.charCodeAt(i) === 9) return true;
    return false;
  }

  // Lines that each hold a tab and follow one another form a table; a blank line ends it. A tab-only line inside a
  // table is an empty row (Word writes one for a row of empty cells), so it stays a row and keeps the table whole.
  function textToUnits(text) {
    if (typeof text !== 'string') throw new TypeError('textToUnits: text must be a string');
    const lines = splitLines(text);
    lines.forEach((x) => { x.tab = hasTab(text, x); });
    const units = [];
    let tables = 0;
    let i = 0;
    while (i < lines.length) {
      const L = lines[i];
      if (L.tab) {
        let j = i;
        while (j < lines.length && lines[j].tab) j++;
        const run = lines.slice(i, j);
        if (run.length >= 2 && run.some((x) => !isBlank(text, x.start, x.end))) {
          run.forEach((x, r) => {
            units.push({ index: units.length, kind: 'row', start: x.start, end: x.end, line: i + r + 1,
              table: tables, row: r, cells: cellsOf(text, x.start, x.end) });
          });
          tables++;
          i = j;
          continue;
        }
      }
      if (!isBlank(text, L.start, L.end)) {
        units.push({ index: units.length, kind: 'p', start: L.start, end: L.end, line: i + 1, table: null, row: null,
          cells: null });
      }
      i++;
    }
    return units;
  }

  // Hits (sorted by start) grouped by the unit that holds them. Nothing the readers find crosses a line break.
  function bucket(units, hits) {
    const out = units.map(() => []);
    let u = 0;
    hits.forEach((h) => {
      while (u < units.length && units[u].end <= h.start) u++;
      if (u < units.length && units[u].start <= h.start && h.start < units[u].end) out[u].push(h);
    });
    return out;
  }

  // The index of the first hit that ends at or after pos. Hits of one kind never overlap, so sorted by start they
  // are sorted by end too; pairing then looks only at the hits near each item, and a long line stays linear.
  function firstEndingAt(list, pos) {
    let lo = 0;
    let hi = list.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (list[mid].end < pos) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }
  // The hits within reach of [a, b): ending no earlier than a − max, starting no later than b + max.
  function within(list, a, b, max) {
    const out = [];
    for (let k = firstEndingAt(list, a - max); k < list.length && list[k].start <= b + max; k++) out.push(list[k]);
    return out;
  }

  // ---------------------------------------------------------------------------
  // Numbers
  // ---------------------------------------------------------------------------

  const fmt = (int, frac) => words.formatFigure(int, frac || '', 'latn');
  const fracZero = (frac) => !/[1-9]/.test(frac || '');
  const pow10 = (n) => 10n ** BigInt(n);
  const digitsOfScale = (scale) => String(scale).length - 1;

  // A signed scaled integer, written with the given number of decimals: -12500500n, 3 → "-12,500.500".
  function fmtScaled(v, decimals) {
    const neg = v < 0n;
    const a = neg ? -v : v;
    const s = a.toString().padStart(decimals + 1, '0');
    const int = s.slice(0, s.length - decimals);
    return (neg ? '-' : '') + fmt(int, decimals ? s.slice(s.length - decimals) : '');
  }

  // Families of the Arabic nouns, as wf-parse names them (dinar, fils …).
  const FAMILY_OF = new Map();
  Object.keys(data.AR_NOUN).forEach((k) => FAMILY_OF.set(data.AR_NOUN[k], k));

  // The currency a words expression stands for: the one it names, else the figure's if it fits the words' noun,
  // else the first currency in the menu whose noun it is. null if no currency has that noun.
  function codeFor(W, F) {
    if (W.currency) return W.currency;
    const family = W.unit && W.unit.family;
    if (!family) return null;
    const part = W.int === '0' && W.sub ? 'sub' : 'main';
    const fits = (code) => FAMILY_OF.get(CUR[code].ar[part]) === family;
    if (F.currency && fits(F.currency)) return F.currency;
    return data.CURRENCY_ORDER.find(fits) || null;
  }

  // English and Arabic names of a sub-unit family, for messages: fils, halalas, cents …
  function subUnitName(family, count, lang) {
    const code = data.CURRENCY_ORDER.find((c) => FAMILY_OF.get(CUR[c].ar.sub) === family);
    if (lang === 'ar') return data.AR_NOUN[family] ? data.AR_NOUN[family].s : '';
    if (!code) return '';
    return CUR[code].en.sub[count === '1' ? 0 : 1].toLowerCase();
  }

  // ---------------------------------------------------------------------------
  // Units beside a figure: which currency or counted thing a unit word names
  // ---------------------------------------------------------------------------

  // The currencies whose main or sub-unit is the Arabic noun family (dinar, fils …).
  function codesOfFamily(family) {
    return data.CURRENCY_ORDER.filter((c) => FAMILY_OF.get(CUR[c].ar.main) === family || FAMILY_OF.get(CUR[c].ar.sub) === family);
  }
  // Phrase -> what it names: { kind: 'currency', codes } | { kind: 'noun', id } | { kind: 'percent' } | { kind: 'adj' }.
  // A phrase two kinds share (سنتين: two years, two cents) names nothing for sure and is left out.
  const UNIT_TAGS = (() => {
    const byKey = new Map();
    const add = (p, tag) => {
      const t = phraseTokens(p);
      if (!t.length) return;
      const key = t.join(' ');
      const had = byKey.get(key);
      if (!had) byKey.set(key, { tokens: t, tag: tag });
      else if (had.tag && had.tag.kind === 'currency' && tag.kind === 'currency') {
        had.tag = { kind: 'currency', codes: Array.from(new Set(had.tag.codes.concat(tag.codes))),
          family: had.tag.family === tag.family ? tag.family : null };
      } else if (had.tag && !(had.tag.kind === tag.kind && had.tag.id === tag.id)) had.tag = null;
    };
    Object.keys(data.AR_NOUN).forEach((k) => arForms(data.AR_NOUN[k]).forEach((p) => add(p, { kind: 'currency', codes: codesOfFamily(k), family: k })));
    Object.keys(data.AR_ADJ).forEach((k) => arForms(data.AR_ADJ[k]).forEach((p) => add(p, { kind: 'adj' })));
    Object.keys(CUR).forEach((code) => {
      const c = CUR[code];
      const main = FAMILY_OF.get(c.ar.main);
      c.aliases.concat(c.en.main, c.en.short, [c.ar.abbr]).forEach((p) => add(p, { kind: 'currency', codes: [code], family: main }));
      c.en.sub.forEach((p) => add(p, { kind: 'currency', codes: [code], family: FAMILY_OF.get(c.ar.sub) }));
    });
    Object.keys(data.NOUNS).forEach((id) => {
      const n = data.NOUNS[id];
      arForms(n.ar).concat(n.aliases.ar || [], n.en, n.aliases.en || []).forEach((p) => add(p, { kind: 'noun', id: id }));
      if (n.ar.adj) arForms(n.ar.adj).forEach((p) => add(p, { kind: 'adj' }));
    });
    data.EN.percentAliases.concat(['٪', '%']).forEach((p) => add(p, { kind: 'percent' }));
    const set = new Map();
    byKey.forEach((v) => {
      if (!set.has(v.tokens[0])) set.set(v.tokens[0], []);
      set.get(v.tokens[0]).push(v);
    });
    set.forEach((list) => list.sort((x, y) => y.tokens.length - x.tokens.length));
    return set;
  })();

  // The first thing a stretch of text names as a unit, reading its words from the start; null when it names none
  // before a word that is not a unit word.
  function unitIn(str) {
    const t = gapTokens(str, WORDS_GAP.punct);
    if (!t) return null;
    for (let i = 0; i < t.length;) {
      let m = null;
      for (const v of variants(t[i])) {
        m = (UNIT_TAGS.get(v) || []).find((ph) => i + ph.tokens.length <= t.length &&
          ph.tokens.every((tok, k) => k === 0 || variants(t[i + k]).indexOf(tok) >= 0));
        if (m) break;
      }
      if (!m) return null;
      if (m.tag && m.tag.kind !== 'adj') return m.tag;
      i += m.tokens.length;
    }
    return null;
  }

  // The unit the figure carries: its own mark, or a unit word between it and words that follow it
  // ("7 days (one week)"). null when it shows none.
  function figureUnit(text, F, W) {
    if (F.percent) return { kind: 'percent' };
    if (F.currency) return { kind: 'currency', codes: [F.currency] };
    if (F.subUnit) return { kind: 'currency', codes: codesOfFamily(F.subUnit) };
    // A mark that names no single currency (450 ديناراً, 300 dinars) still names the family.
    const mark = (text.slice(F.outerStart, F.start) + ' ' + text.slice(F.end, F.outerEnd)).trim();
    const marked = mark ? unitIn(mark) : null;
    if (marked) return marked;
    if (W.start >= F.outerEnd) return unitIn(text.slice(F.outerEnd, W.start));
    return null;
  }

  // A unit word straight after the closing bracket of the later side ("450 (four hundred) dinars"): it names the
  // unit of both.
  function unitAfter(text, F, W, unit) {
    const end = Math.max(F.outerEnd, W.end);
    let i = end;
    while (i < unit.end && isSpace(text.charCodeAt(i))) i++;
    if (!')]}»”'.includes(text[i] || '')) return null;
    let j = i + 1;
    while (j < unit.end && isSpace(text.charCodeAt(j))) j++;
    let k = j;
    while (k < unit.end && (LETTER_RE.test(text[k]) || SYMBOLS.indexOf(text[k]) >= 0 || text[k] === '.' ||
      (isSpace(text.charCodeAt(k)) && k + 1 < unit.end && LETTER_RE.test(text[k + 1])))) k++;
    if (k <= j) return null;
    const tag = unitIn(text.slice(j, k));
    if (!tag) return null;
    // The unit word itself, for messages: the first word after the bracket.
    let e = j;
    while (e < k && LETTER_RE.test(text[e])) e++;
    return { tag: tag, text: text.slice(j, e) };
  }

  function wordsUnit(W) {
    if (!W.unit) return null;
    if (W.unit.kind === 'noun') return { kind: 'noun', id: W.unit.id };
    if (W.unit.kind === 'currency') return { kind: 'currency', codes: W.currency ? [W.currency] : codesOfFamily(W.unit.family) };
    return null;
  }
  // Two units that may be the same: the same counted thing, or currencies that share a code.
  function sameUnit(a, b) {
    if (!a || !b || a.kind === 'percent' || b.kind === 'percent') return true;
    if (a.kind !== b.kind) return false;
    if (a.kind === 'noun') return a.id === b.id;
    return a.codes.some((c) => b.codes.indexOf(c) >= 0);
  }

  // The reading of the words that fits the figure, for words two units spell alike (درهم: the UAE's dirham or
  // Qatar's sub-unit): the one in the figure's currency, else the one that agrees, else the first.
  function readingFor(text, F, W, fu) {
    if (!W.alt) return W;
    const alt = Object.assign({}, W, W.alt);
    if (fu && fu.kind === 'currency') {
      if (sameUnit(fu, wordsUnit(W))) return W;
      return sameUnit(fu, wordsUnit(alt)) ? alt : W;
    }
    if (compareWords(text, F, W).agrees) return W;
    return compareWords(text, F, alt).agrees ? alt : W;
  }

  // A figure that numbers an item of a list written on one line: "(1) the deed; (2) three copies", "البنود الثلاثة (5)
  // و(6) و(7)". Its neighbour in the list is a bracketed whole number one more or one less, joined to it by
  // nothing but و / and / or / a comma, or both stand after a list mark (: ; , .).
  const LIST_JOIN_RE = /^[\s,،;؛]*(?:(?:و|او|أو|and|or|&)[\s]*)?$/i;
  function bracketBefore(text, F) {
    let i = F.outerStart;
    while (i > 0 && isSpace(text.charCodeAt(i - 1))) i--;
    return '(['.indexOf(text[i - 1]) >= 0 ? i - 1 : -1;
  }
  function bracketAfter(text, F) {
    let i = F.outerEnd;
    while (i < text.length && isSpace(text.charCodeAt(i))) i++;
    return ')]'.indexOf(text[i]) >= 0 ? i + 1 : -1;
  }
  function listMarkAt(text, unit, open) {
    let i = open;
    while (i > unit.start && isSpace(text.charCodeAt(i - 1))) i--;
    return i === unit.start || ':;؛,،.—–'.indexOf(text[i - 1]) >= 0 ||
      (text[i - 1] === 'و' && (i - 1 === unit.start || !LETTER_RE.test(text[i - 2])));
  }
  function enumerationMarkers(text, unit, figs) {
    const out = new Set();
    const items = figs.filter((F) => F.bracketed && !F.frac && !F.percent && !F.currency && !F.subUnit &&
      F.int.length <= 3).map((F) => ({ F: F, open: bracketBefore(text, F), close: bracketAfter(text, F) }))
      .filter((x) => x.open >= 0 && x.close >= 0);
    // Chained: the next bracketed number on the line, one more, with only a joining word between.
    for (let i = 0; i + 1 < items.length; i++) {
      const x = items[i];
      const y = items[i + 1];
      if (BigInt(y.F.int) === BigInt(x.F.int) + 1n && x.close <= y.open && LIST_JOIN_RE.test(text.slice(x.close, y.open))) {
        out.add(x.F);
        out.add(y.F);
      }
    }
    // Listed: after a list mark, with another item one more or one less also after a list mark.
    const listed = items.filter((x) => listMarkAt(text, unit, x.open));
    const values = new Set(listed.map((x) => BigInt(x.F.int)));
    listed.forEach((x) => {
      const v = BigInt(x.F.int);
      if (values.has(v + 1n) || values.has(v - 1n)) out.add(x.F);
    });
    return out;
  }

  // In a table row, a figure and words in different cells are read together only when each cell holds nothing else
  // but filler: "Total (two instalments)" next to 4,000.000 is a label and a total, not a restatement.
  function cellOf(unit, pos) {
    if (!unit.cells) return null;
    return unit.cells.find((c) => c.start <= pos && pos <= c.end) || null;
  }
  function cellHoldsOnly(text, c, a, b) {
    const rest = text.slice(c.start, Math.max(c.start, a)) + ' ' + text.slice(Math.min(c.end, b), c.end);
    const t = gapTokens(rest, WORDS_GAP.punct);
    return t !== null && covered(t, WORDS_GAP.words);
  }
  function crossCellOk(text, unit, F, W) {
    const cf = cellOf(unit, F.start);
    const cw = cellOf(unit, W.start);
    if (!cf || !cw || cf === cw) return true;
    return cellHoldsOnly(text, cf, F.outerStart, F.outerEnd) && cellHoldsOnly(text, cw, W.start, W.end);
  }

  // ---------------------------------------------------------------------------
  // Check 1 — words against figures
  // ---------------------------------------------------------------------------

  // Words that make the number after them a reference, not a quantity: "Clause 12 (two paragraphs)",
  // "رقم 1234 (اثنان)". A differing pair after one of these is dropped, as for a year.
  const REF_WORDS = new Set([
    'clause', 'clauses', 'article', 'articles', 'art', 'section', 'sections', 'sec', 'schedule', 'schedules', 'annex',
    'annexure', 'appendix', 'exhibit', 'paragraph', 'paragraphs', 'para', 'item', 'items', 'no', 'nos', 'number',
    'numbers', 'ref', 'reference', 'page', 'pages', 'p', 'pp', 'tel', 'telephone', 'phone', 'mobile', 'mob', 'fax',
    'cr', 'case', 'file', 'building', 'bldg', 'flat', 'road', 'rd', 'block', 'blk', 'plot', 'unit', 'office', 'room',
    'floor', 'level', 'villa', 'house', 'apartment', 'shop', 'tower', 'suite', 'street', 'st', 'avenue', 'lane',
    'gate', 'box', 'po', 'law', 'decree', 'resolution', 'chapter', 'part', 'rule', 'regulation', 'step', 'stage',
    'version', 'note', 'table', 'figure', 'fig', 'account', 'iban', 'cpr', 'id', 'passport', 'licence', 'license',
    'certificate', 'invoice', 'registration', 'reg',
    'رقم', 'مادة', 'المادة', 'المواد', 'بند', 'البند', 'البنود', 'فقرة', 'الفقرة', 'ملحق', 'الملحق', 'جدول', 'الجدول',
    'صفحة', 'الصفحة', 'ص', 'قانون', 'القانون', 'مرسوم', 'المرسوم', 'قرار', 'القرار', 'دعوى', 'الدعوى', 'قضية',
    'القضية', 'طعن', 'الطعن', 'استئناف', 'الاستئناف', 'سجل', 'السجل', 'هاتف', 'الهاتف', 'نقال', 'جوال', 'فاكس',
    'مبنى', 'المبنى', 'بناية', 'طريق', 'الطريق', 'شارع', 'الشارع', 'مجمع', 'المجمع', 'شقة', 'الشقة', 'فيلا', 'عمارة',
    'قطعة', 'عقار', 'العقار', 'مكتب', 'المكتب', 'محل', 'صندوق', 'حساب', 'الحساب', 'فصل', 'الفصل', 'باب', 'الباب',
    'بطاقة', 'البطاقة', 'شهادة', 'الشهادة', 'فاتورة', 'الفاتورة', 'الدور', 'الطابق', 'طابق', 'برج', 'بوابة',
    // The adjective that closes a reference name ("سجل تجاري 54321", "بطاقة الهوية 850101234").
    'تجاري', 'التجاري', 'هوية', 'الهوية', 'الشخصية', 'السكاني', 'السكانية'
  ].map(wordKey));

  // The word just before the figure, past spaces and the marks of "No.:", "#", "(" ; and whether it is one of the
  // reference words, with or without a joined و / ف / ب / ل.
  function afterRefWord(text, F, unit) {
    let i = F.outerStart;
    while (i > unit.start && (isSpace(text.charCodeAt(i - 1)) || ':#.(['.indexOf(text[i - 1]) >= 0)) i--;
    let j = i;
    while (j > unit.start && LETTER_RE.test(text[j - 1])) j--;
    if (j === i) return false;
    const w = wordKey(text.slice(j, i));
    if (REF_WORDS.has(w)) return true;
    return 'وفبل'.indexOf(w[0]) >= 0 && w.length > 2 && REF_WORDS.has(w.slice(1));
  }

  // A figure that names something rather than counts it: a reference, one group of a phone or account number
  // ("1712 3456", "+973"), or a figure straight after a reference word.
  function refLike(text, F, unit) {
    if (text[F.start - 1] === '+') return true;
    let a = F.start;
    if (a > unit.start && text.charCodeAt(a - 1) === 32) a--;
    if (a > unit.start && DIGIT_RE.test(text[a - 1])) return true;
    let b = F.end;
    if (b < unit.end && text.charCodeAt(b) === 32) b++;
    if (b < unit.end && DIGIT_RE.test(text[b])) return true;
    return afterRefWord(text, F, unit);
  }

  // The figure carries a main-unit mark (BHD, Dinars, دينار), as opposed to a sub-unit name or none at all.
  function hasMainMark(text, F) {
    if (F.percent || F.subUnit) return false;
    return F.currency !== null || /[\p{L}$€£]/u.test(text.slice(F.outerStart, F.start) + text.slice(F.end, F.outerEnd));
  }

  // The table "Comparing" of the spec, in order. figureAsSub: the figure counts sub-units (500 فلس), or has no unit
  // at all next to words that count only sub-units (500 (خمسمائة فلس)); it is then compared with the sub-unit count.
  function compareWords(text, F, W) {
    const out = (verdict, code, extra) => Object.assign({ verdict: verdict, code: code, agrees: false, reason: null,
      figureAsSub: false, scale: null }, extra || {});
    if (W.uncertain) return out('check', 'UNCLEAR_WORDS', { reason: W.uncertain });
    if (!!F.percent !== !!W.percent) return out('check', 'PERCENT_ONE_SIDE', { reason: F.percent ? 'FIGURE' : 'WORDS' });

    const wSub = W.sub ? BigInt(W.sub.value) : 0n;
    const wDec = W.decimal ? W.decimal.replace(/0+$/, '') : '';
    const subOnly = W.int === '0' && !!W.sub && W.decimal === null;
    let asSub = false;
    if (F.subUnit) {
      if (!subOnly) return out('check', 'FRACTION_UNCLEAR', { reason: 'SUB_UNIT_FIGURE' });
      asSub = true;
    } else if (subOnly && !hasMainMark(text, F) && F.frac === '') asSub = true;
    if (asSub) {
      if (!fracZero(F.frac)) return out('check', 'FRACTION_UNCLEAR', { reason: 'SUB_UNIT_FIGURE', figureAsSub: true });
      return BigInt(F.int) === wSub ? out('ok', 'AGREES', { agrees: true, figureAsSub: true })
        : out('mismatch', 'VALUE_DIFFERS', { figureAsSub: true });
    }

    const scale = W.sub ? W.sub.per || (F.currency ? CUR[F.currency].per : null) ||
      (F.frac.length === 3 ? 1000 : F.frac.length === 2 ? 100 : null) : null;
    if (F.int !== W.int) return out('mismatch', 'VALUE_DIFFERS', { scale: scale });
    const fz = fracZero(F.frac);
    const wHas = wSub > 0n || wDec !== '';
    if (fz && !wHas) return out('ok', 'AGREES', { agrees: true, scale: scale });
    if (!fz && !wHas) return out('mismatch', 'FRACTION_NOT_IN_WORDS', { scale: scale });
    if (fz && wHas) return out('mismatch', 'FRACTION_NOT_IN_FIGURE', { scale: scale });
    if (wDec !== '') {
      return F.frac.replace(/0+$/, '') === wDec ? out('ok', 'AGREES', { agrees: true })
        : out('mismatch', 'FRACTION_DIFFERS');
    }
    if (!scale) return out('check', 'FRACTION_UNCLEAR', { reason: 'SCALE_UNKNOWN' });
    if (F.frac.length !== digitsOfScale(scale)) return out('check', 'FRACTION_UNCLEAR', { reason: 'DIGITS', scale: scale });
    if (wSub >= BigInt(scale)) return out('check', 'FRACTION_UNCLEAR', { reason: 'SUB_TOO_LARGE', scale: scale });
    return BigInt(F.frac) === wSub ? out('ok', 'AGREES', { agrees: true, scale: scale })
      : out('mismatch', 'FRACTION_DIFFERS', { scale: scale });
  }

  // The words' fraction as digits on the figure's scale ('050' for fifty fils), '' for none, null when the scale is
  // not known.
  function wordsFraction(W, scale) {
    if (W.decimal !== null) return W.decimal.replace(/0+$/, '');
    if (!W.sub || W.sub.value === '0') return '';
    if (!scale || BigInt(W.sub.value) >= BigInt(scale)) return null;
    return W.sub.value.padStart(digitsOfScale(scale), '0');
  }

  // Case of English number words as the draft wrote them, so the suggestion reads like its neighbours.
  function caseOf(str) {
    const ws = str.split(/[\s\u00A0-]+/).filter((w) => w && w.toLowerCase() !== 'and');
    if (!ws.length) return 'auto';
    if (str === str.toUpperCase()) return 'upper';
    const cap = (w) => w[0] !== w[0].toLowerCase();
    const lower = (w) => w === w.toLowerCase();
    if (ws.every(cap)) return 'title';
    if (ws.every(lower)) return 'lower';
    if (cap(ws[0]) && ws.slice(1).every(lower)) return 'sentence';
    return 'auto';
  }

  const GENITIVE_LEADS = new Set(['مبلغ', 'بمبلغ', 'لمبلغ', 'مدة', 'لمدة', 'بمدة', 'خلال', 'في', 'من', 'إلى',
    'الى', 'على', 'عن', 'حتى', 'بعد', 'قبل', 'مقابل', 'بمقابل', 'بمقدار', 'قيمة', 'بقيمة', 'لقيمة',
    'بواقع'].map(wordKey));
  // The word just before position i on the line, as a comparison key; '' when there is none.
  function wordBefore(text, i) {
    while (i > 0 && isSpace(text.charCodeAt(i - 1))) i--;
    let j = i;
    while (j > 0 && LETTER_RE.test(text[j - 1])) j--;
    return j < i ? wordKey(text.slice(j, i)) : '';
  }

  // Options that make the suggested words read like the words they replace. Only what the draft shows is copied;
  // everything else stays at its default.
  function mirrorOptions(text, W) {
    const o = {};
    const isCurrency = !!(W.unit && W.unit.kind === 'currency');
    if (W.lang === 'ar') {
      const n = parse.normalizeAr(W.raw);
      // Words whose form shows no case (ألف، مائة) are genitive after a preposition or a noun they complete
      // (بمبلغ ألف دينار، لمدة خمس سنوات).
      o.kase = W.kase === 'obl' || GENITIVE_LEADS.has(wordBefore(text, W.start)) ? 'obl' : 'nom';
      o.only = /^فقط/.test(n) || /لا غير$/.test(n);
      if (/مئ/.test(W.raw)) o.hundred = 'مئة';
      if (/ًا/.test(W.raw)) o.tanwin = 'before';
    } else {
      o.only = /(^|[^A-Za-z])only$/i.test(W.raw);
      const lead = text.slice(W.start, W.numStart).replace(/^say\b/i, '');
      o.enCurrencyFirst = isCurrency && /[A-Za-z$€£]/.test(lead);
      o.enCase = caseOf(text.slice(W.numStart, W.numEnd));
    }
    if (isCurrency && !W.currency) o.nationality = false;
    return o;
  }

  // Arabic number words for an unnamed thing agree with its gender; read the gender off the draft's own words.
  function genderOf(text, W) {
    if (!/^[0-9]{1,15}$/.test(W.int)) return 'm';
    const said = parse.normalizeAr(text.slice(W.numStart, W.numEnd));
    const as = (g) => parse.normalizeAr(words.plainAr(W.int, { gender: g, kase: W.kase === 'obl' ? 'obl' : 'nom' }));
    return said === as('f') && said !== as('m') ? 'f' : 'm';
  }

  // A draft may show more decimals than the unit has (USD 1.230, 3.0 shares); the words for it need only the ones
  // that count, and amount() refuses the rest.
  function dropSurplusZeros(value, unit) {
    const dot = value.indexOf('.');
    if (dot < 0) return value;
    const max = own(CUR, unit) ? CUR[unit].decimals : own(data.NOUNS, unit) ? 0 : 6;
    let frac = value.slice(dot + 1);
    while (frac.length > max && frac[frac.length - 1] === '0') frac = frac.slice(0, -1);
    return frac ? value.slice(0, dot) + '.' + frac : value.slice(0, dot);
  }

  // "If the figure is right, write …": the figure in the words' language, with the words' unit. A figure counted in
  // sub-units (500 فلس) is written in that sub-unit; a figure in a currency is written in its own currency; Arabic
  // words with no noun of their own take the noun that follows the bracketed figure («عشرين (25) سنة» → خمس وعشرين).
  // after: { tag, text } of the unit word after the brackets, or null.
  function wordsForFigure(text, F, W, cmp, after) {
    const o = mirrorOptions(text, W);
    let unit = 'plain';
    let value = F.int + (F.frac ? '.' + F.frac : '');
    let tailNoun = null;
    if (F.percent) unit = 'percent';
    else if (F.subUnit && own(data.AR_NOUN, F.subUnit) && !F.frac) {
      const fits = (c) => FAMILY_OF.get(CUR[c].ar.sub) === F.subUnit;
      const code = (W.currency && fits(W.currency) ? W.currency : null) || data.CURRENCY_ORDER.find(fits);
      unit = { ar: arNounOnly(data.AR_NOUN[F.subUnit]), en: code ? CUR[code].en.sub.map((x) => x.toLowerCase()) : undefined };
      if (!unit.en) delete unit.en;
    } else if (W.unit && W.unit.kind === 'currency') {
      const code = F.currency || codeFor(W, F);
      if (code) {
        unit = code;
        if (cmp.figureAsSub) {
          const per = BigInt(CUR[code].per);
          const v = BigInt(F.int);
          value = String(v / per) + '.' + String(v % per).padStart(digitsOfScale(CUR[code].per), '0');
        }
      }
    } else if (W.unit && W.unit.kind === 'noun' && own(data.NOUNS, W.unit.id)) unit = W.unit.id;
    else if (W.lang === 'ar' && !W.unit && !F.frac && after) {
      const t = after.tag;
      const noun = t.kind === 'noun' ? data.NOUNS[t.id].ar : t.kind === 'currency' && t.family ? data.AR_NOUN[t.family] : null;
      if (noun) {
        const r = BigInt(F.int) % 100n;
        // One and two are carried by the noun itself (سنة واحدة، سنتان): the words before it cannot be split off.
        if (r === 1n || r === 2n || BigInt(F.int) < 3n) o.gender = noun.g;
        else {
          unit = { ar: arNounOnly(noun) };
          tailNoun = noun;
        }
      }
    }
    if (unit === 'plain' && W.lang === 'ar' && !o.gender) o.gender = genderOf(text, W);
    value = dropSurplusZeros(value, typeof unit === 'string' ? unit : 'hissa');
    let r = words.amount(value, unit, o);
    if (!r.ok && unit !== 'plain' && unit !== 'percent') r = words.amount(value, 'plain', o);
    if (!r.ok) return null;
    if (!tailNoun) return { text: r[W.lang], noun: null };
    // The noun the count needs (ثلاث سنوات، خمس وعشرون سنة) comes off the end; it stays after the brackets.
    const ws = r.ar.split(' ');
    const n = Number(BigInt(F.int) % 100n);
    const form = n === 0 ? tailNoun.s : n <= 10 ? tailNoun.p : tailNoun.a;
    const k = form.split(' ').length;
    if (parse.normalizeAr(ws.slice(-k).join(' ')) !== parse.normalizeAr(form)) return null;
    const noun = ws.slice(-k).join(' ');
    return { text: ws.slice(0, -k).join(' '), noun: parse.normalizeAr(noun) === parse.normalizeAr(after.text) ? null : noun };
  }
  // An Arabic noun object without its adjective, as a custom noun for words.amount.
  function arNounOnly(n) {
    const out = {};
    Object.keys(n).forEach((k) => { if (k !== 'adj') out[k] = n[k]; });
    return out;
  }

  // "If the words are right, the figure is …": with the draft's own number of decimals where the words allow.
  function figureForWords(F, W, cmp, wFrac) {
    if (cmp.figureAsSub) return fmt(W.sub.value, '');
    if (wFrac === null) return null;
    let frac = wFrac;
    if (frac.length < F.frac.length && (frac === '' || W.decimal !== null)) frac = frac.padEnd(F.frac.length, '0');
    return fmt(W.int, frac);
  }

  function checkWords(text, unit, figs, list, push) {
    const cands = [];
    const enumerated = enumerationMarkers(text, unit, figs);
    figs.forEach((F) => {
      if (F.listMarker || enumerated.has(F)) return;
      within(list, F.outerStart, F.outerEnd, WORDS_GAP_MAX).forEach((W) => {
        let a;
        let b;
        if (W.start >= F.outerEnd) {
          a = F.outerEnd;
          b = W.start;
        } else if (W.end <= F.outerStart) {
          a = W.end;
          b = F.outerStart;
        } else {
          a = b = Math.max(F.outerStart, W.start); // the figure's mark runs into the words: they touch
        }
        if (b - a > WORDS_GAP_MAX) return;
        const gap = text.slice(a, b);
        if (!gapAllowed(gap, WORDS_GAP)) return;
        const touch = isBlank(text, a, b);
        if (!touch && !F.bracketed && !W.bracketed) return;
        if (!crossCellOk(text, unit, F, W)) return;
        cands.push({ F: F, W: W, len: b - a, touch: touch, pos: Math.min(F.start, W.start) });
      });
    });
    cands.sort((x, y) => x.len - y.len || x.pos - y.pos);
    const usedF = new Set();
    const usedW = new Set();
    cands.forEach((c) => {
      if (usedF.has(c.F) || usedW.has(c.W)) return;
      usedF.add(c.F);
      usedW.add(c.W);
      const F = c.F;
      const fu = figureUnit(text, F, c.W);
      const W = readingFor(text, F, c.W, fu);
      const cmp = compareWords(text, F, W);
      const wu = wordsUnit(W);
      let verdict = cmp.verdict;
      let code = cmp.code;
      let compared = true;
      if (!cmp.agrees && fu && wu && !sameUnit(fu, wu)) {
        // Different currencies: a conversion as often as a slip, so a person should look; the values say nothing.
        // Different things (7 days, one week; BHD 1,500, three months): nothing says they were meant to agree.
        if (fu.kind !== 'currency' || wu.kind !== 'currency') return;
        verdict = 'check';
        code = 'CURRENCY_DIFFERS';
        compared = false;
      }
      // Two numbers that merely sit side by side, a year before a remark, a reference number: when they disagree,
      // nothing says they were meant to agree. A unit beside the figure says it counts something, so it is no
      // reference however it is introduced ("مساحة العقار 625 متراً مربعاً", "Rent of the flat: 450 (four hundred) dinars").
      const after = unitAfter(text, F, W, unit);
      const counted = (fu && fu.kind !== 'percent') || !!after;
      if (!cmp.agrees && compared && ((c.touch && !F.bracketed && !W.bracketed) || F.yearLike ||
        (!counted && refLike(text, F, unit)))) return;
      if (cmp.agrees && F.currency && W.currency && F.currency !== W.currency) {
        verdict = 'check';
        code = 'CURRENCY_DIFFERS';
      }
      const wFrac = cmp.figureAsSub ? '' : wordsFraction(W, cmp.scale);
      const d = {
        figure: fmt(F.int, F.frac),
        figureValue: F.int + (F.frac ? '.' + F.frac : ''),
        wordsValue: cmp.figureAsSub ? fmt(W.sub.value, '') : fmt(W.int, wFrac || ''),
        lang: W.lang,
        currency: F.currency || W.currency || null,
        figureCurrency: F.currency || (fu && fu.kind === 'currency' && fu.codes.length === 1 ? fu.codes[0] : null),
        wordsCurrency: W.currency || (wu && wu.kind === 'currency' && wu.codes.length === 1 ? wu.codes[0] : null),
        figureFrac: F.frac,
        wordsFrac: wFrac,
        decimal: W.decimal,
        subValue: W.sub ? W.sub.value : null,
        subFamily: W.sub ? W.sub.family : F.subUnit || null,
        scale: cmp.scale,
        figureCounts: cmp.figureAsSub ? 'sub' : 'main',
        reason: cmp.reason,
        compared: compared,
        wordsForFigure: null,
        nounForFigure: null,
        figureForWords: verdict === 'mismatch' ? figureForWords(F, W, cmp, wFrac) : null
      };
      // No words to offer when they would assert what the checker says it cannot tell: a scale no currency names.
      const scaleGuess = cmp.reason === 'SCALE_UNKNOWN' && !F.currency && !W.currency;
      if (verdict !== 'ok' && compared && !scaleGuess) {
        const wf = wordsForFigure(text, F, W, cmp, after);
        if (wf) {
          d.wordsForFigure = wf.text;
          d.nounForFigure = wf.noun;
        }
      }
      push('words', verdict, code, unit, [
        { start: F.start, end: F.end, role: 'figure' },
        { start: W.start, end: W.end, role: 'words' }
      ], d);
    });
  }

  // ---------------------------------------------------------------------------
  // Dates: check 3 (Hijri against Gregorian), check 2 (weekdays), check 5 (no such date)
  // ---------------------------------------------------------------------------

  const plainDate = (h) => ({ y: h.y, m: h.m, d: h.d });

  // The text between two hits on one line, whichever comes first.
  function between(text, x, y) {
    if (x.end <= y.start) return text.slice(x.end, y.start);
    if (y.end <= x.start) return text.slice(y.end, x.start);
    return null;
  }

  // Two dates of one calendar, or two weekdays, joined by "to", "until", «إلى», «حتى» … make a range: "from
  // 1 January 2026 to 3 January 2026 (Thursday to Saturday)". member -> { first, second, start, end }.
  const RANGE_JOIN_RE = /^\s*(?:to|until|till|through|thru|-|–|—|و?\s*(?:إلى|الى|حتى|لغاية))\s*$/i;
  function rangesOf(text, list, same) {
    const ranges = new Map();
    for (let i = 0; i + 1 < list.length; i++) {
      const x = list[i];
      const y = list[i + 1];
      if (!same(x, y) || x.end > y.start || !RANGE_JOIN_RE.test(text.slice(x.end, y.start))) continue;
      const r = { first: x, second: y, start: x.start, end: y.end };
      ranges.set(x, r);
      ranges.set(y, r);
      i++;
    }
    return ranges;
  }
  const uniqueRanges = (m) => Array.from(new Set(m.values()));

  // Hijri date hit -> the Gregorian date hit it is paired with, on this line. Each date is used once, closest first.
  // A Hijri range beside a Gregorian range pairs start with start and end with end; a date of one range is never
  // paired with a date of the other range otherwise ("29 Dhu al-Hijjah 1448 AH (16 June 2026 …" is the end of one
  // range next to the start of the other).
  function hijriPairs(text, hits) {
    const hij = hits.filter((h) => h.valid && h.calendar === 'hijri');
    const greg = hits.filter((h) => h.valid && h.calendar === 'gregorian');
    const any = () => true;
    const hr = rangesOf(text, hij, any);
    const gr = rangesOf(text, greg, any);
    const pairs = new Map();
    const usedG = new Set();
    uniqueRanges(hr).forEach((R) => {
      uniqueRanges(gr).forEach((G) => {
        if (pairs.has(R.first) || usedG.has(G.first)) return;
        const gap = between(text, R, G);
        if (gap === null || !gapAllowed(gap, HIJRI_GAP)) return;
        pairs.set(R.first, G.first);
        pairs.set(R.second, G.second);
        usedG.add(G.first);
        usedG.add(G.second);
      });
    });
    const cands = [];
    hij.forEach((h) => {
      if (pairs.has(h)) return;
      within(greg, h.start, h.end, HIJRI_GAP_MAX).forEach((g) => {
        if (usedG.has(g) || (hr.has(h) && gr.has(g))) return;
        const gap = between(text, h, g);
        if (gap !== null && gapAllowed(gap, HIJRI_GAP)) cands.push({ h: h, g: g, len: gap.length, pos: Math.min(h.start, g.start) });
      });
    });
    cands.sort((x, y) => x.len - y.len || x.pos - y.pos);
    cands.forEach((c) => {
      if (pairs.has(c.h) || usedG.has(c.g)) return;
      pairs.set(c.h, c.g);
      usedG.add(c.g);
    });
    return pairs;
  }

  // The Gregorian day a Hijri date stands for. A 30th that Umm al-Qura does not have (its month has 29 days) stands
  // for the day after the 29th, which is what a locally sighted 30-day month would make it. null when the date is
  // outside the conversion range or there is no Hijri calendar.
  function gregorianOfHijri(h) {
    const g = dates.fromHijri(h);
    if (g) return { date: g, thirtieth: false };
    if (h.d === 30 && dates.hijriMonthLength(h.y, h.m) === 29) {
      const next = dates.fromHijri(h.m === 12 ? { y: h.y + 1, m: 1, d: 1 } : { y: h.y, m: h.m + 1, d: 1 });
      if (next) return { date: next, thirtieth: true };
    }
    return null;
  }

  const numericIn = (lang, date, calendar) =>
    (lang === 'ar' ? dates.numericAr(date, calendar) : dates.numericEn(date, calendar));

  function checkHijri(text, unit, pairs, push) {
    if (!dates.hijriSupported()) return;
    const lang = langOf(text.slice(unit.start, unit.end));
    pairs.forEach((g, h) => {
      const conv = gregorianOfHijri(plainDate(h));
      const hFor = dates.toHijri(plainDate(g));
      if (!conv || !hFor) return;
      const days = Math.abs(dates.daysBetween(plainDate(g), conv.date));
      let verdict;
      let code;
      if (conv.thirtieth) {
        verdict = days <= 1 ? 'check' : 'mismatch';
        code = days <= 1 ? 'HIJRI_ONE_DAY' : 'HIJRI_DIFFERS';
      } else if (days === 0) {
        verdict = 'ok';
        code = 'HIJRI_OK';
      } else if (days === 1) {
        verdict = 'check';
        code = 'HIJRI_ONE_DAY';
      } else {
        verdict = 'mismatch';
        code = 'HIJRI_DIFFERS';
      }
      push('hijri', verdict, code, unit, [
        { start: g.start, end: g.end, role: 'date' },
        { start: h.start, end: h.end, role: 'hijri' }
      ], {
        hijri: plainDate(h),
        gregorian: plainDate(g),
        days: days,
        thirtieth: conv.thirtieth,
        hijriForGregorian: hFor,
        gregorianForHijri: conv.date,
        lang: lang,
        hijriText: numericIn(lang, hFor, 'hijri'),
        gregorianText: numericIn(lang, conv.date, 'gregorian')
      });
    });
  }

  // The weekday as the draft should have written it, in the weekday word's own language and form.
  function weekdayText(text, w, index) {
    if (w.lang === 'ar') return (/^يوم/.test(parse.normalizeAr(w.raw)) ? 'يوم ' : '') + CAL.weekdays.ar[index];
    const name = CAL.weekdays.en[index];
    return w.raw === w.raw.toUpperCase() ? name.toUpperCase() : name;
  }

  // An Arabic weekday name stands for a day only where a day is expected: with يوم, at the start of a statement or
  // after punctuation, or after a word that leads to a date or a time. Elsewhere it is part of a name (عبدالرحمن
  // الخميس، عبد الأحد) or the number two agreeing with its noun (الشريكين الاثنين).
  const WEEKDAY_LEADS = new Set(['يوم', 'اليوم', 'في', 'تاريخ', 'التاريخ', 'بتاريخ', 'الموافق', 'المصادف', 'الواقع',
    'صباح', 'مساء', 'ظهر', 'ظهيرة', 'عصر', 'فجر', 'نهار', 'من', 'إلى', 'الى', 'حتى', 'لغاية', 'و', 'أو', 'او', 'بين',
    'منذ', 'قبل', 'بعد', 'خلال', 'ابتداء', 'اعتبارا', 'ل', 'لـ', 'عن', 'على', 'يومي', 'أيام', 'ايام'].map(wordKey));
  function weekdayInPlace(text, unit, w) {
    if (w.lang !== 'ar' || /^يوم/.test(parse.normalizeAr(w.raw))) return true;
    let i = w.start;
    while (i > unit.start && isSpace(text.charCodeAt(i - 1))) i--;
    if (i === unit.start || !LETTER_RE.test(text[i - 1])) return true;
    let j = i;
    while (j > unit.start && LETTER_RE.test(text[j - 1])) j--;
    const k = wordKey(text.slice(j, i));
    return WEEKDAY_LEADS.has(k) || (k.length > 2 && 'وف'.indexOf(k[0]) >= 0 && WEEKDAY_LEADS.has(k.slice(1)));
  }

  function checkWeekdays(text, unit, weekdays, hits, pairs, opts, push) {
    const placed = weekdays.filter((w) => weekdayInPlace(text, unit, w));
    // A range of weekdays beside a range of dates: first with first, second with second. A weekday range with no
    // date range beside it does not say which day goes with which date.
    const wr = rangesOf(text, placed, () => true);
    const dr = rangesOf(text, hits.filter((h) => h.valid), (x, y) => x.calendar === y.calendar);
    const forced = new Map();
    uniqueRanges(wr).forEach((R) => {
      uniqueRanges(dr).forEach((G) => {
        if (forced.has(R.first)) return;
        const gap = between(text, R, G);
        if (gap === null || gap.length > WEEKDAY_GAP_MAX || !gapAllowed(gap, WEEKDAY_GAP)) return;
        forced.set(R.first, G.first);
        forced.set(R.second, G.second);
      });
    });
    placed.forEach((w) => {
      let best = null;
      if (forced.has(w)) best = { h: forced.get(w) };
      else if (wr.has(w)) return;
      else {
        within(hits, w.start, w.end, WEEKDAY_GAP_MAX).forEach((h) => {
          const gap = between(text, w, h);
          if (gap === null || !gapAllowed(gap, WEEKDAY_GAP)) return;
          const after = h.start >= w.end;
          // Nearest first; at the same distance the date after the weekday, the usual order.
          if (!best || gap.length < best.len || (gap.length === best.len && after && !best.after)) {
            best = { h: h, len: gap.length, after: after };
          }
        });
      }
      if (!best || !best.h.valid) return;
      const h = best.h;
      const stated = w.weekday;
      const d = {
        stated: stated,
        statedAr: CAL.weekdays.ar[stated],
        statedEn: CAL.weekdays.en[stated],
        lang: w.lang,
        raw: h.raw,
        thirtieth: false,
        viaHijri: null,
        fitsIf: null,
        alt: null
      };
      let tested = h;
      let actual;
      let verdict;
      let code;
      const partner = h.calendar === 'hijri' ? pairs.get(h) : null;
      if (h.calendar === 'gregorian' || partner) {
        // A Hijri date paired with a Gregorian one: the Gregorian date is the one the weekday must fit.
        const g = partner || h;
        if (partner) d.viaHijri = plainDate(h);
        tested = g;
        actual = dates.weekday(plainDate(g));
        d.date = { y: g.y, m: g.m, d: g.d, calendar: 'gregorian' };
        d.raw = g.raw;
        if (actual === stated) {
          verdict = 'ok';
          code = 'WEEKDAY_OK';
        } else if (g.ambiguous && g.alt && dates.weekday(g.alt) === stated) {
          verdict = 'check';
          code = 'WEEKDAY_IF_MONTH_FIRST';
          // With day-first reading the other reading is month first, and the other way round.
          d.fitsIf = opts.dayFirst ? 'monthFirst' : 'dayFirst';
          d.alt = plainDate(g.alt);
        } else {
          verdict = 'mismatch';
          code = 'WEEKDAY_DIFFERS';
        }
      } else {
        if (!dates.hijriSupported()) return;
        const conv = gregorianOfHijri(plainDate(h));
        if (!conv) return;
        actual = dates.weekday(conv.date);
        d.date = { y: h.y, m: h.m, d: h.d, calendar: 'hijri' };
        d.thirtieth = conv.thirtieth;
        const off = (stated - actual + 7) % 7;
        if (off === 0 && !conv.thirtieth) {
          verdict = 'ok';
          code = 'WEEKDAY_OK';
        } else if (off === 0 || off === 1 || off === 6) {
          verdict = 'check';
          code = 'WEEKDAY_HIJRI_ONE_DAY';
        } else {
          verdict = 'mismatch';
          code = 'WEEKDAY_DIFFERS';
        }
      }
      d.actual = actual;
      d.actualAr = CAL.weekdays.ar[actual];
      d.actualEn = CAL.weekdays.en[actual];
      d.weekdayText = weekdayText(text, w, actual);
      push('weekday', verdict, code, unit, [
        { start: w.start, end: w.end, role: 'weekday' },
        { start: tested.start, end: tested.end, role: 'date' }
      ], d);
    });
  }

  const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  const isLeap = (y) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;

  function checkDates(unit, hits, push) {
    hits.forEach((h) => {
      if (h.valid) return;
      let monthDays = null;
      if (h.calendar === 'gregorian' && h.m >= 1 && h.m <= 12) monthDays = h.m === 2 && isLeap(h.y) ? 29 : MONTH_DAYS[h.m - 1];
      push('date', 'mismatch', 'NO_SUCH_DATE', unit, [{ start: h.start, end: h.end, role: 'date' }], {
        raw: h.raw, y: h.y, m: h.m, d: h.d, calendar: h.calendar, monthDays: monthDays
      });
    });
  }

  // ---------------------------------------------------------------------------
  // Check 4 — table totals
  // ---------------------------------------------------------------------------

  const TOTAL_LABELS = ['total', 'grand total', 'sub total', 'subtotal', 'sub-total', 'sum', 'المجموع', 'الإجمالي',
    'الاجمالي', 'المجموع الكلي', 'المجموع الفرعي', 'الإجمالي الكلي', 'مجموع', 'إجمالي', 'الجملة']
    .map((s) => wordKey(s));
  // "Sum insured" heads an insurance schedule's cover, not a total.
  const NOT_TOTAL = [/^sum (insured|assured)\b/];
  // Words after the total word that only say what is totalled: "Total due", "Total amount (BHD)", «الإجمالي المستحق».
  // Any other word makes the label weak ("Total loss of the stored goods", "Total Consideration" in a contents list):
  // such a row is a total only if it adds up.
  const TOTAL_QUALIFIERS = new Set(['amount', 'amounts', 'due', 'payable', 'paid', 'receivable', 'price', 'cost',
    'costs', 'value', 'values', 'sum', 'sums', 'of', 'for', 'the', 'in', 'all', 'to', 'be', 'subtotal', 'subtotals',
    'sub', 'totals', 'net', 'gross', 'fee', 'fees', 'rent', 'balance', 'outstanding', 'claimed', 'claims', 'owed',
    'overall', 'final', 'grand', 'general', 'payment', 'payments', 'incl', 'including', 'inclusive', 'excl',
    'excluding', 'exclusive', 'vat', 'tax', 'before', 'after', 'carried', 'brought', 'forward', 'and',
    'المستحق', 'المستحقة', 'الكلي', 'الكلية', 'العام', 'العامة', 'النهائي', 'النهائية', 'الفرعي', 'الفرعية', 'المبلغ',
    'المبالغ', 'القيمة', 'الدفعات', 'المطالب', 'المطالبة', 'به', 'بها', 'للدفع', 'السداد', 'شامل', 'شاملا', 'الضريبة',
    'غير', 'قبل', 'بعد', 'الأتعاب', 'الإيجار', 'الرصيد', 'و'].map(wordKey));
  const UNIT_TOKENS = new Set();
  unitPhrases.forEach((p) => phraseTokens(p).forEach((t) => UNIT_TOKENS.add(t)));
  const isQualifier = (w) => TOTAL_QUALIFIERS.has(w) || UNIT_TOKENS.has(w) ||
    (w.length > 3 && w.startsWith('ال') && (TOTAL_QUALIFIERS.has(w.slice(2)) || UNIT_TOKENS.has(w.slice(2))));
  // Words that make a row a deduction: "Less: advance paid", «يخصم: الدفعة المقدمة».
  const DEDUCT_WORDS = ['less', 'deduct', 'deduction', 'deductions', 'minus', 'خصم', 'يخصم', 'تخصم', 'ناقص', 'مخصوم',
    'يطرح', 'تطرح'].map(wordKey);
  const cellKey = (str) => wordKey(str).replace(/[\u200E\u200F\u061C\u202A-\u202E\u2066-\u2069]/g, '')
    .replace(/\s+/g, ' ').trim();
  const startsWithWord = (s, w) => s === w || (s.startsWith(w) && !LETTER_RE.test(s[w.length]));

  // The label of a total row: the cell starts with one of the words, and the word ends there (Total, Total:,
  // Total (BHD), Total (2 instalments), المجموع الكلي) — not Totally, not مجموعة. 'strong', 'weak' or null.
  function totalLabelKind(str) {
    const s = cellKey(str);
    if (NOT_TOTAL.some((re) => re.test(s))) return null;
    let best = null;
    TOTAL_LABELS.forEach((w) => { if (startsWithWord(s, w) && (best === null || w.length > best.length)) best = w; });
    if (best === null) return null;
    // A bracketed remark says what the total covers and leaves it a total.
    const rest = s.slice(best.length).replace(/\([^)]*\)|\[[^\]]*\]/g, ' ');
    const ws = rest.match(/[\p{L}\p{M}]+/gu) || [];
    return ws.every(isQualifier) ? 'strong' : 'weak';
  }
  function isDeductLabel(str) {
    const s = cellKey(str);
    return DEDUCT_WORDS.some((w) => startsWithWord(s, w)) && !/^less than\b/.test(s);
  }

  // A cell's number: exactly one figure with nothing round it but spaces, its currency mark, a percent sign, a minus
  // or one pair of brackets (an accounting negative). mixed: the cell has digits outside a date but is not such a
  // number ("2,500 (paid)"), so a column that holds it cannot be summed with confidence.
  function readCell(text, c, figs, dateHits) {
    const inCell = figs.filter((F) => F.start >= c.start && F.end <= c.end);
    const info = { numeric: false, mixed: false, F: null, neg: false, label: null, deduct: false };
    if (inCell.length === 1) {
      const F = inCell[0];
      const before = text.slice(c.start, Math.max(c.start, F.outerStart)).replace(/[\s\u200E\u200F\u061C\u202A-\u202E\u2066-\u2069]/g, '');
      const after = text.slice(Math.min(c.end, F.outerEnd), c.end).replace(/[\s\u200E\u200F\u061C\u202A-\u202E\u2066-\u2069%٪]/g, '');
      const open = /^\(?[-−]?$|^[-−]?\($/.test(before);
      const bracketed = before.indexOf('(') >= 0;
      if (open && after === (bracketed ? ')' : '') && F.outerStart >= c.start && F.outerEnd <= c.end) {
        info.numeric = true;
        info.F = F;
        info.neg = bracketed || /[-−]/.test(before);
        return info;
      }
    }
    let digits = false;
    for (let i = c.start; i < c.end && !digits; i++) {
      if (DIGIT_RE.test(text[i]) && !dateHits.some((h) => h.start <= i && i < h.end)) digits = true;
    }
    info.mixed = digits;
    const str = text.slice(c.start, c.end);
    info.label = totalLabelKind(str);
    info.deduct = !info.label && isDeductLabel(str);
    return info;
  }

  // The figure of a numeric cell as a scaled integer with the given number of decimals.
  function scaled(cell, decimals) {
    const F = cell.F;
    const v = BigInt(F.int) * pow10(decimals) + (F.frac ? BigInt(F.frac) * pow10(decimals - F.frac.length) : 0n);
    return cell.neg ? -v : v;
  }
  const isSerialCell = (c, i) => !c.F.frac && !c.F.currency && !c.F.percent && c.F.int === String(i + 1);

  // What one column has seen so far, read top down: every candidate sum of the spec kept as a running sum, so that a
  // table of thousands of rows is read once. Values are scaled to the table's largest number of decimals, S.
  // signed: deductions taken away; plain: as written (for the SIGN reason).
  function newColumn() {
    return {
      count: 0, pct: 0, dec: 0, // numeric cells above, how many of them are percentages, their largest decimals
      B: 0n, Bplain: 0n, Bn: 0, serial: true, Bweak: 0n, // cells not in a total row
      C: 0n, Cn: 0, prev: null, // cells of the total rows; the previous total row's cell
      seg: null
    };
  }
  function newSegment() {
    return { A: 0n, Aplain: 0n, n: 0, weak: 0n, weakN: 0, mixed: false, min: null, max: null, last: null,
      run: 0n, implicit: 0, lastSub: 0n, afterSub: 0n };
  }

  function checkTable(text, rows, figsByUnit, datesByUnit, push) {
    const info = rows.map((u) => ({
      unit: u, cells: u.cells.map((c) => readCell(text, c, figsByUnit[u.index], datesByUnit[u.index])),
      label: null, deduct: false
    }));
    // A year heading a column ("2025", "2026") is a label, not a value.
    if (info.length) info[0].cells.forEach((c) => { if (c.numeric && c.F.yearLike) c.numeric = false; });
    let S = 0;
    let width = 0;
    info.forEach((r) => {
      width = Math.max(width, r.cells.length);
      r.cells.forEach((c) => { if (c.numeric) S = Math.max(S, c.F.frac.length); });
      // A header that names a "Total" column holds no figure: only a row with a label and a number is a total row.
      if (r.cells.some((c) => c.numeric)) {
        const kinds = r.cells.map((c) => c.label);
        r.label = kinds.indexOf('strong') >= 0 ? 'strong' : kinds.indexOf('weak') >= 0 ? 'weak' : null;
        r.deduct = !r.label && r.cells.some((c) => c.deduct);
      }
    });
    const cols = [];
    for (let c = 0; c < width; c++) cols.push(newColumn());
    // The rows since the previous total row, whatever they hold: how many cells they have.
    let seg = { rows: 0, minLen: Infinity, maxLen: -Infinity };
    let hasPrev = false;
    cols.forEach((st) => { st.seg = newSegment(); });
    const value = (r, cell) => {
      const v = scaled(cell, S);
      return { signed: r.deduct && !cell.neg ? -v : v, plain: v };
    };

    info.forEach((r, ri) => {
      if (r.label) {
        const results = [];
        r.cells.forEach((cell, col) => {
          if (!cell.numeric) return;
          let use = evaluateTotal(cols[col], seg, hasPrev, r, cell, col, S);
          if (!use || (use.verdict !== 'ok' && use.misaligned)) {
            // A pasted table whose total label spans merged cells has fewer cells in its total row; read from the
            // right then.
            const shift = ri > 0 ? info[ri - 1].cells.length - r.cells.length : 0;
            if (shift > 0 && col + shift < width) {
              const right = evaluateTotal(cols[col + shift], seg, hasPrev, r, cell, col, S);
              if (right && (right.verdict === 'ok' || !use)) use = right;
            }
          }
          if (use) results.push({ cell: cell, use: use });
        });
        if (r.label === 'strong' || (results.length && results.every((x) => x.use.verdict === 'ok'))) {
          results.forEach((x) => push('total', x.use.verdict, x.use.code, r.unit,
            [{ start: x.cell.F.start, end: x.cell.F.end, role: 'total' }], x.use.data));
          cols.forEach((st, c) => {
            const cell = r.cells[c];
            st.prev = cell && cell.numeric ? value(r, cell).signed : null;
            if (cell && cell.numeric) {
              st.C += st.prev;
              st.Cn++;
              st.count++;
              if (cell.F.percent) st.pct++;
              st.dec = Math.max(st.dec, cell.F.frac.length);
            }
            st.seg = newSegment();
          });
          seg = { rows: 0, minLen: Infinity, maxLen: -Infinity };
          hasPrev = true;
          return;
        }
        // A weak label that does not add up names an item ("Total loss of the stored goods"): read it as one.
        r.weak = true;
      }
      seg.rows++;
      seg.minLen = Math.min(seg.minLen, r.cells.length);
      seg.maxLen = Math.max(seg.maxLen, r.cells.length);
      cols.forEach((st, c) => {
        const cell = r.cells[c];
        if (!cell) return;
        const g = st.seg;
        if (cell.mixed) g.mixed = true;
        if (!cell.numeric) return;
        const v = value(r, cell);
        st.serial = st.serial && isSerialCell(cell, st.Bn);
        st.B += v.signed;
        st.Bplain += v.plain;
        st.Bn++;
        st.count++;
        if (cell.F.percent) st.pct++;
        st.dec = Math.max(st.dec, cell.F.frac.length);
        if (r.weak) {
          st.Bweak += v.signed;
          g.weak += v.signed;
          g.weakN++;
        }
        // A row equal to the sum of the rows before it is a subtotal without a label ("Carried forward").
        if (g.n - g.implicit >= 2 && v.signed === g.run) {
          g.implicit++;
          g.lastSub = v.signed;
          g.afterSub = 0n;
        } else {
          g.run += v.signed;
          g.afterSub += v.signed;
        }
        g.A += v.signed;
        g.Aplain += v.plain;
        g.n++;
        g.min = g.min === null || v.signed < g.min ? v.signed : g.min;
        g.max = g.max === null || v.signed > g.max ? v.signed : g.max;
        g.last = v.signed;
      });
    });
  }

  // One total cell against what its column holds above it. st: the column read against (the same column unless the
  // row is right-aligned); col: the total cell's own column, for data. null when there is nothing to test.
  function evaluateTotal(st, seg, hasPrev, r, totalCell, col, S) {
    if (st.count < 2) return null;
    // Item numbers 1, 2, 3 … in order are a column of serials, not amounts.
    if (st.Bn > 0 && st.serial) return null;
    const g = st.seg;
    const total = scaled(totalCell, S);
    const decimals = Math.max(st.dec, totalCell.F.frac.length);
    const out = (v) => fmtScaled(v / pow10(S - decimals), decimals);
    const cands = [];
    if (g.n) cands.push(['A', g.A]);
    if (st.Bn) cands.push(['B', st.B]);
    if (st.Cn) cands.push(['C', st.C]);
    if (st.prev !== null) cands.push(['D', st.prev + g.A]);
    if (g.implicit) {
      cands.push(['B2', g.run]);
      cands.push(['D2', g.lastSub + g.afterSub]);
    }
    const d = {
      column: col + 1,
      sum: out(g.A),
      allRows: out(st.B),
      total: out(total),
      difference: out(total > g.A ? total - g.A : g.A - total),
      rows: g.n,
      decimals: decimals,
      candidate: null,
      reason: null
    };
    const found = (hit) => {
      d.candidate = hit[0];
      d.sum = out(hit[1]);
      d.difference = out(0n);
      return { verdict: 'ok', code: 'TOTAL_OK', data: d };
    };
    let hit = cands.find((c) => c[1] === total);
    if (hit) return found(hit);
    // Rows labelled like a total that did not add up were read as items; this total may leave them out.
    if (g.weakN || st.Bweak !== 0n) {
      hit = [['A', g.A - g.weak], ['B', st.B - st.Bweak]].find((c) => c[1] === total);
      if (hit) return found(hit);
    }
    // A column of rates with a blended rate in the total row: a total between the smallest and the largest rate is
    // an average, not a sum, and nothing says it is wrong.
    if (totalCell.F.percent && st.pct === st.count && g.n && total >= g.min && total <= g.max) return null;
    // Rows whose cells do not line up, a cell that is not a clean number, or a total equal to the last row (a running
    // balance) leave the sum unproven: say so instead of calling it wrong.
    const misaligned = seg.rows ? seg.minLen !== seg.maxLen || r.cells.length !== seg.minLen : false;
    const last = g.n ? g.last === total : false;
    const plainHit = g.Aplain !== g.A && (g.Aplain === total || st.Bplain === total);
    if (!hasPrev && !misaligned && !g.mixed && !last && !g.implicit && !plainHit && !g.weakN && st.Bweak === 0n) {
      return { verdict: 'mismatch', code: 'TOTAL_DIFFERS', data: d };
    }
    d.reason = misaligned ? 'COLUMNS' : g.mixed ? 'MIXED' : last ? 'LAST_ROW' : plainHit ? 'SIGN' :
      g.weakN || st.Bweak !== 0n ? 'LABEL' : 'EARLIER_TOTALS';
    return { verdict: 'check', code: 'TOTAL_UNCLEAR', data: d, misaligned: misaligned };
  }

  // ---------------------------------------------------------------------------
  // check()
  // ---------------------------------------------------------------------------

  function options(opts) {
    const given = opts !== null && typeof opts === 'object' ? opts : {};
    const ch = given.checks !== null && typeof given.checks === 'object' ? given.checks : {};
    const checks = {};
    CHECKS.forEach((k) => { checks[k] = ch[k] !== false; });
    return { dayFirst: given.dayFirst !== false, checks: checks };
  }

  const now = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());
  const TYPE_ORDER = { date: 0, weekday: 1, hijri: 2, words: 3, total: 4 };

  function check(text, opts) {
    if (typeof text !== 'string') throw new TypeError('check: text must be a string');
    const t0 = now();
    const o = options(opts);
    const units = textToUnits(text);
    const dateHits = dates.findDates(text, { dayFirst: o.dayFirst });
    const skip = dateHits.map((h) => ({ start: h.start, end: h.end }));
    const figs = o.checks.words || o.checks.totals ? parse.findFigures(text, { skip: skip }) : [];
    const list = o.checks.words ? parse.findWords(text, { skip: skip }) : [];
    const weekdays = o.checks.weekday ? dates.findWeekdays(text) : [];
    const figsBy = bucket(units, figs);
    const wordsBy = bucket(units, list);
    const datesBy = bucket(units, dateHits);
    const weekdaysBy = bucket(units, weekdays);

    const findings = [];
    const push = (type, verdict, code, unit, spans, d) => {
      spans.sort((a, b) => a.start - b.start);
      findings.push({ id: null, type: type, verdict: verdict, code: code, unit: unit.index, line: unit.line,
        spans: spans, data: d });
    };

    units.forEach((u) => {
      const hits = datesBy[u.index];
      if (o.checks.words) checkWords(text, u, figsBy[u.index], wordsBy[u.index], push);
      const pairs = hits.length > 1 && (o.checks.hijri || o.checks.weekday) ? hijriPairs(text, hits) : new Map();
      if (o.checks.hijri) checkHijri(text, u, pairs, push);
      if (o.checks.weekday) checkWeekdays(text, u, weekdaysBy[u.index], hits, pairs, o, push);
      if (o.checks.dates) checkDates(u, hits, push);
    });
    let tables = 0;
    for (let i = 0; i < units.length;) {
      if (units[i].kind !== 'row') {
        i++;
        continue;
      }
      let j = i;
      while (j < units.length && units[j].kind === 'row' && units[j].table === units[i].table) j++;
      if (o.checks.totals) checkTable(text, units.slice(i, j), figsBy, datesBy, push);
      tables++;
      i = j;
    }

    findings.sort((a, b) => a.spans[0].start - b.spans[0].start || TYPE_ORDER[a.type] - TYPE_ORDER[b.type] ||
      a.spans[a.spans.length - 1].end - b.spans[b.spans.length - 1].end);
    const zero = () => ({ mismatch: 0, check: 0, ok: 0 });
    const counts = zero();
    const byType = {};
    TYPES.forEach((t) => { byType[t] = zero(); });
    findings.forEach((f, i) => {
      f.id = 'f' + (i + 1);
      counts[f.verdict]++;
      byType[f.type][f.verdict]++;
    });
    const lines = text === '' ? 0 : splitLines(text).length - (/[\r\n]$/.test(text) ? 1 : 0);
    return {
      findings: findings,
      units: units,
      stats: { chars: text.length, lines: lines, tables: tables, ms: Math.round((now() - t0) * 10) / 10,
        counts: counts, byType: byType }
    };
  }

  // ---------------------------------------------------------------------------
  // describe() — every sentence a person reads
  // ---------------------------------------------------------------------------

  const TITLES = {
    VALUE_DIFFERS: ['Words and figure differ', 'الكتابة بالحروف لا تطابق الرقم'],
    FRACTION_NOT_IN_WORDS: ['Words stop short of the figure', 'الكتابة بالحروف أغفلت كسر الرقم'],
    FRACTION_NOT_IN_FIGURE: ['Figure stops short of the words', 'الرقم أغفل كسراً ورد في الكتابة بالحروف'],
    FRACTION_DIFFERS: ['Words and figure differ after the point', 'الكسر في الكتابة بالحروف يخالف كسر الرقم'],
    CURRENCY_DIFFERS: ['Different currencies', 'العملة في الرقم غير العملة في الكتابة بالحروف'],
    UNCLEAR_WORDS: ['Could not read these words as a number', 'تعذّرت قراءة الكتابة بالحروف بوصفها عدداً'],
    PERCENT_ONE_SIDE: ['Compare by eye', 'تلزم المقارنة بالنظر'],
    FRACTION_UNCLEAR: ['Compare by eye', 'تلزم المقارنة بالنظر'],
    AGREES: ['Words and figure agree', 'الكتابة بالحروف تطابق الرقم'],
    // «يوم الأسبوع», not «اليوم»: the bare word also means the day of the month, and today.
    WEEKDAY_DIFFERS: ['Wrong weekday', 'يوم الأسبوع لا يوافق التاريخ'],
    WEEKDAY_IF_MONTH_FIRST: ['Weekday fits only if the month comes first',
      'يوم الأسبوع لا يوافق التاريخ إلا إذا قُرئ الشهر قبل اليوم'],
    WEEKDAY_HIJRI_ONE_DAY: ['Weekday is a day off the calendar', 'يوم الأسبوع يخالف التقويم بيوم واحد'],
    WEEKDAY_OK: ['Weekday and date agree', 'يوم الأسبوع يوافق التاريخ'],
    HIJRI_DIFFERS: ['Hijri and Gregorian dates differ', 'التاريخ الهجري لا يوافق التاريخ الميلادي'],
    HIJRI_ONE_DAY: ['Hijri date is a day off the calendar', 'التاريخ الهجري يخالف التقويم بيوم واحد'],
    HIJRI_OK: ['Hijri and Gregorian dates agree', 'التاريخ الهجري يوافق التاريخ الميلادي'],
    TOTAL_DIFFERS: ['Total does not add up', 'المجموع لا يساوي حاصل جمع البنود'],
    TOTAL_UNCLEAR: ['Could not confirm this total', 'تعذّر التحقق من هذا المجموع'],
    TOTAL_OK: ['Total adds up', 'المجموع يساوي حاصل جمع البنود'],
    NO_SUCH_DATE: ['No such date', 'تاريخ لا وجود له']
  };

  const LABELS = {
    ifFigure: ['If the figure is right, write', 'إذا كان الرقم صحيحاً، فاكتب'],
    ifWords: ['If the words are right, the figure is', 'إذا كانت الكتابة بالحروف صحيحة، فالرقم'],
    figureInWords: ['The figure in words', 'الرقم بالحروف'],
    fallsOn: ['The date falls on', 'يوافق التاريخ'],
    fallsOnUmmAlQura: ['By the Umm al-Qura calendar the date falls on', 'يوافق التاريخ وفق تقويم أم القرى'],
    ifGregorian: ['If the Gregorian date is right, the Hijri date is', 'إذا كان التاريخ الميلادي صحيحاً، فالتاريخ الهجري'],
    ifHijri: ['If the Hijri date is right, the Gregorian date is', 'إذا كان التاريخ الهجري صحيحاً، فالتاريخ الميلادي'],
    rowsAddUp: ['The rows add up to', 'حاصل جمع البنود'],
    allRowsAddUp: ['All the rows above it add up to', 'حاصل جمع جميع البنود التي تعلوه']
  };

  const UNCLEAR_REASONS = {
    ORDER: ['The number words are not in the usual order.', 'ألفاظ العدد ليست على الترتيب المعتاد.'],
    FRACTION_WORD: ['The words include a fraction such as a half or a quarter.',
      'تتضمن الكتابة بالحروف كسراً كالنصف أو الربع.'],
    UNKNOWN_TOKEN: ['One of the number words is misspelt or unusual.',
      'في أحد ألفاظ العدد خطأ إملائي أو صيغة غير مألوفة.']
  };

  const s = (v) => (v === null || v === undefined ? '' : String(v));
  const isDate = (x) => x !== null && typeof x === 'object' && typeof x.y === 'number';
  const dateIn = (lang, x, calendar) => (isDate(x) ? s(numericIn(lang, x, calendar)) : '');
  const dayMonth = (lang, x) => (isDate(x) ? x.d + ' ' +
    (lang === 'ar' ? CAL.gregorian.ar[x.m - 1] : CAL.gregorian.en[x.m - 1]) : '');
  const weekdayName = (lang, i) => s(CAL.weekdays[lang][i]);
  // "a Friday" / «يوم الجمعة»
  const aDay = (lang, i) => (lang === 'ar' ? 'يوم ' + weekdayName('ar', i) : 'a ' + weekdayName('en', i));
  const currencyName = (code, lang) => {
    if (!code || !own(CUR, code)) return s(code);
    const c = CUR[code];
    return lang === 'ar' ? c.ar.main.s + (c.ar.adj ? ' ' + c.ar.adj.s : '') : c.en.main[1];
  };

  // A count of sub-units in an Arabic sentence, the noun agreeing as wf-words makes it agree: one and two in words
  // (فلس واحد، فلساً واحداً، فلسان، فلسين), 3 … 10 with the plural, 11 … 99 with the accusative singular, else the
  // singular. kase: 'nom', 'acc' or 'gen', the case the sentence puts it in.
  function arSubPhrase(value, family, kase) {
    const n = data.AR_NOUN[family] && /^[0-9]+$/.test(String(value)) ? data.AR_NOUN[family] : null;
    if (!n) return fmt(s(value), '') + (family && data.AR_NOUN[family] ? ' ' + data.AR_NOUN[family].s : '');
    const v = BigInt(value);
    const r = Number(v % 100n);
    if (n.inv) return v === 1n ? n.s + ' ' + data.AR.one[n.g] : fmt(String(v), '') + ' ' + n.s;
    if (v === 1n) return kase === 'acc' ? n.a + ' ' + (n.g === 'f' ? data.AR.one.f : 'واحداً') : n.s + ' ' + data.AR.one[n.g];
    if (v === 2n) return n.d[kase === 'nom' ? 0 : 1];
    return fmt(String(v), '') + ' ' + (r >= 3 && r <= 10 ? n.p : r >= 11 ? n.a : n.s);
  }
  // «لا يتضمنها الرقم» for a number of sub-units, «لا يتضمنه» for one, «لا يتضمنهما» for two.
  const arPronounFor = (value) => (String(value) === '1' ? 'لا يتضمنه' : String(value) === '2' ? 'لا يتضمنهما' : 'لا يتضمنها');

  function wordsDetail(code, d, L) {
    const ar = L === 'ar';
    const hasSub = d.subValue !== null && d.subValue !== undefined;
    const sub = hasSub ? fmt(d.subValue, '') : '';
    const subName = subUnitName(d.subFamily, d.subValue, L);
    // In Arabic the sub-unit agrees with its count, and its case with the sentence: 5 فلوس، 50 فلساً، فلساً واحداً.
    const subAr = (v, kase) => arSubPhrase(v, d.subFamily, kase);
    // The words' value, with a sub-unit part that has no scale written out in full.
    const wvIn = (kase) => {
      if (d.figureCounts === 'sub' && subName) return ar ? subAr(d.subValue, kase) : s(d.wordsValue) + ' ' + subName;
      let w = s(d.wordsValue);
      if (d.wordsFrac === null && sub) w += ar ? ' و' + subAr(d.subValue, kase) : ' and ' + sub + ' ' + subName;
      return w;
    };
    const wv = wvIn('gen');
    const fig = d.figureCounts === 'sub' && subName ? (ar ? subAr(d.figureValue, 'nom') : s(d.figure) + ' ' + subName)
      : s(d.figure);
    switch (code) {
      case 'VALUE_DIFFERS':
        return ar ? 'الرقم المذكور ' + fig + '، في حين أن الكتابة بالحروف تفيد ' + wvIn('acc') + '.' +
          (d.nounForFigure ? ' وإذا كان الرقم صحيحاً، فيُكتب المعدود بعده «' + d.nounForFigure + '».' : '')
          : 'The figure says ' + fig + '. The words say ' + wv + '.';
      case 'FRACTION_NOT_IN_WORDS':
        return ar ? 'يتضمن الرقم بعد الفاصلة العشرية الأرقام ' + s(d.figureFrac) +
          '، في حين اقتصرت الكتابة بالحروف على العدد الصحيح.'
          : 'The figure ends in .' + s(d.figureFrac) + ' but the words give only the whole amount.';
      case 'FRACTION_NOT_IN_FIGURE':
        if (d.decimal) {
          return ar ? 'تضيف الكتابة بالحروف بعد الفاصلة العشرية الأرقام ' + s(d.wordsFrac) + '، ولا يتضمنها الرقم.'
            : 'The words add the decimals .' + s(d.wordsFrac) + ', which the figure does not show.';
        }
        return ar ? 'تضيف الكتابة بالحروف ' + subAr(d.subValue, 'acc') + ' ' + arPronounFor(d.subValue) + ' الرقم.'
          : 'The words add ' + sub + ' ' + subName + ' that the figure does not show.';
      case 'FRACTION_DIFFERS':
        return ar ? 'الأرقام بعد الفاصلة العشرية في الرقم هي ' + s(d.figureFrac) + '، أما في الكتابة بالحروف فهي ' +
          s(d.wordsFrac) + '.'
          : 'The figure ends in .' + s(d.figureFrac) + '. The words say .' + s(d.wordsFrac) + '.';
      case 'CURRENCY_DIFFERS':
        return ar ? 'عملة الرقم هي ' + s(d.figureCurrency) + ' (' + currencyName(d.figureCurrency, 'ar') +
          ')، أما عملة الكتابة بالحروف فهي ' + s(d.wordsCurrency) + ' (' + currencyName(d.wordsCurrency, 'ar') + ').' +
          (d.compared === false ? ' ولم تُقارَن القيمتان، إذ قد تكون إحداهما تحويلاً للأخرى.' : '')
          : 'The figure is in ' + s(d.figureCurrency) + '. The words say ' + currencyName(d.wordsCurrency, 'en') + '.' +
          (d.compared === false ? ' The amounts were not compared, as one may be a conversion of the other.' : '');
      case 'UNCLEAR_WORDS': {
        const r = UNCLEAR_REASONS[d.reason] || UNCLEAR_REASONS.ORDER;
        return ar ? r[1] + ' يُرجى مقارنة الكتابة بالحروف بالرقم بالنظر.' : r[0] + ' Compare them with the figure by eye.';
      }
      case 'PERCENT_ONE_SIDE':
        if (d.reason === 'FIGURE') {
          return ar ? 'الرقم نسبة مئوية، أما الكتابة بالحروف فليست كذلك. يُرجى المقارنة بالنظر.'
            : 'The figure is a percentage but the words are not. Compare them by eye.';
        }
        return ar ? 'الكتابة بالحروف نسبة مئوية، أما الرقم فليس كذلك. يُرجى المقارنة بالنظر.'
          : 'The words are a percentage but the figure is not. Compare them by eye.';
      case 'FRACTION_UNCLEAR': {
        const n = s(d.figureFrac).length;
        const per = d.scale ? fmt(String(d.scale), '') : '';
        if (d.reason === 'DIGITS') {
          return ar ? 'عدد الأرقام بعد الفاصلة العشرية في الرقم هو ' + n + '، في حين أن الوحدة الواحدة تساوي ' + per +
            ' ' + subName + '. يُرجى المقارنة بالنظر.'
            : 'The figure has ' + n + (n === 1 ? ' digit' : ' digits') + ' after the point, but there are ' + per +
            ' ' + subName + ' to the unit. Compare them by eye.';
        }
        if (d.reason === 'SUB_TOO_LARGE') {
          return ar ? 'تذكر الكتابة بالحروف ' + subAr(d.subValue, 'acc') + '، وهو ما يبلغ وحدة كاملة أو يزيد عليها. يُرجى المقارنة بالنظر.'
            : 'The words give ' + sub + ' ' + subName + ', which is a whole unit or more. Compare them by eye.';
        }
        if (d.reason === 'SUB_UNIT_FIGURE') {
          return ar ? 'الرقم معدود بوحدة «' + subName + '»، أما الكتابة بالحروف فلا تتفق معه في الوحدة. يُرجى المقارنة بالنظر.'
            : 'The figure counts ' + subName + ', but the words do not count in the same unit. Compare them by eye.';
        }
        return ar ? 'تعذّرت مطابقة الأرقام بعد الفاصلة العشرية في الرقم (' + s(d.figureFrac) + ') مع ' +
          (hasSub ? subAr(d.subValue, 'gen') : '') + ' في الكتابة بالحروف. يُرجى المقارنة بالنظر.'
          : 'The decimals of the figure (.' + s(d.figureFrac) + ') cannot be matched with the ' + sub + ' ' + subName +
          ' in the words. Compare them by eye.';
      }
      default:
        return ar ? 'يتفق الرقم والكتابة بالحروف على ' + wvIn('gen') + '.' : 'The figure and the words both say ' + wv + '.';
    }
  }

  function weekdayDetail(code, d, L) {
    const ar = L === 'ar';
    const cal = d.date && d.date.calendar === 'hijri' ? 'hijri' : 'gregorian';
    const date = dateIn(L, d.date, cal);
    // A 30th that the Umm al-Qura month does not have is read as the day after the 29th.
    const thirtieth = ar ? 'ليس في هذا الشهر وفق تقويم أم القرى إلا 29 يوماً، واليوم التالي للتاسع والعشرين منه هو ' +
      aDay('ar', d.actual) : 'By the Umm al-Qura calendar this month has 29 days, and the day after the 29th is ' +
      aDay('en', d.actual);
    switch (code) {
      case 'WEEKDAY_DIFFERS':
        if (d.thirtieth) return ar ? thirtieth + '، وليس ' + aDay('ar', d.stated) + '.' : thirtieth + ', not ' + aDay('en', d.stated) + '.';
        return ar ? 'يوافق تاريخ ' + date + ' ' + aDay('ar', d.actual) + '، وليس ' + aDay('ar', d.stated) + '.'
          : date + ' is ' + aDay('en', d.actual) + ', not ' + aDay('en', d.stated) + '.';
      case 'WEEKDAY_IF_MONTH_FIRST':
        return ar ? 'إذا قُرئ التاريخ «' + s(d.raw) + '» على أنه ' + dayMonth('ar', d.alt) + ' فهو ' +
          aDay('ar', d.stated) + '، وإذا قُرئ على أنه ' + dayMonth('ar', d.date) + ' فهو ' + aDay('ar', d.actual) + '.'
          : s(d.raw) + ' is ' + aDay('en', d.stated) + ' as ' + dayMonth('en', d.alt) + ', but ' +
          aDay('en', d.actual) + ' as ' + dayMonth('en', d.date) + '.';
      case 'WEEKDAY_HIJRI_ONE_DAY':
        if (d.thirtieth) {
          return thirtieth + (ar ? '. وقد تُقدِّم رؤية الهلال المحلية التاريخ الهجري أو تؤخره يوماً واحداً.'
            : '. Local sighting can move a Hijri date by a day.');
        }
        return ar ? 'يوافق تاريخ ' + date + ' ' + aDay('ar', d.actual) + ' وفق تقويم أم القرى، وليس ' +
          aDay('ar', d.stated) + '. وقد تُقدِّم رؤية الهلال المحلية التاريخ الهجري أو تؤخره يوماً واحداً.'
          : 'By the Umm al-Qura calendar, ' + date + ' is ' + aDay('en', d.actual) + ', not ' + aDay('en', d.stated) +
          '. Local sighting can move a Hijri date by a day.';
      default:
        return ar ? 'يوافق تاريخ ' + date + ' ' + aDay('ar', d.actual) + '.' : date + ' is ' + aDay('en', d.actual) + '.';
    }
  }

  function hijriDetail(code, d, L) {
    const ar = L === 'ar';
    const g = dateIn(L, d.gregorian, 'gregorian');
    const h = dateIn(L, d.hijri, 'hijri');
    const hFor = dateIn(L, d.hijriForGregorian, 'hijri');
    const sighting = ar ? ' وقد تختلف الرؤية الرسمية للهلال عن تقويم أم القرى بيوم واحد.'
      : ' Official sighting can differ from the Umm al-Qura calendar by a day.';
    if (code === 'HIJRI_OK') {
      return ar ? 'يوافق تاريخ ' + h + ' يوم ' + g + ' وفق تقويم أم القرى.' : h + ' is ' + g + ' (Umm al-Qura calendar).';
    }
    if (code === 'HIJRI_ONE_DAY' && d.thirtieth) {
      return ar ? 'لا وجود لتاريخ ' + h + ' في تقويم أم القرى، إذ إن عدد أيام هذا الشهر في ذلك التقويم 29 يوماً.' + sighting
        : h + ' does not exist in the Umm al-Qura calendar, where that month has 29 days.' + sighting;
    }
    const base = ar ? 'يوافق تاريخ ' + g + ' يوم ' + hFor + ' وفق تقويم أم القرى، وليس ' + h + '.'
      : g + ' is ' + hFor + ', not ' + h + ' (Umm al-Qura calendar).';
    return code === 'HIJRI_ONE_DAY' ? base + sighting : base;
  }

  function totalDetail(code, d, L) {
    const ar = L === 'ar';
    if (code === 'TOTAL_DIFFERS') {
      return ar ? 'يبلغ حاصل جمع البنود ' + s(d.sum) + '، في حين أن المجموع المذكور ' + s(d.total) + '، والفرق بينهما ' +
        s(d.difference) + '.'
        : 'The rows add up to ' + s(d.sum) + '. The total says ' + s(d.total) + '. Difference ' + s(d.difference) + '.';
    }
    if (code === 'TOTAL_OK') {
      const what = {
        A: ['The rows above it add up to ', 'يبلغ حاصل جمع البنود التي تعلوه '],
        B: ['All the rows above it add up to ', 'يبلغ حاصل جمع جميع البنود التي تعلوه '],
        C: ['The earlier totals add up to ', 'يبلغ حاصل جمع المجاميع السابقة عليه '],
        D: ['The previous total and the rows after it add up to ', 'يبلغ حاصل جمع المجموع السابق والبنود التالية له '],
        B2: ['The rows above it, without the subtotal row among them, add up to ',
          'يبلغ حاصل جمع البنود التي تعلوه، باستبعاد صف المجموع الفرعي الواقع بينها، '],
        D2: ['The subtotal row above it and the rows after it add up to ',
          'يبلغ حاصل جمع صف المجموع الفرعي الذي يعلوه والبنود التالية له ']
      }[d.candidate] || ['The rows above it add up to ', 'يبلغ حاصل جمع البنود التي تعلوه '];
      return ar ? what[1] + s(d.sum) + '، وهو مطابق للمجموع المذكور.' : what[0] + s(d.sum) + ', as the total says.';
    }
    const why = {
      COLUMNS: ['The rows above it do not have the same number of cells, so the columns may not line up.',
        'عدد الخانات في الصفوف التي تعلوه غير متساوٍ، فقد لا تكون الأعمدة متقابلة.'],
      MIXED: ['Some cells above it hold text as well as a number, so the rows could not all be added.',
        'في بعض الخانات التي تعلوه نص إلى جانب الرقم، فتعذّر جمع البنود كلها.'],
      LAST_ROW: ['It equals the last row above it rather than their sum, as a running balance would.',
        'يساوي هذا المجموع البند الأخير الذي يعلوه لا حاصل جمع البنود، كما في الرصيد التراكمي.'],
      EARLIER_TOTALS: ['It matches neither the rows above it nor the earlier totals.',
        'لا يطابق هذا المجموع حاصل جمع البنود التي تعلوه، ولا المجاميع السابقة عليه.'],
      SIGN: ['It adds up only if the rows marked as deductions are added instead of taken away.',
        'لا يستقيم هذا المجموع إلا إذا أُضيفت البنود المخصومة بدلاً من طرحها.'],
      LABEL: ['A row above it is labelled like a total but does not add up, so it is not clear which rows this total covers.',
        'في الصفوف التي تعلوه صفٌّ عنوانه يبدأ بلفظ المجموع ولا يطابق حاصل الجمع، فلم يتضح أيّ البنود يشملها هذا المجموع.']
    }[d.reason] || ['It matches neither the rows above it nor the earlier totals.',
      'لا يطابق هذا المجموع حاصل جمع البنود التي تعلوه، ولا المجاميع السابقة عليه.'];
    return ar ? why[1] : why[0];
  }

  function dateDetail(d, L) {
    const ar = L === 'ar';
    if (d.calendar === 'hijri' || !d.monthDays) {
      return ar ? 'لا وجود لتاريخ «' + s(d.raw) + '»، إذ لا يزيد الشهر الهجري على 30 يوماً.'
        : s(d.raw) + ' does not exist: a Hijri month has at most 30 days.';
    }
    return ar ? 'لا وجود لتاريخ «' + s(d.raw) + '»، إذ إن عدد أيام شهر ' + CAL.gregorian.ar[d.m - 1] + ' من عام ' + d.y +
      ' هو ' + d.monthDays + ' يوماً.'
      : s(d.raw) + ' does not exist: ' + CAL.gregorian.en[d.m - 1] + ' ' + d.y + ' has ' + d.monthDays + ' days.';
  }

  function describe(finding, lang) {
    if (finding === null || typeof finding !== 'object') throw new TypeError('describe: finding must be an object');
    const L = lang === 'ar' ? 'ar' : 'en';
    const k = L === 'ar' ? 1 : 0;
    const d = finding.data !== null && typeof finding.data === 'object' ? finding.data : {};
    const code = finding.code;
    const t = TITLES[code];
    let title = t ? t[k] : (L === 'ar' ? 'يُرجى المراجعة' : 'Look at this');
    if (code === 'WEEKDAY_IF_MONTH_FIRST' && d.fitsIf === 'dayFirst') {
      title = L === 'ar' ? 'يوم الأسبوع لا يوافق التاريخ إلا إذا قُرئ اليوم قبل الشهر' : 'Weekday fits only if the day comes first';
    }
    let detail = '';
    const suggestions = [];
    const suggest = (label, text) => { if (text) suggestions.push({ label: LABELS[label][k], text: String(text) }); };
    switch (finding.type) {
      case 'words':
        detail = wordsDetail(code, d, L);
        if (finding.verdict === 'mismatch') {
          suggest('ifFigure', d.wordsForFigure);
          suggest('ifWords', d.figureForWords);
        } else if (finding.verdict === 'check' && code !== 'CURRENCY_DIFFERS') suggest('figureInWords', d.wordsForFigure);
        break;
      case 'weekday':
        detail = weekdayDetail(code, d, L);
        if (finding.verdict !== 'ok') suggest(code === 'WEEKDAY_HIJRI_ONE_DAY' ? 'fallsOnUmmAlQura' : 'fallsOn', d.weekdayText);
        break;
      case 'hijri':
        detail = hijriDetail(code, d, L);
        if (finding.verdict !== 'ok') {
          suggest('ifGregorian', d.hijriText);
          suggest('ifHijri', d.gregorianText);
        }
        break;
      case 'total':
        detail = totalDetail(code, d, L);
        // A sum over columns that may not line up, or over cells that are not all numbers, is no answer to copy.
        if (code === 'TOTAL_DIFFERS' || d.reason === 'LAST_ROW' || d.reason === 'SIGN') suggest('rowsAddUp', d.sum);
        else if (d.reason === 'EARLIER_TOTALS') suggest('allRowsAddUp', d.allRows);
        break;
      case 'date':
        detail = dateDetail(d, L);
        break;
      default:
        detail = L === 'ar' ? 'يُرجى مراجعة هذا الموضع.' : 'Look at this place in the draft.';
    }
    // A value missing from data leaves no double space or space before a stop behind it.
    detail = detail.replace(/ +([.,،])(?=\s|$)/g, '$1').replace(/ {2,}/g, ' ').trim();
    return { title: title, detail: detail, suggestions: suggestions };
  }

  // ---------------------------------------------------------------------------
  // The sample drafts (copied from spec/samples/), each with four planted slips
  // ---------------------------------------------------------------------------

  const SAMPLES = Object.freeze({
    en: [
      'SETTLEMENT AGREEMENT',
      'Sample draft. Invented text with four planted slips.',
      '',
      'This Agreement is made on Sunday, 25 December 2026, corresponding to 16 Rajab 1448 AH, between Example Trading Co. W.L.L. (the "First Party") and Sample Contracting Co. W.L.L. (the "Second Party").',
      '',
      '1. The Second Party shall pay the First Party the sum of BHD 12,500 (Bahraini Dinars Twelve Thousand and Fifty) in full and final settlement.',
      '',
      '2. The sum shall be paid in five (5) equal monthly instalments of BHD 2,500 (Bahraini Dinars Two Thousand Five Hundred) each. The first instalment falls due on Monday, 25 January 2027.',
      '',
      '3. If any instalment is late by more than fourteen (15) days, the whole balance falls due at once.',
      '',
      '4. This Agreement runs for two (2) years from the date of signature.',
      '',
      'Schedule of payments',
      'Instalment\tDue date\tAmount (BHD)',
      '1\t25/01/2027\t2,500.000',
      '2\t25/02/2027\t2,500.000',
      '3\t25/03/2027\t2,500.000',
      '4\t25/04/2027\t2,500.000',
      '5\t25/05/2027\t2,500.000',
      'Total\t\t12,000.000',
      ''
    ].join('\n'),
    ar: [
      'عقد تسوية',
      'نموذج توضيحي. نص مختلق فيه أربعة أخطاء مقصودة.',
      '',
      'إنه في يوم الأحد الموافق 25 ديسمبر 2026م، الموافق 16 رجب 1448هـ، اتفقت شركة المثال التجارية ذ.م.م (الطرف الأول) وشركة النموذج للمقاولات ذ.م.م (الطرف الثاني) على ما يلي:',
      '',
      '1. يلتزم الطرف الثاني بأن يدفع للطرف الأول مبلغاً وقدره 12,500 دينار بحريني (اثنا عشر ألفاً وخمسون ديناراً بحرينياً) تسويةً نهائية.',
      '',
      '2. يُسدَّد المبلغ على (5) خمسة أقساط شهرية متساوية، قيمة كل قسط 2,500 دينار بحريني (ألفان وخمسمائة دينار بحريني). ويستحق القسط الأول يوم الاثنين الموافق 25 يناير 2027م.',
      '',
      '3. إذا تأخر سداد أي قسط مدة تزيد على أربعة عشر (15) يوماً حلّت جميع الأقساط الباقية.',
      '',
      '4. يسري هذا العقد لمدة سنتين (2) من تاريخ توقيعه.',
      '',
      'جدول السداد',
      'القسط\tتاريخ الاستحقاق\tالمبلغ (د.ب)',
      '1\t25/01/2027\t2,500.000',
      '2\t25/02/2027\t2,500.000',
      '3\t25/03/2027\t2,500.000',
      '4\t25/04/2027\t2,500.000',
      '5\t25/05/2027\t2,500.000',
      'المجموع\t\t12,000.000',
      ''
    ].join('\n')
  });

  return {
    check: check,
    describe: describe,
    textToUnits: textToUnits,
    SAMPLES: SAMPLES
  };
});
