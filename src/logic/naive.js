/**
 * インスリン未投与患者モジュール (純粋関数) 仕様書 §12
 * 維持量調整とは別に処理し、具体的な開始量は自動決定しない (参考範囲の表示のみ)。
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('../config.js'), require('./engine.js'));
  } else {
    root.InsulinApp = root.InsulinApp || {};
    root.InsulinApp.naive = factory(root.InsulinApp.config, root.InsulinApp.engine);
  }
})(typeof self !== 'undefined' ? self : this, function (config, engine) {
  'use strict';

  const fmt = engine.fmt;

  /**
   * @param {any} ctx
   * @param {{status:string, value:number|null}} weight
   * @returns {{type:'T1'|'T2', classification:{code:string,label:string}|null, basalIntroRational:boolean, showWeight:boolean, weightRange:{min:number,max:number,weight:number}|null, awiqliReference:string|null, messages:string[]}}
   */
  function evaluateNaive(ctx, weight) {
    if (ctx.type === 'T1') {
      return {
        type: 'T1',
        classification: null,
        basalIntroRational: false,
        showWeight: false,
        weightRange: null,
        awiqliReference: null,
        messages: [
          'インスリン未投与の T1DM です。基礎インスリンが投与されていません。速やかに医師による評価を行ってください。',
          'インスリン未投与の T1DM に対して、自動的な開始投与量は提案しません。'
        ]
      };
    }
    const messages = [];
    const t0 = ctx.targets[0];
    const s0 = ctx.tpStats[0];
    /** @type {{code:string,label:string}} */
    let cls;
    if (!t0 || s0.n === 0) {
      cls = { code: 'unclassifiable', label: '分類不能' };
      messages.push('朝食前の有効なデータまたは目標範囲がないため、高血糖パターンを分類できません。');
    } else {
      const fastingHigh = /** @type {number} */ (s0.mean) > t0.upper;
      let evaluable = 0;
      let highOthers = 0;
      const highLabels = [];
      for (let t = 1; t < 4; t++) {
        const tg = ctx.targets[t];
        const s = ctx.tpStats[t];
        if (!tg || s.n === 0) continue;
        evaluable++;
        if (/** @type {number} */ (s.mean) > tg.upper) {
          highOthers++;
          highLabels.push(config.TIMEPOINTS[t].label);
        }
      }
      if (fastingHigh && evaluable >= 2 && highOthers >= 2) {
        cls = { code: 'overall', label: '全体的な高血糖' };
        messages.push('朝食前平均(' + fmt(s0.mean) + ' mg/dL)が目標上限を超え、' + highLabels.join('・') + 'の平均も目標上限を超えています。');
      } else if (fastingHigh) {
        cls = { code: 'fasting', label: '早朝高血糖' };
        messages.push('朝食前平均(' + fmt(s0.mean) + ' mg/dL)が目標上限(' + t0.upper + ')を超えています。');
      } else if (highOthers >= 1) {
        cls = { code: 'postprandial', label: '食後に限局した高血糖' };
        messages.push('朝食前平均は目標上限以下ですが、' + highLabels.join('・') + 'の平均が目標上限を超えています。');
      } else {
        cls = { code: 'none', label: '明らかな高血糖パターンなし' };
        messages.push('各時点の平均血糖は目標上限以下です。');
      }
    }
    const rational = cls.code === 'fasting' || cls.code === 'overall';
    /** @type {{min:number,max:number,weight:number}|null} */
    let range = null;
    let awiqliRef = null;
    if (rational) {
      messages.push('Basal 導入が合理的な可能性のあるパターンです。導入の判断と開始量は医師が個別に決定してください。');
      awiqliRef = 'アウィクリの導入: ' + config.AWIQLI.START_DOSE_REFERENCE_TEXT + '(参考情報)。';
      if (ctx.globalBlocks.length) {
        messages.push('ただし、以下の理由により開始量の参考範囲は表示しません: ' + ctx.globalBlocks.join(' '));
      } else if (weight.status === 'ok' && weight.value !== null) {
        const w = weight.value;
        range = {
          weight: w,
          min: Math.round(w * config.NAIVE_BASAL_START_PER_KG.min * 10) / 10,
          max: Math.round(w * config.NAIVE_BASAL_START_PER_KG.max * 10) / 10
        };
        messages.push('Basal 開始量の一般的な参考範囲: ' + config.NAIVE_BASAL_START_PER_KG.min + '〜' + config.NAIVE_BASAL_START_PER_KG.max + ' U/kg/日 → 体重 ' + w + ' kg で ' + range.min + '〜' + range.max + ' U/日(参考範囲であり、推奨量ではありません)。');
      } else if (weight.status === 'invalid') {
        messages.push('体重の入力が不正なため、開始量の参考範囲は表示しません。');
      } else {
        messages.push('体重が未入力のため、具体的な開始量の参考範囲は表示しません。');
      }
    }
    messages.push('インスリン未投与のため、具体的な開始量は自動決定しません。');
    return {
      type: 'T2',
      classification: cls,
      basalIntroRational: rational,
      showWeight: rational,
      weightRange: range,
      awiqliReference: awiqliRef,
      messages
    };
  }

  return Object.freeze({ evaluateNaive });
});
