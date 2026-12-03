/**
 * 血糖パターン解析: 時間帯別の血糖変動 (純粋関数) 仕様書 §10
 *
 * 朝食後変動 = 昼食前 − 朝食前 (同日)
 * 昼食後変動 = 夕食前 − 昼食前 (同日)
 * 夕食後変動 = 眠前 − 夕食前 (同日)
 * 夜間変動   = 翌朝食前 − 前日眠前 (連続した2日。両日とも評価期間内)
 * 欠測・HI・LO・記録 (補食・間食) により除外された値を含むペアは計算しない。
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./stats.js'), require('./days.js'));
  } else {
    root.InsulinApp = root.InsulinApp || {};
    root.InsulinApp.pattern = factory(root.InsulinApp.stats, root.InsulinApp.days);
  }
})(typeof self !== 'undefined' ? self : this, function (stats, daysMod) {
  'use strict';

  /** 区間定義 (fromTp/toTp は TIMEPOINTS のインデックス) */
  const INTERVALS = Object.freeze([
    { key: 'postBreakfast', label: '朝食後変動(昼食前−朝食前)', fromTp: 0, toTp: 1, overnight: false },
    { key: 'postLunch', label: '昼食後変動(夕食前−昼食前)', fromTp: 1, toTp: 2, overnight: false },
    { key: 'postDinner', label: '夕食後変動(眠前−夕食前)', fromTp: 2, toTp: 3, overnight: false },
    { key: 'overnight', label: '夜間変動(翌朝食前−前日眠前)', fromTp: 3, toTp: 0, overnight: true }
  ]);

  /** 評価に使える値か (数値かつ除外されていない) @param {any} c */
  function usable(c) {
    return c.kind === 'value' && !c.excluded;
  }

  /**
   * @param {import('./days.js').Day[]} evalDays  評価期間の日 (時系列順)
   * @param {'full'|'none'|'partial'} dateMode
   */
  function computeDeltas(evalDays, dateMode) {
    return INTERVALS.map(function (iv) {
      /** @type {Array<{from:number, to:number, delta:number, label:string}>} */
      const pairs = [];
      if (!iv.overnight) {
        evalDays.forEach(function (d) {
          const a = d.cells[iv.fromTp];
          const b = d.cells[iv.toTp];
          if (usable(a) && usable(b)) {
            pairs.push({ from: /** @type {number} */ (a.value), to: /** @type {number} */ (b.value), delta: /** @type {number} */ (b.value) - /** @type {number} */ (a.value), label: d.label });
          }
        });
      } else {
        for (let i = 0; i + 1 < evalDays.length; i++) {
          const d1 = evalDays[i];
          const d2 = evalDays[i + 1];
          if (!daysMod.isConsecutive(d1, d2, dateMode)) continue;
          const a = d1.cells[3];
          const b = d2.cells[0];
          if (usable(a) && usable(b)) {
            pairs.push({ from: /** @type {number} */ (a.value), to: /** @type {number} */ (b.value), delta: /** @type {number} */ (b.value) - /** @type {number} */ (a.value), label: d1.label + '→' + d2.label });
          }
        }
      }
      const deltas = pairs.map(function (p) {
        return p.delta;
      });
      return {
        key: iv.key,
        label: iv.label,
        fromTp: iv.fromTp,
        toTp: iv.toTp,
        overnight: iv.overnight,
        pairs,
        n: pairs.length,
        mean: stats.mean(deltas),
        meanFrom: stats.mean(pairs.map(function (p) { return p.from; })),
        meanTo: stats.mean(pairs.map(function (p) { return p.to; }))
      };
    });
  }

  return Object.freeze({ INTERVALS, computeDeltas });
});
