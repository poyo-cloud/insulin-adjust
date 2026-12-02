/**
 * テスト用ヘルパー (架空の患者データのみ使用)
 */
'use strict';
const analyzer = require('../src/logic/analyze.js');

/**
 * 入力状態を作成する
 * @param {object} o
 * @param {Array<Array<string|number>>} o.days 各日の [朝食前, 昼食前, 夕食前, 眠前]
 * @param {string[]} [o.dates]
 */
function makeInput(o) {
  const s = analyzer.createDefaultState();
  s.diabetesType = o.type || 'T2';
  if (o.preset) {
    s.preset = o.preset;
    s.targets = analyzer.getPresetTargets(o.preset);
  }
  if (o.targets) {
    Object.keys(o.targets).forEach(function (k) {
      s.targets[k] = Object.assign({}, s.targets[k], o.targets[k]);
    });
  }
  s.basalType = o.basalType || 'daily';
  s.basalDailyDose = o.basal !== undefined ? String(o.basal) : '12';
  s.awiqliWeeklyDose = o.awiqli !== undefined ? String(o.awiqli) : '';
  s.awiqliDoseDay = o.doseDay !== undefined ? String(o.doseDay) : '';
  s.awiqliInitialPhase = !!o.initialPhase;
  const b = o.bolus || [4, 4, 4];
  s.bolus = { breakfast: String(b[0]), lunch: String(b[1]), dinner: String(b[2]) };
  s.daysSinceBasalChange = o.daysBasal !== undefined ? String(o.daysBasal) : '7';
  s.daysSinceBolusChange = o.daysBolus !== undefined ? String(o.daysBolus) : '7';
  s.irregularities = !!o.irregular;
  s.isfOverride = o.isf !== undefined ? String(o.isf) : '';
  s.weight = o.weight !== undefined ? String(o.weight) : '';
  s.evalPeriod = o.period || '3';
  s.rows = (o.days || []).map(function (d, i) {
    return { date: o.dates ? o.dates[i] || '' : '', values: d.map(function (v) { return v === null || v === undefined ? '' : String(v); }) };
  });
  return s;
}

/** @param {object} o */
function run(o) {
  return analyzer.analyze(makeInput(o));
}

/** @param {any} result @param {string} key */
function rec(result, key) {
  const r = result.recommendations.find(function (x) { return x.key === key; });
  if (!r) throw new Error('recommendation not found: ' + key);
  return r;
}

/** @param {any} result @param {string} code */
function hasWarning(result, code) {
  return result.warnings.some(function (w) { return w.code === code; });
}

/** n 日分同じ値を並べる */
function repeat(row, n) {
  const out = [];
  for (let i = 0; i < n; i++) out.push(row.slice());
  return out;
}

module.exports = { makeInput, run, rec, hasWarning, repeat };
