/**
 * 入力。キーボード + マウス（ポインタロック）+ ゲームパッド。
 *
 * AC 系の肝である「ブーストボタンを叩く = クイックブースト / 押し続ける = 上昇」を
 * タップ判定つきで実装している。
 *
 * ヘッドレス検証用に setOverride() でフレーム単位の入力注入ができる。
 */

const TAP_THRESHOLD = 0.16; // これより短い押下はタップ = クイックブースト

export class Input {
  constructor(domElement) {
    this.dom = domElement;
    this.keys = new Set();
    this.pressedAt = new Map();

    /** 1 フレーム限りのエッジイベント */
    this.edge = { quickBoost: false, overBoost: false, cycleTarget: false, blade: false, missiles: false, pause: false };

    this.mouse = { dx: 0, dy: 0, left: false, right: false, middle: false };
    this.locked = false;
    this.enabled = true;
    this.override = null;
    this.sensitivity = 0.0022;
    this.invertY = false;
    this.gamepadIndex = null;
    this._boostHeldTime = 0;
    this._boostTapArmed = false;

    this._bind();
  }

  _bind() {
    const onKeyDown = (e) => {
      if (!this.enabled) return;
      if (e.repeat) return;
      // ブラウザ既定動作（スクロール等）を潰す
      if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Tab'].includes(e.code)) e.preventDefault();
      this.keys.add(e.code);
      this.pressedAt.set(e.code, performance.now() / 1000);

      if (e.code === 'KeyE') this.edge.overBoost = true;
      if (e.code === 'KeyF') this.edge.cycleTarget = true;
      if (e.code === 'KeyQ') this.edge.missiles = true;
      if (e.code === 'Escape') this.edge.pause = true;
    };
    const onKeyUp = (e) => {
      this.keys.delete(e.code);
      const t0 = this.pressedAt.get(e.code);
      if (e.code === 'Space' && t0 !== undefined) {
        const held = performance.now() / 1000 - t0;
        if (held < TAP_THRESHOLD) this.edge.quickBoost = true; // 短押し = QB
      }
      this.pressedAt.delete(e.code);
    };

    const onMouseDown = (e) => {
      if (!this.enabled) return;
      if (e.button === 0) this.mouse.left = true;
      if (e.button === 2) {
        this.mouse.right = true;
        this.edge.blade = true;
      }
      if (e.button === 1) {
        this.mouse.middle = true;
        this.edge.missiles = true;
      }
    };
    const onMouseUp = (e) => {
      if (e.button === 0) this.mouse.left = false;
      if (e.button === 2) this.mouse.right = false;
      if (e.button === 1) this.mouse.middle = false;
    };
    const onMouseMove = (e) => {
      if (!this.locked || !this.enabled) return;
      this.mouse.dx += e.movementX || 0;
      this.mouse.dy += e.movementY || 0;
    };

    window.addEventListener('keydown', onKeyDown, { passive: false });
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('mouseup', onMouseUp);
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('blur', () => {
      this.keys.clear();
      this.mouse.left = this.mouse.right = this.mouse.middle = false;
    });

    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === this.dom;
    });
    window.addEventListener('gamepadconnected', (e) => {
      this.gamepadIndex = e.gamepad.index;
    });
    window.addEventListener('gamepaddisconnected', () => {
      this.gamepadIndex = null;
    });
  }

  requestPointerLock() {
    if (this.dom.requestPointerLock) this.dom.requestPointerLock();
  }

  /** ヘッドレス検証用。null で解除。 */
  setOverride(state) {
    this.override = state;
  }

  /**
   * フレーム状態を組み立てる。呼び出し側は毎フレーム 1 回だけ呼ぶこと
   * （エッジイベントがここでクリアされるため）。
   */
  sample(dt) {
    if (this.override) {
      const o = this.override;
      const state = {
        moveX: o.moveX || 0,
        moveZ: o.moveZ || 0,
        lookX: o.lookX || 0,
        lookY: o.lookY || 0,
        boost: !!o.boost,
        ascend: !!o.ascend,
        descend: !!o.descend,
        fireRifle: !!o.fireRifle,
        blade: !!o.blade,
        quickBoost: !!o.quickBoost,
        overBoost: !!o.overBoost,
        missiles: !!o.missiles,
        cycleTarget: !!o.cycleTarget,
        pause: false,
      };
      // エッジ入力は 1 フレームで消費する
      o.quickBoost = o.overBoost = o.missiles = o.cycleTarget = o.blade = false;
      return state;
    }

    const k = this.keys;
    let moveX = (k.has('KeyD') || k.has('ArrowRight') ? 1 : 0) - (k.has('KeyA') || k.has('ArrowLeft') ? 1 : 0);
    let moveZ = (k.has('KeyW') || k.has('ArrowUp') ? 1 : 0) - (k.has('KeyS') || k.has('ArrowDown') ? 1 : 0);

    let lookX = this.mouse.dx * this.sensitivity;
    let lookY = this.mouse.dy * this.sensitivity * (this.invertY ? -1 : 1);
    this.mouse.dx = 0;
    this.mouse.dy = 0;

    let boost = k.has('ShiftLeft') || k.has('ShiftRight');
    let ascend = false;
    let descend = k.has('ControlLeft') || k.has('ControlRight') || k.has('KeyC');
    let fireRifle = this.mouse.left;
    let blade = this.edge.blade;
    let quickBoost = this.edge.quickBoost;
    let overBoost = this.edge.overBoost;
    let missiles = this.edge.missiles;
    let cycleTarget = this.edge.cycleTarget;

    // Space: 長押しで上昇。タップは keyup 側で QB として拾う。
    if (k.has('Space')) {
      const t0 = this.pressedAt.get('Space');
      const held = t0 === undefined ? 0 : performance.now() / 1000 - t0;
      if (held >= TAP_THRESHOLD) ascend = true;
    }

    // ゲームパッド（Xbox 配列を想定）
    const pad = this.gamepadIndex !== null ? navigator.getGamepads?.()[this.gamepadIndex] : null;
    if (pad) {
      const dead = (v) => (Math.abs(v) < 0.15 ? 0 : v);
      moveX += dead(pad.axes[0] || 0);
      moveZ += -dead(pad.axes[1] || 0);
      lookX += dead(pad.axes[2] || 0) * 0.045;
      lookY += dead(pad.axes[3] || 0) * 0.045 * (this.invertY ? -1 : 1);
      fireRifle = fireRifle || (pad.buttons[7]?.value || 0) > 0.4;
      blade = blade || !!pad.buttons[6]?.pressed;
      boost = boost || !!pad.buttons[0]?.pressed;
      if (pad.buttons[1]?.pressed) quickBoost = true;
      ascend = ascend || !!pad.buttons[3]?.pressed;
      descend = descend || !!pad.buttons[2]?.pressed;
      missiles = missiles || !!pad.buttons[5]?.pressed;
      cycleTarget = cycleTarget || !!pad.buttons[9]?.pressed;
    }

    const len = Math.hypot(moveX, moveZ);
    if (len > 1) {
      moveX /= len;
      moveZ /= len;
    }

    const pause = this.edge.pause;
    this.edge.quickBoost = false;
    this.edge.overBoost = false;
    this.edge.cycleTarget = false;
    this.edge.blade = false;
    this.edge.missiles = false;
    this.edge.pause = false;

    return { moveX, moveZ, lookX, lookY, boost, ascend, descend, fireRifle, blade, quickBoost, overBoost, missiles, cycleTarget, pause };
  }
}
