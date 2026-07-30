/**
 * 追従カメラ。
 * AC 系のカメラは「機体の後方を漂いながら、ロック対象を画面に収め続ける」もの。
 * 速度が乗るほど引いて FOV が広がり、QB の瞬間だけ一拍遅れて食いつく。
 */

import * as THREE from 'three';
import { clamp, clamp01, damp, dampAngle, easeOutExpo, wrapAngle } from '../core/util.js';

const PITCH_MIN = -0.62;
const PITCH_MAX = 1.05;

export class ChaseCamera {
  constructor(camera, world) {
    this.camera = camera;
    this.world = world;

    this.yaw = 0;
    this.pitch = 0.05;

    // AC のカメラは機体の肩の高さ近くに寄る。見下ろすとジオラマに見えてしまう。
    this.baseDistance = 19;
    this.baseHeight = 6.0;
    this.baseFov = 62;

    this.position = new THREE.Vector3();
    this.lookAt = new THREE.Vector3();
    this._desiredPos = new THREE.Vector3();
    this._desiredLook = new THREE.Vector3();
    this._offset = new THREE.Vector3();
    this._tmp = new THREE.Vector3();
    this._rayHit = {};

    this.fov = this.baseFov;
    this.shakeTrauma = 0;
    this._initialised = false;
  }

  /**
   * @param mech       PlayerMech
   * @param cmd        入力サンプル
   * @param lockTarget ロック対象 or null
   */
  update(dt, mech, cmd, lockTarget) {
    // --- 視点入力 ---
    this.yaw = wrapAngle(this.yaw - cmd.lookX);
    this.pitch = clamp(this.pitch + cmd.lookY, PITCH_MIN, PITCH_MAX);

    // ロック中はカメラを対象方向へ緩やかに引き寄せる（完全自動にはしない）
    if (lockTarget) {
      const dx = lockTarget.position.x - mech.position.x;
      const dz = lockTarget.position.z - mech.position.z;
      const dy = lockTarget.position.y - mech.position.y;
      const horiz = Math.hypot(dx, dz);
      const desiredYaw = Math.atan2(dx, dz);
      const desiredPitch = clamp(-Math.atan2(dy, horiz) + 0.10, PITCH_MIN, PITCH_MAX);
      const assist = clamp01(1 - Math.abs(cmd.lookX) * 40) * 3.2;
      this.yaw = dampAngle(this.yaw, desiredYaw, assist, dt);
      this.pitch = damp(this.pitch, desiredPitch, assist * 0.55, dt);
    }

    const speedRatio = mech.state.speedRatio;
    const qb = easeOutExpo(mech.qbPulse);

    // --- 距離・高さ・FOV ---
    const distance = this.baseDistance + speedRatio * 11 + mech.obRamp * 10 + qb * 4.5;
    const height = this.baseHeight + speedRatio * 1.6 - this.pitch * 5;

    const targetFov = this.baseFov + speedRatio * 9 + qb * 13 + mech.obRamp * 17;
    this.fov = damp(this.fov, targetFov, qb > 0.2 ? 20 : 6.5, dt);

    // --- 目標位置 ---
    const cosP = Math.cos(this.pitch);
    this._offset.set(
      -Math.sin(this.yaw) * cosP * distance,
      Math.sin(this.pitch) * distance + height,
      -Math.cos(this.yaw) * cosP * distance,
    );
    this._desiredPos.copy(mech.position).add(this._offset);

    // 進行方向へ僅かに先回り（速度感）
    this._desiredPos.addScaledVector(mech.velocity, 0.055 * (1 - qb * 0.6));

    if (!this._initialised) {
      this.position.copy(this._desiredPos);
      this._initialised = true;
    }

    // QB の瞬間はカメラを置いていき、その後で追いつかせる
    const followLambda = mech.qbPulse > 0.05 ? 5.4 : 9.0 + speedRatio * 3;
    this.position.x = damp(this.position.x, this._desiredPos.x, followLambda, dt);
    this.position.y = damp(this.position.y, this._desiredPos.y, followLambda * 1.15, dt);
    this.position.z = damp(this.position.z, this._desiredPos.z, followLambda, dt);

    // --- 注視点：機体の少し上、ロック中は対象へ寄せる ---
    this._desiredLook.copy(mech.position);
    this._desiredLook.y += 6.8; // 機体の胸の高さを見る＝わずかに見上げる構図になる
    this._desiredLook.addScaledVector(mech.velocity, 0.10);
    if (lockTarget) {
      this._tmp.copy(lockTarget.position).sub(this._desiredLook);
      const dist = this._tmp.length();
      // 近距離ほど強く対象へ寄せる（遠距離で画面が回りすぎないように）
      const bias = clamp01(1 - dist / 420) * 0.32;
      this._desiredLook.addScaledVector(this._tmp, bias);
    }
    this.lookAt.x = damp(this.lookAt.x, this._desiredLook.x, 11, dt);
    this.lookAt.y = damp(this.lookAt.y, this._desiredLook.y, 11, dt);
    this.lookAt.z = damp(this.lookAt.z, this._desiredLook.z, 11, dt);

    // --- 障害物からカメラを守る ---
    this._tmp.copy(this.position).sub(this.lookAt);
    const camDist = this._tmp.length();
    if (camDist > 0.01) {
      this._tmp.multiplyScalar(1 / camDist);
      const hit = this.world.raycast(this.lookAt, this._tmp, camDist + 2.2, this._rayHit);
      if (hit.hit && hit.distance < camDist) {
        this.position.copy(this.lookAt).addScaledVector(this._tmp, Math.max(hit.distance - 2.2, 3.5));
      }
    }
    // 地面へのめり込み防止
    if (this.position.y < 2.6) this.position.y = 2.6;

    this.camera.position.copy(this.position);
    this.camera.lookAt(this.lookAt);

    if (Math.abs(this.camera.fov - this.fov) > 0.01) {
      this.camera.fov = this.fov;
      this.camera.updateProjectionMatrix();
    }
  }

  /** カメラ空間の水平角。移動入力の基準に使う。 */
  get moveYaw() {
    return this.yaw;
  }
}
