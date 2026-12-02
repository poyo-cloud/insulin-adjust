/**
 * 安全性チェック (純粋関数) 仕様書 §13
 * 低血糖・著明な高血糖・HI/LO・不正入力・異常に大きい投与量を、評価期間外も含む全入力データで確認する。
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('../config.js'));
  } else {
    root.InsulinApp = root.InsulinApp || {};
    root.InsulinApp.safety = factory(root.InsulinApp.config);
  }
})(typeof self !== 'undefined' ? self : this, function (config) {
  'use strict';

  /**
   * @typedef {Object} Warning
   * @property {'danger'|'warning'|'caution'|'info'} level
   * @property {string} code
   * @property {string} message
   */

  /**
   * 全データの安全性サマリー
   * @param {import('./days.js').Day[]} days 全入力日
   */
  function scanGlucose(days) {
    /** @type {Array<{label:string, tp:number, value:number|null, kind:string}>} */
    const hypo = [];
    const severeHypo = [];
    const lo = [];
    const hi = [];
    const severeHyper = [];
    const ketone = [];
    const confirm = [];
    days.forEach(function (d) {
      d.cells.forEach(function (c, t) {
        const where = { label: d.label, tp: t, value: c.kind === 'value' ? /** @type {number} */ (c.value) : null, kind: c.kind };
        if (c.kind === 'LO') lo.push(where);
        if (c.kind === 'HI') hi.push(where);
        if (c.kind !== 'value') return;
        const v = /** @type {number} */ (c.value);
        if (v < config.HYPO_THRESHOLD) hypo.push(where);
        if (v < config.SEVERE_HYPO_THRESHOLD) severeHypo.push(where);
        if (v >= config.SEVERE_HYPER_THRESHOLD) severeHyper.push(where);
        if (v >= config.T1_KETONE_THRESHOLD) ketone.push(where);
        if (c.confirm) confirm.push(where);
      });
    });
    return { hypo, severeHypo, lo, hi, severeHyper, ketone, confirm };
  }

  /** @param {{label:string, tp:number, value:number|null, kind:string}} w */
  function describe(w) {
    const tp = config.TIMEPOINTS[w.tp].label;
    return w.label + ' ' + tp + ' ' + (w.value !== null ? w.value : w.kind);
  }

  /**
   * 血糖に関する警告文を作成する (定型文)
   * @param {ReturnType<typeof scanGlucose>} scan
   * @param {'T1'|'T2'} type
   * @returns {Warning[]}
   */
  function glucoseWarnings(scan, type) {
    /** @type {Warning[]} */
    const w = [];
    if (scan.severeHypo.length || scan.lo.length) {
      w.push({
        level: 'danger',
        code: 'severeHypo',
        message:
          '54 mg/dL 未満の臨床的に重要な低血糖' + (scan.lo.length ? '(LO を含む)' : '') + 'があります: ' +
          scan.severeHypo.concat(scan.lo).map(describe).join('、') + '。原因評価と個別評価を優先してください。'
      });
    }
    const mild = scan.hypo.filter(function (x) {
      return /** @type {number} */ (x.value) >= config.SEVERE_HYPO_THRESHOLD;
    });
    if (mild.length) {
      w.push({ level: 'warning', code: 'hypo', message: '70 mg/dL 未満の低血糖があります: ' + mild.map(describe).join('、') + '。' });
    }
    if (scan.hypo.length || scan.lo.length) {
      w.push({ level: 'warning', code: 'hypoBlocksIncrease', message: '入力データ(評価期間外を含む)に低血糖があるため、通常の数値による増量提案を保留します。低血糖は平均値で相殺しません。' });
    }
    if (scan.lo.length) {
      w.push({ level: 'warning', code: 'lo', message: 'LO があります。数値に置き換えずに扱います。測定値の再確認と個別評価を行ってください。' });
    }
    if (scan.hi.length) {
      w.push({ level: 'warning', code: 'hi', message: 'HI があります: ' + scan.hi.map(describe).join('、') + '。数値に置き換えずに扱い、通常の数値による増量提案を保留します。測定値の再確認と個別評価を行ってください。' });
    }
    if (scan.severeHyper.length || scan.hi.length) {
      w.push({
        level: 'danger',
        code: 'severeHyper',
        message:
          '300 mg/dL 以上の著明な高血糖' + (scan.hi.length ? '(HI を含む)' : '') + 'があります。DKA・HHS の可能性、インスリン投与忘れ、急性疾患の有無を確認してください。' +
          (scan.severeHyper.length ? '(' + scan.severeHyper.map(describe).join('、') + ')' : '')
      });
    }
    if (type === 'T1' && (scan.ketone.length || scan.hi.length)) {
      w.push({ level: 'danger', code: 't1Ketone', message: 'T1DM で 250 mg/dL 以上の高血糖があります。必要に応じてケトン体評価を行ってください。' });
    }
    if (scan.confirm.length) {
      w.push({ level: 'caution', code: 'confirmValue', message: config.GLUCOSE_CONFIRM_ABOVE + ' mg/dL を超える値があります。入力ミスでないか確認してください: ' + scan.confirm.map(describe).join('、') + '。' });
    }
    return w;
  }

  return Object.freeze({ scanGlucose, glucoseWarnings, describe });
});
