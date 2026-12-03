/**
 * 記録 (前夜の低血糖・補食 / 間食・夜食) のテスト (v1.2.0、医師確認済み 2026-12-03)。架空データのみ。
 * 既定: T2DM・成人目標・持効型 12 U/日・Bolus 4/4/4 U・経過日数 7 日・評価期間 3 日
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { run, rec, hasWarning, repeat, makeInput } = require('./helpers.js');
const analyzer = require('../src/logic/analyze.js');
const formstate = require('../src/logic/formstate.js');
const report = require('../src/logic/report.js');
const engine = require('../src/logic/engine.js');
const config = require('../src/config.js');

const F160 = repeat([160, 110, 110, 120], 3);
const NOCT3 = [null, null, { nocturnalHypo: true }];
/** @param {any} r */
const exKeys = (r) => r.exclusions.map((x) => x.label + ':' + x.tp).sort();

test('E1 前夜の低血糖(補食)の記録: 増量せず 10% 減量検討、低血糖警告、当日朝食前を除外', () => {
  assert.equal(rec(run({ days: F160 }), 'basal').status, 'increase');
  assert.equal(rec(run({ days: F160 }), 'basal').proposed, 14);
  const r = run({ days: F160, events: NOCT3 });
  const b = rec(r, 'basal');
  assert.equal(b.status, 'decrease');
  assert.equal(b.proposed, 11); // 12 の 10% = 1.2 → 切り捨て 1 U
  assert.equal(b.reference, false);
  assert.ok(b.reasons.some((x) => x.includes('前夜の低血糖(補食あり)の記録')));
  assert.ok(hasWarning(r, 'nocturnalHypoEvent'));
  assert.ok(r.warnings.some((w) => w.message.includes(config.EVENTS.NOCTURNAL_WARNING)));
  assert.ok(hasWarning(r, 'hypoBlocksIncrease'));
  assert.ok(r.meta.globalBlocks.some((x) => x.includes('前夜の低血糖(補食あり)の記録')));
  assert.deepEqual(exKeys(r), ['3日目:0']);
  assert.equal(r.timepoints[0].stats.n, 2);
  assert.equal(r.timepoints[0].stats.excludedCount, 1);
  assert.equal(r.timepoints[0].judgment.code, 'hypo');
  assert.equal(r.deltas[3].n, 1); // 2日目眠前→3日目朝食前 のペアは除外
  // 低血糖は評価期間外の記録でも数える (全入力データ)
  const out = run({ days: repeat([160, 110, 110, 120], 4), events: [{ nocturnalHypo: true }] });
  assert.equal(out.meta.evalDayLabels.length, 3);
  assert.equal(rec(out, 'basal').status, 'decrease');
  // 記録のある行の朝食前が実測 <70 → 実測の低血糖 + 記録で 2 回 (反復) → 20% 参考
  const both = run({ days: [[160, 110, 110, 120], [160, 110, 110, 120], [60, 110, 110, 120]], events: NOCT3 });
  assert.equal(rec(both, 'basal').reference, true);
  assert.equal(rec(both, 'basal').proposed, 10);
  assert.ok(hasWarning(both, 'hypo'));
});

test('E2 記録が 2 回 → 反復する低血糖として 20% 参考提示', () => {
  const r = run({ days: F160, events: [null, { nocturnalHypo: true }, { nocturnalHypo: true }] });
  const b = rec(r, 'basal');
  assert.equal(b.status, 'decrease');
  assert.equal(b.proposed, 10); // 12 の 20% = 2.4 → 2
  assert.equal(b.reference, true);
  assert.ok(b.reasons.some((x) => x.includes('個別評価を優先')));
  assert.equal(hasWarning(r, 'severeHypo'), false); // 値がないため <54 扱いにはしない
});

test('E3 Basal 1 U + 記録 → 0 U になるため保留 (D1)', () => {
  const b = rec(run({ basal: 1, days: F160, events: NOCT3 }), 'basal');
  assert.equal(b.status, 'hold');
  assert.equal(b.proposed, null);
  assert.ok(b.reasons.some((x) => x.includes(engine.ZERO_DOSE_HOLD)));
});

test('E4 アウィクリ + 記録 → −20 U/週 参考', () => {
  const dates = ['2026-11-20', '2026-11-21', '2026-11-22', '2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26'];
  const days = [110, 110, 150, 155, 160, 110, 110].map((f) => [f, 110, 110, 120]);
  const base = { basalType: 'awiqli', awiqli: 140, doseDay: 2, daysBasal: 7, dates, days };
  assert.equal(rec(run(base), 'basal').status, 'increase');
  const r = rec(run(Object.assign({}, base, { events: [null, null, null, null, null, null, { nocturnalHypo: true }] })), 'basal');
  assert.equal(r.status, 'decrease');
  assert.equal(r.proposed, 120);
  assert.equal(r.reference, true);
  assert.ok(r.reasons.some((x) => x.includes('個別評価を優先')));
});

test('E5 昼食後の間食 (T1・T2): 当日の夕食前・眠前と翌朝食前を除外、増量しない', () => {
  ['T1', 'T2'].forEach((type) => {
    const days = [[160, 110, 110, 120], [160, 110, 200, 220], [160, 110, 110, 120]];
    const r = run({ type, days, events: [null, { snack: ['lunch'] }, null] });
    assert.deepEqual(exKeys(r), ['2日目:2', '2日目:3', '3日目:0'], type);
    // 高値は 2日目 (除外) のみ → 昼Bolus・夕Bolus は増量しない
    assert.equal(rec(r, 'bolusLunch').status, 'maintain', type);
    assert.equal(rec(r, 'bolusDinner').status, 'maintain', type);
    // 夜間ペアが 1 組に減り Basal はデータ不足で保留、理由に除外を明記
    assert.equal(r.deltas[3].n, 1);
    const b = rec(r, 'basal');
    assert.equal(b.status, 'hold', type);
    assert.ok(b.reasons.some((x) => x.includes('データ不足') && x.includes('除外')), type);
  });
  // 間食がなければ 夕食前 200 は昼Bolus の評価に含まれる (比較用)
  const no = run({ days: [[160, 110, 110, 120], [160, 110, 200, 220], [160, 110, 110, 120]] });
  assert.equal(no.timepoints[2].stats.n, 3);
  // Bolus のペアが 2 組未満になる場合も、除外を明記してデータ不足で保留
  const p = run({ days: [[110, 110, 110, 120], [110, 170, 110, 120], [110, 170, 110, 120]], events: [null, { snack: ['breakfast'] }, { snack: ['breakfast'] }] });
  const bf = rec(p, 'bolusBreakfast');
  assert.notEqual(bf.status, 'increase');
});

test('E5b 朝食後の間食: 当日の昼食前・夕食前・眠前と翌朝食前を除外', () => {
  const r = run({ days: repeat([110, 110, 110, 120], 3), events: [{ snack: ['breakfast'] }, null, null] });
  assert.deepEqual(exKeys(r), ['1日目:1', '1日目:2', '1日目:3', '2日目:0']);
  const d = run({ days: repeat([110, 110, 110, 120], 3), events: [{ snack: ['dinner'] }, null, null] });
  assert.deepEqual(exKeys(d), ['1日目:3', '2日目:0']);
});

test('E6 夜食: 翌朝食前のみ除外し、当日の値は残す', () => {
  const r = run({ days: repeat([110, 110, 110, 120], 3), events: [null, { snack: ['night'] }, null] });
  assert.deepEqual(exKeys(r), ['3日目:0']);
  assert.equal(r.timepoints[1].stats.n, 3);
  assert.equal(r.timepoints[3].stats.n, 3);
  assert.equal(r.timepoints[0].stats.n, 2);
});

test('E7 最終行の間食: 翌日分の除外は何もしない (エラーなし)', () => {
  const r = run({ days: repeat([110, 110, 110, 120], 3), events: [null, null, { snack: ['night', 'dinner'] }] });
  assert.deepEqual(exKeys(r), ['3日目:3']);
  assert.equal(r.computable, true);
});

test('E8 次の行が連続日でない (日付の間隔あり) → 翌朝食前を除外しない', () => {
  const r = run({ period: 'all', dates: ['2026/11/1', '2026/11/2', '2026/11/5'], days: repeat([110, 110, 110, 120], 3), events: [null, { snack: ['night'] }, null] });
  assert.equal(r.exclusions.length, 0);
  const c = run({ period: 'all', dates: ['2026/11/1', '2026/11/2', '2026/11/3'], days: repeat([110, 110, 110, 120], 3), events: [null, { snack: ['night'] }, null] });
  assert.deepEqual(exKeys(c), ['2026/11/3:0']);
});

test('E9 除外した値の <70 は低血糖として扱う (増量保留・減量検討)', () => {
  const r = run({ days: [[160, 110, 110, 120], [160, 110, 65, 120], [160, 110, 110, 120]], events: [null, { snack: ['lunch'] }, null] });
  assert.ok(r.exclusions.some((x) => x.label === '2日目' && x.tp === 2 && x.value === 65));
  assert.ok(hasWarning(r, 'hypo'));
  assert.ok(hasWarning(r, 'hypoBlocksIncrease'));
  assert.notEqual(rec(r, 'basal').status, 'increase');
  assert.equal(rec(r, 'bolusLunch').status, 'decrease');
  assert.equal(r.timepoints[2].judgment.code, 'hypo');
});

test('E10 除外した HI も全体の増量保留に使う', () => {
  const days = [[160, 110, 110, 120], [165, 110, 110, 125], [170, 110, 110, 120]];
  assert.equal(rec(run({ days }), 'basal').status, 'increase');
  const hi = run({ days: [[160, 110, 110, 120], [165, 110, 'HI', 125], [170, 110, 110, 120]], events: [null, { snack: ['dinner'] }, null] });
  assert.ok(hasWarning(hi, 'hi'));
  assert.equal(rec(hi, 'basal').status, 'hold');
});

test('E11 除外値を含む変動は計算しない (ペア数)', () => {
  const r = run({ days: repeat([110, 110, 110, 120], 3), events: [null, { snack: ['lunch'] }, null] });
  assert.deepEqual(r.deltas.map((d) => d.n), [2, 2, 2, 1]); // 3日目の朝食前も除外 → 3日目の朝食後変動も計算しない
  const n = run({ days: repeat([110, 110, 110, 120], 3), events: NOCT3 });
  assert.deepEqual(n.deltas.map((d) => d.n), [2, 3, 3, 1]);
  // 前夜の低血糖と間食の除外は和集合
  const u = run({ days: repeat([110, 110, 110, 120], 3), events: [null, { snack: ['night'] }, { nocturnalHypo: true }] });
  const x = u.exclusions.find((e) => e.label === '3日目' && e.tp === 0);
  assert.equal(x.reasons.length, 2);
  assert.equal(u.exclusions.length, 1);
});

test('E12 状態の往復とリセットに記録を含む', () => {
  const def = analyzer.createDefaultState();
  def.rows.forEach((row) => assert.deepEqual(row.events, { nocturnalHypo: false, snack: { breakfast: false, lunch: false, dinner: false, night: false } }));
  assert.deepEqual(analyzer.emptyRow().events, analyzer.emptyEvents());
  const s = makeInput({ days: repeat([110, 110, 110, 120], 3), events: [{ nocturnalHypo: true }, { snack: ['lunch', 'night'] }, null] });
  const back = formstate.formToState(formstate.stateToForm(s));
  assert.deepEqual(back, s);
  assert.equal(back.rows[1].events.snack.night, true);
  assert.equal(back.rows[1].events.snack.breakfast, false);
  // リセット (createDefaultState) の往復ではすべて false
  formstate.formToState(formstate.stateToForm(analyzer.createDefaultState())).rows.forEach((row) => {
    assert.equal(row.events.nocturnalHypo, false);
    config.EVENTS.SNACK_KEYS.forEach((k) => assert.equal(row.events.snack[k], false));
  });
  // 記録を持たない行 (旧形式) も false として扱う
  assert.equal(formstate.normalizeRow({ date: '', values: ['1'] }).events.nocturnalHypo, false);
});

test('E13 コピー用テキストに記録と除外を含む', () => {
  const r = run({ days: repeat([160, 110, 110, 120], 3), events: [null, { snack: ['lunch'] }, { nocturnalHypo: true }] });
  const t = report.toPlainText(r);
  assert.ok(t.includes('■ 記録(前夜の低血糖・間食)'));
  assert.ok(t.includes('2日目: 間食: 昼食後'));
  assert.ok(t.includes('3日目: 前夜に低血糖あり(補食した)'));
  assert.ok(t.includes('■ 評価から除外した測定値'));
  assert.ok(t.includes('2日目 夕食前 110 mg/dL: 間食(昼食後)の影響'));
  assert.ok(t.includes('補食の影響'));
  assert.ok(t.includes('除外 1件'));
});

test('E14 Basal 増量の提案時は常に確認の注記を表示 (持効型・アウィクリ)', () => {
  const inc = run({ days: F160 });
  assert.equal(rec(inc, 'basal').status, 'increase');
  assert.ok(inc.notes.some((n) => n.includes(config.EVENTS.INCREASE_CHECK_NOTE)));
  assert.ok(rec(inc, 'basal').notes.some((n) => n.includes(config.EVENTS.INCREASE_CHECK_NOTE)));
  assert.ok(report.toPlainText(inc).includes(config.EVENTS.INCREASE_CHECK_NOTE));
  const keep = run({ days: repeat([110, 110, 110, 120], 3) });
  assert.ok(!keep.notes.some((n) => n.includes(config.EVENTS.INCREASE_CHECK_NOTE)));
  const dates = ['2026-11-20', '2026-11-21', '2026-11-22', '2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26'];
  const aw = run({ basalType: 'awiqli', awiqli: 140, doseDay: 2, daysBasal: 7, dates, days: [110, 110, 150, 155, 160, 110, 110].map((f) => [f, 110, 110, 120]) });
  assert.equal(rec(aw, 'basal').status, 'increase');
  assert.ok(aw.notes.some((n) => n.includes(config.EVENTS.INCREASE_CHECK_NOTE)));
});

test('E15 アウィクリの投与日ウィンドウでも除外値は使わない', () => {
  const dates = ['2026-11-20', '2026-11-21', '2026-11-22', '2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26'];
  // 11/22〜24 の朝食前のうち 11/23・11/24 が間食で除外 → 有効値 1 件 → 保留
  const r = rec(run({ basalType: 'awiqli', awiqli: 140, doseDay: 2, daysBasal: 7, dates, days: [110, 110, 150, 155, 160, 110, 110].map((f) => [f, 110, 110, 120]), events: [null, null, { snack: ['night'] }, { snack: ['night'] }, null, null, null] }), 'basal');
  assert.equal(r.status, 'hold');
  assert.equal(r.window.ok, false);
});

test('E16 表示用の最低値 (minAll) は除外値を含み、低血糖を隠さない', () => {
  const r = run({ days: [[160, 110, 60, 120], [160, 110, 110, 120], [160, 110, 110, 120]], events: [{ snack: ['breakfast'] }, {}, {}] });
  const st = r.timepoints[2].stats;
  assert.equal(st.min, 110); // 判定用 (除外値を含まない) は従来どおり
  assert.equal(st.minAll, 60);
  assert.equal(st.minAllExcluded, true);
  assert.equal(r.timepoints[2].judgment.code, 'hypo');
  const t = report.toPlainText(r);
  assert.ok(t.includes('夕食前: 平均 110 / 最低 60(除外値) mg/dL'));
  // 除外がない場合は min と同じで印なし
  const n = run({ days: repeat([110, 110, 110, 120], 3) });
  assert.equal(n.timepoints[0].stats.minAll, 110);
  assert.equal(n.timepoints[0].stats.minAllExcluded, false);
  assert.equal(report.minText(n.timepoints[0].stats), '110');
});

// ---------------------------------------------------------------- レビュー対応 (v1.2.0)
test('R1 回帰: 片方の行だけ日付がある (連続性を判断できない) 場合も翌朝食前を除外する', () => {
  const days = [120, 120, 120, 120, 260].map((f) => [f, 110, 110, 120]);
  const snack4 = [null, null, null, { snack: ['dinner'] }, null];
  ['row4', 'row5'].forEach((which) => {
    const dates = which === 'row4' ? ['', '', '', '2026/11/4', ''] : ['', '', '', '', '2026/11/4'];
    const r = run({ period: '7', basal: 12, dates, days, events: snack4 });
    assert.equal(r.meta.dateMode, 'partial', which);
    assert.ok(r.exclusions.some((x) => x.rowIndex === 4 && x.tp === 0), which);
    assert.equal(rec(r, 'basal').status, 'maintain', which);
  });
  // 両方に日付があり、連続しないことが確実な場合のみ除外しない (従来どおり)
  const gap = run({ period: '7', dates: ['2026/11/1', '2026/11/2', '2026/11/3', '2026/11/4', '2026/11/6'], days, events: snack4 });
  assert.ok(!gap.exclusions.some((x) => x.rowIndex === 4 && x.tp === 0));
});

test('R2 回帰: 除外によって評価用データがなくても、低血糖は「低血糖」と判定する', () => {
  const a = run({ days: [[110, 110, 110, 120], [60, 110, 110, 120], [62, 110, 110, 120], [64, 110, 110, 120]], period: 'all', events: [{ snack: ['night'] }, { snack: ['night'] }, { snack: ['night'] }, null] });
  assert.equal(a.timepoints[0].stats.n, 1);
  assert.equal(a.timepoints[0].judgment.code, 'hypo');
  const b = run({ days: F160, events: [{ nocturnalHypo: true }, { nocturnalHypo: true }, { nocturnalHypo: true }] });
  assert.equal(b.timepoints[0].stats.n, 0);
  assert.equal(b.timepoints[0].judgment.code, 'hypo');
  assert.ok(report.toPlainText(b).includes('朝食前: 平均 — / 最低 160(除外値) mg/dL(n=0) 目標 80〜130 → 低血糖'));
  const c = run({ days: [[110, 110, 110, 65], [110, 110, 110, 66], [110, 110, 110, 67]], events: [{ snack: ['dinner'] }, { snack: ['dinner'] }, { snack: ['dinner'] }] });
  assert.equal(c.timepoints[3].stats.n, 0);
  assert.equal(c.timepoints[3].judgment.code, 'hypo');
  // 除外のみで低血糖もない場合は評価不能 (すべて除外)
  const d = run({ days: repeat([110, 110, 110, 120], 3), events: [{ snack: ['dinner'] }, { snack: ['dinner'] }, { snack: ['dinner'] }] });
  assert.equal(d.timepoints[3].judgment.code, 'notEvaluable');
  assert.equal(d.timepoints[3].judgment.detail, 'すべて除外(補食・間食)');
});

test('R3/R4 回帰: 評価期間外の低血糖の表示条件と Basal 未使用時の注記に記録を含める', () => {
  const appSrc = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'src', 'ui', 'app.js'), 'utf8');
  assert.ok(appSrc.includes("t.allHypoCount > st.hypoCount + st.loCount + (st.eventHypoCount || 0)"));
  // 評価期間内の記録のみ → allHypoCount と期間内の合計が一致する
  const r = run({ days: F160, events: NOCT3 });
  const t = r.timepoints[0];
  assert.equal(t.allHypoCount, t.stats.hypoCount + t.stats.loCount + t.stats.eventHypoCount);
  // Basal 未使用 (Bolus のみ) で前夜の低血糖の記録 → 原因を特定できない旨の注記
  const n = run({ basalType: 'none', days: F160, events: NOCT3 });
  assert.ok(rec(n, 'basal').reasons.some((x) => x.includes('前夜の低血糖・補食の記録を含む')));
});

test('R5 回帰: 貼り付けで上書きした行の記録はクリアし、それ以外の行は保持する', () => {
  const rows = [
    { date: '', values: ['1', '2', '3', '4'], events: { nocturnalHypo: true, snack: { breakfast: false, lunch: true, dinner: false, night: false } } },
    { date: '', values: ['5', '6', '7', '8'], events: { nocturnalHypo: false, snack: { breakfast: false, lunch: false, dinner: false, night: true } } },
    { date: '', values: ['', '', '', ''], events: { nocturnalHypo: true, snack: { breakfast: false, lunch: false, dinner: false, night: false } } }
  ];
  const before = JSON.stringify(rows);
  const res = formstate.applyPaste(rows, [['150', '110', '110', '120'], ['160', '110', '110', '120']], 1, 1);
  assert.equal(JSON.stringify(rows), before); // 元の配列は変更しない
  assert.equal(res.pastedRows, 2);
  assert.equal(res.clearedEventRows, 2);
  assert.equal(res.rows[0].events.nocturnalHypo, true); // 上書きしていない行は保持
  assert.equal(res.rows[0].events.snack.lunch, true);
  assert.equal(formstate.hasAnyEvent(res.rows[1].events), false);
  assert.equal(formstate.hasAnyEvent(res.rows[2].events), false);
  assert.deepEqual(res.rows[1].values, ['150', '110', '110', '120']);
  // 行の追加・14 日超過の切り捨て・日付列
  const many = formstate.applyPaste([], Array.from({ length: 16 }, (_, i) => ['2026/11/' + (i + 1), '120']), 0, 0);
  assert.equal(many.rows.length, config.MAX_DAYS);
  assert.equal(many.truncated, 2);
  assert.equal(many.clearedEventRows, 0);
  assert.equal(many.rows[0].date, '2026/11/1');
  // 画面側は applyPaste を使い、クリア時に通知する
  const appSrc = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'src', 'ui', 'app.js'), 'utf8');
  assert.ok(appSrc.includes('formstate.applyPaste(readGrid(), parsed.rows, startRow, startCol)'));
  assert.ok(appSrc.includes('貼り付けた行の記録(補食・間食)はクリアしました。必要に応じて再度チェックしてください'));
});
