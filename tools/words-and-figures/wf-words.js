/*
 * Words and figures — numbers, amounts and counts into Arabic and English words.
 *
 * Every word comes from wf-data.js. The Arabic integer logic is a port of spec/ref-ar.js, which is the rule book:
 * plainAr, countAr and moneyAr must give exactly the strings the reference gives. Amounts stay as BigInt and
 * digit strings from end to end; nothing passes through a float.
 *
 * UMD: module.exports under Node, self.WF.words in a browser.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./wf-data.js'));
  } else {
    root.WF = root.WF || {};
    root.WF.words = factory(root.WF.data);
  }
})(typeof self !== 'undefined' ? self : this, function (data) {
  'use strict';

  const AR = data.AR;
  const EN = data.EN;
  const DIGITS = data.DIGITS;
  const own = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

  // The largest whole part we write is 999 trillion …: the scale tables stop at 10^12.
  const LIMIT = 10n ** 15n;
  const MAX_PLAIN_DECIMALS = 6;

  // ---------------------------------------------------------------------------
  // Options
  // ---------------------------------------------------------------------------

  const DEFAULTS = Object.freeze({
    kase: 'nom', hundred: 'مائة', tanwin: 'alif', nationality: true, only: false, gender: 'm',
    digits: 'latn', enAnd: true, enCase: 'auto', enCurrencyFirst: false
  });

  // Options with a fixed set of values; every other option is a boolean.
  const CHOICES = {
    kase: ['nom', 'obl'],
    hundred: Object.keys(AR.hundreds),
    tanwin: ['alif', 'before', 'none'],
    gender: ['m', 'f'],
    digits: ['latn', 'arab'],
    enCase: ['auto', 'title', 'lower', 'upper', 'sentence']
  };

  // A wrong value for a known option falls back to its default rather than failing: the page passes options
  // straight from its controls, and a stale or mistyped one should not cost the user the result.
  function options(opts) {
    const given = opts !== null && typeof opts === 'object' ? opts : {};
    const o = {};
    Object.keys(DEFAULTS).forEach((key) => {
      const v = given[key];
      const fine = own(CHOICES, key) ? CHOICES[key].indexOf(v) >= 0 : typeof v === 'boolean';
      o[key] = fine ? v : DEFAULTS[key];
    });
    return o;
  }

  // ---------------------------------------------------------------------------
  // Digits and figures
  // ---------------------------------------------------------------------------

  const LATIN_OF = {};
  DIGITS.arab.forEach((c, i) => { LATIN_OF[c] = String(i); });
  DIGITS.persian.forEach((c, i) => { LATIN_OF[c] = String(i); });
  const NON_LATIN_DIGIT = new RegExp('[' + DIGITS.arab.join('') + DIGITS.persian.join('') + ']', 'g');

  function toLatinDigits(str) {
    if (typeof str !== 'string') throw new TypeError('toLatinDigits: expected a string');
    return str.replace(NON_LATIN_DIGIT, (c) => LATIN_OF[c]);
  }

  // Digits grouped in threes from the right, joined by sep.
  function groupThousands(digits, sep) {
    const head = digits.length % 3 || 3;
    let out = digits.slice(0, head);
    for (let i = head; i < digits.length; i += 3) out += sep + digits.slice(i, i + 3);
    return out;
  }

  function formatFigure(intDigits, fracDigits, digits) {
    let int;
    if (typeof intDigits === 'bigint' && intDigits >= 0n) int = String(intDigits);
    else if (typeof intDigits === 'number' && Number.isSafeInteger(intDigits) && intDigits >= 0) int = String(intDigits);
    else if (typeof intDigits === 'string') int = toLatinDigits(intDigits);
    if (int === undefined || !/^[0-9]+$/.test(int)) {
      throw new TypeError('formatFigure: intDigits must be a string of digits, a BigInt or a safe integer');
    }
    let frac = '';
    if (fracDigits !== undefined && fracDigits !== null && fracDigits !== '') {
      frac = typeof fracDigits === 'string' ? toLatinDigits(fracDigits) : '';
      if (!/^[0-9]+$/.test(frac)) throw new TypeError('formatFigure: fracDigits must be a string of digits');
    }
    if (digits === 'arab') {
      const arab = (s) => s.replace(/[0-9]/g, (d) => DIGITS.arab[d]);
      const text = groupThousands(arab(int), DIGITS.arabThousands);
      return frac ? text + DIGITS.arabDecimal + arab(frac) : text;
    }
    const text = groupThousands(int, ',');
    return frac ? text + '.' + frac : text;
  }

  // ---------------------------------------------------------------------------
  // Reading a typed amount
  // ---------------------------------------------------------------------------

  // Direction marks ride along when a figure is copied out of Arabic text; they are invisible, so drop them.
  const BIDI_MARKS = /[\u200E\u200F\u061C\u202A-\u202E\u2066-\u2069]/g;
  // Whole part grouped in threes. Each separator must be followed by exactly three digits, so "12,50" (a decimal
  // comma, or a typo) is refused instead of being read as 1,250.
  const GROUPED = /^[0-9]{1,3}(?:[,٬، \u00A0\u202F\u2009][0-9]{3})+$/;
  const SEPARATORS = /[,٬، \u00A0\u202F\u2009]/g;

  // String(x) of a JS number uses exponent notation outside 1e-7 … 1e21; spell it out in plain digits.
  function numberToDecimal(x) {
    const s = String(x);
    const m = /^(-?)([0-9]+)(?:\.([0-9]+))?e([+-][0-9]+)$/.exec(s);
    if (!m) return s;
    const digits = m[2] + (m[3] || '');
    const point = m[2].length + Number(m[4]);
    if (point <= 0) return m[1] + '0.' + '0'.repeat(-point) + digits;
    if (point >= digits.length) return m[1] + digits + '0'.repeat(point - digits.length);
    return m[1] + digits.slice(0, point) + '.' + digits.slice(point);
  }

  function parseDecimal(str) {
    let s;
    if (typeof str === 'string') s = str;
    else if (typeof str === 'bigint') s = String(str);
    else if (typeof str === 'number' && Number.isFinite(str)) s = numberToDecimal(str);
    else return { ok: false, error: 'NOT_A_NUMBER' };

    s = toLatinDigits(s.replace(BIDI_MARKS, '')).trim();
    let negative = false;
    if (s[0] === '-' || s[0] === '\u2212') { negative = true; s = s.slice(1); }
    else if (s[0] === '+') s = s.slice(1);

    const point = s.search(/[.٫]/);
    let int = point < 0 ? s : s.slice(0, point);
    const frac = point < 0 ? '' : s.slice(point + 1);
    if (!/^[0-9]*$/.test(frac)) return { ok: false, error: 'NOT_A_NUMBER' };
    if (GROUPED.test(int)) {
      // "0,500" is far more likely a decimal comma than five hundred.
      if (int[0] === '0') return { ok: false, error: 'NOT_A_NUMBER' };
      int = int.replace(SEPARATORS, '');
    } else if (!/^[0-9]*$/.test(int)) return { ok: false, error: 'NOT_A_NUMBER' };
    if (!int && !frac) return { ok: false, error: 'NOT_A_NUMBER' };

    return { ok: true, int: int.replace(/^0+(?=[0-9])/, '') || '0', frac: frac, negative: negative };
  }

  // A whole-number argument of the lower-level functions. Bad input here is the caller's bug, not the user's:
  // amount() is the entry point that checks user input and returns error codes.
  function whole(n, name) {
    const digits = typeof n === 'string' ? toLatinDigits(n) : '';
    let v;
    if (typeof n === 'bigint') v = n;
    else if (typeof n === 'number' && Number.isSafeInteger(n)) v = BigInt(n);
    else if (/^[0-9]+$/.test(digits)) v = BigInt(digits);
    else throw new TypeError(name + ': expected a whole number as a BigInt, a safe integer or a string of digits');
    if (v < 0n || v >= LIMIT) throw new RangeError(name + ': the number must be at least 0 and below 10^15');
    return v;
  }

  // ---------------------------------------------------------------------------
  // Arabic — a port of spec/ref-ar.js. Keep the two in step.
  // ---------------------------------------------------------------------------

  const pick = (form, kase) => (Array.isArray(form) ? form[kase === 'obl' ? 1 : 0] : form);

  // Tanwin style: 'alif' ألفاً (as stored), 'before' ألفًا, 'none' ألفا.
  function applyTanwin(text, style) {
    if (style === 'before') return text.replace(/اً/g, 'ًا');
    if (style === 'none') return text.replace(/اً/g, 'ا');
    return text;
  }

  // 1 … 99. g = gender of the counted thing. nounFollows = the counted noun comes directly after.
  function below100(r, g, kase, nounFollows) {
    if (r === 1) return AR.one[g];
    if (r === 2) return pick(AR.two[g], kase);
    if (r <= 10) return r === 8 && g === 'f' && nounFollows ? AR.eightFemConstruct : AR.ones[g][r];
    if (r <= 19) return pick(AR.teens[g][r], kase);
    const tens = pick(AR.tens[Math.floor(r / 10) * 10], kase);
    const u = r % 10;
    if (u === 0) return tens;
    const unit = u === 1 ? AR.oneInCompound[g] : u === 2 ? pick(AR.two[g], kase) : AR.ones[g][u];
    return unit + ' ' + AR.and + tens;
  }

  // 100, 200 … 900. construct = the thing counted follows directly (only 200 changes: مائتان / مائتا).
  function hundredsWord(h, kase, construct, spelling) {
    const H = AR.hundreds[spelling];
    return h === 200 ? pick(H[200][construct ? 'construct' : 'free'], kase) : H[h];
  }

  // The last three digits (1 … 999), counting things of gender g. attached = the noun follows directly.
  function unitsGroup(v, g, kase, attached, spelling) {
    const h = Math.floor(v / 100) * 100;
    const r = v % 100;
    const parts = [];
    if (h) parts.push(hundredsWord(h, kase, attached && r === 0, spelling));
    if (r) parts.push(below100(r, g, kase, attached));
    return parts.join(' ' + AR.and);
  }

  // v thousands / millions / … (v = 1 … 999). S = entry of AR.scales. Scale words are masculine, so the
  // number in front of them is too, whatever is being counted.
  function scaleGroup(v, S, kase, nounAttached, spelling) {
    const dual = pick(nounAttached ? S.dc : S.d, kase);
    const afterTeen = nounAttached ? S.s : S.a; // "عشرون ألف دينار" but "عشرون ألفاً وخمسمائة"
    if (v === 1) return S.s;
    if (v === 2) return dual;
    if (v <= 10) return AR.ones.m[v] + ' ' + S.p;
    if (v <= 99) return below100(v, 'm', kase, false) + ' ' + afterTeen;
    const h = Math.floor(v / 100) * 100;
    const r = v % 100;
    if (r === 0) return hundredsWord(h, kase, true, spelling) + ' ' + S.s;
    // 101 000 is مائة ألف وألف: the scale word is said again for the 1 or 2 left over.
    if (r === 1) return hundredsWord(h, kase, true, spelling) + ' ' + S.s + ' ' + AR.and + S.s;
    if (r === 2) return hundredsWord(h, kase, true, spelling) + ' ' + S.s + ' ' + AR.and + dual;
    if (r <= 10) return hundredsWord(h, kase, false, spelling) + ' ' + AR.and + AR.ones.m[r] + ' ' + S.p;
    return hundredsWord(h, kase, false, spelling) + ' ' + AR.and + below100(r, 'm', kase, false) + ' ' + afterTeen;
  }

  // The number words alone. nounAttached = a counted noun will be written directly after them.
  function bare(n, g, kase, spelling, nounAttached) {
    if (n === 0n) return AR.zero;
    const groups = [];
    for (let x = n; x > 0n; x /= 1000n) groups.push(Number(x % 1000n)); // groups[0] = last three digits
    const parts = [];
    for (let i = groups.length - 1; i >= 1; i--) {
      if (!groups[i]) continue;
      const nothingBelow = groups.slice(0, i).every((v) => v === 0);
      parts.push(scaleGroup(groups[i], AR.scales[i - 1], kase, nounAttached && nothingBelow, spelling));
    }
    if (groups[0]) parts.push(unitsGroup(groups[0], g, kase, nounAttached, spelling));
    return parts.join(' ' + AR.and);
  }

  // A noun form with its adjective. key: 's' | 'd' | 'p' | 'a'.
  function nounForm(noun, key, kase, withAdj) {
    const k = kase === 'obl' ? 1 : 0;
    const base = key === 'd' ? noun.d[k] : noun[key];
    if (!withAdj || !noun.adj) return base;
    return base + ' ' + (key === 'd' ? noun.adj.d[k] : noun.adj[key]);
  }

  // n things. The noun's form follows the last two digits of n.
  function counted(n, noun, kase, spelling, withAdj) {
    const g = noun.g;
    if (noun.inv) {
      if (n === 1n) return noun.s + ' ' + AR.one[g];
      return bare(n, g, kase, spelling, true) + ' ' + noun.s;
    }
    const form = (key) => nounForm(noun, key, kase, withAdj);
    if (n === 0n) return AR.zero + ' ' + form('s');
    const r = Number(n % 100n);
    // One and two are carried by the noun itself (دينار واحد، ديناران اثنان), also at the end of a larger
    // number: مائة ودينار واحد.
    if (r === 1) {
      const tail = form('s') + ' ' + AR.one[g];
      return n === 1n ? tail : bare(n - 1n, g, kase, spelling, false) + ' ' + AR.and + tail;
    }
    if (r === 2) {
      const tail = form('d') + ' ' + pick(AR.two[g], kase);
      return n === 2n ? tail : bare(n - 2n, g, kase, spelling, false) + ' ' + AR.and + tail;
    }
    const words = bare(n, g, kase, spelling, true);
    if (r === 0) return words + ' ' + form('s');
    if (r <= 10) return words + ' ' + form('p');
    return words + ' ' + form('a');
  }

  // Currency text before the tanwin style is applied, so amount() and moneyAr share one path.
  function moneyText(main, sub, cur, o) {
    const mainNoun = cur.adj ? Object.assign({}, cur.main, { adj: cur.adj }) : cur.main;
    let text;
    if (sub === 0n) text = counted(main, mainNoun, o.kase, o.hundred, o.nationality);
    else if (main === 0n) text = counted(sub, cur.sub, o.kase, o.hundred, false);
    else {
      text = counted(main, mainNoun, o.kase, o.hundred, o.nationality) + ' ' + AR.and +
        counted(sub, cur.sub, o.kase, o.hundred, false);
    }
    return o.only ? wrapOnlyAr(text) : text;
  }

  function wrapOnlyAr(text) {
    return AR.only.before + ' ' + text + ' ' + AR.only.after;
  }

  // "12.5" → اثنا عشر فاصلة خمسة. Each leading zero of the fraction is read as صفر and the rest as one
  // masculine whole number; trailing zeros are not read at all.
  function decimalAr(int, frac, g, o) {
    const text = bare(int, g, o.kase, o.hundred, false);
    const f = frac.replace(/0+$/, '');
    if (!f) return text;
    const rest = f.replace(/^0+/, '');
    const parts = [];
    for (let i = rest.length; i < f.length; i++) parts.push(AR.zero);
    if (rest) parts.push(bare(BigInt(rest), 'm', o.kase, o.hundred, false));
    return text + ' ' + AR.point + ' ' + parts.join(' ');
  }

  // ---------------------------------------------------------------------------
  // Arabic nouns supplied by a caller
  // ---------------------------------------------------------------------------

  // Custom nouns come from what a user typed: tidy the spacing so no output carries a double space.
  function cleanWord(v) {
    if (typeof v !== 'string') return null;
    const s = v.replace(/\s+/g, ' ').trim();
    return s || null;
  }
  function cleanPair(v) {
    if (!Array.isArray(v) || v.length !== 2) return null;
    const a = cleanWord(v[0]);
    const b = cleanWord(v[1]);
    return a && b ? [a, b] : null;
  }
  function cleanForms(x) {
    if (x === null || typeof x !== 'object') return null;
    const f = { s: cleanWord(x.s), d: cleanPair(x.d), p: cleanWord(x.p), a: cleanWord(x.a) };
    return f.s && f.d && f.p && f.a ? f : null;
  }

  // An Arabic noun in the wf-data shape, tidied; null when it cannot be used.
  function cleanArNoun(x) {
    if (x === null || typeof x !== 'object' || (x.g !== 'm' && x.g !== 'f')) return null;
    if (x.inv === true) {
      const s = cleanWord(x.s);
      return s ? { g: x.g, s: s, inv: true } : null;
    }
    const n = cleanForms(x);
    if (!n) return null;
    n.g = x.g;
    if (x.adj !== undefined && x.adj !== null) {
      n.adj = cleanForms(x.adj);
      if (!n.adj) return null;
    }
    return n;
  }

  // ---------------------------------------------------------------------------
  // English
  // ---------------------------------------------------------------------------

  function enBelow100(r) {
    if (r < 20) return EN.ones[r];
    const u = r % 10;
    return u ? EN.tens[r - u] + '-' + EN.ones[u] : EN.tens[r];
  }

  // 1 … 999. British "and" joins the hundreds to the rest: one hundred and twenty.
  function enGroup(v, withAnd) {
    const h = Math.floor(v / 100);
    const r = v % 100;
    if (!h) return enBelow100(r);
    const head = EN.ones[h] + ' ' + EN.hundred;
    if (!r) return head;
    return head + (withAnd ? ' ' + EN.and + ' ' : ' ') + enBelow100(r);
  }

  // Whole number, lower case. Between groups, "and" only comes before a final group below 100
  // (one thousand and five), never before one with hundreds (one thousand one hundred).
  function enWhole(n, withAnd) {
    if (n === 0n) return EN.ones[0];
    const groups = [];
    for (let x = n; x > 0n; x /= 1000n) groups.push(Number(x % 1000n));
    const parts = [];
    for (let i = groups.length - 1; i >= 1; i--) {
      if (groups[i]) parts.push(enGroup(groups[i], withAnd) + ' ' + EN.scales[i - 1].word);
    }
    if (groups[0]) {
      const last = enGroup(groups[0], withAnd);
      parts.push(withAnd && groups.length > 1 && groups[0] < 100 ? EN.and + ' ' + last : last);
    }
    return parts.join(' ');
  }

  // twelve point five; three point zero five. The fraction is read digit by digit.
  function decimalEn(int, frac, withAnd) {
    const text = enWhole(int, withAnd);
    const f = frac.replace(/0+$/, '');
    if (!f) return text;
    return text + ' ' + EN.point + ' ' + f.split('').map((d) => EN.ones[Number(d)]).join(' ');
  }

  function capitalise(word) {
    return word.charAt(0).toUpperCase() + word.slice(1);
  }
  function titleWords(text) {
    return text.split(' ').map((w) => (w === EN.and ? w : w.split('-').map(capitalise).join('-'))).join(' ');
  }

  // English text is built as segments so the case style can treat unit names apart. keep = the segment has its
  // own capitals (a currency name such as "Bahraini Dinars", or a noun the caller typed), which lower and sentence
  // case leave alone. Returns the cased segment texts.
  function caseSegments(segments, mode) {
    const out = segments.map((seg) => {
      if (mode === 'upper') return seg.text.toUpperCase();
      if (mode === 'title') return titleWords(seg.text);
      return seg.keep ? seg.text : seg.text.toLowerCase();
    });
    if (mode === 'sentence' && out.length) out[0] = capitalise(out[0]);
    return out;
  }

  // ---------------------------------------------------------------------------
  // Units
  // ---------------------------------------------------------------------------

  function resolveUnit(unit) {
    if (typeof unit === 'string') {
      if (unit === 'percent' || unit === 'plain') return { kind: unit, id: unit, decimals: MAX_PLAIN_DECIMALS };
      if (own(data.NOUNS, unit)) {
        const n = data.NOUNS[unit];
        return { kind: 'noun', id: unit, ar: n.ar, en: n.en, keepEn: false, decimals: 0 };
      }
      const code = unit.toUpperCase();
      if (own(data.CURRENCIES, code)) {
        const cur = data.CURRENCIES[code];
        return { kind: 'currency', id: code, cur: cur, decimals: cur.decimals };
      }
      return null;
    }
    if (unit !== null && typeof unit === 'object' && !Array.isArray(unit)) {
      const hasAr = unit.ar !== undefined && unit.ar !== null;
      const hasEn = unit.en !== undefined && unit.en !== null;
      const ar = hasAr ? cleanArNoun(unit.ar) : null;
      const en = hasEn ? cleanPair(unit.en) : null;
      // A side that is there but cannot be used is refused, not quietly dropped: the user meant to have it.
      if ((!hasAr && !hasEn) || (hasAr && !ar) || (hasEn && !en)) return null;
      return { kind: 'noun', id: 'custom', ar: ar, en: en, keepEn: true, decimals: 0 };
    }
    return null;
  }

  function units() {
    const list = [];
    data.CURRENCY_ORDER.forEach((code) => {
      const cur = data.CURRENCIES[code];
      const ar = cur.ar.adj ? cur.ar.main.s + ' ' + cur.ar.adj.s : cur.ar.main.s;
      list.push({ id: code, kind: 'currency', ar: ar, en: cur.en.main[0], decimals: cur.decimals });
    });
    // Two nouns can share an English word (حصة and سهم are both "share"); the Arabic word tells them apart.
    const enCount = {};
    data.NOUN_ORDER.forEach((id) => { enCount[data.NOUNS[id].en[0]] = (enCount[data.NOUNS[id].en[0]] || 0) + 1; });
    data.NOUN_ORDER.forEach((id) => {
      const n = data.NOUNS[id];
      const ar = n.ar.adj ? n.ar.s + ' ' + n.ar.adj.s : n.ar.s;
      const en = enCount[n.en[0]] > 1 ? n.en[0] + ' (' + ar + ')' : n.en[0];
      list.push({ id: id, kind: 'noun', ar: ar, en: en, decimals: 0 });
    });
    list.push({ id: 'percent', kind: 'percent', ar: 'نسبة مئوية', en: EN.percent, decimals: MAX_PLAIN_DECIMALS });
    list.push({ id: 'plain', kind: 'plain', ar: 'رقم مجرد', en: 'plain number', decimals: MAX_PLAIN_DECIMALS });
    return list;
  }

  // ---------------------------------------------------------------------------
  // amount()
  // ---------------------------------------------------------------------------

  const fail = (error) => ({ ok: false, error: error });

  function amount(value, unit, opts) {
    const o = options(opts);
    const num = parseDecimal(value);
    if (!num.ok) return num;
    if (num.negative) return fail('NEGATIVE');
    const u = resolveUnit(unit);
    if (!u) return fail('UNKNOWN_UNIT');
    if (num.int.length > 15) return fail('TOO_LARGE');

    // spec/words.md: a currency takes up to its own decimals, a counted noun none, percent and plain up to 6. A zero
    // past them is refused like any other digit ("1.230" dollars, "1.0" share).
    let frac = num.frac;
    if (frac.length > u.decimals) return fail('TOO_MANY_DECIMALS');

    const int = BigInt(num.int);
    const arDigits = o.digits;
    const mode = o.enCase === 'auto' ? (u.kind === 'currency' ? 'title' : 'lower') : o.enCase;
    const onlySeg = o.only ? [{ text: EN.only }] : [];
    const r = { ok: true, ar: null, en: null, figureAr: null, figureEn: null, lineAr: null, lineEn: null,
      int: num.int, frac: frac, kind: u.kind, unit: u.id };

    if (u.kind === 'currency') {
      const cur = u.cur;
      frac = frac.padEnd(cur.decimals, '0');
      const sub = BigInt(frac);
      r.frac = frac;
      r.ar = applyTanwin(moneyText(int, sub, cur.ar, o), o.tanwin);

      const names = o.nationality ? cur.en.main : cur.en.short;
      // Currency first ("Bahraini Dinars Twelve …") always takes the plural; the normal order takes the
      // singular only for exactly one.
      const mainName = { text: names[o.enCurrencyFirst || int !== 1n ? 1 : 0], keep: true };
      const subName = { text: cur.en.sub[o.enCurrencyFirst || sub !== 1n ? 1 : 0], keep: true };
      const mainNum = { text: enWhole(int, o.enAnd) };
      const subNum = { text: enWhole(sub, o.enAnd) };
      const segs = [];
      if (int > 0n || sub === 0n) segs.push.apply(segs, o.enCurrencyFirst ? [mainName, mainNum] : [mainNum, mainName]);
      if (sub > 0n) {
        // The "and" before the sub-unit is always written, whatever enAnd says.
        if (int > 0n) segs.push({ text: EN.and });
        segs.push.apply(segs, o.enCurrencyFirst ? [subName, subNum] : [subNum, subName]);
      }
      r.en = caseSegments(segs.concat(onlySeg), mode).join(' ');

      const code = r.unit;
      r.figureAr = formatFigure(num.int, frac, arDigits) + ' ' + cur.ar.abbr;
      r.figureEn = code + ' ' + formatFigure(num.int, frac, 'latn');
      r.lineAr = r.figureAr + ' (' + r.ar + ')';
      r.lineEn = r.figureEn + ' (' + r.en + ')';
      return r;
    }

    if (u.kind === 'noun') {
      r.frac = '';
      r.figureAr = formatFigure(num.int, '', arDigits);
      r.figureEn = formatFigure(num.int, '', 'latn');
      if (u.ar) {
        const text = counted(int, u.ar, o.kase, o.hundred, true);
        r.ar = applyTanwin(o.only ? wrapOnlyAr(text) : text, o.tanwin);
        r.lineAr = '(' + r.figureAr + ') ' + r.ar;
      }
      if (u.en) {
        const segs = [{ text: enWhole(int, o.enAnd) }, { text: u.en[int === 1n ? 0 : 1], keep: u.keepEn }];
        const cased = caseSegments(segs.concat(onlySeg), mode);
        r.en = cased.join(' ');
        // "fifty (50) shares": the figure sits between the number words and the noun.
        r.lineEn = cased[0] + ' (' + r.figureEn + ') ' + cased.slice(1).join(' ');
      }
      return r;
    }

    const g = u.kind === 'plain' ? o.gender : 'm';
    let ar = decimalAr(int, frac, g, o);
    const enSegs = [{ text: decimalEn(int, frac, o.enAnd) }];
    r.figureAr = formatFigure(num.int, frac, arDigits);
    r.figureEn = formatFigure(num.int, frac, 'latn');
    if (u.kind === 'percent') {
      ar += ' ' + AR.percent[o.hundred];
      enSegs.push({ text: EN.percent });
      r.figureAr += arDigits === 'arab' ? DIGITS.arabPercent : '%';
      r.figureEn += '%';
    }
    r.ar = applyTanwin(o.only ? wrapOnlyAr(ar) : ar, o.tanwin);
    r.en = caseSegments(enSegs.concat(onlySeg), mode).join(' ');
    r.lineAr = r.figureAr + ' (' + r.ar + ')';
    r.lineEn = r.figureEn + ' (' + r.en + ')';
    return r;
  }

  // ---------------------------------------------------------------------------
  // Lower-level public functions. These must match spec/ref-ar.js word for word.
  // ---------------------------------------------------------------------------

  // A whole number on its own: plainAr(25000) → "خمسة وعشرون ألفاً"
  function plainAr(n, opts) {
    const o = options(opts);
    return applyTanwin(bare(whole(n, 'plainAr'), o.gender, o.kase, o.hundred, false), o.tanwin);
  }

  // A whole number in English, lower case: plainEn(1001) → "one thousand and one"
  function plainEn(n, opts) {
    return enWhole(whole(n, 'plainEn'), options(opts).enAnd);
  }

  // n things: countAr(50, data.NOUNS.hissa.ar) → "خمسون حصة"
  function countAr(n, nounAr, opts) {
    const o = options(opts);
    const v = whole(n, 'countAr');
    if (!cleanArNoun(nounAr)) throw new TypeError('countAr: nounAr must be an Arabic noun object as in wf-data.js');
    return applyTanwin(counted(v, nounAr, o.kase, o.hundred, true), o.tanwin);
  }

  // main whole units and sub sub-units: moneyAr(12500, 500, 'BHD') → "… دينار بحريني وخمسمائة فلس"
  function moneyAr(main, sub, code, opts) {
    const o = options(opts);
    const m = whole(main, 'moneyAr');
    const s = whole(sub, 'moneyAr');
    const key = typeof code === 'string' ? code.toUpperCase() : '';
    if (!own(data.CURRENCIES, key)) throw new TypeError('moneyAr: unknown currency code');
    return applyTanwin(moneyText(m, s, data.CURRENCIES[key].ar, o), o.tanwin);
  }

  return {
    amount: amount,
    plainAr: plainAr,
    plainEn: plainEn,
    countAr: countAr,
    moneyAr: moneyAr,
    formatFigure: formatFigure,
    parseDecimal: parseDecimal,
    toLatinDigits: toLatinDigits,
    DEFAULTS: DEFAULTS,
    units: units
  };
});
