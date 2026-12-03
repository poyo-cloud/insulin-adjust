/**
 * 結果のプレーンテキスト出力 (コピー用、純粋関数)
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('../config.js'), require('./engine.js'));
  } else {
    root.InsulinApp = root.InsulinApp || {};
    root.InsulinApp.report = factory(root.InsulinApp.config, root.InsulinApp.engine);
  }
})(typeof self !== 'undefined' ? self : this, function (config, engine) {
  'use strict';

  const fmt = engine.fmt;
  const fmtSigned = engine.fmtSigned;

  /**
   * 推奨量の表示文字列 (保留・未投与・評価不能は数値を出さない)
   * @param {any} r
   */
  function proposedText(r) {
    if (r.status === 'hold' || r.status === 'notEvaluable' || r.status === 'notUsed') return '—';
    return fmt(r.proposed) + ' ' + r.unit + (r.reference ? '(参考)' : '');
  }
  /** @param {any} r */
  function changeText(r) {
    if (r.change === null || r.change === undefined) return '—';
    return fmtSigned(r.change) + ' ' + r.unit;
  }
  /** @param {any} r */
  function currentText(r) {
    if (r.current === null || r.current === undefined) return '—';
    return fmt(r.current) + ' ' + r.unit;
  }

  /**
   * 表示用の最低値 (除外値を含む)。除外値由来なら「(除外値)」を付ける。
   * @param {any} st computeTimepointStats の結果
   */
  function minText(st) {
    if (st.minAll === null || st.minAll === undefined) return '—';
    return fmt(st.minAll) + (st.minAllExcluded ? '(除外値)' : '');
  }

  /**
   * @param {any} result analyze() の戻り値
   * @returns {string}
   */
  function toPlainText(result) {
    const L = [];
    L.push('【インスリン調整支援】アルゴリズム ' + result.algorithmVersion + '(仕様書 ' + result.specVersion + ')');
    L.push('※臨床的妥当性が検証済みの医療機器ではありません。医師の判断を補助する参考情報です。');
    L.push('糖尿病型: ' + (result.meta.type === 'T1' ? 'T1DM' : 'T2DM') + ' / 評価期間: ' + result.meta.evalPeriodLabel + '(データ ' + result.meta.dataDays + ' 日分)' + (result.meta.referenceOnly ? ' ※参考評価' : ''));
    if (result.errors.length) {
      L.push('');
      L.push('■ 計算不能');
      result.errors.forEach(function (e) {
        L.push('・' + e.message);
      });
    }
    if (result.warnings.length) {
      L.push('');
      L.push('■ 警告・注意');
      result.warnings.forEach(function (w) {
        const tag = w.level === 'danger' ? '[重要]' : w.level === 'warning' ? '[警告]' : '[注意]';
        L.push('・' + tag + ' ' + w.message);
      });
    }
    if (result.events && result.events.length) {
      L.push('');
      L.push('■ 記録(前夜の低血糖・間食)');
      result.events.forEach(function (e) {
        const items = [];
        if (e.nocturnalHypo) items.push(config.EVENTS.NOCTURNAL_HYPO_LABEL);
        const sn = config.EVENTS.SNACK_KEYS.filter(function (k) { return e.snack[k]; }).map(function (k) { return config.EVENTS.SNACK_LABELS[k]; });
        if (sn.length) items.push('間食: ' + sn.join('・'));
        L.push('・' + e.label + ': ' + items.join(' / '));
      });
    }
    if (result.exclusions && result.exclusions.length) {
      L.push('');
      L.push('■ 評価から除外した測定値(低血糖・HI/LO の確認には含む)');
      result.exclusions.forEach(function (x) {
        L.push('・' + x.label + ' ' + config.TIMEPOINTS[x.tp].label + ' ' + (x.kind === 'value' ? x.value + ' mg/dL' : x.kind) + ': ' + x.reasons.join('、'));
      });
    }
    L.push('');
    L.push('■ 血糖評価(' + result.meta.evalPeriodLabel + ')');
    result.timepoints.forEach(function (t) {
      L.push(
        '・' + t.label + ': 平均 ' + fmt(t.stats.mean) + ' / 最低 ' + minText(t.stats) + ' mg/dL(n=' + t.stats.n + ')' +
          ' 目標 ' + (t.target ? t.target.lower + '〜' + t.target.upper : '不正') + ' → ' + t.judgment.label +
          (t.stats.excludedCount ? '(除外 ' + t.stats.excludedCount + '件)' : '')
      );
    });
    L.push('');
    L.push('■ 推奨インスリン投与量(それぞれ独立した調整候補。すべてを同時に適用することを前提としません)');
    result.recommendations.forEach(function (r) {
      L.push('・' + r.label + ': 現在 ' + currentText(r) + ' / 推奨 ' + proposedText(r) + ' / 増減 ' + changeText(r) + ' / 判定 ' + r.statusLabel);
      r.reasons.forEach(function (x) {
        L.push('    - ' + x);
      });
    });
    if (result.naive) {
      L.push('');
      L.push('■ インスリン未投与患者の評価');
      if (result.naive.classification) L.push('・分類: ' + result.naive.classification.label);
      result.naive.messages.forEach(function (m) {
        L.push('・' + m);
      });
      if (result.naive.awiqliReference) L.push('・' + result.naive.awiqliReference);
    }
    L.push('');
    L.push('■ 調整候補の優先順位');
    if (result.priorities.length) {
      result.priorities.forEach(function (p, i) {
        L.push((i + 1) + '. ' + p);
      });
    } else {
      L.push('・数値による調整候補はありません。');
    }
    L.push('');
    L.push('■ 補足情報');
    const t = result.tdd;
    if (t.awiqliWeekly !== null) {
      L.push('・アウィクリ週投与量: ' + fmt(t.awiqliWeekly) + ' U/週');
      L.push('・TDD計算用の日換算値(投与量ではありません): ' + fmt(t.awiqliDailyEquivalentForTdd) + ' U/日相当');
    }
    L.push('・現在の TDD: ' + (t.value === null ? '計算不能' : fmt(t.value) + ' U/日'));
    L.push('・推定 ISF: ' + (result.isf.value === null ? '計算不能' : fmt(result.isf.value) + ' mg/dL/U(' + result.isf.source + ')'));
    result.timepoints.forEach(function (tp) {
      L.push('・' + tp.label + ' 逸脱量: ' + (tp.deviation === null ? '—' : fmtSigned(tp.deviation) + ' mg/dL') + ' / ISF による理論的補正量: ' + (tp.referenceCorrection === null ? '—' : fmtSigned(tp.referenceCorrection) + ' U'));
    });
    L.push('  (ISF による理論値であり、そのまま投与する単位数ではありません)');
    result.deltas.forEach(function (d) {
      L.push('・' + d.label + ': ' + (d.mean === null ? '—' : fmtSigned(d.mean) + ' mg/dL') + '(' + d.n + '組)');
    });
    if (result.notes.length) {
      L.push('');
      L.push('■ 注意事項');
      result.notes.forEach(function (n) {
        L.push('・' + n);
      });
    }
    return L.join('\n');
  }

  return Object.freeze({ toPlainText, proposedText, changeText, currentText, minText });
});
