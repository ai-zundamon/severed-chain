/**
 * マテリアルライブラリと環境（空 / 太陽 / PMREM / フォグ）。
 *
 * AC4/fA の工業地帯ルックを「全て手続き生成」で作る。
 *   - テクスチャは CanvasTexture のみ（ネットワーク・外部ファイル一切なし）
 *   - fBm 値ノイズ / 垂直の雨だれ / パネルライン / エッジ摩耗 /
 *     骨材スペックル / 錆ブロッチ / ハザード縞 をレイヤして焼く
 *   - ハイトキャンバスからソーベルでノーマルマップを起こす
 *   - ラフネス・メタルネスは ORM（G=roughness / B=metalness）1 枚にパック
 *
 * トーンマップ・出力色空間は Engine の責務なのでここでは触らない。
 * 発光は必ず 1.0 を大きく超える値を返し、UnrealBloom に拾わせる。
 */

import * as THREE from 'three';

/* ==========================================================================
 * 0. 低レベルユーティリティ
 * ========================================================================== */

const lerp = (a, b, t) => a + (b - a) * t;
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const sat = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const fade = (t) => t * t * (3 - 2 * t);

function smoothstep(e0, e1, x) {
  const t = sat((x - e0) / (e1 - e0 || 1e-6));
  return t * t * (3 - 2 * t);
}

/** 決定論的な整数ハッシュ（0..1）。タイル境界を跨いでも同じ値を返す。 */
function hash2i(x, y, seed) {
  let h = Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(seed | 0, 1274126177);
  h = (h ^ (h >>> 13)) | 0;
  h = Math.imul(h, 1274126177);
  h = (h ^ (h >>> 16)) >>> 0;
  return h / 4294967296;
}

/** シード付き乱数（パネル分割などの構造生成用）。 */
function makeRng(seed) {
  let s = (seed | 0) || 1;
  return () => {
    s = Math.imul(s ^ (s >>> 15), 2246822519);
    s = (s + 0x9e3779b9) | 0;
    let t = s ^ (s >>> 13);
    t = Math.imul(t, 3266489917);
    return ((t ^ (t >>> 16)) >>> 0) / 4294967296;
  };
}

/** タイル可能な値ノイズ。gx / gy は整数の格子数（軸ごとに変えると異方性が出る）。 */
function vnoise(u, v, gx, gy, seed) {
  const x = u * gx;
  const y = v * gy;
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const tx = fade(x - xi);
  const ty = fade(y - yi);
  const x0 = ((xi % gx) + gx) % gx;
  const x1 = (x0 + 1) % gx;
  const y0 = ((yi % gy) + gy) % gy;
  const y1 = (y0 + 1) % gy;
  const a = hash2i(x0, y0, seed);
  const b = hash2i(x1, y0, seed);
  const c = hash2i(x0, y1, seed);
  const d = hash2i(x1, y1, seed);
  return lerp(lerp(a, b, tx), lerp(c, d, tx), ty);
}

/** fBm。stretchX/Y で縦筋・横ヘアラインを作る。 */
function fbm(u, v, { grid = 4, octaves = 5, gain = 0.5, seed = 1, sx = 1, sy = 1 }) {
  let amp = 1;
  let sum = 0;
  let norm = 0;
  let gxi = Math.max(1, Math.round(grid * sx));
  let gyi = Math.max(1, Math.round(grid * sy));
  for (let o = 0; o < octaves; o++) {
    sum += amp * vnoise(u, v, gxi, gyi, seed + o * 131);
    norm += amp;
    amp *= gain;
    gxi *= 2;
    gyi *= 2;
  }
  return sum / norm;
}

/** リッジノイズ（ひび・筋に使う）。 */
function ridged(u, v, opts) {
  const n = fbm(u, v, opts);
  return 1 - Math.abs(n * 2 - 1);
}

/* ---- キャンバス / フィールド ---- */

function makeCanvas(size) {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  return c;
}

/**
 * ピクセルごとのコールバックでキャンバスを塗る。
 * cb(out[4] 0..1, u, v, x, y) — v は「テクスチャ上端からの距離」（＝キャンバス行）。
 */
function paint(size, cb) {
  const canvas = makeCanvas(size);
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(size, size);
  const d = img.data;
  const out = [0, 0, 0, 1];
  for (let y = 0; y < size; y++) {
    const v = (y + 0.5) / size;
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size;
      out[0] = 0;
      out[1] = 0;
      out[2] = 0;
      out[3] = 1;
      cb(out, u, v, x, y);
      const i = (y * size + x) * 4;
      d[i] = sat(out[0]) * 255;
      d[i + 1] = sat(out[1]) * 255;
      d[i + 2] = sat(out[2]) * 255;
      d[i + 3] = sat(out[3]) * 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

/** Float32 のハイトフィールドを作る。 */
function field(size, cb) {
  const f = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    const v = (y + 0.5) / size;
    for (let x = 0; x < size; x++) {
      f[y * size + x] = cb((x + 0.5) / size, v, x, y);
    }
  }
  return f;
}

/** キャンバスの R チャンネルを Float32 フィールドとして読み出す。 */
function fieldFromCanvas(canvas) {
  const size = canvas.width;
  const ctx = canvas.getContext('2d');
  const d = ctx.getImageData(0, 0, size, size).data;
  const f = new Float32Array(size * size);
  for (let i = 0; i < f.length; i++) f[i] = d[i * 4] / 255;
  return f;
}

/** ラップ付き分離ボックスブラー（溝を滑らかにする）。 */
function blurField(src, size, radius) {
  if (radius <= 0) return src;
  const tmp = new Float32Array(size * size);
  const dst = new Float32Array(size * size);
  const n = radius * 2 + 1;
  for (let y = 0; y < size; y++) {
    const row = y * size;
    for (let x = 0; x < size; x++) {
      let s = 0;
      for (let k = -radius; k <= radius; k++) s += src[row + (((x + k) % size) + size) % size];
      tmp[row + x] = s / n;
    }
  }
  for (let x = 0; x < size; x++) {
    for (let y = 0; y < size; y++) {
      let s = 0;
      for (let k = -radius; k <= radius; k++) s += tmp[((((y + k) % size) + size) % size) * size + x];
      dst[y * size + x] = s / n;
    }
  }
  return dst;
}

/**
 * ハイトフィールドからソーベルでノーマルマップを起こす（タンジェント空間 / OpenGL 系）。
 * flipY = true のキャンバステクスチャに合わせ、G は下向き微分をそのまま使う。
 */
function normalFromHeight(height, size, strength = 2.0) {
  const at = (x, y) => height[((((y % size) + size) % size) * size) + (((x % size) + size) % size)];
  return paint(size, (out, u, v, x, y) => {
    const tl = at(x - 1, y - 1), t = at(x, y - 1), tr = at(x + 1, y - 1);
    const l = at(x - 1, y), r = at(x + 1, y);
    const bl = at(x - 1, y + 1), b = at(x, y + 1), br = at(x + 1, y + 1);
    const gx = (tr + 2 * r + br) - (tl + 2 * l + bl);
    const gy = (bl + 2 * b + br) - (tl + 2 * t + tr);
    let nx = -gx * strength;
    let ny = gy * strength;
    const nz = 1;
    const inv = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz);
    out[0] = nx * inv * 0.5 + 0.5;
    out[1] = ny * inv * 0.5 + 0.5;
    out[2] = nz * inv * 0.5 + 0.5;
  });
}

/* ---- 構造マスク ---- */

/** 再帰二分割でパネル矩形を作る。 */
function splitPanels(rng, x0, y0, x1, y1, depth, out, minSize) {
  const w = x1 - x0;
  const h = y1 - y0;
  if (depth <= 0 || (w < minSize * 2 && h < minSize * 2) || (depth < 3 && rng() < 0.22)) {
    out.push([x0, y0, x1, y1]);
    return;
  }
  if (w >= h) {
    const s = x0 + w * (0.32 + 0.36 * rng());
    splitPanels(rng, x0, y0, s, y1, depth - 1, out, minSize);
    splitPanels(rng, s, y0, x1, y1, depth - 1, out, minSize);
  } else {
    const s = y0 + h * (0.32 + 0.36 * rng());
    splitPanels(rng, x0, y0, x1, s, depth - 1, out, minSize);
    splitPanels(rng, x0, s, x1, y1, depth - 1, out, minSize);
  }
}

/**
 * パネルラインをキャンバスにラスタライズして 0..1 のエッジ近接フィールドを返す。
 * ボルトも打つ（丸い凸）。
 */
function panelField(size, { seed = 7, depth = 5, lineWidth = 2.2, minSize = 0.13, bolts = true } = {}) {
  const rng = makeRng(seed);
  const rects = [];
  splitPanels(rng, 0, 0, 1, 1, depth, rects, minSize);

  const canvas = makeCanvas(size);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, size, size);
  ctx.strokeStyle = '#fff';
  ctx.lineWidth = lineWidth;
  ctx.lineJoin = 'miter';
  for (const [x0, y0, x1, y1] of rects) {
    ctx.strokeRect(x0 * size, y0 * size, (x1 - x0) * size, (y1 - y0) * size);
  }

  const lines = fieldFromCanvas(canvas);

  // 板ごとの塗装ロットの違い（0.5 中心の微妙な明暗差）
  ctx.fillStyle = '#808080';
  ctx.fillRect(0, 0, size, size);
  for (const [x0, y0, x1, y1] of rects) {
    const g = Math.round(128 + (rng() - 0.5) * 78);
    ctx.fillStyle = `rgb(${g},${g},${g})`;
    ctx.fillRect(Math.floor(x0 * size), Math.floor(y0 * size), Math.ceil((x1 - x0) * size), Math.ceil((y1 - y0) * size));
  }
  const shade = fieldFromCanvas(canvas);

  // ボルト（凸）は別フィールドに
  let boltField = null;
  if (bolts) {
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = '#fff';
    const inset = size * 0.022;
    const r = Math.max(1.1, size * 0.0038);
    for (const [x0, y0, x1, y1] of rects) {
      if ((x1 - x0) * (y1 - y0) < 0.012) continue;
      const px = [x0 * size + inset, x1 * size - inset];
      const py = [y0 * size + inset, y1 * size - inset];
      for (const bx of px) {
        for (const by of py) {
          ctx.beginPath();
          ctx.arc(bx, by, r, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
    boltField = blurField(fieldFromCanvas(canvas), size, 1);
  }

  return { rects, lines, shade, soft: blurField(lines, size, 2), bolts: boltField };
}

/** 垂直の雨だれ / 汚水筋。t は上端からの距離。 */
function streak(u, t, seed, { density = 48, sharp = 3.0, minLen = 0.2, maxLen = 0.95 } = {}) {
  const w = vnoise(u, 0.5, density, 1, seed);
  const weight = Math.pow(w, sharp);
  if (weight < 0.004) return 0;
  const start = 0.02 + 0.5 * vnoise(u, 0.31, density, 1, seed + 17);
  const len = minLen + (maxLen - minLen) * vnoise(u, 0.77, density, 1, seed + 41);
  const body = smoothstep(start, start + 0.04, t) * (1 - smoothstep(start + len, start + len + 0.28, t));
  const wobble = 0.55 + 0.85 * fbm(u, t, { grid: 6, octaves: 4, seed: seed + 5, sx: 14, sy: 1 });
  return sat(body * weight * wobble * 1.8);
}

/* ==========================================================================
 * 1. マテリアルライブラリ
 * ========================================================================== */

const PALETTE = {
  concrete: 0x6b6f73,
  rust: 0x6a4a38,
  dirtyWhite: 0xc8ccd0,
  armor: 0xaeb4ba,
  frame: 0x2a2e33,
  hazard: 0xc8a52e,
};

/**
 * 地表付近だけ濃くなる追加ヘイズのパラメータ。FogExp2 は距離のみで高さを見ないため
 * MaterialLibrary._applyHeightFog() が各マテリアルの onBeforeCompile で世界 Y 座標を
 * 参照する追加ブレンド項を注入する。buildEnvironment() がフォグ色に合わせて
 * color を更新する（値は shader compile 時に読まれるので呼び出し順に依存しない）。
 */
const HEIGHT_FOG = {
  color: new THREE.Color(0xc4c9c2),
  y0: 6.0, // これ以下は最大までヘイズが乗る（地表・低所の戦闘レイヤー）
  y1: 150.0, // これを超えると素通し（塔がヘイズを突き抜けて見える＝AC4 の見え方）
  strength: 0.52, // 地表ヘイズは高さ項に多く負わせ、距離フォグ側の密度を下げる分を補う
};

export class MaterialLibrary {
  /**
   * @param {THREE.WebGLRenderer} renderer 異方性フィルタの上限取得に使う
   */
  constructor(renderer) {
    this.renderer = renderer || null;
    this.maxAnisotropy = renderer && renderer.capabilities ? renderer.capabilities.getMaxAnisotropy() : 8;
    this._materials = new Map(); // key -> Material
    this._emissive = new Map(); // key -> MeshBasicMaterial
    this._texSets = new Map(); // key -> { map, orm, normalMap, alphaMap }
    this._textures = new Set(); // 破棄用
  }

  /* ---- テクスチャ生成の下ごしらえ ---- */

  _tex(canvas, srgb) {
    const t = new THREE.CanvasTexture(canvas);
    t.wrapS = THREE.RepeatWrapping;
    t.wrapT = THREE.RepeatWrapping;
    t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.generateMipmaps = true;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.magFilter = THREE.LinearFilter;
    t.anisotropy = this.maxAnisotropy;
    t.needsUpdate = true;
    this._textures.add(t);
    return t;
  }

  _set(key, builder) {
    let s = this._texSets.get(key);
    if (!s) {
      s = builder();
      this._texSets.set(key, s);
    }
    return s;
  }

  /* ---- 各サーフェスのテクスチャセット ---- */

  /** 塗装装甲：パネル / ボルト / エッジ摩耗 / 上部からの汚れ。アルベドは無彩色で color 側から染める。 */
  _armorTex() {
    return this._set('armor', () => {
      const S = 512;
      const P = panelField(S, { seed: 21, depth: 6, lineWidth: 1.9, minSize: 0.11 });
      const grime = field(S, (u, v) => fbm(u, v, { grid: 3, octaves: 5, seed: 91 }));
      const micro = field(S, (u, v) => fbm(u, v, { grid: 64, octaves: 3, seed: 33 }));
      const wearN = field(S, (u, v) => fbm(u, v, { grid: 24, octaves: 4, seed: 55 }));
      const scratch = field(S, (u, v) => Math.pow(ridged(u, v, { grid: 5, octaves: 4, seed: 77, sx: 26, sy: 1 }), 9));

      // エッジ摩耗：パネル際でノイズが閾値を超えた箇所だけ塗装が剥げる
      const wear = new Float32Array(S * S);
      for (let i = 0; i < wear.length; i++) {
        const near = sat(P.soft[i] * 2.3);
        const edge = sat((near * (0.42 + wearN[i] * 1.25) - 0.42) * 2.4);
        // パネル面の中ほどにも僅かに擦れた塗装剥がれを散らす
        const patch = sat((wearN[i] - 0.76) * 5.0) * 0.55;
        wear[i] = sat(Math.max(edge, patch));
      }

      const height = new Float32Array(S * S);
      for (let i = 0; i < height.length; i++) {
        height[i] = 0.5 - P.soft[i] * 0.40 + (P.bolts ? P.bolts[i] * 0.16 : 0) + micro[i] * 0.05 + wear[i] * 0.03;
      }

      const map = paint(S, (out, u, v, x, y) => {
        const i = y * S + x;
        const g = grime[i];
        const dirt = sat(smoothstep(0.45, 0.95, g) * 0.55 + streak(u, v, 303, { density: 26, sharp: 4.2 }) * 0.42);
        let base = 0.82 + (micro[i] - 0.5) * 0.10;
        base *= 0.90 + P.shade[i] * 0.21; // 板ごとの塗装ロット差
        base *= 1 - P.soft[i] * 0.26; // 溝は僅かに暗い
        base *= 1 - sat(P.soft[i] * (0.5 + g)) * 0.40; // 溝に溜まる煤
        base *= 1 - dirt * 0.38;
        base += (P.bolts ? P.bolts[i] : 0) * 0.06;
        // 剥げは下地の生地金属（僅かに温かいグレー）
        const bare = wear[i];
        out[0] = lerp(base, 0.62 + scratch[i] * 0.18, bare);
        out[1] = lerp(base * 0.995, 0.61 + scratch[i] * 0.18, bare);
        out[2] = lerp(base * 0.985, 0.59 + scratch[i] * 0.17, bare) - dirt * 0.03;
      });

      const orm = paint(S, (out, u, v, x, y) => {
        const i = y * S + x;
        const g = grime[i];
        const dirt = sat(smoothstep(0.42, 0.95, g) * 0.7 + streak(u, v, 303, { density: 26, sharp: 4.2 }));
        const ao = 1 - P.soft[i] * 0.55 - dirt * 0.10;
        let rough = 0.26 + dirt * 0.32 + (micro[i] - 0.5) * 0.10 + P.soft[i] * 0.18;
        rough += (P.shade[i] - 0.5) * 0.10 + scratch[i] * 0.14; // 板差 + 細かい擦り傷
        rough = lerp(rough, 0.50 - scratch[i] * 0.16, wear[i]);
        const metal = lerp(0.04, 0.92, wear[i]);
        out[0] = ao;
        out[1] = rough;
        out[2] = metal;
      });

      return {
        map: this._tex(map, true),
        orm: this._tex(orm, false),
        normalMap: this._tex(normalFromHeight(height, S, 2.6), false),
      };
    });
  }

  /** 生地の機械加工金属：ヘアライン（異方性擬似）＋細かい擦り傷。 */
  _metalTex(worn) {
    const key = worn ? 'metalWorn' : 'metalBare';
    return this._set(key, () => {
      const S = 512;
      const hair = field(S, (u, v) => fbm(u, v, { grid: 4, octaves: 5, seed: 12, sx: 48, sy: 1 }));
      const hair2 = field(S, (u, v) => fbm(u, v, { grid: 8, octaves: 3, seed: 88, sx: 96, sy: 2 }));
      const grime = field(S, (u, v) => fbm(u, v, { grid: 3, octaves: 5, seed: 61 }));
      const nick = field(S, (u, v) => Math.pow(ridged(u, v, { grid: 7, octaves: 4, seed: 143, sx: 9, sy: 5 }), 18));

      const height = new Float32Array(S * S);
      for (let i = 0; i < height.length; i++) {
        height[i] = 0.5 + (hair[i] - 0.5) * 0.16 + (hair2[i] - 0.5) * 0.08 + nick[i] * 0.22;
      }

      const map = paint(S, (out, u, v, x, y) => {
        const i = y * S + x;
        let b = 0.82 + (hair[i] - 0.5) * 0.09 + (hair2[i] - 0.5) * 0.05 + nick[i] * 0.07;
        if (worn) {
          const dirt = sat(smoothstep(0.40, 0.92, grime[i]) + streak(u, v, 909, { density: 22, sharp: 3.4 }) * 0.8);
          b *= 1 - dirt * 0.46;
          out[0] = b * 1.02;
          out[1] = b * 0.98;
          out[2] = b * 0.93 - dirt * 0.02;
          return;
        }
        out[0] = b * 1.01;
        out[1] = b;
        out[2] = b * 1.02;
      });

      const orm = paint(S, (out, u, v, x, y) => {
        const i = y * S + x;
        // ヘアライン方向にラフネスを揺らして異方性らしい伸びたハイライトを作る
        let rough = (worn ? 0.38 : 0.28) + (hair[i] - 0.5) * 0.30 + (hair2[i] - 0.5) * 0.16 - nick[i] * 0.08;
        let metal = worn ? 0.92 : 1.0;
        if (worn) {
          const dirt = sat(smoothstep(0.40, 0.92, grime[i]) + streak(u, v, 909, { density: 22, sharp: 3.4 }) * 0.8);
          rough += dirt * 0.34;
          metal -= dirt * 0.38;
        }
        out[0] = 1 - nick[i] * 0.2;
        out[1] = clamp(rough, 0.05, 0.95);
        out[2] = metal;
      });

      return {
        map: this._tex(map, true),
        orm: this._tex(orm, false),
        normalMap: this._tex(normalFromHeight(height, S, worn ? 1.6 : 1.1), false),
      };
    });
  }

  /** コンクリート：脱色・斑・骨材・型枠目地・垂れ染み。 */
  _concreteTex(stained) {
    const key = stained ? 'concreteStained' : 'concrete';
    return this._set(key, () => {
      const S = 1024;
      const blotch = field(S, (u, v) => fbm(u, v, { grid: 3, octaves: 6, seed: 5 }));
      const mid = field(S, (u, v) => fbm(u, v, { grid: 12, octaves: 4, seed: 71 }));
      const aggregate = field(S, (u, v) => fbm(u, v, { grid: 120, octaves: 2, seed: 23 }));
      const pores = field(S, (u, v) => Math.pow(vnoise(u, v, 200, 200, 401), 10));
      // ひび：細く・まばらに。低周波マスクで一部の領域にしか出さない
      const crack = field(S, (u, v) => {
        const mask = smoothstep(0.54, 0.74, fbm(u, v, { grid: 3, octaves: 3, seed: 1201 }));
        return Math.pow(ridged(u, v, { grid: 9, octaves: 4, seed: 909 }), 26) * mask;
      });

      // 型枠の目地（水平 2 本 + 垂直 1 本）と型枠タイ穴
      const seams = new Float32Array(S * S);
      const holes = new Float32Array(S * S);
      for (let y = 0; y < S; y++) {
        const v = (y + 0.5) / S;
        for (let x = 0; x < S; x++) {
          const u = (x + 0.5) / S;
          const jitter = (fbm(u, v, { grid: 8, octaves: 3, seed: 5 }) - 0.5) * 0.006;
          const dv = Math.min(Math.abs(v - 0.5 + jitter), Math.abs(v - 0.0 + jitter), Math.abs(v - 1.0 + jitter));
          const du = Math.min(Math.abs(u - 0.5 + jitter), Math.abs(u - 0.0 + jitter), Math.abs(u - 1.0 + jitter));
          seams[y * S + x] = Math.max(1 - smoothstep(0.0010, 0.0040, dv), (1 - smoothstep(0.0010, 0.0035, du)) * 0.7);
          // タイ穴
          const hx = ((u * 4) % 1) - 0.5;
          const hy = ((v * 2) % 1) - 0.5;
          const d = Math.sqrt(hx * hx + hy * hy);
          holes[y * S + x] = 1 - smoothstep(0.012, 0.03, d);
        }
      }

      const height = new Float32Array(S * S);
      for (let i = 0; i < height.length; i++) {
        height[i] =
          0.5 + (blotch[i] - 0.5) * 0.22 + (mid[i] - 0.5) * 0.14 + (aggregate[i] - 0.5) * 0.14 -
          pores[i] * 0.26 - seams[i] * 0.45 - holes[i] * 0.5 - crack[i] * 0.5;
      }

      const map = paint(S, (out, u, v, x, y) => {
        const i = y * S + x;
        let b = 0.575 + (blotch[i] - 0.5) * 0.26 + (mid[i] - 0.5) * 0.125 + (aggregate[i] - 0.5) * 0.07;
        b -= pores[i] * 0.15 + seams[i] * 0.17 + holes[i] * 0.22 + crack[i] * 0.24;
        // 微妙に青緑〜灰色に転ぶ
        let r = b * 1.00;
        let g = b * 1.015;
        let bl = b * 1.03;
        if (stained) {
          const st = sat(streak(u, v, 771, { density: 18, sharp: 2.6, minLen: 0.35, maxLen: 1.1 }) * 1.15);
          const st2 = sat(streak(u, v, 1442, { density: 44, sharp: 4.5, minLen: 0.15, maxLen: 0.7 }));
          const rusty = st * (0.35 + 0.65 * fbm(u, v, { grid: 5, octaves: 3, seed: 17 }));
          r = lerp(r, 0.30 + 0.12 * mid[i], sat(st * 0.75)) + rusty * 0.085;
          g = lerp(g, 0.265 + 0.10 * mid[i], sat(st * 0.80)) + rusty * 0.040;
          bl = lerp(bl, 0.245 + 0.09 * mid[i], sat(st * 0.85));
          const soot = sat(st2 * 0.7);
          r *= 1 - soot * 0.26; g *= 1 - soot * 0.27; bl *= 1 - soot * 0.26;
          // 上部からの黒ずみ
          const top = (1 - smoothstep(0.0, 0.30, v)) * 0.20 * (0.4 + mid[i]);
          r *= 1 - top; g *= 1 - top; bl *= 1 - top;
        }
        out[0] = r; out[1] = g; out[2] = bl;
      });

      const orm = paint(S, (out, u, v, x, y) => {
        const i = y * S + x;
        const ao = 1 - pores[i] * 0.5 - seams[i] * 0.45 - holes[i] * 0.55 - crack[i] * 0.4 - sat(1 - blotch[i]) * 0.10;
        let rough = 0.90 + (aggregate[i] - 0.5) * 0.10 + (blotch[i] - 0.5) * 0.08;
        if (stained) {
          const st = sat(streak(u, v, 771, { density: 18, sharp: 2.6, minLen: 0.35, maxLen: 1.1 }) * 1.15);
          rough = lerp(rough, 0.62, st * 0.6); // 濡れ跡は僅かに滑らか
        }
        out[0] = ao;
        out[1] = clamp(rough, 0.4, 1.0);
        out[2] = 0.0;
      });

      return {
        map: this._tex(map, true),
        orm: this._tex(orm, false),
        // 1 px のノイズはスペキュラエイリアスの元なので軽くぼかしてから微分する
        normalMap: this._tex(normalFromHeight(blurField(height, S, 1), S, 1.9), false),
      };
    });
  }

  /** 錆びた鋼板：層状の錆ブロッチ + 孔食 + 塗装残り。 */
  _rustTex() {
    return this._set('rust', () => {
      const S = 512;
      const P = panelField(S, { seed: 5, depth: 4, lineWidth: 2.6, minSize: 0.22 });
      const big = field(S, (u, v) => fbm(u, v, { grid: 3, octaves: 6, seed: 313 }));
      const mid = field(S, (u, v) => fbm(u, v, { grid: 10, octaves: 5, seed: 707 }));
      const fine = field(S, (u, v) => fbm(u, v, { grid: 22, octaves: 3, seed: 131 }));
      const pit = field(S, (u, v) => Math.pow(vnoise(u, v, 150, 150, 991), 10));

      // 錆は溶接線・縁から広がり、重力で下側ほど育つ
      const rustAmt = new Float32Array(S * S);
      for (let i = 0; i < rustAmt.length; i++) {
        const v = (Math.floor(i / S) + 0.5) / S;
        const gravity = 0.06 + 0.20 * v;
        rustAmt[i] = sat((big[i] * 0.52 + mid[i] * 0.34 + P.soft[i] * 0.42 + gravity - 0.50) * 2.4);
      }

      const height = new Float32Array(S * S);
      for (let i = 0; i < height.length; i++) {
        height[i] = 0.5 - P.soft[i] * 0.45 + rustAmt[i] * (fine[i] - 0.35) * 0.28 - pit[i] * 0.35 + (fine[i] - 0.5) * 0.05;
      }

      const map = paint(S, (out, u, v, x, y) => {
        const i = y * S + x;
        const r = rustAmt[i];
        const drip = sat(streak(u, v, 55, { density: 20, sharp: 3.4, minLen: 0.3, maxLen: 1.0 }));
        const rr = sat(r + drip * 0.55);
        // 下地：色褪せた工業塗装が残る暗い鋼
        const steelBase = 0.36 + (fine[i] - 0.5) * 0.09 - P.soft[i] * 0.10;
        // 錆は明暗の層（濃いチョコ〜くすんだ土色。彩度は強く抑える）
        const t = sat(fine[i] * 0.28 + mid[i] * 0.55 + big[i] * 0.25);
        const shade = 0.74 + 0.36 * big[i];
        const cr = lerp(0.235, 0.475, t) * shade;
        const cg = lerp(0.150, 0.300, t) * shade;
        const cb = lerp(0.115, 0.212, t) * shade;
        out[0] = lerp(steelBase * 0.98, cr, rr) - pit[i] * 0.05;
        out[1] = lerp(steelBase * 1.00, cg, rr) - pit[i] * 0.045;
        out[2] = lerp(steelBase * 1.07, cb, rr) - pit[i] * 0.04;
      });

      const orm = paint(S, (out, u, v, x, y) => {
        const i = y * S + x;
        const drip = sat(streak(u, v, 55, { density: 20, sharp: 3.4, minLen: 0.3, maxLen: 1.0 }));
        const rr = sat(rustAmt[i] + drip * 0.55);
        out[0] = 1 - P.soft[i] * 0.4 - pit[i] * 0.4 - rr * 0.12;
        out[1] = clamp(lerp(0.52 + (fine[i] - 0.5) * 0.18, 0.94, rr), 0.2, 1.0);
        out[2] = lerp(0.88, 0.06, rr); // 錆びた所は金属反射を失う
      });

      return {
        map: this._tex(map, true),
        orm: this._tex(orm, false),
        normalMap: this._tex(normalFromHeight(blurField(height, S, 1), S, 1.7), false),
      };
    });
  }

  /** ハザードストライプ：黄黒の斜め縞、剥げと油汚れ付き。 */
  _hazardTex() {
    return this._set('hazard', () => {
      const S = 512;
      const grime = field(S, (u, v) => fbm(u, v, { grid: 4, octaves: 5, seed: 411 }));
      const chip = field(S, (u, v) => fbm(u, v, { grid: 26, octaves: 4, seed: 88 }));
      const scratch = field(S, (u, v) => Math.pow(ridged(u, v, { grid: 6, octaves: 4, seed: 222, sx: 18, sy: 3 }), 8));
      const micro = field(S, (u, v) => fbm(u, v, { grid: 90, octaves: 2, seed: 3 }));

      // 4 本の斜め縞（タイル可能にするため u+v の周期を整数にする）
      const stripe = (u, v) => {
        const s = (u + v) * 4;
        const f = s - Math.floor(s);
        const edge = 0.03;
        return smoothstep(0.5 - edge, 0.5 + edge, f) * (1 - smoothstep(1.0 - edge, 1.0, f));
      };

      const height = new Float32Array(S * S);
      for (let i = 0; i < height.length; i++) height[i] = 0.5 + (micro[i] - 0.5) * 0.35 + scratch[i] * 0.3;

      const map = paint(S, (out, u, v, x, y) => {
        const i = y * S + x;
        const s = stripe(u, v);
        const dirt = sat(smoothstep(0.38, 0.9, grime[i]) * 0.9 + streak(u, v, 61, { density: 30, sharp: 4 }) * 0.7);
        const worn = sat((chip[i] - 0.52) * 4.0) * 0.85 + scratch[i] * 0.5;
        // 黄と黒（黒は完全な黒でなく煤けた炭色）
        let r = lerp(0.055, 0.62, s);
        let g = lerp(0.052, 0.44, s);
        let b = lerp(0.050, 0.075, s);
        // 剥げると下地の亜鉛メッキ
        r = lerp(r, 0.36, worn); g = lerp(g, 0.36, worn); b = lerp(b, 0.35, worn);
        const d = 1 - dirt * 0.55;
        out[0] = r * d * (0.9 + micro[i] * 0.2);
        out[1] = g * d * (0.9 + micro[i] * 0.2);
        out[2] = b * d * (0.9 + micro[i] * 0.2);
      });

      const orm = paint(S, (out, u, v, x, y) => {
        const i = y * S + x;
        const dirt = sat(smoothstep(0.38, 0.9, grime[i]) + streak(u, v, 61, { density: 30, sharp: 4 }) * 0.7);
        const worn = sat((chip[i] - 0.52) * 4.0) * 0.85 + scratch[i] * 0.5;
        out[0] = 1 - dirt * 0.12;
        out[1] = clamp(0.42 + dirt * 0.34 + (micro[i] - 0.5) * 0.2 - worn * 0.1, 0.15, 1.0);
        out[2] = lerp(0.05, 0.8, sat(worn));
      });

      return {
        map: this._tex(map, true),
        orm: this._tex(orm, false),
        normalMap: this._tex(normalFromHeight(height, S, 1.4), false),
      };
    });
  }

  /** グレーチング：alphaMap で穴を開ける + 滑り止めの縞。 */
  _grateTex() {
    return this._set('grate', () => {
      const S = 512;
      const cells = 6; // タイル内のスロット数
      const barW = 0.16; // バーの幅（セル比）
      const slot = (u, v) => {
        // 縦バー + 横リブ
        const fu = (u * cells) % 1;
        const fv = (v * (cells * 0.5)) % 1;
        const du = Math.min(fu, 1 - fu);
        const dv = Math.min(fv, 1 - fv);
        const bar = 1 - smoothstep(barW * 0.5, barW * 0.5 + 0.05, du);
        const rib = 1 - smoothstep(barW * 0.35, barW * 0.35 + 0.05, dv);
        return sat(Math.max(bar, rib));
      };

      const grime = field(S, (u, v) => fbm(u, v, { grid: 5, octaves: 5, seed: 505 }));
      const micro = field(S, (u, v) => fbm(u, v, { grid: 70, octaves: 3, seed: 17 }));
      const solid = field(S, (u, v) => slot(u, v));

      const alpha = paint(S, (out, u, v, x, y) => {
        const a = solid[y * S + x] > 0.5 ? 1 : 0;
        out[0] = a; out[1] = a; out[2] = a;
      });

      const height = new Float32Array(S * S);
      for (let i = 0; i < height.length; i++) height[i] = 0.5 + solid[i] * 0.25 + (micro[i] - 0.5) * 0.3;

      const map = paint(S, (out, u, v, x, y) => {
        const i = y * S + x;
        const dirt = sat(smoothstep(0.4, 0.92, grime[i]));
        let b = 0.33 + (micro[i] - 0.5) * 0.12 - dirt * 0.09;
        // 踏まれて磨り減った上面は少し明るい
        b += solid[i] * 0.14 * (0.4 + micro[i]);
        out[0] = b * 1.03; out[1] = b; out[2] = b * 0.96;
      });

      const orm = paint(S, (out, u, v, x, y) => {
        const i = y * S + x;
        const dirt = sat(smoothstep(0.4, 0.92, grime[i]));
        out[0] = 1;
        out[1] = clamp(0.52 + dirt * 0.3 + (micro[i] - 0.5) * 0.25, 0.2, 1.0);
        out[2] = 0.85 - dirt * 0.35;
      });

      return {
        map: this._tex(map, true),
        orm: this._tex(orm, false),
        normalMap: this._tex(normalFromHeight(height, S, 1.8), false),
        alphaMap: this._tex(alpha, false),
      };
    });
  }

  /** ゴム / 樹脂：微細な粒とムラだけ。 */
  _rubberTex() {
    return this._set('rubber', () => {
      const S = 512;
      const micro = field(S, (u, v) => fbm(u, v, { grid: 96, octaves: 3, seed: 61 }));
      const blob = field(S, (u, v) => fbm(u, v, { grid: 6, octaves: 4, seed: 191 }));
      const height = new Float32Array(S * S);
      for (let i = 0; i < height.length; i++) height[i] = 0.5 + (micro[i] - 0.5) * 0.6 + (blob[i] - 0.5) * 0.1;

      const map = paint(S, (out, u, v, x, y) => {
        const i = y * S + x;
        const b = 0.145 + (micro[i] - 0.5) * 0.05 + (blob[i] - 0.5) * 0.04;
        out[0] = b; out[1] = b * 1.02; out[2] = b * 1.05;
      });

      const orm = paint(S, (out, u, v, x, y) => {
        const i = y * S + x;
        out[0] = 1;
        out[1] = clamp(0.82 + (micro[i] - 0.5) * 0.22 + (blob[i] - 0.5) * 0.12, 0.5, 1.0);
        out[2] = 0.0;
      });

      return {
        map: this._tex(map, true),
        orm: this._tex(orm, false),
        normalMap: this._tex(normalFromHeight(height, S, 1.2), false),
      };
    });
  }

  /* ---- マテリアル生成 ---- */

  _armorMaterial(colorHex, opts = {}) {
    const t = this._armorTex();
    return new THREE.MeshPhysicalMaterial({
      color: colorHex,
      map: t.map,
      roughnessMap: t.orm,
      metalnessMap: t.orm,
      normalMap: t.normalMap,
      normalScale: new THREE.Vector2(0.95, 0.95),
      roughness: opts.roughness ?? 1.0,
      metalness: opts.metalness ?? 1.0,
      clearcoat: opts.clearcoat ?? 0.45,
      clearcoatRoughness: opts.clearcoatRoughness ?? 0.28,
      envMapIntensity: opts.envMapIntensity ?? 1.0,
      dithering: true,
    });
  }

  _create(name) {
    switch (name) {
      /* --- 塗装装甲 --- */
      case 'armorWhite':
        return this._armorMaterial(PALETTE.dirtyWhite, { clearcoat: 0.70, clearcoatRoughness: 0.13 });
      case 'armorGrey':
        return this._armorMaterial(PALETTE.armor, { clearcoat: 0.62, clearcoatRoughness: 0.17 });
      case 'armorDark':
        return this._armorMaterial(0x50565d, { clearcoat: 0.55, clearcoatRoughness: 0.22 });
      case 'enemyArmor':
        return this._armorMaterial(0x6f6a58, { clearcoat: 0.30, clearcoatRoughness: 0.42, envMapIntensity: 0.9 });
      case 'bossArmor':
        return this._armorMaterial(0x5c2c33, { clearcoat: 0.75, clearcoatRoughness: 0.16, envMapIntensity: 1.15 });

      /* --- 構造フレーム（塗装のない暗い鋳造材） --- */
      case 'frame': {
        const t = this._metalTex(true);
        return new THREE.MeshStandardMaterial({
          color: 0x8b9198,
          map: t.map,
          roughnessMap: t.orm,
          metalnessMap: t.orm,
          normalMap: t.normalMap,
          normalScale: new THREE.Vector2(1.1, 1.1),
          roughness: 0.90,
          metalness: 0.95,
          envMapIntensity: 1.05,
          dithering: true,
        });
      }

      /* --- 生地金属 --- */
      case 'metalBare': {
        const t = this._metalTex(false);
        return new THREE.MeshStandardMaterial({
          color: 0xffffff,
          map: t.map,
          roughnessMap: t.orm,
          metalnessMap: t.orm,
          normalMap: t.normalMap,
          normalScale: new THREE.Vector2(0.55, 0.55),
          roughness: 1.0,
          metalness: 1.0,
          envMapIntensity: 1.25,
          dithering: true,
        });
      }
      case 'metalWorn': {
        const t = this._metalTex(true);
        return new THREE.MeshStandardMaterial({
          color: 0xdfe3e7,
          map: t.map,
          roughnessMap: t.orm,
          metalnessMap: t.orm,
          normalMap: t.normalMap,
          normalScale: new THREE.Vector2(0.9, 0.9),
          roughness: 0.92,
          metalness: 1.0,
          envMapIntensity: 1.05,
          dithering: true,
        });
      }

      /* --- コンクリート --- */
      case 'concrete': {
        const t = this._concreteTex(false);
        return new THREE.MeshStandardMaterial({
          color: 0xa6a8a7,
          map: t.map,
          roughnessMap: t.orm,
          metalnessMap: t.orm,
          normalMap: t.normalMap,
          normalScale: new THREE.Vector2(1.15, 1.15),
          roughness: 1.0,
          metalness: 1.0,
          envMapIntensity: 0.70,
          dithering: true,
        });
      }
      case 'concreteStained': {
        const t = this._concreteTex(true);
        return new THREE.MeshStandardMaterial({
          color: 0x9a9c9b,
          map: t.map,
          roughnessMap: t.orm,
          metalnessMap: t.orm,
          normalMap: t.normalMap,
          normalScale: new THREE.Vector2(1.2, 1.2),
          roughness: 1.0,
          metalness: 1.0,
          envMapIntensity: 0.66,
          dithering: true,
        });
      }

      /* --- 錆 --- */
      case 'rustedSteel': {
        const t = this._rustTex();
        return new THREE.MeshStandardMaterial({
          color: 0xf2ece8,
          map: t.map,
          roughnessMap: t.orm,
          metalnessMap: t.orm,
          normalMap: t.normalMap,
          normalScale: new THREE.Vector2(1.0, 1.0),
          roughness: 1.0,
          metalness: 1.0,
          envMapIntensity: 0.9,
          dithering: true,
        });
      }

      /* --- ハザード縞 --- */
      case 'hazardStripe': {
        const t = this._hazardTex();
        return new THREE.MeshStandardMaterial({
          color: 0xffffff,
          map: t.map,
          roughnessMap: t.orm,
          metalnessMap: t.orm,
          normalMap: t.normalMap,
          normalScale: new THREE.Vector2(0.8, 0.8),
          roughness: 1.0,
          metalness: 1.0,
          envMapIntensity: 0.85,
          dithering: true,
        });
      }

      /* --- グレーチング --- */
      case 'grate': {
        const t = this._grateTex();
        return new THREE.MeshStandardMaterial({
          color: 0xd8dde1,
          map: t.map,
          roughnessMap: t.orm,
          metalnessMap: t.orm,
          normalMap: t.normalMap,
          alphaMap: t.alphaMap,
          alphaTest: 0.5,
          side: THREE.DoubleSide,
          normalScale: new THREE.Vector2(1.0, 1.0),
          roughness: 1.0,
          metalness: 1.0,
          envMapIntensity: 0.95,
          dithering: true,
        });
      }

      /* --- 暗いスモークガラス（コクピット / センサ） --- */
      case 'glassDark':
        return new THREE.MeshPhysicalMaterial({
          color: 0x090d12,
          roughness: 0.075,
          metalness: 0.25,
          clearcoat: 1.0,
          clearcoatRoughness: 0.045,
          reflectivity: 0.72,
          transparent: true,
          opacity: 0.86,
          envMapIntensity: 2.0,
          side: THREE.FrontSide,
          dithering: true,
        });

      /* --- ゴム / ダンパ --- */
      case 'rubber': {
        const t = this._rubberTex();
        return new THREE.MeshStandardMaterial({
          color: 0x8e9296,
          map: t.map,
          roughnessMap: t.orm,
          metalnessMap: t.orm,
          normalMap: t.normalMap,
          normalScale: new THREE.Vector2(0.7, 0.7),
          roughness: 1.0,
          metalness: 1.0,
          envMapIntensity: 0.35,
          dithering: true,
        });
      }

      default:
        throw new Error(`MaterialLibrary: 未知のマテリアル名 "${name}"`);
    }
  }

  /* ---- public API ---- */

  /**
   * 名前でマテリアルを取得（キャッシュ共有）。
   * overrides は THREE のプロパティをそのまま上書きするほか、
   *   textureRepeat: [x, y]  … map/normal/orm/alpha を複製してリピートを変える
   * という特別キーを受け付ける。overrides が同一なら同じインスタンスを返す。
   * @param {string} name
   * @param {object} [overrides]
   * @returns {THREE.Material}
   */
  get(name, overrides) {
    const key = overrides ? `${name}|${stableKey(overrides)}` : name;
    const hit = this._materials.get(key);
    if (hit) return hit;

    const mat = this._create(name);
    mat.name = name;
    if (overrides) this._applyOverrides(mat, overrides);
    this._applyHeightFog(mat);
    this._materials.set(key, mat);
    return mat;
  }

  /**
   * 世界 Y 座標に基づく «地表だけ濃いヘイズ» を標準 fog チャンクの直後に注入する。
   * 距離フォグの fogFactor をそのまま掛けるので、カメラに近い（＝距離フォグが
   * 効いていない）ものは高さに関係なく色が乗らない —— コックピット越しの機体や
   * ヒーローショットの機体自体が不用意に霞むことはない。
   */
  _applyHeightFog(mat) {
    if (!mat || mat.fog === false || !('color' in mat)) return;
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uHeightFogColor = { value: HEIGHT_FOG.color };
      shader.uniforms.uHeightFogY0 = { value: HEIGHT_FOG.y0 };
      shader.uniforms.uHeightFogY1 = { value: HEIGHT_FOG.y1 };
      shader.uniforms.uHeightFogStrength = { value: HEIGHT_FOG.strength };

      shader.vertexShader = shader.vertexShader
        .replace('#include <fog_pars_vertex>', '#include <fog_pars_vertex>\nvarying float vHeightFogY;')
        .replace(
          '#include <fog_vertex>',
          '#include <fog_vertex>\n  vHeightFogY = ( modelMatrix * vec4( transformed, 1.0 ) ).y;',
        );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <fog_pars_fragment>',
          '#include <fog_pars_fragment>\nvarying float vHeightFogY;\nuniform vec3 uHeightFogColor;\nuniform float uHeightFogY0, uHeightFogY1, uHeightFogStrength;',
        )
        .replace(
          '#include <fog_fragment>',
          `#include <fog_fragment>
  #ifdef USE_FOG
  float heightMask = 1.0 - smoothstep( uHeightFogY0, uHeightFogY1, vHeightFogY );
  gl_FragColor.rgb = mix( gl_FragColor.rgb, uHeightFogColor, heightMask * fogFactor * uHeightFogStrength );
  #endif`,
        );
    };
    // onBeforeCompile の中身は全マテリアル共通（HEIGHT_FOG を uniform 経由で
    // 渡すだけ）なので、three のプログラムキャッシュがテクスチャ/defines の
    // 違いだけで別プログラムとして扱ってくれる。明示的なキーは不要。
  }

  _applyOverrides(mat, overrides) {
    for (const k of Object.keys(overrides)) {
      const value = overrides[k];
      if (k === 'textureRepeat') {
        const [rx, ry] = Array.isArray(value) ? value : [value, value];
        for (const slot of ['map', 'roughnessMap', 'metalnessMap', 'normalMap', 'alphaMap', 'emissiveMap', 'aoMap']) {
          const tex = mat[slot];
          if (!tex) continue;
          // 同一ソースを共有するクローンを作り、リピートだけ変える
          const c = tex.clone();
          c.repeat.set(rx, ry);
          c.needsUpdate = true;
          this._textures.add(c);
          mat[slot] = c;
          // ORM は 2 スロットで同じテクスチャなので揃える
          if (slot === 'roughnessMap' && mat.metalnessMap === tex) mat.metalnessMap = c;
        }
        continue;
      }
      const cur = mat[k];
      if (cur && cur.isColor) cur.set(value);
      else if (cur && cur.isVector2 && Array.isArray(value)) cur.set(value[0], value[1]);
      else mat[k] = value;
    }
    mat.needsUpdate = true;
  }

  /**
   * ブルームに焼き付く発光マテリアル。色は intensity 倍されて 1.0 を超える。
   *
   * intensity を無制限に掛けると、ACES の圧縮域では彩度の高い色でも各チャンネルが
   * 揃って 1.0 に張り付き «ただの白飛び» になる。今の画面は空もハイライトも
   * 紙白なので、そこに無彩色の推進炎コアが混ざると輪郭ごと消えて «ブルームの
   * 事故» にしか見えない。ここでは
   *   1) 実際に掛ける輝度は 4〜6× 相当で頭打ちにする
   *   2) 無彩色に近い入力（プレイヤー機コアの #ffffff 等）は、頭打ち分の
   *      «伸びしろ» を彩度に変換してプレイヤーの唯一のアクセント＝青白へ寄せる
   *   3) 元から色を持つ発光（警告灯・敵/ボスの推進炎）は色相を保ったまま彩度を
   *      僅かに足すだけに留める
   * ことで、強度を上げるほど «飽和した色» のまま残す（＝白へ逃げない）。
   * @param {number} colorHex
   * @param {number} intensity 推進炎 8〜30 / 警告灯 3〜6
   * @returns {THREE.MeshBasicMaterial}
   */
  emissive(colorHex, intensity = 4) {
    const key = `${colorHex}:${intensity.toFixed(3)}`;
    const hit = this._emissive.get(key);
    if (hit) return hit;

    const CAP = 5.4; // «4〜6× 白» の頭打ち
    const base = new THREE.Color(colorHex);
    const hsl = { h: 0, s: 0, l: 0 };
    base.getHSL(hsl);
    // CAP を超えて要求された強度ぶんを 0..1 の «駆動力» に変換する
    const overdrive = clamp((intensity - CAP) / 24, 0, 1);

    let { h, s, l } = hsl;
    if (hsl.s < 0.14) {
      // ほぼ無彩色（白系コア）：プレイヤー機のアクセントカラー（#9fe8ff 付近）へ
      const ACCENT_H = 0.548;
      h = ACCENT_H;
      s = Math.min(1, 0.12 + overdrive * 0.62);
      l = Math.min(0.90, Math.max(l, 0.60));
    } else {
      // 既に色を持つ発光は色相を守ったまま僅かに濃くするだけ
      s = Math.min(1, s + overdrive * 0.18);
    }
    const vivid = new THREE.Color().setHSL(h, s, l);
    const magnitude = Math.min(intensity, CAP);

    const mat = new THREE.MeshBasicMaterial({
      color: vivid.multiplyScalar(magnitude),
      toneMapped: true,
      fog: false,
    });
    mat.name = `emissive:${key}`;
    this._emissive.set(key, mat);
    return mat;
  }

  dispose() {
    for (const m of this._materials.values()) m.dispose();
    for (const m of this._emissive.values()) m.dispose();
    for (const t of this._textures) t.dispose();
    this._materials.clear();
    this._emissive.clear();
    this._texSets.clear();
    this._textures.clear();
  }
}

/** overrides をキャッシュキーに落とす（キー順を安定させる）。 */
function stableKey(obj) {
  const keys = Object.keys(obj).sort();
  let s = '';
  for (const k of keys) {
    const v = obj[k];
    s += k + '=' + (v && v.isColor ? v.getHexString() : Array.isArray(v) ? v.join(',') : String(v)) + ';';
  }
  return s;
}

/* ==========================================================================
 * 2. 環境（空 / PMREM / 太陽 / フォグ）
 * ========================================================================== */

const SKY_UNIFORM_DEFAULTS = {
  // カラーキー：冷たい鋼色の曇天（アンビエント/フォグ/シャドウ）に、低い太陽の
  // ナトリウム灯的な琥珀（キー光/ハイライト）を差す。«フィルタ» ではなく
  // «キャスト» にするため、彩度は低いまま保ちつつ色相だけを二極化する。
  zenith: 0x3c5468,
  horizon: 0x8fa0a6,
  haze: 0x9da49a,
  groundNear: 0x6e6255,
  groundFar: 0x322e28,
  sunColor: 0xffab5e,
};

/** 低い太陽・厚い地平ヘイズの工業地帯スカイ。 */
const SkyShader = {
  vertexShader: /* glsl */ `
    varying vec3 vDir;
    void main() {
      vDir = position;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    precision highp float;
    varying vec3 vDir;
    uniform vec3 uSunDir;
    uniform vec3 uZenith, uHorizon, uHaze, uGroundNear, uGroundFar, uSunColor;
    uniform float uExposure, uHazeThickness, uSunDisc, uTime;
    // 計測用（?clouds=0）。0.0 で雲デッキの FBM 評価そのものを丸ごとスキップする。
    uniform float uCloudsEnabled;

    float hash(vec2 p) {
      p = fract(p * vec2(443.897, 441.423));
      p += dot(p, p.yx + 19.19);
      return fract((p.x + p.y) * p.x);
    }

    float vnoise(vec2 p) {
      vec2 i = floor(p);
      vec2 f = fract(p);
      f = f * f * (3.0 - 2.0 * f);
      float a = hash(i);
      float b = hash(i + vec2(1.0, 0.0));
      float c = hash(i + vec2(0.0, 1.0));
      float d = hash(i + vec2(1.0, 1.0));
      return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
    }

    // 地平線に沿って層をなすスモッグ / 工場排煙
    float stratus(vec3 d) {
      vec2 p = d.xz / max(d.y, 0.045) * 0.55;
      float f = 0.0;
      float a = 0.55;
      for (int i = 0; i < 4; i++) {
        f += a * vnoise(p);
        p = p * 2.07 + 13.7;
        a *= 0.5;
      }
      return f;
    }

    // 中層〜上層の雲デッキ（AC4/fA の «厚い層状雲» に構造を与える FBM）。
    // stratus() は地平の工場煙、こちらは空自体の主役級の情報量を担当する。
    //
    // 反省（実装 2 回目、実機キャプチャで確認）：d.xz を直接スケールする
    // «ドーム貼り付け» は、方位角（見ている向き）が同じままカメラの pitch
    // だけを動かすと d.xz の «向き» は変わらず «大きさ»（おおよそ cos(仰角)）
    // だけが縮む。つまり画面を縦に一杯まで動かしても、ノイズ格子上ではごく
    // 短い距離（半径にして 1 セル未満）しか移動しない —— 画面の縦方向には
    // 実質ノイズのセルを 1 つも横断できず、hero/skyline のような水平視点は
    // もちろん、zenith 近くまで見上げる診断構図でも構造がゼロになっていた
    // （d.xz が原点付近に潰れる件とは別に、この «半径だけが動く» 経路依存が
    // 主因だった）。方向ベクトル d をそのまま 3D 格子でハッシュする値ノイズに
    // 変更し、仰角を動かしても水平方向を動かしても等しく格子を横断するように
    // した。原点付近の特異点も無く、方位角の周回（±180°）でも継ぎ目が出ない。
    float hash3(vec3 p) {
      p = fract(p * vec3(443.897, 441.423, 437.195));
      p += dot(p, p.yzx + 19.19);
      return fract((p.x + p.y) * p.z);
    }

    float vnoise3(vec3 p) {
      vec3 i = floor(p);
      vec3 f = fract(p);
      f = f * f * (3.0 - 2.0 * f);
      float n000 = hash3(i + vec3(0.0, 0.0, 0.0));
      float n100 = hash3(i + vec3(1.0, 0.0, 0.0));
      float n010 = hash3(i + vec3(0.0, 1.0, 0.0));
      float n110 = hash3(i + vec3(1.0, 1.0, 0.0));
      float n001 = hash3(i + vec3(0.0, 0.0, 1.0));
      float n101 = hash3(i + vec3(1.0, 0.0, 1.0));
      float n011 = hash3(i + vec3(0.0, 1.0, 1.0));
      float n111 = hash3(i + vec3(1.0, 1.0, 1.0));
      float nx00 = mix(n000, n100, f.x);
      float nx10 = mix(n010, n110, f.x);
      float nx01 = mix(n001, n101, f.x);
      float nx11 = mix(n011, n111, f.x);
      float nxy0 = mix(nx00, nx10, f.y);
      float nxy1 = mix(nx01, nx11, f.y);
      return mix(nxy0, nxy1, f.z);
    }

    // 性能対策（?clouds=0 で実測。元は 4 オクターブ×2 回呼び＝ピクセル毎
    // 最大 64 回のハッシュ）。品質段階の落ちを合格基準にして 1 オクターブ
    // （8 ハッシュ）まで削った結果、雲が完全に消えた（captures/cloudperf_final）。
    // 対照実験で判明した通り、この環境のソフトウェアレンダラは雲の有無に
    // 関わらず段階落ちが起きるノイズを持つため、品質段階は合格基準として
    // 使わない。見た目のパリティ優先で 1 回呼び・4 オクターブ（32 ハッシュ、
    // 元の半分）に戻す。1 オクターブが平坦に見えたのは振幅不足ではなく
    // 周波数不足だった：cp のスケール 5.4 では hero/skyline の水平視野が
    // ノイズ格子上で 1 セル未満しか動かず、単一オクターブでは画面内に
    // 変化がほぼ乗らない。lacunarity 2.4 で周波数を積む高次オクターブが
    // 画面内に実際の格子横断を生み、輪郭のある塊を作る。
    float cloudFbmMain(vec3 p) {
      float f = 0.0;
      vec3 q = p;
      f += 0.30 * vnoise3(q); q = q * 2.3 + 17.3;
      f += 0.34 * vnoise3(q); q = q * 2.3 + 41.9;
      f += 0.24 * vnoise3(q); q = q * 2.3 + 8.1;
      f += 0.12 * vnoise3(q);
      return f;
    }

    void main() {
      vec3 d = normalize(vDir);
      float h = d.y;
      float sunDot = dot(d, normalize(uSunDir));

      // --- 天頂→地平のグラデーション ---
      float up = clamp(h, 0.0, 1.0);
      vec3 sky = mix(uHorizon, uZenith, pow(up, 0.34));

      // --- 地平付近のヘイズ帯（工場の煙とスモッグ） ---
      // 厚み uHazeThickness を上げて «薄いが汚い» 帯にし、上空は深い青灰に残す。
      // これがシルエットを浮かせる「奥行きの分離」を作る。
      float haze = exp(-abs(h) * uHazeThickness);
      // 太陽側ほどヘイズが暖色に焼ける
      float towardSun = pow(clamp(sunDot * 0.5 + 0.5, 0.0, 1.0), 3.0);
      vec3 hazeCol = mix(uHaze, uHaze * vec3(1.30, 1.06, 0.79), towardSun);
      sky = mix(sky, hazeCol, haze * 0.72);

      // --- 層状のスモッグ（地平付近にだけ薄く重ねる） ---
      float band = smoothstep(0.008, 0.13, h) * (1.0 - smoothstep(0.13, 0.58, h));
      float cl = smoothstep(0.32, 0.86, stratus(d));
      sky = mix(sky, hazeCol * mix(0.60, 1.45, towardSun), cl * band * 0.62);

      // --- 雲デッキ（中層〜上層。厚みのある層状雲に構造・方向・重さを与える） ---
      // 地平のスモッグより高い帯を覆う。非常にゆっくり流れる（uTime は分オーダー
      // で進む小さな独立ループから供給される。速いと安っぽくなるため意図的に遅い）。
      // 反省（実装 1・2 回目）は上の cloudFbmMain() 定義部を参照。
      float cloudBand = smoothstep(-0.05, 0.05, h) * (1.0 - smoothstep(0.75, 0.98, h));
      if (uCloudsEnabled > 0.5 && cloudBand > 0.001) {
        // 方向ベクトルを直接 3D 格子でサンプル（«半径が縮む» 経路依存も
        // «原点付近の特異点» も無い）。スケール 5.4 は、実機の水平 FOV
        // （62°縦 / ~94°横）で hero/skyline のような «ほぼ水平» の構図に
        // 数個のセルが入るよう実測で調整した値。
        vec3 wind = vec3(1.0, 0.0, 0.35) * (uTime * 0.0075); // 数分スケールの風
        vec3 cp = d * 5.4 - wind;
        // 1 回呼び・4 オクターブの重み合計は 1.0（0.30+0.34+0.24+0.12）。
        // 元の 4+4 オクターブでの理論最大値（1.0094）に合わせて 1.0094 倍
        // （実質 1.01）で正規化し、下流の閾値・shade カーブは無改造のまま保つ。
        float density = cloudFbmMain(cp) * 1.01;
        // 輪郭のはっきりした塊にするため閾値の遷移域を狭くする
        float coverage = smoothstep(0.38, 0.58, density);
        // 太陽の直近だけは必ず雲を薄くし、太陽本体が完全に隠れないようにする
        coverage *= 1.0 - smoothstep(0.70, 0.94, sunDot);

        // 密度そのもので明暗（厚み）を作る。«太陽側の色だけ変える» と露出で
        // すぐ紙白に埋もれて構造が消える（最初の実装の失敗点）ため、明度その
        // ものを密度で大きく振って «厚い雲塊» を作ってから、太陽方向で
        // 全体の沈み方（逆光）を変える。反省（実装 2 回目）：uExposure 3.4 →
        // ACES の圧縮域は非常に強く、shade の下限が 0.40 程度では地上の
        // ヘイズ色とほぼ同じ輝度に潰れて見えなかった。0.16 まで深く沈める。
        float shade = mix(1.55, 0.16, smoothstep(0.28, 0.92, density));
        vec3 cloudGrey = mix(uZenith, uHorizon, 0.55) * shade;
        // 太陽に向いた側は逆光で雲塊そのものが暗く沈み（シルエット）、
        // 背を向けた側は雲の上面が明るく読める。
        vec3 cloudBase = cloudGrey * mix(1.0, 0.4, towardSun);
        // 縁（輪郭）だけ、逆光で焼ける（AC4 らしさの核）
        float edge = coverage * (1.0 - coverage) * 4.0; // 雲塊の輪郭付近だけ立つ
        vec3 rimColor = mix(uSunColor, vec3(1.0, 0.86, 0.58), 0.2);
        vec3 cloudColor = cloudBase + rimColor * edge * towardSun * 2.6;

        sky = mix(sky, cloudColor, coverage * cloudBand * 0.94);
      }

      // --- 前方散乱 + 太陽本体 ---
      // 太陽を画面に入れたとき、散乱が強すぎると中景ごと白く舐めてしまう。
      // グレアは «あるが薄い» 程度に抑え、遠景のシルエットを残す。
      float fwd = max(sunDot, 0.0);
      sky += uSunColor * (pow(fwd, 6.0) * 0.16 + pow(fwd, 48.0) * 0.50) * (0.30 + haze * 0.60);
      float disc = smoothstep(0.99955, 0.99985, sunDot);
      sky += uSunColor * disc * uSunDisc;

      // --- 地面側（PMREM で金属が拾う下半球） ---
      float dn = clamp(-h, 0.0, 1.0);
      vec3 ground = mix(uGroundNear, uGroundFar, pow(dn, 0.55));
      ground = mix(ground, hazeCol * 0.75, exp(-dn * 9.0) * 0.7);

      vec3 col = mix(ground, sky, smoothstep(-0.020, 0.015, h));
      col *= uExposure;

      // バンディング除去のディザ
      col += (hash(gl_FragCoord.xy) - 0.5) * 0.0022;
      gl_FragColor = vec4(max(col, 0.0), 1.0);
    }
  `,
};

/**
 * 空・PMREM 環境マップ・太陽（唯一の影光源）・半球光・指数フォグを構築し
 * scene に設定する。
 * @param {THREE.WebGLRenderer} renderer
 * @param {THREE.Scene} scene
 */
export function buildEnvironment(renderer, scene) {
  // --- 太陽方向（仰角約 27 度。原点から見た太陽の向き）---
  // 15 度だと地面の N·L が 0.26 しかなく、アスファルトが直射を受けず
  // «暗いのに霞んでいる» 眠い絵になる。27 度まで上げて地面に光を当て、
  // かつ構造物の影を長く伸ばして工業ジオメトリを彫り出す。
  const sunDir = new THREE.Vector3(0.545, 0.455, 0.705).normalize();

  const uniforms = {
    uSunDir: { value: sunDir.clone() },
    uZenith: { value: new THREE.Color(SKY_UNIFORM_DEFAULTS.zenith) },
    uHorizon: { value: new THREE.Color(SKY_UNIFORM_DEFAULTS.horizon) },
    uHaze: { value: new THREE.Color(SKY_UNIFORM_DEFAULTS.haze) },
    uGroundNear: { value: new THREE.Color(SKY_UNIFORM_DEFAULTS.groundNear) },
    uGroundFar: { value: new THREE.Color(SKY_UNIFORM_DEFAULTS.groundFar) },
    uSunColor: { value: new THREE.Color(SKY_UNIFORM_DEFAULTS.sunColor) },
    // 復旧メモ：ポスト側の露出をコンクリート/機体向けに大きく落とした（6.0→2.05）
    // ため、空も道連れで沈んでしまう（実測 luma 0.55 前後）。空の «紙白» は
    // ポスト露出ではなく空シェーダ自身の放射輝度で担保する —— ここを上げれば
    // 地上のミッド/シャドウを保ったまま空だけを ACES の圧縮域（クリップ）へ
    // 押し込める。
    // アートディレクター指摘：5.0 は地平帯まで紙白に飛ばし、フォグ色と合わさって
    // 中景（200〜600m）を丸ごと消していた。3.6 まで落として地平をキー色の
    // «曇天鋼色» として残し、太陽本体だけが白飛びするようにする。
    uExposure: { value: 3.4 },
    uHazeThickness: { value: 15.0 },
    uSunDisc: { value: 14.0 },
    // 雲デッキの移動用。ゲームのメインループには依存させず（main.js は他所有）、
    // このモジュール内で完結する rAF ループから分オーダーで進める（下記参照）。
    uTime: { value: 0 },
    // 計測用スイッチ。engine.js の ?ao=0 / ?ss=1.0 / ?adaptive=0 / ?mblur=0 と
    // 同じ流儀（URLSearchParams・既定は有効）。buildEnvironment() は main.js から
    // engine を受け取らず呼ばれるため、engine.js に集約せずここで自己完結して読む。
    // 雲の実コストだけを切り分けて計測できるようにするのが目的（CP7/CP12/CP14 の
    // 「計測レバーが無かった」教訓を踏まえた追加）。
    uCloudsEnabled: {
      value:
        new URLSearchParams(typeof location !== 'undefined' ? location.search : '').get('clouds') !== '0' ? 1.0 : 0.0,
    },
  };

  const skyMat = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: SkyShader.vertexShader,
    fragmentShader: SkyShader.fragmentShader,
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: true,
    fog: false,
    toneMapped: true,
  });

  const skyGeo = new THREE.SphereGeometry(7000, 64, 40);
  const sky = new THREE.Mesh(skyGeo, skyMat);
  sky.name = 'skyDome';
  sky.frustumCulled = false;
  sky.renderOrder = -1000;
  sky.matrixAutoUpdate = false;
  sky.updateMatrix();
  scene.add(sky);

  // --- PMREM：小さなデフォルトシーンではなく、この空そのものを焼く ---
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileCubemapShader();
  const envScene = new THREE.Scene();
  const envSky = new THREE.Mesh(skyGeo, skyMat); // ジオメトリ・マテリアルは共有
  envScene.add(envSky);
  const envRT = pmrem.fromScene(envScene, 0.0, 10, 20000);
  const envTexture = envRT.texture;
  envTexture.name = 'industrialSkyPMREM';
  pmrem.dispose();
  envScene.remove(envSky);
  scene.environment = envTexture;
  // 金属が環境を «拾う» のに必要な分だけ入れる。
  // 復旧メモ：1.05（ほぼフルの全天 PMREM）は全方位の拡散光として効くため、
  // 太陽の当たらない面まで持ち上がってターミネータが消え、キャストシャドウだけ
  // が不自然に沈む «平坦な絵» の主因になっていた。0.55 まで絞ってスペキュラの
  // 艶（装甲のハイライト）だけを残し、拡散側の底上げは太陽と半球光に任せる。
  scene.environmentIntensity = 0.55;

  // --- 太陽（影を落とす唯一の光源） ---
  // environmentIntensity を絞った分（1.05→0.55）の直接光を太陽側で補い、
  // 地面・装甲の terminator と長い落影のコントラストをむしろ強める。
  const sun = new THREE.DirectionalLight(0xffc07a, 9.8);
  sun.name = 'sun';
  const SUN_DIST = 900;
  sun.position.copy(sunDir).multiplyScalar(SUN_DIST);
  sun.castShadow = true;
  // シャドウマップは 4k。HALF を絞ってテクセル密度を 0.44m → 0.185m に上げ、
  // radius / normalBias も下げてエッジの立った «硬い» 影にする。
  sun.shadow.mapSize.set(4096, 4096);
  const HALF = 380;
  const cam = sun.shadow.camera;
  cam.left = -HALF;
  cam.right = HALF;
  cam.top = HALF;
  cam.bottom = -HALF;
  cam.near = 1;
  cam.far = SUN_DIST * 2.4;
  cam.updateProjectionMatrix();
  sun.shadow.bias = -0.00016;
  sun.shadow.normalBias = 0.22;
  sun.shadow.radius = 0.9;
  sun.shadow.blurSamples = 8;
  sun.target.position.set(0, 0, 0);
  scene.add(sun);
  scene.add(sun.target);

  // --- 半球光（空の鋼色と地面のナトリウム/錆の暖色をごく薄く回す） ---
  // アンビエントは «影が読める最低限» まで削る。ここを盛ると即座に
  // 黒が浮いてコントラストが死ぬ。カラーキーの寒色（空側）を少し濃くしつつ、
  // 強度自体は下げて黒レベルを守る。
  const hemi = new THREE.HemisphereLight(0x5c7ba0, 0x6b5a3e, 0.85);
  hemi.name = 'hemi';
  scene.add(hemi);

  // --- 指数フォグ ---
  // 復旧メモ：density 0.00042 は 400m で 2.8%・1000m で 16% しか掛からず、
  // 戦闘距離帯（50〜400m）が素通しの «ジオラマ» に見える主因だった。
  // 0.0018（400m で約 39%・1000m で約 80%）まで上げて中距離に大気層を作ったが、
  // アートディレクター指摘：この密度 + ほぼ白の色で 200〜600m 帯が丸ごと消えた。
  // 密度は「奥行きの分離」を壊さない範囲（400m≈33%・600m≈50%・1000m≈83%）まで
  // 落とし、地表だけを濃くする役目は密度ではなく HEIGHT_FOG（下記）に渡す。
  // 色もカラーキーの鋼色に統一しつつ、紙白に張り付かないよう一段暗くする —
  // 遠景シルエットが空に溶けないための «沈み» はそのまま維持。
  const fog = new THREE.FogExp2(0x748089, 0.00135);
  scene.fog = fog;

  // --- ハイトフォグ（地表付近だけ濃い霞。塔だけが突き抜ける AC4 の見え方） ---
  // FogExp2 は距離のみで高さを見ないため、MaterialLibrary が生成する全マテリアル
  // には onBeforeCompile で世界 Y 座標ベースの追加ヘイズ項が注入済み（下記
  // HEIGHT_FOG / _applyHeightFog）。ここではフォグ色に合わせて色だけ揃える
  // （地平ヘイズ側へ少し明るく振って、低所が霞んで見える層を作る）。
  HEIGHT_FOG.color.copy(fog.color).lerp(new THREE.Color(0xffffff), 0.06);

  // --- 影カメラ追従（テクセル単位にスナップして影のちらつきを抑える） ---
  const _sunOffset = sunDir.clone().multiplyScalar(SUN_DIST);
  const _snapped = new THREE.Vector3();
  const _right = new THREE.Vector3();
  const _up = new THREE.Vector3();
  const texel = (HALF * 2) / sun.shadow.mapSize.x;

  /**
   * 影カメラをプレイヤー周辺に再センタリングする。
   * @param {THREE.Vector3} target
   */
  function updateShadow(target) {
    if (!target) return;
    // ライト空間の基底を作り、その軸に沿ってテクセルグリッドへスナップ
    _up.set(0, 1, 0);
    _right.crossVectors(_up, sunDir).normalize();
    _up.crossVectors(sunDir, _right).normalize();
    const rx = Math.round(target.dot(_right) / texel) * texel;
    const ry = Math.round(target.dot(_up) / texel) * texel;
    const along = target.dot(sunDir);
    _snapped.copy(_right).multiplyScalar(rx)
      .addScaledVector(_up, ry)
      .addScaledVector(sunDir, along);

    sun.target.position.copy(_snapped);
    sun.position.copy(_snapped).add(_sunOffset);
    sun.target.updateMatrixWorld();
    sun.updateMatrixWorld();
  }
  updateShadow(new THREE.Vector3(0, 0, 0));

  // --- 雲デッキの移動：分オーダーの極めて遅い独立ループ ---
  // main.js / engine.js の描画ループには一切依存させない（両方とも他所有）。
  // このモジュール内だけで完結する rAF で uTime を進める。
  let _cloudRaf = null;
  let _cloudLast = typeof performance !== 'undefined' ? performance.now() : Date.now();
  function _tickClouds(now) {
    const dt = Math.min(0.25, Math.max(0, (now - _cloudLast) / 1000));
    _cloudLast = now;
    uniforms.uTime.value += dt;
    _cloudRaf = requestAnimationFrame(_tickClouds);
  }
  if (typeof requestAnimationFrame === 'function') {
    _cloudRaf = requestAnimationFrame(_tickClouds);
  }

  function dispose() {
    if (_cloudRaf !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(_cloudRaf);
    envRT.dispose();
    skyGeo.dispose();
    skyMat.dispose();
    if (sun.shadow.map) sun.shadow.map.dispose();
  }

  return { envTexture, sky, sun, hemi, fog, updateShadow, sunDirection: sunDir.clone(), dispose };
}
