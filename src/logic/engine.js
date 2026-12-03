/**
 * 投与量調整エンジン: 持効型 (連日) Basal と定時 Bolus (純粋関数) 仕様書 §10, §11
 * 説明文はすべて判定結果に応じた定型文 (生成AIは使用しない)。
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('../config.js'), require('./dosing.js'));
  } else {
    root.InsulinApp = root.InsulinApp || {};
    root.InsulinApp.engine = factory(root.InsulinApp.config, root.InsulinApp.dosing);
  }
})(typeof self !== 'undefined' ? self : this, function (config, dosing) {
  'use strict';

  const TP = config.TIMEPOINTS;
  const BOLUS_META = Object.freeze([
    { key: 'bolusBreakfast', label: '朝Bolus', pre: 0, next: 1 },
    { key: 'bolusLunch', label: '昼Bolus', pre: 1, next: 2 },
    { key: 'bolusDinner', label: '夕Bolus', pre: 2, next: 3 }
  ]);

  /** @param {number|null} x */
  function fmt(x) {
    if (x === null || x === undefined || !Number.isFinite(x)) return '—';
    const r = Math.round(x * 10) / 10;
    return String(Object.is(r, -0) ? 0 : r);
  }
  /** 符号付き表示 @param {number|null} x */
  function fmtSigned(x) {
    if (x === null || x === undefined || !Number.isFinite(x)) return '—';
    const s = fmt(x);
    return x > 0 ? '+' + s : s;
  }

  /**
   * @typedef {Object} Recommendation
   * @property {string} key
   * @property {string} label
   * @property {string} unit
   * @property {number|null} current
   * @property {number|null} proposed
   * @property {number|null} change
   * @property {'maintain'|'increase'|'decrease'|'hold'|'notUsed'|'notEvaluable'} status
   * @property {string} statusLabel
   * @property {boolean} reference  参考提示 (個別評価を優先)
   * @property {string[]} reasons
   * @property {string[]} notes
   * @property {string} [priorityTag]
   * @property {Object} [newIntro]
   */

  /**
   * @param {string} key @param {string} label @param {string} unit
   * @returns {Recommendation}
   */
  function baseRec(key, label, unit) {
    return { key, label, unit, current: null, proposed: null, change: null, status: 'notEvaluable', statusLabel: config.STATUS.notEvaluable, reference: false, reasons: [], notes: [] };
  }

  /**
   * @param {Recommendation} rec
   * @param {Recommendation['status']} status
   */
  function setStatus(rec, status) {
    rec.status = status;
    rec.statusLabel = config.STATUS[status];
    if (status === 'hold' || status === 'notEvaluable' || status === 'notUsed') {
      rec.proposed = null;
      rec.change = null;
    }
    if (status === 'maintain') {
      rec.proposed = rec.current;
      rec.change = 0;
    }
    return rec;
  }

  /**
   * 調整間隔の確認
   * @param {{status:string, value:number|null}} parsed 現在量に変更してからの日数
   * @param {number} required
   * @param {string} group 'Basal' | 'Bolus' | 'アウィクリ'
   * @returns {string|null} 保留理由 (満たす場合 null)
   */
  function intervalBlock(parsed, required, group) {
    if (!parsed || parsed.status === 'empty') return '現在の' + group + '量での経過日数が未入力のため、通常増量を保留します(必要な間隔: ' + required + '日以上)。';
    if (parsed.status !== 'ok' || parsed.value === null) return '現在の' + group + '量での経過日数の入力が不正なため、通常増量を保留します。';
    if (parsed.value < required) return '現在の' + group + '量に変更してから' + parsed.value + '日で、調整間隔(' + required + '日以上)を満たさないため、通常増量を保留します。';
    return null;
  }

  /**
   * 時点 t に関連する減量候補の評価 (仕様書 §11 減量幅)
   * 低血糖は評価期間外を含む全入力データ、平均値は評価期間で判定。
   * @param {any} ctx @param {number} t
   * @returns {null|{percent:number, reference:boolean, kind:'severe'|'hypo'|'below', reason:string}}
   */
  function reductionAssessment(ctx, t) {
    const all = ctx.allStats[t];
    const ev = ctx.tpStats[t];
    const tgt = ctx.targets[t];
    const label = TP[t].label;
    const eventHypo = all.eventHypoCount || 0; // 前夜の低血糖 (補食) の記録 (朝食前に帰属、<54 扱いにはしない)
    const hypo = all.hypoCount + all.loCount + eventHypo;
    const severe = all.severeHypoCount + all.loCount;
    const evText = eventHypo ? '(前夜の低血糖・補食の記録 ' + eventHypo + '件を含む)' : '';
    if (severe > 0 || hypo >= config.REPEATED_HYPO_COUNT) {
      const what = severe > 0 ? '54 mg/dL 未満の低血糖' + (all.loCount ? '(LO を含む)' : '') : '反復する低血糖(' + hypo + '回' + evText + ')';
      return { percent: config.REDUCTION_SEVERE_PERCENT, reference: true, kind: 'severe', reason: label + 'に' + what + 'があります。' + config.REDUCTION_SEVERE_PERCENT + '%減量を参考提示します。個別評価を優先してください。' };
    }
    if (hypo >= 1) {
      return { percent: config.REDUCTION_STANDARD_PERCENT, reference: false, kind: 'hypo', reason: (eventHypo ? '前夜の低血糖(補食あり)の記録があります(朝食前・Basal に帰属)。' : label + 'に 70 mg/dL 未満の低血糖があります。') + config.REDUCTION_STANDARD_PERCENT + '%減量を検討してください。' };
    }
    if (tgt && ev.mean !== null && ev.mean < tgt.lower) {
      return { percent: config.REDUCTION_STANDARD_PERCENT, reference: false, kind: 'below', reason: label + 'の平均血糖(' + fmt(ev.mean) + ' mg/dL)が目標下限(' + tgt.lower + ')未満です。' + config.REDUCTION_STANDARD_PERCENT + '%減量を候補とします。' };
    }
    return null;
  }

  const CAUSE_NOTE = '測定時点とインスリンの対応付けは参考であり、これだけで低血糖の原因を確定しません。';
  /** 減量すると 0 U (中止) になる場合の保留理由 (医師確認済み D1) */
  const ZERO_DOSE_HOLD = '低血糖あり。現在量が少なく、減量すると0 U(中止)となるため数値提案を保留。中止を含め個別評価';
  /** 評価データに HI を含む場合の保留理由 */
  const HI_HOLD = 'HI含む: 測定値再確認・個別評価';

  /**
   * 夜間条件による Basal 増量の保留理由 (持効型・アウィクリ共通)
   * - ペア 2 組未満 / 平均 <= -50 / いずれか1組 <= -50 (D2)
   * @param {any} ctx @param {any} rec @param {string} group
   * @returns {string[]}
   */
  function overnightBlocks(ctx, rec, group) {
    const on = ctx.deltas[3];
    const out = [];
    if (on.n < config.MIN_PAIRS_FOR_PROPOSAL) {
      out.push('夜間変動の評価に必要なペア(連続した日の眠前→翌朝食前)が ' + on.n + ' 組で 2 組未満のため、データ不足として数値による' + group + '増量提案を保留します' + exNote(ctx) + '。');
      return out;
    }
    if (on.mean <= config.NOCTURNAL_DROP_THRESHOLD) {
      out.push('夜間の平均血糖変動が ' + fmtSigned(on.mean) + ' mg/dL(' + config.NOCTURNAL_DROP_THRESHOLD + ' 以下)で、夜間に著明な血糖低下を認めるため、朝食前血糖が高値でも' + group + '増量を保留します。');
      rec.priorityTag = 'overnightDrop';
    }
    const worst = on.pairs.reduce(function (m, p) {
      return p.delta < m.delta ? p : m;
    }, on.pairs[0]);
    if (worst && worst.delta <= config.OVERNIGHT_SINGLE_PAIR_DROP_HOLD) {
      out.push('夜間に ' + config.OVERNIGHT_SINGLE_PAIR_DROP_HOLD + ' mg/dL 以下の著明な血糖低下を示した組があります(' + worst.label + ': ' + fmtSigned(worst.delta) + ' mg/dL)。夜間低血糖の可能性を否定できないため、' + group + '増量を保留します。');
      rec.priorityTag = 'overnightDrop';
    }
    return out;
  }

  /** 記録による除外がデータ不足に関係し得る場合の注記 @param {any} ctx */
  function exNote(ctx) {
    return ctx.excludedCount ? '(補食・間食の記録により評価から除外した測定値があります)' : '';
  }

  /**
   * 現在量に変更後のデータ日数による保留理由 (参考評価で既に保留されている場合は重複させない)
   * @param {any} ctx @param {string} group
   */
  function windowDaysBlock(ctx, group) {
    if (ctx.referenceOnly) return null;
    if (ctx.windowDataDays < config.MIN_DAYS_FOR_NUMERIC) {
      return '現在の' + group + '量に変更後の評価データが ' + ctx.windowDataDays + ' 日分のみ(' + config.MIN_DAYS_FOR_NUMERIC + '日分未満)のため、数値による増量提案を保留します。';
    }
    return null;
  }

  /**
   * 持効型 (連日) Basal の評価
   * @param {any} ctx
   * @param {{status:string, value:number|null, error?:string}} dose
   * @returns {Recommendation}
   */
  function evaluateDailyBasal(ctx, dose) {
    const rec = baseRec('basal', 'Basal(持効型・連日)', 'U/日');
    if (dose.status !== 'ok' || dose.value === null) {
      rec.reasons.push('Basal 投与量が' + (dose.status === 'empty' ? '未入力' : '不正(' + (dose.error || '') + ')') + 'のため評価できません。');
      return setStatus(rec, 'notEvaluable');
    }
    const d = dose.value;
    rec.current = d;
    const red = reductionAssessment(ctx, 0);
    if (d === 0) {
      setStatus(rec, 'notUsed');
      if (red) rec.reasons.push('朝食前に低値/低血糖がありますが、Basal は未投与のため原因となるインスリンを特定できません。数値による減量提案は行いません。原因を評価してください。');
      return rec;
    }
    const tgt = ctx.targets[0];
    if (!tgt) {
      rec.reasons.push('朝食前の目標範囲が不正なため評価できません。');
      return setStatus(rec, 'notEvaluable');
    }
    if (red) {
      const r = dosing.reduceByPercent(d, red.percent);
      rec.reasons.push(red.reason);
      rec.notes.push(CAUSE_NOTE);
      if (!r || r.proposed < 1) {
        rec.reasons.push(ZERO_DOSE_HOLD + (ctx.type === 'T1' ? '(T1DM の Basal 中止は提案しません)。' : '。'));
        rec.zeroDoseHold = true;
        return setStatus(rec, 'hold');
      }
      setStatus(rec, 'decrease');
      rec.proposed = r.proposed;
      rec.change = r.change;
      rec.reference = red.reference;
      return rec;
    }
    const ev = ctx.tpStats[0];
    if (ev.hiCount > 0) {
      rec.reasons.push('朝食前の評価データに ' + HI_HOLD + '。');
      return setStatus(rec, 'hold');
    }
    if (ev.n === 0) {
      rec.reasons.push('評価データ(評価期間内かつ現在量に変更後)に朝食前の有効な血糖値がないため評価できません' + exNote(ctx) + '。');
      return setStatus(rec, 'notEvaluable');
    }
    if (ev.mean <= tgt.upper) {
      rec.reasons.push('朝食前平均血糖(' + fmt(ev.mean) + ' mg/dL)は目標範囲内(' + tgt.lower + '〜' + tgt.upper + ')です。');
      return setStatus(rec, 'maintain');
    }
    rec.reasons.push('朝食前平均血糖(' + fmt(ev.mean) + ' mg/dL)が目標上限(' + tgt.upper + ')を超えています。');
    const blocks = ctx.globalBlocks.slice();
    if (ev.n < config.MIN_VALUES_FOR_INCREASE) blocks.push('評価期間内の朝食前血糖が ' + ev.n + ' 件のみで、数値提案に必要な件数(' + config.MIN_VALUES_FOR_INCREASE + '件以上)を満たしません' + exNote(ctx) + '。');
    const on = ctx.deltas[3];
    overnightBlocks(ctx, rec, ' Basal ').forEach(function (b) {
      blocks.push(b);
    });
    const ib = intervalBlock(ctx.daysSinceBasal, config.ADJUSTMENT_INTERVAL_DAYS.basalDaily, 'Basal');
    if (ib) blocks.push(ib);
    const wb = windowDaysBlock(ctx, 'Basal');
    if (wb) blocks.push(wb);
    if (blocks.length) {
      blocks.forEach(function (b) {
        rec.reasons.push(b);
      });
      return setStatus(rec, 'hold');
    }
    const inc = dosing.basalIncrement(d);
    if (inc === null) {
      rec.reasons.push('増量幅表に該当しないため数値提案を保留します。');
      return setStatus(rec, 'hold');
    }
    setStatus(rec, 'increase');
    rec.proposed = d + inc;
    rec.change = inc;
    rec.reasons.push('低血糖がなく、夜間に著明な血糖低下を認めず(夜間平均変動 ' + fmtSigned(on.mean) + ' mg/dL)、調整間隔を満たすため、標準増量幅(' + incrementRuleText(d, 'basal') + ')で増量候補とします。');
    return rec;
  }

  /** 増量幅の説明 @param {number} d @param {'basal'|'bolus'} kind */
  function incrementRuleText(d, kind) {
    if (kind === 'basal') {
      if (d <= 9) return '1〜9 U: +1 U';
      if (d <= 20) return '10〜20 U: +2 U';
      return '21 U 以上: +10%(切り捨て、最低 1 U)';
    }
    if (d <= 9) return '1〜9 U: +1 U';
    return '10 U 以上: +10%(切り捨て、最低 1 U)';
  }

  /**
   * Bolus の増量候補パターン判定 (仕様書 §10)。用量 0 U の新規導入候補判定にも使用する。
   * 判定には同日に揃った「食前・次の測定時点」ペアの平均を用いる。
   * @param {any} ctx @param {number} m 0=朝,1=昼,2=夕
   * @returns {{candidate:boolean, reasons:string[], dropHold?:boolean}}
   */
  function bolusPattern(ctx, m) {
    const meta = BOLUS_META[m];
    const d = ctx.deltas[m];
    const tPre = ctx.targets[meta.pre];
    const tNext = ctx.targets[meta.next];
    const preL = TP[meta.pre].label;
    const nextL = TP[meta.next].label;
    if (d.n < config.MIN_PAIRS_FOR_PROPOSAL) {
      return { candidate: false, reasons: ['評価に必要な血糖ペア(同日の' + preL + 'と' + nextL + ')が ' + d.n + ' 組で 2 組未満のため、データ不足として' + meta.label + 'の数値提案を保留します' + exNote(ctx) + '。'] };
    }
    if (d.meanTo <= tNext.upper) {
      return { candidate: false, reasons: ['ペアが揃った日の' + nextL + '平均(' + fmt(d.meanTo) + ' mg/dL)は目標上限以下のため、増量候補としません。'] };
    }
    if (d.meanFrom < tPre.lower) {
      return { candidate: false, reasons: [preL + '血糖(ペア平均 ' + fmt(d.meanFrom) + ' mg/dL)が目標下限(' + tPre.lower + ')未満のため、増量を保留します。'] };
    }
    if (d.mean <= config.BOLUS_MARKED_DROP_THRESHOLD) {
      return { candidate: false, dropHold: true, reasons: [preL + 'から' + nextL + 'にかけて平均 ' + fmtSigned(d.mean) + ' mg/dL の著明な血糖低下を認めるため、増量を保留します。'] };
    }
    if (d.meanFrom <= tPre.upper) {
      return { candidate: true, reasons: [preL + '血糖(ペア平均 ' + fmt(d.meanFrom) + ' mg/dL)が目標範囲内で、' + nextL + '(ペア平均 ' + fmt(d.meanTo) + ' mg/dL)が目標上限(' + tNext.upper + ')を超えています。'] };
    }
    if (d.mean >= config.BOLUS_RISE_THRESHOLD) {
      return { candidate: true, reasons: [preL + 'から高血糖(ペア平均 ' + fmt(d.meanFrom) + ' mg/dL)ですが、' + nextL + 'までに平均 ' + fmtSigned(d.mean) + ' mg/dL 上昇しています(' + config.BOLUS_RISE_THRESHOLD + ' mg/dL 以上)。'] };
    }
    return { candidate: false, reasons: [preL + 'から高血糖(ペア平均 ' + fmt(d.meanFrom) + ' mg/dL)で、' + nextL + 'までの上昇が平均 ' + fmtSigned(d.mean) + ' mg/dL(' + config.BOLUS_RISE_THRESHOLD + ' mg/dL 未満)のため、高血糖の持ち越しの可能性を考慮し、増量を保留します。'] };
  }

  /**
   * 定時 Bolus の評価
   * @param {any} ctx @param {number} m
   * @param {{status:string, value:number|null, error?:string}} dose
   * @returns {Recommendation}
   */
  function evaluateBolus(ctx, m, dose) {
    const meta = BOLUS_META[m];
    const rec = baseRec(meta.key, meta.label, 'U');
    const nextL = TP[meta.next].label;
    if (dose.status !== 'ok' || dose.value === null) {
      rec.reasons.push(meta.label + 'の投与量が不正(' + (dose.error || '') + ')のため評価できません。');
      return setStatus(rec, 'notEvaluable');
    }
    const d = dose.value;
    rec.current = d;
    const tPre = ctx.targets[meta.pre];
    const tNext = ctx.targets[meta.next];
    const red = reductionAssessment(ctx, meta.next);
    if (d === 0) {
      setStatus(rec, 'notUsed');
      if (red) rec.reasons.push(nextL + 'に低値/低血糖がありますが、' + meta.label + 'は未投与のため原因となるインスリンを特定できません。数値による減量提案は行いません。原因を評価してください。');
      return rec;
    }
    if (!tPre || !tNext) {
      rec.reasons.push(TP[meta.pre].label + 'または' + nextL + 'の目標範囲が不正なため評価できません。');
      return setStatus(rec, 'notEvaluable');
    }
    if (red) {
      const r = dosing.reduceByPercent(d, red.percent);
      rec.reasons.push(red.reason);
      rec.notes.push(CAUSE_NOTE);
      if (!r || r.proposed < 1) {
        rec.reasons.push(ZERO_DOSE_HOLD + '。');
        rec.zeroDoseHold = true;
        return setStatus(rec, 'hold');
      }
      setStatus(rec, 'decrease');
      rec.proposed = r.proposed;
      rec.change = r.change;
      rec.reference = red.reference;
      return rec;
    }
    const evNext = ctx.tpStats[meta.next];
    if (evNext.hiCount > 0) {
      rec.reasons.push(nextL + 'の評価データに ' + HI_HOLD + '。');
      return setStatus(rec, 'hold');
    }
    if (evNext.n === 0) {
      rec.reasons.push('評価データ(評価期間内かつ現在量に変更後)に' + nextL + 'の有効な血糖値がないため評価できません' + exNote(ctx) + '。');
      return setStatus(rec, 'notEvaluable');
    }
    if (evNext.mean <= tNext.upper) {
      rec.reasons.push(nextL + '平均血糖(' + fmt(evNext.mean) + ' mg/dL)は目標範囲内(' + tNext.lower + '〜' + tNext.upper + ')です。');
      return setStatus(rec, 'maintain');
    }
    rec.reasons.push(nextL + '平均血糖(' + fmt(evNext.mean) + ' mg/dL)が目標上限(' + tNext.upper + ')を超えています。');
    const pat = bolusPattern(ctx, m);
    pat.reasons.forEach(function (r) {
      rec.reasons.push(r);
    });
    if (!pat.candidate) return setStatus(rec, 'hold');
    const blocks = ctx.globalBlocks.slice();
    if (evNext.n < config.MIN_VALUES_FOR_INCREASE) blocks.push('評価期間内の' + nextL + '血糖が ' + evNext.n + ' 件のみのため、数値提案を保留します' + exNote(ctx) + '。');
    const ib = intervalBlock(ctx.daysSinceBolus, config.ADJUSTMENT_INTERVAL_DAYS.bolus, 'Bolus');
    if (ib) blocks.push(ib);
    const wb = windowDaysBlock(ctx, 'Bolus');
    if (wb) blocks.push(wb);
    if (blocks.length) {
      blocks.forEach(function (b) {
        rec.reasons.push(b);
      });
      return setStatus(rec, 'hold');
    }
    const inc = dosing.bolusIncrement(d);
    if (inc === null) {
      rec.reasons.push('増量幅表に該当しないため数値提案を保留します。');
      return setStatus(rec, 'hold');
    }
    setStatus(rec, 'increase');
    rec.proposed = d + inc;
    rec.change = inc;
    rec.reasons.push('標準増量幅(' + incrementRuleText(d, 'bolus') + ')で増量候補とします。血糖逸脱度に比例した追加増量は行いません。');
    return rec;
  }

  return Object.freeze({
    BOLUS_META,
    fmt,
    fmtSigned,
    baseRec,
    setStatus,
    intervalBlock,
    reductionAssessment,
    evaluateDailyBasal,
    bolusPattern,
    evaluateBolus,
    overnightBlocks,
    windowDaysBlock,
    CAUSE_NOTE,
    ZERO_DOSE_HOLD,
    HI_HOLD
  });
});
