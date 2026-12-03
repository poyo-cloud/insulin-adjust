/**
 * 基本統計量・目標範囲判定・逸脱量 (純粋関数)
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('../config.js'));
  } else {
    root.InsulinApp = root.InsulinApp || {};
    root.InsulinApp.stats = factory(root.InsulinApp.config);
  }
})(typeof self !== 'undefined' ? self : this, function (config) {
  'use strict';

  /** @param {number} x */
  function isNum(x) {
    return typeof x === 'number' && Number.isFinite(x);
  }

  /**
   * @param {number[]} values
   * @returns {number|null}
   */
  function mean(values) {
    const v = values.filter(isNum);
    if (!v.length) return null;
    let s = 0;
    v.forEach(function (x) {
      s += x;
    });
    const m = s / v.length;
    return isNum(m) ? m : null;
  }

  /** @param {number[]} values @returns {number|null} */
  function median(values) {
    const v = values.filter(isNum).slice().sort(function (a, b) {
      return a - b;
    });
    if (!v.length) return null;
    const mid = Math.floor(v.length / 2);
    return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
  }

  /** 標本標準偏差 (n-1)。n<2 は null。 @param {number[]} values */
  function sd(values) {
    const v = values.filter(isNum);
    if (v.length < 2) return null;
    const m = /** @type {number} */ (mean(v));
    let ss = 0;
    v.forEach(function (x) {
      ss += (x - m) * (x - m);
    });
    const r = Math.sqrt(ss / (v.length - 1));
    return isNum(r) ? r : null;
  }

  /**
   * 目標範囲の検証
   * @param {{lower: number|null, upper: number|null}} t
   * @returns {boolean}
   */
  function isValidTarget(t) {
    return !!t && isNum(/** @type {number} */ (t.lower)) && isNum(/** @type {number} */ (t.upper)) && /** @type {number} */ (t.lower) < /** @type {number} */ (t.upper);
  }

  /**
   * 1時点の統計量
   * @param {Array<import('./parse.js').GlucoseCell>} cells
   * @param {{lower:number, upper:number}|null} target  無効な場合 null
   */
  function computeTimepointStats(cells, target) {
    // 評価用の値: 記録 (補食・間食) により除外された値を含めない
    const values = cells.filter(function (c) {
      return c.kind === 'value' && !(/** @type {any} */ (c).excluded);
    }).map(function (c) {
      return /** @type {number} */ (c.value);
    });
    // 低血糖・HI/LO の検出: 除外された値も含める (低血糖を見逃さないため)
    const allValues = cells.filter(function (c) {
      return c.kind === 'value';
    }).map(function (c) {
      return /** @type {number} */ (c.value);
    });
    const excludedCount = cells.filter(function (c) {
      return c.kind !== 'empty' && !!(/** @type {any} */ (c).excluded);
    }).length;
    const n = values.length;
    const hiCount = cells.filter(function (c) {
      return c.kind === 'HI';
    }).length;
    const loCount = cells.filter(function (c) {
      return c.kind === 'LO';
    }).length;
    let inRange = null;
    if (target && n > 0) {
      const k = values.filter(function (v) {
        return v >= target.lower && v <= target.upper;
      }).length;
      inRange = (k / n) * 100;
    }
    return {
      n,
      mean: mean(values),
      median: median(values),
      min: n ? Math.min.apply(null, values) : null, // 判定用 (除外値を含まない)
      // 表示用の最低値: 除外値を含む全数値の最低値 (低血糖を隠さないため)
      minAll: allValues.length ? Math.min.apply(null, allValues) : null,
      minAllExcluded: allValues.length > 0 && (n === 0 || Math.min.apply(null, allValues) < Math.min.apply(null, values)),
      max: n ? Math.max.apply(null, values) : null,
      sd: sd(values),
      inRangePercent: inRange,
      hypoCount: allValues.filter(function (v) {
        return v < config.HYPO_THRESHOLD;
      }).length,
      severeHypoCount: allValues.filter(function (v) {
        return v < config.SEVERE_HYPO_THRESHOLD;
      }).length,
      excludedCount,
      eventHypoCount: 0,
      hiCount,
      loCount
    };
  }

  /**
   * 逸脱量 (仕様書 §7)。G<L: G-L, L<=G<=H: 0, G>H: G-H
   * @param {number|null} g @param {{lower:number, upper:number}|null} target
   * @returns {number|null}
   */
  function deviation(g, target) {
    if (g === null || !isNum(g) || !target) return null;
    if (g < target.lower) return g - target.lower;
    if (g > target.upper) return g - target.upper;
    return 0;
  }

  /** 小数第1位に丸める (表示用) @param {number|null} x */
  function round1(x) {
    if (x === null || !isNum(x)) return null;
    const r = Math.round(x * 10) / 10;
    return Object.is(r, -0) ? 0 : r;
  }

  return Object.freeze({ isNum, mean, median, sd, isValidTarget, computeTimepointStats, deviation, round1 });
});
