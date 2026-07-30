/**
 * プレイヤーの装備制御。
 *   右腕: 射撃武器  左腕: レーザーブレード  肩: 垂直発射ミサイル
 * ブレードはトリガと同時に機体を対象へ突進させる（AC のブレードブースト）。
 *
 * 【アセンブルとの関係】(ASSEMBLE_SPEC 6.3)
 * 武器種別の並び（右腕=射撃 / 左腕=ブレード / 肩=ミサイル）は**全構成で不変**。
 * そのためここに種別分岐は存在しない。アセンブルが変えるのはスペックの中身だけで、
 * `specs` として注入される。未指定なら従来どおり WEAPON_SPECS をそのまま使う。
 */

import * as THREE from 'three';
import { clamp01, damp, predictIntercept } from '../core/util.js';
import { WEAPON_SPECS } from './weapons.js';

const _muzzlePos = new THREE.Vector3();
const _aimDir = new THREE.Vector3();
const _aimPoint = new THREE.Vector3();
const _toTarget = new THREE.Vector3();
const _forward = new THREE.Vector3();
const _tmp = new THREE.Vector3();
const _zero = new THREE.Vector3();

export class PlayerLoadout {
  constructor({ mech, model, combat, vfx, engine, specs, recoilScale = 1 }) {
    this.mech = mech;
    this.model = model;
    this.combat = combat;
    this.vfx = vfx;
    this.engine = engine;

    /** { rifle, blade, missiles }。アセンブルが無ければ既定スペック。 */
    this.specs = {
      rifle: (specs && specs.rifle) || WEAPON_SPECS.rifle,
      blade: (specs && specs.blade) || WEAPON_SPECS.blade,
      missiles: (specs && specs.missiles) || WEAPON_SPECS.missiles,
    };
    /** 腕部パーツ由来の反動倍率（軽腕ほど大きい） */
    this.recoilScale = recoilScale;

    this.rifleTimer = 0;
    this.rifleAmmo = this.specs.rifle.magazine;
    this.rifleReload = 0;
    this.recoil = 0;

    this.missileAmmo = this.specs.missiles.ammo;
    this.missileCooldown = 0;
    this.missileQueue = 0;
    this.missileTimer = 0;
    this.missilesOpen = 0;

    this.bladeCooldown = 0;
    this.bladePhase = 0; // 0=待機 1=振り上げ 2=斬撃
    this.bladeTimer = 0;
    this.bladeHitSet = new Set();

    this.events = [];
  }

  emit(type, data) {
    this.events.push({ type, data });
  }

  /** 銃口のワールド位置と、ロック対象への射線を求める */
  _aim(muzzle, target, projectileSpeed) {
    muzzle.getWorldPosition(_muzzlePos);
    if (target && target.alive) {
      predictIntercept(_muzzlePos, target.position, target.velocity || _zero, projectileSpeed, _aimPoint);
      _aimDir.copy(_aimPoint).sub(_muzzlePos).normalize();
    } else {
      // 非ロック時は機体前方やや上向き
      _aimDir.set(Math.sin(this.mech.yaw), 0, Math.cos(this.mech.yaw));
    }
    return _aimDir;
  }

  update(dt, cmd, target, entities) {
    const mech = this.mech;
    if (!mech.alive) return;

    this.rifleTimer -= dt;
    this.missileCooldown -= dt;
    this.bladeCooldown -= dt;
    this.recoil = damp(this.recoil, 0, 9, dt);

    // ---- ライフル ----
    if (this.rifleReload > 0) {
      this.rifleReload -= dt;
      if (this.rifleReload <= 0) {
        this.rifleAmmo = this.specs.rifle.magazine;
        this.emit('reloaded', {});
      }
    } else if (cmd.fireRifle && this.rifleTimer <= 0 && this.bladePhase === 0) {
      const spec = this.specs.rifle;
      if (this.rifleAmmo > 0) {
        const dir = this._aim(this.model.muzzles.rifle, target, spec.speed);
        this.combat.fireBolt({ origin: _muzzlePos, direction: dir, spec, owner: 'player' });
        this.rifleTimer = spec.fireInterval;
        this.rifleAmmo--;
        this.recoil = Math.min(this.recoil + spec.recoil * this.recoilScale, 1.4);
        if (this.engine) this.engine.addShake(0.045);
        this.emit('rifleShot', { position: _muzzlePos.clone() });
        if (this.rifleAmmo === 0) this.rifleReload = spec.reload;
      }
    }

    // ---- ミサイル ----
    const mspec = this.specs.missiles;
    if (cmd.missiles && this.missileCooldown <= 0 && this.missileQueue === 0 && this.missileAmmo > 0 && target) {
      this.missileQueue = Math.min(mspec.salvo, this.missileAmmo);
      this.missileTimer = 0;
      this.missileCooldown = mspec.cooldown;
      this.emit('missileLaunch', {});
    }
    this.missilesOpen = damp(this.missilesOpen, this.missileQueue > 0 || this.missileCooldown > mspec.cooldown - 0.6 ? 1 : 0, 8, dt);
    if (this.missileQueue > 0) {
      this.missileTimer -= dt;
      if (this.missileTimer <= 0) {
        const idx = mspec.salvo - this.missileQueue;
        const muzzle = idx % 2 === 0 ? this.model.muzzles.missileL : this.model.muzzles.missileR;
        muzzle.getWorldPosition(_muzzlePos);
        _tmp.set(0, 1, 0);
        this.combat.fireMissile({
          origin: _muzzlePos,
          direction: _tmp,
          target,
          spec: mspec,
          owner: 'player',
          spreadIndex: idx,
        });
        this.missileQueue--;
        this.missileAmmo--;
        this.missileTimer = mspec.fireInterval;
      }
    }

    // ---- ブレード ----
    const bspec = this.specs.blade;
    if (cmd.blade && this.bladePhase === 0 && this.bladeCooldown <= 0) {
      this.bladePhase = 1;
      this.bladeTimer = bspec.windup;
      this.bladeHitSet.clear();
      this.bladeCooldown = bspec.cooldown;
      this.emit('bladeWindup', {});

      // 対象へ突進（ブレードブースト）
      if (target && target.alive) {
        _toTarget.copy(target.position).sub(mech.position);
        const dist = _toTarget.length();
        if (dist < 260) {
          _toTarget.multiplyScalar(1 / dist);
          mech.velocity.copy(_toTarget).multiplyScalar(bspec.lungeSpeed);
          mech.qbPulse = Math.max(mech.qbPulse, 0.75);
        }
      } else {
        _forward.set(Math.sin(mech.yaw), 0, Math.cos(mech.yaw));
        mech.velocity.addScaledVector(_forward, bspec.lungeSpeed * 0.6);
      }
    }

    if (this.bladePhase > 0) {
      this.bladeTimer -= dt;
      if (this.bladePhase === 1 && this.bladeTimer <= 0) {
        this.bladePhase = 2;
        this.bladeTimer = bspec.active;
        this.emit('bladeSwing', {});
        if (this.engine) this.engine.addShake(0.22);
      } else if (this.bladePhase === 2) {
        this._bladeSweep(bspec, entities);
        if (this.bladeTimer <= 0) this.bladePhase = 0;
      }
    }

    if (this.vfx && this.bladePhase === 2) {
      const progress = 1 - clamp01(this.bladeTimer / bspec.active);
      this.model.muzzles.blade.updateWorldMatrix(true, false);
      this.vfx.bladeArc(this.model.muzzles.blade.matrixWorld, progress);
    }

    this.model.missilesOpen = this.missilesOpen;
  }

  _bladeSweep(bspec, entities) {
    const mech = this.mech;
    _forward.set(Math.sin(mech.yaw), 0, Math.cos(mech.yaw));
    for (const e of entities) {
      if (!e.alive || e.faction === 'player' || this.bladeHitSet.has(e)) continue;
      _toTarget.copy(e.position).sub(mech.position);
      const dist = _toTarget.length();
      if (dist > bspec.range + e.hitRadius) continue;
      _toTarget.multiplyScalar(1 / Math.max(dist, 1e-5));
      if (_toTarget.dot(_forward) < Math.cos(bspec.arc * 0.5)) continue;

      this.bladeHitSet.add(e);
      e.damage(bspec.damage, e.position.clone(), 'player');
      if (this.vfx) this.vfx.impact(e.position, _toTarget.clone().negate(), 2.4, 'metal');
      if (this.engine) this.engine.addShake(0.5);
      this.emit('bladeHit', { entity: e });
    }
  }

  /**
   * HUD が読む形。**キーの構成は全アセンブルで不変**にしてある
   * （hud.js を変更しないための約束。ASSEMBLE_SPEC 6.3）。
   */
  get status() {
    return {
      rifleAmmo: this.rifleAmmo,
      rifleMagazine: this.specs.rifle.magazine,
      reloading: this.rifleReload > 0,
      reloadProgress: 1 - clamp01(this.rifleReload / this.specs.rifle.reload),
      missileAmmo: this.missileAmmo,
      missileReady: this.missileCooldown <= 0,
      missileCooldown: clamp01(1 - this.missileCooldown / this.specs.missiles.cooldown),
      bladeReady: this.bladeCooldown <= 0,
    };
  }
}
