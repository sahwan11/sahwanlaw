/*
 * Words and figures — Gregorian and Hijri dates: convert between them, write them out, find them in text.
 *
 * The Hijri calendar is Umm al-Qura as the JavaScript engine's Intl provides it (islamic-umalqura); this file keeps
 * no calendar table of its own. Gregorian arithmetic is done on whole day numbers, so neither the local time zone
 * nor the Date object's quirks (years 0–99) can move a date. Every month and weekday name comes from wf-data.js.
 *
 * A date is a plain object { y, m, d } with m 1–12, in whichever calendar the function says.
 *
 * UMD: module.exports under Node, self.WF.dates in a browser.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./wf-data.js'), require('./wf-words.js'));
  } else {
    root.WF = root.WF || {};
    root.WF.dates = factory(root.WF.data, root.WF.words);
  }
})(typeof self !== 'undefined' ? self : this, function (data, words) {
  'use strict';

  const CAL = data.CAL;
  const DAY_MS = 86400000;

  // Years a date may carry anywhere in this file. Wording and weekdays work across the whole span; conversion and
  // the finder use the narrower ranges below.
  const MIN_YEAR = 1;
  const MAX_YEAR = 9999;
  // The finder reads a bare four-digit year as Hijri or Gregorian by these ranges, and refuses any other year.
  const YEARS = { hijri: [1318, 1524], gregorian: [1900, 2100] };

  const isInt = (v) => typeof v === 'number' && Number.isInteger(v);

  // ---------------------------------------------------------------------------
  // Gregorian day numbers: days since 1970-01-01 (H. Hinnant's civil-date algorithm, proleptic Gregorian)
  // ---------------------------------------------------------------------------

  function dayNumber(y, m, d) {
    const yy = m <= 2 ? y - 1 : y;
    const era = Math.floor(yy / 400);
    const yoe = yy - era * 400;
    const doy = Math.floor((153 * (m > 2 ? m - 3 : m + 9) + 2) / 5) + d - 1;
    const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
    return era * 146097 + doe - 719468;
  }

  function fromDayNumber(z) {
    const zz = z + 719468;
    const era = Math.floor(zz / 146097);
    const doe = zz - era * 146097;
    const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
    const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
    const mp = Math.floor((5 * doy + 2) / 153);
    const m = mp < 10 ? mp + 3 : mp - 9;
    return { y: yoe + era * 400 + (m <= 2 ? 1 : 0), m: m, d: doy - Math.floor((153 * mp + 2) / 5) + 1 };
  }

  const isLeap = (y) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

  function isValidGregorian(y, m, d) {
    if (!isInt(y) || !isInt(m) || !isInt(d) || y < MIN_YEAR || y > MAX_YEAR || m < 1 || m > 12 || d < 1) return false;
    return d <= (m === 2 && isLeap(y) ? 29 : MONTH_DAYS[m - 1]);
  }

  // The day number of a Gregorian {y,m,d}, or null when it is not a real date. Bad dates are the user's, not the
  // caller's, so they come back as null rather than as an exception.
  function gregorianDay(date) {
    if (date === null || typeof date !== 'object') return null;
    return isValidGregorian(date.y, date.m, date.d) ? dayNumber(date.y, date.m, date.d) : null;
  }

  // Conversion is offered for Gregorian 1900-01-01 … 2100-12-31.
  const FIRST_DAY = dayNumber(1900, 1, 1);
  const LAST_DAY = dayNumber(2100, 12, 31);

  function weekday(date) {
    const z = gregorianDay(date);
    return z === null ? null : (((z + 4) % 7) + 7) % 7;   // 1970-01-01 was a Thursday
  }

  function daysBetween(a, b) {
    const za = gregorianDay(a);
    const zb = gregorianDay(b);
    return za === null || zb === null ? null : zb - za;
  }

  // Bahrain has kept UTC+3 all year since 1972, so a fixed offset gives the Asia/Bahrain date without depending on
  // the engine's time-zone tables. now: optional milliseconds since 1970 or a Date, for tests.
  function today(now) {
    let t = now instanceof Date ? now.getTime() : now;
    if (typeof t !== 'number' || !Number.isFinite(t)) t = Date.now();
    return fromDayNumber(Math.floor((t + 3 * 3600000) / DAY_MS));
  }

  // ---------------------------------------------------------------------------
  // Hijri (Umm al-Qura) through Intl
  // ---------------------------------------------------------------------------

  // undefined until first asked for; then the formatter, or null when the engine lacks the calendar.
  let hijriFormat;

  function readHijri(f, z) {
    const out = { y: NaN, m: NaN, d: NaN };
    f.formatToParts(new Date(z * DAY_MS)).forEach((p) => {
      if (p.type === 'year' || p.type === 'month' || p.type === 'day') out[p.type[0]] = parseInt(p.value, 10);
    });
    return out;
  }

  function hijriFormatter() {
    if (hijriFormat !== undefined) return hijriFormat;
    hijriFormat = null;
    try {
      const f = new Intl.DateTimeFormat('en-u-ca-islamic-umalqura-nu-latn',
        { timeZone: 'UTC', year: 'numeric', month: 'numeric', day: 'numeric' });
      // An engine may accept the name and quietly compute the civil or astronomical calendar instead. These two days
      // tell Umm al-Qura apart from both, and from the tabular variant.
      const a = readHijri(f, dayNumber(2024, 3, 11));
      const b = readHijri(f, dayNumber(2024, 7, 7));
      if (f.resolvedOptions().calendar === 'islamic-umalqura' &&
        a.y === 1445 && a.m === 9 && a.d === 1 && b.y === 1446 && b.m === 1 && b.d === 1) {
        hijriFormat = f;
      }
    } catch (e) {
      hijriFormat = null;
    }
    return hijriFormat;
  }

  function hijriSupported() {
    return hijriFormatter() !== null;
  }

  // Day number of a Hijri date in the arithmetic (tabular) Islamic calendar. Umm al-Qura never strays more than a
  // couple of days from it, which makes it the starting guess for the search below.
  function tabularDay(y, m, d) {
    return d + Math.ceil(29.5 * (m - 1)) + (y - 1) * 354 + Math.floor((3 + 11 * y) / 30) + 1948439 - 2440588;
  }

  // Day number of an Umm al-Qura date, or null when that day does not exist (the 30th of a 29-day month).
  // No range limit here: the public functions apply it.
  function hijriDay(f, y, m, d) {
    const guess = tabularDay(y, m, d);
    const seen = readHijri(f, guess);
    if (seen.y === y && seen.m === m) {
      // Inside one month the days run on one by one, so one look at the guess says where the day is.
      const z = guess + d - seen.d;
      const at = z === guess ? seen : readHijri(f, z);
      return at.y === y && at.m === m && at.d === d ? z : null;
    }
    // The guess fell in the next or previous month: step outwards from it, at most five days each way.
    for (let k = 1; k <= 5; k++) {
      for (const z of [guess - k, guess + k]) {
        const at = readHijri(f, z);
        if (at.y === y && at.m === m && at.d === d) return z;
      }
    }
    return null;
  }

  // The Hijri months that overlap the supported Gregorian span: Sha'ban 1317 … Shawwal 1524.
  const hijriMonthIndex = (y, m) => y * 12 + m;
  const FIRST_MONTH = hijriMonthIndex(1317, 8);
  const LAST_MONTH = hijriMonthIndex(1524, 10);

  function hijriParts(date) {
    if (date === null || typeof date !== 'object') return null;
    const y = date.y;
    const m = date.m;
    const d = date.d;
    if (!isInt(y) || !isInt(m) || !isInt(d) || m < 1 || m > 12 || d < 1 || d > 30) return null;
    const k = hijriMonthIndex(y, m);
    return k < FIRST_MONTH || k > LAST_MONTH ? null : { y: y, m: m, d: d };
  }

  function toHijri(date) {
    const z = gregorianDay(date);
    const f = hijriFormatter();
    if (z === null || z < FIRST_DAY || z > LAST_DAY || f === null) return null;
    return readHijri(f, z);
  }

  function fromHijri(date) {
    const h = hijriParts(date);
    const f = hijriFormatter();
    if (h === null || f === null) return null;
    const z = hijriDay(f, h.y, h.m, h.d);
    return z === null || z < FIRST_DAY || z > LAST_DAY ? null : fromDayNumber(z);
  }

  function hijriMonthLength(y, m) {
    const f = hijriFormatter();
    if (f === null || hijriParts({ y: y, m: m, d: 1 }) === null) return null;
    const first = hijriDay(f, y, m, 1);
    if (first === null) return null;
    return readHijri(f, first + 29).m === m ? 30 : 29;
  }

  // ---------------------------------------------------------------------------
  // Writing a date out
  // ---------------------------------------------------------------------------

  function calendarArg(calendar) {
    if (calendar === undefined || calendar === 'gregorian') return 'gregorian';
    if (calendar === 'hijri') return 'hijri';
    throw new TypeError("calendar must be 'gregorian' or 'hijri'");
  }

  // A date that can be written in the given calendar, or null. A Hijri 30th is written even where the Umm al-Qura
  // month has 29 days: a locally sighted month can have 30.
  function writable(date, cal) {
    if (date === null || typeof date !== 'object') return null;
    const y = date.y;
    const m = date.m;
    const d = date.d;
    if (cal === 'gregorian') return isValidGregorian(y, m, d) ? { y: y, m: m, d: d } : null;
    const fine = isInt(y) && isInt(m) && isInt(d) && y >= MIN_YEAR && y <= MAX_YEAR && m >= 1 && m <= 12 &&
      d >= 1 && d <= 30;
    return fine ? { y: y, m: m, d: d } : null;
  }

  // Weekday of a written date; null for a Hijri date that cannot be converted, which is then written without one.
  function weekdayIn(date, cal) {
    if (cal === 'gregorian') return weekday(date);
    const g = fromHijri(date);
    return g === null ? null : weekday(g);
  }

  function monthName(cal, m, lang) {
    if (lang === 'ar') return cal === 'hijri' ? CAL.hijri.arGen[m - 1] : CAL.gregorian.ar[m - 1];
    return cal === 'hijri' ? CAL.hijri.en[m - 1] : CAL.gregorian.en[m - 1];
  }

  // في يوم الجمعة الخامس والعشرين من ديسمبر عام ألفين وستة وعشرين للميلاد
  function wordsAr(date, calendar) {
    const cal = calendarArg(calendar);
    const t = writable(date, cal);
    if (t === null) return null;
    const wd = weekdayIn(t, cal);
    const era = cal === 'hijri' ? CAL.era.ar.hijriWords : CAL.era.ar.gregorianWords;
    return 'في ' + (wd === null ? '' : 'يوم ' + CAL.weekdays.ar[wd] + ' ') + CAL.arDayOrdinal[t.d] + ' من ' +
      monthName(cal, t.m, 'ar') + ' عام ' + words.plainAr(t.y, { kase: 'obl' }) + ' ' + era;
  }

  // Friday, the twenty-fifth day of December two thousand and twenty-six
  function wordsEn(date, calendar) {
    const cal = calendarArg(calendar);
    const t = writable(date, cal);
    if (t === null) return null;
    const wd = weekdayIn(t, cal);
    return (wd === null ? '' : CAL.weekdays.en[wd] + ', ') + 'the ' + data.EN.ordinals[t.d] + ' day of ' +
      monthName(cal, t.m, 'en') + ' ' + words.plainEn(t.y) + (cal === 'hijri' ? ' ' + CAL.era.en.hijri : '');
  }

  // 25 ديسمبر 2026م · 16 رجب 1448هـ
  function numericAr(date, calendar) {
    const cal = calendarArg(calendar);
    const t = writable(date, cal);
    if (t === null) return null;
    return t.d + ' ' + monthName(cal, t.m, 'ar') + ' ' + t.y + CAL.era.ar[cal];
  }

  // 25 December 2026 · 16 Rajab 1448 AH
  function numericEn(date, calendar) {
    const cal = calendarArg(calendar);
    const t = writable(date, cal);
    if (t === null) return null;
    return t.d + ' ' + monthName(cal, t.m, 'en') + ' ' + t.y + (cal === 'hijri' ? ' ' + CAL.era.en.hijri : '');
  }

  // Everything the page shows for one Gregorian date. null when it is not a real date.
  function describe(gregorianDate) {
    const z = gregorianDay(gregorianDate);
    if (z === null) return null;
    const g = fromDayNumber(z);
    const wd = weekday(g);
    const h = toHijri(g);
    const arLine = 'يوم ' + CAL.weekdays.ar[wd] + ' ' + numericAr(g, 'gregorian');
    const enLine = CAL.weekdays.en[wd] + ', ' + numericEn(g, 'gregorian');
    return {
      weekday: wd,
      gregorian: g,
      hijri: h,
      ar: {
        weekday: CAL.weekdays.ar[wd],
        gregorianWords: wordsAr(g, 'gregorian'),
        hijriWords: h === null ? null : wordsAr(h, 'hijri'),
        line: h === null ? arLine : arLine + ' الموافق ' + numericAr(h, 'hijri')
      },
      en: {
        weekday: CAL.weekdays.en[wd],
        gregorianWords: wordsEn(g, 'gregorian'),
        hijriWords: h === null ? null : wordsEn(h, 'hijri'),
        line: h === null ? enLine : enLine + ', corresponding to ' + numericEn(h, 'hijri')
      }
    };
  }

  // ---------------------------------------------------------------------------
  // Matching names in text
  // ---------------------------------------------------------------------------

  // One digit in any of the three digit sets.
  const D = '[0-9\\u0660-\\u0669\\u06F0-\\u06F9]';
  // Space inside a date: horizontal white space, zero-width spaces, and the direction marks Word leaves around
  // figures in Arabic text. Never a line break, so nothing is read across lines.
  const S = '[\\t \\u00A0\\u1680\\u2000-\\u200B\\u202F\\u205F\\u3000\\uFEFF\\u200E\\u200F\\u061C\\u202A-\\u202E\\u2066-\\u2069]';
  const S_ALL = new RegExp(S, 'g');
  const LETTER = /\p{L}/u;
  const DIGIT = /\p{N}/u;
  const WORD_CHAR = /[\p{L}\p{N}]/u;
  const ARABIC = /[\u0600-\u06FF]/;

  // Arabic is compared with the hamza seats, ة/ه and ى/ي folded together, and with harakat, tatweel and a bare hamza
  // ignored, because drafts spell the same word الاثنين, الإثنين and الأثنين, ذو الحجة and ذو الحجه, رجب and رَجَب.
  const AR_SKIP = '\\u064B-\\u065F\\u0670\\u0640\\u0621';
  const AR_SKIP_ALL = new RegExp('[' + AR_SKIP + ']', 'g');
  const AR_IGNORE = '[' + AR_SKIP + ']*';
  const AR_FOLD = { 'أ': 'ا', 'إ': 'ا', 'آ': 'ا', 'ٱ': 'ا', 'ة': 'ه', 'ى': 'ي', 'ئ': 'ي', 'ؤ': 'و' };
  const AR_FOLD_ANY = /[أإآٱةىئؤ]/g;
  const AR_CLASS = {};   // folded letter -> every letter that folds to it
  Object.keys(AR_FOLD).forEach((c) => { AR_CLASS[AR_FOLD[c]] = (AR_CLASS[AR_FOLD[c]] || AR_FOLD[c]) + c; });

  const foldAr = (s) => s.replace(AR_SKIP_ALL, '').replace(AR_FOLD_ANY, (c) => AR_FOLD[c]);

  // A regex source for an Arabic word or phrase in any of its spellings. The words of a phrase may be spaced or run
  // together (ذو الحجة, ذوالحجة).
  function arPattern(phrase) {
    return phrase.trim().split(/\s+/).map((w) => Array.from(foldAr(w)).map((c) =>
      (AR_CLASS[c] ? '[' + AR_CLASS[c] + ']' : c) + AR_IGNORE).join('')).join(S + '*');
  }

  // English names are compared lower-case with everything but letters and digits dropped, so Rabi' al-Awwal,
  // Rabi al Awwal and RABI AL-AWWAL are one name. Between letters the text may carry spaces, apostrophes and hyphens.
  const EN_SEP = "[\\t \\u00A0'`\\u00B4\\u2018\\u2019\\u02BB\\u02BC\\u02BF\\-\\u2010\\u2011]*";
  const enKey = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const enPattern = (name) => Array.from(enKey(name)).join(EN_SEP);

  const arKey = (s) => foldAr(s).replace(S_ALL, '').replace(/\s+/g, '');
  const keyOf = (s) => (ARABIC.test(s) ? arKey(s) : enKey(s));

  // Alternation of every name, longest first so that "Rabi II" is tried before "Rabi I".
  function alternation(list) {
    return list.sort((a, b) => b.key.length - a.key.length).map((x) => x.src).join('|');
  }

  // Month names: key -> { calendar, m }. The first table entry for a spelling wins.
  const MONTHS = new Map();
  const monthSources = [];
  function addMonths(calendar, names, lang) {
    names.forEach((entry, i) => {
      [].concat(entry).forEach((name) => {
        const key = lang === 'ar' ? arKey(name) : enKey(name);
        if (MONTHS.has(key)) return;
        MONTHS.set(key, { calendar: calendar, m: i + 1 });
        monthSources.push({ key: key, src: lang === 'ar' ? arPattern(name) : enPattern(name) });
      });
    });
  }
  ['gregorian', 'hijri'].forEach((cal) => {
    const t = CAL[cal];
    [t.ar, t.arGen, t.arAliases].forEach((names) => { if (names) addMonths(cal, names, 'ar'); });
    [t.en, t.enShort, t.enAliases].forEach((names) => { if (names) addMonths(cal, names, 'en'); });
  });
  const MONTH = alternation(monthSources);

  // Weekday names: key -> 0..6. Arabic needs its ال, which every table spelling has.
  const WEEKDAYS = new Map();
  const arDays = [];
  const enDays = [];
  CAL.weekdays.ar.forEach((name, i) => {
    [name].concat(CAL.weekdays.arAliases[i]).forEach((n) => {
      if (WEEKDAYS.has(arKey(n))) return;
      WEEKDAYS.set(arKey(n), i);
      arDays.push({ key: arKey(n), src: arPattern(n) });
    });
  });
  CAL.weekdays.en.forEach((name, i) => {
    WEEKDAYS.set(name.toLowerCase(), i);
    enDays.push({ key: name.toLowerCase(), src: name.toLowerCase() });
  });
  const YAWM = arPattern('يوم');
  const WEEKDAY_RE = new RegExp('(' + YAWM + S + '+)?(' + alternation(arDays) + ')(?![\\p{L}\\p{N}])|(' +
    alternation(enDays) + ')(?![\\p{L}\\p{N}])', 'giu');

  // ---------------------------------------------------------------------------
  // The date forms
  // ---------------------------------------------------------------------------

  const AR_MIN = arPattern('من');
  const AR_SHAHR = arPattern('شهر');
  // The day, with an English ordinal suffix if any (25th); nothing else may be glued to it.
  const DAY = '(' + D + '{1,2})(?:st|nd|rd|th)?(?![\\p{L}\\p{N}])';
  // Between the day and the month name: of, day of, من, من شهر, شهر.
  const FILL = '(?:(?:day' + S + '+)?of|' + AR_MIN + '(?:' + S + '+' + AR_SHAHR + ')?|' + AR_SHAHR + ')' + S + '+';
  // After the month name: an optional full stop (Dec.), then a comma or a space.
  const AFTER_MONTH = '(?![\\p{L}\\p{N}])\\.?(?:' + S + '*[,،]' + S + '*|' + S + '+)';
  // Before the year: سنة, عام, لسنة, لعام, optionally after من.
  const YEAR_WORD = '(?:' + AR_MIN + S + '+)?(?:' + ['لسنة', 'لعام', 'سنة', 'عام'].map(arPattern).join('|') + ')' + S + '+';
  const YEAR = '(' + D + '{4})(?!' + D + ')';

  // d/m/yyyy, d-m-yyyy, d.m.yyyy: the same separator twice.
  const NUM_DMY = new RegExp('(' + D + '{1,2})' + S + '*([/.\\-])' + S + '*(' + D + '{1,2})(?!' + D + ')' + S +
    '*\\2' + S + '*' + YEAR, 'uy');
  // yyyy/m/d, yyyy-m-d.
  const NUM_YMD = new RegExp('(' + D + '{4})' + S + '*([/\\-])' + S + '*(' + D + '{1,2})(?!' + D + ')' + S + '*\\2' +
    S + '*(' + D + '{1,2})(?!' + D + ')', 'uy');
  // 25 December 2026, 25th of December, 2026, 25 من شهر ديسمبر لعام 2026.
  const NAME_DMY = new RegExp(DAY + S + '+(?:' + FILL + ')?(' + MONTH + ')' + AFTER_MONTH + '(?:' + YEAR_WORD + ')?' +
    YEAR, 'iuy');
  // 25-Dec-2026 (also with / or .).
  const NAME_DSEP = new RegExp(DAY + S + '*([/.\\-])' + S + '*(' + MONTH + ')(?![\\p{L}\\p{N}])\\.?' + S + '*\\2' + S +
    '*' + YEAR, 'iuy');
  // December 25, 2026: the part from the day on; the month is looked for behind the day.
  const NAME_MDY = new RegExp(DAY + '(?:' + S + '*[,،]' + S + '*|' + S + '+)' + YEAR, 'iuy');
  const MONTH_BEFORE = new RegExp('(' + MONTH + ')\\.?' + S + '+$', 'iu');
  const MONTH_BEFORE_REACH = 48;

  // Era marker straight after the year. An Arabic marker must be a whole token: the م of مبلغ is not one.
  const MARKER = new RegExp(S + '*(?:(هـ+|ه)(?![\\p{L}\\p{N}])|(م)(?![\\p{L}\\p{N}])|' +
    '(A\\.H\\.|A\\.H|AH|H|A\\.D\\.|A\\.D|AD|C\\.E\\.|C\\.E|CE)(?![\\p{L}\\p{N}]))', 'uy');
  const LATIN_MARKER = {
    'A.H.': 'AH', 'A.H': 'AH', AH: 'AH', H: 'AH', 'A.D.': 'AD', 'A.D': 'AD', AD: 'AD', 'C.E.': 'CE', 'C.E': 'CE', CE: 'CE'
  };

  // A numeric date straight after "No.", "Ref", "رقم" or "#" is a reference number written like a date.
  const REF_BEFORE = new RegExp('(?:(?:no|nos|number|ref)\\.?|(?:[وفبل]?(?:ال)?)' + arPattern('رقم') + ')' + S +
    '*[:#(\\[«"]?' + S + '*$|#' + S + '*$', 'iu');
  const REF_REACH = 24;

  // A year with its era marker, just before a separator: 1448هـ/25 ديسمبر 2026م puts two dates side by side.
  const MARKED_YEAR_BEFORE = new RegExp(D + S + '*(?:هـ+|ه|م|A\\.H\\.?|AH|H|A\\.D\\.?|AD|C\\.E\\.?|CE)$', 'u');
  const MARKED_YEAR_REACH = 12;

  const toInt = (digits) => parseInt(words.toLatinDigits(digits), 10);

  function execAt(re, text, i) {
    re.lastIndex = i;
    return re.exec(text);
  }

  // Nothing glued on the left. A tatweel is fine (لـ25/12/2026), and so is a one-letter Arabic prefix standing on its
  // own (و31/12/2026, ب25 ديسمبر): Arabic writes و, ف, ب, ل and ك joined to the next word. A separator glued to a
  // word or a number is not (No.25/12/2026, 1/25/12/2026), except a dash before a digit, which reads as a range.
  function leftOk(text, start, sep) {
    const c = text.charAt(start - 1);
    const p = text.charAt(start - 2);
    if (c === '' || c === '\u0640') return true;
    if ('وفبلك'.includes(c)) return !WORD_CHAR.test(p);
    if (WORD_CHAR.test(c)) return false;
    if ('/\\-_.'.includes(c) && LETTER.test(p)) {
      return MARKED_YEAR_BEFORE.test(text.slice(Math.max(0, start - 1 - MARKED_YEAR_REACH), start - 1));
    }
    if ((c === sep || '/\\.,_\u066B\u066C'.includes(c)) && DIGIT.test(p)) return false;
    return true;
  }

  // Nothing glued on the right: no letter or digit, no fourth part (1/2/2026/3), no number running on (2026.5,
  // 2026/27), no code (2026-A). A dash and a digit read as a range and are fine.
  function rightOk(text, end, sep) {
    const c = text.charAt(end);
    if (c === '') return true;
    if (WORD_CHAR.test(c)) return false;
    const n = text.charAt(end + 1);
    if (DIGIT.test(n) && (c === sep || '/\\.,_\u066B\u066C'.includes(c))) return false;
    if (LETTER.test(n) && '/\\-_'.includes(c)) return false;
    return true;
  }

  function afterReference(text, start) {
    const from = Math.max(0, start - REF_REACH);
    const m = REF_BEFORE.exec(text.slice(from, start));
    return m !== null && !WORD_CHAR.test(text.charAt(from + m.index - 1));
  }

  const inYears = (y, cal) => y >= YEARS[cal][0] && y <= YEARS[cal][1];

  // A month name or a marker says which calendar; otherwise the year does. The year must then lie in that calendar's
  // range, or the token is not a date. A month name outranks a marker that contradicts it.
  function calendarOf(nameCal, markerCal, y) {
    const cal = nameCal || markerCal || (inYears(y, 'hijri') ? 'hijri' : inYears(y, 'gregorian') ? 'gregorian' : null);
    return cal !== null && inYears(y, cal) ? cal : null;
  }

  // Exists in that calendar. A Hijri 30th always counts: local sighting can give a month 30 days.
  function exists(date, cal) {
    if (cal === 'gregorian') return isValidGregorian(date.y, date.m, date.d);
    return date.m >= 1 && date.m <= 12 && date.d >= 1 && date.d <= 30;
  }
  // Shaped like a date even if no such day exists (31/04/2026), so it can be reported.
  const dateLike = (date) => date.m >= 1 && date.m <= 12 && date.d >= 1 && date.d <= 31;

  // The two readings of d/m/yyyy. monthFirst = only the month-first reading puts the parts in range or makes a real
  // date; it does not depend on dayFirst, which only decides the reading of an ambiguous date.
  function readNumeric(p1, p2, y, cal, dayFirst) {
    const df = { y: y, m: p2, d: p1 };
    const mf = { y: y, m: p1, d: p2 };
    const dfOk = exists(df, cal);
    const mfOk = exists(mf, cal);
    if (dfOk && mfOk && p1 !== p2) {
      return { date: dayFirst ? df : mf, valid: true, ambiguous: true, alt: dayFirst ? mf : df, monthFirst: false };
    }
    if (dfOk) return { date: df, valid: true, ambiguous: false, alt: null, monthFirst: false };
    if (mfOk) return { date: mf, valid: true, ambiguous: false, alt: null, monthFirst: true };
    if (dateLike(df)) return { date: df, valid: false, ambiguous: false, alt: null, monthFirst: false };
    if (dateLike(mf)) return { date: mf, valid: false, ambiguous: false, alt: null, monthFirst: true };
    return null;
  }

  // Turns a matched token into a DateHit, or null when it is not a date after all.
  //   c = { start, yearEnd, sep, form, yearDigits, nameCal, then m, d (names, yyyy/m/d) or p1, p2 (d/m/yyyy) }
  function finish(text, c, dayFirst) {
    const y = toInt(c.yearDigits);
    let end = c.yearEnd;
    let marker = null;
    let markerCal = null;
    const mk = execAt(MARKER, text, end);
    if (mk !== null) {
      marker = mk[1] ? 'هـ' : mk[2] ? 'م' : LATIN_MARKER[mk[3]];
      markerCal = marker === 'هـ' || marker === 'AH' ? 'hijri' : 'gregorian';
      end += mk[0].length;
    }
    let cal = calendarOf(c.nameCal, markerCal, y);
    // A lone H that does not fit is more likely an initial (25/12/2026 H. Smith) than an era: leave it out.
    if (mk !== null && mk[3] === 'H' && cal !== 'hijri') {
      marker = null;
      end = c.yearEnd;
      cal = calendarOf(c.nameCal, null, y);
    }
    // After a marker the MARKER pattern has already made sure nothing is glued on; what follows it may be anything.
    if (cal === null || !leftOk(text, c.start, c.sep) || (marker === null && !rightOk(text, end, c.sep))) return null;
    if (c.form === 'numeric' && afterReference(text, c.start)) return null;

    let r;
    if (c.p1 !== undefined) {
      r = readNumeric(c.p1, c.p2, y, cal, dayFirst);
    } else {
      const date = { y: y, m: c.m, d: c.d };
      const valid = exists(date, cal);
      r = valid || dateLike(date) ? { date: date, valid: valid, ambiguous: false, alt: null, monthFirst: false } : null;
    }
    if (r === null) return null;
    return {
      start: c.start, end: end, raw: text.slice(c.start, end),
      calendar: cal,
      y: r.date.y, m: r.date.m, d: r.date.d,
      valid: r.valid,
      form: c.form,
      ambiguous: r.ambiguous,
      alt: r.alt,
      monthFirst: r.monthFirst,
      marker: marker
    };
  }

  function nameCandidate(start, yearEnd, sep, monthText, dayDigits, yearDigits) {
    const month = MONTHS.get(keyOf(monthText));
    if (month === undefined) return null;
    return {
      start: start, yearEnd: yearEnd, sep: sep, form: 'name', yearDigits: yearDigits,
      nameCal: month.calendar, m: month.m, d: toInt(dayDigits)
    };
  }

  // The date that begins at the digit run text[i … i+len), if there is one.
  function dateAt(text, i, len, dayFirst) {
    let r;
    if (len === 4) {
      r = execAt(NUM_YMD, text, i);
      if (r === null) return null;
      return finish(text, {
        start: i, yearEnd: i + r[0].length, sep: r[2], form: 'numeric', yearDigits: r[1],
        nameCal: null, m: toInt(r[3]), d: toInt(r[4])
      }, dayFirst);
    }
    if (len > 2) return null;

    r = execAt(NUM_DMY, text, i);
    if (r !== null) {
      return finish(text, {
        start: i, yearEnd: i + r[0].length, sep: r[2], form: 'numeric', yearDigits: r[4],
        nameCal: null, p1: toInt(r[1]), p2: toInt(r[3])
      }, dayFirst);
    }
    let c = null;
    if ((r = execAt(NAME_DMY, text, i)) !== null) {
      c = nameCandidate(i, i + r[0].length, '', r[2], r[1], r[3]);
    } else if ((r = execAt(NAME_DSEP, text, i)) !== null) {
      c = nameCandidate(i, i + r[0].length, r[2], r[3], r[1], r[4]);
    } else if ((r = execAt(NAME_MDY, text, i)) !== null) {
      const from = Math.max(0, i - MONTH_BEFORE_REACH);
      const mb = MONTH_BEFORE.exec(text.slice(from, i));
      if (mb !== null) c = nameCandidate(from + mb.index, i + r[0].length, '', mb[1], r[1], r[2]);
    }
    return c === null ? null : finish(text, c, dayFirst);
  }

  // DateHit[] in order of position, never overlapping. opts.dayFirst (default true) decides how an ambiguous
  // numeric date such as 03/04/2026 is read.
  function findDates(text, opts) {
    if (typeof text !== 'string') throw new TypeError('findDates: text must be a string');
    const dayFirst = !(opts !== null && typeof opts === 'object' && opts.dayFirst === false);
    const hits = [];
    const runs = new RegExp(D + '+', 'g');
    let lastEnd = 0;
    let m;
    while ((m = runs.exec(text)) !== null) {
      const hit = dateAt(text, m.index, m[0].length, dayFirst);
      if (hit !== null && hit.start >= lastEnd) {
        hits.push(hit);
        lastEnd = hit.end;
        runs.lastIndex = hit.end;
      }
    }
    return hits;
  }

  // WeekdayHit[] in order of position. Arabic includes a يوم standing before the name.
  function findWeekdays(text) {
    if (typeof text !== 'string') throw new TypeError('findWeekdays: text must be a string');
    const hits = [];
    const re = new RegExp(WEEKDAY_RE.source, WEEKDAY_RE.flags);
    let m;
    while ((m = re.exec(text)) !== null) {
      let start = m.index;
      if (WORD_CHAR.test(text.charAt(start - 1))) {
        if (!m[1]) {
          // Glued to the word before (والجمعة, Mondays…): not a weekday here; look again from the next character.
          re.lastIndex = m.index + 1;
          continue;
        }
        // ليوم الجمعة: the يوم belongs to the word before, the weekday itself still counts.
        start += m[1].length;
      }
      const end = m.index + m[0].length;
      hits.push({
        start: start, end: end, raw: text.slice(start, end),
        weekday: m[3] ? WEEKDAYS.get(m[3].toLowerCase()) : WEEKDAYS.get(arKey(m[2])),
        lang: m[3] ? 'en' : 'ar'
      });
    }
    return hits;
  }

  return {
    hijriSupported: hijriSupported,
    toHijri: toHijri,
    fromHijri: fromHijri,
    weekday: weekday,
    isValidGregorian: isValidGregorian,
    hijriMonthLength: hijriMonthLength,
    daysBetween: daysBetween,
    today: today,
    findDates: findDates,
    findWeekdays: findWeekdays,
    wordsAr: wordsAr,
    wordsEn: wordsEn,
    numericAr: numericAr,
    numericEn: numericEn,
    describe: describe
  };
});
