/**
 * アセンブルのステータス導出・出撃可否判定・永続化（ASSEMBLE_SPEC.md 5 / 6.1 / 9 節）。
 *
 * 【設計原則】導出値はすべて「基準値 × 正規化比」で定義する。
 * 絶対値の式を新規に作らないこと。手触りは CP1〜CP20 で調整済みであり、
 * 標準構成の挙動が 1 mm でも変わったらそれは回帰である。
 *
 * 標準構成では全ての比が厳密に 1.0 になるため、deriveStats(DEFAULT_ASSEMBLY).tuning は
 * MECH_TUNING と浮動小数の誤差すら無く一致する（Math.pow(1, x) === 1）。
 *
 * deriveStats / validate / computeTotals は副作用を持たない純関数。
 * MECH_TUNING と WEAPON_SPECS を基準値として読むためだけに mech.js / weapons.js を
 * import している（定数の二重定義による drift を避けるため。単一の真実の源はあちら側）。
 */

import { MECH_TUNING } from './mech.js';
import { WEAPON_SPECS } from './weapons.js';
import { SLOTS, PARTS_BY_ID, DEFAULT_ASSEMBLY } from './parts.js';

const T0 = MECH_TUNING;

/** weapons.js の Targeting にハードコードされているロック確立速度（per sec）。 */
export const BASE_LOCK_RATE = 2.6;

export const STORAGE_KEY = 'ac4.assembly.v1';

/** 構成のパーツ定義を引く。未知 id は null になる（validate が SLOT_EMPTY で拾う）。 */
export function resolveParts(assembly) {
  const out = Object.create(null);
  for (const slot of SLOTS) {
    const id = assembly ? assembly[slot] : null;
    const part = id ? PARTS_BY_ID[id] : null;
    // スロット違いのパーツ id を入れられた場合も未装備扱いにする
    out[slot] = part && part.slot === slot ? part : null;
  }
  return out;
}

/**
 * 重量・EN 負荷・積載の集計。
 * 未装備スロットは 0 として扱い、例外は投げない（UI が組み替え途中でも呼べるように）。
 */
export function computeTotals(assembly) {
  const p = resolveParts(assembly);
  let weight = 0;
  let enLoad = 0;
  for (const slot of SLOTS) {
    const part = p[slot];
    if (!part) continue;
    weight += part.weight || 0;
    enLoad += part.enLoad || 0;
  }
  const legWeight = p.legs ? p.legs.weight : 0;
  const armWeight = (p.armR ? p.armR.weight : 0) + (p.armL ? p.armL.weight : 0);
  return {
    weight,
    enLoad,
    output: p.generator ? p.generator.output : 0,
    // 脚部が支える重量 = 総重量 - 脚部自身
    chassisWeight: weight - legWeight,
    loadTotal: p.legs ? p.legs.loadTotal : 0,
    // 腕部が支える重量 = 腕武器 2 枠のみ（肩武装は脚部積載側で見る）
    armWeight,
    loadArm: p.arms ? p.arms.loadArm : 0,
  };
}

/** 標準構成の集計値。テーブルとの drift を防ぐため定数ではなく実測で持つ。 */
const BASE = computeTotals(DEFAULT_ASSEMBLY);

/** 標準構成の EN 余剰（= 3600 - 2450 = 1150）。enRegen の正規化の分母。 */
const BASE_EN_SURPLUS = BASE.output - BASE.enLoad;

/**
 * パーツ構成から実際に使うパラメータ一式を導出する。
 *
 * 戻り値:
 *   tuning   … PlayerMech にそのまま渡せる MECH_TUNING 互換テーブル
 *   weapons  … PlayerLoadout に渡す { rifle, blade, missiles }
 *   fcs      … Targeting に渡す { lockRange, screenRadius, lockRate }
 *   recoilScale … 腕部由来の反動倍率
 *   totals / ap … UI 表示用
 */
export function deriveStats(assembly) {
  const p = resolveParts(assembly);
  const totals = computeTotals(assembly);

  const W = totals.weight;
  // 未装備だらけで重量 0 のときに 0 除算しないための下限。
  const wr = W > 0 ? BASE.weight / W : 1;

  const B = p.booster;
  const bThrust = B ? B.thrust : 1;
  const bQb = B ? B.qbThrust : 1;
  const bQbCost = B ? B.qbCost : 1;
  const bOb = B ? B.obThrust : 1;
  const bVert = B ? B.vertThrust : 1;

  const legWalk = p.legs ? p.legs.walk : 1;
  const legTurn = p.legs ? p.legs.turn : 1;

  const rThrust = bThrust * wr;
  const rQb = bQb * wr;
  const rOb = bOb * wr;
  const rVert = bVert * wr;
  const rLeg = legWalk * wr;
  const rTurn = legTurn * wr;

  // EN 余剰が負（出力不足）の構成でも NaN や負値を返さないよう 0 で止める。
  // その構成は validate() が EN_SHORTAGE で出撃不可にする。
  const enSurplus = totals.output - totals.enLoad;
  const regenRatio = Math.max(0, enSurplus) / BASE_EN_SURPLUS;

  const turnScale = Math.pow(rTurn, 0.7);

  const tuning = {
    ...T0,

    // --- 機動（推力対重量比。最高速はべき指数で圧縮する）---
    walkSpeed: T0.walkSpeed * Math.pow(rLeg, 0.5),
    walkAccel: T0.walkAccel * rLeg,
    boostMax: T0.boostMax * Math.pow(rThrust, 0.5),
    boostAccel: T0.boostAccel * rThrust,
    obMax: T0.obMax * Math.pow(rOb, 0.45),
    obAccel: T0.obAccel * rOb,
    qbSpeed: T0.qbSpeed * Math.pow(rQb, 0.6),
    vertThrust: T0.vertThrust * rVert,
    vertMax: T0.vertMax * Math.pow(rVert, 0.5),
    turnLambda: T0.turnLambda * turnScale,
    turnLambdaLocked: T0.turnLambdaLocked * turnScale,

    // --- 生存 ---
    apMax: (p.head ? p.head.ap : 0) + (p.core ? p.core.ap : 0)
         + (p.arms ? p.arms.ap : 0) + (p.legs ? p.legs.ap : 0),

    // --- EN ---
    enMax: p.generator ? p.generator.capacity : T0.enMax,
    enRegen: T0.enRegen * regenRatio,
    enRegenOverheat: T0.enRegenOverheat * regenRatio,
    boostDrain: T0.boostDrain * bThrust,
    obDrain: T0.obDrain * bOb,
    vertDrain: T0.vertDrain * bVert,
    qbCost: T0.qbCost * bQbCost,
    obIgnitionCost: T0.obIgnitionCost * bOb,

    // 以下は T0 の spread のまま変更しない（QB の緩急は AC の機動そのもの）:
    //   gravity / descendThrust / groundFriction / airDrag / qbRecoveryDrag /
    //   brakeDrag / qbActive / qbHang / qbCooldown / qbVerticalBias /
    //   radius / overheatTime
  };

  const weapons = {
    rifle: mergeSpec(p.armR),
    blade: mergeSpec(p.armL),
    missiles: mergeSpec(p.shoulder),
  };

  const headLock = p.head ? p.head.lockSpeed : 1;
  const fcs = p.fcs
    ? {
        lockRange: p.fcs.lockRange,
        screenRadius: p.fcs.screenRadius,
        lockRate: BASE_LOCK_RATE * p.fcs.lockSpeed * headLock,
      }
    : { lockRange: 900, screenRadius: 1.25, lockRate: BASE_LOCK_RATE * headLock };

  return {
    tuning,
    weapons,
    fcs,
    recoilScale: p.arms ? p.arms.recoil : 1,
    totals,
    enSurplus,
    ap: tuning.apMax,
    parts: p,
  };
}

/** 武装パーツの基準スペックに差分を重ねる。既存 WEAPON_SPECS は変更しない。 */
function mergeSpec(part) {
  if (!part) return null;
  const base = WEAPON_SPECS[part.specBase];
  if (!base) throw new Error(`未知の specBase: ${part.specBase} (${part.id})`);
  return { ...base, ...(part.spec || {}) };
}

/**
 * 出撃可否（ASSEMBLE_SPEC 5.5）。
 * 積載超過・EN 出力不足は「性能劣化」ではなく「出撃不可」にする。
 * 劣化方式は「なぜ遅いのか分からない」状態を生むので採らない。
 */
export function validate(assembly) {
  const p = resolveParts(assembly);
  const errors = [];

  const empty = SLOTS.filter((s) => !p[s]);
  if (empty.length) {
    errors.push({
      code: 'SLOT_EMPTY',
      message: 'SLOT EMPTY',
      amount: empty.length,
      slots: empty,
    });
    // スロットが欠けている状態で積載や EN を論じても意味が無い
    return { ok: false, errors };
  }

  const t = computeTotals(assembly);

  if (t.chassisWeight > t.loadTotal) {
    errors.push({
      code: 'OVERWEIGHT',
      message: 'OVERWEIGHT',
      amount: t.chassisWeight - t.loadTotal,
    });
  }

  if (t.armWeight > t.loadArm) {
    errors.push({
      code: 'ARM_OVERWEIGHT',
      message: 'ARM OVERWEIGHT',
      amount: t.armWeight - t.loadArm,
    });
  }

  // 等号を含まない。O === L だと enRegen が 0 になり、
  // 一度ブーストすると二度と EN が戻らない詰み構成が組めてしまう。
  if (!(t.output > t.enLoad)) {
    errors.push({
      code: 'EN_SHORTAGE',
      message: 'EN OUTPUT SHORTAGE',
      amount: t.enLoad - t.output,
    });
  }

  return { ok: errors.length === 0, errors };
}

/** 構成が形として妥当か（全スロットが既知のパーツで埋まっているか） */
export function isWellFormed(assembly) {
  const p = resolveParts(assembly);
  return SLOTS.every((s) => !!p[s]);
}

// ---------------------------------------------------------------- 永続化

/**
 * 保存済みの構成を読む。
 * 未知の id が 1 つでもあれば構成全体を標準構成に戻す。
 * 部分的なフォールバックは、積載・EN の整合が崩れた構成を復元しかねない。
 */
export function loadAssembly() {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_ASSEMBLY };
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_ASSEMBLY };
    const picked = {};
    for (const slot of SLOTS) picked[slot] = parsed[slot];
    if (!isWellFormed(picked)) return { ...DEFAULT_ASSEMBLY };
    return picked;
  } catch {
    // プライベートモード等で localStorage が使えない場合。エラーにはしない。
    return { ...DEFAULT_ASSEMBLY };
  }
}

/** 構成を保存する。保存できないことをエラーとして扱わない。 */
export function saveAssembly(assembly) {
  try {
    const picked = {};
    for (const slot of SLOTS) picked[slot] = assembly[slot];
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(picked));
    return true;
  } catch {
    return false;
  }
}
