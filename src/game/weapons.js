/**
 * 射撃・弾・ロックオン。
 * 弾は全てプールされ、生存中は等速 or 誘導で進み、
 * 「前フレーム位置 → 現フレーム位置」の線分で当たり判定を取る（高速弾の抜け防止）。
 */

import * as THREE from 'three';
import { clamp, clamp01, coneDirection, makeRng, predictIntercept } from '../core/util.js';

const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _seg = new THREE.Vector3();
const _toEntity = new THREE.Vector3();
const _dbSize = new THREE.Vector2();

export const WEAPON_SPECS = {
  rifle: {
    name: 'AR-Ω 05 "SHRIKE"',
    fireInterval: 0.105,
    damage: 168,
    speed: 620,
    spread: 0.0075,
    magazine: 420,
    reload: 2.1,
    recoil: 0.5,
    // 300 m 先でも「細く鋭い光条」に見える比率。太らせると一気に安っぽくなる。
    boltLength: 15,
    boltRadius: 0.15,
    color: 0xffe6b0,
    coreColor: 0xffffff,
  },
  missiles: {
    name: 'VM-31 VERTICAL SALVO',
    salvo: 6,
    fireInterval: 0.06,
    cooldown: 3.6,
    damage: 430,
    splashRadius: 26,
    splashDamage: 240,
    speed: 78,
    accel: 165,
    maxSpeed: 240,
    turnRate: 2.9,
    ammo: 72,
    life: 9,
    color: 0xffb060,
  },
  blade: {
    name: 'LB-H "MOONLIGHT"',
    cooldown: 1.15,
    damage: 3100,
    range: 42,
    arc: Math.PI * 0.62,
    lungeSpeed: 138,
    windup: 0.10,
    active: 0.22,
  },
  mtRifle: {
    fireInterval: 0.22,
    damage: 74,
    speed: 340,
    spread: 0.034,
    boltLength: 10,
    boltRadius: 0.13,
    color: 0xff9a3c,
    coreColor: 0xfff0d0,
  },
  turretLaser: {
    fireInterval: 1.5,
    damage: 190,
    speed: 900,
    spread: 0.006,
    boltLength: 36,
    boltRadius: 0.20,
    color: 0xff3a5a,
    coreColor: 0xffd8e0,
  },
  bossRifle: {
    fireInterval: 0.085,
    damage: 132,
    speed: 700,
    spread: 0.014,
    boltLength: 17,
    boltRadius: 0.17,
    color: 0xff5a7a,
    coreColor: 0xffe0e8,
  },
};

/** 弾 1 発ぶんの可視メッシュ + 状態 */
class Bolt {
  constructor(scene) {
    const geometry = new THREE.CylinderGeometry(1, 1, 1, 8, 1, true);
    geometry.rotateX(Math.PI / 2); // +Z を軸に
    this.material = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 1,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
      side: THREE.DoubleSide,
    });
    this.mesh = new THREE.Mesh(geometry, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this.mesh.renderOrder = 5;

    const coreGeo = new THREE.SphereGeometry(1, 8, 6);
    this.coreMaterial = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      transparent: true,
      toneMapped: false,
    });
    this.core = new THREE.Mesh(coreGeo, this.coreMaterial);
    this.core.frustumCulled = false;
    this.mesh.add(this.core);

    scene.add(this.mesh);

    this.position = new THREE.Vector3();
    this.prevPosition = new THREE.Vector3();
    this.velocity = new THREE.Vector3();
    this.active = false;
  }
}

export class CombatSystem {
  constructor({ scene, world, vfx, engine, rng = makeRng(1337) }) {
    this.scene = scene;
    this.world = world;
    this.vfx = vfx;
    this.engine = engine;
    this.rng = rng;

    this.bolts = [];
    this.freeBolts = [];
    this.missiles = [];
    this.freeMissiles = [];
    this._rayHit = {};
    this._missileId = 0;

    this.missileMeshTemplate = null;
  }

  /**
   * 飛行中の弾とミサイルを全て消す（再出撃時）。
   *
   * プール（bolts / missiles のメッシュ）自体は保持する。VFX と同じ扱いで、
   * 作り直すと解放済みメッシュがシーンに取り残されてリークになる。
   * 再出撃で「前のミッションの弾が飛んでくる」のを防ぐのが目的。
   */
  reset() {
    for (const b of this.bolts) {
      if (b.active) this._releaseBolt(b);
    }
    for (const m of this.missiles) {
      m.active = false;
      m.mesh.visible = false;
      m.target = null;
      this.freeMissiles.push(m);
    }
    this.missiles.length = 0;
    this._missileId = 0;
  }

  _acquireBolt() {
    let bolt = this.freeBolts.pop();
    if (!bolt) {
      bolt = new Bolt(this.scene);
      this.bolts.push(bolt);
    }
    bolt.active = true;
    bolt.mesh.visible = true;
    return bolt;
  }

  _releaseBolt(bolt) {
    bolt.active = false;
    bolt.mesh.visible = false;
    this.freeBolts.push(bolt);
  }

  /** 直進弾を撃つ */
  fireBolt({ origin, direction, spec, owner, damageScale = 1 }) {
    if (this.bolts.length - this.freeBolts.length > 320) return null;
    const bolt = this._acquireBolt();
    bolt.position.copy(origin);
    bolt.prevPosition.copy(origin);
    coneDirection(_v1, direction, spec.spread, this.rng);
    bolt.velocity.copy(_v1).multiplyScalar(spec.speed);
    bolt.damage = spec.damage * damageScale;
    bolt.owner = owner;
    bolt.life = 3.2;
    bolt.spec = spec;

    bolt.material.color.setHex(spec.color);
    bolt.coreMaterial.color.setHex(spec.coreColor || 0xffffff);
    bolt.mesh.scale.set(spec.boltRadius, spec.boltRadius, spec.boltLength);
    // コアは弾頭側の小さな白熱点にとどめる（大きくすると光の塊になって速度感が死ぬ）
    bolt.core.scale.set(1.5, 1.5, 0.085);
    bolt.core.position.z = 0.30;
    bolt.material.opacity = 0.72;

    if (this.vfx) this.vfx.muzzleFlash(origin, direction, spec.boltRadius * 5.5, spec.color);
    return bolt;
  }

  /** 誘導ミサイルを撃つ */
  fireMissile({ origin, direction, target, spec, owner, spreadIndex = 0 }) {
    const missile = this.freeMissiles.pop() || this._createMissile();
    missile.active = true;
    missile.mesh.visible = true;
    missile.position.copy(origin);
    missile.prevPosition.copy(origin);
    // 一度上/横へ散らしてから対象へ向かう（垂直発射の弧を作る）
    _v1.copy(direction)
      .addScaledVector(_v2.set(0, 1, 0), 0.85)
      .addScaledVector(_v3.set(Math.cos(spreadIndex * 1.7), 0, Math.sin(spreadIndex * 1.7)), 0.55)
      .normalize();
    missile.velocity.copy(_v1).multiplyScalar(spec.speed);
    missile.target = target;
    missile.owner = owner;
    missile.spec = spec;
    missile.life = spec.life;
    missile.armTime = 0.30;
    missile.id = ++this._missileId;
    this.missiles.push(missile);
    return missile;
  }

  _createMissile() {
    const group = new THREE.Group();
    const body = new THREE.Mesh(
      new THREE.CapsuleGeometry(0.42, 2.4, 4, 8),
      new THREE.MeshStandardMaterial({ color: 0xb8bcc0, metalness: 0.8, roughness: 0.45 }),
    );
    body.rotation.x = Math.PI / 2;
    group.add(body);
    const flame = new THREE.Mesh(
      new THREE.ConeGeometry(0.5, 3.2, 8),
      new THREE.MeshBasicMaterial({
        color: 0xffc070,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        transparent: true,
        toneMapped: false,
      }),
    );
    flame.rotation.x = Math.PI / 2;
    flame.position.z = -2.4;
    group.add(flame);
    group.frustumCulled = false;
    this.scene.add(group);
    return {
      mesh: group,
      flame,
      position: new THREE.Vector3(),
      prevPosition: new THREE.Vector3(),
      velocity: new THREE.Vector3(),
      active: false,
    };
  }

  /**
   * @param entities 被弾しうる対象の配列。
   *   { alive, position, velocity, hitRadius, faction, damage(amount, point) }
   */
  update(dt, entities) {
    // 遠距離で弾がサブピクセルに潰れないよう、1 px あたりのワールド幅を毎フレーム求めておく。
    // これを下限に使うと 300 m 先でも光条が消えない（太らせるのではなく「消さない」）。
    const camera = this.engine && this.engine.camera;
    if (camera) {
      const height = this.engine.renderer.getDrawingBufferSize(_dbSize).y || 900;
      this._worldPerPixel = (2 * Math.tan((camera.fov * Math.PI) / 360)) / height;
    } else {
      this._worldPerPixel = 0;
    }
    this._updateBolts(dt, entities);
    this._updateMissiles(dt, entities);
  }

  _updateBolts(dt, entities) {
    for (const bolt of this.bolts) {
      if (!bolt.active) continue;
      bolt.prevPosition.copy(bolt.position);
      bolt.position.addScaledVector(bolt.velocity, dt);
      bolt.life -= dt;

      _seg.copy(bolt.position).sub(bolt.prevPosition);
      const segLength = _seg.length();
      if (segLength < 1e-5) continue;
      _v1.copy(_seg).multiplyScalar(1 / segLength);

      let hitEntity = null;
      let hitDist = segLength;

      for (const e of entities) {
        if (!e.alive || e.faction === bolt.owner) continue;
        _toEntity.copy(e.position).sub(bolt.prevPosition);
        const along = clamp(_toEntity.dot(_v1), 0, segLength);
        _v2.copy(bolt.prevPosition).addScaledVector(_v1, along);
        const distSq = _v2.distanceToSquared(e.position);
        const r = e.hitRadius + bolt.spec.boltRadius;
        if (distSq <= r * r && along < hitDist) {
          hitDist = along;
          hitEntity = e;
        }
      }

      const worldHit = this.world.raycast(bolt.prevPosition, _v1, hitDist, this._rayHit);
      if (worldHit.hit && worldHit.distance <= hitDist) {
        if (this.vfx) this.vfx.impact(worldHit.point, worldHit.normal, 1, 'concrete');
        this._releaseBolt(bolt);
        continue;
      }

      if (hitEntity) {
        _v2.copy(bolt.prevPosition).addScaledVector(_v1, hitDist);
        hitEntity.damage(bolt.damage, _v2, bolt.owner);
        if (this.vfx) this.vfx.impact(_v2, _v1.clone().negate(), 1.1, 'metal');
        this._releaseBolt(bolt);
        continue;
      }

      if (bolt.life <= 0) {
        this._releaseBolt(bolt);
        continue;
      }

      bolt.mesh.position.copy(bolt.position);
      bolt.mesh.lookAt(_v2.copy(bolt.position).add(bolt.velocity));

      // スクリーン幅の下限を適用（最低約 2.2 px 相当）
      if (this._worldPerPixel > 0) {
        const camDist = this.engine.camera.position.distanceTo(bolt.position);
        const minRadius = camDist * this._worldPerPixel * 2.2;
        const r = Math.max(bolt.spec.boltRadius, minRadius);
        bolt.mesh.scale.set(r, r, bolt.spec.boltLength);
      }
    }
  }

  _updateMissiles(dt, entities) {
    for (let i = this.missiles.length - 1; i >= 0; i--) {
      const m = this.missiles[i];
      m.prevPosition.copy(m.position);
      m.life -= dt;
      m.armTime -= dt;

      // 誘導
      if (m.target && m.target.alive && m.armTime <= 0) {
        predictIntercept(m.position, m.target.position, m.target.velocity || _v3.set(0, 0, 0), m.velocity.length(), _v1);
        _v1.sub(m.position).normalize();
        const speed = m.velocity.length();
        _v2.copy(m.velocity).multiplyScalar(1 / Math.max(speed, 1e-5));
        _v2.lerp(_v1, clamp01(m.spec.turnRate * dt)).normalize();
        m.velocity.copy(_v2).multiplyScalar(Math.min(speed + m.spec.accel * dt, m.spec.maxSpeed));
      } else {
        m.velocity.y -= 14 * dt;
      }

      m.position.addScaledVector(m.velocity, dt);

      _seg.copy(m.position).sub(m.prevPosition);
      const segLength = _seg.length();
      _v1.copy(_seg).multiplyScalar(1 / Math.max(segLength, 1e-5));

      let detonate = false;
      let detonatePoint = null;

      for (const e of entities) {
        if (!e.alive || e.faction === m.owner) continue;
        _toEntity.copy(e.position).sub(m.prevPosition);
        const along = clamp(_toEntity.dot(_v1), 0, segLength);
        _v2.copy(m.prevPosition).addScaledVector(_v1, along);
        if (_v2.distanceToSquared(e.position) <= (e.hitRadius + 1.6) ** 2) {
          detonate = true;
          detonatePoint = _v2.clone();
          break;
        }
      }

      if (!detonate && segLength > 1e-4) {
        const worldHit = this.world.raycast(m.prevPosition, _v1, segLength, this._rayHit);
        if (worldHit.hit) {
          detonate = true;
          detonatePoint = worldHit.point.clone();
        }
      }
      if (!detonate && m.life <= 0) {
        detonate = true;
        detonatePoint = m.position.clone();
      }

      if (detonate) {
        this._detonate(m, detonatePoint, entities);
        m.active = false;
        m.mesh.visible = false;
        if (this.vfx) this.vfx.missileTrail(m.id, m.position, false);
        this.freeMissiles.push(m);
        this.missiles.splice(i, 1);
        continue;
      }

      m.mesh.position.copy(m.position);
      m.mesh.lookAt(_v2.copy(m.position).add(m.velocity));
      m.flame.scale.setScalar(0.8 + Math.random() * 0.4);
      if (this.vfx) this.vfx.missileTrail(m.id, m.position, true);
    }
  }

  _detonate(missile, point, entities) {
    const spec = missile.spec;
    if (this.vfx) this.vfx.explosion(point, 1.15, spec.color);
    for (const e of entities) {
      if (!e.alive || e.faction === missile.owner) continue;
      const dist = e.position.distanceTo(point);
      if (dist > spec.splashRadius + e.hitRadius) continue;
      const falloff = 1 - clamp01((dist - e.hitRadius) / spec.splashRadius);
      const dmg = dist < e.hitRadius + 3 ? spec.damage : spec.splashDamage * falloff;
      e.damage(dmg, point, missile.owner);
    }
    if (this.engine) {
      const camDist = this.engine.camera.position.distanceTo(point);
      this.engine.addShake(clamp01(1 - camDist / 260) * 0.55);
    }
  }

  clear() {
    for (const bolt of this.bolts) if (bolt.active) this._releaseBolt(bolt);
    for (const m of this.missiles) {
      m.active = false;
      m.mesh.visible = false;
      this.freeMissiles.push(m);
    }
    this.missiles.length = 0;
  }
}

/**
 * ロックオン。画面中央に最も近く、視界内にいる敵を選ぶ。
 * AC のブレードロックのように、近距離では対象を優先的に掴む。
 */
/**
 * FCS の既定値。**アセンブル導入前からハードコードされていた実装値**であり、
 * 標準 FCS（FCS_STD）はこの 3 値をそのまま使う。変更すると標準構成が回帰する。
 */
export const FCS_DEFAULTS = {
  lockRange: 900, // ロック可能な最大距離 [m]
  screenRadius: 1.25, // 画面中心からの捕捉半径 [NDC]
  lockRate: 2.6, // ロック確立速度 [per sec]
};

export class Targeting {
  constructor(camera, world, fcs) {
    this.camera = camera;
    this.world = world;
    this.fcs = {
      lockRange: fcs?.lockRange ?? FCS_DEFAULTS.lockRange,
      screenRadius: fcs?.screenRadius ?? FCS_DEFAULTS.screenRadius,
      lockRate: fcs?.lockRate ?? FCS_DEFAULTS.lockRate,
    };
    this.target = null;
    this.lockProgress = 0;
    this._ndc = new THREE.Vector3();
    this._candidates = [];
    this._losHit = {};
    this._losGrace = 0; // 電柱などを一瞬跨いだだけでロックが外れないための猶予
  }

  /**
   * 射線が通っているか。構造物の裏に完全に隠れた敵はロック対象にしない。
   * （HUD に「見えない敵へ自信満々のロック枠」が出るのを防ぐ）
   */
  hasLineOfSight(origin, entity) {
    if (!this.world) return true;
    _v3.copy(entity.position).sub(origin);
    const dist = _v3.length();
    if (dist < 1e-3) return true;
    _v3.multiplyScalar(1 / dist);
    // 相手の半径ぶん手前で打ち切る（自分自身の表面に当てない）
    const reach = dist - (entity.hitRadius + 2);
    if (reach <= 0) return true;
    return !this.world.raycast(origin, _v3, reach, this._losHit).hit;
  }

  update(dt, origin, entities, cycleRequested) {
    this._candidates.length = 0;
    for (const e of entities) {
      if (!e.alive || e.faction === 'player') continue;
      this._ndc.copy(e.position).project(this.camera);
      if (this._ndc.z > 1 || this._ndc.z < -1) continue;
      const screenDist = Math.hypot(this._ndc.x, this._ndc.y);
      if (screenDist > this.fcs.screenRadius) continue;
      const worldDist = origin.distanceTo(e.position);
      if (worldDist > this.fcs.lockRange) continue;
      // 画面中心への近さを主、距離を従として評価
      const score = screenDist * 1.0 + worldDist / 1400;
      this._candidates.push({ entity: e, score });
    }
    this._candidates.sort((a, b) => a.score - b.score);

    // スコア順に射線を確認し、最初に「見えている」敵を候補とする。
    // 全候補に対して毎フレーム レイキャストすると無駄なので、上位から順に打ち切る。
    let best = null;
    for (const c of this._candidates) {
      if (this.hasLineOfSight(origin, c.entity)) {
        best = c.entity;
        break;
      }
    }

    if (cycleRequested && this._candidates.length > 0) {
      const visible = this._candidates.filter((c) => this.hasLineOfSight(origin, c.entity));
      if (visible.length) {
        const idx = visible.findIndex((c) => c.entity === this.target);
        this.target = visible[(idx + 1) % visible.length].entity;
        this.lockProgress = 0;
      }
    }

    if (!this.target || !this.target.alive) {
      this.target = best;
      this.lockProgress = 0;
    } else if (!this.hasLineOfSight(origin, this.target)) {
      // 遮蔽されたら即切り替えず、少しだけ保持する（柱を跨いだ程度でロックが飛ばない）
      this._losGrace += dt;
      if (this._losGrace > 0.6) {
        this.target = best;
        this.lockProgress = 0;
        this._losGrace = 0;
      }
    } else {
      this._losGrace = 0;
      // 対象が大きく画面外へ出たら、射線の通った候補へ切り替える
      this._ndc.copy(this.target.position).project(this.camera);
      if (Math.hypot(this._ndc.x, this._ndc.y) > 1.15 || this._ndc.z > 1) {
        this.target = best;
        this.lockProgress = 0;
      }
    }

    this.lockProgress = this.target ? clamp01(this.lockProgress + dt * this.fcs.lockRate) : 0;
    return this.target;
  }
}
