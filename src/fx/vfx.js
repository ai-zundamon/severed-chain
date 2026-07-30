/**
 * VFX ---- AC4/fA 風エフェクト一式。
 *
 * 方針
 *  - すべて手続き生成（外部アセット無し）。テクスチャは CanvasTexture のアトラス 1 枚のみ。
 *  - HDR リニア空間で描く。発光色は 1.0 を大きく超える値を入れて Engine 側のブルームに焼かせる。
 *  - 描画は「大きなインスタンス化メッシュ数個」に集約する。
 *      粒子（加算）          : 1 draw
 *      粒子（煙・アルファ）  : 1 draw
 *      フレア（板ポリ図形）  : 1 draw
 *      推進炎（コーン）      : 1 draw ＋ ノズル発光 1 draw
 *      火球 / リボンは数個のプール
 *  - 毎フレームのアロケーション禁止。スポーン引数はモジュール内のスクラッチを使い回す。
 *
 * 座標規約: 1 unit = 1 m / Y-up / 前方 +Z。
 */

import * as THREE from 'three';
import { clamp, clamp01, lerp, easeOutCubic, easeOutExpo, makeRng, TAU } from '../core/util.js';

// ---------------------------------------------------------------------------
// 定数・パレット
// ---------------------------------------------------------------------------

/** 粒子の総予算。加算 + 煙 で 6000。 */
export const PARTICLE_BUDGET = 6000;
const FIRE_CAPACITY = 3600; // 加算ブレンド（炎・火花・閃光）
const SMOKE_CAPACITY = PARTICLE_BUDGET - FIRE_CAPACITY; // アルファブレンド（煙・粉塵・破片）

const FLARE_CAPACITY = 224; // リング / 六角波紋 / 星形閃光など
const PLUME_CAPACITY = 40; // 同時に吹ける推進ノズル数
const FIREBALL_CAPACITY = 7;
const TRAIL_CAPACITY = 24;
const AFTERIMAGE_CAPACITY = 3; // 自機 + 敵ボスなど、同時に残像を引く主体はごく少数
const BLADE_CAPACITY = 5;

/**
 * ゲームプレイ尺度の基準。エフェクトの大きさは全部これに対する比率で決める。
 * カメラは 27〜40 m 後方、敵との交戦距離は 100〜400 m。
 */
const MECH_H = 11.5; // NEXT の全高 [m]
/** QB 閃光を機体原点（接地中心）からブースタパック高へ持ち上げる量 [m]。 */
const QB_RISE = MECH_H * 0.48;

/**
 * 画面空間の最小サイズ確保に使う仮定ビューポート高さ [px]。
 * VFX は実際のキャンバス解像度を知らない（Engine 側の管轄）ため、代表値で近似する。
 * 300 m 先の細いトレーサが 1 px 未満に潰れて消える問題（レビュー指摘 #4）への対応。
 */
const ASSUMED_VIEWPORT_H = 900;

/**
 * FlareSystem の距離フェード（下記 update() 参照）の基準値。
 * FLARE_MIN_PX_REF は「これくらいの明るさ（色最大チャンネル×alpha）の個体なら
 * FLARE_MIN_PX_BASE [px] を下回ったところからフェードを始める」という基準点。
 * 着弾リング（金属, 約 9）を基準に据え、銃口フラッシュの星形（約 45）はその
 * sqrt(45/9)=2.24 倍のしきい値（約 49px）から早めに絞られる。
 */
const FLARE_MIN_PX_BASE = 34.0;
const FLARE_MIN_PX_REF = 9.0;

const ATLAS_TILES = 4; // 4x4
const TILE = {
  GLOW: 0, // 柔らかい球状グロー（炎・閃光・トレーサ芯）
  SMOKE_A: 1, // 煙塊 A
  SPARK: 2, // 硬い芯を持つ火花
  DEBRIS: 3, // 不定形の破片シルエット
  SMOKE_B: 4, // 煙塊 B
  EMBER: 5, // 芯＋十字スパイクの燃え殻
  WISP: 6, // 細長い塵
  SOFT: 7, // 超ソフトな球（遠景の靄）
};

const FLARE = {
  GLOW: 0, // ビルボード：中心が焼けたグロー
  RING: 1, // 板ポリ：薄い衝撃波リング（向き指定）
  HEX: 2, // 板ポリ：シールドの六角波紋
  SPIKES: 3, // ビルボード：マズルフラッシュの星形
  SHELL: 4, // ビルボード：球状衝撃波（縁が明るい）
  DISC: 5, // 板ポリ：着弾の熱デカール
};

const PALETTE_DEFS = {
  player: { core: 0xffffff, mid: 0x9fe8ff, outer: 0x2e8cff, spark: 0xcaf3ff },
  enemy: { core: 0xffefd2, mid: 0xff7a2a, outer: 0xff3506, spark: 0xffc266 },
  boss: { core: 0xffe2ee, mid: 0xff3560, outer: 0xa8083a, spark: 0xff8fb0 },
  fire: { core: 0xfff6dc, mid: 0xffa22a, outer: 0xff3a08, spark: 0xffcc70 },
  ice: { core: 0xffffff, mid: 0xa8f0ff, outer: 0x1f6cff, spark: 0xd8faff },
};

const UNIT_Z = new THREE.Vector3(0, 0, 1);
const _v0 = new THREE.Vector3();
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _q0 = new THREE.Quaternion();
const _m0 = new THREE.Matrix4();
const _col = new THREE.Color();

const rng = makeRng(0x5eed1234);

/** 単位球面上のランダム方向を out に。 */
function randomDir(out) {
  const z = rng() * 2 - 1;
  const a = rng() * TAU;
  const r = Math.sqrt(Math.max(0, 1 - z * z));
  return out.set(Math.cos(a) * r, Math.sin(a) * r, z);
}

const _c1 = new THREE.Vector3();
const _c2 = new THREE.Vector3();
const _c3 = new THREE.Vector3();

/** forward を軸とした円錐内のランダム方向（spread はラジアン）。out は他のスクラッチと重ねてよい。 */
function coneDir(out, fx, fy, fz, spread) {
  _c1.set(fx, fy, fz).normalize();
  const upx = Math.abs(_c1.y) > 0.94 ? 1 : 0;
  _c2.set(upx, upx ? 0 : 1, 0).cross(_c1).normalize();
  _c3.copy(_c1).cross(_c2).normalize();
  const a = rng() * TAU;
  const r = Math.tan(spread) * Math.sqrt(rng());
  return out
    .copy(_c1)
    .addScaledVector(_c2, Math.cos(a) * r)
    .addScaledVector(_c3, Math.sin(a) * r)
    .normalize();
}

// ---------------------------------------------------------------------------
// 手続き生成テクスチャ（アトラス 1 枚）
// ---------------------------------------------------------------------------

function makeAtlas(size = 1024) {
  const cell = size / ATLAS_TILES;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, size, size);

  // タイル t の左上（canvas 座標）。uv 原点が下なので行を反転させる。
  const org = (t) => {
    const col = t % ATLAS_TILES;
    const row = Math.floor(t / ATLAS_TILES);
    return [col * cell, (ATLAS_TILES - 1 - row) * cell];
  };

  const radial = (cx, cy, r, stops) => {
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
    for (const [p, c] of stops) g.addColorStop(p, c);
    return g;
  };

  // --- GLOW : 中心が完全に飽和した柔らかい球 ---------------------------------
  {
    const [x, y] = org(TILE.GLOW);
    const c = cell * 0.5;
    ctx.save();
    ctx.translate(x, y);
    ctx.fillStyle = radial(c, c, c * 0.98, [
      [0.0, 'rgba(255,255,255,1)'],
      [0.12, 'rgba(255,255,255,0.95)'],
      [0.3, 'rgba(255,255,255,0.55)'],
      [0.58, 'rgba(255,255,255,0.17)'],
      [0.82, 'rgba(255,255,255,0.04)'],
      [1.0, 'rgba(255,255,255,0)'],
    ]);
    ctx.fillRect(0, 0, cell, cell);
    ctx.restore();
  }

  // --- SOFT : もっと広がりのある靄 -------------------------------------------
  {
    const [x, y] = org(TILE.SOFT);
    const c = cell * 0.5;
    ctx.save();
    ctx.translate(x, y);
    ctx.fillStyle = radial(c, c, c * 0.99, [
      [0.0, 'rgba(255,255,255,0.62)'],
      [0.35, 'rgba(255,255,255,0.30)'],
      [0.7, 'rgba(255,255,255,0.08)'],
      [1.0, 'rgba(255,255,255,0)'],
    ]);
    ctx.fillRect(0, 0, cell, cell);
    ctx.restore();
  }

  // --- SPARK : 針のように鋭い芯 ---------------------------------------------
  {
    const [x, y] = org(TILE.SPARK);
    const c = cell * 0.5;
    ctx.save();
    ctx.translate(x, y);
    ctx.fillStyle = radial(c, c, c, [
      [0.0, 'rgba(255,255,255,1)'],
      [0.06, 'rgba(255,255,255,1)'],
      [0.16, 'rgba(255,255,255,0.62)'],
      [0.4, 'rgba(255,255,255,0.14)'],
      [0.75, 'rgba(255,255,255,0.02)'],
      [1.0, 'rgba(255,255,255,0)'],
    ]);
    ctx.fillRect(0, 0, cell, cell);
    ctx.restore();
  }

  // --- EMBER : 芯 + 微かな四方スパイク ---------------------------------------
  {
    const [x, y] = org(TILE.EMBER);
    const c = cell * 0.5;
    ctx.save();
    ctx.translate(x, y);
    ctx.fillStyle = radial(c, c, c * 0.5, [
      [0.0, 'rgba(255,255,255,1)'],
      [0.25, 'rgba(255,255,255,0.6)'],
      [1.0, 'rgba(255,255,255,0)'],
    ]);
    ctx.fillRect(0, 0, cell, cell);
    ctx.globalCompositeOperation = 'lighter';
    for (let k = 0; k < 4; k++) {
      ctx.save();
      ctx.translate(c, c);
      ctx.rotate((k * Math.PI) / 2 + Math.PI / 4);
      const g = ctx.createLinearGradient(0, 0, c * 0.95, 0);
      g.addColorStop(0, 'rgba(255,255,255,0.75)');
      g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.moveTo(0, -cell * 0.028);
      ctx.lineTo(c * 0.95, 0);
      ctx.lineTo(0, cell * 0.028);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
    ctx.restore();
  }

  // --- SMOKE_A / SMOKE_B : ブロブを積んだ塊を放射状マスクで抜く ---------------
  const smokeTile = (tileId, seed, blobs, roughness) => {
    const [x, y] = org(tileId);
    const c = cell * 0.5;
    const r = makeRng(seed);
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, cell, cell);
    ctx.clip();
    ctx.translate(x, y);
    ctx.globalCompositeOperation = 'source-over';
    for (let i = 0; i < blobs; i++) {
      const ang = r() * TAU;
      const dist = Math.pow(r(), 0.55) * c * roughness;
      const bx = c + Math.cos(ang) * dist;
      const by = c + Math.sin(ang) * dist;
      const br = c * (0.14 + r() * 0.34);
      ctx.fillStyle = radial(bx, by, br, [
        [0.0, `rgba(255,255,255,${0.20 + r() * 0.22})`],
        [0.55, 'rgba(255,255,255,0.09)'],
        [1.0, 'rgba(255,255,255,0)'],
      ]);
      ctx.beginPath();
      ctx.arc(bx, by, br, 0, TAU);
      ctx.fill();
    }
    // 全体を丸くマスクして縁を消す
    ctx.globalCompositeOperation = 'destination-in';
    ctx.fillStyle = radial(c, c, c, [
      [0.0, 'rgba(255,255,255,1)'],
      [0.5, 'rgba(255,255,255,0.95)'],
      [0.78, 'rgba(255,255,255,0.45)'],
      [1.0, 'rgba(255,255,255,0)'],
    ]);
    ctx.fillRect(0, 0, cell, cell);
    ctx.restore();
  };
  smokeTile(TILE.SMOKE_A, 0x1234, 34, 0.52);
  smokeTile(TILE.SMOKE_B, 0x99aa, 26, 0.60);

  // --- WISP : 細長い塵 -------------------------------------------------------
  {
    const [x, y] = org(TILE.WISP);
    const c = cell * 0.5;
    ctx.save();
    ctx.translate(x, y);
    ctx.translate(c, c);
    ctx.scale(0.45, 1.0);
    ctx.fillStyle = radial(0, 0, c * 0.95, [
      [0.0, 'rgba(255,255,255,0.55)'],
      [0.4, 'rgba(255,255,255,0.24)'],
      [1.0, 'rgba(255,255,255,0)'],
    ]);
    ctx.beginPath();
    ctx.arc(0, 0, c * 0.95, 0, TAU);
    ctx.fill();
    ctx.restore();
  }

  // --- DEBRIS : ごつごつした不透明シルエット ---------------------------------
  {
    const [x, y] = org(TILE.DEBRIS);
    const c = cell * 0.5;
    const r = makeRng(0x77c0);
    ctx.save();
    ctx.translate(x + c, y + c);
    ctx.beginPath();
    const n = 7;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * TAU;
      const rr = c * (0.42 + r() * 0.34);
      const px = Math.cos(a) * rr;
      const py = Math.sin(a) * rr;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    const g = ctx.createLinearGradient(-c, -c, c, c);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.55, 'rgba(190,190,190,0.98)');
    g.addColorStop(1, 'rgba(120,120,120,0.92)');
    ctx.fillStyle = g;
    ctx.fill();
    ctx.restore();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.NoColorSpace; // マスク用途なので linear のまま
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

// ---------------------------------------------------------------------------
// 共有 GLSL
// ---------------------------------------------------------------------------

const GLSL_NOISE = /* glsl */ `
  float vfxHash(vec3 p) {
    p = fract(p * 0.3183099 + vec3(0.71, 0.113, 0.419));
    p *= 17.0;
    return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
  }
  float vfxNoise(vec3 x) {
    vec3 i = floor(x);
    vec3 f = fract(x);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(mix(vfxHash(i + vec3(0,0,0)), vfxHash(i + vec3(1,0,0)), f.x),
          mix(vfxHash(i + vec3(0,1,0)), vfxHash(i + vec3(1,1,0)), f.x), f.y),
      mix(mix(vfxHash(i + vec3(0,0,1)), vfxHash(i + vec3(1,0,1)), f.x),
          mix(vfxHash(i + vec3(0,1,1)), vfxHash(i + vec3(1,1,1)), f.x), f.y), f.z);
  }
  float vfxFbm(vec3 p) {
    float a = 0.5, s = 0.0;
    for (int i = 0; i < 4; i++) { s += a * vfxNoise(p); p *= 2.03; a *= 0.5; }
    return s;
  }
`;

const GLSL_QUAT = /* glsl */ `
  vec3 qrot(vec4 q, vec3 v) {
    return v + 2.0 * cross(q.xyz, cross(q.xyz, v) + q.w * v);
  }
`;

// ---------------------------------------------------------------------------
// 粒子システム（インスタンス板ポリ / カメラ正対 or 速度整列）
// ---------------------------------------------------------------------------

/** spawn 用スクラッチ。毎回 resetSpawn() で初期化して使い回す。 */
const SP = {
  x: 0, y: 0, z: 0,
  vx: 0, vy: 0, vz: 0,
  life: 1,
  size0: 1, size1: 1, aspect: 1, stretch: 0,
  r0: 1, g0: 1, b0: 1,
  r1: 1, g1: 1, b1: 1,
  cPow: 1,
  alpha: 1, fadePow: 1.5, fadeIn: 0.04, sizePow: 0.5,
  drag: 0, grav: 0, turb: 0,
  rot: 0, rotV: 0,
  tile: TILE.GLOW,
  aligned: 0, bounce: 0, bounceY: 0,
  minPx: 0,
};

function resetSpawn() {
  const s = SP;
  s.x = s.y = s.z = 0;
  s.vx = s.vy = s.vz = 0;
  s.life = 1;
  s.size0 = s.size1 = 1;
  s.aspect = 1;
  s.stretch = 0;
  s.r0 = s.g0 = s.b0 = 1;
  s.r1 = s.g1 = s.b1 = 1;
  s.cPow = 1;
  s.alpha = 1;
  s.fadePow = 1.5;
  s.fadeIn = 0.04;
  s.sizePow = 0.5;
  s.drag = 0;
  s.grav = 0;
  s.turb = 0;
  s.rot = rng() * TAU;
  s.rotV = 0;
  s.tile = TILE.GLOW;
  s.aligned = 0;
  s.bounce = 0;
  s.bounceY = 0;
  s.minPx = 0;
  return s;
}

/** _swap で移し替えるスカラー配列名（毎フレーム確保しないよう定数化）。 */
const PARTICLE_SCALAR_KEYS = [
  'px', 'py', 'pz', 'vx', 'vy', 'vz', 'age', 'life', 'size0', 'size1', 'aspect', 'stretch',
  'cPow', 'alpha', 'fadePow', 'fadeIn', 'sizePow', 'drag', 'grav', 'turb', 'rot', 'rotV',
  'tile', 'bounceY', 'seed', 'minPx',
];
const FLARE_SCALAR_KEYS = [
  'type', 'size0', 'size1', 'sizeEase', 'age', 'life', 'alpha', 'fadePow', 'fadeIn',
  'spin', 'spinV', 'seed',
];

function setC0(s, c, m) { s.r0 = c.r * m; s.g0 = c.g * m; s.b0 = c.b * m; return s; }
function setC1(s, c, m) { s.r1 = c.r * m; s.g1 = c.g * m; s.b1 = c.b * m; return s; }

class ParticleSystem {
  constructor(capacity, atlas, additive) {
    this.capacity = capacity;
    this.count = 0;
    this.additive = additive;

    const n = capacity;
    const f = (k = 1) => new Float32Array(n * k);
    this.px = f(); this.py = f(); this.pz = f();
    this.vx = f(); this.vy = f(); this.vz = f();
    this.age = f(); this.life = f();
    this.size0 = f(); this.size1 = f(); this.aspect = f(); this.stretch = f();
    this.c0 = f(3); this.c1 = f(3); this.cPow = f();
    this.alpha = f(); this.fadePow = f(); this.fadeIn = f(); this.sizePow = f();
    this.drag = f(); this.grav = f(); this.turb = f();
    this.rot = f(); this.rotV = f();
    this.tile = f(); this.bounceY = f();
    this.seed = f();
    this.minPx = f(); // 画面空間の最小半径 [px]。0 = クランプ無効（tracer など一部だけ使う）
    this.flags = new Uint8Array(n); // 1 = 速度整列, 2 = 跳ね返り

    // --- インスタンス属性 ---
    this.iPos = new THREE.InstancedBufferAttribute(f(3), 3);
    this.iQuad = new THREE.InstancedBufferAttribute(f(4), 4); // w, h, rot, tile
    this.iColor = new THREE.InstancedBufferAttribute(f(4), 4);
    this.iAxis = new THREE.InstancedBufferAttribute(f(3), 3);
    for (const a of [this.iPos, this.iQuad, this.iColor, this.iAxis]) a.setUsage(THREE.DynamicDrawUsage);

    const geo = new THREE.InstancedBufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([
      -0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0,
    ]), 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), 2));
    geo.setIndex([0, 1, 2, 0, 2, 3]);
    geo.setAttribute('iPos', this.iPos);
    geo.setAttribute('iQuad', this.iQuad);
    geo.setAttribute('iColor', this.iColor);
    geo.setAttribute('iAxis', this.iAxis);
    geo.instanceCount = 0;
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
    this.geometry = geo;

    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uAtlas: { value: atlas },
        uTiles: { value: ATLAS_TILES },
        uFogColor: { value: new THREE.Color(0x0a0e13) },
        uFogDensity: { value: 0.0 },
      },
      defines: additive ? {} : { ALPHA_MODE: 1 },
      vertexShader: /* glsl */ `
        attribute vec3 iPos;
        attribute vec4 iQuad;
        attribute vec4 iColor;
        attribute vec3 iAxis;
        uniform float uFogDensity;
        varying vec2 vUv;
        varying vec4 vColor;
        varying float vTile;
        varying float vFog;
        void main() {
          vec3 pv = (viewMatrix * vec4(iPos, 1.0)).xyz;
          vec3 right, up;
          if (dot(iAxis, iAxis) > 1e-8) {
            up = normalize((viewMatrix * vec4(iAxis, 0.0)).xyz);
            vec3 r = cross(up, vec3(0.0, 0.0, 1.0));
            float rl = length(r);
            right = rl > 1e-4 ? r / rl : vec3(1.0, 0.0, 0.0);
          } else {
            float c = cos(iQuad.z), s = sin(iQuad.z);
            right = vec3(c, s, 0.0);
            up = vec3(-s, c, 0.0);
          }
          vec3 offs = right * (position.x * iQuad.x) + up * (position.y * iQuad.y);
          vUv = uv;
          vColor = iColor;
          vTile = iQuad.w;
          float d = length(pv);
          vFog = exp(-uFogDensity * uFogDensity * d * d);
          gl_Position = projectionMatrix * vec4(pv + offs, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        precision highp float;
        uniform sampler2D uAtlas;
        uniform float uTiles;
        uniform vec3 uFogColor;
        varying vec2 vUv;
        varying vec4 vColor;
        varying float vTile;
        varying float vFog;
        void main() {
          float col = mod(vTile, uTiles);
          float row = floor(vTile / uTiles);
          vec2 uvv = (vUv * 0.96 + 0.02 + vec2(col, row)) / uTiles;
          vec4 tex = texture2D(uAtlas, uvv);
          #ifdef ALPHA_MODE
            float a = tex.a * vColor.a;
            if (a < 0.003) discard;
            vec3 c = mix(uFogColor, vColor.rgb * tex.rgb, vFog);
            gl_FragColor = vec4(c, a);
          #else
            float a = tex.a * vColor.a * vFog;
            if (a < 0.002) discard;
            gl_FragColor = vec4(vColor.rgb * tex.rgb, a);
          #endif
        }
      `,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      side: THREE.DoubleSide,
      toneMapped: false,
    });

    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = additive ? 20 : 10;
    this.mesh.matrixAutoUpdate = false;
  }

  get load() { return this.count / this.capacity; }

  /** 空きスロット数を考慮した実スポーン数。 */
  budget(want) {
    return Math.max(0, Math.min(want, this.capacity - this.count));
  }

  spawn(o) {
    if (this.count >= this.capacity) return false;
    const i = this.count++;
    this.px[i] = o.x; this.py[i] = o.y; this.pz[i] = o.z;
    this.vx[i] = o.vx; this.vy[i] = o.vy; this.vz[i] = o.vz;
    this.age[i] = 0; this.life[i] = Math.max(0.016, o.life);
    this.size0[i] = o.size0; this.size1[i] = o.size1;
    this.aspect[i] = o.aspect; this.stretch[i] = o.stretch;
    const k = i * 3;
    this.c0[k] = o.r0; this.c0[k + 1] = o.g0; this.c0[k + 2] = o.b0;
    this.c1[k] = o.r1; this.c1[k + 1] = o.g1; this.c1[k + 2] = o.b1;
    this.cPow[i] = o.cPow;
    this.alpha[i] = o.alpha; this.fadePow[i] = o.fadePow;
    this.fadeIn[i] = Math.max(1e-4, o.fadeIn); this.sizePow[i] = o.sizePow;
    this.drag[i] = o.drag; this.grav[i] = o.grav; this.turb[i] = o.turb;
    this.rot[i] = o.rot; this.rotV[i] = o.rotV;
    this.tile[i] = o.tile; this.bounceY[i] = o.bounceY;
    this.seed[i] = rng() * 100;
    this.minPx[i] = o.minPx || 0;
    this.flags[i] = (o.aligned ? 1 : 0) | (o.bounce ? 2 : 0);
    return true;
  }

  _swap(dst, src) {
    const a = PARTICLE_SCALAR_KEYS;
    for (let n = 0; n < a.length; n++) this[a[n]][dst] = this[a[n]][src];
    this.flags[dst] = this.flags[src];
    const d3 = dst * 3, s3 = src * 3;
    for (let n = 0; n < 3; n++) { this.c0[d3 + n] = this.c0[s3 + n]; this.c1[d3 + n] = this.c1[s3 + n]; }
  }

  update(dt, elapsed, camera) {
    const ip = this.iPos.array, iq = this.iQuad.array, ic = this.iColor.array, ia = this.iAxis.array;
    // 画面空間の最小サイズ確保用。projectionMatrix[5] ≒ 1/tan(fovY/2)。
    // 実キャンバス高は Engine 管轄で分からないため ASSUMED_VIEWPORT_H で近似する
    // （多少のズレはあっても「300 m 先で消える」よりはるかにマシ）。
    let camX = 0, camY = 0, camZ = 0, pxScale = 0;
    if (camera) {
      camX = camera.position.x; camY = camera.position.y; camZ = camera.position.z;
      const projY = camera.projectionMatrix.elements[5] || 1;
      pxScale = 1 / (Math.max(1e-4, projY) * ASSUMED_VIEWPORT_H);
    }
    let i = 0;
    while (i < this.count) {
      let age = this.age[i] + dt;
      const life = this.life[i];
      if (age >= life) {
        this.count--;
        if (i !== this.count) this._swap(i, this.count);
        continue;
      }
      this.age[i] = age;
      const t = age / life;

      // --- 物理 ---
      let vx = this.vx[i], vy = this.vy[i], vz = this.vz[i];
      const dr = this.drag[i];
      if (dr > 0) {
        const k = Math.exp(-dr * dt);
        vx *= k; vy *= k; vz *= k;
      }
      vy -= this.grav[i] * dt;
      const tb = this.turb[i];
      if (tb > 0) {
        const s = this.seed[i];
        vx += Math.sin(elapsed * 1.9 + s * 3.1 + this.py[i] * 0.28) * tb * dt;
        vy += Math.sin(elapsed * 1.5 + s * 5.7) * tb * 0.55 * dt;
        vz += Math.cos(elapsed * 2.2 + s * 2.3 + this.px[i] * 0.28) * tb * dt;
      }
      let px = this.px[i] + vx * dt;
      let py = this.py[i] + vy * dt;
      let pz = this.pz[i] + vz * dt;

      if ((this.flags[i] & 2) && py < this.bounceY[i]) {
        py = this.bounceY[i];
        vy = Math.abs(vy) * 0.34;
        vx *= 0.62; vz *= 0.62;
        if (Math.abs(vy) < 0.6) { vy = 0; vx *= 0.2; vz *= 0.2; }
      }

      this.px[i] = px; this.py[i] = py; this.pz[i] = pz;
      this.vx[i] = vx; this.vy[i] = vy; this.vz[i] = vz;
      this.rot[i] += this.rotV[i] * dt;

      // --- 見た目 ---
      const se = 1 - Math.pow(1 - t, 1 / Math.max(0.05, this.sizePow[i]));
      let size = this.size0[i] + (this.size1[i] - this.size0[i]) * se;
      let a = this.alpha[i] * Math.pow(1 - t, this.fadePow[i]);
      if (age < this.fadeIn[i]) a *= age / this.fadeIn[i];

      const ct = Math.pow(t, this.cPow[i]);
      const k3 = i * 3;
      const cr = this.c0[k3] + (this.c1[k3] - this.c0[k3]) * ct;
      const cg = this.c0[k3 + 1] + (this.c1[k3 + 1] - this.c0[k3 + 1]) * ct;
      const cb = this.c0[k3 + 2] + (this.c1[k3 + 2] - this.c0[k3 + 2]) * ct;

      // 画面空間の最小サイズ確保（tracer など minPx を設定した粒子のみ）。
      // 遠距離で幅がサブピクセルに潰れて消える問題への対応。近距離では
      // 自然なサイズの方が大きいので、このクランプは何もしない。
      const mpx = this.minPx[i];
      if (mpx > 0 && pxScale > 0) {
        const ddx = px - camX, ddy = py - camY, ddz = pz - camZ;
        const dist = Math.sqrt(ddx * ddx + ddy * ddy + ddz * ddz);
        const minHalf = mpx * pxScale * dist;
        if (size < minHalf) size = minHalf;
      } else if (pxScale > 0 && size > 0) {
        // 逆に minPx を使わない粒子（銃口フラッシュの吹き流し・火花など）は、
        // 遠距離で数ピクセルに潰れても絶対輝度が変わらないため加算ブルームが
        // 実体と無関係に肥大する。FlareSystem 側と同じ考え方で、投影半径が
        // その個体の明るさに応じたしきい値を下回った分だけ alpha を絞る
        // （交戦距離 100m 超の銃口フラッシュが浮かぶ光の輪に見えるバグの実体は
        // 実はこちら側だった。FlareSystem 単体の抑制だけでは消えなかった）。
        const ddx = px - camX, ddy = py - camY, ddz = pz - camZ;
        const dist = Math.sqrt(ddx * ddx + ddy * ddy + ddz * ddz);
        const radiusPx = size / Math.max(1e-4, pxScale * Math.max(dist, 1e-3));
        const peak = Math.max(cr, cg, cb) * a;
        const minPxThresh = FLARE_MIN_PX_BASE * Math.sqrt(Math.max(0, peak) / FLARE_MIN_PX_REF);
        if (radiusPx < minPxThresh) {
          const k = clamp01(radiusPx / Math.max(1e-3, minPxThresh));
          a *= k * k * k;
        }
      }

      let h = size * this.aspect[i];
      const aligned = this.flags[i] & 1;
      const o3 = i * 3, o4 = i * 4;
      if (aligned) {
        const sp = Math.sqrt(vx * vx + vy * vy + vz * vz);
        if (sp > 1e-4) {
          h += sp * this.stretch[i];
          const inv = 1 / sp;
          ia[o3] = vx * inv; ia[o3 + 1] = vy * inv; ia[o3 + 2] = vz * inv;
        } else {
          ia[o3] = 0; ia[o3 + 1] = 1; ia[o3 + 2] = 0;
        }
      } else {
        ia[o3] = 0; ia[o3 + 1] = 0; ia[o3 + 2] = 0;
      }

      ip[o3] = px; ip[o3 + 1] = py; ip[o3 + 2] = pz;
      iq[o4] = size; iq[o4 + 1] = h; iq[o4 + 2] = this.rot[i]; iq[o4 + 3] = this.tile[i];
      ic[o4] = cr; ic[o4 + 1] = cg; ic[o4 + 2] = cb; ic[o4 + 3] = a;
      i++;
    }

    this.geometry.instanceCount = this.count;
    if (this.count > 0) {
      this.iPos.addUpdateRange(0, this.count * 3); this.iPos.needsUpdate = true;
      this.iQuad.addUpdateRange(0, this.count * 4); this.iQuad.needsUpdate = true;
      this.iColor.addUpdateRange(0, this.count * 4); this.iColor.needsUpdate = true;
      this.iAxis.addUpdateRange(0, this.count * 3); this.iAxis.needsUpdate = true;
    }
  }

  clear() { this.count = 0; this.geometry.instanceCount = 0; }

  dispose() {
    this.geometry.dispose();
    this.material.dispose();
  }
}

// ---------------------------------------------------------------------------
// フレアシステム（板ポリ図形：リング / 六角波紋 / 星形 / 球殻）
// ---------------------------------------------------------------------------

const FP = {
  type: FLARE.GLOW,
  x: 0, y: 0, z: 0,
  qx: 0, qy: 0, qz: 0, qw: 1,
  size0: 1, size1: 2, sizeEase: 0,
  life: 0.3, alpha: 1, fadePow: 2.0, fadeIn: 0,
  r: 1, g: 1, b: 1,
  p0: 0.8, p1: 0.15, p2: 0,
  q0: 0.9, q1: 0.04, q2: 1,
  spin: 0, spinV: 0,
};
function resetFlare() {
  const f = FP;
  f.type = FLARE.GLOW;
  f.x = f.y = f.z = 0;
  f.qx = f.qy = f.qz = 0; f.qw = 1;
  f.size0 = 1; f.size1 = 2; f.sizeEase = 0;
  f.life = 0.3; f.alpha = 1; f.fadePow = 2.0; f.fadeIn = 0;
  f.r = f.g = f.b = 1;
  f.p0 = 0.8; f.p1 = 0.15; f.p2 = 0;
  f.q0 = 0.9; f.q1 = 0.04; f.q2 = 1;
  f.spin = rng() * TAU; f.spinV = 0;
  return f;
}

class FlareSystem {
  constructor(capacity) {
    this.capacity = capacity;
    this.count = 0;
    const n = capacity;
    const f = (k = 1) => new Float32Array(n * k);
    this.type = f();
    this.pos = f(3); this.quat = f(4);
    this.size0 = f(); this.size1 = f(); this.sizeEase = f();
    this.age = f(); this.life = f();
    this.alpha = f(); this.fadePow = f(); this.fadeIn = f();
    this.col = f(3);
    this.pa = f(3); this.pb = f(3);
    this.spin = f(); this.spinV = f();
    this.seed = f();

    this.iPos = new THREE.InstancedBufferAttribute(f(3), 3);
    this.iQuat = new THREE.InstancedBufferAttribute(f(4), 4);
    this.iMisc = new THREE.InstancedBufferAttribute(f(4), 4); // size, spin, seed, type
    this.iColor = new THREE.InstancedBufferAttribute(f(4), 4);
    this.iParams = new THREE.InstancedBufferAttribute(f(3), 3);
    for (const a of [this.iPos, this.iQuat, this.iMisc, this.iColor, this.iParams]) a.setUsage(THREE.DynamicDrawUsage);

    const geo = new THREE.InstancedBufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([
      -1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0,
    ]), 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), 2));
    geo.setIndex([0, 1, 2, 0, 2, 3]);
    geo.setAttribute('iPos', this.iPos);
    geo.setAttribute('iQuat', this.iQuat);
    geo.setAttribute('iMisc', this.iMisc);
    geo.setAttribute('iColor', this.iColor);
    geo.setAttribute('iParams', this.iParams);
    geo.instanceCount = 0;
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
    this.geometry = geo;

    this.material = new THREE.ShaderMaterial({
      uniforms: { uFogDensity: { value: 0 } },
      vertexShader: /* glsl */ `
        attribute vec3 iPos;
        attribute vec4 iQuat;
        attribute vec4 iMisc;
        attribute vec4 iColor;
        attribute vec3 iParams;
        uniform float uFogDensity;
        varying vec2 vUv;
        varying vec4 vColor;
        varying vec3 vParams;
        varying float vType;
        varying float vSeed;
        varying float vFog;
        ${GLSL_QUAT}
        void main() {
          float size = iMisc.x;
          float spin = iMisc.y;
          vType = iMisc.w;
          vSeed = iMisc.z;
          vUv = uv;
          vColor = iColor;
          vParams = iParams;
          vec2 corner = position.xy * size;
          vec3 world;
          bool billboard = (vType < 0.5) || (vType > 2.5 && vType < 4.5);
          if (billboard) {
            vec3 pv = (viewMatrix * vec4(iPos, 1.0)).xyz;
            float c = cos(spin), s = sin(spin);
            vec2 rc = vec2(corner.x * c - corner.y * s, corner.x * s + corner.y * c);
            vec3 pos = pv + vec3(rc, 0.0);
            float d = length(pv);
            vFog = exp(-uFogDensity * uFogDensity * d * d);
            gl_Position = projectionMatrix * vec4(pos, 1.0);
            return;
          }
          float c = cos(spin), s = sin(spin);
          vec2 rc = vec2(corner.x * c - corner.y * s, corner.x * s + corner.y * c);
          world = iPos + qrot(iQuat, vec3(rc, 0.0));
          vec3 pv = (viewMatrix * vec4(world, 1.0)).xyz;
          float d = length(pv);
          vFog = exp(-uFogDensity * uFogDensity * d * d);
          gl_Position = projectionMatrix * vec4(pv, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        precision highp float;
        varying vec2 vUv;
        varying vec4 vColor;
        varying vec3 vParams;
        varying float vType;
        varying float vSeed;
        varying float vFog;

        float hexDist(vec2 p) {
          p = abs(p);
          return max(dot(p, normalize(vec2(1.0, 1.7320508))), p.x);
        }
        vec4 hexGrid(vec2 uv) {
          vec2 r = vec2(1.0, 1.7320508);
          vec2 h = r * 0.5;
          vec2 a = mod(uv, r) - h;
          vec2 b = mod(uv - h, r) - h;
          vec2 gv = dot(a, a) < dot(b, b) ? a : b;
          return vec4(hexDist(gv), 0.0, uv - gv);
        }

        void main() {
          vec2 p = vUv * 2.0 - 1.0;
          float r = length(p);
          float ang = atan(p.y, p.x);
          float t = vType;
          float g = 0.0;

          if (t < 0.5) {
            // GLOW : 焼けた芯 + 広がる暈
            float f = max(0.0, 1.0 - r);
            g = pow(f, 3.2) * 0.34 + pow(f, 12.0) * 1.25 + pow(f, 1.5) * 0.06;
            g += pow(f, 5.0) * pow(abs(cos(ang * 2.0 + vSeed)), 26.0) * 0.45;
          } else if (t < 1.5) {
            // RING : 薄い衝撃波リング（p0=半径, p1=厚み, p2=内側の余韻）
            float d = r - vParams.x;
            float w = max(0.004, vParams.y);
            g = exp(-(d * d) / (w * w)) * 1.35;
            g += exp(-(d * d) / (w * w * 9.0)) * 0.22;
            // 内側に薄い膜
            g += smoothstep(vParams.x, 0.0, r) * vParams.z * 0.10;
            g *= 1.0 - smoothstep(0.86, 1.0, r);
          } else if (t < 2.5) {
            // HEX : シールドの六角波紋（p0=波面半径, p1=波幅, p2=セル密度）
            vec2 uvh = p * vParams.z;
            vec4 hx = hexGrid(uvh);
            float cellR = length(hx.zw) / max(0.001, vParams.z);
            float wq = (cellR - vParams.x) / max(0.02, vParams.y);
            float wave = exp(-wq * wq);
            float border = smoothstep(0.34, 0.50, hx.x);
            float fill = 0.10;
            g = (border * 0.85 + fill) * wave;
            float rq = (r - vParams.x) / max(0.02, vParams.y * 0.55);
            g += exp(-rq * rq) * 0.42;
            g *= 1.0 - smoothstep(0.72, 1.0, r);
          } else if (t < 3.5) {
            // SPIKES : 非対称な星形マズルフラッシュ
            float n = sin(ang * 3.0 + vSeed * 6.283) * 0.5
                    + sin(ang * 7.0 + vSeed * 11.13) * 0.31
                    + sin(ang * 13.0 + vSeed * 3.71) * 0.19;
            // スパイクは短く尖らせすぎない。輝く面積が無いと 30 m 先で発砲が読めない。
            float len = 0.46 + 0.54 * pow(clamp(n * 0.5 + 0.5, 0.0, 1.0), 1.25);
            float body = pow(max(0.0, 1.0 - r / max(0.05, len)), 1.9);
            g = body * 1.55 + pow(max(0.0, 1.0 - r / 0.34), 4.0) * 2.4;
          } else if (t < 4.5) {
            // SHELL : 球状衝撃波（縁が明るい膜）
            float d = abs(r - vParams.x);
            g = exp(-(d * d) / max(1e-4, vParams.y * vParams.y)) * 1.1;
            g += smoothstep(vParams.x, vParams.x * 0.2, r) * 0.10 * vParams.z;
            g *= 1.0 - smoothstep(0.9, 1.0, r);
          } else {
            // DISC : 着弾の熱デカール
            float f = max(0.0, 1.0 - r);
            float wob = 0.82 + 0.18 * sin(ang * 5.0 + vSeed * 6.0);
            g = pow(max(0.0, 1.0 - r / wob), 2.6) * 0.9 + pow(f, 9.0) * 2.2;
          }

          float a = g * vColor.a * vFog;
          if (a < 0.002) discard;
          gl_FragColor = vec4(vColor.rgb, a);
        }
      `,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      toneMapped: false,
    });

    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 22;
    this.mesh.matrixAutoUpdate = false;
  }

  spawn(o) {
    if (this.count >= this.capacity) return false;
    const i = this.count++;
    this.type[i] = o.type;
    const k3 = i * 3, k4 = i * 4;
    this.pos[k3] = o.x; this.pos[k3 + 1] = o.y; this.pos[k3 + 2] = o.z;
    this.quat[k4] = o.qx; this.quat[k4 + 1] = o.qy; this.quat[k4 + 2] = o.qz; this.quat[k4 + 3] = o.qw;
    this.size0[i] = o.size0; this.size1[i] = o.size1; this.sizeEase[i] = o.sizeEase;
    this.age[i] = 0; this.life[i] = Math.max(0.02, o.life);
    this.alpha[i] = o.alpha; this.fadePow[i] = o.fadePow; this.fadeIn[i] = o.fadeIn;
    this.col[k3] = o.r; this.col[k3 + 1] = o.g; this.col[k3 + 2] = o.b;
    this.pa[k3] = o.p0; this.pa[k3 + 1] = o.p1; this.pa[k3 + 2] = o.p2;
    this.pb[k3] = o.q0; this.pb[k3 + 1] = o.q1; this.pb[k3 + 2] = o.q2;
    this.spin[i] = o.spin; this.spinV[i] = o.spinV;
    this.seed[i] = rng();
    return true;
  }

  _swap(d, s) {
    const one = FLARE_SCALAR_KEYS;
    for (let i = 0; i < one.length; i++) { const k = one[i]; this[k][d] = this[k][s]; }
    const d3 = d * 3, s3 = s * 3, d4 = d * 4, s4 = s * 4;
    for (let n = 0; n < 3; n++) {
      this.pos[d3 + n] = this.pos[s3 + n];
      this.col[d3 + n] = this.col[s3 + n];
      this.pa[d3 + n] = this.pa[s3 + n];
      this.pb[d3 + n] = this.pb[s3 + n];
    }
    for (let n = 0; n < 4; n++) this.quat[d4 + n] = this.quat[s4 + n];
  }

  update(dt, camera) {
    const ip = this.iPos.array, iq = this.iQuat.array, im = this.iMisc.array,
      ic = this.iColor.array, ipa = this.iParams.array;

    // 画面空間サイズが数ピクセルに潰れる距離での「加算ブルーム爆発」対策。
    // 銃口フラッシュ（星形 + 芯グロー、alpha 4〜5・色×9〜10）は 100m を超える交戦距離
    // （契約上 100〜400m）でも常に同じ絶対輝度で発光するため、投影サイズが数 px 未満に
    // 潰れると「その数ピクセルに全エネルギーが乗る」ことになり、ブルームが実サイズと
    // 無関係の巨大な輪（実体の無い光の環）として画面に残る（実際に交戦距離で確認した
    // バグ：発砲していない地点に浮かぶ光の輪に見える）。ParticleSystem 側は tracer 用に
    // minPx で「小さすぎたら太らせる」対策を既に持っているが、Flare 側は逆に
    // 「小さすぎたら暗くする」対策が無かった。
    //
    // しきい値は種類ごとの輝度（alpha × 色倍率）に応じて動かす。銃口フラッシュの星形は
    // 着弾リングや爆発のシェルより 3〜5 倍も明るいため、一律のしきい値だと着弾リングの
    // ような控えめな演出まで交戦距離（100m 前後）で不自然に暗くなってしまう
    // （逆に星形に合わせて緩めると、今度は爆発しない）。
    let camX = 0, camY = 0, camZ = 0, pxScale = 0;
    if (camera) {
      camX = camera.position.x; camY = camera.position.y; camZ = camera.position.z;
      const projY = camera.projectionMatrix.elements[5] || 1;
      pxScale = 1 / (Math.max(1e-4, projY) * ASSUMED_VIEWPORT_H);
    }

    let i = 0;
    while (i < this.count) {
      const age = this.age[i] + dt;
      const life = this.life[i];
      if (age >= life) {
        this.count--;
        if (i !== this.count) this._swap(i, this.count);
        continue;
      }
      this.age[i] = age;
      const t = age / life;
      let e;
      const es = this.sizeEase[i];
      if (es < 0.5) e = easeOutExpo(t);
      else if (es < 1.5) e = easeOutCubic(t);
      else if (es < 2.5) e = t;
      else e = t * t * (3 - 2 * t);
      const size = lerp(this.size0[i], this.size1[i], e);
      let a = this.alpha[i] * Math.pow(1 - t, this.fadePow[i]);
      const fi = this.fadeIn[i];
      if (fi > 0 && age < fi) a *= age / fi;
      this.spin[i] += this.spinV[i] * dt;

      if (pxScale > 0 && size > 0) {
        const k3p = i * 3;
        const ddx = this.pos[k3p] - camX, ddy = this.pos[k3p + 1] - camY, ddz = this.pos[k3p + 2] - camZ;
        const dist = Math.sqrt(ddx * ddx + ddy * ddy + ddz * ddz);
        const radiusPx = size / Math.max(1e-4, pxScale * Math.max(dist, 1e-3));
        // peak: この個体の「加算合成される絶対輝度」の目安（色の最大チャンネル × alpha）。
        // 銃口フラッシュの星形（〜45）は着弾リング（〜9）の 5 倍近く明るいので、
        // sqrt でしきい値をスケールし、明るい個体ほど早め・大きめに絞り始める。
        const k3c = i * 3;
        const peak = Math.max(this.col[k3c], this.col[k3c + 1], this.col[k3c + 2]) * this.alpha[i];
        const minPx = FLARE_MIN_PX_BASE * Math.sqrt(Math.max(0, peak) / FLARE_MIN_PX_REF);
        if (radiusPx < minPx) {
          const k = clamp01(radiusPx / Math.max(1e-3, minPx));
          a *= k * k * k;
        }
      }

      const k3 = i * 3, k4 = i * 4;
      ip[k3] = this.pos[k3]; ip[k3 + 1] = this.pos[k3 + 1]; ip[k3 + 2] = this.pos[k3 + 2];
      iq[k4] = this.quat[k4]; iq[k4 + 1] = this.quat[k4 + 1];
      iq[k4 + 2] = this.quat[k4 + 2]; iq[k4 + 3] = this.quat[k4 + 3];
      im[k4] = size; im[k4 + 1] = this.spin[i]; im[k4 + 2] = this.seed[i]; im[k4 + 3] = this.type[i];
      ic[k4] = this.col[k3]; ic[k4 + 1] = this.col[k3 + 1]; ic[k4 + 2] = this.col[k3 + 2]; ic[k4 + 3] = a;
      ipa[k3] = lerp(this.pa[k3], this.pb[k3], e);
      ipa[k3 + 1] = lerp(this.pa[k3 + 1], this.pb[k3 + 1], e);
      ipa[k3 + 2] = lerp(this.pa[k3 + 2], this.pb[k3 + 2], e);
      i++;
    }
    this.geometry.instanceCount = this.count;
    if (this.count > 0) {
      for (const a of [this.iPos, this.iQuat, this.iMisc, this.iColor, this.iParams]) {
        a.addUpdateRange(0, this.count * a.itemSize);
        a.needsUpdate = true;
      }
    }
  }

  clear() { this.count = 0; this.geometry.instanceCount = 0; }
  dispose() { this.geometry.dispose(); this.material.dispose(); }
}

// ---------------------------------------------------------------------------
// 推進炎（インスタンス化した層状コーン + ノズル発光）
// ---------------------------------------------------------------------------

const PLUME_LAYERS = 3;

function makePlumeGeometry(radial = 18, axial = 26) {
  const pos = [];
  const idx = [];
  for (let j = 0; j <= axial; j++) {
    const v = j / axial;
    for (let i = 0; i <= radial; i++) {
      const a = (i / radial) * TAU;
      pos.push(Math.cos(a), Math.sin(a), v);
    }
  }
  const stride = radial + 1;
  for (let j = 0; j < axial; j++) {
    for (let i = 0; i < radial; i++) {
      const a = j * stride + i;
      const b = a + 1;
      const c = a + stride;
      const d = c + 1;
      idx.push(a, c, b, b, c, d);
    }
  }
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  return g;
}

class PlumeSystem {
  constructor(capacity) {
    this.capacity = capacity;
    this.count = 0; // 有効プルーム数
    this.slots = [];
    for (let i = 0; i < capacity; i++) {
      this.slots.push({
        node: null, active: false, frame: -1,
        pos: new THREE.Vector3(), quat: new THREE.Quaternion(),
        radius: 0.5, intensity: 0, target: 0, len: 1,
        core: new THREE.Color(1, 1, 1), mid: new THREE.Color(0.6, 0.9, 1), outer: new THREE.Color(0.2, 0.5, 1),
        seed: rng() * 10, emit: 0,
      });
    }
    this.map = new Map();

    const n = capacity * PLUME_LAYERS;
    const f = (k = 1) => new Float32Array(n * k);
    this.iOrigin = new THREE.InstancedBufferAttribute(f(3), 3);
    this.iQuat = new THREE.InstancedBufferAttribute(f(4), 4);
    this.iShape = new THREE.InstancedBufferAttribute(f(4), 4); // radius, length, intensity, layer
    this.iColA = new THREE.InstancedBufferAttribute(f(3), 3);
    this.iColB = new THREE.InstancedBufferAttribute(f(3), 3);
    this.iSeed = new THREE.InstancedBufferAttribute(f(1), 1);
    const attrs = [this.iOrigin, this.iQuat, this.iShape, this.iColA, this.iColB, this.iSeed];
    for (const a of attrs) a.setUsage(THREE.DynamicDrawUsage);
    this._attrs = attrs;

    const geo = makePlumeGeometry();
    geo.setAttribute('iOrigin', this.iOrigin);
    geo.setAttribute('iQuat', this.iQuat);
    geo.setAttribute('iShape', this.iShape);
    geo.setAttribute('iColA', this.iColA);
    geo.setAttribute('iColB', this.iColB);
    geo.setAttribute('iSeed', this.iSeed);
    geo.instanceCount = 0;
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
    this.geometry = geo;

    this.material = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uFogDensity: { value: 0 } },
      vertexShader: /* glsl */ `
        attribute vec3 iOrigin;
        attribute vec4 iQuat;
        attribute vec4 iShape;
        attribute vec3 iColA;
        attribute vec3 iColB;
        attribute float iSeed;
        uniform float uTime;
        uniform float uFogDensity;
        varying float vV;
        varying vec3 vColA, vColB;
        varying float vInten, vSeed, vLayer, vRim, vFog, vAxial, vAng, vAbsLen;
        ${GLSL_QUAT}

        float profile(float v, float inten, float seed, float layer, float ang) {
          // レビュー指摘: 軸方向から見ると円盤に潰れて機体を飲み込む「電球」になっていた。
          // taper を強くして先細りの「槍」寄りにし、curl/lean で非対称にして
          // どの角度から見ても丸い管には見えないようにする。
          // NOTE: v がちょうど 1.0（先端の頂点リング）になると 1.0-v が厳密に 0 になり、
          // pow(0.0, 非整数) が ANGLE/D3D11 で NaN を返すことがある（NaN 頂点 →
          // ラスタライザがフルスクリーンの巨大三角形を吐いて画面を白く飲み込む、
          // という形で実際に再現した）。0.0 ではなく極小値でフロアする。
          float taper = pow(max(1e-4, 1.0 - v), 0.95);
          float neck  = 1.0 - 0.40 * exp(-v * 34.0);
          float bq = (v - 0.11) / 0.13;
          float bulge = 1.0 + 0.16 * exp(-bq * bq);
          float shockAmt = smoothstep(0.38, 1.0, inten);
          float shock = 1.0 + shockAmt * 0.24 * sin(v * 26.0 + seed * 3.0) * exp(-v * 2.6);
          float flick = 1.0 + (0.028 + 0.042 * layer) * sin(v * 15.0 - uTime * 23.0 + seed * 7.0)
                            * sin(v * 6.0 - uTime * 7.3 + seed * 2.1);
          // 縁を大きく乱して非対称にする（左右対称の「CG丸パイプ」に見せない）
          float curl = 1.0 + (0.06 + 0.16 * layer) * smoothstep(0.03, 0.55, v)
                       * sin(ang * 3.0 + v * 9.0 - uTime * 8.0 + seed * 4.0);
          // 常時のリーン（ノズルの偏摩耗・非対称ベクタリングを模す静的な歪み。時間に依存しない）
          float lean = 1.0 + 0.14 * smoothstep(0.05, 0.7, v) * sin(ang - seed * 6.0);
          return taper * neck * bulge * shock * flick * curl * lean;
        }

        void main() {
          float layer = iShape.w;
          // レビュー指摘: 外層(radMul)が太すぎて「もや」が主役になっていた。
          // 芯を槍のように締め、外層も控えめにして「コーンが本体」に見えるようにする。
          float radMul = layer < 0.5 ? 0.16 : (layer < 1.5 ? 0.40 : 0.72);
          float lenMul = layer < 0.5 ? 0.62 : (layer < 1.5 ? 1.02 : 1.30);
          // レイヤー分離テストで確定した実バグ: 真後ろの軸方向視点で、このコーンの
          // 「物理的な長さ」が絶対的に短いと、26 分割ぶんの薄い輪切りが 30m 先で
          // ほぼ同一の数ピクセルに収束し、加算ブレンドが太陽のように破綻的に
          // 積み上がる（細い/太いは無関係。芯層・ミッド層はどちらも短いと同じ
          // 塊を作ることを確認した）。物理長そのものをフラグメントへ渡し、
          // 絶対的に短い区間を強く沈める。
          float absLenLocal = iShape.y * lenMul;
          float v = position.z;
          vec2 ring = position.xy;
          float inten = iShape.z;
          float ang = atan(ring.y, ring.x);
          float prof = profile(v, inten, iSeed, layer, ang);
          // レビュー最重要指摘: 真後ろから見た2本の主ノズルが左右対称の「双子の目」に
          // 見える。ノズルごとに固定の（時間に依存しない）方向へ先端を偏らせ、
          // 2本が絶対にミラー対称にならないようにする。ノズル口(v=0)では中心を保ち、
          // 先端に向かうほど偏りが強くなる（ベクタリングの摩耗を模す静的な癖）。
          float bendPhase = iSeed * 2.399963;
          vec2 bendDir = vec2(cos(bendPhase), sin(bendPhase));
          float bendCurve = pow(max(1e-4, v), 1.6) * 1.35;
          vec2 offXY = ring * prof + bendDir * bendCurve;
          vec3 local = vec3(offXY * iShape.x * radMul, v * iShape.y * lenMul);
          vec3 world = iOrigin + qrot(iQuat, local);
          vec3 nrm = normalize(qrot(iQuat, normalize(vec3(ring, 0.42))));
          vec3 toCam = normalize(cameraPosition - world);
          vRim = 1.0 - abs(dot(nrm, toCam));
          // 排気軸をカメラに向けて覗き込むと、コーンが円板に潰れて 3 層すべてが
          // 深度方向に重なり、加算が一気に飽和して機体を白く飲み込む。
          // 追走カメラでは常にこの角度になるので、軸方向のときだけ強く減衰させる。
          vec3 axisW = normalize(qrot(iQuat, vec3(0.0, 0.0, 1.0)));
          vAxial = abs(dot(axisW, toCam));
          vV = v;
          vColA = iColA;
          vColB = iColB;
          vInten = inten;
          vSeed = iSeed;
          vLayer = layer;
          vAng = ang;
          vAbsLen = absLenLocal;
          vec4 mv = viewMatrix * vec4(world, 1.0);
          float d = length(mv.xyz);
          vFog = exp(-uFogDensity * uFogDensity * d * d);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        precision highp float;
        uniform float uTime;
        varying float vV;
        varying vec3 vColA, vColB;
        varying float vInten, vSeed, vLayer, vRim, vFog, vAxial, vAng, vAbsLen;
        ${GLSL_NOISE}
        void main() {
          float v = vV;
          float shockAmt = smoothstep(0.38, 1.0, vInten);
          bool isCore = vLayer < 0.5;
          bool isMid = vLayer >= 0.5 && vLayer < 1.5;

          // 層ごとに「芯は詰まった槍」「外側は縁だけ光る靄」になるよう配合を変える
          float solid  = isCore ? 0.58 : (isMid ? 0.20 : 0.05);
          float rimW   = isCore ? 0.40 : (isMid ? 0.75 : 0.98);
          // 推進の存在感が全体的に弱すぎた（自機側は常時ほぼ真後ろからの視認になり、
          // 下の axialFade/breakup の抑制と重なって「ほぼ見えない」まで沈んでいた）。
          // 円盤化防止のロジック自体は変えず、絶対的な明るさの底上げだけ行う。
          float mul    = isCore ? 0.62 : (isMid ? 0.30 : 0.12);
          float axialP = isCore ? 1.85 : (isMid ? 1.25 : 0.95);
          float axial = pow(max(1e-4, 1.0 - v), axialP);

          // 色勾配: 白熱の喉 → 彩度の高い青緑ミッド → 暗い外周ウォッシュ。
          // レビュー指摘「芯の白がブルームで滲んで全部が白く見える」への対応:
          // 白帯の遷移を早め、喉の焼けをタイトに絞る（層の色の重みは JS 側で調整済み）。
          vec3 col = mix(vColA, vColB, smoothstep(0.0, isCore ? 0.30 : 0.42, v));
          col += vColA * exp(-v * 40.0) * (isCore ? 0.30 : 0.08);

          // 衝撃波ダイヤ（ショックダイヤモンド）— 高出力時のみ出現。アイドルでは
          // shockAmt がほぼ 0 なので「内部構造の無い暗い種火」のまま。
          float band = pow(max(1e-4, sin(v * 26.0 + vSeed * 3.0)), 7.0) * exp(-v * 2.2);
          col += vec3(1.0, 0.97, 0.90) * band * shockAmt * (isCore ? 4.5 : (isMid ? 2.2 : 0.5));

          float rim = pow(max(1e-4, clamp(vRim, 0.0, 1.0)), 1.5);
          // アイドルと巡航/ブーストの差を明瞭にするため、明るさは inten に対して
          // べき乗で反応させる（低出力域をさらに沈め、高出力域はほぼ据え置き）。
          float intenA = pow(max(1e-4, vInten), 1.15);
          float alpha = axial * (solid + rimW * rim) * intenA * mul * vFog;

          // レビュー最重要指摘: 排気軸の真後ろから覗くとコーンが円盤に潰れ、
          // 「顔の目」に読める。角度・軸位置・時間に依存したノイズで縁と面を
          // 破り、円盤ではなく不揃いな炎の房に見せる。真横から見るときは
          // axialView がほぼ 0 になり、このブレイクアップは効かない（従来の
          // クリーンな横見えを壊さない）。
          float axialView = smoothstep(0.20, 0.82, vAxial);
          vec3 np = vec3(cos(vAng) * 2.6, sin(vAng) * 2.6,
                         v * 3.4 - uTime * (1.1 + 2.4 * vInten) + vSeed * 4.0);
          float n = vfxFbm(np);
          // レビュー指摘の再発防止（円盤化）はそのまま保つが、抑え込みが強すぎて
          // 自機の通常ブースト時（≒常に真後ろ寄りの視点）にプルームがほぼ消えていた。
          // ノイズの写像域を広げて素通し寄りにし、房として破くのは残しつつ全体の
          // 底上げを行う。
          float breakup = mix(1.0, smoothstep(0.06, 0.62, n), axialView * 0.82);
          alpha *= breakup;

          // 真後ろから覗いたときの飽和つぶし。ここが弱いと排気軸に近いカメラで
          // 3 層すべてが円盤状に重なり、機体を白いブロブが飲み込む。
          // NOTE: breakup はノイズの位相次第で稀に「全開」（≈1）になる瞬間があるため、
          // この飽和つぶし自体は breakup に頼らず単独でも十分効くように、
          // ノイズに依存しない固定値のフロアとして機能させる。
          float axialFade = mix(1.0, isCore ? 0.34 : (isMid ? 0.20 : 0.06),
                                smoothstep(0.24, 0.82, vAxial));
          alpha *= axialFade;

          // 実バグの本体（レイヤーを1つずつ隠して確定させた): 真後ろの軸方向視点では、
          // このコーンの「物理的な長さ」が絶対的に短いと、26 分割ぶんの薄い輪切りが
          // 30m 先でほぼ同一の数ピクセルに収束し、加算ブレンドが太陽のように破綻的に
          // 積み上がる（細い/太いは無関係。芯層・ミッド層のどちらも短いと同じ塊を
          // 作ることをレイヤー分離テストで確認した）。物理長が短いほど強く沈め、
          // ブースト時の長く伸びたコーンは無傷にする。
          float shortFade = smoothstep(0.55, 2.6, vAbsLen);
          alpha *= shortFade;

          if (alpha < 0.002) discard;
          gl_FragColor = vec4(col, alpha);
        }
      `,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      toneMapped: false,
    });

    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 21;
    this.mesh.matrixAutoUpdate = false;

    // --- ノズルの発光ビルボード ---
    const gn = capacity;
    this.gPos = new THREE.InstancedBufferAttribute(new Float32Array(gn * 3), 3);
    this.gCol = new THREE.InstancedBufferAttribute(new Float32Array(gn * 4), 4);
    this.gSize = new THREE.InstancedBufferAttribute(new Float32Array(gn), 1);
    for (const a of [this.gPos, this.gCol, this.gSize]) a.setUsage(THREE.DynamicDrawUsage);
    const gg = new THREE.InstancedBufferGeometry();
    gg.setAttribute('position', new THREE.BufferAttribute(new Float32Array([
      -1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0,
    ]), 3));
    gg.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), 2));
    gg.setIndex([0, 1, 2, 0, 2, 3]);
    gg.setAttribute('iPos', this.gPos);
    gg.setAttribute('iColor', this.gCol);
    gg.setAttribute('iSize', this.gSize);
    gg.instanceCount = 0;
    gg.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
    this.glowGeometry = gg;
    this.glowMaterial = new THREE.ShaderMaterial({
      uniforms: {},
      vertexShader: /* glsl */ `
        attribute vec3 iPos;
        attribute vec4 iColor;
        attribute float iSize;
        varying vec2 vUv;
        varying vec4 vColor;
        void main() {
          vec3 pv = (viewMatrix * vec4(iPos, 1.0)).xyz;
          vUv = uv;
          vColor = iColor;
          gl_Position = projectionMatrix * vec4(pv + vec3(position.xy * iSize, 0.0), 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        precision highp float;
        varying vec2 vUv;
        varying vec4 vColor;
        void main() {
          vec2 p = vUv * 2.0 - 1.0;
          float r = length(p);
          float f = max(0.0, 1.0 - r);
          float g = pow(f, 3.0) * 0.35 + pow(f, 10.0) * 1.2;
          float a = g * vColor.a;
          if (a < 0.002) discard;
          gl_FragColor = vec4(vColor.rgb, a);
        }
      `,
      transparent: true, depthWrite: false, depthTest: true, blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide, toneMapped: false,
    });
    this.glowMesh = new THREE.Mesh(gg, this.glowMaterial);
    this.glowMesh.frustumCulled = false;
    this.glowMesh.renderOrder = 23;
    this.glowMesh.matrixAutoUpdate = false;
  }

  acquire(node) {
    let slot = this.map.get(node);
    if (slot) return slot;
    for (const s of this.slots) {
      if (!s.active) {
        s.active = true;
        s.node = node;
        s.intensity = 0;
        s.seed = rng() * 10;
        this.map.set(node, s);
        return s;
      }
    }
    return null;
  }

  release(slot) {
    if (slot.node) this.map.delete(slot.node);
    slot.node = null;
    slot.active = false;
    slot.intensity = 0;
  }

  update(dt, time, frameId) {
    this.material.uniforms.uTime.value = time;
    const io = this.iOrigin.array, iq = this.iQuat.array, is = this.iShape.array,
      ca = this.iColA.array, cb = this.iColB.array, sd = this.iSeed.array;
    const gp = this.gPos.array, gc = this.gCol.array, gs = this.gSize.array;
    let inst = 0;
    let glows = 0;
    for (const s of this.slots) {
      if (!s.active) continue;
      // このフレームで呼ばれなかったノズルは素早く落とす
      if (s.frame !== frameId) {
        s.target = 0;
        s.intensity += (0 - s.intensity) * Math.min(1, dt * 26);
        if (s.intensity < 0.008) { this.release(s); continue; }
      }
      const inten = s.intensity;
      if (inten < 0.004) continue;

      const len = s.len;
      for (let L = 0; L < PLUME_LAYERS; L++) {
        const k3 = inst * 3, k4 = inst * 4;
        io[k3] = s.pos.x; io[k3 + 1] = s.pos.y; io[k3 + 2] = s.pos.z;
        iq[k4] = s.quat.x; iq[k4 + 1] = s.quat.y; iq[k4 + 2] = s.quat.z; iq[k4 + 3] = s.quat.w;
        // 太さも inten に強く連動させる: アイドルは細い針、ブースト/OB は太い柱。
        is[k4] = s.radius * (0.46 + 0.86 * Math.min(inten, 1.3));
        is[k4 + 1] = len;
        is[k4 + 2] = inten;
        is[k4 + 3] = L;
        // 層ごとの色（HDR。加算で何層も重なるので 1 層あたりは控えめに）。
        // レビュー指摘「芯が白いまま」対策: 芯の白熱の重みを少し落とし、
        // ミッド/アウターの水色〜濃青の重みを上げてブルームで滲んでも
        // 色が競り勝つようにする。
        if (L === 0) {
          ca[k3] = s.core.r * 4.2; ca[k3 + 1] = s.core.g * 4.2; ca[k3 + 2] = s.core.b * 4.2;
          cb[k3] = s.mid.r * 3.1; cb[k3 + 1] = s.mid.g * 3.1; cb[k3 + 2] = s.mid.b * 3.1;
        } else if (L === 1) {
          ca[k3] = s.core.r * 1.5 + s.mid.r * 1.5; ca[k3 + 1] = s.core.g * 1.5 + s.mid.g * 1.5; ca[k3 + 2] = s.core.b * 1.5 + s.mid.b * 1.5;
          cb[k3] = s.mid.r * 2.1; cb[k3 + 1] = s.mid.g * 2.1; cb[k3 + 2] = s.mid.b * 2.1;
        } else {
          ca[k3] = s.mid.r * 1.3; ca[k3 + 1] = s.mid.g * 1.3; ca[k3 + 2] = s.mid.b * 1.3;
          cb[k3] = s.outer.r * 1.1; cb[k3 + 1] = s.outer.g * 1.1; cb[k3 + 2] = s.outer.b * 1.1;
        }
        sd[inst] = s.seed;
        inst++;
      }

      const g3 = glows * 3, g4 = glows * 4;
      gp[g3] = s.pos.x; gp[g3 + 1] = s.pos.y; gp[g3 + 2] = s.pos.z;
      const flick = 0.9 + 0.1 * Math.sin(time * 41 + s.seed * 5);
      // 総エネルギーは据え置きのまま、白一色ではなく core+mid の混色にする。
      // 純白のままだと遠景で「色のない光の点」になり、機体の識別色が消える。
      gc[g4] = s.core.r * 1.1 + s.mid.r * 1.15;
      gc[g4 + 1] = s.core.g * 1.1 + s.mid.g * 1.15;
      gc[g4 + 2] = s.core.b * 1.1 + s.mid.b * 1.15;
      // レビュー最重要指摘: このビルボードが左右対称の「電球（＝目）」に見えるほど
      // 肥大し、しかもアイドルとブーストでほぼ同じ大きさ・明るさだった。
      // べき乗でアイドルを大きく叩き落とし、サイズも大幅に縮小する。これは
      // コーン本体（インスタンスメッシュ）の点火点をわずかに強調するだけの
      // 副次要素にとどめる。
      const intenP = Math.pow(inten, 1.7);
      gc[g4 + 3] = intenP * 0.05 * flick;
      gs[glows] = s.radius * (0.32 + 0.62 * Math.min(inten, 1.3));
      glows++;
    }

    this.geometry.instanceCount = inst;
    if (inst > 0) {
      for (const a of this._attrs) { a.addUpdateRange(0, inst * a.itemSize); a.needsUpdate = true; }
    }
    this.glowGeometry.instanceCount = glows;
    if (glows > 0) {
      for (const a of [this.gPos, this.gCol, this.gSize]) { a.addUpdateRange(0, glows * a.itemSize); a.needsUpdate = true; }
    }
  }

  clear() {
    for (const s of this.slots) if (s.active) this.release(s);
    this.geometry.instanceCount = 0;
    this.glowGeometry.instanceCount = 0;
  }

  dispose() {
    this.geometry.dispose(); this.material.dispose();
    this.glowGeometry.dispose(); this.glowMaterial.dispose();
  }
}

// ---------------------------------------------------------------------------
// 火球（ノイズ球：熱核 + 転がる煙殻）
// ---------------------------------------------------------------------------

class FireballSystem {
  constructor(capacity, scene) {
    this.capacity = capacity;
    this.slots = [];
    this.geometry = new THREE.IcosahedronGeometry(1, 4);

    const coreVert = /* glsl */ `
      uniform float uTime, uSeed, uScale, uRough, uSpin;
      varying vec3 vN, vW;
      varying float vNoise;
      ${GLSL_NOISE}
      void main() {
        vec3 n = normalize(position);
        float f = vfxFbm(n * 2.1 + vec3(uSeed, uSeed * 1.7 - uTime * 0.55, uSeed * 0.3));
        vNoise = f;
        vec3 p = n * (1.0 + (f - 0.5) * uRough);
        vec3 world = p * uScale + vec3(0.0);
        vN = n;
        vec4 wp = modelMatrix * vec4(world, 1.0);
        vW = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `;

    for (let i = 0; i < capacity; i++) {
      const coreMat = new THREE.ShaderMaterial({
        uniforms: {
          uTime: { value: 0 }, uSeed: { value: 0 }, uScale: { value: 1 },
          uRough: { value: 0.55 }, uSpin: { value: 0 }, uAlpha: { value: 1 },
          uHot: { value: new THREE.Color(1, 1, 1) }, uCool: { value: new THREE.Color(1, 0.4, 0.05) },
        },
        vertexShader: coreVert,
        fragmentShader: /* glsl */ `
          precision highp float;
          uniform vec3 uHot, uCool;
          uniform float uAlpha;
          varying vec3 vN, vW;
          varying float vNoise;
          void main() {
            vec3 toCam = normalize(cameraPosition - vW);
            float depth = pow(abs(dot(normalize(vN), toCam)), 0.7);
            // レビュー指摘: 高い露出(2.05)下だと白熱域が広すぎてほぼ真っ白な球に見えていた。
            // 白熱の帯を狭め、大部分は彩度の高いオレンジのまま残す。
            float hot = smoothstep(0.48, 0.88, vNoise);
            vec3 col = mix(uCool, uHot, hot);
            float a = (0.16 + 0.95 * depth) * uAlpha * (0.35 + 0.9 * vNoise);
            if (a < 0.003) discard;
            gl_FragColor = vec4(col, a);
          }
        `,
        transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide, toneMapped: false,
      });
      const smokeMat = new THREE.ShaderMaterial({
        uniforms: {
          uTime: { value: 0 }, uSeed: { value: 0 }, uScale: { value: 1 },
          uRough: { value: 0.62 }, uSpin: { value: 0 }, uAlpha: { value: 1 },
          uHeat: { value: 1 },
          uSmoke: { value: new THREE.Color(0.05, 0.045, 0.048) },
          uEmber: { value: new THREE.Color(1.0, 0.30, 0.05) },
        },
        vertexShader: coreVert,
        fragmentShader: /* glsl */ `
          precision highp float;
          uniform vec3 uSmoke, uEmber;
          uniform float uAlpha, uHeat;
          varying vec3 vN, vW;
          varying float vNoise;
          void main() {
            vec3 toCam = normalize(cameraPosition - vW);
            float depth = pow(abs(dot(normalize(vN), toCam)), 0.55);
            float mask = smoothstep(0.30, 0.68, vNoise);
            float glow = pow(clamp(vNoise, 0.0, 1.0), 2.2) * uHeat;
            vec3 col = uSmoke * (0.6 + 1.6 * vNoise) + uEmber * glow * 3.0;
            float a = mask * (0.25 + 0.85 * depth) * uAlpha;
            if (a < 0.004) discard;
            gl_FragColor = vec4(col, a);
          }
        `,
        transparent: true, depthWrite: false, blending: THREE.NormalBlending,
        side: THREE.DoubleSide, toneMapped: false,
      });
      const core = new THREE.Mesh(this.geometry, coreMat);
      const smoke = new THREE.Mesh(this.geometry, smokeMat);
      core.frustumCulled = false; smoke.frustumCulled = false;
      core.renderOrder = 19; smoke.renderOrder = 11;
      core.visible = smoke.visible = false;
      scene.add(core); scene.add(smoke);
      this.slots.push({ core, smoke, active: false, age: 0, life: 1, scale: 1, seed: 0 });
    }
  }

  spawn(pos, scale, hot, cool, life = 1.6) {
    for (const s of this.slots) {
      if (s.active) continue;
      s.active = true; s.age = 0; s.life = life; s.scale = scale;
      s.seed = rng() * 40;
      s.core.position.copy(pos);
      s.smoke.position.copy(pos);
      s.core.visible = s.smoke.visible = true;
      s.core.material.uniforms.uSeed.value = s.seed;
      s.smoke.material.uniforms.uSeed.value = s.seed + 3.3;
      // レビュー指摘: 白熱側が強すぎて全体が白い球に飽和していた。
      // 白熱は残しつつ、オレンジの彩度が高い面積が主役になるよう比率を絞る。
      s.core.material.uniforms.uHot.value.copy(hot).multiplyScalar(3.6);
      s.core.material.uniforms.uCool.value.copy(cool).multiplyScalar(1.5);
      s.smoke.material.uniforms.uEmber.value.copy(cool);
      s.core.rotation.set(rng() * 3, rng() * 3, rng() * 3);
      s.smoke.rotation.copy(s.core.rotation);
      return s;
    }
    return null;
  }

  update(dt, time) {
    for (const s of this.slots) {
      if (!s.active) continue;
      s.age += dt;
      const t = s.age / s.life;
      if (t >= 1) { s.active = false; s.core.visible = s.smoke.visible = false; continue; }

      // 熱核：一気に膨らんで 0.35 で消える
      const ct = clamp01(s.age / (s.life * 0.34));
      const cs = s.scale * (0.30 + 0.95 * easeOutExpo(ct));
      const cu = s.core.material.uniforms;
      cu.uTime.value = time;
      cu.uScale.value = cs;
      cu.uAlpha.value = Math.pow(1 - ct, 2.1);
      cu.uRough.value = 0.42 + 0.46 * ct;
      s.core.visible = ct < 1;

      // 煙殻：ゆっくり膨らみながら暗く落ちる
      const su = s.smoke.material.uniforms;
      const ss = s.scale * (0.42 + 1.45 * easeOutCubic(t));
      su.uTime.value = time * 0.55;
      su.uScale.value = ss;
      su.uAlpha.value = Math.min(1, s.age / 0.06) * Math.pow(1 - t, 1.4) * 0.92;
      su.uHeat.value = Math.pow(1 - clamp01(s.age / (s.life * 0.42)), 2.0);
      su.uRough.value = 0.62 + 0.42 * t;
      s.smoke.position.y += dt * s.scale * 0.9;
      s.smoke.rotation.y += dt * 0.25;
    }
  }

  clear() {
    for (const s of this.slots) { s.active = false; s.core.visible = s.smoke.visible = false; }
  }

  dispose() {
    this.geometry.dispose();
    for (const s of this.slots) {
      s.core.material.dispose(); s.smoke.material.dispose();
      s.core.removeFromParent(); s.smoke.removeFromParent();
    }
  }
}

// ---------------------------------------------------------------------------
// リボン（ミサイル煙 / ブレード軌跡）
// ---------------------------------------------------------------------------

class RibbonMesh {
  constructor(maxNodes, material) {
    this.maxNodes = maxNodes;
    const verts = maxNodes * 2;
    this.pos = new Float32Array(verts * 3);
    this.param = new Float32Array(verts * 3); // u, side, alpha
    const geo = new THREE.BufferGeometry();
    this.posAttr = new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage);
    this.paramAttr = new THREE.BufferAttribute(this.param, 3).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', this.posAttr);
    geo.setAttribute('aParam', this.paramAttr);
    const idx = new Uint16Array((maxNodes - 1) * 6);
    for (let i = 0; i < maxNodes - 1; i++) {
      const a = i * 2, o = i * 6;
      idx[o] = a; idx[o + 1] = a + 1; idx[o + 2] = a + 2;
      idx[o + 3] = a + 1; idx[o + 4] = a + 3; idx[o + 5] = a + 2;
    }
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    geo.setDrawRange(0, 0);
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
    this.geometry = geo;
    this.mesh = new THREE.Mesh(geo, material);
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.visible = false;
  }

  setPair(i, ax, ay, az, bx, by, bz, u, alpha) {
    const o = i * 6;
    this.pos[o] = ax; this.pos[o + 1] = ay; this.pos[o + 2] = az;
    this.pos[o + 3] = bx; this.pos[o + 4] = by; this.pos[o + 5] = bz;
    this.param[o] = u; this.param[o + 1] = -1; this.param[o + 2] = alpha;
    this.param[o + 3] = u; this.param[o + 4] = 1; this.param[o + 5] = alpha;
  }

  commit(pairs) {
    if (pairs < 2) { this.mesh.visible = false; this.geometry.setDrawRange(0, 0); return; }
    this.mesh.visible = true;
    this.geometry.setDrawRange(0, (pairs - 1) * 6);
    this.posAttr.addUpdateRange(0, pairs * 6);
    this.paramAttr.addUpdateRange(0, pairs * 6);
    this.posAttr.needsUpdate = true;
    this.paramAttr.needsUpdate = true;
  }

  dispose() { this.geometry.dispose(); this.mesh.removeFromParent(); }
}

function makeRibbonMaterial(additive, headColor, tailColor) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uHead: { value: new THREE.Color(headColor) },
      uTail: { value: new THREE.Color(tailColor) },
      uAlpha: { value: 1 },
      uHeat: { value: 1 },
      uFogColor: { value: new THREE.Color(0x0a0e13) },
      uFogDensity: { value: 0 },
    },
    vertexShader: /* glsl */ `
      attribute vec3 aParam;
      uniform float uFogDensity;
      varying vec3 vParam;
      varying float vFog;
      void main() {
        vParam = aParam;
        vec4 mv = viewMatrix * vec4(position, 1.0);
        float d = length(mv.xyz);
        vFog = exp(-uFogDensity * uFogDensity * d * d);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform vec3 uHead, uTail, uFogColor;
      uniform float uAlpha, uHeat;
      varying vec3 vParam;
      varying float vFog;
      void main() {
        // NOTE: 補間誤差で u が -1e-9 になると pow() が NaN を返し、ブルームで画面全体が死ぬ。
        float u = clamp(vParam.x, 0.0, 1.0);
        float edge = 1.0 - vParam.y * vParam.y;
        edge = pow(max(0.0, edge), 0.75);
        vec3 col = mix(uTail, uHead, pow(u, 2.2));
        float a = vParam.z * edge * uAlpha;
        #ifdef ADDITIVE
          a *= vFog;
          col += uHead * pow(u, 11.0) * 2.0 * uHeat;
          if (a < 0.003) discard;
          gl_FragColor = vec4(col, a);
        #else
          col = mix(uFogColor, col, vFog);
          col += uHead * pow(u, 14.0) * uHeat;
          if (a < 0.004) discard;
          gl_FragColor = vec4(col, a);
        #endif
      }
    `,
    defines: additive ? { ADDITIVE: 1 } : {},
    transparent: true,
    depthWrite: false,
    blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    side: THREE.DoubleSide,
    toneMapped: false,
  });
}

const TRAIL_NODES = 60;
const TRAIL_NODE_LIFE = 3.4;

class TrailSystem {
  /**
   * @param {object} [opts] ミサイル煙（既定）以外の用途（残像など）向けの上書き。
   *   additive, headColor, tailColor, heat, nodeLife, renderOrder, nodes
   */
  constructor(capacity, scene, opts = {}) {
    const {
      additive = false, headColor = 0xffb070, tailColor = 0x3a3d42,
      heat = 3.0, nodeLife = TRAIL_NODE_LIFE, renderOrder = 12, nodes = TRAIL_NODES,
      appendThreshold = 0.9,
    } = opts;
    this.nodeLife = nodeLife;
    this.nodeCount = nodes;
    // ミサイル煙は「0.9 m 動いたら次のノード」で長い尾を安く保つが、
    // 残像のような数フレームだけのゴーストはそれでは点に潰れる。
    // 呼び出し側が 0 を渡せば毎フレーム必ず新ノードを積む（滑らかな短い帯）。
    this.appendThreshold = appendThreshold;
    this.material = makeRibbonMaterial(additive, headColor, tailColor);
    this.material.uniforms.uHeat.value = heat;
    this.slots = [];
    for (let i = 0; i < capacity; i++) {
      const rib = new RibbonMesh(nodes, this.material);
      rib.mesh.renderOrder = renderOrder;
      scene.add(rib.mesh);
      this.slots.push({
        rib, active: false, id: null, alive: false, n: 0,
        nx: new Float32Array(nodes), ny: new Float32Array(nodes), nz: new Float32Array(nodes),
        na: new Float32Array(nodes),
        last: new THREE.Vector3(), seen: 0, width: 0.55,
      });
    }
    this.map = new Map();
  }

  push(id, position, alive, width, time) {
    let s = this.map.get(id);
    if (!s) {
      if (!alive) return null;
      for (const c of this.slots) {
        if (!c.active) { s = c; break; }
      }
      if (!s) return null;
      s.active = true; s.id = id; s.n = 0; s.alive = true;
      s.last.copy(position);
      s.width = width;
      this.map.set(id, s);
      // 先頭ノードを 2 つ置いて長さを確保
      this._append(s, position.x, position.y, position.z);
    }
    s.seen = time;
    s.alive = alive;
    s.width = width;
    if (alive) {
      const d = s.last.distanceTo(position);
      if (d > this.appendThreshold || s.n < 2) {
        this._append(s, position.x, position.y, position.z);
        s.last.copy(position);
      } else if (s.n > 0) {
        // 最新ノードを追従させて先端の途切れを防ぐ
        const i = s.n - 1;
        s.nx[i] = position.x; s.ny[i] = position.y; s.nz[i] = position.z;
      }
    }
    return s;
  }

  _append(s, x, y, z) {
    if (s.n >= this.nodeCount) {
      // 一番古いノードを捨てて詰める
      s.nx.copyWithin(0, 1); s.ny.copyWithin(0, 1); s.nz.copyWithin(0, 1); s.na.copyWithin(0, 1);
      s.n = this.nodeCount - 1;
    }
    const i = s.n++;
    s.nx[i] = x; s.ny[i] = y; s.nz[i] = z;
    s.na[i] = 0;
  }

  update(dt, camera, time) {
    const cam = camera.position;
    for (const s of this.slots) {
      if (!s.active) continue;
      // 呼ばれなくなったら消滅扱い
      if (s.seen < time - 0.25) s.alive = false;

      // ノードの年齢更新 & 期限切れを削除
      let drop = 0;
      for (let i = 0; i < s.n; i++) {
        s.na[i] += dt;
        if (s.na[i] > this.nodeLife) drop = i + 1;
      }
      if (drop > 0) {
        const keep = s.n - drop;
        if (keep <= 0) {
          s.n = 0;
        } else {
          s.nx.copyWithin(0, drop, s.n); s.ny.copyWithin(0, drop, s.n);
          s.nz.copyWithin(0, drop, s.n); s.na.copyWithin(0, drop, s.n);
          s.n = keep;
        }
      }
      if (s.n < 2) {
        if (!s.alive) { s.active = false; this.map.delete(s.id); s.id = null; }
        s.rib.commit(0);
        continue;
      }

      // ジオメトリ構築（カメラ正対リボン）
      const n = s.n;
      for (let i = 0; i < n; i++) {
        const px = s.nx[i], py = s.ny[i], pz = s.nz[i];
        // 接線
        const ia = Math.max(0, i - 1), ib = Math.min(n - 1, i + 1);
        _v0.set(s.nx[ib] - s.nx[ia], s.ny[ib] - s.ny[ia], s.nz[ib] - s.nz[ia]);
        if (_v0.lengthSq() < 1e-8) _v0.set(0, 1, 0);
        _v0.normalize();
        _v1.set(cam.x - px, cam.y - py, cam.z - pz).normalize();
        _v2.crossVectors(_v0, _v1);
        if (_v2.lengthSq() < 1e-8) _v2.set(1, 0, 0); else _v2.normalize();
        const age = s.na[i];
        const at = clamp01(age / this.nodeLife);
        // width 0.42 → 尾で半幅 1.3 m（全幅 2.6 m）。機体全高の 1/4 を超えないこと。
        const w = s.width * (0.5 + at * 2.6);
        // 先端は細く / 尾は薄く
        const headFade = i === n - 1 ? 0.35 : 1;
        const a = Math.pow(1 - at, 1.35) * 0.92 * headFade;
        const u = i / (n - 1);
        s.rib.setPair(i, px - _v2.x * w, py - _v2.y * w, pz - _v2.z * w,
          px + _v2.x * w, py + _v2.y * w, pz + _v2.z * w, u, a);
      }
      s.rib.commit(n);
    }
  }

  clear() {
    for (const s of this.slots) { s.active = false; s.n = 0; s.rib.commit(0); }
    this.map.clear();
  }

  dispose() {
    for (const s of this.slots) s.rib.dispose();
    this.material.dispose();
  }
}

const BLADE_SAMPLES = 26;

class BladeSystem {
  constructor(capacity, scene) {
    this.material = makeRibbonMaterial(true, 0xffffff, 0x3c7cff);
    this.material.uniforms.uHead.value.multiplyScalar(1.5);
    this.material.uniforms.uTail.value.multiplyScalar(0.30);
    this.material.uniforms.uHeat.value = 1.0;
    this.slots = [];
    for (let i = 0; i < capacity; i++) {
      const rib = new RibbonMesh(BLADE_SAMPLES, this.material);
      rib.mesh.renderOrder = 24;
      scene.add(rib.mesh);
      this.slots.push({
        rib, active: false, n: 0, fade: 0, lastProgress: -1, seen: -99,
        a: new Float32Array(BLADE_SAMPLES * 3),
        b: new Float32Array(BLADE_SAMPLES * 3),
        current: false,
      });
    }
    this.active = null;
  }

  begin(time) {
    if (this.active) this.active.current = false;
    for (const s of this.slots) {
      if (!s.active) {
        s.active = true; s.n = 0; s.fade = 1; s.lastProgress = -1; s.current = true; s.seen = time;
        this.active = s;
        return s;
      }
    }
    // 空きが無ければ一番古いものを奪う
    const s = this.slots[0];
    s.n = 0; s.fade = 1; s.lastProgress = -1; s.current = true; s.seen = time;
    this.active = s;
    return s;
  }

  push(s, ax, ay, az, bx, by, bz) {
    if (s.n >= BLADE_SAMPLES) {
      s.a.copyWithin(0, 3); s.b.copyWithin(0, 3);
      s.n = BLADE_SAMPLES - 1;
    }
    const i = s.n++;
    s.a[i * 3] = ax; s.a[i * 3 + 1] = ay; s.a[i * 3 + 2] = az;
    s.b[i * 3] = bx; s.b[i * 3 + 1] = by; s.b[i * 3 + 2] = bz;
  }

  update(dt, time) {
    for (const s of this.slots) {
      if (!s.active) continue;
      if (!s.current || s.seen < time - 0.06) {
        s.fade -= dt * 4.2;
        if (s.fade <= 0) {
          s.active = false; s.current = false; s.rib.commit(0);
          if (this.active === s) this.active = null;
          continue;
        }
      }
      if (s.n < 2) { s.rib.commit(0); continue; }
      const n = s.n;
      for (let i = 0; i < n; i++) {
        const u = i / (n - 1);
        // 先端（最新）が最も明るく太い
        const a = Math.pow(u, 2.8) * s.fade * 0.72;
        s.rib.setPair(i,
          s.a[i * 3], s.a[i * 3 + 1], s.a[i * 3 + 2],
          s.b[i * 3], s.b[i * 3 + 1], s.b[i * 3 + 2],
          u, a);
      }
      s.rib.commit(n);
    }
  }

  clear() {
    for (const s of this.slots) { s.active = false; s.n = 0; s.rib.commit(0); }
    this.active = null;
  }

  dispose() {
    for (const s of this.slots) s.rib.dispose();
    this.material.dispose();
  }
}

// ---------------------------------------------------------------------------
// VFX 本体
// ---------------------------------------------------------------------------

export class VFX {
  /**
   * @param {THREE.Scene} scene
   * @param {import('./materials.js').MaterialLibrary} [materials] 未使用でも可（互換のため受け取る）
   */
  constructor(scene, materials) {
    this.scene = scene;
    this.materials = materials || null;
    this.time = 0;
    this.frameId = 0;
    this._dt = 1 / 60; // 直近フレームの dt（連続エミッタのレート計算に使う）
    this.enabled = true;
    /** 地表の高さ。爆発の地面リングなどに使う。 */
    this.groundY = 0;

    this.atlas = makeAtlas(1024);

    this.fire = new ParticleSystem(FIRE_CAPACITY, this.atlas, true);
    this.smoke = new ParticleSystem(SMOKE_CAPACITY, this.atlas, false);
    this.flares = new FlareSystem(FLARE_CAPACITY);
    this.plumes = new PlumeSystem(PLUME_CAPACITY);
    scene.add(this.fire.mesh, this.smoke.mesh, this.flares.mesh, this.plumes.mesh, this.plumes.glowMesh);

    this.fireballs = new FireballSystem(FIREBALL_CAPACITY, scene);
    this.trails = new TrailSystem(TRAIL_CAPACITY, scene);
    // クイックブースト/オーバーブースト用の残像リボン（機体ルートに追従）。
    // ミサイル煙(trails)とは別マテリアル（加算・水色）にして、専用の
    // 短い nodeLife で「2〜3 フレームのゴースト」だけ残す。
    this.afterimages = new TrailSystem(AFTERIMAGE_CAPACITY, scene, {
      additive: true, headColor: 0xd8f4ff, tailColor: 0x1c3550, heat: 4.5,
      // nodeLife ≒ 3〜4 フレーム分（60fps 基準）。それより長いとただの短い煙尾になる。
      nodeLife: 0.07, renderOrder: 13, nodes: 8, appendThreshold: 0,
    });
    // レビュー観点の検証で判明: hex 色のままだと 1.0 が上限で、他のエフェクト
    // （推進炎・QB閃光など）のような HDR の輝きにならずブルームにも拾われない。
    // ここだけ明るさを底上げして、機体自身の奥行きに埋もれても視認できるようにする。
    this.afterimages.material.uniforms.uHead.value.multiplyScalar(2.6);
    this.afterimages.material.uniforms.uTail.value.multiplyScalar(1.8);
    this.blades = new BladeSystem(BLADE_CAPACITY, scene);

    // 爆発のステージ管理（プール済み）
    this.explosions = [];
    for (let i = 0; i < 10; i++) {
      this.explosions.push({
        active: false, t: 0, life: 0, scale: 1, emit: 0,
        pos: new THREE.Vector3(), stage: 0, pal: null,
      });
    }

    // パレットキャッシュ
    this._palettes = new Map();
    for (const [k, v] of Object.entries(PALETTE_DEFS)) {
      this._palettes.set(k, {
        core: new THREE.Color(v.core), mid: new THREE.Color(v.mid),
        outer: new THREE.Color(v.outer), spark: new THREE.Color(v.spark),
      });
    }
    this._defaultPalette = this._palettes.get('player');
    this._firePalette = this._palettes.get('fire');
  }

  // ------------------------------------------------------------------ utils

  /** 名前 / オブジェクト / 色 のいずれでも受け取れるパレット解決。 */
  palette(p) {
    if (!p) return this._defaultPalette;
    if (typeof p === 'string') return this._palettes.get(p) || this._defaultPalette;
    let cached = this._palettes.get(p);
    if (cached) return cached;
    if (typeof p === 'number' || p.isColor) {
      // 数値 hex（main.js の PLAYER_PLUME, weapons.js の spec.color,
      // boss.js の 0xff3560 など）は全部ここに来る。以前は下の object 分岐に
      // 落ちて p.mid が undefined → 既定のシアンに潰れ、爆発も敵弾も同じ色だった。
      const base = p.isColor ? p.clone() : new THREE.Color(p);
      cached = {
        core: new THREE.Color(1, 1, 1).lerp(base, 0.25),
        mid: base,
        outer: base.clone().multiplyScalar(0.55),
        spark: base.clone().lerp(new THREE.Color(1, 1, 1), 0.4),
      };
    } else {
      const c = (v, d) => (v === undefined ? new THREE.Color(d) : (v.isColor ? v.clone() : new THREE.Color(v)));
      const mid = c(p.mid, 0x9fe8ff);
      cached = {
        core: c(p.core, 0xffffff),
        mid,
        outer: p.outer !== undefined ? c(p.outer) : mid.clone().multiplyScalar(0.5),
        spark: p.spark !== undefined ? c(p.spark) : mid.clone().lerp(new THREE.Color(1, 1, 1), 0.45),
      };
    }
    this._palettes.set(p, cached);
    return cached;
  }

  /** 負荷に応じたスポーン数のスケール（graceful degradation）。 */
  _scaleCount(n, sys) {
    const load = sys.load;
    if (load < 0.62) return Math.min(n, sys.capacity - sys.count);
    const k = 1 - (load - 0.62) / 0.38;
    return Math.max(1, Math.min(Math.floor(n * Math.max(0.12, k)), sys.capacity - sys.count));
  }

  // -------------------------------------------------------------- thruster

  /**
   * 持続する推進炎。毎フレーム、点火中のノズルごとに呼ぶこと。
   * @param {THREE.Object3D} node   ノズルの Object3D（ワールド行列が最新であること）
   * @param {THREE.Vector3}  dir    ノズルのローカル排気方向（node のワールド回転を掛けて使う）
   * @param {number} intensity      0..1（オーバーブースト時は 1.4 くらいまで可）
   * @param {number} radius         ノズル半径 [m]
   * @param {string|object} palette
   */
  thruster(node, dir, intensity, radius = 0.5, palette) {
    if (!this.enabled || !node) return;
    const inten = clamp(intensity || 0, 0, 1.6);
    const slot = this.plumes.acquire(node);
    if (!slot) return;
    slot.frame = this.frameId;
    if (inten <= 0.002) {
      slot.intensity += (0 - slot.intensity) * Math.min(1, 0.5);
      return;
    }

    node.getWorldPosition(slot.pos);
    node.getWorldQuaternion(_q0);
    if (dir) _v0.copy(dir).applyQuaternion(_q0);
    else _v0.set(0, 0, 1).applyQuaternion(_q0);
    if (_v0.lengthSq() < 1e-8) _v0.set(0, -1, 0);
    _v0.normalize();
    slot.quat.setFromUnitVectors(UNIT_Z, _v0);

    // レビュー指摘 #2: idle と boost の見た目が「同一」だった。低出力域を
    // 潰し高出力域を伸ばす非線形カーブに加え、アイドル(概ね thrusterMain
    // ≈0.06〜0.22 の領域)だけ複数周波数のジッタを載せて「消えかけのパイロット
    // 炎」にする。0.22 以上（通常ブースト以上）ではジッタは 0 になり安定する。
    const idleT = clamp01(1 - inten / 0.22);
    const jitter = idleT * (
      0.50 * Math.sin(this.time * 23.0 + slot.seed * 11.0) +
      0.32 * Math.sin(this.time * 71.0 + slot.seed * 3.7) +
      0.22 * Math.sin(this.time * 137.0 + slot.seed * 5.3)
    );
    const flick = 0.94 + 0.06 * Math.sin(this.time * 47 + slot.seed * 9);
    slot.intensity = clamp01(inten * flick * (1 + jitter * 0.55));
    slot.radius = radius;
    // 長さは急峻な非線形にする: アイドルはノズルからほぼ出ない種火、
    // 通常ブーストで一気に伸び、OB では暴力的に長い柱になる。
    //   inten 0.06(接地アイドル) → len ≈ radius*1.4（種火）
    //   inten 0.62(通常ブースト) → len ≈ radius*14.7（全高の半分近く）
    //   inten 1.0 (OB)          → len ≈ radius*29（暴力的）
    slot.len = radius * (1.0 + 28.0 * Math.pow(Math.min(inten, 1.4), 1.5));

    const pal = this.palette(palette);
    slot.core.copy(pal.core);
    slot.mid.copy(pal.mid);
    slot.outer.copy(pal.outer);

    // 高出力時にだけ火の粉と陽炎を流す
    if (inten > 0.55) {
      slot.emit += (inten - 0.5) * 70 * this._dt; // 秒あたりのレート
      const nEmit = Math.floor(slot.emit);
      slot.emit -= nEmit;
      const count = this._scaleCount(nEmit, this.fire);
      for (let i = 0; i < count; i++) {
        const s = resetSpawn();
        const spd = slot.len * (1.4 + rng() * 1.4);
        coneDir(_v1, _v0.x, _v0.y, _v0.z, 0.16);
        s.x = slot.pos.x + _v0.x * radius * 0.6;
        s.y = slot.pos.y + _v0.y * radius * 0.6;
        s.z = slot.pos.z + _v0.z * radius * 0.6;
        s.vx = _v1.x * spd; s.vy = _v1.y * spd; s.vz = _v1.z * spd;
        s.life = 0.10 + rng() * 0.18;
        s.size0 = radius * (0.12 + rng() * 0.18);
        s.size1 = s.size0 * 0.3;
        s.stretch = 0.016;
        s.aligned = 1;
        s.aspect = 1.2;
        s.drag = 3.2;
        s.tile = TILE.SPARK;
        s.alpha = 0.9;
        s.fadePow = 1.1;
        setC0(s, pal.core, 5.0);
        setC1(s, pal.mid, 1.4);
        this.fire.spawn(s);
      }
    }
  }

  // ------------------------------------------------------------ quick boost

  /**
   * クイックブーストの噴射閃光。
   *
   * ゲームプレイ尺度での設計（全高 11.5 m の NEXT を基準・カメラは 27〜40 m 後方）:
   *   - 一番大きい要素でも直径 10 m 弱（機体全高の 0.9 倍）。芯は 3 m。機体を隠さない。
   *   - 閃光の寿命は 0.085〜0.15 s。火花だけが 0.44 s まで尾を引いて速度感を作る。
   *   - 明るさは「白熱コア（小・短）→ 有色ミッド（中）→ 暗い外郭リング（大）」の
   *     三層構造で内部に持たせる。ブルームのにじみには頼らない。
   *   - 呼び出し側は機体原点（＝両足の接地中心）を渡してくるので、
   *     ここでブースタパックの高さまで持ち上げる。足元で光らせると脚が溶ける。
   *
   * @param {THREE.Vector3} position  機体の基準位置（原点＝両足の接地中心）
   * @param {THREE.Vector3} direction ダッシュ方向（プルームはこの逆方向へ伸びる）
   */
  quickBoostFlare(position, direction, palette) {
    if (!this.enabled) return;
    const pal = this.palette(palette);
    _v0.copy(direction || UNIT_Z);
    if (_v0.lengthSq() < 1e-8) _v0.set(0, 0, 1);
    _v0.normalize();
    const back = _v1.copy(_v0).multiplyScalar(-1);

    // ブースタパック（コア背面 ≒ 全高の 48%）へ持ち上げ、少し後方へ逃がす。
    const ox = position.x + back.x * 1.1;
    const oy = position.y + QB_RISE + back.y * 1.1;
    const oz = position.z + back.z * 1.1;

    // --- 1. 進行方向に垂直な衝撃波リング -----------------------------------
    // 仕様: QB は「決め絵」。寿命は 0.35 s 前後、リング直径は機体全高を超える
    // （14 m ≒ MECH_H * 1.2）。ここを詰めすぎると 60fps で 6 フレームしか映らず
    // 実プレイでは存在に気付けない。前詰めカーブ（fadePow 1.8）で「速い」印象を作る。
    _q0.setFromUnitVectors(UNIT_Z, _v0);
    let f = resetFlare();
    f.type = FLARE.RING;
    f.x = ox; f.y = oy; f.z = oz;
    f.qx = _q0.x; f.qy = _q0.y; f.qz = _q0.z; f.qw = _q0.w;
    f.size0 = 0.8; f.size1 = 7.0; f.sizeEase = 0;
    f.life = 0.30; f.alpha = 2.6; f.fadePow = 1.8;
    f.p0 = 0.50; f.p1 = 0.30; f.p2 = 0.9;
    f.q0 = 0.90; f.q1 = 0.030; f.q2 = 0.0;
    _col.copy(pal.mid).lerp(pal.core, 0.22);
    f.r = _col.r * 5.4; f.g = _col.g * 5.4; f.b = _col.b * 5.4;
    this.flares.spawn(f);

    // 2 枚目：外へ抜けていく極薄のリング（直径 9.6 m・輪郭だけ残す）
    f = resetFlare();
    f.type = FLARE.RING;
    f.x = ox + back.x * 0.7; f.y = oy + back.y * 0.7; f.z = oz + back.z * 0.7;
    f.qx = _q0.x; f.qy = _q0.y; f.qz = _q0.z; f.qw = _q0.w;
    f.size0 = 0.5; f.size1 = 8.2;
    f.life = 0.24; f.alpha = 1.5; f.fadePow = 2.6;
    f.p0 = 0.5; f.p1 = 0.30; f.p2 = 0.0;
    f.q0 = 0.90; f.q1 = 0.055; f.q2 = 0.0;
    f.r = pal.outer.r * 5.5; f.g = pal.outer.g * 5.5; f.b = pal.outer.b * 5.5;
    this.flares.spawn(f);

    // --- 2. 白熱コア（直径 2.9 m・0.085 s で消える）--------------------------
    f = resetFlare();
    f.type = FLARE.GLOW;
    f.x = ox; f.y = oy; f.z = oz;
    f.size0 = 1.7; f.size1 = 0.5; f.sizeEase = 1;
    f.life = 0.13; f.alpha = 2.9; f.fadePow = 2.2;
    f.r = pal.core.r * 12; f.g = pal.core.g * 12; f.b = pal.core.b * 12;
    this.flares.spawn(f);

    // --- 3. 有色ミッド（コアの外側。彩度と“熱さ”を担当）---------------------
    f = resetFlare();
    f.type = FLARE.GLOW;
    f.x = ox + back.x * 0.6; f.y = oy + back.y * 0.6; f.z = oz + back.z * 0.6;
    f.size0 = 3.0; f.size1 = 1.1; f.sizeEase = 1;
    f.life = 0.16; f.alpha = 1.9; f.fadePow = 2.1;
    f.r = pal.mid.r * 3.4; f.g = pal.mid.g * 3.4; f.b = pal.mid.b * 3.4;
    this.flares.spawn(f);

    // --- 4. 引き伸ばされたプルーム本体（最長でも 4 m 程度）-------------------
    for (let i = 0; i < 4; i++) {
      const s = resetSpawn();
      const spread = 0.045 + i * 0.045;
      coneDir(_v2, back.x, back.y, back.z, spread);
      const dist = 0.4 + i * 0.95;
      s.x = ox + back.x * dist;
      s.y = oy + back.y * dist;
      s.z = oz + back.z * dist;
      const spd = 28 - i * 4.5;
      s.vx = _v2.x * spd; s.vy = _v2.y * spd; s.vz = _v2.z * spd;
      s.life = 0.10 + i * 0.025;
      s.size0 = 0.58 + i * 0.22;
      s.size1 = 0.22 + i * 0.14;
      s.aspect = 2.5 + i * 0.4;
      s.stretch = 0.055;
      s.aligned = 1;
      s.drag = 7.0;
      s.tile = i < 2 ? TILE.GLOW : TILE.SMOKE_A;
      s.alpha = i < 2 ? 0.95 : 0.5;
      s.fadePow = 1.7;
      s.fadeIn = 0.004;
      setC0(s, i < 2 ? pal.core : pal.mid, i < 2 ? 9.5 : 3.6);
      setC1(s, pal.outer, 0.8);
      s.cPow = 0.7;
      this.fire.spawn(s);
    }

    // --- 5. 火花と燃え殻（速度感の主役。細いので白飛びしない）----------------
    const nSparks = this._scaleCount(42, this.fire);
    for (let i = 0; i < nSparks; i++) {
      const s = resetSpawn();
      coneDir(_v2, back.x, back.y, back.z, 0.42 + rng() * 0.42);
      const spd = 15 + rng() * 44;
      s.x = ox + back.x * 0.5;
      s.y = oy + back.y * 0.5;
      s.z = oz + back.z * 0.5;
      s.vx = _v2.x * spd; s.vy = _v2.y * spd; s.vz = _v2.z * spd;
      s.life = 0.17 + rng() * 0.36;
      s.size0 = 0.09 + rng() * 0.13;
      s.size1 = s.size0 * 0.25;
      s.aspect = 1.5;
      s.stretch = 0.036;
      s.aligned = 1;
      s.drag = 2.6;
      s.grav = 6;
      s.tile = rng() < 0.72 ? TILE.SPARK : TILE.EMBER;
      s.alpha = 1.0;
      s.fadePow = 1.3;
      setC0(s, pal.core, 13.0);
      setC1(s, pal.spark, 2.0);
      s.cPow = 0.55;
      this.fire.spawn(s);
    }

    // --- 6. 薄い煙の置き土産 --------------------------------------------------
    const nPuff = this._scaleCount(5, this.smoke);
    for (let i = 0; i < nPuff; i++) {
      const s = resetSpawn();
      coneDir(_v2, back.x, back.y, back.z, 0.6);
      const spd = 3 + rng() * 8;
      s.x = ox + back.x * (0.6 + rng() * 2);
      s.y = oy + back.y * (0.6 + rng() * 2) + rng() * 0.5;
      s.z = oz + back.z * (0.6 + rng() * 2);
      s.vx = _v2.x * spd; s.vy = _v2.y * spd + 0.8; s.vz = _v2.z * spd;
      s.life = 0.6 + rng() * 0.6;
      s.size0 = 0.5; s.size1 = 2.2 + rng() * 1.2;
      s.drag = 2.4;
      s.rotV = (rng() - 0.5) * 2.2;
      s.tile = rng() < 0.5 ? TILE.SMOKE_A : TILE.SMOKE_B;
      s.alpha = 0.20;
      s.fadePow = 1.6;
      s.fadeIn = 0.05;
      setC0(s, pal.mid, 0.26);
      setC1(s, pal.outer, 0.05);
      this.smoke.spawn(s);
    }
  }

  // ---------------------------------------------------------------- tracer

  /**
   * 高速弾のトレーサ。from から to へ飛ぶ光条を撃つ。
   * @param {THREE.Vector3} from
   * @param {THREE.Vector3} to
   * @param {number} thickness 芯の太さ [m]（既定 0.22）
   */
  tracer(from, to, palette, thickness = 0.22) {
    if (!this.enabled) return;
    const pal = this.palette(palette);
    _v0.copy(to).sub(from);
    const dist = Math.min(_v0.length(), 1400);
    if (dist < 0.02) return;
    _v0.normalize();
    const speed = clamp(dist / 0.32, 200, 560);
    const life = dist / speed;

    // 300 m 先を横切っても「太い白ソーセージ」にならないこと。
    // 幅は 3 層とも thickness 基準で細く保ち、長さ（stretch）で存在感を出す。
    // 既定 thickness 0.22 → 芯 0.29 m 幅 / 中間 0.70 m / 外郭 1.32 m。
    // 全長は速度整列で 900 m/s * stretch。

    // 芯：白熱した細い棒（幅は絶対に太らせない）
    // レビュー指摘 #4: 300 m 先では 0.22 m の芯が 1 px 未満に潰れて消える。
    // minPx で画面空間の最小半径を確保し、明るい頭 + 薄く広い尾で速度感を保つ。
    let s = resetSpawn();
    s.x = from.x; s.y = from.y; s.z = from.z;
    s.vx = _v0.x * speed; s.vy = _v0.y * speed; s.vz = _v0.z * speed;
    s.life = life;
    s.size0 = thickness * 1.3; s.size1 = thickness * 1.0;
    s.aspect = 2.0;
    s.stretch = 0.024;
    s.aligned = 1;
    s.tile = TILE.GLOW;
    s.alpha = 1.0; s.fadePow = 0.35; s.fadeIn = 0.001;
    s.minPx = 1.1;
    setC0(s, pal.core, 12);
    setC1(s, pal.core, 9);
    this.fire.spawn(s);

    // 後光：有色の中間層。芯より一回り太く、長い
    s = resetSpawn();
    s.x = from.x; s.y = from.y; s.z = from.z;
    s.vx = _v0.x * speed; s.vy = _v0.y * speed; s.vz = _v0.z * speed;
    s.life = life;
    s.size0 = thickness * 3.2; s.size1 = thickness * 2.4;
    s.aspect = 1.6;
    s.stretch = 0.033;
    s.aligned = 1;
    s.tile = TILE.GLOW;
    s.alpha = 0.42; s.fadePow = 0.5; s.fadeIn = 0.001;
    s.minPx = 1.8;
    setC0(s, pal.mid, 3.2);
    setC1(s, pal.outer, 1.5);
    this.fire.spawn(s);

    // 陽炎：暗い外郭。広いが極端に薄いので白飛びに寄与しない
    s = resetSpawn();
    s.x = from.x; s.y = from.y; s.z = from.z;
    s.vx = _v0.x * speed; s.vy = _v0.y * speed; s.vz = _v0.z * speed;
    s.life = life;
    s.size0 = thickness * 6.0; s.size1 = thickness * 5.0;
    s.aspect = 1.1;
    s.stretch = 0.038;
    s.aligned = 1;
    s.tile = TILE.SMOKE_B;
    s.alpha = 0.13; s.fadePow = 0.7; s.fadeIn = 0.001;
    s.minPx = 2.4;
    setC0(s, pal.outer, 1.0);
    setC1(s, pal.outer, 0.45);
    this.fire.spawn(s);

    // 通過痕：数個の小さな余韻を弾道上に置く
    const marks = this._scaleCount(4, this.fire);
    for (let i = 0; i < marks; i++) {
      const t = (i + 0.5) / marks;
      const mk = resetSpawn();
      mk.x = from.x + _v0.x * dist * t;
      mk.y = from.y + _v0.y * dist * t;
      mk.z = from.z + _v0.z * dist * t;
      mk.vx = _v0.x * 2; mk.vy = _v0.y * 2 + 0.6; mk.vz = _v0.z * 2;
      mk.life = 0.10 + rng() * 0.14;
      mk.size0 = thickness * 1.4; mk.size1 = thickness * 3.5;
      mk.tile = TILE.SOFT;
      mk.alpha = 0.12; mk.fadePow = 1.6;
      setC0(mk, pal.mid, 1.5);
      setC1(mk, pal.outer, 0.3);
      this.fire.spawn(mk);
    }
  }

  // ---------------------------------------------------------- muzzle flash

  /**
   * マズルフラッシュ。短く鋭い非対称の閃光 + 放射スパイク + 残る煙。
   * @param {THREE.Vector3} position
   * @param {THREE.Vector3} direction 銃口方向（+Z 側）
   * @param {number} scale 1 = ライフル
   */
  muzzleFlash(position, direction, scale = 1, palette) {
    if (!this.enabled) return;
    const pal = this.palette(palette || 'fire');
    _v0.copy(direction || UNIT_Z);
    if (_v0.lengthSq() < 1e-8) _v0.set(0, 0, 1);
    _v0.normalize();

    // 星形スパイク（ビルボード・非対称）
    let f = resetFlare();
    f.type = FLARE.SPIKES;
    f.x = position.x + _v0.x * scale * 0.4;
    f.y = position.y + _v0.y * scale * 0.4;
    f.z = position.z + _v0.z * scale * 0.4;
    // scale はライフルで約 1.25。星形は直径 scale*4.4 ≒ 5.5 m（機体全高の半分弱）。
    // カメラは 30 m 後方にいるので、これ以下だと画面上 30 px 未満になり発砲が読めない。
    f.size0 = scale * 1.25; f.size1 = scale * 2.2; f.sizeEase = 0;
    // レビュー指摘: 短命すぎると低 fps 時に 1 フレームも生き残れない。
    // 最低 3 フレーム分は確実に描画されるよう少し延ばす。
    f.life = 0.10; f.alpha = 5.0; f.fadePow = 1.5;
    f.spin = rng() * TAU;
    _col.copy(pal.core).lerp(pal.mid, 0.3);
    f.r = _col.r * 9.0; f.g = _col.g * 9.0; f.b = _col.b * 9.0;
    this.flares.spawn(f);

    // 芯のグロー（直径 scale*1.9 ≒ 2.7 m。銃口だけを白熱させる）
    f = resetFlare();
    f.type = FLARE.GLOW;
    f.x = position.x + _v0.x * scale * 0.5;
    f.y = position.y + _v0.y * scale * 0.5;
    f.z = position.z + _v0.z * scale * 0.5;
    f.size0 = scale * 0.85; f.size1 = scale * 1.45;
    f.life = 0.125; f.alpha = 4.4; f.fadePow = 2.1;
    f.r = pal.core.r * 10; f.g = pal.core.g * 10; f.b = pal.core.b * 10;
    this.flares.spawn(f);

    // 有色ミッド（コアの外を一回り。彩度を出しつつ白飛びさせない）
    f = resetFlare();
    f.type = FLARE.GLOW;
    f.x = position.x + _v0.x * scale * 0.7;
    f.y = position.y + _v0.y * scale * 0.7;
    f.z = position.z + _v0.z * scale * 0.7;
    f.size0 = scale * 1.15; f.size1 = scale * 0.5; f.sizeEase = 1;
    f.life = 0.10; f.alpha = 1.0; f.fadePow = 2.0;
    f.r = pal.mid.r * 4.0; f.g = pal.mid.g * 4.0; f.b = pal.mid.b * 4.0;
    this.flares.spawn(f);

    // 銃口から吹く炎（速度整列した細長い板）
    for (let i = 0; i < 3; i++) {
      const s = resetSpawn();
      coneDir(_v1, _v0.x, _v0.y, _v0.z, 0.07 + i * 0.06);
      s.x = position.x + _v0.x * scale * (0.3 + i * 0.35);
      s.y = position.y + _v0.y * scale * (0.3 + i * 0.35);
      s.z = position.z + _v0.z * scale * (0.3 + i * 0.35);
      const spd = 22 - i * 5;
      s.vx = _v1.x * spd; s.vy = _v1.y * spd; s.vz = _v1.z * spd;
      s.life = 0.06 + i * 0.02;
      s.size0 = scale * (0.42 + i * 0.28);
      s.size1 = scale * (0.20 + i * 0.30);
      s.aspect = 3.2 - i * 0.7;
      s.stretch = 0.04;
      s.aligned = 1;
      s.drag = 8;
      s.tile = TILE.GLOW;
      s.alpha = 1.0; s.fadePow = 1.3; s.fadeIn = 0.002;
      setC0(s, pal.core, 9 - i * 2);
      setC1(s, pal.mid, 2.0);
      s.cPow = 0.6;
      this.fire.spawn(s);
    }

    // 火花
    const nSparks = this._scaleCount(Math.round(11 * scale), this.fire);
    for (let i = 0; i < nSparks; i++) {
      const s = resetSpawn();
      coneDir(_v1, _v0.x, _v0.y, _v0.z, 0.42);
      const spd = 14 + rng() * 40;
      s.x = position.x + _v0.x * scale * 0.5;
      s.y = position.y + _v0.y * scale * 0.5;
      s.z = position.z + _v0.z * scale * 0.5;
      s.vx = _v1.x * spd; s.vy = _v1.y * spd; s.vz = _v1.z * spd;
      s.life = 0.10 + rng() * 0.26;
      s.size0 = scale * (0.035 + rng() * 0.055);
      s.size1 = s.size0 * 0.3;
      s.stretch = 0.013; s.aligned = 1; s.aspect = 1.4;
      s.drag = 4.5; s.grav = 11;
      s.tile = TILE.SPARK;
      s.alpha = 1; s.fadePow = 1.1;
      setC0(s, pal.core, 7);
      setC1(s, pal.spark, 1.2);
      this.fire.spawn(s);
    }

    // 漂う硝煙
    const nPuff = this._scaleCount(Math.round(6 * scale), this.smoke);
    for (let i = 0; i < nPuff; i++) {
      const s = resetSpawn();
      coneDir(_v1, _v0.x, _v0.y, _v0.z, 0.65);
      const spd = 2.5 + rng() * 7;
      s.x = position.x + _v0.x * scale * (0.5 + rng());
      s.y = position.y + _v0.y * scale * (0.5 + rng());
      s.z = position.z + _v0.z * scale * (0.5 + rng());
      s.vx = _v1.x * spd; s.vy = _v1.y * spd + 0.5; s.vz = _v1.z * spd;
      s.life = 0.9 + rng() * 0.9;
      s.size0 = scale * 0.35; s.size1 = scale * (1.7 + rng() * 1.2);
      s.drag = 2.0; s.turb = 0.35;
      s.rotV = (rng() - 0.5) * 1.4;
      s.tile = rng() < 0.5 ? TILE.SMOKE_A : TILE.SMOKE_B;
      s.alpha = 0.36; s.fadePow = 1.5; s.fadeIn = 0.05;
      setC0(s, pal.mid, 0.30);
      _col.setRGB(0.10, 0.10, 0.11);
      setC1(s, _col, 1);
      this.smoke.spawn(s);
    }
  }

  // ---------------------------------------------------------------- impact

  /**
   * 着弾エフェクト。
   * @param {THREE.Vector3} position
   * @param {THREE.Vector3} normal 面法線（無ければ +Y 扱い）
   * @param {number} scale
   * @param {'metal'|'concrete'|'shield'} kind
   */
  impact(position, normal, scale = 1, kind = 'metal') {
    if (!this.enabled) return;
    _v0.copy(normal || new THREE.Vector3(0, 1, 0));
    if (_v0.lengthSq() < 1e-8) _v0.set(0, 1, 0);
    _v0.normalize();
    _q0.setFromUnitVectors(UNIT_Z, _v0);
    const bounceY = position.y > 2.5 ? this.groundY : position.y;

    if (kind === 'shield') return this._impactShield(position, scale, bounceY);
    if (kind === 'concrete') return this._impactConcrete(position, scale, bounceY);
    return this._impactMetal(position, scale, bounceY);
  }

  _impactMetal(position, scale, bounceY) {
    const pal = this._firePalette;
    // 熱デカール（面に貼る）+ 芯の閃光
    let f = resetFlare();
    f.type = FLARE.DISC;
    f.x = position.x + _v0.x * 0.05; f.y = position.y + _v0.y * 0.05; f.z = position.z + _v0.z * 0.05;
    f.qx = _q0.x; f.qy = _q0.y; f.qz = _q0.z; f.qw = _q0.w;
    // scale 1.1 = ライフル 1 発。全高 11.5 m の機体に対して直径 2〜4 m に収める。
    f.size0 = scale * 0.45; f.size1 = scale * 1.1;
    f.life = 0.14; f.alpha = 3.2; f.fadePow = 2.4;
    f.r = 9.0; f.g = 6.2; f.b = 3.0;
    this.flares.spawn(f);

    f = resetFlare();
    f.type = FLARE.GLOW;
    f.x = position.x; f.y = position.y; f.z = position.z;
    f.size0 = scale * 0.85; f.size1 = scale * 0.28; f.sizeEase = 1;
    f.life = 0.10; f.alpha = 3.6; f.fadePow = 2.0;
    f.r = 10.0; f.g = 8.4; f.b = 5.6;
    this.flares.spawn(f);

    // リング
    f = resetFlare();
    f.type = FLARE.RING;
    f.x = position.x + _v0.x * 0.08; f.y = position.y + _v0.y * 0.08; f.z = position.z + _v0.z * 0.08;
    f.qx = _q0.x; f.qy = _q0.y; f.qz = _q0.z; f.qw = _q0.w;
    f.size0 = scale * 0.3; f.size1 = scale * 1.7;
    f.life = 0.20; f.alpha = 1.5; f.fadePow = 2.2;
    f.p0 = 0.5; f.p1 = 0.3; f.p2 = 0.6;
    f.q0 = 0.88; f.q1 = 0.06; f.q2 = 0;
    f.r = 6.0; f.g = 4.0; f.b = 1.8;
    this.flares.spawn(f);

    // 跳ねる火花
    const n = this._scaleCount(Math.round(26 * scale), this.fire);
    for (let i = 0; i < n; i++) {
      const s = resetSpawn();
      coneDir(_v1, _v0.x, _v0.y, _v0.z, 0.95);
      const spd = 5 + rng() * 20 * scale;
      s.x = position.x; s.y = position.y; s.z = position.z;
      s.vx = _v1.x * spd; s.vy = _v1.y * spd; s.vz = _v1.z * spd;
      s.life = 0.22 + rng() * 0.7;
      s.size0 = scale * (0.028 + rng() * 0.055);
      s.size1 = s.size0 * 0.3;
      s.stretch = 0.013; s.aligned = 1; s.aspect = 1.5;
      s.drag = 2.6; s.grav = 26;
      s.bounce = 1; s.bounceY = bounceY;
      s.tile = rng() < 0.75 ? TILE.SPARK : TILE.EMBER;
      s.alpha = 1; s.fadePow = 1.0;
      setC0(s, pal.core, 8.0);
      setC1(s, pal.outer, 0.9);
      s.cPow = 0.5;
      this.fire.spawn(s);
    }

    // 溶けた飛沫（大きめのゆっくりした粒）
    const m = this._scaleCount(Math.round(6 * scale), this.fire);
    for (let i = 0; i < m; i++) {
      const s = resetSpawn();
      coneDir(_v1, _v0.x, _v0.y, _v0.z, 0.7);
      const spd = 3 + rng() * 10;
      s.x = position.x; s.y = position.y; s.z = position.z;
      s.vx = _v1.x * spd; s.vy = _v1.y * spd; s.vz = _v1.z * spd;
      s.life = 0.4 + rng() * 0.5;
      s.size0 = scale * (0.07 + rng() * 0.12); s.size1 = s.size0 * 0.35;
      s.grav = 20; s.drag = 1.2;
      s.stretch = 0.010; s.aligned = 1; s.aspect = 1.4;
      s.tile = TILE.GLOW;
      s.alpha = 0.9; s.fadePow = 1.8;
      setC0(s, pal.mid, 3.6);
      setC1(s, pal.outer, 0.4);
      this.fire.spawn(s);
    }

    // 薄い黒煙
    const p = this._scaleCount(Math.round(4 * scale), this.smoke);
    for (let i = 0; i < p; i++) {
      const s = resetSpawn();
      coneDir(_v1, _v0.x, _v0.y, _v0.z, 0.8);
      s.x = position.x; s.y = position.y; s.z = position.z;
      const spd = 1.5 + rng() * 4;
      s.vx = _v1.x * spd; s.vy = _v1.y * spd + 1.2; s.vz = _v1.z * spd;
      s.life = 0.8 + rng() * 0.8;
      s.size0 = scale * 0.4; s.size1 = scale * (2.2 + rng() * 1.6);
      s.drag = 2.2; s.rotV = (rng() - 0.5) * 2;
      s.tile = TILE.SMOKE_B;
      s.alpha = 0.28; s.fadePow = 1.6; s.fadeIn = 0.04;
      _col.setRGB(0.4, 0.22, 0.10); setC0(s, _col, 1);
      _col.setRGB(0.07, 0.07, 0.08); setC1(s, _col, 1);
      this.smoke.spawn(s);
    }
  }

  _impactConcrete(position, scale, bounceY) {
    // 粉塵の広がり
    let f = resetFlare();
    f.type = FLARE.GLOW;
    f.x = position.x; f.y = position.y; f.z = position.z;
    f.size0 = scale * 0.6; f.size1 = scale * 0.22; f.sizeEase = 1;
    f.life = 0.08; f.alpha = 1.6; f.fadePow = 2.4;
    f.r = 4.0; f.g = 3.3; f.b = 2.4;
    this.flares.spawn(f);

    const dust = this._scaleCount(Math.round(20 * scale), this.smoke);
    for (let i = 0; i < dust; i++) {
      const s = resetSpawn();
      coneDir(_v1, _v0.x, _v0.y, _v0.z, 1.15);
      const spd = 3 + rng() * 16 * scale;
      s.x = position.x + _v1.x * 0.2; s.y = position.y + _v1.y * 0.2; s.z = position.z + _v1.z * 0.2;
      s.vx = _v1.x * spd; s.vy = _v1.y * spd + 1.5; s.vz = _v1.z * spd;
      // scale は着弾 1 / 着地 1.2〜3.2。着地でも粉塵の塊が 6 m を超えないように。
      s.life = 1.1 + rng() * 1.5;
      s.size0 = scale * (0.28 + rng() * 0.35);
      s.size1 = scale * (1.5 + rng() * 1.6);
      s.drag = 2.6; s.grav = 1.2; s.turb = 0.5;
      s.rotV = (rng() - 0.5) * 1.8;
      s.tile = rng() < 0.5 ? TILE.SMOKE_A : TILE.SMOKE_B;
      s.alpha = 0.30; s.fadePow = 1.7; s.fadeIn = 0.03 + rng() * 0.14;
      _col.setRGB(0.30, 0.285, 0.265); setC0(s, _col, 1);
      _col.setRGB(0.10, 0.098, 0.095); setC1(s, _col, 1);
      this.smoke.spawn(s);
    }

    // 破片チャンク
    const chunks = this._scaleCount(Math.round(16 * scale), this.smoke);
    for (let i = 0; i < chunks; i++) {
      const s = resetSpawn();
      coneDir(_v1, _v0.x, _v0.y, _v0.z, 0.9);
      const spd = 7 + rng() * 26 * scale;
      s.x = position.x; s.y = position.y; s.z = position.z;
      s.vx = _v1.x * spd; s.vy = _v1.y * spd + 2; s.vz = _v1.z * spd;
      s.life = 1.0 + rng() * 1.4;
      s.size0 = scale * (0.09 + rng() * 0.20);
      s.size1 = s.size0;
      s.grav = 26; s.drag = 0.25;
      s.bounce = 1; s.bounceY = bounceY;
      s.rotV = (rng() - 0.5) * 12;
      s.tile = TILE.DEBRIS;
      s.alpha = 1.0; s.fadePow = 0.9; s.fadeIn = 0.01;
      _col.setRGB(0.15, 0.145, 0.14); setC0(s, _col, 1);
      _col.setRGB(0.07, 0.068, 0.066); setC1(s, _col, 1);
      this.smoke.spawn(s);
    }

    // 弾着の火花は少なめ
    const sp = this._scaleCount(Math.round(9 * scale), this.fire);
    for (let i = 0; i < sp; i++) {
      const s = resetSpawn();
      coneDir(_v1, _v0.x, _v0.y, _v0.z, 0.8);
      const spd = 6 + rng() * 20;
      s.x = position.x; s.y = position.y; s.z = position.z;
      s.vx = _v1.x * spd; s.vy = _v1.y * spd; s.vz = _v1.z * spd;
      s.life = 0.25 + rng() * 0.4;
      s.size0 = scale * 0.07; s.size1 = 0.01;
      s.stretch = 0.02; s.aligned = 1; s.aspect = 1.4;
      s.grav = 24; s.drag = 1.4;
      s.tile = TILE.SPARK;
      s.alpha = 0.9; s.fadePow = 1.3;
      _col.setRGB(1, 0.82, 0.5); setC0(s, _col, 4.5);
      _col.setRGB(1, 0.3, 0.06); setC1(s, _col, 0.6);
      this.fire.spawn(s);
    }
  }

  _impactShield(position, scale, bounceY) {
    const pal = this.palette('player');
    // 六角波紋
    let f = resetFlare();
    f.type = FLARE.HEX;
    f.x = position.x + _v0.x * 0.06; f.y = position.y + _v0.y * 0.06; f.z = position.z + _v0.z * 0.06;
    f.qx = _q0.x; f.qy = _q0.y; f.qz = _q0.z; f.qw = _q0.w;
    f.size0 = scale * 1.0; f.size1 = scale * 2.2; f.sizeEase = 1;
    f.life = 0.5; f.alpha = 2.6; f.fadePow = 1.7;
    f.p0 = 0.05; f.p1 = 0.16; f.p2 = 5.0;
    f.q0 = 0.85; f.q1 = 0.30; f.q2 = 5.0;
    f.r = pal.mid.r * 6.0; f.g = pal.mid.g * 6.0; f.b = pal.mid.b * 6.0;
    this.flares.spawn(f);

    // 芯の閃光
    f = resetFlare();
    f.type = FLARE.GLOW;
    f.x = position.x; f.y = position.y; f.z = position.z;
    f.size0 = scale * 1.6; f.size1 = scale * 0.6; f.sizeEase = 1;
    f.life = 0.13; f.alpha = 3.4; f.fadePow = 2.0;
    f.r = pal.core.r * 9.0; f.g = pal.core.g * 9.0; f.b = pal.core.b * 9.0;
    this.flares.spawn(f);

    // 面に沿って散る電光
    const n = this._scaleCount(Math.round(18 * scale), this.fire);
    for (let i = 0; i < n; i++) {
      const s = resetSpawn();
      // 面接線方向に飛ばす
      randomDir(_v1);
      _v1.addScaledVector(_v0, -_v1.dot(_v0)).normalize();
      _v1.addScaledVector(_v0, 0.25).normalize();
      const spd = 6 + rng() * 22 * scale;
      s.x = position.x; s.y = position.y; s.z = position.z;
      s.vx = _v1.x * spd; s.vy = _v1.y * spd; s.vz = _v1.z * spd;
      s.life = 0.2 + rng() * 0.4;
      s.size0 = scale * (0.05 + rng() * 0.09); s.size1 = 0.005;
      s.stretch = 0.03; s.aligned = 1; s.aspect = 2.0;
      s.drag = 3.5;
      s.tile = TILE.SPARK;
      s.alpha = 1; s.fadePow = 1.3;
      setC0(s, pal.core, 8.0);
      setC1(s, pal.mid, 1.6);
      this.fire.spawn(s);
    }
  }

  // ----------------------------------------------------------- armorBreak

  /**
   * 装甲の一角が弾け飛ぶ軽量バースト（白い閃光＋火花＋焦げた破片＋一瞬の黒煙）。
   * `explosion()` と違ってプールされた多段ステージを持たない一発芸で、
   * 被弾スタッガーやボス撃破シーケンスの「連鎖的な小爆発」用に何度呼んでも軽い。
   * @param {THREE.Vector3} position
   * @param {THREE.Vector3} [dir] 破片を吹き飛ばす向き（未指定なら全方位）
   * @param {number} [scale=1]
   */
  armorBreak(position, dir, scale = 1, palette) {
    if (!this.enabled) return;
    scale = clamp(scale, 0.22, 1.6);
    const pal = this.palette(palette || 'fire');
    const hasDir = dir && dir.lengthSq() > 1e-6;
    if (hasDir) _v0.copy(dir).normalize();

    // 白い芯の短い閃光
    let f = resetFlare();
    f.type = FLARE.GLOW;
    f.x = position.x; f.y = position.y; f.z = position.z;
    f.size0 = scale * 0.8; f.size1 = scale * 1.9; f.sizeEase = 0;
    f.life = 0.05; f.alpha = 3.6; f.fadePow = 2.4;
    f.r = 9.0; f.g = 7.6; f.b = 6.2;
    this.flares.spawn(f);

    // 火花（指定方向があれば半球寄り、無ければ全方位）
    const n = this._scaleCount(Math.round(11 * scale), this.fire);
    for (let i = 0; i < n; i++) {
      const s = resetSpawn();
      if (hasDir) coneDir(_v1, _v0.x, _v0.y, _v0.z, 1.1);
      else randomDir(_v1);
      const spd = (10 + rng() * 30) * scale;
      s.x = position.x; s.y = position.y; s.z = position.z;
      s.vx = _v1.x * spd; s.vy = _v1.y * spd * 0.8 + 4; s.vz = _v1.z * spd;
      s.life = 0.18 + rng() * 0.38;
      s.size0 = scale * (0.06 + rng() * 0.12);
      s.size1 = s.size0 * 0.25;
      s.stretch = 0.03; s.aligned = 1; s.aspect = 1.3;
      s.drag = 1.4; s.grav = 16;
      s.tile = rng() < 0.5 ? TILE.SPARK : TILE.EMBER;
      s.alpha = 1.0; s.fadePow = 1.2;
      setC0(s, pal.core, 6.0);
      setC1(s, pal.outer, 0.6);
      s.cPow = 0.5;
      this.fire.spawn(s);
    }

    // 焦げた破片（跳ねて転がる）
    const d = this._scaleCount(Math.round(5 * scale), this.smoke);
    for (let i = 0; i < d; i++) {
      const s = resetSpawn();
      if (hasDir) coneDir(_v1, _v0.x, _v0.y, _v0.z, 1.3);
      else randomDir(_v1);
      const spd = (6 + rng() * 16) * scale;
      s.x = position.x; s.y = position.y; s.z = position.z;
      s.vx = _v1.x * spd; s.vy = Math.abs(_v1.y) * spd * 0.7 + 6; s.vz = _v1.z * spd;
      s.life = 0.8 + rng() * 0.8;
      s.size0 = scale * (0.14 + rng() * 0.22); s.size1 = s.size0;
      s.grav = 26; s.drag = 0.3;
      s.bounce = 1; s.bounceY = this.groundY;
      s.rotV = (rng() - 0.5) * 12;
      s.tile = TILE.DEBRIS;
      s.alpha = 1; s.fadePow = 1.0; s.fadeIn = 0.01;
      _col.setRGB(0.22, 0.10, 0.09); setC0(s, _col, 1);
      _col.setRGB(0.08, 0.05, 0.05); setC1(s, _col, 1);
      this.smoke.spawn(s);
    }

    // 一瞬の黒煙の吹き出し
    const sm = this._scaleCount(Math.round(6 * scale), this.smoke);
    for (let i = 0; i < sm; i++) {
      const s = resetSpawn();
      randomDir(_v1);
      const spd = (2 + rng() * 6) * scale;
      s.x = position.x; s.y = position.y; s.z = position.z;
      s.vx = _v1.x * spd; s.vy = Math.abs(_v1.y) * spd * 0.6 + 3; s.vz = _v1.z * spd;
      s.life = 0.55 + rng() * 0.75;
      s.size0 = scale * (0.5 + rng() * 0.5); s.size1 = scale * (1.6 + rng() * 1.2);
      s.drag = 1.2; s.turb = 0.6; s.grav = -1.0;
      s.tile = rng() < 0.5 ? TILE.SMOKE_A : TILE.SMOKE_B;
      s.alpha = 0.4; s.fadePow = 1.4; s.fadeIn = 0.05;
      _col.setRGB(0.08, 0.06, 0.055); setC0(s, _col, 1);
      _col.setRGB(0.05, 0.048, 0.05); setC1(s, _col, 1);
      this.smoke.spawn(s);
    }
  }

  // ------------------------------------------------------------- phaseBurst

  /**
   * フェーズ移行（AP しきい値到達）の合図。装甲の破断と内部エネルギーの解放を
   * 「決め絵」として見せる一発芸。`explosion()` と違い地面リンクや複数ステージは持たない。
   * @param {THREE.Vector3} position
   * @param {THREE.Vector3} [dir] 六角波紋を向ける軸（未指定ならプレイヤー方向を渡すこと推奨）
   * @param {number} [scale=1.6]
   */
  phaseBurst(position, dir, scale = 1.6, palette) {
    if (!this.enabled) return;
    scale = clamp(scale, 0.6, 2.4);
    const pal = this.palette(palette || 'boss');
    _v0.copy(dir && dir.lengthSq() > 1e-6 ? dir : UNIT_Z).normalize();
    _q0.setFromUnitVectors(UNIT_Z, _v0);

    // 1. 白熱コアの閃光（一瞬、大きめ）
    let f = resetFlare();
    f.type = FLARE.GLOW;
    f.x = position.x; f.y = position.y; f.z = position.z;
    f.size0 = scale * 1.6; f.size1 = scale * 3.8; f.sizeEase = 0;
    f.life = 0.11; f.alpha = 5.2; f.fadePow = 2.1;
    f.r = 11.0; f.g = 9.2; f.b = 8.4;
    this.flares.spawn(f);

    // 2. 内部エネルギーの六角波紋（billboard ではないので向きを渡す）
    f = resetFlare();
    f.type = FLARE.HEX;
    f.x = position.x; f.y = position.y; f.z = position.z;
    f.qx = _q0.x; f.qy = _q0.y; f.qz = _q0.z; f.qw = _q0.w;
    f.size0 = scale * 1.6; f.size1 = scale * 4.2; f.sizeEase = 1;
    f.life = 0.42; f.alpha = 2.0; f.fadePow = 1.6; f.fadeIn = 0.02;
    f.p0 = 0.85; f.p1 = 0.16; f.p2 = 5.0;
    f.q0 = 0.55; f.q1 = 0.30; f.q2 = 5.0;
    f.r = pal.mid.r * 4.4; f.g = pal.mid.g * 1.6; f.b = pal.mid.b * 2.0;
    this.flares.spawn(f);

    // 3. 球状衝撃波（billboard）
    f = resetFlare();
    f.type = FLARE.SHELL;
    f.x = position.x; f.y = position.y; f.z = position.z;
    f.size0 = scale * 1.6; f.size1 = scale * 8.5; f.sizeEase = 0;
    f.life = 0.4; f.alpha = 2.0; f.fadePow = 1.8;
    f.p0 = 0.55; f.p1 = 0.3; f.p2 = 1.3;
    f.q0 = 0.9; f.q1 = 0.05; f.q2 = 0;
    f.r = pal.core.r * 5.0; f.g = pal.core.g * 3.0; f.b = pal.core.b * 3.2;
    this.flares.spawn(f);

    // 4. 立ち上る火の粉（上方向優勢。「内部でシステムが吹き上がる」印象）
    const n = this._scaleCount(Math.round(34 * scale), this.fire);
    for (let i = 0; i < n; i++) {
      const s = resetSpawn();
      coneDir(_v1, 0, 1, 0, 1.05);
      const spd = (10 + rng() * 22) * scale;
      s.x = position.x; s.y = position.y; s.z = position.z;
      s.vx = _v1.x * spd; s.vy = Math.abs(_v1.y) * spd + 6; s.vz = _v1.z * spd;
      s.life = 0.35 + rng() * 0.55;
      s.size0 = scale * (0.10 + rng() * 0.18);
      s.size1 = s.size0 * 0.3;
      s.stretch = 0.03; s.aligned = 1; s.aspect = 1.3;
      s.drag = 1.6; s.grav = 8;
      s.tile = rng() < 0.6 ? TILE.SPARK : TILE.EMBER;
      s.alpha = 1.0; s.fadePow = 1.3;
      setC0(s, pal.core, 6.0);
      setC1(s, pal.mid, 1.0);
      s.cPow = 0.55;
      this.fire.spawn(s);
    }
  }

  // ------------------------------------------------------------- explosion

  /**
   * 多段階の爆発。scale 1 = ノーマル級の撃破。
   */
  explosion(position, scale = 1, palette) {
    if (!this.enabled) return;
    // 都市 1 ブロックを超えないようクランプ（呼び出し側の scale 事故で肥大しないための安全弁）。
    scale = clamp(scale, 0.3, 3.2);
    const pal = this.palette(palette || 'fire');
    for (const e of this.explosions) {
      if (e.active) continue;
      e.active = true;
      e.t = 0;
      e.life = 4.2;
      e.scale = scale;
      e.stage = 0;
      e.emit = 0;
      e.pos.copy(position);
      e.pal = pal;
      this._explosionStage0(e);
      return;
    }
  }

  _explosionStage0(e) {
    const { pos, scale, pal } = e;

    // scale の目安: ミサイル 1.15 / ノーマル MT 撃破 1.7 / NEXT 撃破 2.4。
    // 撃破対象は全高 8〜11.5 m なので、火球は半径 4〜6 m、衝撃波は直径 20〜30 m に収める。

    // 1. 白い硬い核：2〜4 フレームだけ光る芯。ここを長引かせると「ただの白い球」になる
    //    （レビュー指摘: 構造の無いソフトな白い楕円体）。短く・鋭く・そこそこ小さく。
    let f = resetFlare();
    f.type = FLARE.GLOW;
    f.x = pos.x; f.y = pos.y; f.z = pos.z;
    f.size0 = scale * 1.0; f.size1 = scale * 2.5; f.sizeEase = 0;
    f.life = 0.055; f.alpha = 5.5; f.fadePow = 2.6;
    f.r = 15; f.g = 13.5; f.b = 11.5;
    this.flares.spawn(f);

    // 1b. 核の直後、彩度の高いオレンジのフラッシュ（核 → 火球への色の橋渡し）
    f = resetFlare();
    f.type = FLARE.GLOW;
    f.x = pos.x; f.y = pos.y; f.z = pos.z;
    f.size0 = scale * 1.3; f.size1 = scale * 3.4; f.sizeEase = 0;
    f.life = 0.09; f.fadeIn = 0.018; f.alpha = 3.2; f.fadePow = 2.0;
    f.r = pal.core.r * 6.0 + 2.0; f.g = pal.mid.g * 5.0; f.b = pal.mid.b * 1.4;
    this.flares.spawn(f);

    // 2. 球状衝撃波（scale 1.7 で直径 24 m）
    f = resetFlare();
    f.type = FLARE.SHELL;
    f.x = pos.x; f.y = pos.y; f.z = pos.z;
    f.size0 = scale * 1.2; f.size1 = scale * 7.0; f.sizeEase = 0;
    f.life = 0.36; f.alpha = 1.7; f.fadePow = 2.0;
    f.p0 = 0.55; f.p1 = 0.30; f.p2 = 1.2;
    f.q0 = 0.9; f.q1 = 0.05; f.q2 = 0;
    f.r = pal.core.r * 4.0; f.g = pal.core.g * 3.6; f.b = pal.core.b * 3.2;
    this.flares.spawn(f);

    // 3. 地表の衝撃波リング（地面近くのみ。薄く広く、直径 37 m）
    const h = pos.y - this.groundY;
    if (h < 14 * scale) {
      _q0.setFromUnitVectors(UNIT_Z, _v0.set(0, 1, 0));
      f = resetFlare();
      f.type = FLARE.RING;
      f.x = pos.x; f.y = this.groundY + 0.25; f.z = pos.z;
      f.qx = _q0.x; f.qy = _q0.y; f.qz = _q0.z; f.qw = _q0.w;
      f.size0 = scale * 1.5; f.size1 = scale * 11; f.sizeEase = 0;
      f.life = 0.6; f.alpha = 1.5; f.fadePow = 1.8;
      f.p0 = 0.45; f.p1 = 0.35; f.p2 = 0.5;
      f.q0 = 0.9; f.q1 = 0.03; f.q2 = 0;
      f.r = pal.mid.r * 3.2; f.g = pal.mid.g * 2.8; f.b = pal.mid.b * 1.8;
      this.flares.spawn(f);
    }

    // 4. 火球本体（FireballSystem 内で最大 1.25 倍まで膨らむ → 半径 5.5 m）
    this.fireballs.spawn(pos, scale * 2.6, pal.core, pal.mid, 1.7);

    // 5. 高速で飛び出す火の粉
    const n = this._scaleCount(Math.round(90 * scale), this.fire);
    for (let i = 0; i < n; i++) {
      const s = resetSpawn();
      randomDir(_v1);
      const spd = (10 + Math.pow(rng(), 0.4) * 60) * scale;
      s.x = pos.x + _v1.x * scale; s.y = pos.y + _v1.y * scale; s.z = pos.z + _v1.z * scale;
      s.vx = _v1.x * spd; s.vy = _v1.y * spd * 0.85 + 4; s.vz = _v1.z * spd;
      s.life = 0.5 + rng() * 1.5;
      s.size0 = scale * (0.14 + rng() * 0.3);
      s.size1 = s.size0 * 0.3;
      s.stretch = 0.022; s.aligned = 1; s.aspect = 1.6;
      s.drag = 0.85; s.grav = 20;
      s.bounce = 1; s.bounceY = this.groundY;
      s.tile = rng() < 0.6 ? TILE.SPARK : TILE.EMBER;
      s.alpha = 1; s.fadePow = 1.1;
      setC0(s, pal.core, 9.0);
      setC1(s, pal.outer, 0.8);
      s.cPow = 0.45;
      this.fire.spawn(s);
    }

    // 6. 中心から膨らむ炎の塊
    const b = this._scaleCount(Math.round(22 * scale), this.fire);
    for (let i = 0; i < b; i++) {
      const s = resetSpawn();
      randomDir(_v1);
      const spd = (5 + rng() * 16) * scale;
      s.x = pos.x + _v1.x * scale * 1.5; s.y = pos.y + _v1.y * scale * 1.5; s.z = pos.z + _v1.z * scale * 1.5;
      s.vx = _v1.x * spd; s.vy = _v1.y * spd + 3; s.vz = _v1.z * spd;
      s.life = 0.4 + rng() * 0.5;
      s.size0 = scale * (0.8 + rng() * 1.2); s.size1 = scale * (2.0 + rng() * 2.2);
      s.drag = 3.2;
      s.rotV = (rng() - 0.5) * 3;
      s.tile = rng() < 0.5 ? TILE.SMOKE_A : TILE.GLOW;
      s.alpha = 0.85; s.fadePow = 1.9; s.fadeIn = 0.02;
      setC0(s, pal.core, 4.5);
      setC1(s, pal.outer, 0.7);
      s.cPow = 0.5;
      this.fire.spawn(s);
    }

    // 7. 転がる黒煙
    const sm = this._scaleCount(Math.round(46 * scale), this.smoke);
    for (let i = 0; i < sm; i++) {
      const s = resetSpawn();
      randomDir(_v1);
      const spd = (4 + rng() * 15) * scale;
      s.x = pos.x + _v1.x * scale * 2; s.y = pos.y + _v1.y * scale * 2; s.z = pos.z + _v1.z * scale * 2;
      s.vx = _v1.x * spd; s.vy = _v1.y * spd * 0.7 + 3.5; s.vz = _v1.z * spd;
      s.life = 2.6 + rng() * 2.6;
      s.size0 = scale * (1.6 + rng() * 1.6);
      s.size1 = scale * (7.5 + rng() * 6.0);
      s.drag = 1.5; s.turb = 0.9; s.grav = -0.7;
      s.rotV = (rng() - 0.5) * 1.1;
      s.tile = rng() < 0.5 ? TILE.SMOKE_A : TILE.SMOKE_B;
      s.alpha = 0.55; s.fadePow = 1.35; s.fadeIn = 0.08;
      // 塊ごとに「燃えている粒」と「最初から黒い粒」を混ぜると団子に見えない
      const hot = rng() * rng();
      _col.setRGB(0.10 * hot + 0.055, 0.045 * hot + 0.053, 0.012 * hot + 0.057);
      setC0(s, _col, 1 + 7.5 * hot);
      _col.setRGB(0.058, 0.056, 0.060); setC1(s, _col, 1);
      s.cPow = 1.5 + rng() * 1.4;
      this.smoke.spawn(s);
    }

    // 8. 破片
    const dbg = this._scaleCount(Math.round(26 * scale), this.smoke);
    for (let i = 0; i < dbg; i++) {
      const s = resetSpawn();
      randomDir(_v1);
      const spd = (12 + rng() * 34) * scale;
      s.x = pos.x; s.y = pos.y; s.z = pos.z;
      s.vx = _v1.x * spd; s.vy = Math.abs(_v1.y) * spd * 0.9 + 8; s.vz = _v1.z * spd;
      s.life = 1.6 + rng() * 1.8;
      s.size0 = scale * (0.25 + rng() * 0.55); s.size1 = s.size0;
      s.grav = 30; s.drag = 0.18;
      s.bounce = 1; s.bounceY = this.groundY;
      s.rotV = (rng() - 0.5) * 14;
      s.tile = TILE.DEBRIS;
      s.alpha = 1; s.fadePow = 1.0; s.fadeIn = 0.01;
      _col.setRGB(0.30, 0.28, 0.27); setC0(s, _col, 1);
      _col.setRGB(0.12, 0.115, 0.11); setC1(s, _col, 1);
      this.smoke.spawn(s);
    }

    // 9. 放射状のデブリ筋（速度整列・伸縮）。全方位に均等な「球」にせず、数本だけ
    //    長く突出させることで AC4 らしい非対称な星形シルエットを作る（レビュー指摘 #5）。
    const streaks = this._scaleCount(Math.round(20 * scale), this.fire);
    for (let i = 0; i < streaks; i++) {
      const s = resetSpawn();
      randomDir(_v1);
      const reach = Math.pow(rng(), 0.6); // 0..1 に偏りを付けて長さをバラす
      const spd = (26 + reach * 90) * scale;
      s.x = pos.x; s.y = pos.y; s.z = pos.z;
      s.vx = _v1.x * spd; s.vy = _v1.y * spd * 0.7 + 3; s.vz = _v1.z * spd;
      s.life = 0.22 + reach * 0.55;
      s.size0 = scale * (0.05 + rng() * 0.10);
      s.size1 = s.size0 * 0.18;
      s.stretch = 0.052 + rng() * 0.03;
      s.aligned = 1; s.aspect = 1.1;
      s.drag = 0.9; s.grav = 12;
      s.tile = rng() < 0.5 ? TILE.EMBER : TILE.SPARK;
      s.alpha = 1.0; s.fadePow = 1.2;
      setC0(s, pal.core, 6.5);
      setC1(s, pal.outer, 0.55);
      s.cPow = 0.6;
      this.fire.spawn(s);
    }
  }

  _explosionUpdate(e, dt) {
    e.t += dt;
    const { pos, scale, pal } = e;

    // ステージ 1（0.10s）: 二次爆発を周囲に散らす
    if (e.stage === 0 && e.t > 0.10) {
      e.stage = 1;
      for (let i = 0; i < 3; i++) {
        randomDir(_v1).multiplyScalar(scale * (1.2 + rng() * 1.8));
        _v2.copy(pos).add(_v1);
        this.fireballs.spawn(_v2, scale * (1.1 + rng() * 0.8), pal.core, pal.mid, 1.2 + rng() * 0.4);
      }
      // 二次閃光
      const f = resetFlare();
      f.type = FLARE.GLOW;
      f.x = pos.x; f.y = pos.y + scale; f.z = pos.z;
      f.size0 = scale * 3.0; f.size1 = scale * 5.5; f.sizeEase = 1;
      f.life = 0.26; f.alpha = 1.4; f.fadePow = 2.2;
      f.r = pal.mid.r * 5.5; f.g = pal.mid.g * 4.5; f.b = pal.mid.b * 2.8;
      this.flares.spawn(f);
    }

    // ステージ 2（0.35s〜）: 立ち上る煙柱
    if (e.stage === 1 && e.t > 0.35) e.stage = 2;
    if (e.stage === 2 && e.t < 3.2) {
      e.emit = (e.emit || 0) + dt * 30 * scale;
      const n = Math.floor(e.emit);
      e.emit -= n;
      const cnt = this._scaleCount(n, this.smoke);
      for (let i = 0; i < cnt; i++) {
        const s = resetSpawn();
        const rad = scale * (1 + rng() * 3.5);
        const a = rng() * TAU;
        s.x = pos.x + Math.cos(a) * rad;
        s.y = pos.y + rng() * scale * 3;
        s.z = pos.z + Math.sin(a) * rad;
        s.vx = Math.cos(a) * 1.5; s.vy = 6 + rng() * 8; s.vz = Math.sin(a) * 1.5;
        // 寿命を延ばす（scale 1.7 で最大 5.6 s 生きる粒がある）。煙柱全体が
        // 2 s 以上はっきり残るようにする（前担当の「早く消える」指摘への対応）。
        s.life = 2.8 + rng() * 2.8;
        s.size0 = scale * (1.0 + rng() * 1.0);
        s.size1 = scale * (5.0 + rng() * 4.0);
        s.drag = 0.85; s.turb = 0.85; s.grav = -1.5;
        s.rotV = (rng() - 0.5) * 0.9;
        s.tile = rng() < 0.5 ? TILE.SMOKE_A : TILE.SMOKE_B;
        // NOTE: 以前は alpha に (1 - e.t/2.8) を掛けていたため、噴出の後半に
        // 生まれる粒がどんどん薄くなり「煙柱が早く消える」原因になっていた。
        // 噴出中はほぼ一定の濃さを保ち、各粒の fadePow だけで自然にフェードさせる。
        s.alpha = 0.50 * (1 - 0.25 * clamp01(e.t / 3.2)); s.fadePow = 1.35; s.fadeIn = 0.15;
        const heat = Math.max(0, 1 - e.t / 1.1);
        _col.setRGB(0.09 + 0.7 * heat, 0.085 + 0.28 * heat, 0.09 + 0.06 * heat);
        setC0(s, _col, 1);
        _col.setRGB(0.07, 0.068, 0.072); setC1(s, _col, 1);
        this.smoke.spawn(s);
      }
    }

    if (e.t >= e.life) e.active = false;
  }

  // ---------------------------------------------------------- missileTrail

  /**
   * ミサイルの煙リボン。飛翔中は毎フレーム alive=true で呼ぶ。
   * @param {string|number} id 弾ごとに固有の ID
   * @param {THREE.Vector3} position
   * @param {boolean} alive false で追記を止め、煙は残って散る
   */
  missileTrail(id, position, alive = true, palette) {
    if (!this.enabled) return;
    const s = this.trails.push(id, position, alive, 0.42, this.time);
    if (!s || !alive) return;
    const pal = this.palette(palette || 'fire');

    // ノズルの炎（フレームレート非依存のレート）
    if (rng() < 46 * this._dt) {
      const p = resetSpawn();
      p.x = position.x + (rng() - 0.5) * 0.2;
      p.y = position.y + (rng() - 0.5) * 0.2;
      p.z = position.z + (rng() - 0.5) * 0.2;
      p.vx = (rng() - 0.5) * 2; p.vy = (rng() - 0.5) * 2 + 0.8; p.vz = (rng() - 0.5) * 2;
      // ミサイル自体は 2 m 程度。ノズル炎はそれより小さく保つ。
      p.life = 0.11 + rng() * 0.16;
      p.size0 = 0.32 + rng() * 0.26; p.size1 = 0.08;
      p.drag = 4;
      p.tile = TILE.GLOW;
      p.alpha = 0.95; p.fadePow = 1.6;
      setC0(p, pal.core, 5.5);
      setC1(p, pal.outer, 0.8);
      p.cPow = 0.5;
      this.fire.spawn(p);
    }
    // 太る煙のパフ
    if (rng() < 27 * this._dt) {
      const p = resetSpawn();
      p.x = position.x + (rng() - 0.5) * 0.4;
      p.y = position.y + (rng() - 0.5) * 0.4;
      p.z = position.z + (rng() - 0.5) * 0.4;
      p.vx = (rng() - 0.5) * 2.4; p.vy = (rng() - 0.5) * 1.4 + 0.5; p.vz = (rng() - 0.5) * 2.4;
      p.life = 1.6 + rng() * 1.8;
      p.size0 = 0.35; p.size1 = 2.4 + rng() * 1.6;
      p.drag = 1.4; p.turb = 0.5; p.grav = -0.35;
      p.rotV = (rng() - 0.5) * 1.2;
      p.tile = rng() < 0.5 ? TILE.SMOKE_A : TILE.SMOKE_B;
      p.alpha = 0.42; p.fadePow = 1.5; p.fadeIn = 0.08;
      _col.setRGB(0.72, 0.5, 0.3); setC0(p, _col, 1);
      _col.setRGB(0.16, 0.155, 0.155); setC1(p, _col, 1);
      p.cPow = 0.5;
      this.smoke.spawn(p);
    }
  }

  // -------------------------------------------------------------- bladeArc

  /**
   * ブレードの軌跡。振っている間、毎フレーム progress(0..1) を上げながら呼ぶ。
   * matrix はブレードのワールド行列（ローカル +Z が刃の向き、Z 基底長 > 2 ならそれを刃長とみなす）。
   */
  bladeArc(matrix, progress = 0, palette) {
    if (!this.enabled || !matrix) return;
    let s = this.blades.active;
    const p = clamp01(progress);
    if (!s || !s.current || p < s.lastProgress - 1e-4 || this.time - s.seen > 0.12) {
      s = this.blades.begin(this.time);
    }
    s.lastProgress = p;
    s.seen = this.time;
    s.fade = 1;

    _m0.copy(matrix);
    const el = _m0.elements;
    _v0.set(el[12], el[13], el[14]); // origin
    _v1.set(el[8], el[9], el[10]); // Z 基底
    const zlen = _v1.length();
    const bladeLen = zlen > 2.0 ? zlen : 6.0;
    _v1.normalize();
    // 帯は刃の外側だけ（付け根まで塗ると「扇形の板」になって安っぽい）
    const inner = _v2.copy(_v0).addScaledVector(_v1, bladeLen * 0.74);
    const outer = _v3.copy(_v0).addScaledVector(_v1, bladeLen * 1.06);
    this.blades.push(s, inner.x, inner.y, inner.z, outer.x, outer.y, outer.z);

    // 刃先の火花
    const pal = this.palette(palette);
    if (rng() < 44 * this._dt) {
      const sp = resetSpawn();
      const f = 0.55 + rng() * 0.5;
      sp.x = _v0.x + _v1.x * bladeLen * f;
      sp.y = _v0.y + _v1.y * bladeLen * f;
      sp.z = _v0.z + _v1.z * bladeLen * f;
      randomDir(_v0);
      const spd = 3 + rng() * 14;
      sp.vx = _v0.x * spd; sp.vy = _v0.y * spd; sp.vz = _v0.z * spd;
      sp.life = 0.12 + rng() * 0.3;
      sp.size0 = 0.1 + rng() * 0.16; sp.size1 = 0.01;
      sp.stretch = 0.02; sp.aligned = 1; sp.aspect = 1.5;
      sp.drag = 2.5; sp.grav = 6;
      sp.tile = TILE.SPARK;
      sp.alpha = 1; sp.fadePow = 1.2;
      setC0(sp, pal.core, 8.0);
      setC1(sp, pal.mid, 1.4);
      this.fire.spawn(sp);
    }
  }

  /** ブレードが物に当たった時の派手な一撃（任意）。 */
  bladeHit(position, normal, scale = 1.4, palette) {
    this.impact(position, normal, scale, 'metal');
    const pal = this.palette(palette);
    const f = resetFlare();
    f.type = FLARE.GLOW;
    f.x = position.x; f.y = position.y; f.z = position.z;
    f.size0 = scale * 0.7; f.size1 = scale * 1.9; f.sizeEase = 0;
    f.life = 0.16; f.alpha = 1.7; f.fadePow = 2.6;
    f.r = pal.core.r * 10; f.g = pal.core.g * 10; f.b = pal.core.b * 10;
    this.flares.spawn(f);
  }

  // -------------------------------------------------------------- downwash

  /**
   * 地面付近での推進によるダウンウォッシュ（低く速く放射状に広がる粉塵の膜）。
   * 「トイのように見える」問題への対策の柱。ノズルごとではなく機体単位で、
   * 接地〜低空にいる間、毎フレーム呼び続けること（thruster() と同じ運用）。
   *
   * @param {THREE.Vector3} position 機体の基準位置（原点＝両足の接地中心）
   * @param {number} strength 0..1.6 程度（推進出力に比例。0 付近では何も出さない）
   * @param {number} [groundY] 省略時は this.groundY を使う
   */
  downwash(position, strength, groundY) {
    if (!this.enabled) return;
    const gy = groundY !== undefined ? groundY : this.groundY;
    const h = position.y - gy;
    const maxH = 15; // この高度を超えたら地面効果は無視
    if (h > maxH || h < -2) return;
    const s01 = clamp(strength || 0, 0, 1.6);
    if (s01 < 0.03) return;
    // 接地に近いほど強い（AC4 の離着地の砂埃はほぼ足元に張り付く）
    const heightFalloff = Math.pow(1 - clamp01(h / maxH), 1.7);
    const amt = s01 * heightFalloff;
    if (amt < 0.015) return;

    this._downwashEmit = (this._downwashEmit || 0) + amt * 46 * this._dt;
    let n = Math.floor(this._downwashEmit);
    if (n <= 0) return;
    this._downwashEmit -= n;
    n = this._scaleCount(Math.min(n, 9), this.smoke);
    for (let i = 0; i < n; i++) {
      const a = rng() * TAU;
      const rad = 1.0 + rng() * (3.5 + 5.5 * amt);
      const s = resetSpawn();
      s.x = position.x + Math.cos(a) * rad;
      s.y = gy + 0.04 + rng() * 0.30;
      s.z = position.z + Math.sin(a) * rad;
      const outSpd = (7 + rng() * 13) * (0.5 + amt);
      s.vx = Math.cos(a) * outSpd; s.vz = Math.sin(a) * outSpd;
      s.vy = 0.3 + rng() * 0.7;
      s.life = 0.45 + rng() * 0.55;
      s.size0 = 0.55 + rng() * 0.7;
      s.size1 = (1.8 + rng() * 2.0) * (0.6 + 0.6 * amt);
      s.drag = 1.6; s.turb = 0.45; s.grav = -0.12;
      s.rotV = (rng() - 0.5) * 1.6;
      s.tile = rng() < 0.5 ? TILE.SMOKE_A : TILE.SMOKE_B;
      s.alpha = 0.17 * amt; s.fadePow = 1.35; s.fadeIn = 0.06;
      _col.setRGB(0.34, 0.32, 0.29); setC0(s, _col, 1);
      _col.setRGB(0.13, 0.125, 0.115); setC1(s, _col, 1);
      this.smoke.spawn(s);
    }
  }

  // --------------------------------------------------------- landingImpact

  /**
   * 着地の衝撃（砂埃の噴出 + 破片 + 地表衝撃波）。quickBoost/QB とは別に、
   * 接地の瞬間 1 回だけ呼ぶ。
   * @param {THREE.Vector3} position 接地点（機体原点相当）
   * @param {number} force 0.3..3.5 程度（着地の勢い。mech.js の impact 値をそのまま渡してよい）
   */
  landingImpact(position, force = 1) {
    if (!this.enabled) return;
    const scale = clamp(force, 0.35, 3.5);
    const gy = this.groundY;
    _q0.setFromUnitVectors(UNIT_Z, _v0.set(0, 1, 0));

    // 1. 地表を走る衝撃波リング
    let f = resetFlare();
    f.type = FLARE.RING;
    f.x = position.x; f.y = gy + 0.2; f.z = position.z;
    f.qx = _q0.x; f.qy = _q0.y; f.qz = _q0.z; f.qw = _q0.w;
    f.size0 = scale * 1.1; f.size1 = scale * 9.0; f.sizeEase = 0;
    f.life = 0.42; f.alpha = 1.3; f.fadePow = 1.9;
    f.p0 = 0.5; f.p1 = 0.32; f.p2 = 0.4;
    f.q0 = 0.9; f.q1 = 0.05; f.q2 = 0;
    f.r = 3.4; f.g = 3.0; f.b = 2.5;
    this.flares.spawn(f);

    // 2. 着地点の閃光（土煙が持ち上がる起点を強調）
    f = resetFlare();
    f.type = FLARE.GLOW;
    f.x = position.x; f.y = gy + 0.1; f.z = position.z;
    f.size0 = scale * 0.9; f.size1 = scale * 0.3; f.sizeEase = 1;
    f.life = 0.09; f.alpha = 1.6; f.fadePow = 2.2;
    f.r = 3.2; f.g = 2.9; f.b = 2.4;
    this.flares.spawn(f);

    // 3. 砂埃バースト（半球状に広がる）
    const dust = this._scaleCount(Math.round(30 * scale), this.smoke);
    for (let i = 0; i < dust; i++) {
      const s = resetSpawn();
      const a = rng() * TAU;
      const up = 0.2 + rng() * 0.8;
      const spd = (5 + rng() * 18) * scale;
      s.x = position.x; s.y = gy + 0.1; s.z = position.z;
      s.vx = Math.cos(a) * spd; s.vy = up * spd * 0.55 + 2; s.vz = Math.sin(a) * spd;
      s.life = 0.9 + rng() * 1.3;
      s.size0 = scale * (0.35 + rng() * 0.5);
      s.size1 = scale * (2.2 + rng() * 2.4);
      s.drag = 1.6; s.turb = 0.55; s.grav = 1.0;
      s.rotV = (rng() - 0.5) * 1.6;
      s.tile = rng() < 0.5 ? TILE.SMOKE_A : TILE.SMOKE_B;
      s.alpha = 0.34; s.fadePow = 1.5; s.fadeIn = 0.03 + rng() * 0.1;
      _col.setRGB(0.32, 0.30, 0.27); setC0(s, _col, 1);
      _col.setRGB(0.11, 0.106, 0.10); setC1(s, _col, 1);
      this.smoke.spawn(s);
    }

    // 4. 跳ねる破片
    const chunks = this._scaleCount(Math.round(16 * scale), this.smoke);
    for (let i = 0; i < chunks; i++) {
      const s = resetSpawn();
      const a = rng() * TAU;
      const spd = (6 + rng() * 22) * scale;
      s.x = position.x; s.y = gy + 0.15; s.z = position.z;
      s.vx = Math.cos(a) * spd; s.vy = 4 + rng() * 10; s.vz = Math.sin(a) * spd;
      s.life = 0.9 + rng() * 1.2;
      s.size0 = scale * (0.08 + rng() * 0.18); s.size1 = s.size0;
      s.grav = 26; s.drag = 0.3;
      s.bounce = 1; s.bounceY = gy;
      s.rotV = (rng() - 0.5) * 12;
      s.tile = TILE.DEBRIS;
      s.alpha = 1.0; s.fadePow = 0.9; s.fadeIn = 0.01;
      _col.setRGB(0.16, 0.155, 0.15); setC0(s, _col, 1);
      _col.setRGB(0.07, 0.068, 0.066); setC1(s, _col, 1);
      this.smoke.spawn(s);
    }

    // 5. 足裏の金属スパーク（少なめ。土煙が主役）
    const sparks = this._scaleCount(Math.round(9 * scale), this.fire);
    for (let i = 0; i < sparks; i++) {
      const s = resetSpawn();
      const a = rng() * TAU;
      const spd = 4 + rng() * 14;
      s.x = position.x; s.y = gy + 0.1; s.z = position.z;
      s.vx = Math.cos(a) * spd; s.vy = 2 + rng() * 8; s.vz = Math.sin(a) * spd;
      s.life = 0.18 + rng() * 0.3;
      s.size0 = scale * (0.03 + rng() * 0.05); s.size1 = s.size0 * 0.3;
      s.stretch = 0.015; s.aligned = 1; s.aspect = 1.4;
      s.drag = 3; s.grav = 18;
      s.tile = TILE.SPARK;
      s.alpha = 0.9; s.fadePow = 1.2;
      _col.setRGB(1, 0.85, 0.55); setC0(s, _col, 4.0);
      _col.setRGB(1, 0.35, 0.08); setC1(s, _col, 0.6);
      this.fire.spawn(s);
    }
  }

  // --------------------------------------------------------------- afterimage

  /**
   * クイックブースト/オーバーブースト用の短い残像リボン（2〜3 フレームのゴースト）。
   * 既存の TrailSystem（ミサイル煙）とは別プールを使うので、呼び出しても
   * ミサイル演出には影響しない。毎フレーム、効果が続く間だけ呼ぶこと
   * （呼ばなくなれば nodeLife ≒ 0.16s で自然に消える）。
   *
   * @param {THREE.Object3D} object3D 残像を引かせたい対象（機体ルートなど。ワールド行列が最新であること）
   * @param {number} strength 0.2..2.2 程度（QB で ~1、OB で ~1.6 くらいを想定）
   */
  afterimage(object3D, strength = 1) {
    if (!this.enabled || !object3D) return;
    object3D.getWorldPosition(_v0);
    // 機体ルートの原点は両足の接地中心（地面と同じ高さ）。そのまま使うと
    // 地面ポリゴンとほぼ同一平面になり depth test でほぼ消えてしまうので、
    // 胴体〜コア寄りの高さまで持ち上げる（QB_RISE と同じ考え方）。
    _v0.y += MECH_H * 0.42;
    const w = 0.6 * clamp(strength, 0.2, 2.2);
    this.afterimages.push(object3D, _v0, true, w, this.time);
  }

  // ---------------------------------------------------------------- update

  update(dt, camera, elapsed) {
    if (!this.enabled) return;
    const d = Math.min(Math.max(dt, 0), 0.05);
    this._dt = d;
    this.time = elapsed !== undefined ? elapsed : this.time + d;

    // 霧をシーンから同期（加算は減衰、アルファは霧色へ寄せる）
    const fog = this.scene && this.scene.fog;
    const density = fog && fog.isFogExp2 ? fog.density : 0;
    this.fire.material.uniforms.uFogDensity.value = density;
    this.smoke.material.uniforms.uFogDensity.value = density;
    this.flares.material.uniforms.uFogDensity.value = density;
    this.plumes.material.uniforms.uFogDensity.value = density;
    this.trails.material.uniforms.uFogDensity.value = density;
    if (fog && fog.color) {
      this.smoke.material.uniforms.uFogColor.value.copy(fog.color);
      this.trails.material.uniforms.uFogColor.value.copy(fog.color);
    }

    for (const e of this.explosions) if (e.active) this._explosionUpdate(e, d);

    this.plumes.update(d, this.time, this.frameId);
    this.fireballs.update(d, this.time);
    this.fire.update(d, this.time, camera);
    this.smoke.update(d, this.time, camera);
    this.flares.update(d, camera);
    if (camera) this.trails.update(d, camera, this.time);
    if (camera) this.afterimages.update(d, camera, this.time);
    this.blades.update(d, this.time);
    this.frameId++;
  }

  /** 全エフェクトを消す（リスポーン・シーン切替時）。 */
  reset() {
    this.fire.clear();
    this.smoke.clear();
    this.flares.clear();
    this.plumes.clear();
    this.fireballs.clear();
    this.trails.clear();
    this.afterimages.clear();
    this.blades.clear();
    for (const e of this.explosions) e.active = false;
    this._downwashEmit = 0;
  }

  /** デバッグ用。 */
  stats() {
    return {
      particles: this.fire.count + this.smoke.count,
      budget: PARTICLE_BUDGET,
      fire: this.fire.count,
      smoke: this.smoke.count,
      flares: this.flares.count,
      plumes: this.plumes.map.size,
      afterimages: this.afterimages.map.size,
    };
  }

  dispose() {
    this.reset();
    for (const m of [this.fire.mesh, this.smoke.mesh, this.flares.mesh, this.plumes.mesh, this.plumes.glowMesh]) {
      m.removeFromParent();
    }
    this.fire.dispose();
    this.smoke.dispose();
    this.flares.dispose();
    this.plumes.dispose();
    this.fireballs.dispose();
    this.trails.dispose();
    this.afterimages.dispose();
    this.blades.dispose();
    this.atlas.dispose();
  }
}

export default VFX;
