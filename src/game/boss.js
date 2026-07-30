/**
 * ボス NEXT「RAVENOUS」。
 * プレイヤーと同じ移動モデル（ブースト + QB + OB）で戦う。
 * 第 2 形態でオーバーブースト突撃とブレードを解禁する。
 */

import * as THREE from 'three';
import { clamp, clamp01, damp, dampAngle, makeRng } from '../core/util.js';
import { WEAPON_SPECS } from './weapons.js';

const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _muzzle = new THREE.Vector3();
const _desired = new THREE.Vector3();
const _hitDir = new THREE.Vector3();
const _hitPos = new THREE.Vector3();

export class BossNext {
  constructor({ model, world, position, vfx, engine, seed = 99 }) {
    this.model = model;
    this.root = model.root;
    this.world = world;
    this.vfx = vfx;
    this.engine = engine;
    this.rng = makeRng(seed);

    this.position = position.clone();
    this.velocity = new THREE.Vector3();
    this.yaw = Math.PI;
    this.hitRadius = 5.4;
    this.faction = 'boss';
    this.alive = true;
    this.active = false; // ミッション進行で起動する

    this.maxHp = 26000;
    this.hp = this.maxHp;
    this.phase = 1;

    this.qbCooldown = 0;
    this.qbTimer = 0;
    this.qbPulse = 0;
    this.obRamp = 0;
    this.overBoost = false;
    this.obTimer = 0;

    this.attackTimer = 1.4;
    this.burst = 0;
    this.fireTimer = 0;
    this.missileQueue = 0;
    this.missileTimer = 0;
    this.bladeTimer = 0;
    this.bladeActive = 0;
    this.strafeDir = 1;
    this.strafeTimer = 2;
    this.deathTimer = 0;
    this.hitFlash = 0;

    // --- 被弾リアクション ---
    this.hitStagger = 0; // 0..1。被弾直後に立ち上がり、操舵をよろけさせて減衰する
    // --- フェーズ移行演出 ---
    this.phaseSurge = 0; // フェーズ移行の演出タイマー（停止 → 解放の 2 拍を作る）
    this._phaseSurgeReleased = false;
    // --- 撃破シーケンス（段階的な崩壊 → 大爆発 → 残骸） ---
    this._deathStage = 0;

    this.pendingEvents = [];
    this.state = { boost: false, overBoost: false, thrusterMain: 0, thrusterSide: 0, thrusterVernier: 0, missilesOpen: 0 };
  }

  activate() {
    this.active = true;
    this.pendingEvents.push({ type: 'bossActivated', position: this.position.clone() });
  }

  damage(amount, point) {
    if (!this.alive || !this.active) return;
    this.hp -= amount;
    this.hitFlash = 1;

    // --- 被弾の手応え ---
    // ヒット方向の逆へ押し戻し、操舵を一瞬鈍らせる（のけぞり/よろけ）。
    // point がボス自身の座標と一致する場合（例: デバッグ的に position を渡す呼び出し）は
    // 正規化不能になるため前方向へフォールバックする。
    _hitDir.copy(point || this.position).sub(this.position);
    if (_hitDir.lengthSq() < 1e-4) _hitDir.set(0, 0, 1);
    _hitDir.normalize();
    const kb = clamp(amount * 0.028, 1.2, 34);
    this.velocity.addScaledVector(_hitDir, -kb);
    this.hitStagger = clamp01(this.hitStagger + clamp(amount / 900, 0.12, 0.6));

    // 大きな一撃（ミサイル・ブレード級）は装甲片が弾け飛ぶバーストをその場に追加。
    // 通常ライフルの連射（168 dmg・約 9.5 発/秒）まで毎発これを出すと過剰になるため
    // しきい値で間引く。
    if (this.vfx && amount >= 220) {
      this.vfx.armorBreak(point || this.position, _hitDir, clamp(amount / 420, 0.35, 1.3));
    }
    if (this.engine && amount >= 220) this.engine.addShake(0.3);

    this.pendingEvents.push({ type: 'hit', position: point ? point.clone() : this.position.clone() });
    if (this.phase === 1 && this.hp <= this.maxHp * 0.5) {
      this.phase = 2;
      // フェーズ移行は「止まる → 弾ける → 解き放つ」の 3 拍で見せる。
      // 止まる/解き放つは update() 側（phaseSurge）、弾けるはここで即時に。
      this.phaseSurge = 0.9;
      this._phaseSurgeReleased = false;
      this.hitStagger = 1;
      this.attackTimer = Math.max(this.attackTimer, 1.0);
      this.pendingEvents.push({ type: 'bossPhase2', position: this.position.clone() });
      if (this.vfx) {
        _hitDir.multiplyScalar(-1); // プレイヤー側（≒カメラ側）へ向けて六角波紋を張る
        this.vfx.phaseBurst(this.position, _hitDir, 2.0, 'boss');
        for (let i = 0; i < 4; i++) {
          this.rng.inSphere(_v1, this.hitRadius * 0.9);
          _hitPos.copy(_v1).add(this.position);
          this.vfx.armorBreak(_hitPos, _v1, this.rng.range(0.5, 0.9));
        }
      }
      if (this.engine) this.engine.addShake(1.0);
    }
    if (this.hp <= 0) {
      this.hp = 0;
      this.alive = false;
      this.pendingEvents.push({ type: 'destroyed', position: this.position.clone() });
    }
  }

  _quickBoost(direction) {
    this.velocity.copy(direction).multiplyScalar(178);
    this.velocity.y += this.rng.range(-14, 26);
    this.qbTimer = 0.20;
    this.qbCooldown = this.phase === 2 ? this.rng.range(0.5, 1.0) : this.rng.range(0.9, 1.7);
    this.qbPulse = 1;
    if (this.vfx) this.vfx.quickBoostFlare(this.position, direction, 0xff3560);
    this.pendingEvents.push({ type: 'bossQuickBoost', position: this.position.clone() });
  }

  update(dt, player, combat) {
    if (!this.active) {
      this.root.position.copy(this.position);
      this.root.position.y -= this.hitRadius;
      this.root.rotation.y = this.yaw;
      return;
    }

    if (!this.alive) {
      // 撃破シーケンス（時間軸を持った演出）:
      //   段階 0: 制御を失い錐もみ落下。装甲が連鎖的に弾け飛ぶ（armorBreak 連発）。
      //   段階 1: 着地、または 1.6 秒経過のどちらか早い方で主爆発（explosion）。
      //   段階 2: 残骸。時折くすぶる程度の余燼を残して静止する。
      this.deathTimer += dt;
      this.velocity.y -= 46 * dt;
      this.velocity.multiplyScalar(Math.exp(-0.7 * dt));
      this.position.addScaledVector(this.velocity, dt);
      const contact = this.world.resolveSphere(this.position, this.hitRadius, this.velocity);
      this.root.position.copy(this.position);
      this.root.position.y -= this.hitRadius;

      if (this._deathStage === 0) {
        this.root.rotation.x = damp(this.root.rotation.x, 1.05, 1.6, dt);
        this.root.rotation.z = damp(this.root.rotation.z, 0.9, 1.3, dt);
        // エンジン出力が落ちていく（推進が消えていく画）。
        this.state.boost = false;
        this.state.overBoost = false;
        this.state.thrusterMain = damp(this.state.thrusterMain, 0, 3, dt);
        this.state.thrusterSide = damp(this.state.thrusterSide, 0, 3, dt);
        this.state.thrusterVernier = damp(this.state.thrusterVernier, 0, 3, dt);
        if (this.model.update) this.model.update(dt, this.state);
        if (this.vfx && this.rng() < dt * 9) {
          this.rng.inSphere(_hitDir, this.hitRadius * 1.05);
          _hitPos.copy(_hitDir).add(this.position);
          this.vfx.armorBreak(_hitPos, _hitDir, this.rng.range(0.5, 0.95));
        }
        if (this.deathTimer > 1.0 || contact.grounded) this._deathStage = 1;
      } else if (this._deathStage === 1) {
        this.root.rotation.x = damp(this.root.rotation.x, 1.35, 2.0, dt);
        this.root.rotation.z = damp(this.root.rotation.z, 0.75, 1.6, dt);
        if (this.deathTimer > 1.6 || contact.grounded) {
          if (this.vfx) this.vfx.explosion(this.position, 2.7, 'boss');
          if (this.engine) this.engine.addShake(1.4);
          this._deathStage = 2;
        }
      } else {
        // 残骸：ごく稀に余燼がくすぶる程度に留める。
        if (this.vfx && this.deathTimer < 4.6 && this.rng() < dt * 1.6) {
          this.rng.inSphere(_hitDir, this.hitRadius * 0.8);
          _hitPos.copy(_hitDir).add(this.position);
          this.vfx.armorBreak(_hitPos, _hitDir, this.rng.range(0.3, 0.5));
        }
      }
      return;
    }

    this.hitFlash = damp(this.hitFlash, 0, 6, dt);
    this.hitStagger = damp(this.hitStagger, 0, 3.0, dt);
    this.qbPulse = damp(this.qbPulse, 0, 6, dt);
    this.qbCooldown -= dt;
    if (this.qbTimer > 0) this.qbTimer -= dt;

    // フェーズ移行の 2 拍目・3 拍目: 最初の ~0.35s は完全停止でよろけを見せ、
    // そこから解放されるタイミングで強制的にオーバーブーストへ突入させる
    // （通常の第 2 形態の突撃と同じ経路を使うため見た目・移動とも一貫している）。
    let phaseHalt = false;
    if (this.phaseSurge > 0) {
      this.phaseSurge -= dt;
      phaseHalt = this.phaseSurge > 0.55;
      if (!phaseHalt && !this._phaseSurgeReleased) {
        this._phaseSurgeReleased = true;
        this.overBoost = true;
        this.obTimer = 1.3;
        this.velocity.y += 8;
        this.pendingEvents.push({ type: 'bossObStart', position: this.position.clone() });
      }
    }

    const toPlayer = _v1.copy(player.position).sub(this.position);
    const dist = toPlayer.length();
    toPlayer.multiplyScalar(1 / Math.max(dist, 1e-5));

    const preferred = this.phase === 2 ? 110 : 165;

    // --- 移動 ---
    this.strafeTimer -= dt;
    if (this.strafeTimer <= 0) {
      this.strafeDir = -this.strafeDir;
      this.strafeTimer = this.rng.range(1.2, 2.6);
    }
    _v2.set(toPlayer.z * this.strafeDir, 0, -toPlayer.x * this.strafeDir);
    const advance = clamp((dist - preferred) / 90, -1, 1);
    _desired
      .set(0, 0, 0)
      .addScaledVector(toPlayer, advance)
      .addScaledVector(_v2, 0.9);
    // 相手より少し上を取る
    const heightError = player.position.y + 26 - this.position.y;
    _desired.y = clamp(heightError / 30, -0.8, 1);
    if (_desired.lengthSq() > 1e-4) _desired.normalize();

    if (this.overBoost) {
      this.obTimer -= dt;
      const obDir = _v1;
      this.velocity.addScaledVector(obDir, 150 * dt);
      const speed = this.velocity.length();
      if (speed > 250) this.velocity.multiplyScalar(250 / speed);
      if (this.obTimer <= 0 || dist < 55) {
        this.overBoost = false;
        this.pendingEvents.push({ type: 'bossObEnd', position: this.position.clone() });
      }
    } else if (phaseHalt) {
      // フェーズ移行の停止拍：内部衝撃で急停止し、直後の解放（オーバーブースト）との
      // コントラストでよろけ→突撃の 2 拍を作る。
      this.velocity.multiplyScalar(Math.exp(-6 * dt));
    } else if (this.qbTimer <= 0) {
      const accel = 128;
      // 被弾直後は操舵の追従を鈍らせ、押し戻し（knockback）が一瞬効いて見えるようにする。
      const staggerK = 1 - clamp01(this.hitStagger) * 0.6;
      this.velocity.x = damp(this.velocity.x, _desired.x * 92, 2.4 * staggerK, dt);
      this.velocity.z = damp(this.velocity.z, _desired.z * 92, 2.4 * staggerK, dt);
      this.velocity.y = damp(this.velocity.y, _desired.y * 46, 2.0 * staggerK, dt);
    }
    this.obRamp = damp(this.obRamp, this.overBoost ? 1 : 0, 3.5, dt);

    // 回避 QB：プレイヤーが正面を取っているときほど頻繁に跳ぶ（フェーズ移行の停止拍中は封じる）
    if (!phaseHalt && this.qbCooldown <= 0 && this.qbTimer <= 0) {
      _v2.set(toPlayer.z * this.strafeDir, 0, -toPlayer.x * this.strafeDir).normalize();
      if (this.rng() < 0.5) _v2.addScaledVector(toPlayer, -0.4).normalize();
      this._quickBoost(_v2);
    }

    this.position.addScaledVector(this.velocity, dt);
    // 地面/構造物にめり込まないよう最低高度を確保
    if (this.position.y < 18) {
      this.position.y = damp(this.position.y, 26, 4, dt);
      this.velocity.y = Math.max(this.velocity.y, 0);
    }
    this.world.resolveSphere(this.position, this.hitRadius, this.velocity);

    const targetYaw = Math.atan2(toPlayer.x, toPlayer.z);
    this.yaw = dampAngle(this.yaw, targetYaw, 8, dt);

    // --- 攻撃 ---
    this.attackTimer -= dt;
    if (this.attackTimer <= 0) {
      const roll = this.rng();
      if (this.phase === 2 && roll < 0.22 && dist > 130) {
        this.overBoost = true;
        this.obTimer = 1.6;
        this.attackTimer = 3.4;
        this.pendingEvents.push({ type: 'bossObStart', position: this.position.clone() });
      } else if (roll < 0.5) {
        this.burst = this.phase === 2 ? 14 : 9;
        this.fireTimer = 0;
        this.attackTimer = this.rng.range(2.0, 3.0);
      } else if (roll < 0.82) {
        this.missileQueue = this.phase === 2 ? 10 : 6;
        this.missileTimer = 0;
        this.attackTimer = this.rng.range(2.6, 3.8);
      } else if (dist < 90) {
        this.bladeTimer = 0.32;
        this.attackTimer = 2.4;
        this.velocity.copy(toPlayer).multiplyScalar(165);
        this.pendingEvents.push({ type: 'bossBlade', position: this.position.clone() });
      } else {
        this.attackTimer = 1.0;
      }
    }

    if (this.burst > 0) {
      this.fireTimer -= dt;
      if (this.fireTimer <= 0) {
        const spec = WEAPON_SPECS.bossRifle;
        this.model.muzzles.rifle.getWorldPosition(_muzzle);
        _dir.copy(player.position).sub(_muzzle);
        _dir.addScaledVector(player.velocity, dist / spec.speed); // 偏差射撃
        _dir.normalize();
        combat.fireBolt({ origin: _muzzle, direction: _dir, spec, owner: 'boss' });
        this.fireTimer = spec.fireInterval;
        this.burst--;
      }
    }

    if (this.missileQueue > 0) {
      this.missileTimer -= dt;
      this.state.missilesOpen = 1;
      if (this.missileTimer <= 0) {
        const spec = WEAPON_SPECS.missiles;
        const muzzle = this.missileQueue % 2 === 0 ? this.model.muzzles.missileL : this.model.muzzles.missileR;
        muzzle.getWorldPosition(_muzzle);
        combat.fireMissile({
          origin: _muzzle,
          direction: _v2.set(0, 1, 0),
          target: player,
          spec: { ...spec, damage: 300, splashDamage: 170 },
          owner: 'boss',
          spreadIndex: this.missileQueue,
        });
        this.missileQueue--;
        this.missileTimer = 0.07;
      }
    } else {
      this.state.missilesOpen = damp(this.state.missilesOpen, 0, 6, dt);
    }

    if (this.bladeTimer > 0) {
      this.bladeTimer -= dt;
      this.bladeActive = 1;
      if (dist < 46 && player.alive) {
        player.damage(1250, this.position);
        this.bladeTimer = 0;
        if (this.engine) this.engine.addShake(0.85);
      }
    } else {
      this.bladeActive = damp(this.bladeActive, 0, 8, dt);
    }

    // --- 表示状態 ---
    const speed = this.velocity.length();
    this.state.boost = speed > 40;
    this.state.overBoost = this.overBoost;
    // フェーズ移行中は速度が無くてもノズルを一瞬強く光らせ、停止拍が「無音」にならないようにする。
    const phasePulse = this.phaseSurge > 0 ? clamp01(this.phaseSurge) * 0.5 : 0;
    this.state.thrusterMain = clamp01(0.35 + speed / 180 + this.qbPulse + phasePulse);
    this.state.thrusterSide = clamp01(0.2 + this.qbPulse * 0.9 + phasePulse * 0.6);
    this.state.thrusterVernier = clamp01(0.25 + this.qbPulse * 0.6 + phasePulse * 0.5);

    this.root.position.copy(this.position);
    this.root.position.y -= this.hitRadius;
    // 被弾直後は後方へのけぞらせる（のけぞり/よろけ）。強い一撃ほど深く、hitStagger の減衰と共に戻る。
    const staggerPitch = -clamp01(this.hitStagger) * 0.22;
    const staggerRoll = clamp01(this.hitStagger) * this.strafeDir * 0.10;
    this.root.rotation.set(
      clamp(-speed / 900, -0.2, 0.1) + staggerPitch,
      this.yaw,
      clamp(-this.strafeDir * speed / 700, -0.3, 0.3) + staggerRoll,
      'YXZ'
    );
    if (this.model.setLegPose) this.model.setLegPose(0, true, this.velocity);
    if (this.model.update) this.model.update(dt, this.state);
  }

  get hpRatio() {
    return clamp01(this.hp / this.maxHp);
  }
}
