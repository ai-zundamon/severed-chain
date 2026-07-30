/**
 * プレイヤー機（NEXT）の挙動。
 *
 * このゲームの手触りはほぼ全てここで決まる。設計の要点:
 *  - クイックブースト(QB)は「加速」ではなく速度の瞬間的な上書き。発生 0 フレーム。
 *  - QB 直後の 0.20 秒は空気抵抗をほぼ切る（伸びる）。その後は強い抗力で
 *    通常ブースト上限まで一気に落ちる。この緩急が AC の機動そのもの。
 *  - EN は攻撃的に使うと枯渇し、枯渇するとしばらく何も出来ない（オーバーヒート）。
 */

import * as THREE from 'three';
import { clamp, clamp01, damp, dampAngle, easeOutExpo, wrapAngle } from '../core/util.js';

export const MECH_TUNING = {
  // 速度
  walkSpeed: 18,
  walkAccel: 90,
  boostMax: 95,
  boostAccel: 168,
  obMax: 265,
  obAccel: 92,
  qbSpeed: 185,
  qbActive: 0.20, // 低抗力ウィンドウ
  qbHang: 0.12, // 重力を弱める時間
  qbCooldown: 0.26,
  qbVerticalBias: 0.34,

  // 縦方向
  gravity: 42,
  vertThrust: 118,
  vertMax: 74,
  descendThrust: 62,

  // 抗力
  groundFriction: 7.5,
  airDrag: 0.55,
  qbRecoveryDrag: 5.2,
  brakeDrag: 3.4,

  // エネルギー
  enMax: 8000,
  enRegen: 1560,
  enRegenOverheat: 2400,
  boostDrain: 235,
  obDrain: 920,
  vertDrain: 310,
  qbCost: 640,
  obIgnitionCost: 900,
  overheatTime: 0.95,

  // 機体
  apMax: 12000,
  radius: 4.6,
  turnLambda: 9.5,
  turnLambdaLocked: 14,
};

// --- 撃破シーケンス用のスクラッチ（毎フレーム確保しない） ---
const _deathHitDir = new THREE.Vector3();
const _deathOffset = new THREE.Vector3();
const _deathPos = new THREE.Vector3();
const _deathDir = new THREE.Vector3();

export class PlayerMech {
  constructor({ model, world, tuning = MECH_TUNING }) {
    this.T = tuning;
    this.model = model;
    this.root = model.root;
    this.world = world;

    this.position = new THREE.Vector3(0, 12, 0);
    this.velocity = new THREE.Vector3();
    this.yaw = 0;
    this.pitch = 0;

    this.en = this.T.enMax;
    this.ap = this.T.apMax;
    this.alive = true;

    this.grounded = false;
    this.wasGrounded = false;
    this.boosting = false;
    this.overBoost = false;
    this.overheated = false;
    this.overheatTimer = 0;

    this.qbTimer = 0;
    this.qbCooldown = 0;
    this.qbDir = new THREE.Vector3(0, 0, 1);
    this.qbPulse = 0; // 0..1、カメラ/VFX 用の減衰する衝撃値
    this.obRamp = 0;
    this.legPhase = 0;
    this.airTime = 0;

    // --- 撃破シーケンス（自機視点の崩壊演出。damage() で ap<=0 になった瞬間に開始） ---
    this._deathStage = 0; // 0: 制御を失い錐もみ落下 / 1: 大破・残骸
    this._deathTimer = 0;
    this._deathSpin = new THREE.Vector3(); // 錐もみの角速度 (pitch, yaw, roll) [rad/s]
    this._deadPitch = 0;
    this._deadYaw = 0;
    this._deadRoll = 0;
    this._restPitch = 1.15; // 大破後に収束する「倒れ伏す」姿勢
    this._restRoll = 0;
    this._deathSparkTimer = 0;

    this.events = [];
    this._desired = new THREE.Vector3();
    this._forward = new THREE.Vector3(0, 0, 1);
    this._right = new THREE.Vector3(1, 0, 0);
    this._prevVelocity = new THREE.Vector3();

    /** 外部（HUD / VFX / モデル）が読む状態 */
    this.state = {
      speed: 0,
      speedRatio: 0,
      boost: false,
      overBoost: false,
      grounded: false,
      enRatio: 1,
      apRatio: 1,
      overheated: false,
      qbPulse: 0,
      thrusterMain: 0,
      thrusterSide: 0,
      thrusterVernier: 0,
      missilesOpen: false,
    };
  }

  get speed() {
    return this.velocity.length();
  }

  emit(type, data) {
    this.events.push({ type, data });
  }

  damage(amount, sourcePosition) {
    if (!this.alive) return;
    this.ap = Math.max(0, this.ap - amount);
    this.emit('damaged', { amount, sourcePosition });
    if (this.ap <= 0) {
      this.alive = false;
      this._beginDeathSequence(sourcePosition);
      // main.js の handleMechEvents() が既に 'destroyed' で
      // vfx.explosion(mech.position, 2.4, 0xffc070) + shake + 爆発音を鳴らす
      // （ここが撃破の第一撃＝「被弾直後の反応」を担う）。
      this.emit('destroyed', {});
    }
  }

  /**
   * 撃破の瞬間。被弾方向の逆へ弾かれ、錐もみの角速度を与えて崩壊シーケンスへ入る。
   * 実際の崩壊の進行は update() 側の _updateDeathSequence() が dt ごとに進める。
   */
  _beginDeathSequence(sourcePosition) {
    _deathHitDir.copy(sourcePosition || this.position).sub(this.position);
    if (_deathHitDir.lengthSq() < 1e-4) _deathHitDir.set(0, 0, 1);
    _deathHitDir.normalize();

    // 被弾方向の逆へ弾かれ、わずかに浮く（崩れ落ちるのではなく「吹き飛ばされる」入り）
    this.velocity.addScaledVector(_deathHitDir, -(14 + Math.random() * 10));
    this.velocity.y += 6 + Math.random() * 8;

    // 制御を失った錐もみの初期角速度。毎回向きを変え、機械的な反復に見せない。
    const s1 = Math.random() < 0.5 ? 1 : -1;
    const s2 = Math.random() < 0.5 ? 1 : -1;
    this._deathSpin.set(
      (2.6 + Math.random() * 2.2) * s1,
      (Math.random() - 0.5) * 2.0,
      (3.0 + Math.random() * 2.6) * s2,
    );

    // 直前の姿勢から連続的に錐もみへ移行する（ポップさせない）
    this._deadPitch = this._pitchLean || 0;
    this._deadYaw = this.yaw;
    this._deadRoll = this._bank || 0;
    this._restPitch = 1.05 + Math.random() * 0.35;
    this._restRoll = (Math.random() - 0.5) * 0.6;

    this._deathStage = 0;
    this._deathTimer = 0;
    this._deathSparkTimer = 0.05;

    this.state.boost = false;
    this.state.overBoost = false;
    this.state.missilesOpen = false;
  }

  /**
   * 撃破演出専用: 外部の VFX インスタンスへの参照を得る。
   *
   * `vfx` は main.js が `mech` より後に生成するためコンストラクタ注入できない。
   * 生成直後に `mech.vfx = vfx` で明示的に注入している（CP20）。
   * 未注入でも null を返すだけで例外にならないため、プレビューやヘッドレスでも安全。
   */
  _extVfx() {
    return this.vfx || null;
  }

  /**
   * @param dt        秒
   * @param cmd       Input.sample() の結果
   * @param camYaw    カメラの水平角（移動入力の基準）
   * @param lockTarget ロック対象（あれば機体はそちらを向く）
   */
  update(dt, cmd, camYaw, lockTarget) {
    const T = this.T;
    this._prevVelocity.copy(this.velocity);

    if (!this.alive) {
      this._updateDeathSequence(dt);
      return;
    }

    // --- 入力をカメラ基準のワールド方向へ ---
    this._forward.set(Math.sin(camYaw), 0, Math.cos(camYaw));
    // 画面右のワールド方向。THREE の lookAt は right = cross(up, eye - target) で
    // 基底を作るので、前方 (sin,0,cos) に対する画面右は (-cos, 0, sin) になる。
    // ここが (cos, 0, -sin)（＝真裏）だったため、A で右・D で左に動いていた。
    this._right.set(-Math.cos(camYaw), 0, Math.sin(camYaw));
    this._desired
      .set(0, 0, 0)
      .addScaledVector(this._forward, cmd.moveZ)
      .addScaledVector(this._right, cmd.moveX);
    const hasInput = this._desired.lengthSq() > 1e-4;
    if (hasInput) this._desired.normalize();

    // --- オーバーヒート処理 ---
    if (this.overheated) {
      this.overheatTimer -= dt;
      this.en = Math.min(T.enMax, this.en + T.enRegenOverheat * dt);
      if (this.overheatTimer <= 0 && this.en > T.enMax * 0.35) {
        this.overheated = false;
        this.emit('enRecovered', {});
      }
    }

    const canThrust = !this.overheated;

    // --- クイックブースト ---
    this.qbCooldown = Math.max(0, this.qbCooldown - dt);
    if (cmd.quickBoost && canThrust && this.qbCooldown <= 0 && this.en >= T.qbCost) {
      this._triggerQuickBoost(hasInput, cmd);
    }
    if (this.qbTimer > 0) this.qbTimer = Math.max(0, this.qbTimer - dt);
    this.qbPulse = damp(this.qbPulse, 0, 6.5, dt);

    // --- オーバーブースト ---
    if (cmd.overBoost && canThrust && !this.overBoost && this.en > T.obIgnitionCost) {
      this.overBoost = true;
      this.en -= T.obIgnitionCost;
      this.emit('overBoostStart', {});
    }
    if (this.overBoost) {
      if (!canThrust || this.en <= 0) {
        this.overBoost = false;
        this.emit('overBoostEnd', {});
      } else if (cmd.overBoost) {
        // 再入力でキャンセル
        this.overBoost = false;
        this.emit('overBoostEnd', {});
      }
    }
    this.obRamp = damp(this.obRamp, this.overBoost ? 1 : 0, this.overBoost ? 2.6 : 4.5, dt);

    // --- ブースト（水平推進） ---
    this.boosting = (cmd.boost || this.overBoost) && canThrust && this.en > 0;

    const inQb = this.qbTimer > 0;
    const maxSpeed = this.overBoost ? T.obMax : this.boosting ? T.boostMax : T.walkSpeed;
    const accel = this.overBoost ? T.obAccel : this.boosting ? T.boostAccel : T.walkAccel;

    if (this.overBoost) {
      // OB は常に正面方向へ突進する（横入力は僅かな軌道修正のみ）
      const obDir = hasInput ? this._desired : this._forward;
      this.velocity.x += obDir.x * accel * dt;
      this.velocity.z += obDir.z * accel * dt;
      const horiz = Math.hypot(this.velocity.x, this.velocity.z);
      if (horiz > T.obMax) {
        const s = T.obMax / horiz;
        this.velocity.x *= s;
        this.velocity.z *= s;
      }
    } else if (hasInput) {
      const targetVx = this._desired.x * maxSpeed;
      const targetVz = this._desired.z * maxSpeed;
      // QB ウィンドウ中は入力による減速を効かせない（伸びを殺さない）
      const control = inQb ? 0.18 : 1;
      this.velocity.x += (targetVx - this.velocity.x) * clamp01(accel / maxSpeed * dt) * control;
      this.velocity.z += (targetVz - this.velocity.z) * clamp01(accel / maxSpeed * dt) * control;
    }

    // --- 抗力 ---
    const horizSpeed = Math.hypot(this.velocity.x, this.velocity.z);
    let drag = 0;
    if (inQb) {
      drag = 0.15; // ほぼ無抵抗
    } else if (horizSpeed > maxSpeed) {
      drag = T.qbRecoveryDrag; // 超過分を素早く削る
    } else if (!hasInput) {
      drag = this.grounded ? T.groundFriction : T.brakeDrag;
    } else {
      drag = T.airDrag;
    }
    const dragFactor = Math.exp(-drag * dt);
    this.velocity.x *= dragFactor;
    this.velocity.z *= dragFactor;

    // --- 垂直方向 ---
    let verticalDrain = 0;
    const gravityScale = this.qbTimer > T.qbActive - T.qbHang ? 0.15 : 1;
    if (cmd.ascend && canThrust && this.en > 0) {
      this.velocity.y += T.vertThrust * dt;
      this.velocity.y = Math.min(this.velocity.y, T.vertMax);
      verticalDrain = T.vertDrain;
      this.grounded = false;
    } else if (cmd.descend && !this.grounded) {
      this.velocity.y -= T.descendThrust * dt;
    }
    this.velocity.y -= T.gravity * gravityScale * dt;
    this.velocity.y = Math.max(this.velocity.y, -140);

    // --- EN 収支 ---
    let drain = verticalDrain;
    if (this.overBoost) drain += T.obDrain;
    else if (this.boosting && (hasInput || !this.grounded)) drain += T.boostDrain;

    if (drain > 0) {
      this.en -= drain * dt;
      if (this.en <= 0) {
        this.en = 0;
        this.overheated = true;
        this.overheatTimer = T.overheatTime;
        this.overBoost = false;
        this.boosting = false;
        this.emit('enDepleted', {});
      }
    } else if (!this.overheated) {
      this.en = Math.min(T.enMax, this.en + T.enRegen * dt);
    }

    // --- 積分 + 衝突 ---
    this.position.addScaledVector(this.velocity, dt);
    const hit = this.world.resolveSphere(this.position, T.radius, this.velocity);
    this.wasGrounded = this.grounded;
    this.grounded = hit.grounded && this.velocity.y <= 0.5;

    if (this.grounded) {
      this.airTime = 0;
      if (!this.wasGrounded) {
        const impact = Math.abs(this._prevVelocity.y);
        if (impact > 22) this.emit('land', { impact: clamp01(impact / 90) });
      }
    } else {
      this.airTime += dt;
    }

    // --- 機体の向き ---
    let targetYaw;
    if (lockTarget) {
      const dx = lockTarget.position.x - this.position.x;
      const dz = lockTarget.position.z - this.position.z;
      targetYaw = Math.atan2(dx, dz); // ロック時は常に敵を正面に置く（AC 流の旋回戦）
    } else if (horizSpeed > 4) {
      targetYaw = Math.atan2(this.velocity.x, this.velocity.z);
    } else {
      targetYaw = camYaw;
    }
    this.yaw = dampAngle(this.yaw, targetYaw, lockTarget ? T.turnLambdaLocked : T.turnLambda, dt);

    // 進行方向に対するバンク角（見た目のキレ）
    const lateral = this.velocity.x * Math.cos(this.yaw) - this.velocity.z * Math.sin(this.yaw);
    this._bank = damp(this._bank || 0, clamp(-lateral / 160, -0.30, 0.30), 6, dt);
    this._pitchLean = damp(
      this._pitchLean || 0,
      clamp(-horizSpeed / 900 - this.obRamp * 0.10, -0.22, 0.05),
      5,
      dt,
    );

    this._syncTransform(dt);
    this._updateState(cmd, horizSpeed, hasInput);
  }

  _triggerQuickBoost(hasInput, cmd) {
    const T = this.T;
    const dir = this.qbDir;
    if (hasInput) dir.copy(this._desired);
    else dir.set(Math.sin(this.yaw), 0, Math.cos(this.yaw));

    // 水平速度を上書き。積み上げではないので常に一定のキレになる。
    this.velocity.x = dir.x * T.qbSpeed;
    this.velocity.z = dir.z * T.qbSpeed;

    // 上昇入力中なら少し浮く。接地時は地面に擦らないよう僅かに持ち上げる。
    if (cmd.ascend) this.velocity.y = Math.max(this.velocity.y, T.qbSpeed * T.qbVerticalBias);
    else if (this.grounded) this.velocity.y = Math.max(this.velocity.y, 9);
    else if (cmd.descend) this.velocity.y = Math.min(this.velocity.y, -T.qbSpeed * 0.25);

    this.en -= T.qbCost;
    this.qbTimer = T.qbActive;
    this.qbCooldown = T.qbCooldown;
    this.qbPulse = 1;
    this.grounded = false;
    this.emit('quickBoost', { direction: dir.clone(), position: this.position.clone() });
  }

  /**
   * 撃破シーケンス（2 段階のステートマシン。プレイヤー視点＝チェイスカメラが常に
   * 機体を大写しで追い続けることを前提に設計している。boss.js の !alive 分岐と
   * 対になるが、「外から見る崩壊」ではなく「自分が壊れる」感触を優先し、
   * 反応をより唐突・暴力的にしている）。
   *
   *   段階 0（〜1.0s or 接地 0.22s 後）: 制御を失った錐もみ落下。
   *     推進は 0.4 秒だけ暴走的にフリッカーしたのち完全に沈黙する（ボスの
   *     ような緩やかなフェードではなく、主機能停止を唐突に見せる）。
   *     断続的に装甲片が弾け飛ぶ（armorBreak、CP18 由来）。
   *   段階 1（以降）: 地面へ叩きつけられ、速度を急減衰しながら倒れ伏す姿勢へ
   *     収束する。着弾の瞬間は 'land' と 'destroyed' を再度 emit し、
   *     main.js の既存配線（landingImpact / 2 発目の explosion + シェイク +
   *     爆発音）をそのまま再利用して「墜落して爆発する」一撃を作る
   *     （mech.js は main.js を編集できないため、新規のイベント種別は
   *     一切追加せず、既存のイベントハンドラだけを再利用する設計）。
   *     以後は稀に燻る程度の残り火のみ。
   */
  _updateDeathSequence(dt) {
    const T = this.T;
    this._deathTimer += dt;
    const s = this.state;

    // QB/OB の残り値を減衰させないと、死亡直後の値がカメラの引き/FOV や
    // 残像に固着したまま残ってしまう。
    this.qbPulse = damp(this.qbPulse, 0, 5, dt);
    this.obRamp = damp(this.obRamp, 0, 3, dt);
    s.qbPulse = this.qbPulse;
    s.obRamp = this.obRamp;

    this._deadPitch += this._deathSpin.x * dt;
    this._deadYaw += this._deathSpin.y * dt;
    this._deadRoll += this._deathSpin.z * dt;

    let contact = null;
    if (this._deathStage === 0) {
      // --- 推進が暴走的にフリッカーしてから完全に沈黙する（0.4 秒以内） ---
      if (this._deathTimer < 0.4) {
        const k = 1 - this._deathTimer / 0.4;
        const live = Math.random() < 0.62;
        s.thrusterMain = live ? k * (1.0 + Math.random() * 0.3) : 0;
        s.thrusterSide = live ? k * 0.7 : 0;
        s.thrusterVernier = Math.random() < 0.5 ? k * 0.6 : 0;
      } else {
        s.thrusterMain = 0;
        s.thrusterSide = 0;
        s.thrusterVernier = 0;
      }

      // --- 制御を失った装甲から断続的に火花/破片が弾け飛ぶ ---
      this._deathSparkTimer -= dt;
      if (this._deathSparkTimer <= 0) {
        this._deathSparkTimer = 0.07 + Math.random() * 0.11;
        const vfx = this._extVfx();
        if (vfx) {
          _deathOffset.set((Math.random() - 0.5) * 3.6, Math.random() * 4.2 - 0.5, (Math.random() - 0.5) * 3.6);
          _deathPos.copy(this.position).add(_deathOffset);
          _deathDir.copy(this.velocity);
          if (_deathDir.lengthSq() < 1) _deathDir.set(0, 1, 0);
          else _deathDir.normalize();
          vfx.armorBreak(_deathPos, _deathDir, 0.45 + Math.random() * 0.55);
        }
      }

      // --- 落下（抗力は緩め。錐もみが伸びやかに見える程度に留める） ---
      this.velocity.y -= T.gravity * dt;
      this.velocity.multiplyScalar(Math.exp(-0.3 * dt));
      this.position.addScaledVector(this.velocity, dt);
      contact = this.world.resolveSphere(this.position, T.radius, this.velocity);
      this.grounded = contact.grounded;

      const settledOnGround = contact.grounded && this._deathTimer > 0.22;
      if (this._deathTimer > 1.0 || settledOnGround) {
        this._deathStage = 1;
        // 着弾/墜落の一撃。新規イベント種別は追加せず、main.js が既に処理している
        // 'land'（土煙 + シェイク + 着地音）と 'destroyed'（二発目の爆発 + シェイク +
        // 爆発音）をそのまま再利用する。
        this.emit('land', { impact: 1.0 });
        this.emit('destroyed', {});
      }
    } else {
      // --- 大破・残骸：速度を急減衰し、倒れ伏す姿勢へ収束。以後は稀に燻る程度 ---
      this.velocity.multiplyScalar(Math.exp(-4.2 * dt));
      this.velocity.y -= T.gravity * 0.25 * dt;
      this.position.addScaledVector(this.velocity, dt);
      contact = this.world.resolveSphere(this.position, T.radius, this.velocity);
      this.grounded = contact.grounded;

      this._deathSpin.x = damp(this._deathSpin.x, 0, 3, dt);
      this._deathSpin.y = damp(this._deathSpin.y, 0, 3, dt);
      this._deathSpin.z = damp(this._deathSpin.z, 0, 3, dt);
      this._deadPitch = damp(this._deadPitch, this._restPitch, 2.4, dt);
      this._deadRoll = damp(this._deadRoll, this._restRoll, 2.4, dt);

      s.thrusterMain = 0;
      s.thrusterSide = 0;
      s.thrusterVernier = 0;

      // 残り火（低頻度。3 秒を過ぎたら完全に静める＝結果オーバーレイの頃には静止）
      if (this._deathTimer < 3.0) {
        this._deathSparkTimer -= dt;
        if (this._deathSparkTimer <= 0) {
          this._deathSparkTimer = 0.4 + Math.random() * 0.6;
          const vfx = this._extVfx();
          if (vfx) {
            _deathOffset.set((Math.random() - 0.5) * 3.2, Math.random() * 3.0, (Math.random() - 0.5) * 3.2);
            _deathPos.copy(this.position).add(_deathOffset);
            _deathDir.set(0, 1, 0);
            vfx.armorBreak(_deathPos, _deathDir, 0.25 + Math.random() * 0.25);
          }
        }
      }
    }

    const horizSpeed = Math.hypot(this.velocity.x, this.velocity.z);
    s.speed = this.speed;
    s.speedRatio = clamp01(horizSpeed / T.obMax);
    s.grounded = this.grounded;
    s.enRatio = this.en / T.enMax;
    s.apRatio = 0;
    s.overheated = false;

    this.root.position.copy(this.position);
    this.root.position.y -= T.radius;
    this.root.rotation.set(this._deadPitch, this._deadYaw, this._deadRoll, 'YXZ');
    if (this.model.update) this.model.update(dt, s);
  }

  _syncTransform(dt) {
    this.root.position.copy(this.position);
    this.root.position.y -= this.T.radius; // 原点は接地中心なので球半径ぶん下げる
    this.root.rotation.set(this._pitchLean || 0, this.yaw, this._bank || 0, 'YXZ');

    if (this.model.setLegPose) {
      const horizSpeed = Math.hypot(this.velocity.x, this.velocity.z);
      this.legPhase += dt * clamp(horizSpeed / this.T.walkSpeed, 0, 1.6) * 5.2;
      this.model.setLegPose(this.legPhase, !this.grounded, this.velocity);
    }
  }

  _updateState(cmd, horizSpeed, hasInput) {
    const T = this.T;
    const s = this.state;
    s.speed = this.speed;
    s.speedRatio = clamp01(horizSpeed / T.obMax);
    s.boost = this.boosting;
    s.overBoost = this.overBoost;
    s.grounded = this.grounded;
    s.enRatio = this.en / T.enMax;
    s.apRatio = this.ap / T.apMax;
    s.overheated = this.overheated;
    s.qbPulse = this.qbPulse;

    // 各ノズルの出力（VFX 側が読む）
    const qbBurst = easeOutExpo(this.qbPulse) * 1.4;
    s.thrusterMain = clamp01(
      (this.overBoost ? 1 : this.boosting ? 0.62 : this.grounded ? 0.06 : 0.22) + qbBurst,
    );
    s.thrusterSide = clamp01((hasInput && this.boosting ? 0.45 : 0.05) + qbBurst * 0.9);
    s.thrusterVernier = clamp01((cmd.ascend ? 0.85 : this.grounded ? 0.02 : 0.18) + qbBurst * 0.5);
    s.obRamp = this.obRamp;
  }
}
