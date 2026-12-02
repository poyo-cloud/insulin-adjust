/**
 * 仕様書 §16 #30 (リセット) と #31 (外部通信なし) の追加テスト
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const http = require('node:http');
const https = require('node:https');
const analyzer = require('../src/logic/analyze.js');
const formstate = require('../src/logic/formstate.js');
const report = require('../src/logic/report.js');
const { makeInput, repeat } = require('./helpers.js');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

function srcFiles() {
  const out = [];
  (function walk(dir) {
    fs.readdirSync(dir, { withFileTypes: true }).forEach((d) => {
      const p = path.join(dir, d.name);
      if (d.isDirectory()) walk(p);
      else if (/\.js$/.test(d.name)) out.push(p);
    });
  })(path.join(ROOT, 'src'));
  return out;
}

test('30 (追加) 状態 → 入力欄 → 状態 の往復: 初期状態・変更後の状態ともに一致し、リセットで初期状態に戻る', () => {
  const def = analyzer.createDefaultState();
  assert.deepEqual(formstate.formToState(formstate.stateToForm(def)), def);
  const modified = makeInput({ type: 'T1', preset: 'elderly', basalType: 'awiqli', awiqli: 140, doseDay: 3, initialPhase: true, irregular: true, isf: 40, weight: 55, period: 'all', dates: ['2026/11/1', ''], days: [[120, 'HI', '', 'LO'], ['', 150, 160, 170]] });
  modified.basalProduct = '架空製剤';
  const back = formstate.formToState(formstate.stateToForm(modified));
  assert.deepEqual(back, modified);
  // 変更後の画面にリセット (createDefaultState) を適用 → 初期状態と一致
  const afterReset = formstate.formToState(formstate.stateToForm(analyzer.createDefaultState()));
  assert.deepEqual(afterReset, def);
  assert.notDeepEqual(afterReset, back);
  // 対応表のすべての要素が画面に存在する (目標範囲は app.js で動的生成)
  const html = read('index.html');
  const appSrc = read('src/ui/app.js');
  formstate.VALUE_FIELDS.concat(formstate.CHECK_FIELDS).forEach((p) => {
    if (p[0].startsWith('tg-')) assert.ok(appSrc.includes("'tg-' + tp.key + '-lower'"));
    else assert.ok(html.includes('id="' + p[0] + '"'), p[0]);
  });
  formstate.RADIO_FIELDS.forEach((p) => assert.ok(html.includes('name="' + p[0] + '"'), p[0]));
  // 画面はこの対応表を使って読み書きし、リセットは createDefaultState を使う
  assert.ok(appSrc.includes('formstate.stateToForm(s)'));
  assert.ok(appSrc.includes('formstate.formToState(f)'));
  const resetFn = appSrc.slice(appSrc.indexOf('function resetAll'), appSrc.indexOf('function init'));
  assert.ok(resetFn.includes('applyState(analyzer.createDefaultState())'));
});

test('31 (追加) 静的スキャン: スキーム省略 URL・Cache・Worker・window.open・location 代入・動的 import・文字列タイマー・リンク・meta refresh・通信モジュール', () => {
  const files = srcFiles().concat([path.join(ROOT, 'index.html'), path.join(ROOT, 'styles.css')]);
  const forbidden = [
    [/["'(=]\s*\/\/[\w-]+(\.[\w-]+)+/, 'scheme-less URL'],
    [/\bcaches\s*\./, 'Cache API'],
    [/\bnew\s+(Shared)?Worker\s*\(|serviceWorker/, 'Worker'],
    [/\bwindow\.open\s*\(/, 'window.open'],
    [/\blocation\s*(\.\s*href\s*)?=(?!=)|\blocation\s*\.\s*(assign|replace)\s*\(/, 'location assignment'],
    [/\bset(Timeout|Interval)\s*\(\s*['"`]/, 'string timer'],
    [/<a\s[^>]*href/i, '<a href>'],
    [/http-equiv\s*=\s*["']?refresh/i, 'meta refresh'],
    [/require\(\s*['"](node:)?(http|https|http2|net|tls|dgram|dns|child_process)['"]\s*\)/, 'network module'],
    [/\bfetch\s*\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon|RTCPeerConnection|importScripts/, 'network API'],
    [/localStorage|sessionStorage|indexedDB|document\.cookie/i, 'storage API']
  ];
  files.forEach((f) => {
    const src = fs.readFileSync(f, 'utf8');
    forbidden.forEach(([re, name]) => assert.ok(!re.test(src), path.relative(ROOT, f) + ': ' + name));
    // 動的 import は JSDoc の型注釈 (/** ... import('...') ... */) を除いて検査する
    const noJsDoc = src.replace(/\/\*\*[\s\S]*?\*\//g, '');
    assert.ok(!/\bimport\s*\(/.test(noJsDoc), path.relative(ROOT, f) + ': dynamic import');
  });
});

test('31 (追加) CSP は指定どおりの文字列', () => {
  const html = read('index.html');
  const m = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]*)">/);
  assert.ok(m);
  assert.equal(m[1], "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'none'; form-action 'none'; base-uri 'none'");
  assert.equal((html.match(/Content-Security-Policy/g) || []).length, 1);
});

test('31 (追加) すべての入力欄に autocomplete="off" (index.html と動的生成)', () => {
  const html = read('index.html');
  const tags = html.match(/<(input|select|textarea)\b[^>]*>/g) || [];
  assert.ok(tags.length >= 20);
  tags.forEach((t) => assert.ok(/autocomplete="off"/.test(t), t));
  srcFiles().forEach((f) => {
    const src = fs.readFileSync(f, 'utf8');
    const calls = src.match(/\bel\(\s*'(input|select|textarea)'\s*,\s*\{[^}]*\}/g) || [];
    calls.forEach((c) => assert.ok(/autocomplete:\s*'off'/.test(c), path.relative(ROOT, f) + ': ' + c));
    assert.ok(!/createElement\(\s*['"](input|select|textarea)['"]/.test(src), f);
  });
});

test('31 (追加) dom.js は href/src/action 等の属性を拒否する', () => {
  const created = [];
  const fakeNode = () => ({ attrs: {}, children: [], setAttribute(k, v) { this.attrs[k] = v; }, appendChild(c) { this.children.push(c); }, set textContent(v) { this.text = v; } });
  const sandbox = { document: { createElement: () => { const n = fakeNode(); created.push(n); return n; }, createElementNS: () => fakeNode(), createTextNode: (t) => ({ t }) } };
  sandbox.self = sandbox;
  vm.runInNewContext(read('src/ui/dom.js'), sandbox);
  const dom = sandbox.InsulinApp.dom;
  ['href', 'src', 'xlink:href', 'action', 'formaction', 'style', 'onclick'].forEach((k) => {
    assert.throws(() => dom.el('a', { [k]: 'x' }), k);
  });
  const n = dom.el('span', { class: 'a', text: '<b>x</b>' });
  assert.equal(n.text, '<b>x</b>'); // textContent として設定
  assert.equal(n.attrs.class, 'a');
});

test('31 (追加) 実行時: 通信 API を例外にしても analyze() とテキスト出力が動作し、通信は試みられない', () => {
  const saved = { fetch: globalThis.fetch, XMLHttpRequest: globalThis.XMLHttpRequest, WebSocket: globalThis.WebSocket, hr: http.request, hg: http.get, sr: https.request, sg: https.get };
  let calls = 0;
  const boom = () => {
    calls++;
    throw new Error('network access attempted');
  };
  globalThis.fetch = boom;
  globalThis.XMLHttpRequest = function () { boom(); };
  globalThis.WebSocket = function () { boom(); };
  http.request = boom;
  http.get = boom;
  https.request = boom;
  https.get = boom;
  try {
    const cases = [
      makeInput({ days: repeat([160, 170, 'HI', 120], 3) }),
      makeInput({ basalType: 'awiqli', awiqli: 140, doseDay: 2, dates: ['2026-11-22', '2026-11-23', '2026-11-24'], days: repeat([150, 110, 110, 120], 3) }),
      makeInput({ basalType: 'none', bolus: [0, 0, 0], weight: 60, days: repeat([160, 120, 120, 130], 3) }),
      analyzer.createDefaultState()
    ];
    cases.forEach((c) => {
      const r = analyzer.analyze(c);
      const text = report.toPlainText(r);
      assert.ok(text.includes('インスリン調整支援'));
    });
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = saved.fetch;
    globalThis.XMLHttpRequest = saved.XMLHttpRequest;
    globalThis.WebSocket = saved.WebSocket;
    http.request = saved.hr;
    http.get = saved.hg;
    https.request = saved.sr;
    https.get = saved.sg;
  }
});

test('D (追加) コピー欄は閉じる時・ページ離脱時に消去し、クリップボードの注意を表示する', () => {
  const appSrc = read('src/ui/app.js');
  const fn = appSrc.slice(appSrc.indexOf('function closeCopyFallback'), appSrc.indexOf('function resetAll'));
  assert.ok(fn.includes(".value = ''"));
  assert.ok(appSrc.includes("addEventListener('pagehide', closeCopyFallback)"));
  assert.ok(appSrc.includes("addEventListener('click', closeCopyFallback)"));
  assert.ok(read('index.html').includes('コピーした結果はOSのクリップボードに残ります'));
  // 計算不能時は増減の数値を表示しない (UI 側の防御)
  assert.ok(appSrc.includes('const numbersBlocked = result.errors.length > 0'));
});
