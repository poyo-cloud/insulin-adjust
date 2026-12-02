/**
 * 仕様書 §16 の検証項目 1〜31 (架空の患者データのみ使用)
 * 既定: T2DM・成人目標 (朝/昼/夕 80〜130, 眠前 100〜150)・持効型 12 U/日・Bolus 4/4/4 U・経過日数 7 日
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { run, rec, hasWarning, repeat } = require('./helpers.js');
const analyzer = require('../src/logic/analyze.js');
const parse = require('../src/logic/parse.js');
const dosing = require('../src/logic/dosing.js');
const report = require('../src/logic/report.js');
const config = require('../src/config.js');

const KEYS = ['basal', 'bolusBreakfast', 'bolusLunch', 'bolusDinner'];

test('01 全血糖値が目標範囲内の場合: すべて維持、低血糖警告なし、調整候補なし', () => {
  const r = run({ days: repeat([110, 110, 110, 120], 3) });
  assert.equal(r.computable, true);
  KEYS.forEach((k) => {
    assert.equal(rec(r, k).status, 'maintain', k);
    assert.equal(rec(r, k).proposed, rec(r, k).current);
    assert.equal(rec(r, k).change, 0);
  });
  r.timepoints.forEach((t) => assert.equal(t.judgment.code, 'inRange'));
  assert.equal(hasWarning(r, 'hypo'), false);
  assert.equal(r.priorities.length, 0);
  r.timepoints.forEach((t) => assert.equal(t.stats.inRangePercent, 100));
});

test('02 境界値が目標下限・上限と一致する場合: 範囲内として扱う', () => {
  const r = run({ days: [[130, 80, 130, 100], [130, 80, 130, 150], [130, 80, 130, 100]] });
  r.timepoints.forEach((t) => assert.equal(t.judgment.code, 'inRange', t.label));
  r.timepoints.forEach((t) => assert.equal(t.deviation, 0, t.label));
  KEYS.forEach((k) => assert.equal(rec(r, k).status, 'maintain', k));
  // 上限+1 で高値、下限-1 で目標未満
  const r2 = run({ days: [[131, 79, 130, 120], [131, 79, 130, 120], [131, 79, 130, 120]] });
  assert.equal(r2.timepoints[0].judgment.code, 'high');
  assert.equal(r2.timepoints[1].judgment.code, 'belowTarget');
  assert.equal(r2.timepoints[0].deviation, 1);
  assert.equal(r2.timepoints[1].deviation, -1);
});

test('03 早朝のみ高血糖の場合: Basal 増量 (12→14 U/日)、Bolus 維持、夜間上昇の注記', () => {
  const r = run({ days: [[160, 110, 110, 120], [165, 110, 110, 125], [170, 110, 110, 120]] });
  const b = rec(r, 'basal');
  assert.equal(b.status, 'increase');
  assert.equal(b.current, 12);
  assert.equal(b.proposed, 14);
  assert.equal(b.change, 2);
  assert.equal(b.unit, 'U/日');
  ['bolusBreakfast', 'bolusLunch', 'bolusDinner'].forEach((k) => assert.equal(rec(r, k).status, 'maintain'));
  assert.ok(r.notes.some((n) => n.includes('Basal 不足の可能性') && n.includes('暁現象')));
});

test('04 朝食後のみ高血糖の場合: 朝Bolus 増量', () => {
  const r = run({ days: repeat([110, 170, 110, 120], 3) });
  assert.equal(rec(r, 'bolusBreakfast').status, 'increase');
  assert.equal(rec(r, 'bolusBreakfast').proposed, 5);
  assert.equal(rec(r, 'basal').status, 'maintain');
  assert.equal(rec(r, 'bolusLunch').status, 'maintain');
  assert.equal(rec(r, 'bolusDinner').status, 'maintain');
});

test('05 昼食後のみ高血糖の場合: 昼Bolus 増量', () => {
  const r = run({ days: repeat([110, 110, 170, 120], 3) });
  assert.equal(rec(r, 'bolusLunch').status, 'increase');
  assert.equal(rec(r, 'bolusLunch').proposed, 5);
  assert.equal(rec(r, 'bolusBreakfast').status, 'maintain');
  assert.equal(rec(r, 'bolusDinner').status, 'maintain');
  assert.equal(rec(r, 'basal').status, 'maintain');
});

test('06 夕食後のみ高血糖の場合: 夕Bolus 増量', () => {
  const r = run({ days: repeat([110, 110, 110, 200], 3) });
  assert.equal(rec(r, 'bolusDinner').status, 'increase');
  assert.equal(rec(r, 'bolusDinner').proposed, 5);
  assert.equal(rec(r, 'bolusBreakfast').status, 'maintain');
  assert.equal(rec(r, 'bolusLunch').status, 'maintain');
  assert.equal(rec(r, 'basal').status, 'maintain');
});

test('07 全体的な高血糖の場合: Basal と朝Bolus が独立候補、昼・夕は持ち越しで保留、優先順位は Basal→朝', () => {
  const r = run({ days: repeat([185, 220, 225, 230], 3) });
  assert.equal(rec(r, 'basal').status, 'increase');
  assert.equal(rec(r, 'bolusBreakfast').status, 'increase'); // +35 mg/dL 上昇
  assert.equal(rec(r, 'bolusLunch').status, 'hold');
  assert.equal(rec(r, 'bolusDinner').status, 'hold');
  assert.equal(r.priorities.length, 2);
  assert.ok(r.priorities[0].includes('Basal'));
  assert.ok(r.priorities[1].includes('朝Bolus'));
});

test('08 高血糖の持ち越しが疑われる場合: 昼食前から高値で上昇 30 未満の昼Bolus は保留', () => {
  const r = run({ days: repeat([120, 200, 215, 140], 3) });
  const lunch = rec(r, 'bolusLunch');
  assert.equal(lunch.status, 'hold');
  assert.equal(lunch.proposed, null);
  assert.equal(lunch.change, null);
  assert.ok(lunch.reasons.some((x) => x.includes('持ち越し')));
  assert.equal(rec(r, 'bolusBreakfast').status, 'increase');
  assert.equal(rec(r, 'bolusDinner').status, 'maintain');
});

test('09 眠前から翌朝に著明な血糖低下がある場合: 朝食前高値でも Basal 増量保留', () => {
  const r = run({ days: repeat([160, 110, 110, 230], 3) });
  const b = rec(r, 'basal');
  assert.equal(b.status, 'hold');
  assert.ok(b.reasons.some((x) => x.includes('著明な血糖低下')));
  assert.ok(r.priorities.some((p) => p.includes('夜間の著明な血糖低下')));
});

test('10 夜間変動が −50 mg/dL ちょうどの場合: 保留 (−49 では増量)', () => {
  const r = run({ days: repeat([160, 110, 110, 210], 3) });
  assert.equal(r.deltas[3].mean, -50);
  assert.equal(rec(r, 'basal').status, 'hold');
  const r2 = run({ days: repeat([161, 110, 110, 210], 3) });
  assert.equal(r2.deltas[3].mean, -49);
  assert.equal(rec(r2, 'basal').status, 'increase');
});

test('11 食前からの血糖上昇が 30 mg/dL ちょうどの場合: 増量候補 (29 では保留)', () => {
  const r = run({ days: repeat([110, 150, 180, 120], 3) });
  assert.equal(r.deltas[1].mean, 30);
  assert.equal(rec(r, 'bolusLunch').status, 'increase');
  const r2 = run({ days: repeat([110, 150, 179, 120], 3) });
  assert.equal(r2.deltas[1].mean, 29);
  assert.equal(rec(r2, 'bolusLunch').status, 'hold');
});

test('12 平均血糖は適正だが低血糖が混在する場合: 平均で相殺せず低血糖と判定、減量検討、増量は保留', () => {
  const r = run({ days: [[65, 170, 110, 120], [150, 170, 110, 120], [125, 170, 110, 120]] });
  const f = r.timepoints[0];
  assert.ok(f.stats.mean >= 80 && f.stats.mean <= 130); // 平均は範囲内
  assert.equal(f.judgment.code, 'hypo');
  const b = rec(r, 'basal');
  assert.equal(b.status, 'decrease');
  assert.equal(b.proposed, 11); // 12 の 10% = 1.2 → 1 U
  assert.equal(rec(r, 'bolusBreakfast').status, 'hold'); // 昼食前高値だが低血糖ありで増量保留
  assert.ok(rec(r, 'bolusBreakfast').reasons.some((x) => x.includes('低血糖')));
});

test('13 70 mg/dL 未満の低血糖がある場合: 警告、対応インスリン 10% 減量検討、全増量保留', () => {
  const r = run({ days: [[160, 110, 65, 120], [160, 110, 110, 120], [160, 110, 110, 120]] });
  assert.ok(hasWarning(r, 'hypo'));
  assert.ok(hasWarning(r, 'hypoBlocksIncrease'));
  const lunch = rec(r, 'bolusLunch'); // 夕食前 → 昼Bolus
  assert.equal(lunch.status, 'decrease');
  assert.equal(lunch.proposed, 3); // 4 の 10% = 0.4 → 最低 1 U
  assert.equal(lunch.reference, false);
  assert.equal(rec(r, 'basal').status, 'hold'); // 朝食前高値でも増量しない
  // 評価期間外の低血糖でも増量保留
  const r2 = run({ days: [[160, 110, 65, 120], [160, 110, 110, 120], [160, 110, 110, 120], [160, 110, 110, 120]] });
  assert.equal(r2.meta.evalDayLabels.length, 3);
  assert.equal(rec(r2, 'basal').status, 'hold');
  assert.ok(hasWarning(r2, 'hypoBlocksIncrease'));
});

test('14 54 mg/dL 未満の低血糖がある場合: 強調警告、20% 減量を参考提示', () => {
  const r = run({ basal: 20, days: [[50, 110, 110, 120], [110, 110, 110, 120], [110, 110, 110, 120]] });
  const w = r.warnings.find((x) => x.code === 'severeHypo');
  assert.ok(w);
  assert.equal(w.level, 'danger');
  const b = rec(r, 'basal');
  assert.equal(b.status, 'decrease');
  assert.equal(b.reference, true);
  assert.equal(b.proposed, 16); // 20 の 20% = 4
  assert.ok(b.reasons.some((x) => x.includes('個別評価を優先')));
  assert.equal(r.timepoints[0].judgment.severe, true);
  // 反復する低血糖 (同時点 2 回) も 20%
  const r2 = run({ basal: 20, days: [[65, 110, 110, 120], [66, 110, 110, 120], [110, 110, 110, 120]] });
  assert.equal(rec(r2, 'basal').proposed, 16);
  assert.equal(rec(r2, 'basal').reference, true);
});

test('15 300 mg/dL 以上の高血糖がある場合: 警告するが計算は停止しない。T1DM は 250 以上でケトン体評価', () => {
  const r = run({ days: [[310, 110, 110, 120], [170, 110, 110, 125], [170, 110, 110, 120]] });
  const w = r.warnings.find((x) => x.code === 'severeHyper');
  assert.ok(w && w.message.includes('DKA') && w.message.includes('投与忘れ') && w.message.includes('急性疾患'));
  assert.equal(r.computable, true);
  assert.notEqual(rec(r, 'basal').status, 'notEvaluable');
  assert.equal(r.timepoints[0].judgment.code, 'veryHigh');
  const t1 = run({ type: 'T1', days: [[260, 110, 110, 120], [120, 110, 110, 120], [120, 110, 110, 120]] });
  assert.ok(hasWarning(t1, 't1Ketone'));
  assert.equal(hasWarning(t1, 'severeHyper'), false);
  const t2 = run({ days: [[260, 110, 110, 120], [120, 110, 110, 120], [120, 110, 110, 120]] });
  assert.equal(hasWarning(t2, 't1Ketone'), false);
});

test('16 アウィクリ使用時の TDD 換算: 週投与量 ÷ 7 + Bolus、表示は U/週', () => {
  const r = run({ basalType: 'awiqli', awiqli: 140, days: repeat([110, 110, 110, 120], 3) });
  assert.equal(r.tdd.value, 32); // 140/7=20 + 12
  assert.equal(r.tdd.awiqliWeekly, 140);
  assert.equal(r.tdd.awiqliDailyEquivalentForTdd, 20);
  assert.equal(r.tdd.basalDaily, null);
  assert.equal(r.isf.value, 56.3); // 1800/32 = 56.25
  const b = rec(r, 'basal');
  assert.equal(b.unit, 'U/週');
  assert.equal(b.current, 140);
  const text = report.toPlainText(r);
  assert.ok(text.includes('140 U/週'));
  assert.ok(text.includes('TDD計算用の日換算値(投与量ではありません): 20 U/日相当'));
});

test('17 アウィクリの 10 U 刻み処理', () => {
  const bad = run({ basalType: 'awiqli', awiqli: 145, days: repeat([110, 110, 110, 120], 3) });
  assert.equal(rec(bad, 'basal').status, 'notEvaluable');
  assert.ok(bad.errors.some((e) => e.code === 'awiqliDose'));
  assert.deepEqual(dosing.awiqliAdjust(140, 20), { change: 20, proposed: 160 });
  assert.deepEqual(dosing.awiqliAdjust(60, 10), { change: 10, proposed: 70 });
  assert.deepEqual(dosing.awiqliAdjust(10, -20), { change: -10, proposed: 0 }); // 負にならない
  // 実際の提案値が 10 の倍数
  const dates = ['2026-11-20', '2026-11-21', '2026-11-22', '2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26'];
  const days = [110, 110, 150, 155, 160, 140, 140].map((f) => [f, 110, 110, 120]);
  const r = run({ basalType: 'awiqli', awiqli: 60, doseDay: 4, dates, days });
  const b = rec(r, 'basal');
  assert.equal(b.status, 'increase');
  assert.equal(b.proposed % 10, 0);
  assert.equal(b.proposed, 70); // 低用量 (<70 U/週) のため +10
});

test('18 アウィクリの投与日を考慮した評価: 投与日と前 2 日間の朝食前血糖で判定', () => {
  // 2026-11-24 は火曜。火曜投与 → 11/22・23・24 (150,155,160 平均155) を評価 → +20 U/週
  const dates = ['2026-11-20', '2026-11-21', '2026-11-22', '2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26'];
  const days = [110, 110, 150, 155, 160, 110, 110].map((f) => [f, 110, 110, 120]);
  const r = run({ basalType: 'awiqli', awiqli: 140, doseDay: 2, dates, days });
  const b = rec(r, 'basal');
  assert.equal(b.window.ok, true);
  assert.equal(b.window.doseDayLabel, '2026/11/24');
  assert.equal(b.window.mean, 155);
  assert.equal(b.status, 'increase');
  assert.equal(b.proposed, 160);
  // 評価期間 (直近3日) の朝食前平均は範囲内だが、投与日ウィンドウで判定している
  assert.ok(r.timepoints[0].stats.mean <= 130);
  // 木曜投与 → 11/24〜26 (160,110,110) は範囲内 → 維持
  const r2 = run({ basalType: 'awiqli', awiqli: 140, doseDay: 4, dates, days });
  assert.equal(rec(r2, 'basal').status, 'maintain');
  // 日付なし → 投与日を特定できず保留
  const r3 = run({ basalType: 'awiqli', awiqli: 140, doseDay: 2, days });
  assert.equal(rec(r3, 'basal').status, 'hold');
  assert.ok(rec(r3, 'basal').reasons.some((x) => x.includes('投与日を特定できません')));
  // 投与曜日未入力 → 保留
  const r4 = run({ basalType: 'awiqli', awiqli: 140, dates, days });
  assert.equal(rec(r4, 'basal').status, 'hold');
  // 初回投与・切替期間 → 保留
  const r5 = run({ basalType: 'awiqli', awiqli: 140, doseDay: 2, initialPhase: true, dates, days });
  assert.equal(rec(r5, 'basal').status, 'hold');
  // T1DM + アウィクリ → 数値の増減を提示しない
  const r6 = run({ type: 'T1', basalType: 'awiqli', awiqli: 140, doseDay: 2, dates, days });
  assert.equal(rec(r6, 'basal').status, 'hold');
  assert.ok(rec(r6, 'basal').reasons.some((x) => x.includes('低血糖リスク')));
  // 最低値が目標下限未満 (低血糖なし) → −10 U/週 参考、低血糖あり → −20 U/週 参考
  const lowDays = [110, 110, 120, 75, 125, 110, 110].map((f) => [f, 110, 110, 120]);
  const r7 = run({ basalType: 'awiqli', awiqli: 140, doseDay: 2, dates, days: lowDays });
  assert.equal(rec(r7, 'basal').status, 'decrease');
  assert.equal(rec(r7, 'basal').proposed, 130);
  assert.equal(rec(r7, 'basal').reference, true);
  const hypoDays = [110, 110, 120, 65, 125, 110, 110].map((f) => [f, 110, 110, 120]);
  const r8 = run({ basalType: 'awiqli', awiqli: 140, doseDay: 2, dates, days: hypoDays });
  assert.equal(rec(r8, 'basal').proposed, 120);
  // 調整間隔 7 日未満 → 増量保留
  const r9 = run({ basalType: 'awiqli', awiqli: 140, doseDay: 2, daysBasal: 6, dates, days });
  assert.equal(rec(r9, 'basal').status, 'hold');
});

test('19 T1DM で Basal が 0 U の場合: 通常の調整量算出を停止し警告', () => {
  const r = run({ type: 'T1', basalType: 'none', days: repeat([160, 170, 170, 200], 3) });
  assert.ok(r.errors.some((e) => e.code === 't1NoBasal'));
  assert.ok(r.warnings.some((w) => w.code === 't1NoBasal' && w.level === 'danger'));
  KEYS.forEach((k) => {
    const x = rec(r, k);
    assert.ok(x.status === 'notEvaluable' || x.status === 'notUsed', k);
    assert.equal(x.proposed, null);
  });
  const r2 = run({ type: 'T1', basalType: 'daily', basal: 0, days: repeat([160, 170, 170, 200], 3) });
  assert.ok(r2.errors.some((e) => e.code === 't1NoBasal'));
  assert.equal(rec(r2, 'bolusBreakfast').status, 'notEvaluable');
  // T1DM の Basal は 0 U になる減量を提示しない
  const r3 = run({ type: 'T1', basal: 1, days: [[60, 110, 110, 120], [110, 110, 110, 120], [110, 110, 110, 120]] });
  assert.equal(rec(r3, 'basal').status, 'hold');
  assert.equal(rec(r3, 'basal').proposed, null);
});

test('20 インスリン未投与の T2DM: 別モジュールで分類、体重入力時のみ参考範囲', () => {
  const base = { basalType: 'none', bolus: [0, 0, 0] };
  const r = run(Object.assign({}, base, { days: repeat([160, 120, 120, 130], 3) }));
  assert.equal(r.meta.isNaive, true);
  assert.equal(r.naive.classification.code, 'fasting');
  assert.equal(r.naive.showWeight, true);
  assert.equal(r.naive.weightRange, null); // 体重未入力 → 開始量を表示しない
  assert.equal(r.isf.value, 30);
  KEYS.forEach((k) => assert.equal(rec(r, k).status, 'notUsed'));
  const rw = run(Object.assign({}, base, { weight: 60, days: repeat([160, 120, 120, 130], 3) }));
  assert.deepEqual(rw.naive.weightRange, { weight: 60, min: 6, max: 12 });
  assert.ok(rw.naive.awiqliReference.includes('70 U/週以下'));
  const ov = run(Object.assign({}, base, { days: repeat([160, 170, 170, 180], 3) }));
  assert.equal(ov.naive.classification.code, 'overall');
  const pp = run(Object.assign({}, base, { weight: 60, days: repeat([110, 170, 120, 130], 3) }));
  assert.equal(pp.naive.classification.code, 'postprandial');
  assert.equal(pp.naive.showWeight, false);
  assert.equal(pp.naive.weightRange, null);
  // 低血糖があれば参考範囲も表示しない
  const hy = run(Object.assign({}, base, { weight: 60, days: [[160, 65, 120, 130], [160, 120, 120, 130], [160, 120, 120, 130]] }));
  assert.equal(hy.naive.weightRange, null);
});

test('21 インスリン未投与の T1DM: 開始量を提案せず基礎インスリン欠如を警告', () => {
  const r = run({ type: 'T1', basalType: 'none', bolus: [0, 0, 0], weight: 60, days: repeat([160, 170, 170, 180], 3) });
  assert.equal(r.naive.type, 'T1');
  assert.equal(r.naive.weightRange, null);
  assert.ok(r.warnings.some((w) => w.code === 't1NoBasal' && w.level === 'danger'));
  KEYS.forEach((k) => assert.equal(rec(r, k).proposed, null));
});

test('22 欠測値が存在する場合: 集計から除外し、欠測区間は変動を計算しない', () => {
  const r = run({ days: [[160, '', 110, 120], [165, 110, 110, ''], [170, 110, 110, 120]] });
  assert.equal(r.timepoints[1].stats.n, 2);
  assert.equal(r.timepoints[3].stats.n, 2);
  assert.equal(r.deltas[0].n, 2); // 朝食後: 1日目は昼食前欠測
  assert.equal(r.deltas[3].n, 1); // 夜間: 2日目眠前欠測 → 1組のみ
  const b = rec(r, 'basal');
  assert.equal(b.status, 'hold'); // 夜間ペア 2 組未満 → データ不足
  assert.ok(b.reasons.some((x) => x.includes('データ不足')));
  // 日付付きで暦日が連続しない場合は夜間ペアにしない
  const r2 = run({ dates: ['2026/11/1', '2026/11/2', '2026/11/5'], period: 'all', days: repeat([160, 110, 110, 120], 3) });
  assert.equal(r2.deltas[3].n, 1);
});

test('23 HI・LO が存在する場合: 数値に変換せず、増量保留、再確認を促す', () => {
  assert.equal(parse.parseGlucoseCell('HI').kind, 'HI');
  assert.equal(parse.parseGlucoseCell('lo').kind, 'LO');
  assert.equal(parse.parseGlucoseCell('HI').value, undefined);
  const r = run({ days: [[160, 'HI', 110, 120], [165, 110, 110, 125], [170, 110, 110, 120]] });
  assert.equal(r.timepoints[1].stats.n, 2);
  assert.equal(r.timepoints[1].stats.hiCount, 1);
  assert.equal(r.timepoints[1].stats.max, 110); // HI は最大値に含めない
  assert.equal(rec(r, 'basal').status, 'hold');
  assert.ok(hasWarning(r, 'hi'));
  assert.equal(r.series[0].cells[1].kind, 'HI');
  assert.equal(r.series[0].cells[1].value, null);
  const r2 = run({ basal: 20, days: [['LO', 110, 110, 120], [110, 110, 110, 125], [110, 110, 110, 120]] });
  assert.ok(hasWarning(r2, 'lo'));
  assert.equal(rec(r2, 'basal').status, 'decrease');
  assert.equal(rec(r2, 'basal').reference, true); // LO は重度扱い → 20%
  assert.equal(r2.timepoints[0].judgment.code, 'hypo');
});

test('24 1日分のみ入力した場合: 参考評価、数値による増量提案なし、減量は表示', () => {
  const r = run({ days: [[180, 110, 110, 120]] });
  assert.equal(r.meta.referenceOnly, true);
  assert.equal(r.meta.dataDays, 1);
  assert.equal(rec(r, 'basal').status, 'hold');
  assert.ok(hasWarning(r, 'referenceOnly'));
  const r2 = run({ days: [[60, 170, 110, 120]] });
  assert.equal(rec(r2, 'basal').status, 'decrease');
  assert.equal(rec(r2, 'bolusBreakfast').status, 'hold');
});

test('25 成人・高齢者プリセット切り替え', () => {
  const adult = analyzer.getPresetTargets('adult');
  const elderly = analyzer.getPresetTargets('elderly');
  assert.deepEqual(adult.fasting, { lower: '80', upper: '130' });
  assert.deepEqual(adult.bedtime, { lower: '100', upper: '150' });
  assert.deepEqual(elderly.preDinner, { lower: '100', upper: '180' });
  assert.deepEqual(elderly.bedtime, { lower: '110', upper: '200' });
  const days = [[160, 120, 120, 140], [165, 120, 120, 140], [160, 120, 120, 140]];
  assert.equal(rec(run({ preset: 'adult', days }), 'basal').status, 'increase');
  const e = run({ preset: 'elderly', days });
  assert.equal(rec(e, 'basal').status, 'maintain');
  assert.deepEqual(e.timepoints[0].target, { lower: 100, upper: 180 });
  assert.equal(analyzer.createDefaultState().preset, 'adult');
});

test('26 目標範囲の手動変更: 判定に反映、逆転・不正は計算不能', () => {
  const days = repeat([160, 120, 120, 140], 3);
  const r = run({ targets: { fasting: { lower: '80', upper: '170' } }, days });
  assert.equal(rec(r, 'basal').status, 'maintain');
  assert.deepEqual(r.timepoints[0].target, { lower: 80, upper: 170 });
  const inv = run({ targets: { fasting: { lower: '150', upper: '100' } }, days });
  assert.ok(inv.errors.some((e) => e.code === 'target_fasting' && e.message.includes('逆転')));
  assert.equal(inv.timepoints[0].judgment.code, 'notEvaluable');
  assert.equal(rec(inv, 'basal').status, 'notEvaluable');
  const eq = run({ targets: { preLunch: { lower: '120', upper: '120' } }, days });
  assert.equal(rec(eq, 'bolusBreakfast').status, 'notEvaluable');
  const blank = run({ targets: { bedtime: { lower: '', upper: '150' } }, days });
  assert.ok(blank.errors.some((e) => e.code === 'target_bedtime'));
});

test('27 投与量調整間隔が不足している場合: 通常増量を保留 (未入力も保留)', () => {
  const days = repeat([160, 110, 110, 120], 3);
  const short = run({ daysBasal: 2, days });
  assert.equal(rec(short, 'basal').status, 'hold');
  assert.ok(rec(short, 'basal').reasons.some((x) => x.includes('調整間隔')));
  const blank = run({ daysBasal: '', days });
  assert.equal(rec(blank, 'basal').status, 'hold');
  assert.ok(rec(blank, 'basal').reasons.some((x) => x.includes('未入力')));
  assert.equal(rec(run({ daysBasal: 3, days }), 'basal').status, 'increase');
  const bolusShort = run({ daysBolus: 1, days: repeat([110, 170, 110, 120], 3) });
  assert.equal(rec(bolusShort, 'bolusBreakfast').status, 'hold');
  // 低血糖による減量は調整間隔に関係なく表示
  const hypo = run({ daysBasal: 1, days: [[60, 110, 110, 120], [110, 110, 110, 120], [110, 110, 110, 120]] });
  assert.equal(rec(hypo, 'basal').status, 'decrease');
  assert.ok(hasWarning(hypo, 'hypo'));
});

test('28 端数処理: 過剰調整を避ける方向、変更時は最低 1 U、負にならない', () => {
  // 持効型
  assert.equal(dosing.basalIncrement(1), 1);
  assert.equal(dosing.basalIncrement(9), 1);
  assert.equal(dosing.basalIncrement(10), 2);
  assert.equal(dosing.basalIncrement(20), 2);
  assert.equal(dosing.basalIncrement(21), 2); // 2.1 → 2
  assert.equal(dosing.basalIncrement(29), 2); // 2.9 → 2
  assert.equal(dosing.basalIncrement(30), 3);
  assert.equal(dosing.basalIncrement(0), null);
  // 超速効型
  assert.equal(dosing.bolusIncrement(9), 1);
  assert.equal(dosing.bolusIncrement(10), 1);
  assert.equal(dosing.bolusIncrement(19), 1);
  assert.equal(dosing.bolusIncrement(25), 2);
  // 減量
  assert.deepEqual(dosing.reduceByPercent(8, 10), { change: -1, proposed: 7 });
  assert.deepEqual(dosing.reduceByPercent(25, 10), { change: -2, proposed: 23 });
  assert.deepEqual(dosing.reduceByPercent(12, 20), { change: -2, proposed: 10 });
  assert.deepEqual(dosing.reduceByPercent(3, 20), { change: -1, proposed: 2 });
  assert.deepEqual(dosing.reduceByPercent(1, 10), { change: -1, proposed: 0 });
  assert.equal(dosing.reduceByPercent(0, 10), null);
  // 結果は整数
  const r = run({ basal: 27, days: repeat([160, 110, 110, 120], 3) });
  assert.equal(rec(r, 'basal').proposed, 29);
  assert.ok(Number.isInteger(rec(r, 'basal').proposed));
});

test('29 不正入力: 0・負数・非数値・範囲外は不正として警告し、増量を保留', () => {
  assert.equal(parse.parseGlucoseCell('0').kind, 'invalid');
  assert.equal(parse.parseGlucoseCell('-5').kind, 'invalid');
  assert.equal(parse.parseGlucoseCell('abc').kind, 'invalid');
  assert.equal(parse.parseGlucoseCell('12a').kind, 'invalid');
  assert.equal(parse.parseGlucoseCell('15').kind, 'invalid');
  assert.equal(parse.parseGlucoseCell('900').kind, 'invalid');
  assert.equal(parse.parseGlucoseCell('NaN').kind, 'invalid');
  assert.equal(parse.parseGlucoseCell('Infinity').kind, 'invalid');
  assert.deepEqual(parse.parseGlucoseCell('１２０'), { kind: 'value', value: 120, raw: '１２０' }); // 全角
  assert.equal(parse.parseGlucoseCell(' 98 ').value, 98);
  assert.equal(parse.parseGlucoseCell('650').confirm, true);
  assert.equal(parse.parseGlucoseCell('').kind, 'empty');
  const r = run({ days: [[160, 110, 110, 120], [165, '0', 110, 125], [170, 110, 110, 120]] });
  assert.ok(hasWarning(r, 'invalidGlucose'));
  assert.equal(r.timepoints[1].stats.n, 2);
  assert.equal(rec(r, 'basal').status, 'hold');
  // 投与量の不正
  const d1 = run({ bolus: ['abc', 4, 4], days: repeat([110, 110, 110, 120], 3) });
  assert.ok(d1.errors.some((e) => e.code === 'bolusDose0'));
  assert.equal(rec(d1, 'bolusBreakfast').status, 'notEvaluable');
  assert.equal(d1.tdd.value, null);
  const d2 = run({ basal: -3, days: repeat([110, 110, 110, 120], 3) });
  assert.equal(rec(d2, 'basal').status, 'notEvaluable');
  const d3 = run({ basal: 4.5, days: repeat([110, 110, 110, 120], 3) });
  assert.equal(rec(d3, 'basal').status, 'notEvaluable');
  const d4 = run({ basal: '', days: repeat([110, 110, 110, 120], 3) });
  assert.ok(d4.errors.some((e) => e.code === 'basalDose'));
  // 異常に大きい投与量は確認警告 (ブロックしない)
  const big = run({ basal: 150, days: repeat([110, 110, 110, 120], 3) });
  assert.ok(hasWarning(big, 'largeBasal'));
  assert.equal(rec(big, 'basal').status, 'maintain');
  // ISF 手動入力の不正 → 推定値を使用
  const isf = run({ isf: 'x', days: repeat([110, 110, 110, 120], 3) });
  assert.ok(hasWarning(isf, 'isfInvalid'));
  assert.equal(isf.isf.value, 75); // 1800/24
  // 不正な日付
  const dt = run({ dates: ['2026/13/40', '', ''], days: repeat([110, 110, 110, 120], 3) });
  assert.ok(hasWarning(dt, 'invalidDate'));
  // 結果に NaN / Infinity が含まれない
  const json = JSON.stringify(run({ days: [['abc', '', 'HI', 'LO']] }));
  assert.ok(!json.includes('NaN') && !json.includes('Infinity'));
});

test('30 全データのリセット: createDefaultState は毎回新しい初期状態を返し、UI のリセットはこれを使用する', () => {
  const a = analyzer.createDefaultState();
  const b = analyzer.createDefaultState();
  assert.notEqual(a, b);
  assert.notEqual(a.rows, b.rows);
  assert.notEqual(a.targets.fasting, b.targets.fasting);
  a.rows[0].values[0] = '999';
  a.targets.fasting.upper = '1';
  a.bolus.breakfast = '50';
  assert.equal(b.rows[0].values[0], '');
  assert.equal(analyzer.createDefaultState().targets.fasting.upper, '130');
  assert.equal(analyzer.createDefaultState().bolus.breakfast, '0');
  assert.equal(b.rows.length, config.DEFAULT_ROWS);
  assert.equal(b.diabetesType, 'T2');
  assert.equal(b.basalType, 'none');
  assert.equal(b.evalPeriod, '3');
  assert.equal(b.weight, '');
  assert.equal(b.isfOverride, '');
  assert.equal(b.irregularities, false);
  b.rows.forEach((row) => {
    assert.equal(row.date, '');
    assert.deepEqual(row.values, ['', '', '', '']);
  });
  // UI のリセット処理が createDefaultState を使用している (ソース確認)
  const appSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', 'app.js'), 'utf8');
  const resetFn = appSrc.slice(appSrc.indexOf('function resetAll'), appSrc.indexOf('function init'));
  assert.ok(resetFn.includes('applyState(analyzer.createDefaultState())'));
  assert.ok(resetFn.includes('confirm('));
  // 初期状態での解析はエラー (データなし) で、数値提案を出さない
  const r = analyzer.analyze(analyzer.createDefaultState());
  assert.ok(r.errors.some((e) => e.code === 'noData'));
  r.recommendations.forEach((x) => assert.equal(x.proposed, null));
});

test('31 外部ネットワーク通信が発生しないこと (通信 API・外部 URL・ストレージ API を含まない)', () => {
  const root = path.join(__dirname, '..');
  const files = [];
  (function walk(dir) {
    fs.readdirSync(dir, { withFileTypes: true }).forEach((d) => {
      const p = path.join(dir, d.name);
      if (d.isDirectory()) walk(p);
      else if (/\.js$/.test(d.name)) files.push(p);
    });
  })(path.join(root, 'src'));
  files.push(path.join(root, 'index.html'), path.join(root, 'styles.css'));
  assert.ok(files.length >= 10);
  const forbidden = [
    /\bfetch\s*\(/,
    /XMLHttpRequest/,
    /WebSocket/,
    /EventSource/,
    /sendBeacon/,
    /RTCPeerConnection/,
    /importScripts/,
    /navigator\.serviceWorker/,
    /localStorage/,
    /sessionStorage/,
    /indexedDB/i,
    /document\.cookie/,
    /@import/,
    /url\s*\(\s*['"]?(https?:)?\/\//i,
    /<link[^>]+href=["']?(https?:)?\/\//i,
    /<script[^>]+src=["']?(https?:)?\/\//i,
    /<(img|iframe|object|embed|form|audio|video|source)\b[^>]*(src|href|action|data)=["']?(https?:)?\/\//i
  ];
  files.forEach((f) => {
    const src = fs.readFileSync(f, 'utf8');
    forbidden.forEach((re) => assert.ok(!re.test(src), path.relative(root, f) + ' contains ' + re));
    // http(s):// の出現は SVG 名前空間 URI (通信しない識別子) のみ許可
    const urls = src.match(/https?:\/\/[^\s'"<>)]*/g) || [];
    urls.forEach((u) => assert.equal(u, 'http://www.w3.org/2000/svg', path.relative(root, f) + ' contains URL ' + u));
  });
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  assert.ok(html.includes("connect-src 'none'"));
  assert.ok(html.includes("default-src 'none'"));
  // インラインスクリプト・インラインイベントハンドラなし
  assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/i.test(html));
  assert.ok(!/\son[a-z]+\s*=/i.test(html));
  // innerHTML / outerHTML / insertAdjacentHTML / document.write / eval を使用しない
  files.forEach((f) => {
    const src = fs.readFileSync(f, 'utf8');
    assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\s*\(|new Function/.test(src), f);
  });
});
