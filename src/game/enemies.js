/**
 * 雑魚戦力：MT（マッスルトレーサー）と固定砲台。
 * NEXT ほど速くはないが数で押してくる。挙動は「間合いを保って撃つ」が基本。
 */

import * as THREE from 'three';
import { clamp, clamp01, damp, dampAngle, makeRng } from '../core/util.js';
import { WEAPON_SPECS } from './weapons.js';
import { buildMT } from './mtModel.js';

const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _muzzle = new THREE.Vector3();


export class MT {
  constructor({ materials, position, rng, world }) {
    const built = buildMT({ materials, variant: 'mt', seed: rng.int(0, 99999) });
    this.model = built;
    this.root = built.root;
    this.world = world;
    this.rng = rng;

    this.position = position.clone();
    this.velocity = new THREE.Vector3();
    this.yaw = rng.range(-Math.PI, Math.PI);
    this.hitRadius = 4.2;
    this.faction = 'enemy';
    this.alive = true;
    this.hp = 1450;
    this.maxHp = 1450;

    this.state = 'idle';
    this.fireTimer = rng.range(0, 1.5);
    this.burst = 0;
    this.strafeDir = rng.sign();
    this.strafeTimer = rng.range(1.4, 3.2);
    this.legPhase = rng.range(0, 6);
    this.deathTimer = 0;
    this.aggroRange = 620;
    this.preferredRange = rng.range(95, 175);
    this.pendingEvents = [];
  }

  damage(amount, point) {
    if (!this.alive) return;
    this.hp -= amount;
    this.state = 'engage';
    if (this.hp <= 0) {
      this.alive = false;
      this.deathTimer = 0;
      this.pendingEvents.push({ type: 'destroyed', position: this.position.clone() });
    } else {
      this.pendingEvents.push({ type: 'hit', position: point ? point.clone() : this.position.clone() });
    }
  }

  update(dt, player, combat) {
    if (!this.alive) {
      // 撃破後：崩れ落ちる
      this.deathTimer += dt;
      this.velocity.y -= 42 * dt;
      this.position.addScaledVector(this.velocity, dt);
      this.world.resolveSphere(this.position, this.hitRadius, this.velocity);
      this.root.position.copy(this.position);
      this.root.position.y -= this.hitRadius;
      this.root.rotation.z = damp(this.root.rotation.z, this.rng.sign() * 1.4, 2.2, dt);
      this.root.rotation.x = damp(this.root.rotation.x, 0.5, 1.6, dt);
      if (this.deathTimer > 6) this.root.visible = false;
      return;
    }

    const toPlayer = _v1.copy(player.position).sub(this.position);
    const dist = toPlayer.length();
    toPlayer.multiplyScalar(1 / Math.max(dist, 1e-5));

    if (this.state === 'idle' && dist < this.aggroRange) this.state = 'engage';

    if (this.state === 'engage' && player.alive) {
      const targetYaw = Math.atan2(toPlayer.x, toPlayer.z);
      this.yaw = dampAngle(this.yaw, targetYaw, 3.4, dt);

      // 間合い調整 + 横移動
      this.strafeTimer -= dt;
      if (this.strafeTimer <= 0) {
        this.strafeDir = -this.strafeDir;
        this.strafeTimer = this.rng.range(1.6, 3.4);
      }
      const rangeError = dist - this.preferredRange;
      const advance = clamp(rangeError / 60, -1, 1);
      _v2.set(toPlayer.z * this.strafeDir, 0, -toPlayer.x * this.strafeDir);
      const speed = 26;
      const desiredVx = (toPlayer.x * advance + _v2.x * 0.85) * speed;
      const desiredVz = (toPlayer.z * advance + _v2.z * 0.85) * speed;
      this.velocity.x = damp(this.velocity.x, desiredVx, 3.2, dt);
      this.velocity.z = damp(this.velocity.z, desiredVz, 3.2, dt);

      // 射撃（3 点バースト）
      this.fireTimer -= dt;
      if (this.fireTimer <= 0 && dist < 460) {
        const spec = WEAPON_SPECS.mtRifle;
        this.model.muzzle.getWorldPosition(_muzzle);
        _dir.copy(player.position).sub(_muzzle);
        _dir.y += 2.0; // 少し上を狙って重心へ
        _dir.normalize();
        combat.fireBolt({ origin: _muzzle, direction: _dir, spec, owner: 'enemy' });
        this.burst++;
        if (this.burst >= 3) {
          this.burst = 0;
          this.fireTimer = this.rng.range(1.1, 1.9);
        } else {
          this.fireTimer = spec.fireInterval;
        }
      }

      // 砲身を目標へ向ける
      const pitch = Math.atan2(player.position.y - (this.position.y + 2), Math.max(dist, 1));
      this.model.cannon.rotation.x = damp(this.model.cannon.rotation.x, -clamp(pitch, -0.8, 0.9), 6, dt);
    } else {
      this.velocity.x = damp(this.velocity.x, 0, 4, dt);
      this.velocity.z = damp(this.velocity.z, 0, 4, dt);
    }

    this.velocity.y -= 42 * dt;
    this.position.addScaledVector(this.velocity, dt);
    const hit = this.world.resolveSphere(this.position, this.hitRadius, this.velocity);
    if (hit.grounded) this.velocity.y = Math.max(this.velocity.y, 0);

    // 歩行アニメ
    const horizSpeed = Math.hypot(this.velocity.x, this.velocity.z);
    this.legPhase += dt * clamp(horizSpeed / 9, 0, 2.4) * 4.4;
    for (const leg of this.model.legs) {
      const phase = this.legPhase + (leg.side > 0 ? Math.PI : 0);
      const swing = Math.sin(phase) * clamp01(horizSpeed / 20);
      leg.root.rotation.x = swing * 0.55;
      leg.knee.rotation.x = Math.max(0, -Math.cos(phase)) * 0.75 * clamp01(horizSpeed / 20);
      leg.ankle.rotation.x = -swing * 0.25;
    }
    this.model.hip.position.y = 4.3 + Math.abs(Math.sin(this.legPhase)) * 0.18 * clamp01(horizSpeed / 20);

    this.root.position.copy(this.position);
    this.root.position.y -= this.hitRadius;
    this.root.rotation.y = this.yaw;
  }
}

export class Turret {
  constructor({ materials, position, normal, rng, world }) {
    const built = buildMT({ materials, variant: 'turret', seed: rng.int(0, 99999) });
    built.root.position.copy(position);

    this.model = built;
    this.root = built.root;
    this.yawGroup = built.torso; // 旋回リング
    this.pitchGroup = built.cannon; // 俯仰
    this.eye = built.visor;
    this.muzzleNode = built.muzzle;
    this._eyeBaseScale = built.visor ? built.visor.scale.x : 1;

    this.position = position.clone();
    this.position.y += 2.2;
    this.velocity = new THREE.Vector3();
    this.hitRadius = 3.0;
    this.faction = 'enemy';
    this.alive = true;
    this.hp = 700;
    this.maxHp = 700;
    this.rng = rng;
    this.world = world;
    this.fireTimer = rng.range(0.5, 2.5);
    this.charge = 0;
    this.pendingEvents = [];
  }

  damage(amount, point) {
    if (!this.alive) return;
    this.hp -= amount;
    if (this.hp <= 0) {
      this.alive = false;
      this.root.visible = false;
      this.pendingEvents.push({ type: 'destroyed', position: this.position.clone() });
    } else {
      this.pendingEvents.push({ type: 'hit', position: point ? point.clone() : this.position.clone() });
    }
  }

  update(dt, player, combat) {
    if (!this.alive || !player.alive) return;
    const toPlayer = _v1.copy(player.position).sub(this.position);
    const dist = toPlayer.length();
    if (dist > 700) {
      this.charge = damp(this.charge, 0, 4, dt);
      // マテリアルは全砲台で共有されているので色は触らず、スケールで明滅させる
      if (this.eye) this.eye.scale.setScalar(this._eyeBaseScale * 0.6);
      return;
    }
    toPlayer.multiplyScalar(1 / dist);

    const targetYaw = Math.atan2(toPlayer.x, toPlayer.z);
    this.yawGroup.rotation.y = dampAngle(this.yawGroup.rotation.y, targetYaw, 3.0, dt);
    const pitch = Math.asin(clamp(toPlayer.y, -1, 1));
    this.pitchGroup.rotation.x = damp(this.pitchGroup.rotation.x, -pitch, 3.0, dt);

    this.fireTimer -= dt;
    this.charge = clamp01(1 - this.fireTimer / 0.55);
    if (this.eye) this.eye.scale.setScalar(this._eyeBaseScale * (0.75 + this.charge * 0.7));

    if (this.fireTimer <= 0) {
      const spec = WEAPON_SPECS.turretLaser;
      this.muzzleNode.getWorldPosition(_muzzle);
      _dir.copy(player.position).sub(_muzzle).normalize();
      combat.fireBolt({ origin: _muzzle, direction: _dir, spec, owner: 'enemy' });
      this.fireTimer = spec.fireInterval + this.rng.range(0, 0.5);
    }
  }
}

export class EnemyManager {
  constructor({ scene, materials, world, spawns, seed = 4242 }) {
    this.scene = scene;
    this.rng = makeRng(seed);
    this.enemies = [];

    for (const pos of spawns.enemies) {
      const mt = new MT({ materials, position: pos.clone(), rng: this.rng, world });
      scene.add(mt.root);
      this.enemies.push(mt);
    }
    for (const t of spawns.turrets) {
      const turret = new Turret({
        materials,
        position: t.pos.clone(),
        normal: t.normal,
        rng: this.rng,
        world,
      });
      scene.add(turret.root);
      this.enemies.push(turret);
    }
  }

  get remaining() {
    return this.enemies.filter((e) => e.alive).length;
  }

  get mtRemaining() {
    return this.enemies.filter((e) => e.alive && e instanceof MT).length;
  }

  update(dt, player, combat) {
    for (const e of this.enemies) e.update(dt, player, combat);
  }

  /** 溜まったイベントを取り出して空にする */
  drainEvents(out) {
    for (const e of this.enemies) {
      if (e.pendingEvents.length) {
        for (const ev of e.pendingEvents) out.push(ev);
        e.pendingEvents.length = 0;
      }
    }
    return out;
  }
}
