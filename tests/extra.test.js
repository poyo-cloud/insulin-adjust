/**
 * 追加テスト: 貼り付け解析・日付・単位分離・HI/LO・新規導入候補・優先順位など (架空データ)
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { run, rec, hasWarning, repeat } = require('./helpers.js');
const parse = require('../src/logic/parse.js');
const days = require('../src/logic/days.js');
const report = require('../src/logic/report.js');
const config = require('../src/config.js');

test('貼り付け: Excel の TSV (見出し行・日付列あり)', () => {
  const text = '日付\t朝食前\t昼食前\t夕食前\t眠前\r\n2026/11/1\t120\t150\t140\t160\r\n2026/11/2\t118\t\tHI\t155\r\n';
  const p = parse.parsePastedTable(text);
  assert.equal(p.headerSkipped, true);
  assert.equal(p.hasDateColumn, true);
  assert.equal(p.rows.length, 2);
  assert.deepEqual(p.rows[0], ['2026/11/1', '120', '150', '140', '160']);
  assert.deepEqual(p.rows[1], ['2026/11/2', '118', '', 'HI', '155']);
});

test('貼り付け: 日付なし 4 列・CSV・空白区切り・全角', () => {
  const tsv = parse.parsePastedTable('120\t150\t140\t160\n118\t130\t135\t150');
  assert.equal(tsv.hasDateColumn, false);
  assert.equal(tsv.headerSkipped, false);
  assert.equal(tsv.columnCount, 4);
  const csv = parse.parsePastedTable('11/1,120,150,140,160\n11/2,118,130,135,150\n');
  assert.equal(csv.hasDateColumn, true);
  assert.deepEqual(csv.rows[1], ['11/2', '118', '130', '135', '150']);
  const sp = parse.parsePastedTable('120 150  140 160');
  assert.deepEqual(sp.rows[0], ['120', '150', '140', '160']);
  const fw = parse.parsePastedTable('１２０\t１５０');
  assert.deepEqual(fw.rows[0], ['120', '150']);
  assert.equal(parse.parsePastedTable('').rows.length, 0);
});

test('日付の解析: 複数形式・不正日付・数値は日付ではない', () => {
  assert.equal(parse.parseDate('2026-11-28').status, 'ok');
  assert.equal(parse.parseDate('2026/11/28').year, 2026);
  assert.equal(parse.parseDate('2026年11月28日').day, 28);
  assert.equal(parse.parseDate('11/28').year, null);
  assert.equal(parse.parseDate('11月28日(土)').status, 'ok');
  assert.equal(parse.parseDate('2026/2/30').status, 'invalid');
  assert.equal(parse.parseDate('120').status, 'invalid');
  assert.equal(parse.parseDate('').status, 'empty');
});

test('日付あり: 日付順に並べ替え、評価期間は暦日で選択、年またぎも連続扱い', () => {
  const b = days.buildDays([
    { date: '2026/11/3', values: ['130', '', '', '120'] },
    { date: '2026/11/1', values: ['110', '', '', '120'] },
    { date: '2026/11/2', values: ['120', '', '', '120'] }
  ]);
  assert.equal(b.dateMode, 'full');
  assert.deepEqual(b.days.map((d) => d.cells[0].value), [110, 120, 130]);
  const ev = days.selectEvalDays(b.days, '3', b.dateMode);
  assert.equal(ev.length, 3);
  const b2 = days.buildDays([
    { date: '12/31', values: ['110', '', '', '120'] },
    { date: '1/1', values: ['120', '', '', '120'] }
  ]);
  assert.equal(days.isConsecutive(b2.days[0], b2.days[1], b2.dateMode), true);
  // 一部の行だけ日付 → partial、日付不明の行をまたぐ夜間ペアは作らない
  const b3 = days.buildDays([
    { date: '2026/11/1', values: ['110', '', '', '120'] },
    { date: '', values: ['120', '', '', '120'] }
  ]);
  assert.equal(b3.dateMode, 'partial');
  assert.equal(days.isConsecutive(b3.days[0], b3.days[1], b3.dateMode), false);
  assert.ok(b3.warnings.some((w) => w.code === 'partialDates'));
});

test('日付なし: 途中の空行は全欠測の日として扱い、夜間ペアを作らない', () => {
  const r = run({ period: 'all', days: [[160, 110, 110, 120], ['', '', '', ''], [160, 110, 110, 120], [160, 110, 110, 120]] });
  assert.equal(r.deltas[3].n, 1);
  assert.equal(r.meta.dataDays, 3);
});

test('評価期間 7日/全期間の切り替え', () => {
  const d = repeat([110, 110, 110, 120], 8);
  d[0] = [200, 110, 110, 120];
  assert.equal(run({ period: '3', days: d }).timepoints[0].stats.n, 3);
  assert.equal(run({ period: '7', days: d }).timepoints[0].stats.n, 7);
  const all = run({ period: 'all', days: d });
  assert.equal(all.timepoints[0].stats.n, 8);
  assert.equal(all.timepoints[0].stats.max, 200);
});

test('単位の分離: アウィクリは U/週 のみ、日換算値は TDD 用と明記し推奨量には使わない', () => {
  const dates = ['2026-11-20', '2026-11-21', '2026-11-22', '2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26'];
  const daysIn = [110, 110, 150, 155, 160, 110, 110].map((f) => [f, 110, 110, 120]);
  const r = run({ basalType: 'awiqli', awiqli: 140, doseDay: 2, dates, days: daysIn });
  const b = rec(r, 'basal');
  assert.equal(b.unit, 'U/週');
  assert.equal(b.proposed, 160);
  const text = report.toPlainText(r);
  assert.ok(text.includes('推奨 160 U/週'));
  assert.ok(!/Basal[^\n]*U\/日/.test(text.split('\n').filter((l) => l.startsWith('・Basal')).join('\n')));
  assert.ok(text.includes('投与量ではありません'));
  // 持効型は U/日
  const d = run({ days: repeat([110, 110, 110, 120], 3) });
  assert.equal(rec(d, 'basal').unit, 'U/日');
  assert.equal(d.tdd.awiqliDailyEquivalentForTdd, null);
});

test('HI/LO は数値に変換されず、統計 (平均・最低・最高) に含まれない', () => {
  const r = run({ days: [['LO', 'HI', 110, 120], [100, 120, 110, 120], [110, 130, 110, 120]] });
  assert.equal(r.timepoints[0].stats.min, 100);
  assert.equal(r.timepoints[0].stats.mean, 105);
  assert.equal(r.timepoints[1].stats.max, 130);
  assert.equal(r.timepoints[0].stats.loCount, 1);
  assert.equal(r.series[0].cells[0].kind, 'LO');
  assert.equal(r.series[0].cells[0].value, null);
  assert.equal(r.deltas[0].n, 2);
  assert.ok(hasWarning(r, 'severeHyper')); // HI は著明な高血糖として扱い確認を促す
});

test('Bolus 0 U + 既存 Basal + 食後高値: 新規導入候補 (参考)、1 つのみなら目安を表示', () => {
  const r = run({ basal: 20, bolus: [0, 4, 4], days: repeat([110, 170, 110, 120], 3) });
  const bf = rec(r, 'bolusBreakfast');
  assert.equal(bf.status, 'notUsed');
  assert.ok(bf.newIntro);
  assert.equal(bf.newIntro.tenPercent, 2);
  assert.ok(bf.reasons.some((x) => x.includes('4 U または Basal 日投与量の 10%')));
  assert.equal(bf.proposed, null);
  // 複数同時の新規導入 → 数値の目安を出さない
  const m = run({ basal: 20, bolus: [0, 0, 4], days: repeat([110, 170, 210, 120], 3) });
  assert.ok(rec(m, 'bolusBreakfast').newIntro.multiple);
  assert.equal(rec(m, 'bolusBreakfast').newIntro.tenPercent, undefined);
  assert.ok(rec(m, 'bolusLunch').reasons.some((x) => x.includes('自動決定しません')));
  // 低血糖あり → 新規導入の参考表示も保留
  const h = run({ basal: 20, bolus: [0, 4, 4], days: [[110, 170, 65, 120], [110, 170, 110, 120], [110, 170, 110, 120]] });
  assert.equal(rec(h, 'bolusBreakfast').newIntro, undefined);
});

test('対応インスリンが未投与の時点の低血糖: 数値による減量提案を保留し原因評価を促す', () => {
  const r = run({ bolus: [0, 4, 4], days: [[110, 65, 110, 120], [110, 110, 110, 120], [110, 110, 110, 120]] });
  const bf = rec(r, 'bolusBreakfast');
  assert.equal(bf.status, 'notUsed');
  assert.equal(bf.proposed, null);
  assert.ok(bf.reasons.some((x) => x.includes('原因となるインスリンを特定できません')));
});

test('優先順位: 減量候補が最優先、次に Basal、次に朝→昼→夕の Bolus', () => {
  const r = run({ days: [[160, 170, 170, 60], [165, 170, 170, 125], [170, 170, 170, 120]] });
  // 眠前 60 → 夕Bolus 減量、低血糖のため他の増量は保留
  assert.ok(r.priorities[0].startsWith('減量候補: 夕Bolus'));
  assert.equal(rec(r, 'basal').status, 'hold');
});

test('Bolus 食前血糖が目標下限未満 → 増量保留、著明な低下 → 増量保留', () => {
  const r = run({ days: repeat([110, 75, 160, 120], 3) });
  // 昼食前 75 (<80) → 朝Bolus は減量、昼Bolus は食前低値で保留
  assert.equal(rec(r, 'bolusBreakfast').status, 'decrease');
  assert.equal(rec(r, 'bolusLunch').status, 'hold');
  const d = run({ days: repeat([110, 250, 190, 120], 3) });
  // 昼食前 250 → 夕食前 190: −60 の著明な低下 (夕食前は高値)
  assert.equal(rec(d, 'bolusLunch').status, 'hold');
  assert.ok(rec(d, 'bolusLunch').reasons.some((x) => x.includes('著明な血糖低下')));
});

test('Bolus ペア不足 (2 組未満) → 保留', () => {
  const r = run({ days: [[110, 170, 110, 120], ['', 170, 110, 120], [110, '', 110, 120], [110, 170, 110, 120]], period: '3' });
  // 評価期間 (最後の3日) で朝食前・昼食前が揃うのは最終日のみ
  assert.equal(r.deltas[0].n, 1);
  assert.equal(rec(r, 'bolusBreakfast').status, 'hold');
});

test('評価精度低下のチェックは注意表示のみ (計算は止めない)', () => {
  const r = run({ irregular: true, days: repeat([160, 110, 110, 120], 3) });
  assert.ok(hasWarning(r, 'irregular'));
  assert.equal(rec(r, 'basal').status, 'increase');
});

test('参考補正量: 逸脱量 ÷ ISF を小数第 1 位で表示', () => {
  const r = run({ isf: 50, days: repeat([163, 110, 110, 120], 3) });
  assert.equal(r.isf.value, 50);
  assert.equal(r.timepoints[0].deviation, 33);
  assert.equal(r.timepoints[0].referenceCorrection, 0.7);
  assert.ok(r.notes.some((n) => n.includes('そのまま投与する単位数ではありません')));
});

test('設定値: アルゴリズムバージョンと主要閾値', () => {
  assert.equal(config.ALGORITHM_VERSION, '1.1.0');
  assert.equal(config.OVERNIGHT_SINGLE_PAIR_DROP_HOLD, -50);
  assert.deepEqual({ ...config.DOSE_MAX_VALID }, { basalDaily: 300, bolus: 100, awiqliWeekly: 2000 });
  assert.equal(config.HYPO_THRESHOLD, 70);
  assert.equal(config.SEVERE_HYPO_THRESHOLD, 54);
  assert.equal(config.NOCTURNAL_DROP_THRESHOLD, -50);
  assert.equal(config.BOLUS_RISE_THRESHOLD, 30);
  assert.equal(config.BOLUS_MARKED_DROP_THRESHOLD, -50);
  assert.equal(config.MAX_DAYS, 14);
  assert.throws(() => {
    config.HYPO_THRESHOLD = 1;
  });
});

test('15 日分以上の行は 14 日に制限', () => {
  const r = run({ period: 'all', days: repeat([110, 110, 110, 120], 15) });
  assert.equal(r.meta.totalDays, 14);
  assert.ok(hasWarning(r, 'tooManyRows'));
});
