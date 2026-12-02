/**
 * 入力の解析・検証 (純粋関数)
 * - 全角→半角正規化
 * - 血糖セル (数値 / HI / LO / 空欄 / 不正)
 * - 投与量などの数値フィールド
 * - 日付
 * - Excel 等からの貼り付け (TSV / CSV / 空白区切り、日付列・見出し行は任意)
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('../config.js'));
  } else {
    root.InsulinApp = root.InsulinApp || {};
    root.InsulinApp.parse = factory(root.InsulinApp.config);
  }
})(typeof self !== 'undefined' ? self : this, function (config) {
  'use strict';

  /**
   * 全角英数字・記号を半角に正規化し、前後の空白を除去する。
   * @param {unknown} raw
   * @returns {string}
   */
  function normalizeText(raw) {
    if (raw === null || raw === undefined) return '';
    let s = String(raw);
    if (typeof s.normalize === 'function') s = s.normalize('NFKC');
    // NFKC で変換されない長音・マイナス類をハイフンへ
    s = s.replace(/[−‐-―ー－]/g, '-');
    s = s.replace(/^["']+|["']+$/g, '');
    return s.trim();
  }

  /**
   * @typedef {Object} GlucoseCell
   * @property {'empty'|'value'|'HI'|'LO'|'invalid'} kind
   * @property {number} [value]
   * @property {string} raw
   * @property {string} [error]  不正理由
   * @property {boolean} [confirm]  再確認が必要な値
   */

  /**
   * 血糖セルを解析する。0・負数・非数値は不正、HI/LO はそのまま保持 (数値に変換しない)。
   * @param {unknown} raw
   * @returns {GlucoseCell}
   */
  function parseGlucoseCell(raw) {
    const text = normalizeText(raw);
    const original = raw === null || raw === undefined ? '' : String(raw);
    if (text === '') return { kind: 'empty', raw: original };
    const upper = text.toUpperCase();
    if (upper === 'HI' || upper === 'HIGH') return { kind: 'HI', raw: original };
    if (upper === 'LO' || upper === 'LOW') return { kind: 'LO', raw: original };
    if (!/^-?\d+(\.\d+)?$/.test(text)) {
      return { kind: 'invalid', raw: original, error: '数値・HI・LO 以外の入力' };
    }
    const value = Number(text);
    if (!Number.isFinite(value)) return { kind: 'invalid', raw: original, error: '数値として解釈できません' };
    if (value === 0) return { kind: 'invalid', raw: original, error: '0 は血糖値として扱いません' };
    if (value < 0) return { kind: 'invalid', raw: original, error: '負の値は入力できません' };
    if (value < config.GLUCOSE_VALID_RANGE.min || value > config.GLUCOSE_VALID_RANGE.max) {
      return {
        kind: 'invalid',
        raw: original,
        error:
          '測定範囲外の値です(' +
          config.GLUCOSE_VALID_RANGE.min +
          '〜' +
          config.GLUCOSE_VALID_RANGE.max +
          ' mg/dL の範囲外。測定器表示が HI/LO の場合は HI/LO と入力)'
      };
    }
    /** @type {GlucoseCell} */
    const cell = { kind: 'value', value, raw: original };
    if (value > config.GLUCOSE_CONFIRM_ABOVE) cell.confirm = true;
    return cell;
  }

  /**
   * 数値フィールド (投与量・体重・ISF・目標値・日数) を解析する。
   * @param {unknown} raw
   * @param {{allowEmpty?: boolean, integer?: boolean, min?: number, max?: number, step?: number}} [opts]
   * @returns {{status: 'empty'|'ok'|'invalid', value: number|null, error?: string}}
   */
  function parseNumberField(raw, opts) {
    const o = opts || {};
    const text = normalizeText(raw);
    if (text === '') return { status: 'empty', value: null };
    if (!/^-?\d+(\.\d+)?$/.test(text)) return { status: 'invalid', value: null, error: '数値ではありません' };
    const value = Number(text);
    if (!Number.isFinite(value)) return { status: 'invalid', value: null, error: '数値ではありません' };
    if (value < 0) return { status: 'invalid', value: null, error: '負の値は入力できません' };
    if (o.integer && !Number.isInteger(value)) return { status: 'invalid', value: null, error: '整数で入力してください' };
    if (o.step && !(Number.isInteger(value) && value % o.step === 0)) {
      return { status: 'invalid', value: null, error: o.step + ' 刻み(整数)で入力してください' };
    }
    if (typeof o.min === 'number' && value < o.min) return { status: 'invalid', value: null, error: o.min + ' 以上で入力してください' };
    if (typeof o.max === 'number' && value > o.max) return { status: 'invalid', value: null, error: o.max + ' 以下で入力してください' };
    return { status: 'ok', value };
  }

  /**
   * @typedef {Object} ParsedDate
   * @property {'empty'|'ok'|'invalid'} status
   * @property {number|null} [year]
   * @property {number} [month]
   * @property {number} [day]
   * @property {string} raw
   */

  /**
   * 日付文字列を解析する。対応: YYYY-MM-DD, YYYY/MM/DD, YYYY.MM.DD, YYYY年M月D日, M/D, M-D, M月D日。
   * 純粋な数値 (例 "120") は日付として扱わない。
   * @param {unknown} raw
   * @returns {ParsedDate}
   */
  function parseDate(raw) {
    const original = raw === null || raw === undefined ? '' : String(raw);
    const text = normalizeText(raw);
    if (text === '') return { status: 'empty', raw: original };
    let m = text.match(/^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?(?:\s*\(.\))?$/);
    let year = null;
    let month;
    let day;
    if (m) {
      year = Number(m[1]);
      month = Number(m[2]);
      day = Number(m[3]);
    } else {
      m = text.match(/^(\d{1,2})[-/月](\d{1,2})日?(?:\s*\(.\))?$/);
      if (!m) return { status: 'invalid', raw: original };
      month = Number(m[1]);
      day = Number(m[2]);
    }
    if (month < 1 || month > 12 || day < 1) return { status: 'invalid', raw: original };
    const checkYear = year === null ? 2000 : year; // 年なしは閏年で検証 (2/29 を許容)
    const dim = new Date(Date.UTC(checkYear, month, 0)).getUTCDate();
    if (day > dim) return { status: 'invalid', raw: original };
    return { status: 'ok', year, month, day, raw: original };
  }

  /**
   * 年付き日付を UTC 日番号 (1970-01-01 からの日数) に変換する。
   * @param {number} y @param {number} m @param {number} d
   * @returns {number}
   */
  function dayNumber(y, m, d) {
    return Math.round(Date.UTC(y, m - 1, d) / 86400000);
  }

  /**
   * 1つのセルが「日付らしい」か
   * @param {string} s
   */
  function looksLikeDate(s) {
    return parseDate(s).status === 'ok';
  }

  /**
   * 1つのセルが血糖データ (数値/HI/LO/空欄) として解釈できるか
   * @param {string} s
   */
  function looksLikeGlucose(s) {
    const t = normalizeText(s).toUpperCase();
    return t === '' || t === 'HI' || t === 'LO' || t === 'HIGH' || t === 'LOW' || /^-?\d+(\.\d+)?$/.test(t);
  }

  /**
   * 貼り付けテキストを表として解析する。
   * 区切り: タブがあればタブ、なければカンマ、なければ空白。
   * 先頭行が日付でも血糖値でもない文字列を含む場合は見出し行として除外する。
   * 先頭列が日付 (または5列以上ある行で先頭が空欄) の場合は日付列ありと判定する。
   * @param {string} text
   * @returns {{rows: string[][], hasDateColumn: boolean, headerSkipped: boolean, columnCount: number}}
   */
  function parsePastedTable(text) {
    const src = String(text === null || text === undefined ? '' : text).replace(/\r\n?/g, '\n');
    const lines = src.split('\n');
    while (lines.length && lines[lines.length - 1].trim() === '') lines.pop();
    while (lines.length && lines[0].trim() === '') lines.shift();
    if (!lines.length) return { rows: [], hasDateColumn: false, headerSkipped: false, columnCount: 0 };
    let sep;
    if (src.indexOf('\t') >= 0) sep = '\t';
    else if (src.indexOf(',') >= 0) sep = ',';
    else sep = null;
    /** @type {string[][]} */
    let rows = lines.map(function (line) {
      const cells = sep ? line.split(sep) : line.trim().split(/[\s　]+/);
      return cells.map(function (c) {
        return normalizeText(c);
      });
    });
    let headerSkipped = false;
    if (rows.length) {
      const first = rows[0];
      const nonData = first.some(function (c) {
        return c !== '' && !looksLikeDate(c) && !looksLikeGlucose(c);
      });
      if (nonData) {
        rows = rows.slice(1);
        headerSkipped = true;
      }
    }
    let columnCount = 0;
    rows.forEach(function (r) {
      if (r.length > columnCount) columnCount = r.length;
    });
    const hasDateColumn = rows.some(function (r) {
      return r.length > 0 && looksLikeDate(r[0]);
    }) || columnCount >= 5;
    return { rows, hasDateColumn, headerSkipped, columnCount };
  }

  return Object.freeze({
    normalizeText,
    parseGlucoseCell,
    parseNumberField,
    parseDate,
    dayNumber,
    parsePastedTable
  });
});
