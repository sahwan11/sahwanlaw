/*
 * Words and figures — language tables.
 *
 * Hand-written and normative. The other files read these tables; none of them may carry
 * its own copy of a word listed here. Change a word here and every part of the tool follows.
 *
 * UMD: module.exports under Node, self.WF.data in a browser.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.WF = root.WF || {};
    root.WF.data = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ---------------------------------------------------------------------------
  // Arabic cardinal numbers
  //
  // "m" = the counted thing is masculine (دينار), "f" = feminine (حصة).
  // Where a word changes with grammatical case it is given as [nominative, oblique];
  // oblique is the shared accusative/genitive written form (خمسين، ألفين، اثني عشر).
  // Words carrying tanwin are stored with the tanwin on the alif (ألفاً); the code
  // rewrites that for the other two tanwin styles.
  // ---------------------------------------------------------------------------
  var AR = {
    zero: 'صفر',
    and: 'و',                       // written joined to the next word: "مائة وخمسة"
    point: 'فاصلة',                 // decimal point, read aloud
    only: { before: 'فقط', after: 'لا غير' },

    // 1 standing alone as a number, or following its noun: "واحد" / "دينار واحد", "حصة واحدة"
    one: { m: 'واحد', f: 'واحدة' },
    // 1 inside 21, 31 … 91: "واحد وعشرون" / "إحدى وعشرون"
    oneInCompound: { m: 'واحد', f: 'إحدى' },
    // 2 standing alone, inside 22 … 92, or following a dual noun: "ديناران اثنان"
    two: { m: ['اثنان', 'اثنين'], f: ['اثنتان', 'اثنتين'] },

    // 3 … 10. The numeral takes the opposite gender to the counted thing.
    ones: {
      m: { 3: 'ثلاثة', 4: 'أربعة', 5: 'خمسة', 6: 'ستة', 7: 'سبعة', 8: 'ثمانية', 9: 'تسعة', 10: 'عشرة' },
      f: { 3: 'ثلاث', 4: 'أربع', 5: 'خمس', 6: 'ست', 7: 'سبع', 8: 'ثمان', 9: 'تسع', 10: 'عشر' }
    },
    // 8 with a feminine noun directly after it: "ثماني حصص", "مائة وثماني حصص"
    eightFemConstruct: 'ثماني',

    // 11 … 19
    teens: {
      m: {
        11: ['أحد عشر', 'أحد عشر'], 12: ['اثنا عشر', 'اثني عشر'],
        13: 'ثلاثة عشر', 14: 'أربعة عشر', 15: 'خمسة عشر', 16: 'ستة عشر',
        17: 'سبعة عشر', 18: 'ثمانية عشر', 19: 'تسعة عشر'
      },
      f: {
        11: ['إحدى عشرة', 'إحدى عشرة'], 12: ['اثنتا عشرة', 'اثنتي عشرة'],
        13: 'ثلاث عشرة', 14: 'أربع عشرة', 15: 'خمس عشرة', 16: 'ست عشرة',
        17: 'سبع عشرة', 18: 'ثماني عشرة', 19: 'تسع عشرة'
      }
    },

    // 20 … 90: [nominative, oblique]
    tens: {
      20: ['عشرون', 'عشرين'], 30: ['ثلاثون', 'ثلاثين'], 40: ['أربعون', 'أربعين'],
      50: ['خمسون', 'خمسين'], 60: ['ستون', 'ستين'], 70: ['سبعون', 'سبعين'],
      80: ['ثمانون', 'ثمانين'], 90: ['تسعون', 'تسعين']
    },

    // Hundreds, in the two accepted spellings of 100.
    // 200 has a free form (مائتان وخمسون) and a construct form used when the thing it
    // counts follows it directly (مائتا دينار، مائتا ألف). Each is [nominative, oblique].
    hundreds: {
      'مائة': {
        100: 'مائة',
        200: { free: ['مائتان', 'مائتين'], construct: ['مائتا', 'مائتي'] },
        300: 'ثلاثمائة', 400: 'أربعمائة', 500: 'خمسمائة', 600: 'ستمائة',
        700: 'سبعمائة', 800: 'ثمانمائة', 900: 'تسعمائة'
      },
      'مئة': {
        100: 'مئة',
        200: { free: ['مئتان', 'مئتين'], construct: ['مئتا', 'مئتي'] },
        300: 'ثلاثمئة', 400: 'أربعمئة', 500: 'خمسمئة', 600: 'ستمئة',
        700: 'سبعمئة', 800: 'ثمانمئة', 900: 'تسعمئة'
      }
    },
    percent: { 'مائة': 'بالمائة', 'مئة': 'بالمئة' },

    // Scale words, smallest first. All are masculine.
    //   s  = singular, also used after 100, 200 … 900 (مائة ألف) and, in construct, after 11–99 (عشرون ألف دينار)
    //   d  = dual, free form [nom, obl] (ألفان وخمسمائة)
    //   dc = dual in construct, when the counted noun follows directly [nom, obl] (ألفا دينار)
    //   p  = plural after 3–10 (ثلاثة آلاف)
    //   a  = singular with tanwin after 11–99 when the noun does not follow directly (عشرون ألفاً)
    scales: [
      { exp: 3, s: 'ألف', d: ['ألفان', 'ألفين'], dc: ['ألفا', 'ألفي'], p: 'آلاف', a: 'ألفاً' },
      { exp: 6, s: 'مليون', d: ['مليونان', 'مليونين'], dc: ['مليونا', 'مليوني'], p: 'ملايين', a: 'مليوناً' },
      { exp: 9, s: 'مليار', d: ['ملياران', 'مليارين'], dc: ['مليارا', 'ملياري'], p: 'مليارات', a: 'ملياراً' },
      { exp: 12, s: 'تريليون', d: ['تريليونان', 'تريليونين'], dc: ['تريليونا', 'تريليوني'], p: 'تريليونات', a: 'تريليوناً' }
    ]
  };

  // ---------------------------------------------------------------------------
  // Arabic counted nouns
  //   g  = gender of the noun
  //   s  = singular (after 100, 1000, a million; and for exactly one: "دينار واحد")
  //   d  = dual [nominative, oblique]
  //   p  = plural (after 3–10)
  //   a  = singular accusative (after 11–99), tanwin on the alif where the word takes one
  //   adj = optional adjective that follows the noun, in the same five forms
  //   inv = true for a foreign noun that never changes (يورو)
  // ---------------------------------------------------------------------------
  function noun(g, s, dNom, dObl, p, a, adj) {
    var n = { g: g, s: s, d: [dNom, dObl], p: p, a: a };
    if (adj) n.adj = adj;
    return n;
  }
  function adj(s, dNom, dObl, p, a) {
    return { s: s, d: [dNom, dObl], p: p, a: a };
  }

  var AR_NOUN = {
    dinar: noun('m', 'دينار', 'ديناران', 'دينارين', 'دنانير', 'ديناراً'),
    riyal: noun('m', 'ريال', 'ريالان', 'ريالين', 'ريالات', 'ريالاً'),
    dirham: noun('m', 'درهم', 'درهمان', 'درهمين', 'دراهم', 'درهماً'),
    dollar: noun('m', 'دولار', 'دولاران', 'دولارين', 'دولارات', 'دولاراً'),
    pound: noun('m', 'جنيه', 'جنيهان', 'جنيهين', 'جنيهات', 'جنيهاً'),
    euro: { g: 'm', s: 'يورو', inv: true },
    fils: noun('m', 'فلس', 'فلسان', 'فلسين', 'فلوس', 'فلساً'),
    baisa: noun('f', 'بيسة', 'بيستان', 'بيستين', 'بيسات', 'بيسة'),
    halala: noun('f', 'هللة', 'هللتان', 'هللتين', 'هللات', 'هللة'),
    cent: noun('m', 'سنت', 'سنتان', 'سنتين', 'سنتات', 'سنتاً'),
    pence: noun('m', 'بنس', 'بنسان', 'بنسين', 'بنسات', 'بنساً')
  };

  var AR_ADJ = {
    bahraini: adj('بحريني', 'بحرينيان', 'بحرينيين', 'بحرينية', 'بحرينياً'),
    kuwaiti: adj('كويتي', 'كويتيان', 'كويتيين', 'كويتية', 'كويتياً'),
    omani: adj('عماني', 'عمانيان', 'عمانيين', 'عمانية', 'عمانياً'),
    saudi: adj('سعودي', 'سعوديان', 'سعوديين', 'سعودية', 'سعودياً'),
    emirati: adj('إماراتي', 'إماراتيان', 'إماراتيين', 'إماراتية', 'إماراتياً'),
    qatari: adj('قطري', 'قطريان', 'قطريين', 'قطرية', 'قطرياً'),
    american: adj('أمريكي', 'أمريكيان', 'أمريكيين', 'أمريكية', 'أمريكياً'),
    sterling: adj('إسترليني', 'إسترلينيان', 'إسترلينيين', 'إسترلينية', 'إسترلينياً'),
    square: adj('مربع', 'مربعان', 'مربعين', 'مربعة', 'مربعاً')
  };

  // ---------------------------------------------------------------------------
  // Currencies
  //   decimals / per : digits after the point, and sub-units in one main unit
  //   ar.main / ar.adj / ar.sub : Arabic noun, its nationality adjective, the sub-unit
  //   ar.abbr : what follows a figure in Arabic ("12,500.000 د.ب")
  //   en.main / en.short / en.sub : [singular, plural]
  //   aliases : other ways the currency is written in a draft, for the checker
  // ---------------------------------------------------------------------------
  var CURRENCIES = {
    BHD: {
      decimals: 3, per: 1000,
      ar: { main: AR_NOUN.dinar, adj: AR_ADJ.bahraini, sub: AR_NOUN.fils, abbr: 'د.ب' },
      en: { main: ['Bahraini Dinar', 'Bahraini Dinars'], short: ['Dinar', 'Dinars'], sub: ['Fils', 'Fils'] },
      aliases: ['BHD', 'BD', 'B.D.', 'د.ب', 'د.ب.', 'دب']
    },
    KWD: {
      decimals: 3, per: 1000,
      ar: { main: AR_NOUN.dinar, adj: AR_ADJ.kuwaiti, sub: AR_NOUN.fils, abbr: 'د.ك' },
      en: { main: ['Kuwaiti Dinar', 'Kuwaiti Dinars'], short: ['Dinar', 'Dinars'], sub: ['Fils', 'Fils'] },
      aliases: ['KWD', 'KD', 'K.D.', 'د.ك', 'د.ك.']
    },
    OMR: {
      decimals: 3, per: 1000,
      ar: { main: AR_NOUN.riyal, adj: AR_ADJ.omani, sub: AR_NOUN.baisa, abbr: 'ر.ع' },
      en: { main: ['Omani Rial', 'Omani Rials'], short: ['Rial', 'Rials'], sub: ['Baisa', 'Baisa'] },
      aliases: ['OMR', 'RO', 'R.O.', 'ر.ع', 'ر.ع.']
    },
    SAR: {
      decimals: 2, per: 100,
      ar: { main: AR_NOUN.riyal, adj: AR_ADJ.saudi, sub: AR_NOUN.halala, abbr: 'ر.س' },
      en: { main: ['Saudi Riyal', 'Saudi Riyals'], short: ['Riyal', 'Riyals'], sub: ['Halala', 'Halalas'] },
      aliases: ['SAR', 'SR', 'S.R.', 'ر.س', 'ر.س.']
    },
    AED: {
      decimals: 2, per: 100,
      ar: { main: AR_NOUN.dirham, adj: AR_ADJ.emirati, sub: AR_NOUN.fils, abbr: 'د.إ' },
      en: { main: ['UAE Dirham', 'UAE Dirhams'], short: ['Dirham', 'Dirhams'], sub: ['Fils', 'Fils'] },
      aliases: ['AED', 'Dhs', 'DHS', 'د.إ', 'د.إ.']
    },
    QAR: {
      decimals: 2, per: 100,
      ar: { main: AR_NOUN.riyal, adj: AR_ADJ.qatari, sub: AR_NOUN.dirham, abbr: 'ر.ق' },
      en: { main: ['Qatari Riyal', 'Qatari Riyals'], short: ['Riyal', 'Riyals'], sub: ['Dirham', 'Dirhams'] },
      aliases: ['QAR', 'QR', 'Q.R.', 'ر.ق', 'ر.ق.']
    },
    USD: {
      decimals: 2, per: 100,
      ar: { main: AR_NOUN.dollar, adj: AR_ADJ.american, sub: AR_NOUN.cent, abbr: 'دولار أمريكي' },
      en: { main: ['US Dollar', 'US Dollars'], short: ['Dollar', 'Dollars'], sub: ['Cent', 'Cents'] },
      aliases: ['USD', 'US$', '$', 'U.S. Dollars', 'United States Dollars', 'United States Dollar']
    },
    EUR: {
      decimals: 2, per: 100,
      ar: { main: AR_NOUN.euro, adj: null, sub: AR_NOUN.cent, abbr: 'يورو' },
      en: { main: ['Euro', 'Euros'], short: ['Euro', 'Euros'], sub: ['Cent', 'Cents'] },
      aliases: ['EUR', '€']
    },
    GBP: {
      decimals: 2, per: 100,
      ar: { main: AR_NOUN.pound, adj: AR_ADJ.sterling, sub: AR_NOUN.pence, abbr: 'جنيه إسترليني' },
      en: { main: ['Pound Sterling', 'Pounds Sterling'], short: ['Pound', 'Pounds'], sub: ['Penny', 'Pence'] },
      aliases: ['GBP', '£', 'Sterling Pounds', 'British Pounds', 'British Pound']
    }
  };
  var CURRENCY_ORDER = ['BHD', 'SAR', 'AED', 'KWD', 'OMR', 'QAR', 'USD', 'EUR', 'GBP'];

  // ---------------------------------------------------------------------------
  // Things counted in legal drafting (whole numbers only)
  //   aliases: other forms the checker should recognise as the same noun
  // ---------------------------------------------------------------------------
  var NOUNS = {
    hissa: {
      ar: noun('f', 'حصة', 'حصتان', 'حصتين', 'حصص', 'حصة'),
      en: ['share', 'shares'], aliases: { ar: [], en: [] }
    },
    sahm: {
      ar: noun('m', 'سهم', 'سهمان', 'سهمين', 'أسهم', 'سهماً'),
      en: ['share', 'shares'], aliases: { ar: [], en: [] }
    },
    day: {
      ar: noun('m', 'يوم', 'يومان', 'يومين', 'أيام', 'يوماً'),
      en: ['day', 'days'], aliases: { ar: [], en: [] }
    },
    week: {
      ar: noun('m', 'أسبوع', 'أسبوعان', 'أسبوعين', 'أسابيع', 'أسبوعاً'),
      en: ['week', 'weeks'], aliases: { ar: [], en: [] }
    },
    month: {
      ar: noun('m', 'شهر', 'شهران', 'شهرين', 'أشهر', 'شهراً'),
      en: ['month', 'months'], aliases: { ar: ['شهور'], en: [] }
    },
    year: {
      ar: noun('f', 'سنة', 'سنتان', 'سنتين', 'سنوات', 'سنة'),
      en: ['year', 'years'],
      aliases: { ar: ['سنين', 'عام', 'عامان', 'عامين', 'أعوام', 'عاماً'], en: [] }
    },
    instalment: {
      ar: noun('m', 'قسط', 'قسطان', 'قسطين', 'أقساط', 'قسطاً'),
      en: ['instalment', 'instalments'], aliases: { ar: [], en: ['installment', 'installments'] }
    },
    cheque: {
      ar: noun('m', 'شيك', 'شيكان', 'شيكين', 'شيكات', 'شيكاً'),
      en: ['cheque', 'cheques'], aliases: { ar: [], en: [] }
    },
    sqm: {
      ar: noun('m', 'متر', 'متران', 'مترين', 'أمتار', 'متراً', AR_ADJ.square),
      en: ['square metre', 'square metres'],
      aliases: { ar: [], en: ['square meter', 'square meters', 'sqm', 'sq. m', 'm²'] }
    }
  };
  var NOUN_ORDER = ['hissa', 'sahm', 'day', 'week', 'month', 'year', 'instalment', 'cheque', 'sqm'];

  // ---------------------------------------------------------------------------
  // English numbers
  // ---------------------------------------------------------------------------
  var EN = {
    ones: ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
      'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'],
    tens: { 20: 'twenty', 30: 'thirty', 40: 'forty', 50: 'fifty', 60: 'sixty', 70: 'seventy', 80: 'eighty', 90: 'ninety' },
    hundred: 'hundred',
    scales: [
      { exp: 3, word: 'thousand' }, { exp: 6, word: 'million' },
      { exp: 9, word: 'billion' }, { exp: 12, word: 'trillion' }
    ],
    and: 'and', point: 'point', only: 'only', percent: 'per cent',
    percentAliases: ['per cent', 'percent', 'per centum', '%'],
    // ordinals for the days of a month, 1 … 31
    ordinals: [null, 'first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth',
      'eleventh', 'twelfth', 'thirteenth', 'fourteenth', 'fifteenth', 'sixteenth', 'seventeenth', 'eighteenth',
      'nineteenth', 'twentieth', 'twenty-first', 'twenty-second', 'twenty-third', 'twenty-fourth', 'twenty-fifth',
      'twenty-sixth', 'twenty-seventh', 'twenty-eighth', 'twenty-ninth', 'thirtieth', 'thirty-first']
  };

  // ---------------------------------------------------------------------------
  // Calendar words. Weekday index 0 = Sunday. Month index 0 = first month.
  // ---------------------------------------------------------------------------
  var CAL = {
    weekdays: {
      ar: ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'],
      en: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
      // other spellings met in drafts (the checker also ignores hamza and ة/ه differences)
      arAliases: [[], ['الإثنين', 'الأثنين'], ['الثلاثا'], [], [], [], []]
    },
    gregorian: {
      ar: ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'],
      // other spellings and the Levantine names
      arAliases: [['كانون الثاني'], ['شباط'], ['آذار'], ['إبريل', 'ابريل', 'نيسان'], ['أيار'], ['يونيه', 'حزيران'],
        ['يوليه', 'تموز'], ['آب'], ['أيلول'], ['تشرين الأول'], ['تشرين الثاني'], ['كانون الأول']],
      en: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October',
        'November', 'December'],
      enShort: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
      enAliases: [[], [], [], [], [], [], [], [], ['Sept'], [], [], []]
    },
    hijri: {
      // "gen" is the form after a day number or after من: 5 ذي الحجة
      ar: ['محرم', 'صفر', 'ربيع الأول', 'ربيع الآخر', 'جمادى الأولى', 'جمادى الآخرة', 'رجب', 'شعبان', 'رمضان',
        'شوال', 'ذو القعدة', 'ذو الحجة'],
      arGen: ['محرم', 'صفر', 'ربيع الأول', 'ربيع الآخر', 'جمادى الأولى', 'جمادى الآخرة', 'رجب', 'شعبان', 'رمضان',
        'شوال', 'ذي القعدة', 'ذي الحجة'],
      arAliases: [['المحرم'], [], ['ربيع أول'], ['ربيع الثاني', 'ربيع ثاني', 'ربيع ثان'],
        ['جمادى الأول', 'جمادي الأولى', 'جمادي الأول', 'جماد الأول', 'جمادى أول'],
        ['جمادى الثانية', 'جمادى الآخر', 'جمادي الآخرة', 'جمادي الثانية', 'جمادى الثاني', 'جماد الآخر', 'جماد الثاني'],
        [], [], [], [], ['ذي القعدة', 'ذو القعده', 'ذي القعده'], ['ذي الحجة', 'ذو الحجه', 'ذي الحجه']],
      en: ['Muharram', 'Safar', "Rabi' al-Awwal", "Rabi' al-Thani", 'Jumada al-Ula', 'Jumada al-Akhirah', 'Rajab',
        "Sha'ban", 'Ramadan', 'Shawwal', "Dhu al-Qi'dah", 'Dhu al-Hijjah'],
      // compared after lower-casing and dropping every character that is not a letter or digit
      enAliases: [['Moharram', 'Muharam'], ['Saffar'],
        ['Rabi al-Awwal', 'Rabi al-Awal', 'Rabi I', 'Rabi 1', 'Rabiul Awwal', 'Rabi ul Awwal', 'Rabi al-Ula'],
        ['Rabi al-Thani', 'Rabi al-Akhir', 'Rabi II', 'Rabi 2', 'Rabiul Thani', 'Rabiul Akhir', 'Rabi ul Thani'],
        ['Jumada al-Awwal', 'Jumada al-Oula', 'Jumada I', 'Jumada 1', 'Jumadal Ula', 'Jumada al-Awal', 'Jamadi al-Awwal'],
        ['Jumada al-Thani', 'Jumada al-Thaniyah', 'Jumada al-Akhira', 'Jumada II', 'Jumada 2', 'Jumadal Akhirah',
          'Jumada al-Akhir', 'Jamadi al-Thani'],
        ['Rajjab'], ['Shaban', 'Shaaban', 'Shabaan'], ['Ramadhan', 'Ramazan'], ['Shawal', 'Shawwaal'],
        ['Dhu al-Qadah', 'Dhul Qadah', 'Dhul Qidah', 'Dhu al-Qaadah', 'Thul Qadah', 'Zul Qadah', 'Dhul Qaadah',
          'Dhu al-Qada', 'Dhu al-Qida'],
        ['Dhul Hijjah', 'Dhu al-Hijja', 'Thul Hijjah', 'Zul Hijjah', 'Dhul Hijja', 'Zil Hajj']]
    },
    era: {
      ar: { gregorian: 'م', hijri: 'هـ', gregorianWords: 'للميلاد', hijriWords: 'للهجرة' },
      en: { gregorian: 'AD', hijri: 'AH' }
    },
    // the day of the month as a definite ordinal in the genitive: في يوم الجمعة الخامس والعشرين من ديسمبر
    arDayOrdinal: [null, 'الأول', 'الثاني', 'الثالث', 'الرابع', 'الخامس', 'السادس', 'السابع', 'الثامن', 'التاسع',
      'العاشر', 'الحادي عشر', 'الثاني عشر', 'الثالث عشر', 'الرابع عشر', 'الخامس عشر', 'السادس عشر', 'السابع عشر',
      'الثامن عشر', 'التاسع عشر', 'العشرين', 'الحادي والعشرين', 'الثاني والعشرين', 'الثالث والعشرين',
      'الرابع والعشرين', 'الخامس والعشرين', 'السادس والعشرين', 'السابع والعشرين', 'الثامن والعشرين',
      'التاسع والعشرين', 'الثلاثين', 'الحادي والثلاثين']
  };

  // Arabic-Indic digits, in order 0 … 9, and the separators that go with them.
  var DIGITS = {
    arab: ['٠', '١', '٢', '٣', '٤', '٥', '٦', '٧', '٨', '٩'],
    persian: ['۰', '۱', '۲', '۳', '۴', '۵', '۶', '۷', '۸', '۹'],
    arabThousands: '٬', arabDecimal: '٫', arabPercent: '٪'
  };

  return {
    AR: AR,
    AR_NOUN: AR_NOUN,
    AR_ADJ: AR_ADJ,
    CURRENCIES: CURRENCIES,
    CURRENCY_ORDER: CURRENCY_ORDER,
    NOUNS: NOUNS,
    NOUN_ORDER: NOUN_ORDER,
    EN: EN,
    CAL: CAL,
    DIGITS: DIGITS
  };
});
