/**
 * 数学 / 補間ユーティリティ。
 * ゲーム側は可変フレームレートで動くので、時間依存の補間はすべて
 * フレームレート非依存（指数減衰ベース）にしてある。
 */

import * as THREE from 'three';

export const TAU = Math.PI * 2;

export const clamp = (v, min, max) => (v < min ? min : v > max ? max : v);
export const clamp01 = (v) => clamp(v, 0, 1);
export const lerp = (a, b, t) => a + (b - a) * t;
export const invLerp = (a, b, v) => (b - a === 0 ? 0 : clamp01((v - a) / (b - a)));
export const remap = (v, a, b, c, d) => lerp(c, d, invLerp(a, b, v));

/** フレームレート非依存の減衰補間。lambda が大きいほど速く追従する。 */
export const damp = (a, b, lambda, dt) => lerp(a, b, 1 - Math.exp(-lambda * dt));

export function dampVec3(out, target, lambda, dt) {
  const t = 1 - Math.exp(-lambda * dt);
  out.x += (target.x - out.x) * t;
  out.y += (target.y - out.y) * t;
  out.z += (target.z - out.z) * t;
  return out;
}

/** 目標値へバネ的に追従させる（オーバーシュートあり）。カメラや FOV に使う。 */
export function spring(current, velocity, target, stiffness, damping, dt) {
  const force = (target - current) * stiffness - velocity * damping;
  const nextVel = velocity + force * dt;
  return [current + nextVel * dt, nextVel];
}

export const smoothstep = (t) => {
  const x = clamp01(t);
  return x * x * (3 - 2 * x);
};
export const easeOutCubic = (t) => 1 - Math.pow(1 - clamp01(t), 3);
export const easeOutQuint = (t) => 1 - Math.pow(1 - clamp01(t), 5);
export const easeInQuad = (t) => clamp01(t) * clamp01(t);
export const easeOutExpo = (t) => (t >= 1 ? 1 : 1 - Math.pow(2, -10 * clamp01(t)));

/** -PI..PI に畳む */
export function wrapAngle(a) {
  let x = (a + Math.PI) % TAU;
  if (x < 0) x += TAU;
  return x - Math.PI;
}

/** 角度を最短方向に補間 */
export function dampAngle(a, b, lambda, dt) {
  return a + wrapAngle(b - a) * (1 - Math.exp(-lambda * dt));
}

/** 決定論的な擬似乱数（mulberry32）。シード固定でリプレイ可能にする。 */
export function makeRng(seed = 0x9e3779b9) {
  let s = seed >>> 0;
  const rng = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  rng.range = (min, max) => min + rng() * (max - min);
  rng.int = (min, max) => Math.floor(rng.range(min, max + 1));
  rng.pick = (arr) => arr[Math.floor(rng() * arr.length)];
  rng.sign = () => (rng() < 0.5 ? -1 : 1);
  /** 単位球内の一様点 */
  rng.inSphere = (out = new THREE.Vector3(), radius = 1) => {
    let x, y, z, d;
    do {
      x = rng() * 2 - 1;
      y = rng() * 2 - 1;
      z = rng() * 2 - 1;
      d = x * x + y * y + z * z;
    } while (d > 1 || d === 0);
    return out.set(x, y, z).multiplyScalar(radius);
  };
  return rng;
}

/** 円錐内のランダム方向（拡散射撃用） */
export function coneDirection(out, forward, spreadRad, rng) {
  const up = Math.abs(forward.y) > 0.95 ? _tmpA.set(1, 0, 0) : _tmpA.set(0, 1, 0);
  const right = _tmpB.crossVectors(forward, up).normalize();
  const realUp = _tmpC.crossVectors(right, forward).normalize();
  const angle = rng() * TAU;
  const radius = Math.tan(spreadRad) * Math.sqrt(rng());
  return out
    .copy(forward)
    .addScaledVector(right, Math.cos(angle) * radius)
    .addScaledVector(realUp, Math.sin(angle) * radius)
    .normalize();
}

const _tmpA = new THREE.Vector3();
const _tmpB = new THREE.Vector3();
const _tmpC = new THREE.Vector3();

/**
 * 移動目標を先読みして射撃方向を求める（一次の弾道予測）。
 * 解が無い場合は現在位置を返す。
 */
export function predictIntercept(shooterPos, targetPos, targetVel, projectileSpeed, out) {
  const toTarget = out.copy(targetPos).sub(shooterPos);
  const a = targetVel.lengthSq() - projectileSpeed * projectileSpeed;
  const b = 2 * toTarget.dot(targetVel);
  const c = toTarget.lengthSq();

  let t;
  if (Math.abs(a) < 1e-4) {
    t = Math.abs(b) < 1e-6 ? 0 : -c / b;
  } else {
    const disc = b * b - 4 * a * c;
    if (disc < 0) return out.copy(targetPos);
    const sq = Math.sqrt(disc);
    const t1 = (-b + sq) / (2 * a);
    const t2 = (-b - sq) / (2 * a);
    t = Math.min(t1 < 0 ? Infinity : t1, t2 < 0 ? Infinity : t2);
    if (!isFinite(t)) return out.copy(targetPos);
  }
  return out.copy(targetPos).addScaledVector(targetVel, clamp(t, 0, 4));
}

/** 使い回し用のオブジェクトプール。毎フレームの GC を避ける。 */
export class Pool {
  constructor(factory, reset, initial = 0) {
    this.factory = factory;
    this.reset = reset;
    this.free = [];
    this.active = [];
    for (let i = 0; i < initial; i++) this.free.push(factory());
  }
  acquire() {
    const item = this.free.pop() || this.factory();
    this.active.push(item);
    return item;
  }
  release(item) {
    const idx = this.active.indexOf(item);
    if (idx !== -1) this.active.splice(idx, 1);
    this.reset(item);
    this.free.push(item);
  }
  releaseAll() {
    while (this.active.length) this.release(this.active[this.active.length - 1]);
  }
}

/** 秒数を M:SS.mm 形式に */
export function formatTime(seconds) {
  const s = Math.max(0, seconds);
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60);
  const cs = Math.floor((s * 100) % 100);
  return `${m}:${String(sec).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}
