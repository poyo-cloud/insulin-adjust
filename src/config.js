/**
 * インスリン調整支援 設定値(定数)一覧
 *
 * すべての閾値・増減幅・プリセット・調整間隔をここに集約する。
 * 各定数には出典区分を付記する:
 *   [GL]  = ガイドライン・添付文書・臨床試験に基づく値 (仕様書 v1.0 に記載)
 *   [APP] = アプリ独自の暫定値 (アプリ独自暫定値。臨床使用前に要検証)
 *   [SPEC-APP] = 仕様書に記載されているが、仕様書自身が「アプリ独自の暫定基準」と明記している値
 *
 * 読み込み方式: ブラウザでは classic script (window.InsulinApp.config)、Node では require。
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.InsulinApp = root.InsulinApp || {};
    root.InsulinApp.config = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /** アルゴリズムのバージョン [APP] */
  const ALGORITHM_VERSION = '1.2.0';
  /** 準拠する仕様書のバージョン */
  const SPEC_VERSION = 'v1.0';

  /** 測定時点 (表示順) */
  const TIMEPOINTS = Object.freeze([
    { key: 'fasting', label: '朝食前' },
    { key: 'preLunch', label: '昼食前' },
    { key: 'preDinner', label: '夕食前' },
    { key: 'bedtime', label: '眠前' }
  ]);

  /**
   * 目標血糖プリセット (mg/dL) [GL]
   * 仕様書 §5 (ADA Standards of Care 2026 Section 6 / 13 を参考とした値)
   */
  const TARGET_PRESETS = Object.freeze({
    adult: Object.freeze({
      label: '成人',
      fasting: Object.freeze({ lower: 80, upper: 130 }),
      preLunch: Object.freeze({ lower: 80, upper: 130 }),
      preDinner: Object.freeze({ lower: 80, upper: 130 }),
      bedtime: Object.freeze({ lower: 100, upper: 150 })
    }),
    elderly: Object.freeze({
      label: '高齢者',
      fasting: Object.freeze({ lower: 100, upper: 180 }),
      preLunch: Object.freeze({ lower: 100, upper: 180 }),
      preDinner: Object.freeze({ lower: 100, upper: 180 }),
      bedtime: Object.freeze({ lower: 110, upper: 200 })
    })
  });
  const DEFAULT_PRESET = 'adult';
  const DEFAULT_DIABETES_TYPE = 'T2';

  /** 低血糖 (<70) [GL] */
  const HYPO_THRESHOLD = 70;
  /** 臨床的に重要な低血糖 (<54) [GL] */
  const SEVERE_HYPO_THRESHOLD = 54;
  /** 著明な高血糖 (>=300) [SPEC-APP] 仕様書 §13 */
  const SEVERE_HYPER_THRESHOLD = 300;
  /** T1DM ケトン体評価を促す閾値 (>=250) [GL] 仕様書 §13 */
  const T1_KETONE_THRESHOLD = 250;

  /** 夜間の著明な低下: 夜間平均変動がこの値以下で Basal 増量保留 (<= -50) [SPEC-APP] */
  const NOCTURNAL_DROP_THRESHOLD = -50;
  /**
   * 夜間の個別ペアの著明な低下: いずれか1組でもこの値以下なら Basal (持効型・アウィクリ) 増量を保留 (<= -50)
   * [APP] 安全側の追加 (医師確認済み D2)。仕様書は平均のみ規定。
   */
  const OVERNIGHT_SINGLE_PAIR_DROP_HOLD = -50;
  /**
   * 夜間上昇の注記: 夜間平均変動がこの値以上で「Basal不足の可能性」を表示 [APP]
   * 仕様書は「上昇している場合」とのみ記載し閾値未定義。ノイズを避けるため Bolus 上昇基準と同じ 30 を暫定採用。
   */
  const NOCTURNAL_RISE_NOTE_THRESHOLD = 30;
  /** Bolus: 食前高値からの平均上昇がこの値以上で増量候補 (>= 30) [SPEC-APP] 仕様書が独自暫定基準と明記 */
  const BOLUS_RISE_THRESHOLD = 30;
  /**
   * Bolus: 食前→次時点の平均変動がこの値以下を「著明な血糖低下」とし増量保留 (<= -50) [APP]
   * 仕様書に数値の定義なし。夜間低下基準と同じ -50 を暫定採用。
   */
  const BOLUS_MARKED_DROP_THRESHOLD = -50;

  /** 増量提案に必要な最小ペア数 (夜間変動・Bolus食前後) [SPEC-APP] 仕様書 §10 (夜間) / Bolus は [APP] で同値採用 */
  const MIN_PAIRS_FOR_PROPOSAL = 2;
  /** 増量提案に必要な評価時点の最小有効データ数 [APP] */
  const MIN_VALUES_FOR_INCREASE = 2;
  /** 通常の数値提案に必要な評価期間内のデータ日数 (1〜2日分は参考評価) [GL] 仕様書 §8 */
  const MIN_DAYS_FOR_NUMERIC = 3;

  /**
   * 持効型インスリン増量幅 [GL] 仕様書 §11
   * min〜max の現在量に適用 (max=null は上限なし)。type: 'fixed' | 'percent'
   */
  const BASAL_INCREMENT_TABLE = Object.freeze([
    Object.freeze({ min: 1, max: 9, type: 'fixed', value: 1 }),
    Object.freeze({ min: 10, max: 20, type: 'fixed', value: 2 }),
    Object.freeze({ min: 21, max: null, type: 'percent', value: 10 })
  ]);
  /** 超速効型インスリン増量幅 [GL] 仕様書 §11 */
  const BOLUS_INCREMENT_TABLE = Object.freeze([
    Object.freeze({ min: 1, max: 9, type: 'fixed', value: 1 }),
    Object.freeze({ min: 10, max: null, type: 'percent', value: 10 })
  ]);
  /** 減量率 (%) [GL] 仕様書 §11 */
  const REDUCTION_STANDARD_PERCENT = 10;
  const REDUCTION_SEVERE_PERCENT = 20;
  /** 「反復する低血糖」とみなす同一時点の低血糖回数 [APP] (仕様書に定義なし) */
  const REPEATED_HYPO_COUNT = 2;
  /** 変更時の最小変更量 (U) [GL] 仕様書 §11 端数処理 */
  const MIN_CHANGE_UNITS = 1;

  /** アウィクリ (週1回 Basal) [GL] 仕様書 §11 / 国内添付文書 / ONWARDS 3 */
  const AWIQLI = Object.freeze({
    STEP: 10, // 10 U 刻み
    INCREASE_LARGE: 20, // +20 U/週
    INCREASE_SMALL: 10, // +10 U/週
    DECREASE_NO_HYPO: 10, // -10 U/週 (参考)
    DECREASE_HYPO: 20, // -20 U/週 (参考)
    LOW_DOSE_LIMIT: 70, // 低用量 = 70 U/週未満
    SMALL_DEVIATION: 20, // 上限からの逸脱 20 mg/dL 未満で +10
    WINDOW_DAYS_BEFORE: 2, // 投与日とその前2日間
    MIN_VALUES_IN_WINDOW: 2, // [APP] 窓内の最小有効値数
    START_DOSE_REFERENCE_TEXT: '国内添付文書: 開始量 70 U/週以下'
  });

  /** 調整間隔 (現在量での最小経過日数) [GL] 仕様書 §11 */
  const ADJUSTMENT_INTERVAL_DAYS = Object.freeze({
    basalDaily: 3,
    bolus: 3,
    awiqli: 7
  });

  /** ISF [GL] 仕様書 §7 (1800ルール / 未投与時 30) */
  const ISF_RULE_CONSTANT = 1800;
  const ISF_DEFAULT_NAIVE = 30;
  /** ISF 手動入力の妥当範囲 (mg/dL/U) [APP] */
  const ISF_MANUAL_RANGE = Object.freeze({ min: 1, max: 500 });

  /** 入力行数 [SPEC-APP] 仕様書 §8 */
  const DEFAULT_ROWS = 3;
  const MAX_DAYS = 14;
  /** 評価期間の選択肢 [SPEC-APP] */
  const EVAL_PERIODS = Object.freeze(['3', '7', 'all']);
  const DEFAULT_EVAL_PERIOD = '3';

  /**
   * 入力値の妥当性範囲 [APP] (アプリ独自のサニティチェック)
   * 血糖: 20 未満 / 800 超の数値は測定器の範囲外として「不正入力」とする (HI/LO で入力すべき値)。
   *       600 超は「再確認」警告 (計算は止めない)。
   */
  const GLUCOSE_VALID_RANGE = Object.freeze({ min: 20, max: 800 });
  const GLUCOSE_CONFIRM_ABOVE = 600;
  /** 目標範囲として受け付ける値の範囲 [APP] */
  const TARGET_VALID_RANGE = Object.freeze({ min: 40, max: 400 });
  /** 異常に大きい投与量の確認警告 (ブロックしない) [APP] */
  const DOSE_CONFIRM_ABOVE = Object.freeze({ basalDaily: 100, bolus: 50, awiqliWeekly: 700 });
  /**
   * 投与量の入力上限: これを超える値は不正入力 (計算不能) とする [APP]
   * (確認警告 DOSE_CONFIRM_ABOVE より大きい、明らかな入力ミス・単位の取り違えを想定)
   */
  const DOSE_MAX_VALID = Object.freeze({ basalDaily: 300, bolus: 100, awiqliWeekly: 2000 });
  /** 体重の妥当範囲 (kg) [APP] */
  const WEIGHT_VALID_RANGE = Object.freeze({ min: 20, max: 300 });

  /** インスリン未投与 T2DM の Basal 開始量参考範囲 (U/kg/日) [GL] 仕様書 §12 */
  const NAIVE_BASAL_START_PER_KG = Object.freeze({ min: 0.1, max: 0.2 });
  /** 既存 Basal に Bolus 追加時の参考開始量 [GL] 仕様書 §12 */
  const BOLUS_START_FIXED_UNITS = 4;
  const BOLUS_START_BASAL_PERCENT = 10;

  /**
   * 記録 (イベント) による評価からの除外 [APP] 医師確認済み 2026-12-03
   *
   * 前夜の低血糖 (補食あり) の記録 (行 d に付ける。前日眠前〜当日朝食前の夜間):
   *  - 全入力データで低血糖 (<70 相当。値がないため <54 扱いにはしない) として数え、すべての増量提案を保留する
   *  - Basal (朝食前の時点) に帰属し、朝食前の低血糖と合わせて「反復する低血糖」(2回以上 → 20%) を判定する
   *  - 当日の朝食前値と、それで終わる夜間ペア (前日眠前→当日朝食前) を評価から除外する (補食の影響)
   * 間食・夜食の記録 (行 d): 間食後の最初の測定から翌朝食前までを評価から除外する
   *  - 翌日 = 次の行が days.js の規則で連続日と判断できる場合のみ
   *  - 除外した値も低血糖 (<70・LO) と HI の検出には使う
   * キー: 時点インデックス 0=朝食前 1=昼食前 2=夕食前 3=眠前
   */
  const EVENTS = Object.freeze({
    SNACK_KEYS: Object.freeze(['breakfast', 'lunch', 'dinner', 'night']),
    SNACK_LABELS: Object.freeze({ breakfast: '朝食後', lunch: '昼食後', dinner: '夕食後', night: '夜食' }),
    SNACK_EXCLUDE_SAME_DAY: Object.freeze({
      breakfast: Object.freeze([1, 2, 3]),
      lunch: Object.freeze([2, 3]),
      dinner: Object.freeze([3]),
      night: Object.freeze([])
    }),
    SNACK_EXCLUDE_NEXT_FASTING: Object.freeze({ breakfast: true, lunch: true, dinner: true, night: true }),
    NOCTURNAL_HYPO_LABEL: '前夜に低血糖あり(補食した)',
    NOCTURNAL_HYPO_EXCLUDES_OWN_FASTING: true,
    NOCTURNAL_HYPO_COUNTS_AS_HYPO: true,
    NOCTURNAL_HYPO_COUNTS_AS_SEVERE: false,
    NOCTURNAL_HYPO_ATTRIBUTED_TP: 0,
    NOCTURNAL_WARNING: '前夜の低血糖と補食の記録があります。翌朝の高値は補食の影響の可能性があり、増量の根拠にしません',
    INCREASE_CHECK_NOTE: '夜間低血糖・補食・夜食の有無を確認してください(血糖4検のみでは判別できません)',
    EXCLUDED_LEGEND: '除外(補食・間食)'
  });

  /** 状態コード (表示ラベル) */
  const STATUS = Object.freeze({
    maintain: '維持',
    increase: '増量',
    decrease: '減量',
    hold: '保留',
    notUsed: '未投与',
    notEvaluable: '評価不能'
  });

  /** 時点別判定コード (表示ラベル) */
  const JUDGMENT = Object.freeze({
    hypo: '低血糖',
    belowTarget: '目標未満',
    inRange: '適正',
    high: '高値',
    veryHigh: '著明な高値',
    notEvaluable: '評価不能'
  });

  /** アウィクリ投与曜日 */
  const WEEKDAYS = Object.freeze(['日', '月', '火', '水', '木', '金', '土']);

  return Object.freeze({
    ALGORITHM_VERSION,
    SPEC_VERSION,
    TIMEPOINTS,
    TARGET_PRESETS,
    DEFAULT_PRESET,
    DEFAULT_DIABETES_TYPE,
    HYPO_THRESHOLD,
    SEVERE_HYPO_THRESHOLD,
    SEVERE_HYPER_THRESHOLD,
    T1_KETONE_THRESHOLD,
    NOCTURNAL_DROP_THRESHOLD,
    OVERNIGHT_SINGLE_PAIR_DROP_HOLD,
    NOCTURNAL_RISE_NOTE_THRESHOLD,
    BOLUS_RISE_THRESHOLD,
    BOLUS_MARKED_DROP_THRESHOLD,
    MIN_PAIRS_FOR_PROPOSAL,
    MIN_VALUES_FOR_INCREASE,
    MIN_DAYS_FOR_NUMERIC,
    BASAL_INCREMENT_TABLE,
    BOLUS_INCREMENT_TABLE,
    REDUCTION_STANDARD_PERCENT,
    REDUCTION_SEVERE_PERCENT,
    REPEATED_HYPO_COUNT,
    MIN_CHANGE_UNITS,
    AWIQLI,
    ADJUSTMENT_INTERVAL_DAYS,
    ISF_RULE_CONSTANT,
    ISF_DEFAULT_NAIVE,
    ISF_MANUAL_RANGE,
    DEFAULT_ROWS,
    MAX_DAYS,
    EVAL_PERIODS,
    DEFAULT_EVAL_PERIOD,
    GLUCOSE_VALID_RANGE,
    GLUCOSE_CONFIRM_ABOVE,
    TARGET_VALID_RANGE,
    DOSE_CONFIRM_ABOVE,
    DOSE_MAX_VALID,
    WEIGHT_VALID_RANGE,
    NAIVE_BASAL_START_PER_KG,
    BOLUS_START_FIXED_UNITS,
    BOLUS_START_BASAL_PERCENT,
    EVENTS,
    STATUS,
    JUDGMENT,
    WEEKDAYS
  });
});
