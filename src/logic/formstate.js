/**
 * 入力状態 (InputState) と画面の入力欄の値の対応 (純粋関数)
 * 画面側 (src/ui/app.js) はこの対応表に従って DOM を読み書きするだけにし、
 * 状態 → 入力欄 → 状態 の往復 (リセットを含む) を単体テストできるようにする。
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('../config.js'));
  } else {
    root.InsulinApp = root.InsulinApp || {};
    root.InsulinApp.formstate = factory(root.InsulinApp.config);
  }
})(typeof self !== 'undefined' ? self : this, function (config) {
  'use strict';

  /** テキスト・数値・選択の入力欄: [要素ID, 状態のパス] */
  const VALUE_FIELDS = Object.freeze([
    ['basal-product', 'basalProduct'],
    ['basal-daily', 'basalDailyDose'],
    ['awiqli-weekly', 'awiqliWeeklyDose'],
    ['awiqli-day', 'awiqliDoseDay'],
    ['bolus-b', 'bolus.breakfast'],
    ['bolus-l', 'bolus.lunch'],
    ['bolus-d', 'bolus.dinner'],
    ['days-basal', 'daysSinceBasalChange'],
    ['days-bolus', 'daysSinceBolusChange'],
    ['isf', 'isfOverride'],
    ['weight', 'weight'],
    ['eval-period', 'evalPeriod']
  ].concat(
    config.TIMEPOINTS.reduce(function (acc, tp) {
      acc.push(['tg-' + tp.key + '-lower', 'targets.' + tp.key + '.lower']);
      acc.push(['tg-' + tp.key + '-upper', 'targets.' + tp.key + '.upper']);
      return acc;
    }, /** @type {string[][]} */ ([]))
  ));
  /** チェックボックス: [要素ID, 状態のパス] */
  const CHECK_FIELDS = Object.freeze([
    ['awiqli-initial', 'awiqliInitialPhase'],
    ['irregular', 'irregularities']
  ]);
  /** ラジオボタン: [name, 状態のパス] */
  const RADIO_FIELDS = Object.freeze([
    ['dmType', 'diabetesType'],
    ['preset', 'preset'],
    ['basalType', 'basalType']
  ]);

  /** @param {any} obj @param {string} path */
  function getPath(obj, path) {
    return path.split('.').reduce(function (o, k) {
      return o === null || o === undefined ? undefined : o[k];
    }, obj);
  }
  /** @param {any} obj @param {string} path @param {any} v */
  function setPath(obj, path, v) {
    const ks = path.split('.');
    let o = obj;
    for (let i = 0; i < ks.length - 1; i++) {
      if (o[ks[i]] === undefined || o[ks[i]] === null) o[ks[i]] = {};
      o = o[ks[i]];
    }
    o[ks[ks.length - 1]] = v;
  }

  /**
   * 血糖グリッドの1行 (日付・4検・記録) を正規化する
   * @param {any} r
   */
  function normalizeRow(r) {
    const ev = (r && r.events) || {};
    const sn = ev.snack || {};
    const snack = {};
    config.EVENTS.SNACK_KEYS.forEach(function (k) {
      snack[k] = sn[k] === true;
    });
    return {
      date: String((r && r.date) || ''),
      values: [0, 1, 2, 3].map(function (i) { return String((r && r.values && r.values[i]) || ''); }),
      events: { nocturnalHypo: ev.nocturnalHypo === true, snack: snack }
    };
  }

  /**
   * @typedef {Object} FormValues
   * @property {Object<string,string>} values  要素ID → 値
   * @property {Object<string,boolean>} checks 要素ID → チェック状態
   * @property {Object<string,string>} radios  name → 選択値
   * @property {Array<{date:string, values:string[], events:any}>} rows 血糖グリッド (記録を含む)
   */

  /**
   * 状態 → 入力欄の値
   * @param {any} state
   * @returns {FormValues}
   */
  function stateToForm(state) {
    /** @type {FormValues} */
    const f = { values: {}, checks: {}, radios: {}, rows: [] };
    VALUE_FIELDS.forEach(function (p) {
      const v = getPath(state, p[1]);
      f.values[p[0]] = v === null || v === undefined ? '' : String(v);
    });
    CHECK_FIELDS.forEach(function (p) {
      f.checks[p[0]] = !!getPath(state, p[1]);
    });
    RADIO_FIELDS.forEach(function (p) {
      f.radios[p[0]] = String(getPath(state, p[1]) || '');
    });
    f.rows = (state.rows || []).map(normalizeRow);
    return f;
  }

  /**
   * 入力欄の値 → 状態
   * @param {FormValues} f
   */
  function formToState(f) {
    /** @type {any} */
    const s = { targets: {}, bolus: {} };
    VALUE_FIELDS.forEach(function (p) {
      setPath(s, p[1], f.values[p[0]] === undefined ? '' : String(f.values[p[0]]));
    });
    CHECK_FIELDS.forEach(function (p) {
      setPath(s, p[1], !!f.checks[p[0]]);
    });
    RADIO_FIELDS.forEach(function (p) {
      setPath(s, p[1], f.radios[p[0]] || '');
    });
    if (!s.diabetesType) s.diabetesType = config.DEFAULT_DIABETES_TYPE;
    if (!s.preset) s.preset = config.DEFAULT_PRESET;
    if (!s.basalType) s.basalType = 'none';
    s.rows = (f.rows || []).map(normalizeRow);
    return s;
  }

  /** 記録 (イベント) が1つでもオンか @param {any} ev */
  function hasAnyEvent(ev) {
    return !!ev && (ev.nocturnalHypo === true || config.EVENTS.SNACK_KEYS.some(function (k) { return !!(ev.snack && ev.snack[k]); }));
  }

  /**
   * 貼り付けをグリッドの行に反映する (純粋関数)。
   * 貼り付けで上書きされた行の記録 (前夜の低血糖・間食) はクリアする (別の日のデータに記録が残らないよう安全側に)。
   * @param {Array<any>} rows 現在の行 (変更しない)
   * @param {string[][]} pasted 貼り付けた表 (行×列)
   * @param {number} startRow 開始行
   * @param {number} startCol 開始列 (0=日付, 1〜4=血糖)
   * @returns {{rows: Array<any>, truncated: number, pastedRows: number, clearedEventRows: number}}
   */
  function applyPaste(rows, pasted, startRow, startCol) {
    const out = (rows || []).map(normalizeRow);
    let truncated = 0;
    let clearedEventRows = 0;
    let pastedRows = 0;
    (pasted || []).forEach(function (prow, i) {
      const r = startRow + i;
      if (r >= config.MAX_DAYS) {
        truncated++;
        return;
      }
      while (out.length <= r) out.push(normalizeRow({}));
      prow.forEach(function (val, j) {
        const col = startCol + j;
        if (col === 0) out[r].date = String(val);
        else if (col >= 1 && col <= 4) out[r].values[col - 1] = String(val);
      });
      if (hasAnyEvent(out[r].events)) clearedEventRows++;
      out[r].events = normalizeRow({}).events;
      pastedRows++;
    });
    return { rows: out, truncated, pastedRows, clearedEventRows };
  }

  return Object.freeze({ VALUE_FIELDS, CHECK_FIELDS, RADIO_FIELDS, stateToForm, formToState, normalizeRow, applyPaste, hasAnyEvent });
});
