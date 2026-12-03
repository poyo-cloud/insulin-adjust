/**
 * 画面の制御 (入力の読み取り → analyze() → 結果描画)
 * - 入力変更のたびに自動再計算する (結果が古いまま表示されるのを防ぐ)
 * - 患者データはメモリ (DOM の入力欄) のみに保持し、保存・送信しない
 */
(function (root) {
  'use strict';
  const App = root.InsulinApp;
  const config = App.config;
  const parse = App.parse;
  const analyzer = App.analyzer;
  const report = App.report;
  const formstate = App.formstate;
  const engine = App.engine;
  const dom = App.dom;
  const el = dom.el;
  const TP = config.TIMEPOINTS;

  /** @param {string} id */
  function $(id) {
    const n = document.getElementById(id);
    if (!n) throw new Error('要素が見つかりません: ' + id);
    return n;
  }

  /** @type {any} 直近の解析結果 */
  let lastResult = null;

  // ------------------------------------------------------------------
  // 目標範囲テーブル
  // ------------------------------------------------------------------
  function buildTargetTable() {
    const body = $('target-body');
    dom.clear(body);
    TP.forEach(function (tp) {
      const lo = el('input', { type: 'number', id: 'tg-' + tp.key + '-lower', min: '40', max: '400', step: '1', inputmode: 'numeric', autocomplete: 'off', 'aria-label': tp.label + ' 下限 mg/dL' });
      const hi = el('input', { type: 'number', id: 'tg-' + tp.key + '-upper', min: '40', max: '400', step: '1', inputmode: 'numeric', autocomplete: 'off', 'aria-label': tp.label + ' 上限 mg/dL' });
      body.appendChild(
        el('tr', null, [
          el('th', { scope: 'row', text: tp.label }),
          el('td', null, [el('span', { class: 'unit-input' }, [lo, el('span', { class: 'unit', text: 'mg/dL' })])]),
          el('td', null, [el('span', { class: 'unit-input' }, [hi, el('span', { class: 'unit', text: 'mg/dL' })])])
        ])
      );
    });
  }

  // ------------------------------------------------------------------
  // 血糖グリッド
  // ------------------------------------------------------------------
  /**
   * 記録 (イベント) のチェックボックス
   * @param {number} r 行 @param {string} key 'nocturnalHypo' | 'snack.lunch' など @param {string} label @param {boolean} checked
   */
  function eventCheck(r, key, label, checked) {
    const cb = el('input', { type: 'checkbox', class: 'ev', 'data-row': r, 'data-ev': key, autocomplete: 'off' });
    /** @type {HTMLInputElement} */ (cb).checked = !!checked;
    return el('label', { class: 'ev-check' }, [cb, label]);
  }

  /**
   * 血糖グリッドを作成する。各日は「データ行」と、その下の「記録行」(前夜の低血糖・間食) の2行で構成する。
   * @param {Array<{date:string, values:string[], events?:any}>} rows
   */
  function buildGrid(rows) {
    const body = $('grid-body');
    dom.clear(body);
    const E = config.EVENTS;
    rows.forEach(function (row, r) {
      const tr = el('tr', { class: 'data-row' }, [el('th', { scope: 'row', class: 'row-num', rowspan: '2', text: String(r + 1) })]);
      const date = el('input', { type: 'text', class: 'cell cell-date', 'data-row': r, 'data-col': 0, autocomplete: 'off', placeholder: '日付(任意)', 'aria-label': (r + 1) + '行目 日付', maxlength: '20' });
      /** @type {HTMLInputElement} */ (date).value = row.date || '';
      tr.appendChild(el('td', null, [date]));
      for (let t = 0; t < 4; t++) {
        const inp = el('input', { type: 'text', class: 'cell cell-glucose', 'data-row': r, 'data-col': t + 1, autocomplete: 'off', inputmode: 'text', 'aria-label': (r + 1) + '行目 ' + TP[t].label + ' mg/dL', maxlength: '8' });
        /** @type {HTMLInputElement} */ (inp).value = (row.values && row.values[t]) || '';
        tr.appendChild(el('td', null, [inp]));
      }
      body.appendChild(tr);
      const ev = formstate.normalizeRow(row).events;
      const snackChecks = E.SNACK_KEYS.map(function (k) {
        return eventCheck(r, 'snack.' + k, E.SNACK_LABELS[k], ev.snack[k]);
      });
      body.appendChild(
        el('tr', { class: 'event-row' }, [
          el('td', { colspan: '5' }, [
            el('div', { class: 'ev-box', role: 'group', 'aria-label': (r + 1) + '行目の記録' }, [
              el('span', { class: 'ev-title', text: '記録:' }),
              eventCheck(r, 'nocturnalHypo', E.NOCTURNAL_HYPO_LABEL, ev.nocturnalHypo),
              el('span', { class: 'ev-group' }, [el('span', { class: 'ev-sub', text: '間食:' })].concat(snackChecks))
            ])
          ])
        ])
      );
    });
    $('row-count').textContent = rows.length + ' / 最大 ' + config.MAX_DAYS + ' 日';
    /** @type {HTMLButtonElement} */ ($('btn-add-row')).disabled = rows.length >= config.MAX_DAYS;
    /** @type {HTMLButtonElement} */ ($('btn-remove-row')).disabled = rows.length <= 1;
  }

  /** @returns {Array<{date:string, values:string[], events:any}>} */
  function readGrid() {
    const rows = [];
    const body = $('grid-body');
    const trs = body.querySelectorAll('tr.data-row');
    trs.forEach(function (tr, r) {
      const cells = tr.querySelectorAll('input.cell');
      const vals = [];
      for (let c = 1; c <= 4; c++) vals.push(/** @type {HTMLInputElement} */ (cells[c]).value);
      /** @param {string} key */
      const ck = function (key) {
        const n = /** @type {HTMLInputElement|null} */ (body.querySelector('input.ev[data-row="' + r + '"][data-ev="' + key + '"]'));
        return !!(n && n.checked);
      };
      const snack = {};
      config.EVENTS.SNACK_KEYS.forEach(function (k) {
        snack[k] = ck('snack.' + k);
      });
      rows.push({ date: /** @type {HTMLInputElement} */ (cells[0]).value, values: vals, events: { nocturnalHypo: ck('nocturnalHypo'), snack: snack } });
    });
    return rows;
  }

  /** @param {number} r @param {number} c @returns {HTMLInputElement|null} */
  function cellAt(r, c) {
    return /** @type {HTMLInputElement|null} */ ($('grid-body').querySelector('input.cell[data-row="' + r + '"][data-col="' + c + '"]'));
  }

  /** @param {number} r @param {number} c */
  function focusCell(r, c) {
    const n = cellAt(r, c);
    if (n) {
      n.focus();
      n.select();
    }
  }

  function rowCount() {
    return $('grid-body').querySelectorAll('tr.data-row').length;
  }

  /** 行を追加 (最大14) @returns {boolean} */
  function addRow() {
    const rows = readGrid();
    if (rows.length >= config.MAX_DAYS) {
      setGridMessage('最大 ' + config.MAX_DAYS + ' 日分までです。');
      return false;
    }
    rows.push(analyzer.emptyRow());
    buildGrid(rows);
    return true;
  }

  /** @param {KeyboardEvent} ev */
  function onGridKeydown(ev) {
    const t = /** @type {HTMLInputElement} */ (ev.target);
    if (!t || !t.classList || !t.classList.contains('cell')) return;
    const r = Number(t.getAttribute('data-row'));
    const c = Number(t.getAttribute('data-col'));
    const rows = rowCount();
    if (ev.key === 'Enter') {
      ev.preventDefault();
      if (ev.shiftKey) {
        if (c > 0) focusCell(r, c - 1);
        else if (r > 0) focusCell(r - 1, 4);
        return;
      }
      if (c < 4) focusCell(r, c + 1);
      else if (r + 1 < rows) focusCell(r + 1, 1);
      else if (addRow()) {
        recompute();
        focusCell(r + 1, 1);
      }
      return;
    }
    if (ev.key === 'ArrowDown') {
      if (r + 1 < rows) {
        ev.preventDefault();
        focusCell(r + 1, c);
      }
      return;
    }
    if (ev.key === 'ArrowUp') {
      if (r > 0) {
        ev.preventDefault();
        focusCell(r - 1, c);
      }
      return;
    }
    const atStart = t.selectionStart === 0 && t.selectionEnd === 0;
    const atEnd = t.selectionStart === t.value.length && t.selectionEnd === t.value.length;
    const allSelected = t.selectionStart === 0 && t.selectionEnd === t.value.length;
    if (ev.key === 'ArrowLeft' && (atStart || allSelected) && c > 0) {
      ev.preventDefault();
      focusCell(r, c - 1);
    } else if (ev.key === 'ArrowRight' && (atEnd || allSelected) && c < 4) {
      ev.preventDefault();
      focusCell(r, c + 1);
    }
  }

  /** Excel 等からの貼り付け @param {ClipboardEvent} ev */
  function onGridPaste(ev) {
    const t = /** @type {HTMLInputElement} */ (ev.target);
    if (!t || !t.classList || !t.classList.contains('cell')) return;
    const text = ev.clipboardData ? ev.clipboardData.getData('text/plain') : '';
    if (!text) return;
    // 区切り文字・改行のない単一値は通常の貼り付け
    if (!/[\t\n\r,]/.test(text.trim()) && !/\S\s+\S/.test(text.trim())) return;
    ev.preventDefault();
    const parsed = parse.parsePastedTable(text);
    if (!parsed.rows.length) {
      setGridMessage('貼り付けたデータを表として解釈できませんでした。');
      return;
    }
    const startRow = Number(t.getAttribute('data-row'));
    const focusCol = Number(t.getAttribute('data-col'));
    let startCol;
    if (parsed.hasDateColumn) startCol = 0;
    else if (parsed.columnCount >= 4) startCol = 1;
    else startCol = focusCol === 0 ? 1 : focusCol;
    // 貼り付けで上書きした行の記録はクリアする (formstate.applyPaste: 純粋関数でテスト済み)
    const res = formstate.applyPaste(readGrid(), parsed.rows, startRow, startCol);
    buildGrid(res.rows);
    setGridMessage(
      res.pastedRows + ' 行を貼り付けました' +
        (parsed.headerSkipped ? '(見出し行を除外)' : '') +
        (parsed.hasDateColumn ? '(日付列あり)' : '') +
        (res.truncated ? '。最大 ' + config.MAX_DAYS + ' 日を超える ' + res.truncated + ' 行は無視しました' : '') + '。' +
        (res.clearedEventRows ? ' ' + PASTE_CLEARED_NOTICE : '')
    );
    recompute();
  }

  const PASTE_CLEARED_NOTICE = '貼り付けた行の記録(補食・間食)はクリアしました。必要に応じて再度チェックしてください。';

  /** @param {string} msg */
  function setGridMessage(msg) {
    $('grid-message').textContent = msg;
  }

  // ------------------------------------------------------------------
  // 状態の読み書き
  // ------------------------------------------------------------------
  /** @param {string} name */
  function radioValue(name) {
    const n = /** @type {HTMLInputElement|null} */ (document.querySelector('input[name="' + name + '"]:checked'));
    return n ? n.value : '';
  }
  /** @param {string} name @param {string} value */
  function setRadio(name, value) {
    document.querySelectorAll('input[name="' + name + '"]').forEach(function (n) {
      /** @type {HTMLInputElement} */ (n).checked = /** @type {HTMLInputElement} */ (n).value === value;
    });
  }
  /**
   * 数値入力欄の値。type=number で数値として解釈できない入力は空文字になるため、
   * その場合は不正値として明示的に渡す (空欄=0 U と誤解しないため)。
   * @param {string} id
   */
  function numVal(id) {
    const n = /** @type {HTMLInputElement} */ ($(id));
    if (n.validity && n.validity.badInput) return '__INVALID__';
    return n.value;
  }
  /** @param {string} id @param {string} v */
  function setVal(id, v) {
    /** @type {HTMLInputElement} */ ($(id)).value = v === null || v === undefined ? '' : String(v);
  }

  /**
   * 画面の入力欄から状態を読み取る (対応表は src/logic/formstate.js)
   * @returns {import('../logic/analyze.js').InputState}
   */
  function readState() {
    /** @type {import('../logic/formstate.js').FormValues} */
    const f = { values: {}, checks: {}, radios: {}, rows: readGrid() };
    formstate.VALUE_FIELDS.forEach(function (p) {
      const n = /** @type {HTMLInputElement} */ ($(p[0]));
      f.values[p[0]] = n.tagName === 'INPUT' && n.type === 'number' ? numVal(p[0]) : n.value;
    });
    formstate.CHECK_FIELDS.forEach(function (p) {
      f.checks[p[0]] = /** @type {HTMLInputElement} */ ($(p[0])).checked;
    });
    formstate.RADIO_FIELDS.forEach(function (p) {
      f.radios[p[0]] = radioValue(p[0]);
    });
    return formstate.formToState(f);
  }

  /**
   * 状態を画面の入力欄へ反映する (リセット時は createDefaultState() の結果を渡す)
   * @param {import('../logic/analyze.js').InputState} s
   */
  function applyState(s) {
    const f = formstate.stateToForm(s);
    Object.keys(f.values).forEach(function (id) {
      setVal(id, f.values[id]);
    });
    Object.keys(f.checks).forEach(function (id) {
      /** @type {HTMLInputElement} */ ($(id)).checked = f.checks[id];
    });
    Object.keys(f.radios).forEach(function (name) {
      setRadio(name, f.radios[name]);
    });
    buildGrid(f.rows);
    setGridMessage('');
  }

  function updateVisibility() {
    const bt = radioValue('basalType');
    document.querySelectorAll('[data-show]').forEach(function (n) {
      const k = n.getAttribute('data-show');
      const show = (k === 'basal-any' && bt !== 'none') || (k === 'basal-daily' && bt === 'daily') || (k === 'basal-awiqli' && bt === 'awiqli');
      /** @type {HTMLElement} */ (n).hidden = !show;
    });
  }

  function updateCustomBadge() {
    const preset = analyzer.getPresetTargets(radioValue('preset') || 'adult');
    const custom = TP.some(function (tp) {
      return numVal('tg-' + tp.key + '-lower') !== preset[tp.key].lower || numVal('tg-' + tp.key + '-upper') !== preset[tp.key].upper;
    });
    $('target-custom').hidden = !custom;
  }

  /** 血糖セルの入力検証表示 */
  function markCells() {
    $('grid-body').querySelectorAll('input.cell').forEach(function (n) {
      const inp = /** @type {HTMLInputElement} */ (n);
      const col = Number(inp.getAttribute('data-col'));
      inp.classList.remove('cell-invalid', 'cell-hilo', 'cell-hypo', 'cell-confirm', 'cell-excluded');
      inp.removeAttribute('aria-invalid');
      inp.removeAttribute('title');
      if (col === 0) {
        if (parse.parseDate(inp.value).status === 'invalid') {
          inp.classList.add('cell-invalid');
          inp.setAttribute('aria-invalid', 'true');
          inp.title = '日付を解釈できません(例: 2026/11/28, 11/28)';
        }
        return;
      }
      const c = parse.parseGlucoseCell(inp.value);
      if (c.kind === 'invalid') {
        inp.classList.add('cell-invalid');
        inp.setAttribute('aria-invalid', 'true');
        inp.title = c.error || '不正な入力';
      } else if (c.kind === 'HI' || c.kind === 'LO') {
        inp.classList.add('cell-hilo');
        if (c.kind === 'LO') inp.classList.add('cell-hypo');
      } else if (c.kind === 'value' && /** @type {number} */ (c.value) < config.HYPO_THRESHOLD) {
        inp.classList.add('cell-hypo');
        inp.title = '低血糖';
      } else if (c.kind === 'value' && c.confirm) {
        inp.classList.add('cell-confirm');
        inp.title = '値を再確認してください';
      }
    });
  }

  // ------------------------------------------------------------------
  // 結果の描画
  // ------------------------------------------------------------------
  const fmt = engine.fmt;
  const fmtSigned = engine.fmtSigned;

  /** @param {string} code */
  function judgmentClass(code) {
    return (
      { hypo: 'j-hypo', belowTarget: 'j-below', inRange: 'j-ok', high: 'j-high', veryHigh: 'j-veryhigh', notEvaluable: 'j-na' }[code] || 'j-na'
    );
  }
  /** @param {string} code */
  function judgmentSymbol(code) {
    return { hypo: '▼', belowTarget: '↓', inRange: '✓', high: '↑', veryHigh: '⇈', notEvaluable: '—' }[code] || '—';
  }
  /** @param {string} status */
  function statusSymbol(status) {
    return { maintain: '＝', increase: '▲', decrease: '▼', hold: '⏸', notUsed: '—', notEvaluable: '×' }[status] || '';
  }

  /** @param {string} label @param {Node|string} content @param {string} [cls] */
  function td(label, content, cls) {
    return el('td', { 'data-label': label, class: cls || null }, [content]);
  }

  /** @param {any} result */
  function render(result) {
    // エラー (計算不能)
    const eb = $('errors-box');
    dom.clear(eb);
    if (result.errors.length) {
      eb.appendChild(
        el('div', { class: 'alert alert-error', role: 'alert' }, [
          el('strong', { text: '計算不能: ' }),
          el('ul', null, result.errors.map(function (e) {
            return el('li', { text: e.message });
          }))
        ])
      );
    }
    // 警告
    const wb = $('warnings-box');
    dom.clear(wb);
    if (result.warnings.length) {
      const ul = el('ul', { class: 'warning-list' });
      result.warnings.forEach(function (w) {
        const tag = w.level === 'danger' ? '重要' : w.level === 'warning' ? '警告' : '注意';
        ul.appendChild(el('li', { class: 'w-' + w.level }, [el('span', { class: 'w-tag', text: '【' + tag + '】' }), w.message]));
      });
      wb.appendChild(el('div', { class: 'alert alert-warning' }, [el('strong', { text: '警告・注意事項' }), ul]));
    }
    // 評価期間
    $('period-info').textContent =
      '評価期間: ' + result.meta.evalPeriodLabel + '(データあり ' + result.meta.dataDays + ' 日 / 全入力 ' + result.meta.totalDays + ' 日)' +
      (result.meta.evalDayLabels.length ? ' 対象: ' + result.meta.evalDayLabels.join('、') : '') +
      (result.meta.referenceOnly ? ' ※1〜2日分のため参考評価' : '') +
      ' / 低血糖の確認は評価期間外を含む全入力データで行っています。';

    // 血糖評価表
    const evb = $('eval-body');
    dom.clear(evb);
    result.timepoints.forEach(function (t) {
      const st = t.stats;
      const detail =
        'n=' + st.n +
        (st.median !== null ? ' / 中央値 ' + fmt(st.median) : '') +
        (st.max !== null ? ' / 最高 ' + fmt(st.max) : '') +
        (st.sd !== null ? ' / SD ' + fmt(st.sd) : '') +
        (st.inRangePercent !== null ? ' / 目標範囲内の測定値割合 ' + fmt(st.inRangePercent) + '%' : '') +
        ' / <70: ' + st.hypoCount + '回 / <54: ' + st.severeHypoCount + '回' +
        (st.hiCount ? ' / HI ' + st.hiCount + '回' : '') +
        (st.loCount ? ' / LO ' + st.loCount + '回' : '') +
        (st.eventHypoCount ? ' / 前夜の低血糖(補食)記録 ' + st.eventHypoCount + '件' : '') +
        (st.excludedCount ? ' / 除外 ' + st.excludedCount + '件(補食・間食)' : '') +
        (t.allHypoCount > st.hypoCount + st.loCount + (st.eventHypoCount || 0) ? ' / 評価期間外を含む低血糖 ' + t.allHypoCount + '回' : '');
      evb.appendChild(
        el('tr', null, [
          el('th', { scope: 'row', 'data-label': '時間帯', text: t.label }),
          td('平均血糖', st.mean === null ? '—' : fmt(st.mean) + ' mg/dL', 'num'),
          td('最低値', st.minAll === null ? '—' : report.minText(st) + ' mg/dL', st.minAllExcluded ? 'num min-excluded' : 'num'),
          td('目標範囲', t.target ? t.target.lower + '〜' + t.target.upper : '不正', 'num'),
          td('判定', el('span', { class: 'judge ' + judgmentClass(t.judgment.code) }, [judgmentSymbol(t.judgment.code) + ' ' + t.judgment.label])),
          td('詳細', detail, 'detail')
        ])
      );
    });

    // グラフ
    App.chart.renderChart(/** @type {HTMLElement} */ ($('chart-wrap')), result);

    // 推奨投与量
    const rb = $('rec-body');
    // 計算不能 (errors) がある間は増量・減量の数値を決して表示しない (ロジック側でも保留済み。二重の防御)
    const numbersBlocked = result.errors.length > 0;
    dom.clear(rb);
    result.recommendations.forEach(function (r) {
      const statusText = statusSymbol(r.status) + ' ' + r.statusLabel + (r.reference ? '(参考提示・個別評価を優先)' : '') + (r.newIntro ? '/新規導入候補(参考)' : '');
      rb.appendChild(
        el('tr', { class: 'rec-' + r.status }, [
          el('th', { scope: 'row', 'data-label': 'インスリン', text: r.label }),
          td('現在量', report.currentText(r), 'num'),
          td('推奨量', numbersBlocked && (r.status === 'increase' || r.status === 'decrease') ? '—' : report.proposedText(r), 'num strong'),
          td('増減量', numbersBlocked && (r.status === 'increase' || r.status === 'decrease') ? '—' : report.changeText(r), 'num'),
          td('判定', el('span', { class: 'status status-' + r.status }, [statusText]))
        ])
      );
    });

    // 未投与モジュール
    const nb = $('naive-box');
    dom.clear(nb);
    if (result.naive) {
      const n = result.naive;
      const box = el('div', { class: 'naive ' + (n.type === 'T1' ? 'alert alert-error' : 'panel') }, [el('h3', { text: 'インスリン未投与患者の評価(' + n.type + 'DM)' })]);
      if (n.classification) box.appendChild(el('p', null, [el('strong', { text: '高血糖パターン: ' }), n.classification.label]));
      box.appendChild(el('ul', null, n.messages.map(function (m) {
        return el('li', { text: m });
      })));
      if (n.awiqliReference) box.appendChild(el('p', { class: 'hint', text: n.awiqliReference }));
      nb.appendChild(box);
    }
    $('weight-field').hidden = !(result.naive && result.naive.showWeight);

    // 優先順位
    const pb = $('priority-box');
    dom.clear(pb);
    if (result.priorities.length) {
      pb.appendChild(el('ol', { class: 'priorities' }, result.priorities.map(function (p) {
        return el('li', { text: p });
      })));
      pb.appendChild(el('p', { class: 'hint', text: '各候補は独立しています。すべての変更を同時に適用することを前提としません。' }));
    } else {
      pb.appendChild(el('p', { class: 'hint', text: '数値による調整候補はありません。' }));
    }

    // 調整理由
    const reasons = $('reasons-box');
    dom.clear(reasons);
    result.recommendations.forEach(function (r) {
      if (!r.reasons.length && !r.notes.length) return;
      reasons.appendChild(
        el('div', { class: 'reason-block' }, [
          el('h4', null, [r.label + ' ', el('span', { class: 'status status-' + r.status, text: statusSymbol(r.status) + ' ' + r.statusLabel })]),
          el('ul', null, r.reasons.concat(r.notes).map(function (x) {
            return el('li', { text: x });
          }))
        ])
      );
    });

    // 補足情報
    const sb = $('supp-box');
    dom.clear(sb);
    const t = result.tdd;
    const dl = el('dl', { class: 'supp' });
    /** @param {string} k @param {string} v */
    const add = function (k, v) {
      dl.appendChild(el('dt', { text: k }));
      dl.appendChild(el('dd', { text: v }));
    };
    if (t.awiqliWeekly !== null) {
      add('アウィクリ週投与量', fmt(t.awiqliWeekly) + ' U/週');
      add('TDD計算用の日換算値(投与量ではありません)', fmt(t.awiqliDailyEquivalentForTdd) + ' U/日相当');
    }
    add('現在のTDD', t.value === null ? '計算不能' : fmt(t.value) + ' U/日');
    add('推定ISF', result.isf.value === null ? '計算不能' : fmt(result.isf.value) + ' mg/dL/U(' + result.isf.source + ')');
    add('アルゴリズム', result.algorithmVersion);
    sb.appendChild(dl);
    if (result.exclusions.length) {
      sb.appendChild(el('h4', { text: '評価から除外した測定値(低血糖・HI/LO の確認には含めています)' }));
      sb.appendChild(el('ul', { class: 'notes' }, result.exclusions.map(function (x) {
        return el('li', { text: x.label + ' ' + TP[x.tp].label + ' ' + (x.kind === 'value' ? x.value + ' mg/dL' : x.kind) + ': ' + x.reasons.join('、') });
      })));
    }
    // 血糖グリッド上でも除外セルを示す
    result.exclusions.forEach(function (x) {
      const c = cellAt(x.rowIndex, x.tp + 1);
      if (c) {
        c.classList.add('cell-excluded');
        c.title = (c.title ? c.title + ' / ' : '') + '評価から除外: ' + x.reasons.join('、');
      }
    });

    const db = $('dev-body');
    dom.clear(db);
    result.timepoints.forEach(function (tp) {
      db.appendChild(
        el('tr', null, [
          el('th', { scope: 'row', 'data-label': '時間帯', text: tp.label }),
          td('逸脱量', tp.deviation === null ? '—' : fmtSigned(tp.deviation), 'num'),
          td('理論的補正量', tp.referenceCorrection === null ? '—' : fmtSigned(tp.referenceCorrection) + '(理論値)', 'num')
        ])
      );
    });
    const deb = $('delta-body');
    dom.clear(deb);
    result.deltas.forEach(function (d) {
      deb.appendChild(
        el('tr', null, [
          el('th', { scope: 'row', 'data-label': '区間', text: d.label }),
          td('平均変動', d.mean === null ? '—' : fmtSigned(d.mean), 'num'),
          td('ペア数', String(d.n), 'num')
        ])
      );
    });
    const nl = $('notes-list');
    dom.clear(nl);
    result.notes.forEach(function (n) {
      nl.appendChild(el('li', { text: n }));
    });
  }

  // ------------------------------------------------------------------
  // 再計算・コピー・リセット
  // ------------------------------------------------------------------
  function recompute() {
    updateVisibility();
    updateCustomBadge();
    markCells();
    try {
      lastResult = analyzer.analyze(readState());
      render(lastResult);
    } catch (e) {
      lastResult = null;
      const eb = $('errors-box');
      dom.clear(eb);
      eb.appendChild(el('div', { class: 'alert alert-error', role: 'alert', text: '内部エラーにより計算できませんでした。入力を確認してください。(' + (e && e.message ? e.message : String(e)) + ')' }));
    }
  }

  function copyResult() {
    const status = $('copy-status');
    if (!lastResult) {
      status.textContent = 'コピーできる結果がありません。';
      return;
    }
    const text = report.toPlainText(lastResult);
    const fallback = function () {
      $('copy-fallback').hidden = false;
      const ta = /** @type {HTMLTextAreaElement} */ ($('copy-text'));
      ta.value = text;
      ta.focus();
      ta.select();
      status.textContent = '';
    };
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      navigator.clipboard.writeText(text).then(
        function () {
          status.textContent = '結果をクリップボードにコピーしました。';
        },
        fallback
      );
    } else {
      fallback();
    }
  }

  /** コピー用の欄を閉じ、内容 (患者データ) を消去する */
  function closeCopyFallback() {
    /** @type {HTMLTextAreaElement} */ ($('copy-text')).value = '';
    $('copy-fallback').hidden = true;
  }

  function resetAll() {
    if (!root.confirm('入力したすべてのデータを消去して初期状態に戻します。よろしいですか?')) return;
    applyState(analyzer.createDefaultState());
    /** @type {HTMLTextAreaElement} */ ($('copy-text')).value = '';
    $('copy-fallback').hidden = true;
    $('copy-status').textContent = '全データをリセットしました。';
    recompute();
  }

  function init() {
    $('algo-version').textContent = config.ALGORITHM_VERSION;
    $('spec-version').textContent = config.SPEC_VERSION;
    buildTargetTable();
    App.chart.renderLegend(/** @type {HTMLElement} */ ($('chart-legend')));
    applyState(analyzer.createDefaultState());

    const main = $('app');
    main.addEventListener('input', function (ev) {
      const t = /** @type {HTMLElement} */ (ev.target);
      if (t && t.getAttribute && t.getAttribute('name') === 'preset') return; // change で処理
      recompute();
    });
    main.addEventListener('change', function (ev) {
      const t = /** @type {HTMLInputElement} */ (ev.target);
      if (t && t.name === 'preset') {
        const p = analyzer.getPresetTargets(t.value);
        TP.forEach(function (tp) {
          setVal('tg-' + tp.key + '-lower', p[tp.key].lower);
          setVal('tg-' + tp.key + '-upper', p[tp.key].upper);
        });
      }
      recompute();
    });
    const grid = $('grid-body');
    grid.addEventListener('keydown', onGridKeydown);
    grid.addEventListener('paste', onGridPaste);
    $('btn-add-row').addEventListener('click', function () {
      if (addRow()) recompute();
    });
    $('btn-remove-row').addEventListener('click', function () {
      const rows = readGrid();
      if (rows.length <= 1) return;
      const last = rows[rows.length - 1];
      const hasContent = last.date.trim() !== '' || last.values.some(function (v) { return v.trim() !== ''; }) || last.events.nocturnalHypo || config.EVENTS.SNACK_KEYS.some(function (k) { return last.events.snack[k]; });
      if (hasContent && !root.confirm('最終行には入力があります。削除しますか?')) return;
      rows.pop();
      buildGrid(rows);
      recompute();
    });
    $('btn-copy').addEventListener('click', copyResult);
    $('btn-copy-close').addEventListener('click', closeCopyFallback);
    // ページを離れる際にコピー用テキスト (患者データを含む) を消去する
    root.addEventListener('pagehide', closeCopyFallback);
    $('btn-reset').addEventListener('click', resetAll);
    recompute();
  }

  App.ui = Object.freeze({ readState, applyState, recompute });

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})(typeof self !== 'undefined' ? self : this);
