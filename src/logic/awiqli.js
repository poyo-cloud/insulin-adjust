/**
 * アウィクリ (週1回投与 Basal) モジュール (純粋関数) 仕様書 §11
 *
 * - 週投与量 (U/週) として独立して計算する。日換算値は TDD 計算にのみ使用する。
 * - 投与日とその前2日間の朝食前血糖を評価する (年を含む日付と投与曜日が必要)。
 * - 入力内で最も新しい投与曜日のウィンドウのみを用いる (古い週へは遡らない。医師確認済み D3)。
 * - ウィンドウは現在量に変更後の期間内にある必要がある。夜間条件も変更後のデータで評価する。
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('../config.js'), require('./dosing.js'), require('./stats.js'), require('./engine.js'));
  } else {
    root.InsulinApp = root.InsulinApp || {};
    root.InsulinApp.awiqli = factory(root.InsulinApp.config, root.InsulinApp.dosing, root.InsulinApp.stats, root.InsulinApp.engine);
  }
})(typeof self !== 'undefined' ? self : this, function (config, dosing, stats, engine) {
  'use strict';

  const A = config.AWIQLI;
  const fmt = engine.fmt;

  /** 日番号 (1970-01-01=0, 木曜) から曜日 (0=日) @param {number} dayNum */
  function weekdayOf(dayNum) {
    return (((dayNum + 4) % 7) + 7) % 7;
  }

  /**
   * 最新の投与日ウィンドウ (投与日とその前2日) を求める。古い週へは遡らない。
   * @param {import('./days.js').Day[]} days 全入力日
   * @param {number|null} doseDay 0..6
   * @param {'full'|'none'|'partial'} dateMode
   * @param {number|null} postChangeStartNum 現在量に変更後の最初の日番号 (不明なら null)
   */
  function findWindow(days, doseDay, dateMode, postChangeStartNum) {
    if (doseDay === null || doseDay === undefined || !(doseDay >= 0 && doseDay <= 6)) {
      return { ok: false, reason: 'アウィクリの投与曜日が未入力のため、投与日を特定できません。' };
    }
    const allYear = days.length > 0 && days.every(function (d) {
      return d.yearKnown && d.dayNum !== null && d.dayNum !== undefined;
    });
    if (dateMode !== 'full' || !allYear) {
      return { ok: false, reason: 'すべての血糖データ行に年を含む日付(例: 2026/11/28)が入力されていないため、投与日を特定できません。' };
    }
    /** @type {Map<number, import('./days.js').Day>} */
    const byNum = new Map();
    days.forEach(function (d) {
      if (!byNum.has(/** @type {number} */ (d.dayNum))) byNum.set(/** @type {number} */ (d.dayNum), d);
    });
    const nums = days.map(function (d) {
      return /** @type {number} */ (d.dayNum);
    });
    const firstNum = Math.min.apply(null, nums);
    const lastNum = Math.max.apply(null, nums);
    let n = lastNum;
    while (n >= firstNum && weekdayOf(n) !== doseDay) n--;
    if (n < firstNum) return { ok: false, reason: '入力された日付の範囲に投与曜日(' + config.WEEKDAYS[doseDay] + '曜)が含まれないため、評価できません。' };
    const d0 = byNum.get(n);
    const doseDayLabel = d0 ? d0.label : '';
    const start = n - A.WINDOW_DAYS_BEFORE;
    if (postChangeStartNum !== null && start < postChangeStartNum) {
      return { ok: false, doseDayLabel, reason: '最新の投与日(' + doseDayLabel + ')の評価ウィンドウ(投与日と前2日)が、現在量に変更する前の日を含むため、評価できません。' };
    }
    const cells = [];
    const values = [];
    let hiCount = 0;
    for (let k = start; k <= n; k++) {
      const d = byNum.get(k);
      const c = d ? d.cells[0] : null;
      const kind = c ? c.kind : 'none';
      // 記録 (補食・間食) により除外された値は評価に使わない
      const value = c && c.kind === 'value' && !(/** @type {any} */ (c).excluded) ? /** @type {number} */ (c.value) : null;
      if (kind === 'HI') hiCount++;
      cells.push({ label: d ? d.label : '(入力なし)', kind, value });
      if (value !== null) values.push(value);
    }
    if (values.length < A.MIN_VALUES_IN_WINDOW) {
      return { ok: false, doseDayLabel, reason: '最新の投与日(' + doseDayLabel + ')とその前2日間の朝食前血糖が ' + values.length + ' 件で、' + A.MIN_VALUES_IN_WINDOW + ' 件未満のため評価できません(古い週のデータには遡りません)。' };
    }
    return {
      ok: true,
      doseDayNum: n,
      doseDayLabel,
      values,
      cells,
      hiCount,
      mean: /** @type {number} */ (stats.mean(values)),
      min: Math.min.apply(null, values),
      n: values.length
    };
  }

  /** @param {number} change */
  function changeText(change) {
    return (change > 0 ? '+' : change < 0 ? '−' : '±') + Math.abs(change) + ' U/週';
  }

  /**
   * アウィクリの評価
   * @param {any} ctx  Basal 用コンテキスト (現在量に変更後のデータ)
   * @param {{status:string, value:number|null, error?:string}} dose 週投与量
   * @param {{doseDay:number|null, initialPhase:boolean}} opts
   */
  function evaluateAwiqli(ctx, dose, opts) {
    /** @type {any} */
    const rec = engine.baseRec('basal', 'Basal(アウィクリ・週1回)', 'U/週');
    if (dose.status !== 'ok' || dose.value === null) {
      rec.reasons.push('アウィクリ週投与量が' + (dose.status === 'empty' ? '未入力' : '不正(' + (dose.error || '') + ')') + 'のため評価できません。');
      return engine.setStatus(rec, 'notEvaluable');
    }
    const w = dose.value;
    rec.current = w;
    if (w === 0) return engine.setStatus(rec, 'notUsed');
    const tgt = ctx.targets[0];
    if (!tgt) {
      rec.reasons.push('朝食前の目標範囲が不正なため評価できません。');
      return engine.setStatus(rec, 'notEvaluable');
    }
    const ds = ctx.daysSinceBasal;
    const daysSince = ds && ds.status === 'ok' ? ds.value : null;
    let postStart = null;
    if (daysSince !== null && ctx.allDays.length && ctx.allDays[ctx.allDays.length - 1].dayNum !== null) {
      postStart = /** @type {number} */ (ctx.allDays[ctx.allDays.length - 1].dayNum) - daysSince + 1;
    }
    const win = findWindow(ctx.allDays, opts.doseDay, ctx.dateMode, postStart);
    rec.window = win;
    if (win.ok) {
      rec.reasons.push('最新の投与日(' + win.doseDayLabel + ')とその前2日間の朝食前血糖: 平均 ' + fmt(win.mean) + ' mg/dL、最低 ' + fmt(win.min) + ' mg/dL(' + win.n + '件、目標 ' + tgt.lower + '〜' + tgt.upper + ')。');
    }
    if (ctx.type === 'T1') {
      rec.reasons.push('T1DM でアウィクリを使用しています。血糖パターンの解析は行いますが、4検データのみから週投与量の自動増減は提示しません。低血糖リスクに注意し、医師による個別評価を行ってください。');
      return engine.setStatus(rec, 'hold');
    }
    if (opts.initialPhase) {
      rec.reasons.push('初回投与・連日 Basal からの切り替え・初回増量期間中は、通常の維持量調整の対象外です。数値提案を保留します。');
      return engine.setStatus(rec, 'hold');
    }
    /**
     * 減量の参考提示 (結果が 0 U/週 になる場合は保留: D1)
     * @param {number} amount @param {string} why
     */
    const reduce = function (amount, why) {
      const r = dosing.awiqliAdjust(w, -amount);
      if (r.proposed <= 0) {
        rec.reasons.push(engine.ZERO_DOSE_HOLD + '(アウィクリ 0 U/週 となる変更は提示しません)。');
        rec.zeroDoseHold = true;
        return engine.setStatus(rec, 'hold');
      }
      rec.reasons.push(why + changeText(r.change) + ' を参考提示します' + (amount === A.DECREASE_HYPO ? '。個別評価を優先してください。' : '。'));
      engine.setStatus(rec, 'decrease');
      rec.proposed = r.proposed;
      rec.change = r.change;
      rec.reference = true;
      return rec;
    };
    // 朝食前の低血糖は評価期間・ウィンドウ外を含む全入力データで確認する
    const all = ctx.allStats[0];
    if (all.hypoCount + all.loCount + (all.eventHypoCount || 0) > 0) {
      return reduce(A.DECREASE_HYPO, '朝食前に低血糖(70 mg/dL 未満・LO・前夜の低血糖(補食)の記録のいずれか)があります(全入力データ)。');
    }
    if (!win.ok) {
      rec.reasons.push(win.reason);
      if (daysSince === null) rec.reasons.push('現在のアウィクリ量での経過日数が未入力のため、評価ウィンドウが変更後の期間内か確認できません。');
      return engine.setStatus(rec, 'hold');
    }
    if (daysSince === null) {
      rec.reasons.push('現在のアウィクリ量での経過日数が未入力のため、評価ウィンドウが変更後の期間内か確認できず、数値提案を保留します。');
      return engine.setStatus(rec, 'hold');
    }
    if (win.hiCount > 0) {
      rec.reasons.push('評価ウィンドウの朝食前に ' + engine.HI_HOLD + '。');
      return engine.setStatus(rec, 'hold');
    }
    if (win.min < tgt.lower) {
      return reduce(A.DECREASE_NO_HYPO, '最低血糖(' + fmt(win.min) + ' mg/dL)が目標下限(' + tgt.lower + ')未満ですが低血糖はありません。');
    }
    if (win.mean <= tgt.upper) {
      rec.reasons.push('評価対象の朝食前血糖は目標範囲内のため、維持とします。');
      return engine.setStatus(rec, 'maintain');
    }
    rec.reasons.push('平均血糖(' + fmt(win.mean) + ' mg/dL)が目標上限(' + tgt.upper + ')を超えています。');
    const small = w < A.LOW_DOSE_LIMIT || win.mean - tgt.upper < A.SMALL_DEVIATION;
    const blocks = ctx.globalBlocks.slice();
    engine.overnightBlocks(ctx, rec, 'アウィクリ').forEach(function (b) {
      blocks.push(b);
    });
    const ib = engine.intervalBlock(ds, config.ADJUSTMENT_INTERVAL_DAYS.awiqli, 'アウィクリ');
    if (ib) blocks.push(ib);
    const wb = engine.windowDaysBlock(ctx, 'アウィクリ');
    if (wb) blocks.push(wb);
    if (blocks.length) {
      blocks.forEach(function (b) {
        rec.reasons.push(b);
      });
      return engine.setStatus(rec, 'hold');
    }
    const r = dosing.awiqliAdjust(w, small ? A.INCREASE_SMALL : A.INCREASE_LARGE);
    engine.setStatus(rec, 'increase');
    rec.proposed = r.proposed;
    rec.change = r.change;
    rec.reasons.push(
      (small ? (w < A.LOW_DOSE_LIMIT ? '低用量(' + A.LOW_DOSE_LIMIT + ' U/週 未満)のため ' : '目標上限からの逸脱が ' + A.SMALL_DEVIATION + ' mg/dL 未満のため ') : '') +
        changeText(r.change) + ' を増量候補とします(夜間変動は現在量に変更後のデータで評価)。'
    );
    rec.notes.push('週1回より短い間隔での通常増量は提案しません。');
    return rec;
  }

  return Object.freeze({ weekdayOf, findWindow, evaluateAwiqli });
});
