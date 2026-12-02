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
   * @typedef {Object} FormValues
   * @property {Object<string,string>} values  要素ID → 値
   * @property {Object<string,boolean>} checks 要素ID → チェック状態
   * @property {Object<string,string>} radios  name → 選択値
   * @property {Array<{date:string, values:string[]}>} rows 血糖グリッド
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
    f.rows = (state.rows || []).map(function (r) {
      return { date: String(r.date || ''), values: [0, 1, 2, 3].map(function (i) { return String((r.values && r.values[i]) || ''); }) };
    });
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
    s.rows = (f.rows || []).map(function (r) {
      return { date: String(r.date || ''), values: [0, 1, 2, 3].map(function (i) { return String((r.values && r.values[i]) || ''); }) };
    });
    return s;
  }

  return Object.freeze({ VALUE_FIELDS, CHECK_FIELDS, RADIO_FIELDS, stateToForm, formToState });
});
