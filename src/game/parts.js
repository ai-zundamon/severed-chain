/**
 * アセンブル用パーツ定義（ASSEMBLE_SPEC.md 4 節）。
 *
 * ここは純粋なデータのみ。計算は assembly.js が持つ。
 *
 * 【重要】`id` は localStorage に保存される。一度出荷した id は変更・削除しないこと。
 * 【重要】標準構成（DEFAULT_ASSEMBLY）は現行の固定機体と完全に一致する必要がある。
 *        AP 合計 12000 / ジェネレータ容量 8000 は MECH_TUNING の apMax / enMax と
 *        厳密に一致するよう逆算した値であり、動かすと icheck の最重要項目が落ちる。
 */

/** UI とバリデーションが使うスロット順 */
export const SLOTS = ['head', 'core', 'arms', 'legs', 'booster', 'generator', 'fcs', 'armR', 'armL', 'shoulder'];

export const SLOT_LABELS = {
  head: 'HEAD', core: 'CORE', arms: 'ARMS', legs: 'LEGS',
  booster: 'BOOSTER', generator: 'GENERATOR', fcs: 'FCS',
  armR: 'R ARM', armL: 'L ARM', shoulder: 'SHOULDER',
};

// ---------------------------------------------------------------- フレーム

const HEAD = [
  {
    id: 'HEAD_STD', slot: 'head', name: 'HD-01 STANDARD', maker: 'ROSENTHAL',
    weight: 420, enLoad: 120, ap: 620, lockSpeed: 1.00,
    desc: '標準的な複合センサ頭部。全ての基準となる。',
  },
  {
    id: 'HEAD_LGT', slot: 'head', name: 'HD-02 SCOPE', maker: 'ROSENTHAL',
    weight: 280, enLoad: 96, ap: 380, lockSpeed: 1.18,
    desc: '装甲を削り測距系に振った軽量頭部。ロックが速い。',
  },
  {
    id: 'HEAD_HVY', slot: 'head', name: 'HD-03 BULWARK', maker: 'BFF',
    weight: 640, enLoad: 168, ap: 980, lockSpeed: 0.92,
    desc: '増加装甲で覆った重頭部。被弾に強いがロックが鈍い。',
  },
  {
    id: 'HEAD_MIN', slot: 'head', name: 'HD-04 PIN', maker: 'AKVAVIT',
    weight: 210, enLoad: 78, ap: 250, lockSpeed: 1.24,
    desc: '極限まで切り詰めた最軽量頭部。装甲はほぼ無い。',
  },
  {
    id: 'HEAD_STL', slot: 'head', name: 'HD-05 VEIL', maker: 'AKVAVIT',
    weight: 360, enLoad: 108, ap: 500, lockSpeed: 1.08,
    desc: '低被発見性を狙った平面構成の頭部。均衡型の軽頭。',
  },
  {
    id: 'HEAD_SCAN', slot: 'head', name: 'HD-06 AUGUR', maker: 'ROSENTHAL',
    weight: 330, enLoad: 140, ap: 440, lockSpeed: 1.30,
    desc: '索敵系に全振りした頭部。ロックは最速だが EN を食う。',
  },
  {
    id: 'HEAD_BAL', slot: 'head', name: 'HD-07 WARDEN', maker: 'ROSENTHAL',
    weight: 500, enLoad: 132, ap: 760, lockSpeed: 0.98,
    desc: '標準機の増加装甲版。癖が無く扱いやすい。',
  },
  {
    id: 'HEAD_CMD', slot: 'head', name: 'HD-08 CORONET', maker: 'ROSENTHAL',
    weight: 560, enLoad: 175, ap: 840, lockSpeed: 1.12,
    desc: '指揮機用。装甲と索敵を両立させた代わりに EN 負荷が高い。',
  },
  {
    id: 'HEAD_ARM', slot: 'head', name: 'HD-09 RAMPART', maker: 'BFF',
    weight: 760, enLoad: 190, ap: 1180, lockSpeed: 0.88,
    desc: '正面投影を厚い一枚板で覆った重頭部。',
  },
  {
    id: 'HEAD_FORT', slot: 'head', name: 'HD-10 KEEP', maker: 'BFF',
    weight: 920, enLoad: 216, ap: 1420, lockSpeed: 0.82,
    desc: '最重頭部。センサーは最小限の覗き窓しか持たない。',
  },
];

const CORE = [
  {
    id: 'CORE_STD', slot: 'core', name: 'CR-01 LANCEL', maker: 'BFF',
    weight: 3200, enLoad: 480, ap: 4200,
    desc: '汎用コア。積層装甲と内装容積の均衡が取れている。',
  },
  {
    id: 'CORE_LGT', slot: 'core', name: 'CR-02 SYLPH', maker: 'AKVAVIT',
    weight: 2400, enLoad: 400, ap: 3200,
    desc: '内部フレームを切り詰めた軽量コア。',
  },
  {
    id: 'CORE_HVY', slot: 'core', name: 'CR-03 ANVIL', maker: 'BFF',
    weight: 4300, enLoad: 620, ap: 5600,
    desc: '前面に段を追加した重コア。正面投影面積が増える。',
  },
  {
    id: 'CORE_MIN', slot: 'core', name: 'CR-04 WISP', maker: 'AKVAVIT',
    weight: 1900, enLoad: 340, ap: 2500,
    desc: '内装容積を捨てた最軽量コア。骨組みがほぼ露出している。',
  },
  {
    id: 'CORE_AGI', slot: 'core', name: 'CR-05 DART', maker: 'AKVAVIT',
    weight: 2700, enLoad: 430, ap: 3600,
    desc: '軽量寄りの機動コア。装甲より回頭性を優先している。',
  },
  {
    id: 'CORE_EN', slot: 'core', name: 'CR-06 CONDUIT', maker: 'ROSENTHAL',
    weight: 3000, enLoad: 380, ap: 3900,
    desc: '配電系を最適化して EN 負荷を抑えたコア。装甲は控えめ。',
  },
  {
    id: 'CORE_BAL', slot: 'core', name: 'CR-07 KEEL', maker: 'ROSENTHAL',
    weight: 3600, enLoad: 520, ap: 4700,
    desc: '標準コアの拡張版。積層を一段厚くしてある。',
  },
  {
    id: 'CORE_HEAT', slot: 'core', name: 'CR-08 FURNACE', maker: 'BFF',
    weight: 3900, enLoad: 700, ap: 5100,
    desc: '大型放熱系を抱えたコア。EN 負荷は高いが装甲は厚い。',
  },
  {
    id: 'CORE_TNK', slot: 'core', name: 'CR-09 REDOUBT', maker: 'BFF',
    weight: 4900, enLoad: 690, ap: 6400,
    desc: '重装甲コア。正面から受けることを前提にした形状。',
  },
  {
    id: 'CORE_FORT', slot: 'core', name: 'CR-10 CITADEL', maker: 'BFF',
    weight: 5600, enLoad: 760, ap: 7300,
    desc: '最重コア。積層装甲を四段まで重ねてある。',
  },
];

const ARMS = [
  {
    id: 'ARMS_STD', slot: 'arms', name: 'AM-01 STANDARD', maker: 'ROSENTHAL',
    weight: 1900, enLoad: 360, ap: 2100, loadArm: 1800, recoil: 1.00,
    desc: '標準腕部。反動制御と積載の均衡型。',
  },
  {
    id: 'ARMS_LGT', slot: 'arms', name: 'AM-02 QUILL', maker: 'AKVAVIT',
    weight: 1450, enLoad: 300, ap: 1550, loadArm: 1200, recoil: 1.35,
    desc: '軽量腕部。重量物を持てず反動も抑えられない。',
  },
  {
    id: 'ARMS_HVY', slot: 'arms', name: 'AM-03 BASTION', maker: 'BFF',
    weight: 2600, enLoad: 470, ap: 2900, loadArm: 2600, recoil: 0.72,
    desc: '重量腕部。大口径を安定して構える。',
  },
  {
    id: 'ARMS_MIN', slot: 'arms', name: 'AM-04 REED', maker: 'AKVAVIT',
    weight: 1150, enLoad: 250, ap: 1150, loadArm: 900, recoil: 1.60,
    desc: '最軽量腕部。軽い武器しか持てず反動も殺せない。',
  },
  {
    id: 'ARMS_AGI', slot: 'arms', name: 'AM-05 SWIFT', maker: 'AKVAVIT',
    weight: 1650, enLoad: 330, ap: 1800, loadArm: 1450, recoil: 1.18,
    desc: '軽量寄りの汎用腕部。取り回しを優先している。',
  },
  {
    id: 'ARMS_EN', slot: 'arms', name: 'AM-06 RELAY', maker: 'ROSENTHAL',
    weight: 1800, enLoad: 300, ap: 1900, loadArm: 1600, recoil: 1.05,
    desc: 'EN 負荷を抑えた腕部。省エネ構成の要になる。',
  },
  {
    id: 'ARMS_BAL', slot: 'arms', name: 'AM-07 ANCHOR', maker: 'ROSENTHAL',
    weight: 2150, enLoad: 405, ap: 2450, loadArm: 2100, recoil: 0.90,
    desc: '標準腕部の強化版。反動制御と積載が一段上がる。',
  },
  {
    id: 'ARMS_STAB', slot: 'arms', name: 'AM-08 VISE', maker: 'BFF',
    weight: 2350, enLoad: 440, ap: 2300, loadArm: 2300, recoil: 0.62,
    desc: '反動制御に全振りした腕部。装甲は重量の割に薄い。',
  },
  {
    id: 'ARMS_LOAD', slot: 'arms', name: 'AM-09 DERRICK', maker: 'BFF',
    weight: 2850, enLoad: 500, ap: 3000, loadArm: 3400, recoil: 0.75,
    desc: '腕部積載に特化。最重量級の武器を両手に持てる。',
  },
  {
    id: 'ARMS_FORT', slot: 'arms', name: 'AM-10 TOWER', maker: 'BFF',
    weight: 3100, enLoad: 540, ap: 3500, loadArm: 3000, recoil: 0.68,
    desc: '最重腕部。装甲・積載・反動制御のすべてが最上位。',
  },
];

const LEGS = [
  {
    id: 'LEGS_STD', slot: 'legs', name: 'LG-01 STANDARD', maker: 'ROSENTHAL',
    weight: 3400, enLoad: 640, ap: 5080, loadTotal: 10500, walk: 1.00, turn: 1.00,
    desc: '標準二脚。現行機と同一の挙動。',
  },
  {
    id: 'LEGS_LGT', slot: 'legs', name: 'LG-02 SPRINTER', maker: 'AKVAVIT',
    weight: 2600, enLoad: 540, ap: 3800, loadTotal: 8200, walk: 1.22, turn: 1.20,
    desc: '軽量二脚。歩行・旋回が速いが積載に余裕が無い。',
  },
  {
    id: 'LEGS_HVY', slot: 'legs', name: 'LG-03 GARRISON', maker: 'BFF',
    weight: 4600, enLoad: 820, ap: 6800, loadTotal: 14000, walk: 0.84, turn: 0.82,
    desc: '重量二脚。鈍重だが何でも積める。',
  },
  {
    id: 'LEGS_MIN', slot: 'legs', name: 'LG-04 SKIFF', maker: 'AKVAVIT',
    weight: 2100, enLoad: 470, ap: 2900, loadTotal: 6800, walk: 1.34, turn: 1.32,
    desc: '最軽量二脚。速いが積載が極端に少ない。',
  },
  {
    id: 'LEGS_SPR', slot: 'legs', name: 'LG-05 COURSER', maker: 'AKVAVIT',
    weight: 2900, enLoad: 580, ap: 4200, loadTotal: 9200, walk: 1.14, turn: 1.12,
    desc: '軽量寄りの走行脚。SPRINTER より積載に余裕がある。',
  },
  {
    id: 'LEGS_EN', slot: 'legs', name: 'LG-06 TRACE', maker: 'ROSENTHAL',
    weight: 3200, enLoad: 600, ap: 4700, loadTotal: 10000, walk: 1.04, turn: 1.02,
    desc: 'EN 負荷を抑えた脚部。標準よりわずかに軽く速い。',
  },
  {
    id: 'LEGS_BAL', slot: 'legs', name: 'LG-07 MARCH', maker: 'ROSENTHAL',
    weight: 3800, enLoad: 700, ap: 5600, loadTotal: 11800, walk: 0.95, turn: 0.96,
    desc: '標準脚の強化版。積載を伸ばして機動をわずかに落とした。',
  },
  {
    id: 'LEGS_LOAD', slot: 'legs', name: 'LG-08 PILLAR', maker: 'BFF',
    weight: 4200, enLoad: 760, ap: 6100, loadTotal: 13000, walk: 0.90, turn: 0.88,
    desc: '積載重視の脚部。重装備を支えることに寄っている。',
  },
  {
    id: 'LEGS_FORT', slot: 'legs', name: 'LG-09 BULWARK', maker: 'BFF',
    weight: 5400, enLoad: 900, ap: 8200, loadTotal: 16500, walk: 0.76, turn: 0.74,
    desc: '重装脚。歩くだけでも遅いが、まず倒れない。',
  },
  {
    id: 'LEGS_SIEGE', slot: 'legs', name: 'LG-10 RAMPANT', maker: 'BFF',
    weight: 6000, enLoad: 980, ap: 9200, loadTotal: 19000, walk: 0.70, turn: 0.66,
    desc: '最重脚。機動を完全に捨てて積載と装甲に振り切っている。',
  },
];

// ---------------------------------------------------------------- 内装

/** thrust 系は「標準を 1.00 とする相対係数」。assembly.js の式にそのまま乗る。 */
const BOOSTER = [
  {
    id: 'BST_STD', slot: 'booster', name: 'BS-01 STANDARD', maker: 'ROSENTHAL',
    weight: 480, enLoad: 210,
    thrust: 1.00, qbThrust: 1.00, qbCost: 1.00, obThrust: 1.00, vertThrust: 1.00,
    desc: '標準ブースタ。全ての基準となる。',
  },
  {
    id: 'BST_QB', slot: 'booster', name: 'BS-02 KICKER', maker: 'AKVAVIT',
    weight: 520, enLoad: 260,
    thrust: 0.94, qbThrust: 1.24, qbCost: 1.30, obThrust: 0.90, vertThrust: 0.96,
    desc: 'QB 特化。瞬発力と引き換えに EN を食う。',
  },
  {
    id: 'BST_OB', slot: 'booster', name: 'BS-03 LONGRUN', maker: 'BFF',
    weight: 610, enLoad: 300,
    thrust: 1.06, qbThrust: 0.86, qbCost: 0.90, obThrust: 1.22, vertThrust: 1.04,
    desc: 'OB 特化。巡航に強く、QB の瞬発力は落ちる。',
  },
  {
    id: 'BST_LGT', slot: 'booster', name: 'BS-04 EMBER', maker: 'AKVAVIT',
    weight: 380, enLoad: 170,
    thrust: 0.90, qbThrust: 0.96, qbCost: 0.86, obThrust: 0.88, vertThrust: 0.92,
    desc: '最軽量ブースタ。推力は低いが軽く EN も食わない。',
  },
  {
    id: 'BST_ECO', slot: 'booster', name: 'BS-05 THRIFT', maker: 'ROSENTHAL',
    weight: 500, enLoad: 180,
    thrust: 0.96, qbThrust: 0.98, qbCost: 0.78, obThrust: 0.94, vertThrust: 0.96,
    desc: '低燃費型。QB 単価が最も安く、動き続けやすい。',
  },
  {
    id: 'BST_BAL', slot: 'booster', name: 'BS-06 STRIDE', maker: 'ROSENTHAL',
    weight: 540, enLoad: 230,
    thrust: 1.04, qbThrust: 1.06, qbCost: 1.02, obThrust: 1.02, vertThrust: 1.02,
    desc: '標準の上位互換に近い均衡型。わずかに重い。',
  },
  {
    id: 'BST_VERT', slot: 'booster', name: 'BS-07 SPIRE', maker: 'AKVAVIT',
    weight: 560, enLoad: 250,
    thrust: 0.98, qbThrust: 1.02, qbCost: 1.00, obThrust: 0.96, vertThrust: 1.28,
    desc: '上昇特化。高度を取り続ける戦い方向け。',
  },
  {
    id: 'BST_QB2', slot: 'booster', name: 'BS-08 HAMMERKICK', maker: 'AKVAVIT',
    weight: 600, enLoad: 300,
    thrust: 0.92, qbThrust: 1.38, qbCost: 1.45, obThrust: 0.88, vertThrust: 0.98,
    desc: 'QB 極振り。瞬発力は最大だが 1 回の消費も最大。',
  },
  {
    id: 'BST_OB2', slot: 'booster', name: 'BS-09 TRAILBLAZE', maker: 'BFF',
    weight: 720, enLoad: 350,
    thrust: 1.10, qbThrust: 0.82, qbCost: 0.88, obThrust: 1.36, vertThrust: 1.06,
    desc: 'OB 極振り。長距離の踏破に特化している。',
  },
  {
    id: 'BST_ALL', slot: 'booster', name: 'BS-10 OVERTURE', maker: 'BFF',
    weight: 660, enLoad: 320,
    thrust: 1.12, qbThrust: 1.12, qbCost: 1.16, obThrust: 1.10, vertThrust: 1.10,
    desc: '全項目が標準以上。重く EN も食うが弱点が無い。',
  },
];

const GENERATOR = [
  {
    id: 'GEN_STD', slot: 'generator', name: 'GN-01 STANDARD', maker: 'ROSENTHAL',
    weight: 900, enLoad: 0, capacity: 8000, output: 3600,
    desc: '標準ジェネレータ。容量・出力とも中庸。',
  },
  {
    id: 'GEN_CAP', slot: 'generator', name: 'GN-02 RESERVOIR', maker: 'BFF',
    weight: 1250, enLoad: 0, capacity: 10400, output: 3200,
    desc: '大容量型。撃ち続けられるが回復が遅い。',
  },
  {
    id: 'GEN_OUT', slot: 'generator', name: 'GN-03 SURGE', maker: 'AKVAVIT',
    weight: 1050, enLoad: 0, capacity: 7000, output: 4400,
    desc: '高出力型。回復は速いが持続時間が短い。',
  },
  {
    id: 'GEN_MIN', slot: 'generator', name: 'GN-04 SPARK', maker: 'AKVAVIT',
    weight: 700, enLoad: 0, capacity: 6200, output: 3100,
    desc: '最軽量ジェネレータ。軽量機を成立させるための最小構成。',
  },
  {
    id: 'GEN_LGT', slot: 'generator', name: 'GN-05 KINDLE', maker: 'AKVAVIT',
    weight: 780, enLoad: 0, capacity: 7200, output: 3400,
    desc: '軽量型。標準よりやや劣るが 120 軽い。',
  },
  {
    id: 'GEN_BAL', slot: 'generator', name: 'GN-06 STEADY', maker: 'ROSENTHAL',
    weight: 980, enLoad: 0, capacity: 8800, output: 3800,
    desc: '標準の上位。容量と出力を少しずつ伸ばしてある。',
  },
  {
    id: 'GEN_HYB', slot: 'generator', name: 'GN-07 TANDEM', maker: 'ROSENTHAL',
    weight: 1150, enLoad: 0, capacity: 9400, output: 4000,
    desc: '容量と出力を両立させた中量型。',
  },
  {
    id: 'GEN_OUT2', slot: 'generator', name: 'GN-08 TORRENT', maker: 'AKVAVIT',
    weight: 1200, enLoad: 0, capacity: 6600, output: 5000,
    desc: '出力極振り。重装備を無理やり動かすための一基。',
  },
  {
    id: 'GEN_CAP2', slot: 'generator', name: 'GN-09 CISTERN', maker: 'BFF',
    weight: 1500, enLoad: 0, capacity: 12000, output: 3000,
    desc: '容量極振り。撃ち続けられるが回復は最も遅い。',
  },
  {
    id: 'GEN_MAX', slot: 'generator', name: 'GN-10 LEVIATHAN', maker: 'BFF',
    weight: 1650, enLoad: 0, capacity: 11000, output: 4600,
    desc: '最重ジェネレータ。容量も出力も上位だが極端に重い。',
  },
];

/**
 * lockRange / screenRadius / lockSpeed の標準値は weapons.js の Targeting に
 * ハードコードされている実装値（900 m / NDC 1.25 / 2.6 per sec）と一致する。
 * 標準 FCS はこの 3 値を一切変えない。
 */
const FCS = [
  {
    id: 'FCS_STD', slot: 'fcs', name: 'FS-01 STANDARD', maker: 'ROSENTHAL',
    weight: 140, enLoad: 90, lockRange: 900, lockSpeed: 1.00, screenRadius: 1.25,
    desc: '標準 FCS。現行機と同一の捕捉特性。',
  },
  {
    id: 'FCS_FAR', slot: 'fcs', name: 'FS-02 EAGLE', maker: 'BFF',
    weight: 190, enLoad: 130, lockRange: 1300, lockSpeed: 0.85, screenRadius: 0.95,
    desc: '遠距離型。射程は伸びるが捕捉範囲が狭く鈍い。',
  },
  {
    id: 'FCS_CQB', slot: 'fcs', name: 'FS-03 SNAP', maker: 'AKVAVIT',
    weight: 120, enLoad: 105, lockRange: 640, lockSpeed: 1.30, screenRadius: 1.55,
    desc: '近距離型。広く速く捕捉するが遠方を見ない。',
  },
  {
    id: 'FCS_MIN', slot: 'fcs', name: 'FS-04 GLIMPSE', maker: 'AKVAVIT',
    weight: 100, enLoad: 70, lockRange: 720, lockSpeed: 0.95, screenRadius: 1.15,
    desc: '最軽量 FCS。性能は最低限だが重量と EN 負荷が最も小さい。',
  },
  {
    id: 'FCS_ECO', slot: 'fcs', name: 'FS-05 TALLY', maker: 'ROSENTHAL',
    weight: 130, enLoad: 80, lockRange: 880, lockSpeed: 0.92, screenRadius: 1.28,
    desc: '省 EN 型。標準に近い性能を低負荷で出す。',
  },
  {
    id: 'FCS_BAL', slot: 'fcs', name: 'FS-06 SIGHT', maker: 'ROSENTHAL',
    weight: 155, enLoad: 105, lockRange: 1000, lockSpeed: 1.05, screenRadius: 1.20,
    desc: '標準の上位。射程と速度をわずかずつ伸ばしてある。',
  },
  {
    id: 'FCS_FAST', slot: 'fcs', name: 'FS-07 QUICKDRAW', maker: 'AKVAVIT',
    weight: 165, enLoad: 140, lockRange: 820, lockSpeed: 1.45, screenRadius: 1.35,
    desc: 'ロック確立が最速。近距離での撃ち合いに寄せてある。',
  },
  {
    id: 'FCS_WIDE', slot: 'fcs', name: 'FS-08 PANORAMA', maker: 'ROSENTHAL',
    weight: 175, enLoad: 125, lockRange: 860, lockSpeed: 1.10, screenRadius: 1.70,
    desc: '捕捉範囲が最も広い。乱戦で対象を拾いやすい。',
  },
  {
    id: 'FCS_ELITE', slot: 'fcs', name: 'FS-09 PARAGON', maker: 'BFF',
    weight: 210, enLoad: 165, lockRange: 1200, lockSpeed: 1.25, screenRadius: 1.40,
    desc: '全項目が上位。重く EN 負荷も高い。',
  },
  {
    id: 'FCS_SNIP', slot: 'fcs', name: 'FS-10 LONGVIEW', maker: 'BFF',
    weight: 220, enLoad: 150, lockRange: 1600, lockSpeed: 0.75, screenRadius: 0.80,
    desc: '最長射程。捕捉範囲は最も狭く、確立も最も遅い。',
  },
];

// ---------------------------------------------------------------- 武装
//
// 派生スペックは WEAPON_SPECS の既存エントリを spread して差分だけを上書きする。
// 既存 3 スペック（rifle / blade / missiles）の値そのものは変更しない。
//
// 武器種別の並びは全構成で不変（右腕=射撃 / 左腕=ブレード / 肩=ミサイル）。
// loadout.js に種別分岐を作らないための約束であり、崩してはいけない。

const ARM_R = [
  {
    id: 'WR_RIFLE', slot: 'armR', name: 'AR-Ω 05 SHRIKE', maker: 'ROSENTHAL',
    weight: 620, enLoad: 150, specBase: 'rifle', spec: {},
    desc: '標準アサルトライフル。現行機と同一。',
  },
  {
    id: 'WR_MG', slot: 'armR', name: 'MG-11 HORNET', maker: 'AKVAVIT',
    weight: 480, enLoad: 120, specBase: 'rifle',
    spec: {
      name: 'MG-11 "HORNET"',
      fireInterval: 0.062, damage: 96, spread: 0.016,
      magazine: 600, reload: 2.4, recoil: 0.34,
    },
    desc: '軽量マシンガン。連射は速いが一発が軽く散る。',
  },
  {
    id: 'WR_CANNON', slot: 'armR', name: 'HC-24 SLEDGE', maker: 'BFF',
    weight: 1150, enLoad: 260, specBase: 'rifle',
    spec: {
      name: 'HC-24 "SLEDGE"',
      fireInterval: 0.72, damage: 980, speed: 420, spread: 0.004,
      magazine: 90, reload: 3.2, recoil: 1.6,
      boltLength: 22, boltRadius: 0.26,
    },
    desc: '腕部大口径砲。一撃は重いが反動も重い。',
  },
  {
    id: 'WR_SMG', slot: 'armR', name: 'SM-02 GNAT', maker: 'AKVAVIT',
    weight: 380, enLoad: 100, specBase: 'rifle',
    spec: {
      name: 'SM-02 "GNAT"',
      fireInterval: 0.048, damage: 62, spread: 0.026,
      magazine: 720, reload: 2.0, recoil: 0.24, boltLength: 11, boltRadius: 0.11,
    },
    desc: '最軽量サブマシンガン。近距離で弾幕を張るための武器。',
  },
  {
    id: 'WR_AR2', slot: 'armR', name: 'AR-14 KESTREL', maker: 'ROSENTHAL',
    weight: 700, enLoad: 165, specBase: 'rifle',
    spec: {
      name: 'AR-14 "KESTREL"',
      fireInterval: 0.115, damage: 196, spread: 0.0048,
      magazine: 380, reload: 2.2, recoil: 0.56,
    },
    desc: '高精度アサルトライフル。標準より一段重く、よく当たる。',
  },
  {
    id: 'WR_LASER', slot: 'armR', name: 'LR-07 GLIMMER', maker: 'AKVAVIT',
    weight: 760, enLoad: 300, specBase: 'rifle',
    spec: {
      name: 'LR-07 "GLIMMER"',
      fireInterval: 0.22, damage: 340, speed: 1400, spread: 0.0016,
      magazine: 240, reload: 1.6, recoil: 0.3,
      boltLength: 26, boltRadius: 0.13, color: 0x9fe8ff, coreColor: 0xffffff,
    },
    desc: 'レーザーライフル。弾速が非常に速く反動も小さいが EN を強く食う。',
  },
  {
    id: 'WR_BR', slot: 'armR', name: 'BR-09 TERCEL', maker: 'ROSENTHAL',
    weight: 820, enLoad: 185, specBase: 'rifle',
    spec: {
      name: 'BR-09 "TERCEL"',
      fireInterval: 0.19, damage: 310, speed: 700, spread: 0.0038,
      magazine: 240, reload: 2.4, recoil: 0.82,
    },
    desc: 'バーストライフル。1 発が重く、中距離の削り合いに強い。',
  },
  {
    id: 'WR_HMG', slot: 'armR', name: 'HM-20 GRUDGE', maker: 'BFF',
    weight: 900, enLoad: 210, specBase: 'rifle',
    spec: {
      name: 'HM-20 "GRUDGE"',
      fireInterval: 0.078, damage: 148, spread: 0.011,
      magazine: 520, reload: 3.0, recoil: 0.62, boltRadius: 0.18,
    },
    desc: '重機関銃。連射と威力を両立させた代わりに重い。',
  },
  {
    id: 'WR_SNIPE', slot: 'armR', name: 'SR-31 LONGSHOT', maker: 'BFF',
    weight: 1000, enLoad: 230, specBase: 'rifle',
    spec: {
      name: 'SR-31 "LONGSHOT"',
      fireInterval: 1.05, damage: 1450, speed: 1100, spread: 0.0009,
      magazine: 40, reload: 3.4, recoil: 1.35, boltLength: 30, boltRadius: 0.16,
    },
    desc: '狙撃銃。単発の威力と射程に全振りしている。',
  },
  {
    id: 'WR_HOWITZER', slot: 'armR', name: 'HW-40 TOLLING', maker: 'BFF',
    weight: 1400, enLoad: 300, specBase: 'rifle',
    spec: {
      name: 'HW-40 "TOLLING"',
      fireInterval: 1.3, damage: 1980, speed: 330, spread: 0.006,
      magazine: 32, reload: 4.2, recoil: 2.0, boltLength: 26, boltRadius: 0.34,
    },
    desc: '最重の腕部榴弾砲。当てにくいが当たれば決定的。',
  },
];

const ARM_L = [
  {
    id: 'WL_BLADE', slot: 'armL', name: 'LB-H MOONLIGHT', maker: 'ROSENTHAL',
    weight: 340, enLoad: 220, specBase: 'blade', spec: {},
    desc: '標準レーザーブレード。現行機と同一。',
  },
  {
    id: 'WL_BLADE_L', slot: 'armL', name: 'LB-S PARER', maker: 'AKVAVIT',
    weight: 250, enLoad: 170, specBase: 'blade',
    spec: {
      name: 'LB-S "PARER"',
      cooldown: 0.82, damage: 2050, range: 32,
      lungeSpeed: 118, windup: 0.07, active: 0.18,
    },
    desc: '軽量ブレード。手数で押すが間合いが短い。',
  },
  {
    id: 'WL_BLADE_H', slot: 'armL', name: 'LB-X CLEAVER', maker: 'BFF',
    weight: 520, enLoad: 300, specBase: 'blade',
    spec: {
      name: 'LB-X "CLEAVER"',
      cooldown: 1.85, damage: 4400, range: 54, arc: Math.PI * 0.72,
      lungeSpeed: 152, windup: 0.16, active: 0.28,
    },
    desc: '大型ブレード。間合いと威力に優れるが振りが遅い。',
  },
  {
    id: 'WL_BLADE_E', slot: 'armL', name: 'LB-E SLIVER', maker: 'AKVAVIT',
    weight: 220, enLoad: 150, specBase: 'blade',
    spec: {
      name: 'LB-E "SLIVER"',
      cooldown: 0.9, damage: 1650, range: 27,
      lungeSpeed: 108, windup: 0.06, active: 0.16, arc: Math.PI * 0.5,
    },
    desc: '最軽量ブレード。省エネだが間合いも威力も最小。',
  },
  {
    id: 'WL_BLADE_F', slot: 'armL', name: 'LB-F FLICKER', maker: 'AKVAVIT',
    weight: 280, enLoad: 240, specBase: 'blade',
    spec: {
      name: 'LB-F "FLICKER"',
      cooldown: 0.62, damage: 1880, range: 34,
      lungeSpeed: 126, windup: 0.05, active: 0.15,
    },
    desc: '最速の振り。手数で押すが 1 発は軽い。',
  },
  {
    id: 'WL_BLADE_M', slot: 'armL', name: 'LB-M CLEAVE', maker: 'ROSENTHAL',
    weight: 300, enLoad: 195, specBase: 'blade',
    spec: {
      name: 'LB-M "CLEAVE"',
      cooldown: 1.0, damage: 2600, range: 38, lungeSpeed: 130,
    },
    desc: '標準より一段軽い中型ブレード。癖が無い。',
  },
  {
    id: 'WL_BLADE_R', slot: 'armL', name: 'LB-R REACH', maker: 'ROSENTHAL',
    weight: 400, enLoad: 260, specBase: 'blade',
    spec: {
      name: 'LB-R "REACH"',
      cooldown: 1.3, damage: 3300, range: 50, arc: Math.PI * 0.68,
      lungeSpeed: 142, windup: 0.12, active: 0.24,
    },
    desc: '間合い重視。標準より遠くから斬りかかれる。',
  },
  {
    id: 'WL_BLADE_A', slot: 'armL', name: 'LB-A ARCLIGHT', maker: 'AKVAVIT',
    weight: 380, enLoad: 310, specBase: 'blade',
    spec: {
      name: 'LB-A "ARCLIGHT"',
      cooldown: 1.1, damage: 3800, range: 40, lungeSpeed: 136, active: 0.2,
    },
    desc: '高出力型。EN 負荷と引き換えに威力が跳ね上がる。',
  },
  {
    id: 'WL_BLADE_P', slot: 'armL', name: 'LB-P LANCE', maker: 'BFF',
    weight: 460, enLoad: 280, specBase: 'blade',
    spec: {
      name: 'LB-P "LANCE"',
      cooldown: 1.5, damage: 3600, range: 46, arc: Math.PI * 0.44,
      lungeSpeed: 196, windup: 0.14, active: 0.26,
    },
    desc: '突進特化。踏み込みが最も長く、当たる範囲は狭い。',
  },
  {
    id: 'WL_BLADE_X', slot: 'armL', name: 'LB-X GUILLOTINE', maker: 'BFF',
    weight: 620, enLoad: 340, specBase: 'blade',
    spec: {
      name: 'LB-X "GUILLOTINE"',
      cooldown: 2.2, damage: 5600, range: 58, arc: Math.PI * 0.78,
      lungeSpeed: 158, windup: 0.2, active: 0.32,
    },
    desc: '最重ブレード。一撃で決めるための得物。',
  },
];

const SHOULDER = [
  {
    // 表示名は UI のスロット列に収まる長さにしてある（長いと省略記号で切れる）。
    // ゲーム内スペック名（WEAPON_SPECS.missiles.name）とは別物なので変えて問題ない。
    id: 'SH_MISSILE', slot: 'shoulder', name: 'VM-31 SALVO', maker: 'ROSENTHAL',
    weight: 780, enLoad: 180, specBase: 'missiles', spec: {},
    desc: '標準垂直発射ミサイル。現行機と同一。',
  },
  {
    id: 'SH_MISSILE_S', slot: 'shoulder', name: 'VM-08 SPLIT', maker: 'AKVAVIT',
    weight: 560, enLoad: 150, specBase: 'missiles',
    spec: {
      name: 'VM-08 "SPLIT"',
      salvo: 4, cooldown: 2.4, damage: 330,
      splashRadius: 20, splashDamage: 170, ammo: 96,
    },
    desc: '小型ミサイル。手数が多く再装填が速い。',
  },
  {
    id: 'SH_MISSILE_L', slot: 'shoulder', name: 'VM-52 HAMMERHEAD', maker: 'BFF',
    weight: 1240, enLoad: 240, specBase: 'missiles',
    spec: {
      name: 'VM-52 "HAMMERHEAD"',
      salvo: 9, cooldown: 5.4, damage: 560,
      splashRadius: 34, splashDamage: 320, ammo: 63,
    },
    desc: '大型ミサイル。一斉射は重いが次弾まで長い。',
  },
  {
    id: 'SH_MISSILE_XS', slot: 'shoulder', name: 'VM-03 SLIVER', maker: 'AKVAVIT',
    weight: 420, enLoad: 120, specBase: 'missiles',
    spec: {
      name: 'VM-03 "SLIVER"',
      salvo: 3, cooldown: 1.8, damage: 260,
      splashRadius: 16, splashDamage: 130, ammo: 120,
    },
    desc: '最軽量ミサイル。3 連射を短い間隔で撃ち続けられる。',
  },
  {
    id: 'SH_MISSILE_M', slot: 'shoulder', name: 'VM-19 TALON', maker: 'ROSENTHAL',
    weight: 660, enLoad: 165, specBase: 'missiles',
    spec: {
      name: 'VM-19 "TALON"',
      salvo: 5, cooldown: 3.0, damage: 380,
      splashRadius: 23, splashDamage: 205, ammo: 85,
    },
    desc: '標準より一段軽い 5 連装。扱いやすい中量型。',
  },
  {
    id: 'SH_MISSILE_P', slot: 'shoulder', name: 'VM-22 NEEDLE', maker: 'ROSENTHAL',
    weight: 720, enLoad: 210, specBase: 'missiles',
    spec: {
      name: 'VM-22 "NEEDLE"',
      salvo: 6, cooldown: 3.4, damage: 470, turnRate: 4.2, maxSpeed: 290,
      splashRadius: 18, splashDamage: 200, ammo: 66,
    },
    desc: '精密誘導型。旋回性能が高く逃がしにくい。',
  },
  {
    id: 'SH_MISSILE_R', slot: 'shoulder', name: 'VM-28 SQUALL', maker: 'AKVAVIT',
    weight: 900, enLoad: 200, specBase: 'missiles',
    spec: {
      name: 'VM-28 "SQUALL"',
      salvo: 7, cooldown: 2.8, fireInterval: 0.045, damage: 390,
      splashRadius: 22, splashDamage: 200, ammo: 91,
    },
    desc: '速射型 7 連装。再装填が短く手数で押す。',
  },
  {
    id: 'SH_MISSILE_C', slot: 'shoulder', name: 'VM-34 SCATTER', maker: 'AKVAVIT',
    weight: 980, enLoad: 190, specBase: 'missiles',
    spec: {
      name: 'VM-34 "SCATTER"',
      salvo: 8, cooldown: 4.0, damage: 300,
      splashRadius: 40, splashDamage: 260, ammo: 80,
    },
    desc: '拡散型。1 発の威力は低いが爆風が広い。',
  },
  {
    id: 'SH_MISSILE_H', slot: 'shoulder', name: 'VM-45 ANVILFALL', maker: 'BFF',
    weight: 1050, enLoad: 225, specBase: 'missiles',
    spec: {
      name: 'VM-45 "ANVILFALL"',
      salvo: 8, cooldown: 4.8, damage: 520,
      splashRadius: 31, splashDamage: 290, ammo: 72,
    },
    desc: '重量 8 連装。HAMMERHEAD より僅かに軽い。',
  },
  {
    id: 'SH_MISSILE_XL', slot: 'shoulder', name: 'VM-60 DELUGE', maker: 'BFF',
    weight: 1500, enLoad: 280, specBase: 'missiles',
    spec: {
      name: 'VM-60 "DELUGE"',
      salvo: 12, cooldown: 6.5, damage: 560,
      splashRadius: 36, splashDamage: 330, ammo: 60,
    },
    desc: '最重の 12 連装。一斉射で片を付けるための装備。',
  },
];

// ---------------------------------------------------------------- 索引

export const PARTS_BY_SLOT = {
  head: HEAD, core: CORE, arms: ARMS, legs: LEGS,
  booster: BOOSTER, generator: GENERATOR, fcs: FCS,
  armR: ARM_R, armL: ARM_L, shoulder: SHOULDER,
};

/** id -> パーツ定義 */
export const PARTS_BY_ID = (() => {
  const map = Object.create(null);
  for (const slot of SLOTS) {
    for (const p of PARTS_BY_SLOT[slot]) {
      if (map[p.id]) throw new Error(`パーツ id が重複: ${p.id}`);
      map[p.id] = p;
    }
  }
  return map;
})();

/** 標準構成。現行の固定機体と完全に一致する（ASSEMBLE_SPEC 4.7） */
export const DEFAULT_ASSEMBLY = Object.freeze({
  head: 'HEAD_STD',
  core: 'CORE_STD',
  arms: 'ARMS_STD',
  legs: 'LEGS_STD',
  booster: 'BST_STD',
  generator: 'GEN_STD',
  fcs: 'FCS_STD',
  armR: 'WR_RIFLE',
  armL: 'WL_BLADE',
  shoulder: 'SH_MISSILE',
});

/**
 * 検証用の代表構成（ASSEMBLE_SPEC 10.0）。
 * 全組み合わせ（3^10 = 59049 通り）の総当たりは行わず、この 7 つだけで検証する。
 *
 *  R6 は積載のみ・R7 は EN 出力のみを単独で違反する。
 *  違反条件を 1 つずつ踏ませて、警告表示の取り違えを検出できるようにしてある。
 */
export const REPRESENTATIVE_ASSEMBLIES = Object.freeze({
  // R1: 標準。これが回帰判定の基準
  standard: { ...DEFAULT_ASSEMBLY },

  // R2: 全スロット最軽量（出撃可）
  lightest: {
    head: 'HEAD_MIN', core: 'CORE_MIN', arms: 'ARMS_MIN', legs: 'LEGS_MIN',
    booster: 'BST_LGT', generator: 'GEN_MIN', fcs: 'FCS_MIN',
    armR: 'WR_SMG', armL: 'WL_BLADE_E', shoulder: 'SH_MISSILE_XS',
  },

  // R3: 全スロット最重量。最重ジェネレータ（GN-10）なら EN が足りて出撃できる
  heaviest: {
    head: 'HEAD_FORT', core: 'CORE_FORT', arms: 'ARMS_FORT', legs: 'LEGS_SIEGE',
    booster: 'BST_OB2', generator: 'GEN_MAX', fcs: 'FCS_SNIP',
    armR: 'WR_HOWITZER', armL: 'WL_BLADE_X', shoulder: 'SH_MISSILE_XL',
  },

  // R4: EN 余剰が最小（出撃可）。QB 連打の耐性試験に使う。
  // 重量級のまま EN 負荷を少しだけ削り、出力 3800 のジェネレータでぎりぎり成立させている。
  enStarved: {
    head: 'HEAD_FORT', core: 'CORE_FORT', arms: 'ARMS_FORT', legs: 'LEGS_SIEGE',
    booster: 'BST_ALL', generator: 'GEN_BAL', fcs: 'FCS_MIN',
    armR: 'WR_HOWITZER', armL: 'WL_BLADE_P', shoulder: 'SH_MISSILE_XL',
  },

  // R5: 積載上限ぎりぎり（余裕 75）
  loadEdge: {
    head: 'HEAD_ARM', core: 'CORE_HEAT', arms: 'ARMS_BAL', legs: 'LEGS_STD',
    booster: 'BST_VERT', generator: 'GEN_LGT', fcs: 'FCS_BAL',
    armR: 'WR_BR', armL: 'WL_BLADE_R', shoulder: 'SH_MISSILE_R',
  },

  // R6: 積載超過のみで出撃不可（最重量構成の脚だけ最軽量に差し替え）
  overweight: {
    head: 'HEAD_FORT', core: 'CORE_FORT', arms: 'ARMS_FORT', legs: 'LEGS_MIN',
    booster: 'BST_OB2', generator: 'GEN_MAX', fcs: 'FCS_SNIP',
    armR: 'WR_HOWITZER', armL: 'WL_BLADE_X', shoulder: 'SH_MISSILE_XL',
  },

  // R7: EN 出力不足のみで出撃不可（最重量構成のジェネレータだけ容量特化に差し替え）
  enShortage: {
    head: 'HEAD_FORT', core: 'CORE_FORT', arms: 'ARMS_FORT', legs: 'LEGS_SIEGE',
    booster: 'BST_OB2', generator: 'GEN_CAP2', fcs: 'FCS_SNIP',
    armR: 'WR_HOWITZER', armL: 'WL_BLADE_X', shoulder: 'SH_MISSILE_XL',
  },
});
