/**
 * 増減量の計算と端数処理 (純粋関数) 仕様書 §11
 *
 * - 持効型・超速効型は 1 U 刻み。
 * - 割合による増減量は過剰調整を避ける方向 (変更量の絶対値を切り捨て) に整数化し、変更する場合は最低 1 U。
 * - アウィクリは 10 U 刻み。
 * - 結果は負にならない。
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('../config.js'));
  } else {
    root.InsulinApp = root.InsulinApp || {};
    root.InsulinApp.dosing = factory(root.InsulinApp.config);
  }
})(typeof self !== 'undefined' ? self : this, function (config) {
  'use strict';

  /** 浮動小数点誤差対策 */
  const EPS = 1e-9;

  /**
   * 割合 (%) による変更量: 切り捨て、最低 MIN_CHANGE_UNITS
   * @param {number} dose @param {number} percent
   * @returns {number}
   */
  function percentChangeUnits(dose, percent) {
    const raw = (dose * percent) / 100;
    const floored = Math.floor(raw + EPS);
    return Math.max(config.MIN_CHANGE_UNITS, floored);
  }

  /**
   * 増量幅表から増量単位数を求める
   * @param {number} dose 現在量 (整数, >=1)
   * @param {ReadonlyArray<{min:number, max:number|null, type:string, value:number}>} table
   * @returns {number|null}  該当なし (0 U 等) は null
   */
  function incrementFromTable(dose, table) {
    if (typeof dose !== 'number' || !Number.isFinite(dose) || dose < 1) return null;
    for (let i = 0; i < table.length; i++) {
      const row = table[i];
      if (dose >= row.min && (row.max === null || dose <= row.max)) {
        return row.type === 'fixed' ? row.value : percentChangeUnits(dose, row.value);
      }
    }
    // 表の隙間 (例: 9.5) は存在しない前提 (整数のみ受け付ける) だが、安全側で null
    return null;
  }

  /** 持効型の増量単位数 @param {number} dose */
  function basalIncrement(dose) {
    return incrementFromTable(dose, config.BASAL_INCREMENT_TABLE);
  }

  /** 超速効型の増量単位数 @param {number} dose */
  function bolusIncrement(dose) {
    return incrementFromTable(dose, config.BOLUS_INCREMENT_TABLE);
  }

  /**
   * 割合減量の結果
   * @param {number} dose 現在量 (>=1)
   * @param {number} percent 10 | 20
   * @returns {{change:number, proposed:number}|null}
   */
  function reduceByPercent(dose, percent) {
    if (typeof dose !== 'number' || !Number.isFinite(dose) || dose <= 0) return null;
    const units = Math.min(dose, percentChangeUnits(dose, percent));
    const proposed = Math.max(0, dose - units);
    return { change: -(dose - proposed), proposed };
  }

  /**
   * アウィクリの増減 (10 U 刻み、負にならない)
   * @param {number} weekly 現在の週投与量
   * @param {number} delta  +/-10, +/-20
   * @returns {{change:number, proposed:number}}
   */
  function awiqliAdjust(weekly, delta) {
    const step = config.AWIQLI.STEP;
    let proposed = weekly + delta;
    proposed = Math.round(proposed / step) * step;
    if (proposed < 0) proposed = 0;
    return { change: proposed - weekly, proposed };
  }

  return Object.freeze({ percentChangeUnits, basalIncrement, bolusIncrement, reduceByPercent, awiqliAdjust });
});
