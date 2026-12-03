/**
 * 血糖推移グラフ (SVG を手書きで生成。外部ライブラリなし)
 * - 横軸: 日付・測定時点 / 縦軸: 血糖値 (mg/dL)
 * - 目標範囲を背景帯で表示 (時点ごとに異なる範囲)
 * - 欠測・HI・LO・連続しない日の間は線を結ばない (補間しない)
 * - 低血糖は赤の下向き三角 (形でも区別)、高値は橙の四角、著明な高値は橙のひし形、適正は緑の丸、目標未満は赤の白抜き丸
 */
(function (root) {
  'use strict';
  const App = root.InsulinApp;
  const dom = App.dom;
  const config = App.config;

  const SLOT_W = 26;
  const PAD_L = 44;
  const PAD_R = 12;
  const PAD_T = 24;
  const PAD_B = 46;
  const PLOT_H = 220;
  const TP_SHORT = ['朝', '昼', '夕', '眠'];

  /**
   * 値の分類
   * @param {number} v @param {{lower:number, upper:number}|null} t
   */
  function classify(v, t) {
    if (v < config.HYPO_THRESHOLD) return 'hypo';
    if (v >= config.SEVERE_HYPER_THRESHOLD) return 'veryhigh';
    if (!t) return 'unknown';
    if (v < t.lower) return 'below';
    if (v > t.upper) return 'high';
    return 'ok';
  }

  /**
   * マーカーを作成
   * @param {string} cls @param {number} x @param {number} y @param {string} title
   */
  function marker(cls, x, y, title) {
    let shape;
    if (cls === 'hypo') {
      const s = 7;
      shape = dom.svg('path', { d: 'M' + (x - s) + ' ' + (y - s * 0.8) + ' L' + (x + s) + ' ' + (y - s * 0.8) + ' L' + x + ' ' + (y + s) + ' Z', class: 'pt pt-hypo' });
    } else if (cls === 'high') {
      shape = dom.svg('rect', { x: x - 4.5, y: y - 4.5, width: 9, height: 9, class: 'pt pt-high' });
    } else if (cls === 'veryhigh') {
      const s = 6.5;
      shape = dom.svg('path', { d: 'M' + x + ' ' + (y - s) + ' L' + (x + s) + ' ' + y + ' L' + x + ' ' + (y + s) + ' L' + (x - s) + ' ' + y + ' Z', class: 'pt pt-veryhigh' });
    } else if (cls === 'below') {
      shape = dom.svg('circle', { cx: x, cy: y, r: 4.5, class: 'pt pt-below' });
    } else if (cls === 'excluded') {
      shape = dom.svg('circle', { cx: x, cy: y, r: 5, class: 'pt pt-excluded' });
    } else if (cls === 'ok') {
      shape = dom.svg('circle', { cx: x, cy: y, r: 4.5, class: 'pt pt-ok' });
    } else {
      shape = dom.svg('circle', { cx: x, cy: y, r: 4, class: 'pt pt-unknown' });
    }
    shape.appendChild(dom.svg('title', { text: title }));
    return shape;
  }

  /**
   * 凡例 (形 + 文字)
   * @param {HTMLElement} container
   */
  function renderLegend(container) {
    dom.clear(container);
    const items = [
      ['hypo', '低血糖(<70)▼'],
      ['below', '目標未満 ○'],
      ['ok', '適正 ●'],
      ['high', '高値 ■'],
      ['veryhigh', '著明な高値(≥300)◆'],
      ['excluded', config.EVENTS.EXCLUDED_LEGEND + ' ◌(低血糖は▼のまま点線の輪)'],
      ['band', '目標範囲(背景)'],
      ['outeval', '評価期間外(淡色)']
    ];
    items.forEach(function (it) {
      const s = dom.svg('svg', { width: 16, height: 16, viewBox: '0 0 16 16', 'aria-hidden': 'true', focusable: 'false' });
      if (it[0] === 'band') s.appendChild(dom.svg('rect', { x: 1, y: 3, width: 14, height: 10, class: 'band' }));
      else if (it[0] === 'outeval') s.appendChild(dom.svg('rect', { x: 1, y: 1, width: 14, height: 14, class: 'out-eval-bg' }));
      else s.appendChild(marker(it[0], 8, 8, it[1]));
      container.appendChild(dom.el('span', { class: 'legend-item' }, [s, it[1]]));
    });
    container.appendChild(dom.el('span', { class: 'legend-item' }, [dom.el('span', { class: 'legend-hilo', text: 'HI/LO' }), ' 数値に変換せず文字で表示']));
  }

  /**
   * グラフを描画
   * @param {HTMLElement} container
   * @param {any} result analyze() の結果
   */
  function renderChart(container, result) {
    dom.clear(container);
    const series = result.series || [];
    if (!series.length) {
      container.appendChild(dom.el('p', { class: 'hint', text: '血糖データが入力されていません。' }));
      return;
    }
    const targets = result.timepoints.map(function (t) {
      return t.target;
    });
    let maxV = 300;
    let minV = 40;
    series.forEach(function (d) {
      d.cells.forEach(function (c) {
        if (c.kind === 'value') {
          if (c.value > maxV) maxV = c.value;
          if (c.value < minV) minV = c.value;
        }
      });
    });
    targets.forEach(function (t) {
      if (t && t.upper > maxV) maxV = t.upper;
    });
    const yMax = Math.ceil((maxV + 10) / 50) * 50;
    const yMin = Math.max(0, Math.floor((minV - 10) / 20) * 20);
    const slots = series.length * 4;
    const W = PAD_L + slots * SLOT_W + PAD_R;
    const H = PAD_T + PLOT_H + PAD_B;
    /** @param {number} v */
    const yOf = function (v) {
      return PAD_T + PLOT_H - ((v - yMin) / (yMax - yMin)) * PLOT_H;
    };
    /** @param {number} i */
    const xOf = function (i) {
      return PAD_L + i * SLOT_W + SLOT_W / 2;
    };

    const hypoCount = series.reduce(function (acc, d) {
      return acc + d.cells.filter(function (c) {
        return (c.kind === 'value' && c.value < config.HYPO_THRESHOLD) || c.kind === 'LO';
      }).length;
    }, 0);
    const svgEl = dom.svg('svg', {
      viewBox: '0 0 ' + W + ' ' + H,
      width: W,
      height: H,
      class: 'chart',
      role: 'img',
      'aria-label': '血糖推移グラフ: ' + series.length + '日分。低血糖 ' + hypoCount + ' 件。数値は血糖評価表を参照。'
    });

    // 評価期間外の背景
    series.forEach(function (d, di) {
      if (!d.inEval) svgEl.appendChild(dom.svg('rect', { x: PAD_L + di * 4 * SLOT_W, y: PAD_T, width: 4 * SLOT_W, height: PLOT_H, class: 'out-eval-bg' }));
    });
    // 目標範囲帯
    series.forEach(function (d, di) {
      for (let t = 0; t < 4; t++) {
        const tg = targets[t];
        if (!tg) continue;
        const top = yOf(Math.min(tg.upper, yMax));
        const bottom = yOf(Math.max(tg.lower, yMin));
        svgEl.appendChild(dom.svg('rect', { x: PAD_L + (di * 4 + t) * SLOT_W, y: top, width: SLOT_W, height: Math.max(0, bottom - top), class: 'band' }));
      }
    });
    // Y 軸グリッド
    for (let v = Math.ceil(yMin / 50) * 50; v <= yMax; v += 50) {
      const y = yOf(v);
      svgEl.appendChild(dom.svg('line', { x1: PAD_L, x2: W - PAD_R, y1: y, y2: y, class: 'grid-line' }));
      svgEl.appendChild(dom.svg('text', { x: PAD_L - 6, y: y + 4, class: 'axis-label', 'text-anchor': 'end', text: String(v) }));
    }
    // 低血糖ライン (70) と 300 ライン
    [[config.HYPO_THRESHOLD, 'hypo-line'], [config.SEVERE_HYPER_THRESHOLD, 'hyper-line']].forEach(function (p) {
      if (p[0] < yMin || p[0] > yMax) return;
      const y = yOf(p[0]);
      svgEl.appendChild(dom.svg('line', { x1: PAD_L, x2: W - PAD_R, y1: y, y2: y, class: p[1] }));
      svgEl.appendChild(dom.svg('text', { x: W - PAD_R - 2, y: y - 3, class: 'axis-label ' + p[1] + '-label', 'text-anchor': 'end', text: String(p[0]) }));
    });
    // 日の区切りとラベル
    series.forEach(function (d, di) {
      const x0 = PAD_L + di * 4 * SLOT_W;
      if (di > 0) svgEl.appendChild(dom.svg('line', { x1: x0, x2: x0, y1: PAD_T, y2: PAD_T + PLOT_H, class: d.consecutiveWithPrev ? 'day-sep' : 'day-sep day-gap' }));
      for (let t = 0; t < 4; t++) {
        svgEl.appendChild(dom.svg('text', { x: xOf(di * 4 + t), y: PAD_T + PLOT_H + 14, class: 'tp-label', 'text-anchor': 'middle', text: TP_SHORT[t] }));
      }
      svgEl.appendChild(dom.svg('text', { x: x0 + 2 * SLOT_W, y: PAD_T + PLOT_H + 32, class: 'day-label', 'text-anchor': 'middle', text: d.label }));
    });
    // 折れ線 (隣接した有効値のみ結ぶ)
    let prev = null;
    series.forEach(function (d, di) {
      d.cells.forEach(function (c, t) {
        const idx = di * 4 + t;
        if (c.kind !== 'value' || c.excluded) {
          prev = null; // 欠測・HI/LO・除外値は線で結ばない
          return;
        }
        const cur = { idx, x: xOf(idx), y: yOf(c.value) };
        const linked = prev && prev.idx === idx - 1 && (t !== 0 || d.consecutiveWithPrev);
        if (linked) svgEl.appendChild(dom.svg('line', { x1: prev.x, y1: prev.y, x2: cur.x, y2: cur.y, class: d.inEval ? 'series-line' : 'series-line out-eval' }));
        prev = cur;
      });
    });
    // マーカー
    series.forEach(function (d, di) {
      d.cells.forEach(function (c, t) {
        const idx = di * 4 + t;
        const x = xOf(idx);
        const label = d.label + ' ' + config.TIMEPOINTS[t].label + ' ';
        if (c.kind === 'value') {
          const base = classify(c.value, targets[t]);
          // 除外値: 白抜きの点線マーカー。ただし低血糖は強調 (▼) を保ち、点線の輪を重ねる
          const cls = c.excluded && base !== 'hypo' ? 'excluded' : base;
          const title = label + c.value + ' mg/dL' + (c.excluded ? '(' + config.EVENTS.EXCLUDED_LEGEND + ')' : '');
          const m = marker(cls, x, yOf(c.value), title);
          if (!d.inEval) m.setAttribute('class', m.getAttribute('class') + ' out-eval');
          if (c.excluded && base === 'hypo') svgEl.appendChild(dom.svg('circle', { cx: x, cy: yOf(c.value), r: 9, class: 'excluded-ring' }));
          svgEl.appendChild(m);
        } else if (c.kind === 'HI' || c.kind === 'LO') {
          const y = c.kind === 'HI' ? PAD_T + 10 : PAD_T + PLOT_H - 4;
          const tx = dom.svg('text', { x, y, 'text-anchor': 'middle', class: c.kind === 'HI' ? 'hilo hi' : 'hilo lo', text: c.kind });
          tx.appendChild(dom.svg('title', { text: label + c.kind }));
          svgEl.appendChild(tx);
        }
      });
    });
    svgEl.appendChild(dom.svg('text', { x: 4, y: 12, class: 'axis-label', text: 'mg/dL' }));
    container.appendChild(svgEl);
  }

  App.chart = Object.freeze({ renderChart, renderLegend, classify });
})(typeof self !== 'undefined' ? self : this);
