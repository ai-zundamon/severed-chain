/**
 * 手続き的サウンド（WebAudio）。外部アセットは使わない。
 * ノイズ + フィルタ掃引 + 短いエンベロープで、金属的で乾いた AC 系の音を作る。
 */

const NOISE_SECONDS = 2;

export class AudioEngine {
  constructor() {
    this.ctx = null;
    this.enabled = false;
    this.master = null;
    this.noiseBuffer = null;
    this.listenerPos = { x: 0, y: 0, z: 0 };
    this.listenerYaw = 0;
    this._loops = new Map();
  }

  /** ユーザー操作後に呼ぶ（自動再生制限の回避） */
  init() {
    if (this.ctx) return;
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    this.ctx = new Ctx();

    this.master = this.ctx.createGain();
    this.master.gain.value = 0.42;
    const comp = this.ctx.createDynamicsCompressor();
    comp.threshold.value = -18;
    comp.ratio.value = 8;
    comp.attack.value = 0.004;
    comp.release.value = 0.18;
    this.compressor = comp;
    this.master.connect(comp).connect(this.ctx.destination);

    // tools/audiocheck.js が実際に鳴っているかを機械的に検証するためのフック。
    // ヘッドレス検証専用で、ゲームプレイには影響しない（ミュートも副作用も無い）。
    if (typeof window !== 'undefined') window.__AUDIO__ = this;

    // ホワイトノイズのソースバッファ
    const len = this.ctx.sampleRate * NOISE_SECONDS;
    this.noiseBuffer = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const data = this.noiseBuffer.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;

    this.enabled = true;
  }

  resume() {
    if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume();
  }

  setListener(position, yaw) {
    this.listenerPos.x = position.x;
    this.listenerPos.y = position.y;
    this.listenerPos.z = position.z;
    this.listenerYaw = yaw;
  }

  /** 距離減衰と左右パンを求める */
  _spatial(position, maxDistance = 700) {
    if (!position) return { gain: 1, pan: 0 };
    const dx = position.x - this.listenerPos.x;
    const dy = position.y - this.listenerPos.y;
    const dz = position.z - this.listenerPos.z;
    const dist = Math.hypot(dx, dy, dz);
    const gain = Math.max(0, 1 - dist / maxDistance) ** 1.6;
    const cos = Math.cos(-this.listenerYaw);
    const sin = Math.sin(-this.listenerYaw);
    const rx = dx * cos - dz * sin;
    const pan = Math.max(-1, Math.min(1, rx / Math.max(dist, 1) ));
    return { gain, pan };
  }

  _chain(gainValue, pan) {
    const gain = this.ctx.createGain();
    gain.gain.value = gainValue;
    const panner = this.ctx.createStereoPanner();
    panner.pan.value = pan;
    gain.connect(panner).connect(this.master);
    return gain;
  }

  _noiseSource() {
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;
    src.playbackRate.value = 0.85 + Math.random() * 0.3;
    return src;
  }

  /** 汎用ワンショット：ノイズ + バンドパス掃引 */
  _burst({ position, volume = 1, freqStart, freqEnd, q = 4, duration = 0.2, type = 'bandpass', maxDistance = 700 }) {
    if (!this.enabled) return;
    const { gain: spatialGain, pan } = this._spatial(position, maxDistance);
    if (spatialGain <= 0.001) return;
    const now = this.ctx.currentTime;

    const src = this._noiseSource();
    const filter = this.ctx.createBiquadFilter();
    filter.type = type;
    filter.frequency.setValueAtTime(freqStart, now);
    filter.frequency.exponentialRampToValueAtTime(Math.max(freqEnd, 30), now + duration);
    filter.Q.value = q;

    const out = this._chain(0, pan);
    out.gain.setValueAtTime(0, now);
    out.gain.linearRampToValueAtTime(volume * spatialGain, now + 0.004);
    out.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    src.connect(filter).connect(out);
    src.start(now);
    src.stop(now + duration + 0.05);
  }

  /** サイン/矩形の単音 */
  _tone({ position, volume = 0.3, freq = 440, freqEnd = null, duration = 0.15, type = 'sine', maxDistance = 700 }) {
    if (!this.enabled) return;
    const { gain: spatialGain, pan } = this._spatial(position, maxDistance);
    if (spatialGain <= 0.001) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    if (freqEnd) osc.frequency.exponentialRampToValueAtTime(Math.max(freqEnd, 20), now + duration);
    const out = this._chain(0, pan);
    out.gain.setValueAtTime(0, now);
    out.gain.linearRampToValueAtTime(volume * spatialGain, now + 0.006);
    out.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    osc.connect(out);
    osc.start(now);
    osc.stop(now + duration + 0.05);
  }

  // ---- ゲーム側から呼ぶ音 ----

  rifle(position) {
    this._burst({ position, volume: 0.55, freqStart: 2600, freqEnd: 420, q: 1.4, duration: 0.13 });
    this._tone({ position, volume: 0.22, freq: 180, freqEnd: 60, duration: 0.09, type: 'square' });
  }

  enemyRifle(position) {
    this._burst({ position, volume: 0.3, freqStart: 1700, freqEnd: 300, q: 1.8, duration: 0.16, maxDistance: 520 });
  }

  laser(position) {
    this._tone({ position, volume: 0.3, freq: 1400, freqEnd: 220, duration: 0.28, type: 'sawtooth', maxDistance: 620 });
  }

  quickBoost(position) {
    this._burst({ position, volume: 0.85, freqStart: 380, freqEnd: 2800, q: 0.9, duration: 0.24 });
    this._burst({ position, volume: 0.5, freqStart: 900, freqEnd: 120, q: 2.2, duration: 0.34 });
    this._tone({ position, volume: 0.3, freq: 90, freqEnd: 42, duration: 0.22, type: 'sine' });
  }

  overBoost(position) {
    this._burst({ position, volume: 0.8, freqStart: 200, freqEnd: 1600, q: 0.7, duration: 0.9 });
    this._tone({ position, volume: 0.34, freq: 64, freqEnd: 120, duration: 1.1, type: 'sawtooth' });
  }

  explosion(position, scale = 1) {
    this._burst({ position, volume: 0.9 * scale, freqStart: 900, freqEnd: 42, q: 0.8, duration: 0.85 * scale, maxDistance: 1100 });
    this._tone({ position, volume: 0.45 * scale, freq: 74, freqEnd: 26, duration: 1.1 * scale, type: 'sine', maxDistance: 1100 });
  }

  impactMetal(position) {
    this._burst({ position, volume: 0.28, freqStart: 5200, freqEnd: 1800, q: 8, duration: 0.09, maxDistance: 400 });
  }

  hitTaken(position) {
    this._burst({ position: null, volume: 0.45, freqStart: 1800, freqEnd: 180, q: 3, duration: 0.22 });
    this._tone({ position: null, volume: 0.3, freq: 120, freqEnd: 50, duration: 0.2, type: 'square' });
  }

  missileLaunch(position) {
    this._burst({ position, volume: 0.5, freqStart: 260, freqEnd: 3400, q: 1.1, duration: 0.42 });
  }

  blade(position) {
    this._tone({ position, volume: 0.4, freq: 2200, freqEnd: 380, duration: 0.35, type: 'sawtooth' });
    this._burst({ position, volume: 0.4, freqStart: 5000, freqEnd: 700, q: 3, duration: 0.28 });
  }

  land(position, impact) {
    this._burst({ position, volume: 0.35 + impact * 0.4, freqStart: 480, freqEnd: 60, q: 1.2, duration: 0.3 });
  }

  lock() {
    this._tone({ position: null, volume: 0.13, freq: 1500, duration: 0.05, type: 'square' });
  }

  alarm() {
    this._tone({ position: null, volume: 0.16, freq: 880, duration: 0.1, type: 'square' });
    setTimeout(() => this._tone({ position: null, volume: 0.16, freq: 660, duration: 0.12, type: 'square' }), 120);
  }

  enDepleted() {
    this._tone({ position: null, volume: 0.24, freq: 520, freqEnd: 90, duration: 0.5, type: 'sawtooth' });
  }

  victory() {
    [523, 659, 784, 1046].forEach((f, i) =>
      setTimeout(() => this._tone({ position: null, volume: 0.2, freq: f, duration: 0.5, type: 'triangle' }), i * 150),
    );
  }

  defeat() {
    [392, 330, 262, 196].forEach((f, i) =>
      setTimeout(() => this._tone({ position: null, volume: 0.22, freq: f, duration: 0.7, type: 'triangle' }), i * 220),
    );
  }

  /**
   * 持続音（ブースト炎）。毎フレーム intensity を渡す。
   */
  boostLoop(intensity, overBoost) {
    if (!this.enabled) return;
    let loop = this._loops.get('boost');
    if (!loop) {
      const src = this._noiseSource();
      const filter = this.ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.value = 420;
      filter.Q.value = 0.8;
      const gain = this.ctx.createGain();
      gain.gain.value = 0;
      src.connect(filter).connect(gain).connect(this.master);
      src.start();
      loop = { src, filter, gain };
      this._loops.set('boost', loop);
    }
    const now = this.ctx.currentTime;
    const target = intensity * (overBoost ? 0.34 : 0.16);
    loop.gain.gain.setTargetAtTime(target, now, 0.08);
    loop.filter.frequency.setTargetAtTime(320 + intensity * 900 + (overBoost ? 400 : 0), now, 0.1);
  }

  dispose() {
    for (const loop of this._loops.values()) {
      try {
        loop.src.stop();
      } catch {}
    }
    this._loops.clear();
    if (this.ctx) this.ctx.close();
  }
}
