/**
 * 血糖4検の行データを「日」単位の構造に変換し、評価期間を選択する (純粋関数)
 *
 * 日付の扱い:
 * - データのある全行に有効な日付がある場合 (dateMode='full'): 日付順に並べ替え、暦日で連続する日のみ夜間ペアにする。
 * - 日付がまったくない場合 (dateMode='none'): 上から古い順とみなし、隣接行を連続日とみなす (仕様書 §8)。
 * - 一部のみ日付がある場合 (dateMode='partial'): 行順のまま。隣接行の両方に日付があれば暦日の連続を確認し、
 *   片方のみ日付がある場合は連続日と判断できないため夜間ペアにしない。
 * - 年のない日付は、直前の行から年を推定して比較する (12月→1月のみ翌年とみなす)。
 * - 日付が古い順に並んでいない・解釈できない日付がある → 増量を保留。同じ日付の重複 → すべての数値提案を保留。
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('../config.js'), require('./parse.js'));
  } else {
    root.InsulinApp = root.InsulinApp || {};
    root.InsulinApp.days = factory(root.InsulinApp.config, root.InsulinApp.parse);
  }
})(typeof self !== 'undefined' ? self : this, function (config, parse) {
  'use strict';

  /**
   * @typedef {Object} Day
   * @property {number} rowIndex   入力表の行番号 (0始まり)
   * @property {import('./parse.js').ParsedDate} date
   * @property {number|null} dayNum  暦日番号 (年が推定できた場合)
   * @property {boolean} yearKnown   年が入力されているか
   * @property {string} label        表示用ラベル
   * @property {Array<import('./parse.js').GlucoseCell>} cells  4時点
   * @property {boolean} hasData     数値/HI/LO が1つ以上ある
   */

  /**
   * @param {Array<{date?: string, values?: string[]}>} rows
   * @returns {{days: Day[], dateMode: 'full'|'none'|'partial', warnings: Array<{code:string, message:string}>, invalidCells: Array<{rowIndex:number, tpIndex:number, raw:string, error:string}>, invalidDates: number[]}}
   */
  function buildDays(rows) {
    const warnings = [];
    const invalidCells = [];
    const invalidDates = [];
    const list = Array.isArray(rows) ? rows.slice(0, config.MAX_DAYS) : [];
    if (Array.isArray(rows) && rows.length > config.MAX_DAYS) {
      warnings.push({ code: 'tooManyRows', message: '入力は最大' + config.MAX_DAYS + '日分です。超過分は無視しました。' });
    }
    /** @type {Day[]} */
    const all = list.map(function (row, i) {
      const r = row || {};
      const values = Array.isArray(r.values) ? r.values : [];
      const cells = [0, 1, 2, 3].map(function (t) {
        const c = parse.parseGlucoseCell(values[t]);
        if (c.kind === 'invalid') invalidCells.push({ rowIndex: i, tpIndex: t, raw: c.raw, error: c.error || '' });
        return c;
      });
      const date = parse.parseDate(r.date);
      if (date.status === 'invalid') invalidDates.push(i);
      const hasData = cells.some(function (c) {
        return c.kind === 'value' || c.kind === 'HI' || c.kind === 'LO';
      });
      const events = normalizeEvents(r.events);
      const hasEvent = events.nocturnalHypo || config.EVENTS.SNACK_KEYS.some(function (k) {
        return events.snack[k];
      });
      const hasAny = hasData || hasEvent || cells.some(function (c) {
        return c.kind === 'invalid';
      });
      return { rowIndex: i, date, dayNum: null, yearKnown: date.status === 'ok' && date.year !== null, label: '', cells, hasData, hasAny, events, hasEvent };
    });

    // データ (不正値を含む) のある最初〜最後の行を対象とする。間の空行は「全欠測の日」として保持する。
    let first = -1;
    let last = -1;
    all.forEach(function (d, i) {
      if (d.hasAny) {
        if (first < 0) first = i;
        last = i;
      }
    });
    if (first < 0) return { days: [], dateMode: 'none', warnings, invalidCells, invalidDates, holdIncreaseReasons: [], holdAllReasons: [], exclusions: [], nocturnalEvents: [] };
    let days = all.slice(first, last + 1);

    const dataRows = days.filter(function (d) {
      return d.hasAny;
    });
    const withDate = dataRows.filter(function (d) {
      return d.date.status === 'ok';
    }).length;
    /** @type {'full'|'none'|'partial'} */
    let dateMode;
    if (withDate === 0) dateMode = 'none';
    else if (withDate === dataRows.length) dateMode = 'full';
    else dateMode = 'partial';
    if (dateMode === 'full') {
      // 全データ行に日付がある場合のみ、日付もデータもない空行を除外する (日付で連続性を判定できるため)。
      // partial / none では空行を「全欠測の日」として残し、隣接関係を保つ。
      days = days.filter(function (d) {
        return d.hasAny || d.date.status === 'ok';
      });
    }

    /** 数値による増量提案をすべて保留する理由 */
    const holdIncreaseReasons = [];
    /** 数値提案 (増量・減量・維持) をすべて保留する理由 */
    const holdAllReasons = [];

    if (invalidDates.length) {
      warnings.push({ code: 'invalidDate', message: '解釈できない日付があります(行 ' + invalidDates.map(function (i) { return i + 1; }).join(', ') + ')。日付の順序を確認できないため、数値による増量提案を保留します。' });
      holdIncreaseReasons.push('解釈できない日付があるため、数値による増量提案を保留します(日付を修正してください)。');
    }

    if (dateMode !== 'none') {
      const dated = days.filter(function (d) {
        return d.date.status === 'ok';
      });
      assignDayNumbers(dated);
      let descending = false;
      let duplicate = false;
      for (let i = 1; i < dated.length; i++) {
        const prev = /** @type {number} */ (dated[i - 1].dayNum);
        const cur = /** @type {number} */ (dated[i].dayNum);
        if (cur === prev) duplicate = true;
        else if (cur < prev) descending = true;
      }
      if (descending) {
        warnings.push({ code: 'dateOrder', message: '日付が上から古い順に並んでいません。どのデータが最新か確実に判断できないため、数値による増量提案を保留します。' });
        holdIncreaseReasons.push('日付が古い順に並んでいないため、数値による増量提案を保留します(行の順序または日付を確認してください)。');
      }
      if (duplicate) {
        warnings.push({ code: 'duplicateDate', message: '同じ日付の行が複数あります。重複して集計される可能性があるため、すべての数値提案を保留します。' });
        holdAllReasons.push('同じ日付の行が複数あるため、すべての数値提案を保留します(重複を修正してください)。');
      }
    }

    if (dateMode === 'full') {
      days = days.slice().sort(function (a, b) {
        return /** @type {number} */ (a.dayNum) - /** @type {number} */ (b.dayNum);
      });
    } else if (dateMode === 'partial') {
      warnings.push({ code: 'partialDates', message: '日付が一部の行にのみ入力されています。行順(上が古い)で評価し、日付が不明な行をまたぐ夜間変動は計算しません。' });
    }

    days.forEach(function (d, i) {
      if (d.date.status === 'ok') {
        d.label = (d.date.year !== null ? d.date.year + '/' : '') + d.date.month + '/' + d.date.day;
      } else {
        d.label = (i + 1) + '日目';
      }
    });
    const ex = applyEventExclusions(days, dateMode);
    return { days, dateMode, warnings, invalidCells, invalidDates, holdIncreaseReasons, holdAllReasons, exclusions: ex.exclusions, nocturnalEvents: ex.nocturnalEvents };
  }

  /**
   * 行の記録 (イベント) を正規化する
   * @param {any} ev
   * @returns {{nocturnalHypo:boolean, snack:{breakfast:boolean, lunch:boolean, dinner:boolean, night:boolean}}}
   */
  function normalizeEvents(ev) {
    const e = ev || {};
    const sn = e.snack || {};
    return {
      nocturnalHypo: e.nocturnalHypo === true,
      snack: { breakfast: sn.breakfast === true, lunch: sn.lunch === true, dinner: sn.dinner === true, night: sn.night === true }
    };
  }

  /**
   * 2 行が「連続しないことが確実」か (両方に日付があり、暦日差が 1 でない場合のみ true)。
   * 日付がない・片方のみ日付がある等で連続性を判断できない場合は false (= 連続の可能性あり)。
   * 間食後の翌朝食前の除外は、連続しないことが確実な場合を除いて行う (安全側)。
   * @param {Day} a @param {Day} b
   */
  function provablyNotConsecutive(a, b) {
    const aHas = a.dayNum !== null && a.dayNum !== undefined;
    const bHas = b.dayNum !== null && b.dayNum !== undefined;
    return aHas && bHas && /** @type {number} */ (b.dayNum) - /** @type {number} */ (a.dayNum) !== 1;
  }

  /**
   * 記録に基づき、評価から除外する測定値に印 (cell.excluded = 理由の配列) を付ける。
   * 除外された値は平均・パターン・ペア数から外れるが、低血糖・LO・HI の検出には引き続き使う。
   * @param {Day[]} days 時系列順
   * @param {'full'|'none'|'partial'} dateMode
   */
  function applyEventExclusions(days, dateMode) {
    const E = config.EVENTS;
    /** @param {Day} d @param {number} t @param {string} reason */
    const mark = function (d, t, reason) {
      const c = /** @type {any} */ (d.cells[t]);
      if (!c.excluded) c.excluded = [];
      if (c.excluded.indexOf(reason) < 0) c.excluded.push(reason);
    };
    const nocturnalEvents = [];
    days.forEach(function (d, i) {
      if (d.events.nocturnalHypo) {
        nocturnalEvents.push({ rowIndex: d.rowIndex, label: d.label });
        if (E.NOCTURNAL_HYPO_EXCLUDES_OWN_FASTING) mark(d, 0, '補食の影響(' + E.NOCTURNAL_HYPO_LABEL + ')');
      }
      E.SNACK_KEYS.forEach(function (k) {
        if (!d.events.snack[k]) return;
        const reason = (k === 'night' ? '夜食' : '間食(' + E.SNACK_LABELS[k] + ')') + 'の影響(' + d.label + 'の記録)';
        E.SNACK_EXCLUDE_SAME_DAY[k].forEach(function (t) {
          mark(d, t, reason);
        });
        const next = days[i + 1];
        if (E.SNACK_EXCLUDE_NEXT_FASTING[k] && next && !provablyNotConsecutive(d, next)) mark(next, 0, reason);
      });
    });
    const exclusions = [];
    days.forEach(function (d) {
      d.cells.forEach(function (c, t) {
        const cc = /** @type {any} */ (c);
        if (cc.excluded && cc.kind !== 'empty') {
          exclusions.push({ rowIndex: d.rowIndex, label: d.label, tp: t, kind: c.kind, value: c.kind === 'value' ? c.value : null, reasons: cc.excluded.slice() });
        }
      });
    });
    return { exclusions, nocturnalEvents };
  }

  /**
   * 日番号を付与する。年なしの日付は直前の日付から年を推定する。
   * 年なしの日付が先頭の場合は基準年 2000 (閏年) を用いる (連続性の判定にのみ使用し、曜日判定には使わない)。
   * @param {Day[]} days
   */
  function assignDayNumbers(days) {
    let prevYear = null;
    let prevMonth = null;
    days.forEach(function (d) {
      const dt = d.date;
      if (dt.status !== 'ok') return;
      let y;
      if (dt.year !== null && dt.year !== undefined) {
        y = dt.year;
      } else if (prevYear !== null) {
        // 年またぎ (12月→1月) のみ翌年とみなす。それ以外で月が戻る場合は同年のまま (=逆順として検出される)
        y = prevMonth === 12 && dt.month === 1 ? prevYear + 1 : prevYear;
      } else {
        y = 2000;
      }
      d.dayNum = parse.dayNumber(y, /** @type {number} */ (dt.month), /** @type {number} */ (dt.day));
      prevYear = y;
      prevMonth = dt.month;
    });
  }

  /**
   * days[i] と days[i+1] が連続した暦日とみなせるか
   * @param {Day} a @param {Day} b @param {'full'|'none'|'partial'} dateMode
   */
  function isConsecutive(a, b, dateMode) {
    if (dateMode === 'none') return true;
    const aHas = a.dayNum !== null && a.dayNum !== undefined;
    const bHas = b.dayNum !== null && b.dayNum !== undefined;
    if (aHas && bHas) return /** @type {number} */ (b.dayNum) - /** @type {number} */ (a.dayNum) === 1;
    if (!aHas && !bHas && dateMode === 'partial') return true; // 両方日付なし → 行順で隣接
    return false;
  }

  /**
   * 最後の n 日を選択する。dateMode='full' では最終日から暦日で n 日 (最終日を含む)、それ以外は最後の n 行。
   * @param {Day[]} days
   * @param {number} n  Infinity で全期間
   * @param {'full'|'none'|'partial'} dateMode
   * @returns {Day[]}
   */
  function selectLastDays(days, n, dateMode) {
    if (!days.length) return [];
    if (!Number.isFinite(n)) return days.slice();
    if (dateMode === 'full') {
      const lastNum = /** @type {number} */ (days[days.length - 1].dayNum);
      return days.filter(function (d) {
        return /** @type {number} */ (d.dayNum) > lastNum - n;
      });
    }
    return days.slice(Math.max(0, days.length - n));
  }

  /** 評価期間 '3'|'7'|'all' を日数に変換 @param {string} period */
  function periodDays(period) {
    return period === 'all' ? Infinity : period === '7' ? 7 : 3;
  }

  /**
   * 評価期間を選択する。
   * @param {Day[]} days @param {string} period '3' | '7' | 'all' @param {'full'|'none'|'partial'} dateMode
   * @returns {Day[]}
   */
  function selectEvalDays(days, period, dateMode) {
    return selectLastDays(days, periodDays(period), dateMode);
  }

  /**
   * 現在量に変更した後のデータのみを用いる評価ウィンドウ: 最後の min(評価期間, 変更後日数) 日。
   * 変更後日数が不明 (null) の場合は評価期間のみ (この場合、増量は別途保留される)。
   * @param {Day[]} days @param {string} period @param {'full'|'none'|'partial'} dateMode @param {number|null} daysSince
   * @returns {Day[]}
   */
  function selectPostChangeDays(days, period, dateMode, daysSince) {
    let n = periodDays(period);
    if (typeof daysSince === 'number' && Number.isFinite(daysSince)) n = Math.min(n, daysSince);
    return selectLastDays(days, n, dateMode);
  }

  return Object.freeze({ buildDays, isConsecutive, provablyNotConsecutive, selectEvalDays, selectLastDays, selectPostChangeDays, periodDays });
});
