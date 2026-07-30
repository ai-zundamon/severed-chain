/**
 * コリジョン。凸プリミティブ（箱 / 円柱）だけを扱う軽量実装。
 * 高速移動する機体と弾のために XZ 平面のスパシャルハッシュで広域判定を絞る。
 */

import * as THREE from 'three';
import { clamp } from '../core/util.js';

const CELL = 72;

const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _local = new THREE.Vector3();
const _invQuat = new THREE.Quaternion();

export class CollisionWorld {
  constructor(colliders = [], { groundY = 0, arenaRadius = 1080 } = {}) {
    this.colliders = [];
    this.groundY = groundY;
    this.arenaRadius = arenaRadius;
    this.cells = new Map();
    for (const c of colliders) this.add(c);
  }

  add(collider) {
    const c = {
      kind: collider.kind,
      center: collider.center.clone ? collider.center.clone() : new THREE.Vector3().copy(collider.center),
      halfExtents: collider.halfExtents
        ? collider.halfExtents.clone
          ? collider.halfExtents.clone()
          : new THREE.Vector3().copy(collider.halfExtents)
        : null,
      radius: collider.radius || 0,
      halfHeight: collider.halfHeight || 0,
      quaternion: collider.quaternion ? collider.quaternion.clone() : new THREE.Quaternion(),
    };
    c.invQuaternion = c.quaternion.clone().invert();
    // 広域判定用の XZ 範囲
    const r =
      c.kind === 'box'
        ? Math.hypot(c.halfExtents.x, c.halfExtents.z) + 2
        : c.radius + 2;
    c.boundRadius = r;
    c.minY = c.center.y - (c.kind === 'box' ? c.halfExtents.y : c.halfHeight);
    c.maxY = c.center.y + (c.kind === 'box' ? c.halfExtents.y : c.halfHeight);

    const index = this.colliders.push(c) - 1;
    const x0 = Math.floor((c.center.x - r) / CELL);
    const x1 = Math.floor((c.center.x + r) / CELL);
    const z0 = Math.floor((c.center.z - r) / CELL);
    const z1 = Math.floor((c.center.z + r) / CELL);
    for (let x = x0; x <= x1; x++) {
      for (let z = z0; z <= z1; z++) {
        const key = x * 73856093 ^ (z * 19349663);
        let bucket = this.cells.get(key);
        if (!bucket) this.cells.set(key, (bucket = []));
        bucket.push(index);
      }
    }
    return c;
  }

  /** 指定 XZ 範囲に重なりうるコライダー index を集める */
  query(x, z, radius, out) {
    out.length = 0;
    const x0 = Math.floor((x - radius) / CELL);
    const x1 = Math.floor((x + radius) / CELL);
    const z0 = Math.floor((z - radius) / CELL);
    const z1 = Math.floor((z + radius) / CELL);
    for (let ix = x0; ix <= x1; ix++) {
      for (let iz = z0; iz <= z1; iz++) {
        const bucket = this.cells.get(ix * 73856093 ^ (iz * 19349663));
        if (!bucket) continue;
        for (const idx of bucket) if (out.indexOf(idx) === -1) out.push(idx);
      }
    }
    return out;
  }

  /**
   * 球を押し出す。接触した面の法線を accumulate して返す。
   * 戻り値: { hit, normal, grounded }
   */
  resolveSphere(position, radius, velocity) {
    const result = { hit: false, normal: _v3.set(0, 0, 0), grounded: false };
    this.query(position.x, position.z, radius + 4, this._scratch || (this._scratch = []));

    for (const idx of this._scratch) {
      const c = this.colliders[idx];
      if (position.y + radius < c.minY || position.y - radius > c.maxY) continue;

      let normal = null;
      let depth = 0;

      if (c.kind === 'box') {
        _local.copy(position).sub(c.center).applyQuaternion(c.invQuaternion);
        const h = c.halfExtents;
        const cx = clamp(_local.x, -h.x, h.x);
        const cy = clamp(_local.y, -h.y, h.y);
        const cz = clamp(_local.z, -h.z, h.z);
        _v1.set(_local.x - cx, _local.y - cy, _local.z - cz);
        const distSq = _v1.lengthSq();
        if (distSq > radius * radius) continue;

        if (distSq > 1e-8) {
          const dist = Math.sqrt(distSq);
          depth = radius - dist;
          normal = _v1.multiplyScalar(1 / dist);
        } else {
          // 中心が箱の内部：最も近い面へ押し出す
          const dx = h.x - Math.abs(_local.x);
          const dy = h.y - Math.abs(_local.y);
          const dz = h.z - Math.abs(_local.z);
          if (dx < dy && dx < dz) {
            normal = _v1.set(Math.sign(_local.x) || 1, 0, 0);
            depth = dx + radius;
          } else if (dy < dz) {
            normal = _v1.set(0, Math.sign(_local.y) || 1, 0);
            depth = dy + radius;
          } else {
            normal = _v1.set(0, 0, Math.sign(_local.z) || 1);
            depth = dz + radius;
          }
        }
        normal.applyQuaternion(c.quaternion);
      } else {
        // 円柱（Y 軸固定）
        const dx = position.x - c.center.x;
        const dz = position.z - c.center.z;
        const horizDist = Math.hypot(dx, dz);
        const dyTop = position.y - (c.center.y + c.halfHeight);
        const dyBot = c.center.y - c.halfHeight - position.y;

        if (horizDist > c.radius + radius) continue;
        if (dyTop > radius || dyBot > radius) continue;

        const insideHoriz = horizDist < c.radius;
        const insideVert = dyTop < 0 && dyBot < 0;
        if (insideHoriz && insideVert) {
          const penHoriz = c.radius - horizDist;
          const penTop = -dyTop;
          const penBot = -dyBot;
          if (penTop < penHoriz && penTop < penBot) {
            normal = _v1.set(0, 1, 0);
            depth = penTop + radius;
          } else if (penBot < penHoriz) {
            normal = _v1.set(0, -1, 0);
            depth = penBot + radius;
          } else {
            normal = _v1.set(dx, 0, dz).normalize();
            depth = penHoriz + radius;
          }
        } else if (insideHoriz) {
          normal = _v1.set(0, dyTop > 0 ? 1 : -1, 0);
          depth = radius - (dyTop > 0 ? dyTop : dyBot);
        } else {
          const nearestY = clamp(position.y, c.center.y - c.halfHeight, c.center.y + c.halfHeight);
          _v2.set(dx, position.y - nearestY, dz);
          const horiz = Math.hypot(dx, dz);
          const outX = (dx / horiz) * c.radius;
          const outZ = (dz / horiz) * c.radius;
          _v1.set(position.x - (c.center.x + outX), position.y - nearestY, position.z - (c.center.z + outZ));
          const dist = _v1.length();
          if (dist > radius) continue;
          depth = radius - dist;
          normal = dist > 1e-6 ? _v1.multiplyScalar(1 / dist) : _v1.set(dx, 0, dz).normalize();
        }
      }

      if (!normal) continue;
      position.addScaledVector(normal, depth);
      result.hit = true;
      if (normal.y > 0.55) result.grounded = true;
      result.normal.add(normal);

      // 面に沿って滑らせる（速度の法線成分を除去）
      if (velocity) {
        const vn = velocity.dot(normal);
        if (vn < 0) velocity.addScaledVector(normal, -vn);
      }
    }

    // 地面
    if (position.y - radius < this.groundY) {
      position.y = this.groundY + radius;
      if (velocity && velocity.y < 0) velocity.y = 0;
      result.grounded = true;
      result.hit = true;
    }

    // 戦闘エリア外周（円筒状のソフト壁）
    const distFromCenter = Math.hypot(position.x, position.z);
    if (distFromCenter > this.arenaRadius) {
      const nx = position.x / distFromCenter;
      const nz = position.z / distFromCenter;
      position.x = nx * this.arenaRadius;
      position.z = nz * this.arenaRadius;
      if (velocity) {
        const vn = velocity.x * nx + velocity.z * nz;
        if (vn > 0) {
          velocity.x -= nx * vn;
          velocity.z -= nz * vn;
        }
      }
      result.hit = true;
    }

    return result;
  }

  /**
   * 線分レイキャスト。命中した最短点を返す。
   * 戻り値: { hit, distance, point, normal } / hit=false なら他は未定義
   */
  raycast(origin, direction, maxDistance, out = {}) {
    out.hit = false;
    out.distance = maxDistance;

    // 地面
    if (direction.y < -1e-6) {
      const t = (this.groundY - origin.y) / direction.y;
      if (t >= 0 && t < out.distance) {
        out.hit = true;
        out.distance = t;
        out.normal = _v3.set(0, 1, 0).clone();
      }
    }

    const midX = origin.x + direction.x * maxDistance * 0.5;
    const midZ = origin.z + direction.z * maxDistance * 0.5;
    const span = maxDistance * 0.5 + 8;
    this.query(midX, midZ, span, this._rayScratch || (this._rayScratch = []));

    for (const idx of this._rayScratch) {
      const c = this.colliders[idx];
      let t = Infinity;
      let normal = null;

      if (c.kind === 'box') {
        _local.copy(origin).sub(c.center).applyQuaternion(c.invQuaternion);
        _v1.copy(direction).applyQuaternion(c.invQuaternion);
        const h = c.halfExtents;
        let tmin = 0;
        let tmax = out.distance;
        let axis = -1;
        let sign = 1;
        for (let a = 0; a < 3; a++) {
          const o = a === 0 ? _local.x : a === 1 ? _local.y : _local.z;
          const d = a === 0 ? _v1.x : a === 1 ? _v1.y : _v1.z;
          const he = a === 0 ? h.x : a === 1 ? h.y : h.z;
          if (Math.abs(d) < 1e-8) {
            if (o < -he || o > he) {
              tmin = Infinity;
              break;
            }
            continue;
          }
          let t1 = (-he - o) / d;
          let t2 = (he - o) / d;
          let s = -1;
          if (t1 > t2) {
            const tmp = t1;
            t1 = t2;
            t2 = tmp;
            s = 1;
          }
          if (t1 > tmin) {
            tmin = t1;
            axis = a;
            sign = s;
          }
          if (t2 < tmax) tmax = t2;
          if (tmin > tmax) {
            tmin = Infinity;
            break;
          }
        }
        if (tmin !== Infinity && tmin >= 0 && tmin < out.distance) {
          t = tmin;
          normal = _v2.set(axis === 0 ? sign : 0, axis === 1 ? sign : 0, axis === 2 ? sign : 0);
          normal.applyQuaternion(c.quaternion);
        }
      } else {
        // 無限円柱との交差を解いてから高さで刈る
        const ox = origin.x - c.center.x;
        const oz = origin.z - c.center.z;
        const a = direction.x * direction.x + direction.z * direction.z;
        if (a > 1e-8) {
          const b = 2 * (ox * direction.x + oz * direction.z);
          const cc = ox * ox + oz * oz - c.radius * c.radius;
          const disc = b * b - 4 * a * cc;
          if (disc >= 0) {
            const sq = Math.sqrt(disc);
            for (const cand of [(-b - sq) / (2 * a), (-b + sq) / (2 * a)]) {
              if (cand < 0 || cand >= out.distance) continue;
              const y = origin.y + direction.y * cand;
              if (y < c.center.y - c.halfHeight || y > c.center.y + c.halfHeight) continue;
              t = cand;
              normal = _v2.set(ox + direction.x * cand, 0, oz + direction.z * cand).normalize();
              break;
            }
          }
        }
      }

      if (normal && t < out.distance) {
        out.hit = true;
        out.distance = t;
        out.normal = normal.clone();
      }
    }

    if (out.hit) {
      out.point = new THREE.Vector3().copy(origin).addScaledVector(direction, out.distance);
    }
    return out;
  }
}
