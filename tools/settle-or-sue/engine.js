/*
 * Settle or sue — calculation engine.
 *
 * Pure functions, no DOM. Models a court case as a decision tree
 * (first instance -> appeal -> cassation -> collection), discounts every cash
 * flow to today, and reports each side's walk-away value and the zone of
 * agreement between them.
 *
 * UMD: module.exports under Node, self.SettleEngine in a browser.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.SettleEngine = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var CURRENCIES = ['BHD', 'SAR', 'AED', 'KWD', 'OMR', 'QAR', 'USD', 'EUR', 'GBP'];
  var SIDES = ['claimant', 'defendant'];

  // ---------------------------------------------------------------------------
  // Defaults and presets
  // ---------------------------------------------------------------------------

  var DEFAULT_INPUT = {
    currency: 'BHD',
    side: 'claimant',
    claim: 120000,
    awardPct: 85,
    interestPct: 0,
    interestToPayment: true,
    shiftPct: 10,
    first: { pWin: 60, months: 14, costC: 6000, costD: 6000 },
    appeal: { enabled: true, pC: 70, pD: 80, pReverseC: 25, pReverseD: 25, months: 10, costC: 3500, costD: 3500 },
    cassation: { enabled: true, pC: 40, pD: 50, pReverseC: 15, pReverseD: 15, months: 12, costC: 3000, costD: 3000 },
    collect: { ratePct: 75, months: 9, costPct: 5, fixed: 500 },
    discountPct: 6,
    offer: 55000
  };

  var PRESET_INPUTS = [
    { id: 'balanced', input: DEFAULT_INPUT },
    {
      id: 'debt',
      input: {
        currency: 'BHD',
        side: 'claimant',
        claim: 18500,
        awardPct: 100,
        interestPct: 0,
        interestToPayment: true,
        shiftPct: 10,
        first: { pWin: 90, months: 8, costC: 900, costD: 600 },
        appeal: { enabled: true, pC: 60, pD: 30, pReverseC: 10, pReverseD: 10, months: 8, costC: 600, costD: 500 },
        cassation: { enabled: false, pC: 40, pD: 50, pReverseC: 15, pReverseD: 15, months: 12, costC: 3000, costD: 3000 },
        collect: { ratePct: 40, months: 18, costPct: 10, fixed: 150 },
        discountPct: 6,
        offer: 7000
      }
    },
    {
      id: 'defence',
      input: {
        currency: 'BHD',
        side: 'defendant',
        claim: 250000,
        awardPct: 60,
        interestPct: 0,
        interestToPayment: true,
        shiftPct: 10,
        first: { pWin: 45, months: 16, costC: 12000, costD: 15000 },
        appeal: { enabled: true, pC: 75, pD: 85, pReverseC: 30, pReverseD: 30, months: 12, costC: 6000, costD: 7000 },
        cassation: { enabled: true, pC: 50, pD: 60, pReverseC: 15, pReverseD: 15, months: 14, costC: 5000, costD: 6000 },
        collect: { ratePct: 95, months: 4, costPct: 2, fixed: 0 },
        discountPct: 6,
        offer: 60000
      }
    }
  ];

  function clone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function defaults() {
    return clone(DEFAULT_INPUT);
  }

  function presets() {
    return PRESET_INPUTS.map(function (p) {
      return { id: p.id, input: clone(p.input) };
    });
  }

  // ---------------------------------------------------------------------------
  // Validation
  // ---------------------------------------------------------------------------

  // Every field of the input, with the kind of value it holds.
  //   pct      number clamped to [0, 100]
  //   money    number clamped to [0, MAX_MONEY]
  //   months   number clamped to [0, MAX_MONTHS]
  //   bool     true / false
  //   currency one of CURRENCIES
  //   side     'claimant' | 'defendant'
  //   offer    null, or a number clamped to [0, MAX_MONEY]
  var MAX_MONEY = 1e12;
  var MAX_MONTHS = 600;
  var FIELDS = [
    ['currency', 'currency'],
    ['side', 'side'],
    ['claim', 'money'],
    ['awardPct', 'pct'],
    ['interestPct', 'pct'],
    ['interestToPayment', 'bool'],
    ['shiftPct', 'pct'],
    ['first.pWin', 'pct'],
    ['first.months', 'months'],
    ['first.costC', 'money'],
    ['first.costD', 'money'],
    ['appeal.enabled', 'bool'],
    ['appeal.pC', 'pct'],
    ['appeal.pD', 'pct'],
    ['appeal.pReverseC', 'pct'],
    ['appeal.pReverseD', 'pct'],
    ['appeal.months', 'months'],
    ['appeal.costC', 'money'],
    ['appeal.costD', 'money'],
    ['cassation.enabled', 'bool'],
    ['cassation.pC', 'pct'],
    ['cassation.pD', 'pct'],
    ['cassation.pReverseC', 'pct'],
    ['cassation.pReverseD', 'pct'],
    ['cassation.months', 'months'],
    ['cassation.costC', 'money'],
    ['cassation.costD', 'money'],
    ['collect.ratePct', 'pct'],
    ['collect.months', 'months'],
    ['collect.costPct', 'pct'],
    ['collect.fixed', 'money'],
    ['discountPct', 'pct'],
    ['offer', 'offer']
  ];
  var LIMITS = { pct: 100, money: MAX_MONEY, months: MAX_MONTHS };

  // Version-1 inputs had one reversal chance per review stage; it fills either new field that is
  // absent. A missing interestToPayment (also absent from version-1 inputs) takes its default.
  var LEGACY = { 'appeal.pReverseC': 'appeal.pReverse', 'appeal.pReverseD': 'appeal.pReverse',
    'cassation.pReverseC': 'cassation.pReverse', 'cassation.pReverseD': 'cassation.pReverse' };
  var QUIET_WHEN_MISSING = { interestToPayment: true, offer: true };

  // Reading a field of an untrusted object: MISSING when it is not there, UNREADABLE when reading
  // it throws (a hostile getter or proxy). Neither ever escapes validate().
  var MISSING = {};
  var UNREADABLE = {};
  function readRaw(obj, path) {
    var parts = path.split('.');
    var cur = obj;
    for (var i = 0; i < parts.length; i++) {
      if (cur === null || typeof cur !== 'object') return MISSING;
      try {
        cur = cur[parts[i]];
      } catch (e) {
        return UNREADABLE;
      }
    }
    return cur === undefined ? MISSING : cur;
  }

  function getPath(obj, path) {
    var v = readRaw(obj, path);
    return v === MISSING || v === UNREADABLE ? undefined : v;
  }

  function setPath(obj, path, value) {
    var parts = path.split('.');
    var cur = obj;
    for (var i = 0; i < parts.length - 1; i++) cur = cur[parts[i]];
    cur[parts[parts.length - 1]] = value;
  }

  function isNumber(v) {
    return typeof v === 'number' && isFinite(v);
  }

  function validate(input) {
    var out = defaults();
    var errors = [];
    var src = input !== null && typeof input === 'object' ? input : {};

    FIELDS.forEach(function (field) {
      var path = field[0];
      var kind = field[1];
      var fallback = getPath(DEFAULT_INPUT, path);
      var raw = readRaw(src, path);
      var value = fallback;
      var code = null;

      if (raw === MISSING && LEGACY[path]) {
        var legacy = readRaw(src, LEGACY[path]);
        if (isNumber(legacy)) raw = legacy;
      }

      if (raw === MISSING && QUIET_WHEN_MISSING[path]) {
        value = kind === 'offer' ? null : fallback;
      } else if (kind === 'bool') {
        if (typeof raw === 'boolean') value = raw;
        else code = 'defaulted';
      } else if (kind === 'currency') {
        if (typeof raw === 'string' && CURRENCIES.indexOf(raw) !== -1) value = raw;
        else code = 'defaulted';
      } else if (kind === 'side') {
        if (SIDES.indexOf(raw) !== -1) value = raw;
        else code = 'defaulted';
      } else if (kind === 'offer' && raw === null) {
        value = null;
      } else if (!isNumber(raw)) {
        // An offer that is neither a number nor null means no offer, never the sample offer.
        if (kind === 'offer') value = null;
        code = 'defaulted';
      } else {
        var max = kind === 'offer' ? MAX_MONEY : LIMITS[kind];
        value = Math.min(max, Math.max(0, raw));
        if (value !== raw) code = 'clamped';
      }

      setPath(out, path, value);
      if (code) errors.push({ field: path, code: code });
    });

    return { input: out, errors: errors };
  }

  // ---------------------------------------------------------------------------
  // The tree
  // ---------------------------------------------------------------------------

  function otherSide(side) {
    return side === 'claimant' ? 'defendant' : 'claimant';
  }

  // A node is a partly built path: its steps, probability, running time t,
  // current winner and the stage costs incurred so far ({t, c, d}).
  function extendNode(node, step, prob, winner, stageCost, months) {
    return {
      steps: node.steps.concat([step]),
      prob: node.prob * prob,
      t: node.t + (months || 0),
      winner: winner,
      stages: stageCost ? node.stages.concat([stageCost]) : node.stages.slice()
    };
  }

  // Branch a node on a review stage (appeal 'A' or cassation 'C'):
  // no review (x0), review upheld (xU), review reversed (xR). The side that lost below is the one
  // that challenges, with its own chance of seeking review and its own chance of a reversal.
  function branchReview(node, stage, letter, next) {
    var loser = otherSide(node.winner);
    var pSeek = (loser === 'defendant' ? stage.pD : stage.pC) / 100;
    var pReverse = (loser === 'defendant' ? stage.pReverseD : stage.pReverseC) / 100;
    var cost = { t: node.t, c: stage.costC, d: stage.costD };

    next(extendNode(node, letter + '0', 1 - pSeek, node.winner, null, 0), false);
    next(extendNode(node, letter + 'U', pSeek * (1 - pReverse), node.winner, cost, stage.months), true);
    next(extendNode(node, letter + 'R', pSeek * pReverse, loser, cost, stage.months), true);
  }

  function enumeratePaths(x) {
    var out = [];
    var pWin = x.first.pWin / 100;
    var firstCost = { t: 0, c: x.first.costC, d: x.first.costD };
    var firsts = [
      { step: 'W1', prob: pWin, winner: 'claimant' },
      { step: 'L1', prob: 1 - pWin, winner: 'defendant' }
    ];

    firsts.forEach(function (f) {
      var node = {
        steps: [f.step],
        prob: f.prob,
        t: x.first.months,
        winner: f.winner,
        stages: [firstCost]
      };
      if (!x.appeal.enabled) {
        out.push(node);
        return;
      }
      branchReview(node, x.appeal, 'A', function (afterAppeal, appealed) {
        if (!appealed || !x.cassation.enabled) {
          out.push(afterAppeal);
          return;
        }
        branchReview(afterAppeal, x.cassation, 'C', function (afterCassation) {
          out.push(afterCassation);
        });
      });
    });

    return out;
  }

  // ---------------------------------------------------------------------------
  // Cash flows
  // ---------------------------------------------------------------------------

  function valuePath(node, x, award, discount) {
    var T = node.t;
    var flowsC = [];
    var flowsD = [];
    var litC = 0;
    var litD = 0;

    node.stages.forEach(function (s) {
      litC += s.c;
      litD += s.d;
      flowsC.push({ t: s.t, amount: -s.c });
      flowsD.push({ t: s.t, amount: -s.d });
    });

    var collectionCost = 0;

    if (node.winner === 'claimant') {
      // Simple interest from today (t = 0) to final judgment, or to payment when interestToPayment.
      var interestMonths = x.interestToPayment ? T + x.collect.months : T;
      var interest = award * (x.interestPct / 100) * (interestMonths / 12);
      var shifted = (x.shiftPct / 100) * litC;
      var judgment = award + interest + shifted;
      var recovered = judgment * (x.collect.ratePct / 100);
      var tRecovered = T + x.collect.months;
      var pctCost = (x.collect.costPct / 100) * recovered;

      flowsC.push({ t: tRecovered, amount: recovered });
      flowsC.push({ t: tRecovered, amount: -pctCost });
      flowsC.push({ t: T, amount: -x.collect.fixed });
      flowsD.push({ t: tRecovered, amount: -recovered });
      collectionCost = pctCost + x.collect.fixed;
    } else {
      var shiftedD = (x.shiftPct / 100) * litD;
      flowsC.push({ t: T, amount: -shiftedD });
      flowsD.push({ t: T, amount: shiftedD });
    }

    function totals(flows) {
      var nominal = 0;
      var npv = 0;
      flows.forEach(function (f) {
        nominal += f.amount;
        npv += f.amount * discount(f.t);
      });
      return { nominal: nominal, npv: npv };
    }

    return {
      path: {
        steps: node.steps,
        prob: node.prob,
        months: T,
        winner: node.winner,
        claimant: totals(flowsC),
        defendant: totals(flowsD)
      },
      costsC: litC + collectionCost,
      costsD: litD
    };
  }

  // ---------------------------------------------------------------------------
  // compute
  // ---------------------------------------------------------------------------

  function summarise(valued, side, costKey) {
    var expNominal = 0;
    var expNPV = 0;
    var expCosts = 0;
    valued.forEach(function (v) {
      var p = v.path.prob;
      expNominal += p * v.path[side].nominal;
      expNPV += p * v.path[side].npv;
      expCosts += p * v[costKey];
    });
    var variance = 0;
    valued.forEach(function (v) {
      var dev = v.path[side].npv - expNPV;
      variance += v.path.prob * dev * dev;
    });
    return {
      expNominal: expNominal,
      expNPV: expNPV,
      expCosts: expCosts,
      sd: Math.sqrt(Math.max(0, variance))
    };
  }

  function compute(input) {
    var checked = validate(input);
    var x = checked.input;
    var award = x.claim * (x.awardPct / 100);
    var rate = x.discountPct / 100;
    var discount = function (t) {
      return Math.pow(1 + rate, -t / 12);
    };

    var valued = enumeratePaths(x).map(function (node) {
      return valuePath(node, x, award, discount);
    });
    var paths = valued.map(function (v) {
      return v.path;
    });

    var pWin = 0;
    var expMonths = 0;
    paths.forEach(function (p) {
      if (p.winner === 'claimant') pWin += p.prob;
      expMonths += p.prob * p.months;
    });

    var claimant = summarise(valued, 'claimant', 'costsC');
    var defendant = summarise(valued, 'defendant', 'costsD');
    var floor = claimant.expNPV;
    var ceiling = -defendant.expNPV;
    var low = Math.max(0, floor);
    var high = ceiling;

    // Risk figures: sums of path probabilities, kept inside [0, 1] against rounding.
    claimant.pNegative = chanceOf(paths, function (p) {
      return p.claimant.npv < 0;
    });
    var offer = null;
    if (x.offer !== null) {
      offer = {
        amount: x.offer,
        forClaimant: x.offer - floor,
        forDefendant: ceiling - x.offer,
        pCourtWorseForClaimant: chanceOf(paths, function (p) {
          return p.claimant.npv < x.offer;
        }),
        pCourtWorseForDefendant: chanceOf(paths, function (p) {
          return -p.defendant.npv > x.offer;
        })
      };
    }

    return noNegativeZero({
      paths: paths,
      pWin: pWin,
      expMonths: expMonths,
      claimant: claimant,
      defendant: defendant,
      floor: floor,
      ceiling: ceiling,
      zone: { exists: low <= high, low: low, high: high, mid: (low + high) / 2 },
      offer: offer,
      errors: checked.errors
    });
  }

  function chanceOf(paths, test) {
    var sum = 0;
    paths.forEach(function (p) {
      if (test(p)) sum += p.prob;
    });
    return Math.min(1, Math.max(0, sum));
  }

  // Every number in a result is written as +0, never -0 (a -0 shows as "-BHD 0" on a page).
  function noNegativeZero(value) {
    if (typeof value === 'number') return value === 0 ? 0 : value;
    if (Array.isArray(value)) {
      for (var i = 0; i < value.length; i++) value[i] = noNegativeZero(value[i]);
    } else if (value !== null && typeof value === 'object') {
      for (var k in value) if (Object.prototype.hasOwnProperty.call(value, k)) value[k] = noNegativeZero(value[k]);
    }
    return value;
  }

  // ---------------------------------------------------------------------------
  // sensitivity
  // ---------------------------------------------------------------------------

  // [key, how it varies]. A number = that many points either way, clamped to [0, 100];
  // 'scale' = x0.75 and x1.25, clamped to the field's cap. 'ownCost' is the side's own
  // first.costC/costD. The claim is not varied: it is a known figure, not a judgment call.
  var SENSITIVITY_KEYS = [
    ['first.pWin', 10],
    ['appeal.pC', 10],
    ['appeal.pD', 10],
    ['appeal.pReverseC', 10],
    ['appeal.pReverseD', 10],
    ['cassation.pC', 10],
    ['cassation.pD', 10],
    ['cassation.pReverseC', 10],
    ['cassation.pReverseD', 10],
    ['awardPct', 10],
    ['collect.ratePct', 10],
    ['interestPct', 3],
    ['shiftPct', 10],
    ['collect.costPct', 10],
    ['discountPct', 3],
    ['first.months', 'scale'],
    ['appeal.months', 'scale'],
    ['cassation.months', 'scale'],
    ['collect.months', 'scale'],
    ['ownCost', 'scale']
  ];

  function sensitivity(input, side) {
    var base = validate(input).input;
    var who = side === 'defendant' ? 'defendant' : 'claimant';
    var rows = [];

    SENSITIVITY_KEYS.forEach(function (entry) {
      var key = entry[0] === 'ownCost' ? (who === 'claimant' ? 'first.costC' : 'first.costD') : entry[0];
      var how = entry[1];
      var stage = key.split('.')[0];

      if ((stage === 'appeal' || stage === 'cassation') && !base[stage].enabled) return;
      if (stage === 'cassation' && !base.appeal.enabled) return;
      var value = getPath(base, key);
      if (key === 'interestPct' && value === 0) return;

      var lowValue;
      var highValue;
      if (typeof how === 'number') {
        lowValue = Math.max(0, Math.min(100, value - how));
        highValue = Math.max(0, Math.min(100, value + how));
      } else {
        var cap = /months$/.test(key) ? MAX_MONTHS : MAX_MONEY;
        lowValue = Math.min(cap, value * 0.75);
        highValue = Math.min(cap, value * 1.25);
      }
      if (lowValue === highValue) return;

      var lowInput = clone(base);
      var highInput = clone(base);
      setPath(lowInput, key, lowValue);
      setPath(highInput, key, highValue);
      var lowNPV = compute(lowInput)[who].expNPV;
      var highNPV = compute(highInput)[who].expNPV;

      rows.push({
        key: key,
        lowValue: lowValue,
        highValue: highValue,
        lowNPV: lowNPV,
        highNPV: highNPV,
        swing: Math.abs(highNPV - lowNPV)
      });
    });

    rows.sort(function (a, b) {
      return b.swing - a.swing;
    });
    return noNegativeZero(rows);
  }

  return {
    compute: compute,
    sensitivity: sensitivity,
    defaults: defaults,
    presets: presets,
    validate: validate,
    CURRENCIES: CURRENCIES.slice(),
    LIMITS: { money: MAX_MONEY, months: MAX_MONTHS }
  };
});
