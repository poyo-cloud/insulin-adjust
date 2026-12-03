/**
 * 解析のトップレベル関数 analyze(input) -> result と、初期状態 createDefaultState() (純粋関数)
 *
 * 入力は画面の入力欄の値 (文字列) をそのまま受け取り、ここで解析・検証する。
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(
      require('../config.js'),
      require('./parse.js'),
      require('./days.js'),
      require('./stats.js'),
      require('./pattern.js'),
      require('./safety.js'),
      require('./engine.js'),
      require('./awiqli.js'),
      require('./naive.js')
    );
  } else {
    const A = (root.InsulinApp = root.InsulinApp || {});
    A.analyzer = factory(A.config, A.parse, A.days, A.stats, A.pattern, A.safety, A.engine, A.awiqli, A.naive);
  }
})(typeof self !== 'undefined' ? self : this, function (config, parse, daysMod, stats, pattern, safety, engine, awiqli, naive) {
  'use strict';

  const TP = config.TIMEPOINTS;
  const fmt = engine.fmt;

  /**
   * @typedef {Object} InputState
   * @property {'T1'|'T2'} diabetesType
   * @property {'adult'|'elderly'} preset
   * @property {Object<string, {lower:string, upper:string}>} targets  キーは TIMEPOINTS の key
   * @property {'none'|'daily'|'awiqli'} basalType
   * @property {string} basalProduct
   * @property {string} basalDailyDose   U/日
   * @property {string} awiqliWeeklyDose U/週
   * @property {string} awiqliDoseDay    '0'〜'6' (日〜土) または ''
   * @property {boolean} awiqliInitialPhase
   * @property {{breakfast:string, lunch:string, dinner:string}} bolus  U/回
   * @property {string} daysSinceBasalChange
   * @property {string} daysSinceBolusChange
   * @property {boolean} irregularities  測定期間中の投与量変更・投与忘れ・臨時補正投与
   * @property {string} isfOverride
   * @property {string} weight
   * @property {'3'|'7'|'all'} evalPeriod
   * @property {Array<{date:string, values:string[], events?:RowEvents}>} rows  events: 前夜の低血糖(補食)・間食の記録
   */

  /**
   * プリセットの目標範囲 (入力欄用の文字列)
   * @param {string} preset 'adult' | 'elderly'
   * @returns {Object<string, {lower:string, upper:string}>}
   */
  function getPresetTargets(preset) {
    const p = config.TARGET_PRESETS[preset] || config.TARGET_PRESETS[config.DEFAULT_PRESET];
    /** @type {Object<string, {lower:string, upper:string}>} */
    const out = {};
    TP.forEach(function (tp) {
      out[tp.key] = { lower: String(p[tp.key].lower), upper: String(p[tp.key].upper) };
    });
    return out;
  }

  /** 行の記録 (イベント) の初期値: すべて false @returns {RowEvents} */
  function emptyEvents() {
    return { nocturnalHypo: false, snack: { breakfast: false, lunch: false, dinner: false, night: false } };
  }

  /**
   * @typedef {{nocturnalHypo:boolean, snack:{breakfast:boolean, lunch:boolean, dinner:boolean, night:boolean}}} RowEvents
   * @returns {{date:string, values:string[], events:RowEvents}}
   */
  function emptyRow() {
    return { date: '', values: ['', '', '', ''], events: emptyEvents() };
  }

  /**
   * 全データリセット時の初期状態 (毎回新しいオブジェクトを返す)
   * @returns {InputState}
   */
  function createDefaultState() {
    const rows = [];
    for (let i = 0; i < config.DEFAULT_ROWS; i++) rows.push(emptyRow());
    return {
      diabetesType: /** @type {'T2'} */ (config.DEFAULT_DIABETES_TYPE),
      preset: /** @type {'adult'} */ (config.DEFAULT_PRESET),
      targets: getPresetTargets(config.DEFAULT_PRESET),
      basalType: 'none',
      basalProduct: '',
      basalDailyDose: '',
      awiqliWeeklyDose: '',
      awiqliDoseDay: '',
      awiqliInitialPhase: false,
      bolus: { breakfast: '0', lunch: '0', dinner: '0' },
      daysSinceBasalChange: '',
      daysSinceBolusChange: '',
      irregularities: false,
      isfOverride: '',
      weight: '',
      evalPeriod: /** @type {'3'} */ (config.DEFAULT_EVAL_PERIOD),
      rows
    };
  }

  /**
   * 目標範囲の解析
   * @param {any} raw
   * @returns {{target:{lower:number, upper:number}|null, error:string|null}}
   */
  function parseTarget(raw, label) {
    const r = raw || {};
    const range = { min: config.TARGET_VALID_RANGE.min, max: config.TARGET_VALID_RANGE.max };
    const lo = parse.parseNumberField(r.lower, range);
    const hi = parse.parseNumberField(r.upper, range);
    if (lo.status !== 'ok' || hi.status !== 'ok') {
      return { target: null, error: label + 'の目標範囲が' + (lo.status === 'empty' || hi.status === 'empty' ? '未入力' : '不正(' + config.TARGET_VALID_RANGE.min + '〜' + config.TARGET_VALID_RANGE.max + ' mg/dL の数値)') + 'です。この時点は評価不能です。' };
    }
    const t = { lower: /** @type {number} */ (lo.value), upper: /** @type {number} */ (hi.value) };
    if (!stats.isValidTarget(t)) {
      return { target: null, error: label + 'の目標範囲で下限(' + t.lower + ')が上限(' + t.upper + ')以上になっています(範囲の逆転)。この時点は評価不能です。' };
    }
    return { target: t, error: null };
  }

  /**
   * 投与量の解析。空欄の Bolus は 0 U (未投与) として扱う。
   * 上限 (config.DOSE_MAX_VALID) を超える値は不正入力 (計算不能)。
   * @param {any} raw @param {{weekly?: boolean, emptyAsZero?: boolean, max: number}} o
   */
  function parseDose(raw, o) {
    const r = parse.parseNumberField(raw, o.weekly ? { step: config.AWIQLI.STEP, max: o.max } : { integer: true, max: o.max });
    if (r.status === 'empty' && o.emptyAsZero) return { status: 'ok', value: 0, wasEmpty: true };
    return r;
  }

  /**
   * メイン解析
   * @param {Partial<InputState>} input
   */
  function analyze(input) {
    const s = Object.assign(createDefaultState(), input || {});
    /** @type {Array<{code:string, message:string}>} */
    const errors = [];
    /** @type {Array<{level:string, code:string, message:string}>} */
    const warnings = [];
    const notes = [];
    const type = s.diabetesType === 'T1' ? 'T1' : 'T2';
    const evalPeriod = config.EVAL_PERIODS.indexOf(String(s.evalPeriod)) >= 0 ? String(s.evalPeriod) : config.DEFAULT_EVAL_PERIOD;

    // ---- 目標範囲 ----
    const targets = TP.map(function (tp) {
      const r = parseTarget(s.targets ? s.targets[tp.key] : null, tp.label);
      if (r.error) errors.push({ code: 'target_' + tp.key, message: r.error });
      return r.target;
    });

    // ---- 血糖データ ----
    const built = daysMod.buildDays(s.rows);
    built.warnings.forEach(function (w) {
      warnings.push({ level: 'caution', code: w.code, message: w.message });
    });
    if (built.invalidCells.length) {
      warnings.push({
        level: 'warning',
        code: 'invalidGlucose',
        message:
          '不正な血糖値の入力があります(集計から除外): ' +
          built.invalidCells.map(function (c) {
            return (c.rowIndex + 1) + '行目 ' + TP[c.tpIndex].label + '「' + c.raw + '」(' + c.error + ')';
          }).join('、') + '。'
      });
    }
    const allDays = built.days;
    const evalDays = daysMod.selectEvalDays(allDays, evalPeriod, built.dateMode);
    const tpStats = TP.map(function (_, t) {
      return stats.computeTimepointStats(evalDays.map(function (d) { return d.cells[t]; }), targets[t]);
    });
    const allStats = TP.map(function (_, t) {
      return stats.computeTimepointStats(allDays.map(function (d) { return d.cells[t]; }), targets[t]);
    });
    // 前夜の低血糖 (補食) の記録は朝食前 (Basal) の低血糖として数える (<54 扱いにはしない)
    const nocturnalCount = function (days) {
      return days.filter(function (d) { return d.events.nocturnalHypo; }).length;
    };
    const EVT_TP = config.EVENTS.NOCTURNAL_HYPO_ATTRIBUTED_TP;
    tpStats[EVT_TP].eventHypoCount = nocturnalCount(evalDays);
    allStats[EVT_TP].eventHypoCount = nocturnalCount(allDays);
    const deltas = pattern.computeDeltas(evalDays, built.dateMode);
    const dataDays = evalDays.filter(function (d) {
      return d.hasData;
    }).length;
    const referenceOnly = dataDays > 0 && dataDays < config.MIN_DAYS_FOR_NUMERIC;
    const noData = allDays.filter(function (d) { return d.hasData; }).length === 0;
    if (noData) errors.push({ code: 'noData', message: '有効な血糖データがありません。血糖4検データを入力してください。' });
    if (referenceOnly) {
      warnings.push({ level: 'caution', code: 'referenceOnly', message: '評価期間内のデータが ' + dataDays + ' 日分のみです。解析結果は参考評価であり、通常の数値による増量提案は行いません(減量候補は表示します)。' });
    }

    // ---- 安全性 ----
    const scan = safety.scanGlucose(allDays);
    const nocturnalEvents = built.nocturnalEvents;
    if (nocturnalEvents.length) {
      warnings.push({
        level: 'warning',
        code: 'nocturnalHypoEvent',
        message: config.EVENTS.NOCTURNAL_WARNING + '(記録: ' + nocturnalEvents.map(function (e) { return e.label; }).join('、') + ')。'
      });
    }
    safety.glucoseWarnings(scan, type).forEach(function (w) {
      warnings.push(w);
    });
    if (nocturnalEvents.length && !scan.hypo.length && !scan.lo.length) {
      warnings.push({ level: 'warning', code: 'hypoBlocksIncrease', message: '入力データ(評価期間外を含む)に低血糖(前夜の低血糖・補食の記録)があるため、通常の数値による増量提案を保留します。' });
    }
    if (built.exclusions.length) {
      warnings.push({ level: 'caution', code: 'eventExclusions', message: '補食・間食の記録により ' + built.exclusions.length + ' 件の測定値を評価(平均・変動・ペア数)から除外しました。低血糖・HI/LO の確認には含めています。' });
    }

    /** 全増量 (新規導入の参考表示を含む) を保留する理由 */
    const globalBlocks = [];
    if (scan.hypo.length || scan.lo.length) globalBlocks.push('入力データ(評価期間外を含む)に低血糖(70 mg/dL 未満または LO)があるため、通常の数値による増量提案を保留します。');
    if (nocturnalEvents.length) globalBlocks.push('前夜の低血糖(補食あり)の記録があるため(' + nocturnalEvents.map(function (e) { return e.label; }).join('、') + ')、通常の数値による増量提案を保留します。');
    if (scan.hi.length) globalBlocks.push('HI があるため、通常の数値による増量提案を保留します。');
    if (built.invalidCells.length) globalBlocks.push('不正な血糖値の入力があるため、通常の数値による増量提案を保留します(入力を修正してください)。');
    if (referenceOnly) globalBlocks.push('評価期間内のデータが 1〜2 日分のみ(参考評価)のため、通常の数値による増量提案を行いません。');
    built.holdIncreaseReasons.forEach(function (x) {
      globalBlocks.push(x);
    });

    // ---- 投与量 ----
    const basalType = s.basalType === 'daily' || s.basalType === 'awiqli' ? s.basalType : 'none';
    const basalDaily = basalType === 'daily' ? parseDose(s.basalDailyDose, { max: config.DOSE_MAX_VALID.basalDaily }) : { status: 'ok', value: 0 };
    const awiqliWeekly = basalType === 'awiqli' ? parseDose(s.awiqliWeeklyDose, { weekly: true, max: config.DOSE_MAX_VALID.awiqliWeekly }) : { status: 'ok', value: 0 };
    const b = s.bolus || {};
    const bolusDoses = [b.breakfast, b.lunch, b.dinner].map(function (v) {
      return parseDose(v, { emptyAsZero: true, max: config.DOSE_MAX_VALID.bolus });
    });
    if (basalType === 'daily' && basalDaily.status !== 'ok') errors.push({ code: 'basalDose', message: '持効型 Basal 投与量(U/日)が' + (basalDaily.status === 'empty' ? '未入力' : '不正(' + (basalDaily.error || '') + ')') + 'です。' });
    if (basalType === 'awiqli' && awiqliWeekly.status !== 'ok') errors.push({ code: 'awiqliDose', message: 'アウィクリ週投与量(U/週)が' + (awiqliWeekly.status === 'empty' ? '未入力' : '不正(' + (awiqliWeekly.error || '') + ')') + 'です。' });
    ['朝', '昼', '夕'].forEach(function (l, i) {
      if (bolusDoses[i].status !== 'ok') errors.push({ code: 'bolusDose' + i, message: l + 'Bolus 投与量(U)が不正(' + (bolusDoses[i].error || '') + ')です。' });
    });
    if (basalDaily.status === 'ok' && /** @type {number} */ (basalDaily.value) > config.DOSE_CONFIRM_ABOVE.basalDaily) {
      warnings.push({ level: 'caution', code: 'largeBasal', message: '持効型 Basal 投与量が ' + config.DOSE_CONFIRM_ABOVE.basalDaily + ' U/日 を超えています。入力値と単位を確認してください。' });
    }
    if (awiqliWeekly.status === 'ok' && /** @type {number} */ (awiqliWeekly.value) > config.DOSE_CONFIRM_ABOVE.awiqliWeekly) {
      warnings.push({ level: 'caution', code: 'largeAwiqli', message: 'アウィクリ週投与量が ' + config.DOSE_CONFIRM_ABOVE.awiqliWeekly + ' U/週 を超えています。入力値と単位(U/週)を確認してください。' });
    }
    bolusDoses.forEach(function (d, i) {
      if (d.status === 'ok' && /** @type {number} */ (d.value) > config.DOSE_CONFIRM_ABOVE.bolus) {
        warnings.push({ level: 'caution', code: 'largeBolus' + i, message: ['朝', '昼', '夕'][i] + 'Bolus 投与量が ' + config.DOSE_CONFIRM_ABOVE.bolus + ' U を超えています。入力値を確認してください。' });
      }
    });
    const dayOpts = { integer: true, max: 3650 };
    const daysSinceBasal = parse.parseNumberField(s.daysSinceBasalChange, dayOpts);
    const daysSinceBolus = parse.parseNumberField(s.daysSinceBolusChange, dayOpts);
    if (daysSinceBasal.status === 'invalid') warnings.push({ level: 'warning', code: 'daysBasal', message: 'Basal の経過日数の入力が不正です(' + daysSinceBasal.error + ')。' });
    if (daysSinceBolus.status === 'invalid') warnings.push({ level: 'warning', code: 'daysBolus', message: 'Bolus の経過日数の入力が不正です(' + daysSinceBolus.error + ')。' });

    if (s.irregularities) {
      warnings.push({ level: 'caution', code: 'irregular', message: '測定期間中に投与量変更・投与忘れ・臨時の補正投与があったため、評価精度が低下しています。現在の投与量を維持した状態で測定されたデータで評価してください。' });
    }

    // ---- TDD / ISF ----
    const dosesValid = basalDaily.status === 'ok' && awiqliWeekly.status === 'ok' && bolusDoses.every(function (d) { return d.status === 'ok'; });
    const basalDailyValue = basalType === 'daily' ? /** @type {number} */ (basalDaily.value) : 0;
    const awiqliDailyEquivalent = basalType === 'awiqli' && awiqliWeekly.status === 'ok' ? /** @type {number} */ (awiqliWeekly.value) / 7 : 0;
    const bolusSum = bolusDoses.reduce(function (acc, d) { return acc + (d.status === 'ok' ? /** @type {number} */ (d.value) : 0); }, 0);
    let tdd = null;
    if (dosesValid) {
      tdd = basalDailyValue + awiqliDailyEquivalent + bolusSum;
      if (!Number.isFinite(tdd)) tdd = null;
    }
    const basalInUse = basalType === 'daily' ? basalDaily.status === 'ok' && /** @type {number} */ (basalDaily.value) > 0 : basalType === 'awiqli' ? awiqliWeekly.status === 'ok' && /** @type {number} */ (awiqliWeekly.value) > 0 : false;
    const bolusInUse = bolusDoses.some(function (d) { return d.status === 'ok' && /** @type {number} */ (d.value) > 0; });
    const isNaive = dosesValid && !basalInUse && !bolusInUse;
    const basalInputInvalid = (basalType === 'daily' && basalDaily.status !== 'ok') || (basalType === 'awiqli' && awiqliWeekly.status !== 'ok');

    let isf = { value: /** @type {number|null} */ (null), source: '' };
    const isfManual = parse.parseNumberField(s.isfOverride, { min: config.ISF_MANUAL_RANGE.min, max: config.ISF_MANUAL_RANGE.max });
    if (isfManual.status === 'ok') {
      isf = { value: isfManual.value, source: '手動入力' };
    } else {
      if (isfManual.status === 'invalid') warnings.push({ level: 'warning', code: 'isfInvalid', message: 'ISF の手動入力が不正です(' + isfManual.error + ')。推定値を使用します。' });
      if (isNaive) isf = { value: config.ISF_DEFAULT_NAIVE, source: 'インスリン未投与時の既定値' };
      else if (tdd !== null && tdd > 0) isf = { value: config.ISF_RULE_CONSTANT / tdd, source: '1800 ÷ TDD' };
      else isf = { value: null, source: '計算不能(投与量の入力を確認)' };
    }

    // ---- 時点別評価 ----
    const timepoints = TP.map(function (tp, t) {
      const st = tpStats[t];
      const all = allStats[t];
      const tgt = targets[t];
      const dev = tgt ? stats.deviation(st.mean, tgt) : null;
      const correction = dev !== null && isf.value ? stats.round1(dev / isf.value) : null;
      return {
        key: tp.key,
        label: tp.label,
        target: tgt,
        stats: st,
        allHypoCount: all.hypoCount + all.loCount + all.eventHypoCount,
        allSevereHypoCount: all.severeHypoCount + all.loCount,
        judgment: judge(st, tgt),
        deviation: dev === null ? null : stats.round1(dev),
        referenceCorrection: correction
      };
    });

    const ctx = { type, targets, tpStats, allStats, deltas, allDays, evalDays, dateMode: built.dateMode, globalBlocks, daysSinceBasal, daysSinceBolus, referenceOnly, windowDataDays: dataDays, excludedCount: tpStats.reduce(function (a, x) { return a + x.excludedCount; }, 0) };

    /**
     * 現在量に変更後のデータに限定したコンテキスト (A4)。
     * 評価には最後の min(評価期間, 変更後日数) 日のみを使う。低血糖 (allStats) は全入力データのまま。
     * @param {{status:string, value:number|null}} since @param {string} period
     */
    const windowCtx = function (since, period) {
      const n = since.status === 'ok' ? since.value : null;
      const wDays = daysMod.selectPostChangeDays(allDays, period, built.dateMode, n);
      const wStats = TP.map(function (_, t) {
        return stats.computeTimepointStats(wDays.map(function (d) { return d.cells[t]; }), targets[t]);
      });
      wStats[EVT_TP].eventHypoCount = nocturnalCount(wDays);
      return Object.assign({}, ctx, {
        evalDays: wDays,
        tpStats: wStats,
        excludedCount: wStats.reduce(function (a, x) { return a + x.excludedCount; }, 0),
        deltas: pattern.computeDeltas(wDays, built.dateMode),
        windowDataDays: wDays.filter(function (d) { return d.hasData; }).length
      });
    };
    const basalCtx = windowCtx(daysSinceBasal, basalType === 'awiqli' ? 'all' : evalPeriod);
    const bolusCtx = windowCtx(daysSinceBolus, evalPeriod);

    // ---- 推奨投与量 ----
    /** @type {any[]} */
    let recs = [];
    let naiveResult = null;
    const awiqliDoseDayNum = /^[0-6]$/.test(String(s.awiqliDoseDay)) ? Number(s.awiqliDoseDay) : null;

    if (noData) {
      recs = allRecsWithStatus(basalType, 'notEvaluable', '有効な血糖データがないため評価できません。', basalDaily, awiqliWeekly, bolusDoses);
    } else if (isNaive) {
      naiveResult = naive.evaluateNaive(ctx, parse.parseNumberField(s.weight, { min: config.WEIGHT_VALID_RANGE.min, max: config.WEIGHT_VALID_RANGE.max }));
      recs = allRecsWithStatus(basalType, 'notUsed', 'インスリン未投与です(別モジュールで評価)。', basalDaily, awiqliWeekly, bolusDoses);
      if (type === 'T1') {
        errors.push({ code: 't1Naive', message: 'インスリン未投与の T1DM: 自動的な開始投与量は提案しません。' });
        warnings.unshift({ level: 'danger', code: 't1NoBasal', message: 'T1DM で基礎インスリンが投与されていません。基礎インスリンの欠如について速やかに評価してください。' });
      }
    } else if (type === 'T1' && !basalInUse && !basalInputInvalid) {
      errors.push({ code: 't1NoBasal', message: 'T1DM で Basal が未投与(なし/0 U)のため、通常の調整量算出を停止しました。' });
      warnings.unshift({ level: 'danger', code: 't1NoBasal', message: 'T1DM で基礎インスリンが投与されていません。基礎インスリンの欠如について速やかに評価してください。Basal の中止は提案しません。' });
      recs = allRecsWithStatus(basalType, 'notEvaluable', 'T1DM で Basal 未投与のため、通常の調整量算出を停止しています。', basalDaily, awiqliWeekly, bolusDoses);
    } else {
      // Basal
      let basalRec;
      if (basalType === 'daily') basalRec = engine.evaluateDailyBasal(basalCtx, basalDaily);
      else if (basalType === 'awiqli') basalRec = awiqli.evaluateAwiqli(basalCtx, awiqliWeekly, { doseDay: awiqliDoseDayNum, initialPhase: !!s.awiqliInitialPhase });
      else {
        basalRec = engine.setStatus(engine.baseRec('basal', 'Basal', 'U/日'), 'notUsed');
        basalRec.current = 0;
        const f = tpStats[0];
        if (targets[0] && f.mean !== null && f.mean > targets[0].upper) {
          basalRec.reasons.push('Basal は未使用で、朝食前平均血糖(' + fmt(f.mean) + ' mg/dL)が目標上限を超えています。Basal 導入の検討は個別評価としてください(自動の開始量は提示しません)。');
        }
        if (allStats[0].hypoCount + allStats[0].loCount + allStats[0].eventHypoCount > 0) {
          basalRec.reasons.push('朝食前に低血糖(前夜の低血糖・補食の記録を含む)がありますが、Basal は未投与のため原因となるインスリンを特定できません。原因を評価してください。');
        }
      }
      recs.push(basalRec);
      // Bolus
      const bolusRecs = [0, 1, 2].map(function (m) {
        return engine.evaluateBolus(bolusCtx, m, bolusDoses[m]);
      });
      // 新規導入候補 (既存 Basal に Bolus を追加: T2DM のみ、仕様書 §12)
      const introCandidates = [];
      bolusRecs.forEach(function (r, m) {
        if (r.status !== 'notUsed' || r.reasons.length) return;
        if (!targets[m] || !targets[m + 1]) return;
        const evNext = tpStats[m + 1];
        if (evNext.n === 0 || evNext.mean === null || evNext.mean <= targets[m + 1].upper) return;
        const pat = engine.bolusPattern(ctx, m);
        if (type === 'T1') {
          r.reasons.push(TP[m + 1].label + 'が高値ですが、' + r.label + 'は未投与です。T1DM での新規導入は個別評価としてください。');
          return;
        }
        if (!basalInUse) {
          r.reasons.push(TP[m + 1].label + 'が高値ですが、' + r.label + 'は未投与です。新規導入の検討は個別評価としてください。');
          return;
        }
        pat.reasons.forEach(function (x) { r.reasons.push(x); });
        if (!pat.candidate) return;
        if (globalBlocks.length) {
          r.reasons.push('新規導入候補の参考表示は以下の理由により保留します: ' + globalBlocks.join(' '));
          return;
        }
        introCandidates.push(r);
      });
      introCandidates.forEach(function (r) {
        r.newIntro = { multiple: introCandidates.length > 1 };
        r.reasons.push('既存投与量の増量ではなく、新規導入候補として扱います。');
        if (introCandidates.length > 1) {
          r.reasons.push('複数の Bolus が同時に新規導入候補となっています。複数のインスリンの同時新規導入量は自動決定しません。');
        } else {
          const basalPerDay = basalType === 'awiqli' ? awiqliDailyEquivalent : basalDailyValue;
          const tenPct = Math.round(basalPerDay * config.BOLUS_START_BASAL_PERCENT) / 100;
          r.newIntro.tenPercent = Math.round(tenPct * 10) / 10;
          r.reasons.push(
            '一般的な開始量の目安(参考): ' + config.BOLUS_START_FIXED_UNITS + ' U または Basal 日投与量の ' + config.BOLUS_START_BASAL_PERCENT + '%' +
              (basalType === 'awiqli'
                ? '(アウィクリ週投与量 ÷ 7 の日換算値に対して ' + r.newIntro.tenPercent + ' U 相当。日換算値は投与量ではありません)'
                : '(= ' + r.newIntro.tenPercent + ' U)') +
              '。開始量は医師が個別に決定してください。'
          );
        }
      });
      recs = recs.concat(bolusRecs);
    }

    // ---- 補足的な注記 ----
    const on = deltas[3];
    if (on.n >= 1 && on.mean !== null && on.mean >= config.NOCTURNAL_RISE_NOTE_THRESHOLD && basalType !== 'none') {
      notes.push('夜間に血糖が上昇しています(夜間平均変動 ' + engine.fmtSigned(on.mean) + ' mg/dL、' + on.n + '組)。Basal 不足の可能性があります。ただし、夜食、暁現象、夜間低血糖などの影響は血糖4検のみでは確定できません。');
    }
    if (on.n >= config.MIN_PAIRS_FOR_PROPOSAL && on.mean !== null && on.mean <= config.NOCTURNAL_DROP_THRESHOLD) {
      notes.push('夜間に著明な血糖低下を認めます(夜間平均変動 ' + engine.fmtSigned(on.mean) + ' mg/dL)。夜間低血糖の可能性に注意してください。');
    }
    if (basalType !== 'none') {
      notes.push('夜間変動の解釈について: 夜食、暁現象、夜間低血糖などの影響は血糖4検のみでは確定できません。');
    }
    if (basalType === 'awiqli') {
      notes.push('アウィクリは週投与量(U/週)で表示しています。日換算値(週投与量 ÷ 7)は TDD 計算用の値であり、投与量ではありません。');
    }
    notes.push('ISF による参考補正量は理論値であり、そのまま投与する単位数ではありません。定時インスリンの推奨増減量の決定には使用していません。');

    // ---- 全数値提案の保留 (A3/A7) ----
    // 計算不能 (投与量・目標範囲の不備など) がある場合、または日付の重複がある場合は、
    // 維持・増量・減量のいずれの数値も表示しない。
    const holdAllReasons = built.holdAllReasons.slice();
    if (errors.length) holdAllReasons.unshift('計算不能の入力項目があるため(上記「計算不能」参照)、すべての数値提案を保留します。入力を修正してください。');
    if (holdAllReasons.length) {
      recs.forEach(function (r) {
        if (r.status === 'increase' || r.status === 'decrease' || r.status === 'maintain') {
          engine.setStatus(r, 'hold');
          r.reference = false;
        }
        if (r.status !== 'notUsed' || r.newIntro) {
          holdAllReasons.forEach(function (x) {
            r.reasons.push(x);
          });
        }
        if (r.newIntro) {
          delete r.newIntro;
          r.reasons.push('新規導入候補の参考表示も保留します。');
        }
      });
    }

    // Basal (持効型・アウィクリ) の増量提案時は常に確認を促す (医師確認済み 2026-12-03)
    const basalRecFinal = recs.find(function (r) { return r.key === 'basal'; });
    if (basalRecFinal && basalRecFinal.status === 'increase') {
      notes.unshift(config.EVENTS.INCREASE_CHECK_NOTE + '。');
      basalRecFinal.notes.push(config.EVENTS.INCREASE_CHECK_NOTE + '。');
    }

    const priorities = buildPriorities(recs, notes, deltas);

    return {
      algorithmVersion: config.ALGORITHM_VERSION,
      specVersion: config.SPEC_VERSION,
      computable: errors.length === 0,
      errors,
      warnings,
      notes,
      meta: {
        type,
        evalPeriod,
        evalPeriodLabel: evalPeriod === 'all' ? '全入力期間' : '直近' + evalPeriod + '日間',
        dataDays,
        totalDays: allDays.filter(function (d) { return d.hasData; }).length,
        referenceOnly,
        dateMode: built.dateMode,
        evalDayLabels: evalDays.map(function (d) { return d.label; }),
        isNaive,
        basalType,
        basalProduct: String(s.basalProduct || ''),
        globalBlocks,
        holdAllReasons
      },
      timepoints,
      deltas: deltas.map(function (d) {
        return { key: d.key, label: d.label, n: d.n, mean: d.mean === null ? null : stats.round1(d.mean), pairs: d.pairs };
      }),
      tdd: {
        value: tdd === null ? null : stats.round1(tdd),
        basalDaily: basalType === 'daily' ? basalDailyValue : null,
        awiqliWeekly: basalType === 'awiqli' && awiqliWeekly.status === 'ok' ? awiqliWeekly.value : null,
        awiqliDailyEquivalentForTdd: basalType === 'awiqli' && awiqliWeekly.status === 'ok' ? stats.round1(awiqliDailyEquivalent) : null,
        bolusTotal: bolusSum
      },
      isf: { value: isf.value === null ? null : stats.round1(isf.value), source: isf.source },
      recommendations: recs,
      naive: naiveResult,
      priorities,
      series: buildSeries(allDays, evalDays, built.dateMode),
      events: allDays.filter(function (d) { return d.hasEvent; }).map(function (d) {
        return { rowIndex: d.rowIndex, label: d.label, nocturnalHypo: d.events.nocturnalHypo, snack: Object.assign({}, d.events.snack) };
      }),
      exclusions: built.exclusions
    };
  }

  /**
   * 時点別判定 (低血糖は平均で相殺しない)
   * @param {ReturnType<typeof stats.computeTimepointStats>} st
   * @param {{lower:number, upper:number}|null} tgt
   */
  function judge(st, tgt) {
    const J = config.JUDGMENT;
    if (!tgt) return { code: 'notEvaluable', label: J.notEvaluable, detail: '目標範囲が不正' };
    // 低血糖 (除外値・前夜の低血糖の記録・LO を含む) は、評価用データの有無より先に判定する (除外で隠さない)
    if (st.hypoCount > 0 || st.loCount > 0 || st.eventHypoCount > 0) {
      const severe = st.severeHypoCount > 0 || st.loCount > 0;
      return { code: 'hypo', label: J.hypo + (severe ? '(<54を含む)' : ''), severe };
    }
    if (st.n === 0 && st.hiCount === 0) return { code: 'notEvaluable', label: J.notEvaluable, detail: st.excludedCount ? 'すべて除外(補食・間食)' : 'データなし' };
    if (st.mean !== null && st.mean < tgt.lower) return { code: 'belowTarget', label: J.belowTarget };
    if (st.hiCount > 0 || (st.max !== null && st.max >= config.SEVERE_HYPER_THRESHOLD)) return { code: 'veryHigh', label: J.veryHigh };
    if (st.mean !== null && st.mean > tgt.upper) return { code: 'high', label: J.high };
    if (st.mean === null) return { code: 'notEvaluable', label: J.notEvaluable, detail: '数値データなし' };
    return { code: 'inRange', label: J.inRange };
  }

  /**
   * 全インスリン行を同一状態で作成
   */
  function allRecsWithStatus(basalType, status, reason, basalDaily, awiqliWeekly, bolusDoses) {
    const basal = engine.baseRec('basal', basalType === 'awiqli' ? 'Basal(アウィクリ・週1回)' : basalType === 'daily' ? 'Basal(持効型・連日)' : 'Basal', basalType === 'awiqli' ? 'U/週' : 'U/日');
    const bv = basalType === 'daily' ? basalDaily : basalType === 'awiqli' ? awiqliWeekly : { status: 'ok', value: 0 };
    basal.current = bv.status === 'ok' ? bv.value : null;
    const st = status === 'notUsed' || basal.current === 0 ? 'notUsed' : status;
    engine.setStatus(basal, st);
    basal.reasons.push(reason);
    const out = [basal];
    engine.BOLUS_META.forEach(function (meta, i) {
      const r = engine.baseRec(meta.key, meta.label, 'U');
      r.current = bolusDoses[i].status === 'ok' ? bolusDoses[i].value : null;
      engine.setStatus(r, status === 'notUsed' || r.current === 0 ? 'notUsed' : status);
      r.reasons.push(reason);
      out.push(r);
    });
    return out;
  }

  /**
   * 優先順位 (仕様書 §10): 1) 減量候補 2) 夜間の明確な異常・Basal 3) 日中高血糖の発生起点 (朝→昼→夕)
   */
  function buildPriorities(recs, notes, deltas) {
    const list = [];
    recs.forEach(function (r) {
      if (r.status === 'decrease') list.push('減量候補: ' + r.label + ' ' + fmt(r.current) + ' → ' + fmt(r.proposed) + ' ' + r.unit + (r.reference ? '(参考提示・個別評価を優先)' : ''));
      else if (r.status === 'hold' && r.zeroDoseHold) list.push('減量の検討(数値保留・中止を含め個別評価): ' + r.label);
    });
    const basal = recs.find(function (r) { return r.key === 'basal'; });
    const on = deltas[3];
    if (basal && basal.priorityTag === 'overnightDrop') list.push('夜間の著明な血糖低下(' + engine.fmtSigned(on.mean) + ' mg/dL): Basal 増量保留、夜間低血糖の評価');
    if (basal && basal.status === 'increase') list.push('Basal / 朝食前高血糖: ' + basal.label + ' ' + fmt(basal.current) + ' → ' + fmt(basal.proposed) + ' ' + basal.unit);
    recs.forEach(function (r) {
      if (r.key === 'basal') return;
      if (r.status === 'increase') list.push('日中高血糖の起点: ' + r.label + ' ' + fmt(r.current) + ' → ' + fmt(r.proposed) + ' ' + r.unit);
      else if (r.newIntro) list.push('新規導入候補(参考): ' + r.label);
    });
    return list;
  }

  /**
   * グラフ用の系列 (全入力日。評価期間内かどうかのフラグ付き)
   */
  function buildSeries(allDays, evalDays, dateMode) {
    const evalSet = new Set(evalDays);
    return allDays.map(function (d, i) {
      return {
        label: d.label,
        inEval: evalSet.has(d),
        consecutiveWithPrev: i > 0 ? daysMod.isConsecutive(allDays[i - 1], d, dateMode) : false,
        cells: d.cells.map(function (c) {
          return { kind: c.kind, value: c.kind === 'value' ? c.value : null, excluded: !!(/** @type {any} */ (c).excluded) };
        })
      };
    });
  }

  return Object.freeze({ analyze, createDefaultState, getPresetTargets, emptyRow, emptyEvents, judge });
});
