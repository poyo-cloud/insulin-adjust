/**
 * レビュー指摘への対応テスト (v1.1.0): 境界値・回帰テスト・医師確認済み判断 D1〜D3 (架空データのみ)
 * 既定: T2DM・成人目標・持効型 12 U/日・Bolus 4/4/4 U・経過日数 7 日・評価期間 3 日
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { run, rec, hasWarning, repeat } = require('./helpers.js');
const parse = require('../src/logic/parse.js');
const engine = require('../src/logic/engine.js');

const DATES = ['2026-11-20', '2026-11-21', '2026-11-22', '2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26'];
/** アウィクリ用: 火曜投与 (2026-11-24 が火曜)、朝食前 [110,110,a,b,c,110,110] */
function awq(o) {
  const f = o.fasting || [110, 110, o.a, o.b, o.c, 110, 110];
  const bed = o.bedtime === undefined ? 120 : o.bedtime;
  return run(Object.assign({ basalType: 'awiqli', awiqli: 140, doseDay: 2, daysBasal: 7, dates: DATES, days: f.map((x) => [x, 110, 110, bed]) }, o.extra || {}));
}
/** @param {any} r */
function holdReasons(r) {
  return r.reasons.filter((x) => /保留|行いません/.test(x));
}

// ---------------------------------------------------------------- Bolus 境界
test('Bolus 境界: 食前上限ちょうど・+1、食前下限ちょうど・−1、すべて上限ちょうど', () => {
  assert.equal(rec(run({ days: repeat([110, 130, 155, 120], 3) }), 'bolusLunch').proposed, 5);
  assert.equal(rec(run({ days: repeat([110, 130, 155, 120], 3) }), 'bolusLunch').status, 'increase');
  const c = run({ days: repeat([110, 131, 156, 120], 3) });
  assert.equal(rec(c, 'bolusLunch').status, 'hold');
  assert.ok(rec(c, 'bolusLunch').reasons.some((x) => x.includes('持ち越し')));
  const lo = run({ days: repeat([110, 80, 170, 120], 3) });
  assert.equal(rec(lo, 'bolusLunch').status, 'increase');
  assert.equal(rec(lo, 'bolusLunch').proposed, 5);
  const lo2 = run({ days: repeat([110, 79, 170, 120], 3) });
  assert.equal(rec(lo2, 'bolusLunch').status, 'hold');
  assert.equal(rec(lo2, 'bolusBreakfast').status, 'decrease');
  assert.equal(rec(lo2, 'bolusBreakfast').proposed, 3);
  const eq = run({ days: repeat([110, 130, 130, 150], 3) });
  ['bolusBreakfast', 'bolusLunch', 'bolusDinner'].forEach((k) => assert.equal(rec(eq, k).status, 'maintain', k));
});

test('Bolus 著明な低下 (−50 ちょうど) と持ち越し (−49) の理由は区別できる', () => {
  const drop = rec(run({ days: repeat([110, 250, 200, 120], 3) }), 'bolusLunch');
  assert.equal(drop.status, 'hold');
  assert.ok(drop.reasons.some((x) => x.includes('著明な血糖低下')));
  assert.ok(!drop.reasons.some((x) => x.includes('持ち越し')));
  const carry = rec(run({ days: repeat([110, 250, 201, 120], 3) }), 'bolusLunch');
  assert.equal(carry.status, 'hold');
  assert.ok(carry.reasons.some((x) => x.includes('持ち越し')));
  assert.ok(!carry.reasons.some((x) => x.includes('著明な血糖低下')));
});

// ---------------------------------------------------------------- 低血糖・高血糖の境界
test('低血糖の境界: 70 / 69 / 54 / 53', () => {
  const mk = (x) => run({ days: [[160, 110, x, 120], [160, 110, 110, 120], [160, 110, 110, 120]] });
  const r70 = mk(70);
  assert.equal(hasWarning(r70, 'hypo'), false);
  assert.equal(rec(r70, 'basal').status, 'increase');
  assert.equal(rec(r70, 'basal').proposed, 14);
  const r69 = mk(69);
  assert.ok(hasWarning(r69, 'hypo'));
  assert.equal(rec(r69, 'basal').status, 'hold');
  assert.equal(rec(r69, 'bolusLunch').status, 'decrease');
  assert.equal(rec(r69, 'bolusLunch').proposed, 3);
  assert.equal(rec(r69, 'bolusLunch').reference, false);
  const r54 = mk(54);
  assert.equal(hasWarning(r54, 'severeHypo'), false);
  assert.ok(hasWarning(r54, 'hypo'));
  const r53 = mk(53);
  assert.ok(hasWarning(r53, 'severeHypo'));
  assert.equal(rec(r53, 'bolusLunch').proposed, 3);
  assert.equal(rec(r53, 'bolusLunch').reference, true);
});

test('高血糖の境界: 300 / 299、T1DM ケトン 250 / 249', () => {
  const r300 = run({ days: [[300, 110, 110, 120], [170, 110, 110, 120], [170, 110, 110, 120]] });
  assert.ok(hasWarning(r300, 'severeHyper'));
  assert.equal(r300.timepoints[0].judgment.code, 'veryHigh');
  assert.equal(r300.computable, true);
  assert.notEqual(rec(r300, 'basal').status, 'notEvaluable');
  const r299 = run({ days: [[299, 110, 110, 120], [170, 110, 110, 120], [170, 110, 110, 120]] });
  assert.equal(hasWarning(r299, 'severeHyper'), false);
  assert.equal(r299.timepoints[0].judgment.code, 'high');
  const t250 = run({ type: 'T1', days: [[250, 110, 110, 120], [120, 110, 110, 120], [120, 110, 110, 120]] });
  assert.ok(hasWarning(t250, 't1Ketone'));
  const t249 = run({ type: 'T1', days: [[249, 110, 110, 120], [120, 110, 110, 120], [120, 110, 110, 120]] });
  assert.equal(hasWarning(t249, 't1Ketone'), false);
});

// ---------------------------------------------------------------- アウィクリ境界
test('アウィクリ増量幅の境界', () => {
  assert.equal(rec(awq({ a: 145, b: 150, c: 155 }), 'basal').proposed, 160); // 逸脱 20 → +20
  assert.equal(rec(awq({ a: 144, b: 150, c: 155 }), 'basal').proposed, 150); // 逸脱 19.7 → +10
  assert.equal(rec(awq({ a: 150, b: 155, c: 160, extra: { awiqli: 70 } }), 'basal').proposed, 90); // 70 は低用量でない
  assert.equal(rec(awq({ a: 150, b: 155, c: 160, extra: { awiqli: 60 } }), 'basal').proposed, 70); // 低用量
  assert.equal(rec(awq({ a: 130, b: 130, c: 130 }), 'basal').status, 'maintain');
  assert.equal(rec(awq({ a: 80, b: 90, c: 100 }), 'basal').status, 'maintain'); // 最低 = 下限
  const ov = rec(awq({ a: 145, b: 150, c: 155, bedtime: 215 }), 'basal');
  assert.equal(ov.status, 'hold'); // 夜間 −105
  assert.equal(rec(awq({ a: 145, b: 150, c: 155, extra: { awiqli: 0 } }), 'basal').status, 'notUsed');
  assert.equal(rec(awq({ a: 145, b: 150, c: 155, extra: { awiqli: 5 } }), 'basal').status, 'notEvaluable');
  assert.equal(rec(awq({ a: 145, b: 150, c: 155, extra: { awiqli: -10 } }), 'basal').status, 'notEvaluable');
});

test('アウィクリのウィンドウ: 件数不足・一部欠測・年なし・非朝食前低血糖・ウィンドウ外の朝食前低血糖', () => {
  const n1 = rec(awq({ a: '', b: '', c: 160 }), 'basal');
  assert.equal(n1.status, 'hold');
  const miss = rec(awq({ a: 150, b: '', c: 160 }), 'basal');
  assert.equal(miss.status, 'increase');
  assert.equal(miss.proposed, 160);
  const noYear = rec(awq({ a: 150, b: 155, c: 160, extra: { dates: DATES.map((d) => d.slice(5).replace('-', '/')) } }), 'basal');
  assert.equal(noYear.status, 'hold');
  // 昼食前の低血糖 → 全増量保留 (減量ではない)
  const nf = run({ basalType: 'awiqli', awiqli: 140, doseDay: 2, daysBasal: 7, dates: DATES, days: [110, 110, 150, 155, 160, 110, 110].map((f, i) => [f, i === 1 ? 65 : 110, 110, 120]) });
  assert.equal(rec(nf, 'basal').status, 'hold');
  // ウィンドウ外 (11/20) の朝食前低血糖 → −20 U/週 参考 (低血糖は全入力データで確認する設計のため v1.0 と同じ期待値)
  const out = rec(awq({ fasting: [65, 110, 150, 155, 160, 110, 110] }), 'basal');
  assert.equal(out.status, 'decrease');
  assert.equal(out.proposed, 120);
  assert.equal(out.reference, true);
});

test('アウィクリ: 14日分・複数の火曜 → 常に最新の火曜のウィンドウを使う (両方向)', () => {
  const dates = [];
  for (let d = 13; d <= 26; d++) dates.push('2026-11-' + d);
  // 11/17 (火) と 11/24 (火)
  const mk = (oldHigh) =>
    run({
      basalType: 'awiqli',
      awiqli: 140,
      doseDay: 2,
      daysBasal: 14,
      period: 'all',
      dates,
      days: dates.map((d) => {
        const day = Number(d.slice(-2));
        const inOld = day >= 15 && day <= 17;
        const inNew = day >= 22 && day <= 24;
        const f = (oldHigh ? inOld : inNew) ? 155 : 110;
        return [f, 110, 110, 120];
      })
    });
  const latestHigh = rec(mk(false), 'basal');
  assert.equal(latestHigh.window.doseDayLabel, '2026/11/24');
  assert.equal(latestHigh.status, 'increase');
  const oldHigh = rec(mk(true), 'basal');
  assert.equal(oldHigh.window.doseDayLabel, '2026/11/24');
  assert.equal(oldHigh.status, 'maintain');
});

// ---------------------------------------------------------------- 夜間
test('夜間平均ちょうど −50 (−40 と −60 の組) → 保留', () => {
  const r = run({ days: [[160, 110, 110, 200], [160, 110, 110, 220], [160, 110, 110, 120]] });
  assert.deepEqual(r.deltas[3].pairs.map((p) => p.delta), [-40, -60]);
  assert.equal(r.deltas[3].mean, -50);
  assert.equal(rec(r, 'basal').status, 'hold');
  assert.ok(rec(r, 'basal').reasons.some((x) => x.includes('夜間の平均血糖変動')));
});

test('D2: 夜間平均は −40 でも、1組が −120 なら Basal 増量を保留', () => {
  const r = run({ days: [[160, 110, 110, 280], [160, 110, 110, 120], [160, 110, 110, 120]] });
  assert.deepEqual(r.deltas[3].pairs.map((p) => p.delta), [-120, 40]);
  assert.equal(r.deltas[3].mean, -40);
  const b = rec(r, 'basal');
  assert.equal(b.status, 'hold');
  assert.ok(b.reasons.some((x) => x.includes('示した組')));
  assert.ok(!b.reasons.some((x) => x.includes('夜間の平均血糖変動')));
  // アウィクリでも同様
  const a = awq({ fasting: [110, 110, 150, 155, 160, 110, 110], bedtime: 120 });
  assert.equal(rec(a, 'basal').status, 'increase');
  const days = [110, 110, 150, 155, 160, 110, 110].map((f, i) => [f, 110, 110, i === 2 ? 230 : 120]); // 11/22 眠前 230 → 11/23 155: −75
  const a2 = run({ basalType: 'awiqli', awiqli: 140, doseDay: 2, daysBasal: 7, dates: DATES, days });
  assert.equal(rec(a2, 'basal').status, 'hold');
});

// ---------------------------------------------------------------- 仕様 §16 の追加観点
test('13 (追加) 評価期間外の低血糖は Bolus 増量も保留する', () => {
  const r = run({ days: [[110, 110, 65, 120], [110, 170, 110, 120], [110, 170, 110, 120], [110, 170, 110, 120]] });
  assert.equal(r.meta.evalDayLabels.length, 3);
  assert.equal(rec(r, 'bolusBreakfast').status, 'hold');
  assert.ok(rec(r, 'bolusBreakfast').reasons.some((x) => x.includes('低血糖')));
});

test('23 (追加) HI は Bolus 増量も保留、HI/LO の表記ゆれ', () => {
  const r = run({ days: [[110, 170, 'HI', 120], [110, 170, 110, 120], [110, 170, 110, 120]] });
  assert.equal(rec(r, 'bolusBreakfast').status, 'hold');
  ['hi', 'Hi', 'ＨＩ', 'high'].forEach((x) => assert.equal(parse.parseGlucoseCell(x).kind, 'HI', x));
  ['low', ' LO ', 'Lo', 'ＬＯ'].forEach((x) => assert.equal(parse.parseGlucoseCell(x).kind, 'LO', x));
});

test('24 (追加) 2日分: 参考評価のみが保留理由', () => {
  const r = run({ days: repeat([110, 170, 110, 120], 2) });
  assert.equal(r.meta.referenceOnly, true);
  const bf = rec(r, 'bolusBreakfast');
  assert.equal(bf.status, 'hold');
  const hr = holdReasons(bf);
  assert.equal(hr.length, 1);
  assert.ok(hr[0].includes('1〜2 日分のみ(参考評価)'));
});

test('25 (追加) 高齢者プリセットの下限で減量', () => {
  const days = repeat([95, 120, 120, 140], 3);
  assert.equal(rec(run({ preset: 'adult', days }), 'basal').status, 'maintain');
  const e = rec(run({ preset: 'elderly', days }), 'basal');
  assert.equal(e.status, 'decrease');
  assert.equal(e.proposed, 11);
});

test('26 (追加) 手動で下限を上げると減量', () => {
  const r = rec(run({ targets: { fasting: { lower: '120', upper: '170' } }, days: repeat([110, 120, 120, 140], 3) }), 'basal');
  assert.equal(r.status, 'decrease');
  assert.equal(r.proposed, 11);
});

test('27 (追加) Bolus 経過日数 2/3、不正な経過日数、アウィクリ 6/7 日', () => {
  const days = repeat([110, 170, 110, 120], 3);
  assert.equal(rec(run({ daysBolus: 2, days }), 'bolusBreakfast').status, 'hold');
  assert.equal(rec(run({ daysBolus: 3, days }), 'bolusBreakfast').status, 'increase');
  const bad = run({ daysBolus: 'abc', days });
  assert.equal(rec(bad, 'bolusBreakfast').status, 'hold');
  assert.ok(rec(bad, 'bolusBreakfast').reasons.some((x) => x.includes('不正')));
  assert.ok(hasWarning(bad, 'daysBolus'));
  assert.equal(rec(awq({ a: 150, b: 155, c: 160, extra: { daysBasal: 6 } }), 'basal').status, 'hold');
  assert.equal(rec(awq({ a: 150, b: 155, c: 160, extra: { daysBasal: 7 } }), 'basal').status, 'increase');
});

test('28 (追加) bolusIncrement(1)=1, bolusIncrement(0)=null', () => {
  const dosing = require('../src/logic/dosing.js');
  assert.equal(dosing.bolusIncrement(1), 1);
  assert.equal(dosing.bolusIncrement(0), null);
});

test('29 (追加) 血糖の妥当範囲の境界 19/20, 600/601, 800/801', () => {
  assert.equal(parse.parseGlucoseCell('19').kind, 'invalid');
  assert.equal(parse.parseGlucoseCell('20').kind, 'value');
  assert.equal(parse.parseGlucoseCell('600').confirm, undefined);
  assert.equal(parse.parseGlucoseCell('601').confirm, true);
  assert.equal(parse.parseGlucoseCell('800').kind, 'value');
  assert.equal(parse.parseGlucoseCell('801').kind, 'invalid');
});

// ---------------------------------------------------------------- A: 安全性バグの回帰テスト
test('A1 回帰: 日付が一部のみの場合も空行を欠測日として保持し、離れた日を夜間ペアにしない', () => {
  const r = run({
    period: 'all',
    basal: 10,
    daysBasal: 5,
    dates: ['', '', '', '', '2026/11/30'],
    days: [[180, 120, 120, 100], ['', '', '', ''], [180, 120, 120, 120], [180, 120, 120, 120], [180, 120, 120, 120]]
  });
  assert.equal(r.meta.dateMode, 'partial');
  assert.equal(r.deltas[3].n, 1);
  assert.notEqual(rec(r, 'basal').status, 'increase');
  assert.equal(rec(r, 'basal').proposed, null);
});

test('A2 回帰: 日付が逆順・解釈不能な日付 → 警告し全増量を保留。日付のみの場合は日付順に並べ替え', () => {
  const desc = run({ dates: ['11/30', '11/29', '11/28', '', ''], days: repeat([180, 120, 120, 120], 5) });
  assert.ok(hasWarning(desc, 'dateOrder'));
  assert.equal(rec(desc, 'basal').status, 'hold');
  // 月をまたぐ逆順 (12/1 → 11/30) を年またぎと誤認しない
  const desc2 = run({ period: 'all', dates: ['12/2', '12/1', '11/30'], days: repeat([180, 120, 120, 120], 3) });
  assert.ok(hasWarning(desc2, 'dateOrder'));
  assert.equal(rec(desc2, 'basal').status, 'hold');
  // 全行日付あり・逆順 → 並べ替えて最新を正しく選び、増量は保留
  const full = run({ dates: ['2026/11/5', '2026/11/4', '2026/11/3', '2026/11/2', '2026/11/1'], days: [[110, 110, 110, 120], [110, 110, 110, 120], [110, 110, 110, 120], [220, 110, 110, 120], [220, 110, 110, 120]] });
  assert.deepEqual(full.meta.evalDayLabels, ['2026/11/3', '2026/11/4', '2026/11/5']);
  assert.equal(full.timepoints[0].stats.mean, 110);
  assert.ok(hasWarning(full, 'dateOrder'));
  // 解釈できない日付
  const inv = run({ dates: ['2026/02/30', '', ''], days: repeat([180, 120, 120, 120], 3) });
  assert.ok(hasWarning(inv, 'invalidDate'));
  assert.equal(rec(inv, 'basal').status, 'hold');
  // 年またぎ 12/31 → 1/1 は正しい順序として扱う
  const ny = run({ dates: ['12/30', '12/31', '1/1'], days: repeat([180, 120, 120, 120], 3) });
  assert.equal(hasWarning(ny, 'dateOrder'), false);
  assert.equal(rec(ny, 'basal').status, 'increase');
});

test('A3 回帰: 投与量入力に不備があれば数値提案を一切出さない', () => {
  const r = run({ type: 'T1', basal: '', bolus: [5, 4, 4], days: repeat([120, 200, 120, 120], 3) });
  assert.ok(r.errors.length > 0);
  r.recommendations.forEach((x) => {
    assert.ok(x.status === 'hold' || x.status === 'notEvaluable' || x.status === 'notUsed', x.key + ':' + x.status);
    assert.equal(x.proposed, null);
    assert.equal(x.change, null);
  });
  // 低血糖による減量も数値を出さない (警告は残る)
  const r2 = run({ basal: 12, bolus: [4, 'x', 4], days: [[60, 110, 110, 120], [110, 110, 110, 120], [110, 110, 110, 120]] });
  assert.equal(rec(r2, 'basal').status, 'hold');
  assert.equal(rec(r2, 'basal').proposed, null);
  assert.ok(hasWarning(r2, 'hypo'));
  // 目標範囲の不備 (計算不能) でも維持・増減の数値を出さない
  const r3 = run({ targets: { bedtime: { lower: '', upper: '150' } }, days: repeat([160, 110, 110, 120], 3) });
  r3.recommendations.forEach((x) => assert.equal(x.proposed, null, x.key));
});

test('A4 回帰: 現在量に変更後のデータのみで評価する', () => {
  const days = [...repeat([220, 110, 110, 120], 4), ...repeat([125, 110, 110, 120], 3)];
  const r = run({ period: '7', daysBasal: 3, days });
  assert.equal(rec(r, 'basal').status, 'maintain');
  // 評価表 (評価期間 7 日) は従来どおり全7日
  assert.equal(r.timepoints[0].stats.n, 7);
  // 経過日数が長ければ 7 日で評価 → 増量
  assert.equal(rec(run({ period: '7', daysBasal: 7, days }), 'basal').status, 'increase');
  // Bolus も同様
  const bd = [...repeat([110, 200, 110, 120], 4), ...repeat([110, 120, 110, 120], 3)];
  assert.equal(rec(run({ period: '7', daysBolus: 3, days: bd }), 'bolusBreakfast').status, 'maintain');
  // 変更後のデータ日数が不足 (欠測日あり) → 増量保留
  const gap = run({ period: '7', daysBasal: 3, days: [...repeat([160, 110, 110, 120], 4), ['', '', '', ''], [160, 110, 110, 120], [160, 110, 110, 120]] });
  assert.equal(rec(gap, 'basal').status, 'hold');
  // 低血糖は全入力データで確認 (変更前の低血糖も減量検討の対象)
  const hy = run({ period: '7', daysBasal: 3, days: [[60, 110, 110, 120], ...repeat([110, 110, 110, 120], 6)] });
  assert.equal(rec(hy, 'basal').status, 'decrease');
});

test('A5 回帰: 評価データに HI を含む時点のインスリンは維持にしない。LO は減量検討または保留', () => {
  const hi = run({ days: [[110, 'HI', 110, 120], [110, 110, 110, 120], [110, 110, 110, 120]] });
  const bf = rec(hi, 'bolusBreakfast');
  assert.equal(bf.status, 'hold');
  assert.ok(bf.reasons.some((x) => x.includes(engine.HI_HOLD)));
  const hiF = run({ days: [['HI', 110, 110, 120], [110, 110, 110, 120], [110, 110, 110, 120]] });
  assert.equal(rec(hiF, 'basal').status, 'hold');
  const lo = run({ days: [[110, 'LO', 110, 120], [110, 110, 110, 120], [110, 110, 110, 120]] });
  assert.equal(rec(lo, 'bolusBreakfast').status, 'decrease');
  const lo1 = run({ bolus: [1, 4, 4], days: [[110, 'LO', 110, 120], [110, 110, 110, 120], [110, 110, 110, 120]] });
  assert.equal(rec(lo1, 'bolusBreakfast').status, 'hold');
});

test('A6 回帰: 投与量は誤差を許さない整数・10 の倍数、上限超過は不正', () => {
  assert.equal(parse.parseNumberField('140.0000001', { step: 10 }).status, 'invalid');
  assert.equal(parse.parseNumberField('12.0000001', { integer: true }).status, 'invalid');
  assert.equal(parse.parseNumberField('140', { step: 10 }).status, 'ok');
  const ok = (o) => rec(run(Object.assign({ days: repeat([110, 110, 110, 120], 3) }, o)), 'basal').status;
  assert.equal(ok({ basal: 300 }), 'maintain');
  assert.equal(ok({ basal: 301 }), 'notEvaluable');
  const b = run({ bolus: [101, 4, 4], days: repeat([110, 110, 110, 120], 3) });
  assert.ok(b.errors.some((e) => e.code === 'bolusDose0'));
  assert.equal(rec(run({ bolus: [100, 4, 4], days: repeat([110, 110, 110, 120], 3) }), 'bolusBreakfast').status, 'maintain');
  assert.equal(rec(awq({ a: 130, b: 130, c: 130, extra: { awiqli: 2000 } }), 'basal').status, 'maintain');
  assert.equal(rec(awq({ a: 130, b: 130, c: 130, extra: { awiqli: 2010 } }), 'basal').status, 'notEvaluable');
});

test('A7 回帰: 日付の重複 → 警告し、維持を含むすべての数値提案を保留', () => {
  const r = run({ dates: ['2026/11/1', '2026/11/1', '2026/11/2'], days: repeat([110, 110, 110, 120], 3) });
  assert.ok(hasWarning(r, 'duplicateDate'));
  r.recommendations.forEach((x) => {
    assert.equal(x.status, 'hold', x.key);
    assert.equal(x.proposed, null);
  });
});

// ---------------------------------------------------------------- D1・D3
test('D1: 減量すると 0 U になる場合は数値を出さず保留 (Basal T1/T2・Bolus・アウィクリ)', () => {
  const hypoF = [[60, 110, 110, 120], [110, 110, 110, 120], [110, 110, 110, 120]];
  ['T1', 'T2'].forEach((type) => {
    const b = rec(run({ type, basal: 1, days: hypoF }), 'basal');
    assert.equal(b.status, 'hold', type);
    assert.equal(b.proposed, null);
    assert.ok(b.reasons.some((x) => x.includes(engine.ZERO_DOSE_HOLD)));
  });
  const bo = rec(run({ bolus: [1, 4, 4], days: [[110, 60, 110, 120], [110, 110, 110, 120], [110, 110, 110, 120]] }), 'bolusBreakfast');
  assert.equal(bo.status, 'hold');
  assert.ok(bo.reasons.some((x) => x.includes(engine.ZERO_DOSE_HOLD)));
  // 優先順位に「減量の検討(数値保留)」として残る
  assert.ok(run({ basal: 1, days: hypoF }).priorities.some((p) => p.includes('減量の検討(数値保留')));
  // アウィクリ: 20 U/週 で朝食前低血糖 → −20 → 0 → 保留、10 U/週 で下限未満 → 0 → 保留
  const a20 = rec(awq({ fasting: [65, 110, 150, 155, 160, 110, 110], extra: { awiqli: 20 } }), 'basal');
  assert.equal(a20.status, 'hold');
  assert.equal(a20.proposed, null);
  const a10 = rec(awq({ a: 75, b: 100, c: 100, extra: { awiqli: 10 } }), 'basal');
  assert.equal(a10.status, 'hold');
  assert.ok(a10.reasons.some((x) => x.includes(engine.ZERO_DOSE_HOLD)));
  // 30 U/週 で低血糖 → 10 U/週、理由文の変化量は実際の変化量と一致
  const a30 = rec(awq({ fasting: [65, 110, 150, 155, 160, 110, 110], extra: { awiqli: 30 } }), 'basal');
  assert.equal(a30.proposed, 10);
  assert.equal(a30.change, -20);
  assert.ok(a30.reasons.some((x) => x.includes('−20 U/週')));
  const a140 = rec(awq({ a: 75, b: 100, c: 100 }), 'basal');
  assert.equal(a140.change, -10);
  assert.ok(a140.reasons.some((x) => x.includes('−10 U/週')));
  const inc = rec(awq({ a: 145, b: 150, c: 155 }), 'basal');
  assert.ok(inc.reasons.some((x) => x.includes('+20 U/週')));
});

test('D3: 最新の投与曜日のみ使用し、古い週へ遡らない。ウィンドウは変更後の期間内に限る', () => {
  const dates = [];
  for (let d = 13; d <= 26; d++) dates.push('2026-11-' + d);
  // 最新 (11/22-24) の朝食前は 1 件のみ、古い週 (11/15-17) は高値で揃っている → 遡らず保留
  const days = dates.map((d) => {
    const day = Number(d.slice(-2));
    if (day === 22 || day === 23) return ['', 110, 110, 120];
    return [day >= 15 && day <= 17 ? 160 : 110, 110, 110, 120];
  });
  const r = rec(run({ basalType: 'awiqli', awiqli: 140, doseDay: 2, daysBasal: 14, period: 'all', dates, days }), 'basal');
  assert.equal(r.status, 'hold');
  assert.equal(r.window.ok, false);
  assert.ok(r.reasons.some((x) => x.includes('遡りません')));
  // ウィンドウ (11/22〜24) が変更後 4 日 (11/23〜26) に収まらない → 維持ではなく保留
  const w = rec(awq({ a: 130, b: 130, c: 130, extra: { daysBasal: 4 } }), 'basal');
  assert.equal(w.status, 'hold');
  assert.ok(w.reasons.some((x) => x.includes('変更する前の日を含む')));
  // 経過日数が未入力 → 維持でも数値提案は保留
  assert.equal(rec(awq({ a: 130, b: 130, c: 130, extra: { daysBasal: '' } }), 'basal').status, 'hold');
});
