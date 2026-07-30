/**
 * arena.js — 廃棄された工業/射場コンプレックス。
 *
 * AC4/fA の市街・工業マップの「コンクリートと鉄骨の吹き抜け」ルック。
 * 直径 約 2200 m、地面 y=0、構造物は最大 320 m。
 * 250 m/s の飛行を前提にしているので、シルエットと大きな塊で読ませる。
 *
 * 描画コールを抑えるため、繰り返し要素はすべて Batcher 経由で
 * InstancedMesh にまとめる（unit box / unit cylinder をスケールして使う）。
 *
 *   export function buildArena({ materials }) -> { root, colliders, ground, spawns, update }
 */

import * as THREE from 'three';
import { makeRng, clamp, lerp, TAU } from '../core/util.js';

// ---------------------------------------------------------------------------
// 共有ジオメトリ（unit スケール。実寸は行列のスケールで与える）
// ---------------------------------------------------------------------------
const _geoCache = new Map();
function geo(key, factory) {
  let g = _geoCache.get(key);
  if (!g) {
    g = factory();
    _geoCache.set(key, g);
  }
  return g;
}
const BOX = () => geo('box', () => new THREE.BoxGeometry(1, 1, 1));
const CYL = (seg) => geo('cyl' + seg, () => new THREE.CylinderGeometry(0.5, 0.5, 1, seg, 1, false));
const CYL_OPEN = (seg) => geo('cylo' + seg, () => new THREE.CylinderGeometry(0.5, 0.5, 1, seg, 1, true));
const CONE = (seg) => geo('cone' + seg, () => new THREE.ConeGeometry(0.5, 1, seg));
const SPHERE = (seg) => geo('sph' + seg, () => new THREE.SphereGeometry(0.5, seg, Math.max(4, seg >> 1)));
const PLANE = () => geo('planeXZ', () => { const g = new THREE.PlaneGeometry(1, 1); g.rotateX(-Math.PI / 2); return g; });

const UP = new THREE.Vector3(0, 1, 0);
const _m4 = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _sc = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _col = new THREE.Color();
const WHITE = new THREE.Color(1, 1, 1);

// ---------------------------------------------------------------------------
// 手続きテクスチャ
// ---------------------------------------------------------------------------
function canvasTex(size, draw, repeat = 1, srgb = true) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  draw(ctx, size);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(repeat, repeat);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  t.needsUpdate = true;
  return t;
}

function drawConcrete(ctx, s) {
  const r = makeRng(0x1234);
  ctx.fillStyle = '#585d62';
  ctx.fillRect(0, 0, s, s);
  // 大きめの色ムラ
  for (let i = 0; i < 90; i++) {
    const x = r() * s, y = r() * s, rad = r.range(s * 0.04, s * 0.3);
    const g = ctx.createRadialGradient(x, y, 0, x, y, rad);
    const v = r.range(-22, 20) | 0;
    g.addColorStop(0, `rgba(${88 + v},${93 + v},${98 + v},0.35)`);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(x - rad, y - rad, rad * 2, rad * 2);
  }
  // 細かいノイズ
  const img = ctx.getImageData(0, 0, s, s);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const n = (r() - 0.5) * 26;
    d[i] = clamp(d[i] + n, 0, 255);
    d[i + 1] = clamp(d[i + 1] + n, 0, 255);
    d[i + 2] = clamp(d[i + 2] + n, 0, 255);
  }
  ctx.putImageData(img, 0, 0);
  // 目地（コンクリート版）
  ctx.strokeStyle = 'rgba(30,33,36,0.55)';
  ctx.lineWidth = Math.max(1, s / 256);
  const cell = s / 4;
  for (let i = 0; i <= 4; i++) {
    ctx.beginPath(); ctx.moveTo(i * cell, 0); ctx.lineTo(i * cell, s); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, i * cell); ctx.lineTo(s, i * cell); ctx.stroke();
  }
  // ひび割れ
  ctx.strokeStyle = 'rgba(24,26,29,0.7)';
  for (let i = 0; i < 26; i++) {
    ctx.lineWidth = r.range(0.6, 2.2) * (s / 512);
    let x = r() * s, y = r() * s;
    ctx.beginPath(); ctx.moveTo(x, y);
    for (let k = 0; k < 6; k++) { x += r.range(-40, 40) * (s / 512); y += r.range(-40, 40) * (s / 512); ctx.lineTo(x, y); }
    ctx.stroke();
  }
  // 油染み
  for (let i = 0; i < 22; i++) {
    const x = r() * s, y = r() * s, rad = r.range(s * 0.01, s * 0.06);
    const g = ctx.createRadialGradient(x, y, 0, x, y, rad);
    g.addColorStop(0, 'rgba(18,17,16,0.55)');
    g.addColorStop(1, 'rgba(18,17,16,0)');
    ctx.fillStyle = g;
    ctx.fillRect(x - rad, y - rad, rad * 2, rad * 2);
  }
}

function drawMacro(ctx, s) {
  const r = makeRng(0x77aa11);
  ctx.clearRect(0, 0, s, s);
  for (let i = 0; i < 46; i++) {
    const x = r() * s, y = r() * s, rad = r.range(s * 0.08, s * 0.34);
    const g = ctx.createRadialGradient(x, y, 0, x, y, rad);
    const dark = r() < 0.62;
    g.addColorStop(0, dark ? 'rgba(24,26,29,0.40)' : 'rgba(150,152,150,0.16)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(x - rad, y - rad, rad * 2, rad * 2);
  }
}

function drawPadMarkings(ctx, s) {
  const r = makeRng(0x5150);
  ctx.clearRect(0, 0, s, s);
  const c = s / 2;
  const ring = (rad, w, style) => { ctx.beginPath(); ctx.arc(c, c, rad, 0, TAU); ctx.lineWidth = w; ctx.strokeStyle = style; ctx.stroke(); };
  ctx.lineCap = 'butt';
  ring(c * 0.965, s * 0.010, 'rgba(214,218,222,0.80)');
  ring(c * 0.925, s * 0.004, 'rgba(214,218,222,0.45)');
  ring(c * 0.62, s * 0.006, 'rgba(200,165,46,0.65)');
  ring(c * 0.30, s * 0.005, 'rgba(214,218,222,0.55)');
  // 破線サークル
  ctx.setLineDash([s * 0.02, s * 0.02]);
  ring(c * 0.46, s * 0.004, 'rgba(200,165,46,0.5)');
  ctx.setLineDash([]);
  // 十字の誘導線
  ctx.strokeStyle = 'rgba(214,218,222,0.42)';
  ctx.lineWidth = s * 0.006;
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * TAU + Math.PI / 4;
    ctx.beginPath();
    ctx.moveTo(c + Math.cos(a) * c * 0.14, c + Math.sin(a) * c * 0.14);
    ctx.lineTo(c + Math.cos(a) * c * 0.9, c + Math.sin(a) * c * 0.9);
    ctx.stroke();
  }
  // ハザードシェブロン
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * TAU;
    const rr = c * 0.80;
    ctx.save();
    ctx.translate(c + Math.cos(a) * rr, c + Math.sin(a) * rr);
    ctx.rotate(a + Math.PI / 2);
    for (let k = 0; k < 5; k++) {
      ctx.fillStyle = k % 2 ? 'rgba(200,165,46,0.72)' : 'rgba(34,34,34,0.62)';
      ctx.fillRect(-s * 0.028 + k * s * 0.011, -s * 0.016, s * 0.011, s * 0.032);
    }
    ctx.restore();
  }
  // 中央の号機ステンシル番号（実寸キャップハイト ≈ 19 m。パッド半径 264 m を
  // s px に写像しているので 1px ≈ (2*264)/s m）。文章は削除し、番号だけを残す。
  const numX = c, numY = c * 0.60;
  const capPx = s * 0.036; // ≈ 19 m cap height
  ctx.save();
  ctx.fillStyle = 'rgba(214,218,222,0.82)';
  ctx.font = `900 ${capPx}px Arial, sans-serif`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText('07', numX, numY);
  // ステンシルブリッジ：文字を貫く水平の切れ目を 3 本（実物のスプレー型板の
  // ように、文字のカウンターを支える橋を残す）。
  ctx.globalCompositeOperation = 'destination-out';
  ctx.fillStyle = 'rgba(0,0,0,1)';
  for (const t of [-0.24, 0.01, 0.27]) {
    ctx.fillRect(numX - capPx * 1.15, numY + capPx * t - s * 0.0028, capPx * 2.3, s * 0.0056);
  }
  // 縁の浸食（8〜12%）：文字の外周だけを荒らして手作業のスプレー感を出す。
  for (let i = 0; i < 150; i++) {
    const a = r() * TAU;
    const rr = capPx * r.range(0.34, 0.66);
    const x = numX + Math.cos(a) * rr * 1.05;
    const y = numY + Math.sin(a) * rr * 0.92;
    const rad = r.range(1, 5) * (s / 1024);
    ctx.fillStyle = `rgba(0,0,0,${r.range(0.4, 1.0)})`;
    ctx.beginPath(); ctx.arc(x, y, rad, 0, TAU); ctx.fill();
  }
  ctx.globalCompositeOperation = 'source-over';
  ctx.restore();
  // 摩耗：均一な円ブロブではなく、走行軸（世界 Z＝キャンバス縦方向）に沿って
  // 伸びたタイヤ痕にする。
  ctx.globalCompositeOperation = 'destination-out';
  for (let i = 0; i < 200; i++) {
    const x = r() * s, y = r() * s;
    const rw = r.range(1.4, 5.5) * (s / 1024);
    const rl = r.range(16, 64) * (s / 1024);
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(r.range(-0.14, 0.14));
    ctx.scale(rw / rl, 1);
    ctx.fillStyle = `rgba(0,0,0,${r.range(0.2, 0.85)})`;
    ctx.beginPath(); ctx.arc(0, 0, rl, 0, TAU); ctx.fill();
    ctx.restore();
  }
  ctx.globalCompositeOperation = 'source-over';
  // 汚れ
  for (let i = 0; i < 30; i++) {
    const x = r() * s, y = r() * s, rad = r.range(s * 0.02, s * 0.10);
    const g = ctx.createRadialGradient(x, y, 0, x, y, rad);
    g.addColorStop(0, 'rgba(20,20,22,0.30)');
    g.addColorStop(1, 'rgba(20,20,22,0)');
    ctx.fillStyle = g; ctx.fillRect(x - rad, y - rad, rad * 2, rad * 2);
  }
}

function drawRoad(ctx, s) {
  const r = makeRng(0x9911);
  ctx.fillStyle = '#3b3f43';
  ctx.fillRect(0, 0, s, s);
  for (let i = 0; i < 60; i++) {
    const x = r() * s, y = r() * s, rad = r.range(s * 0.02, s * 0.18);
    const g = ctx.createRadialGradient(x, y, 0, x, y, rad);
    const v = r.range(-14, 14) | 0;
    g.addColorStop(0, `rgba(${62 + v},${66 + v},${70 + v},0.5)`);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g; ctx.fillRect(x - rad, y - rad, rad * 2, rad * 2);
  }
  ctx.fillStyle = 'rgba(200,165,46,0.55)';
  for (let i = 0; i < 6; i++) ctx.fillRect(s * 0.485, i * (s / 6) + s * 0.03, s * 0.03, s / 12);
  ctx.fillStyle = 'rgba(200,204,208,0.28)';
  ctx.fillRect(s * 0.03, 0, s * 0.012, s);
  ctx.fillRect(s * 0.958, 0, s * 0.012, s);
}

function drawHazeGradient(ctx, s) {
  const g = ctx.createLinearGradient(0, s, 0, 0);
  g.addColorStop(0.0, 'rgba(255,255,255,0.92)');
  g.addColorStop(0.28, 'rgba(255,255,255,0.55)');
  g.addColorStop(0.68, 'rgba(255,255,255,0.16)');
  g.addColorStop(1.0, 'rgba(255,255,255,0.0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, s, s);
  // 横方向のむら
  const r = makeRng(0x3131);
  ctx.globalCompositeOperation = 'destination-out';
  for (let i = 0; i < 70; i++) {
    const x = r() * s, y = r() * s, rw = r.range(s * 0.03, s * 0.22), rh = r.range(s * 0.05, s * 0.5);
    const gg = ctx.createRadialGradient(x, y, 0, x, y, Math.max(rw, rh));
    gg.addColorStop(0, `rgba(0,0,0,${r.range(0.15, 0.5)})`);
    gg.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = gg;
    ctx.save(); ctx.translate(x, y); ctx.scale(rw / Math.max(rw, rh), rh / Math.max(rw, rh)); ctx.translate(-x, -y);
    ctx.fillRect(x - rw * 2, y - rh * 2, rw * 4, rh * 4);
    ctx.restore();
  }
  ctx.globalCompositeOperation = 'source-over';
}

/**
 * リボン窓のファサード（連続水平ガラス帯 + スパンドレル）。
 * 窓グリッドとはリズムが根本的に異なる（縦の方立が疎、横連続）ので、
 * 隣に並んでも「同じパターン」に見えない。
 */
function makeRibbonDrawer(seed, litRate, emissiveMode) {
  return (ctx, s) => {
    const r = makeRng(seed);
    const ROWS = 14; // 帯 1 段 ≈ 5 m（リボン窓らしい高めの階高）
    const rh = s / ROWS;
    ctx.fillStyle = emissiveMode ? '#000000' : '#43474b';
    ctx.fillRect(0, 0, s, s);
    for (let j = 0; j < ROWS; j++) {
      const y = j * rh;
      // スパンドレル（不透明帯・床スラブの厚み）
      if (!emissiveMode) {
        const v = 92 + (r() * 22 | 0);
        ctx.fillStyle = `rgb(${v},${v + 2},${v + 5})`;
      } else { r(); ctx.fillStyle = '#000000'; }
      ctx.fillRect(0, y, s, rh * 0.30);
      const glassY = y + rh * 0.32, glassH = rh * 0.60;
      const lit = r() < litRate * 4; // 帯全体で判定するので閾値を上げて発生頻度を確保
      if (!emissiveMode) {
        ctx.fillStyle = 'rgba(28,40,52,0.94)';
        ctx.fillRect(0, glassY, s, glassH);
        const g = ctx.createLinearGradient(0, glassY, 0, glassY + glassH);
        g.addColorStop(0, 'rgba(150,175,205,0.30)');
        g.addColorStop(0.6, 'rgba(20,26,32,0.08)');
        g.addColorStop(1, 'rgba(60,80,100,0.16)');
        ctx.fillStyle = g;
        ctx.fillRect(0, glassY, s, glassH);
      } else {
        ctx.fillStyle = '#000000';
        ctx.fillRect(0, glassY, s, glassH);
        if (lit) {
          const segs = 3 + (r() * 3 | 0);
          for (let k = 0; k < segs; k++) {
            if (r() < 0.5) continue;
            const kx = (k / segs) * s + r.range(0, s / segs * 0.2);
            const kw = (s / segs) * r.range(0.35, 0.85);
            const b = 0.55 + r() * 0.45;
            ctx.fillStyle = `rgb(${(255 * b) | 0},${(198 * b) | 0},${(118 * b) | 0})`;
            ctx.fillRect(kx, glassY, kw, glassH);
          }
        }
      }
      // 縦の方立（グリッドより間隔が広く、リズムが違って見える）
      if (!emissiveMode) {
        const nMull = 4 + (r() * 3 | 0);
        ctx.fillStyle = 'rgba(58,62,66,0.75)';
        for (let m = 0; m <= nMull; m++) ctx.fillRect((m / nMull) * s - s * 0.003, glassY, s * 0.006, glassH);
      } else { r(); }
    }
    if (!emissiveMode) {
      for (let i = 0; i < 40; i++) {
        const x = r() * s, y = r() * s * 0.7;
        const g = ctx.createLinearGradient(x, y, x, y + s * 0.3);
        g.addColorStop(0, `rgba(13,12,11,${r.range(0.2, 0.55)})`);
        g.addColorStop(1, 'rgba(13,12,11,0)');
        ctx.fillStyle = g;
        ctx.fillRect(x, y, r.range(2, 10), s * 0.3);
      }
    }
  };
}

/**
 * プレキャストパネルのファサード（粗いグリッド・窓は約 4 割のみ）。
 * 窓グリッド／リボンに対して「壁が支配的で開口が少ない」という
 * 第三の語彙を作り、密な区画に無彩色の質量を戻す。
 */
function makePanelDrawer(seed, litRate, emissiveMode) {
  return (ctx, s) => {
    const r = makeRng(seed);
    const COLS = 6, ROWS = 9; // 大判パネル 1 枚 ≈ 14m x 7.8m
    ctx.fillStyle = emissiveMode ? '#000000' : '#5a5e60';
    ctx.fillRect(0, 0, s, s);
    if (!emissiveMode) {
      ctx.strokeStyle = 'rgba(26,28,30,0.5)';
      ctx.lineWidth = Math.max(1, s / 300);
      for (let i = 0; i <= COLS; i++) { ctx.beginPath(); ctx.moveTo(i * s / COLS, 0); ctx.lineTo(i * s / COLS, s); ctx.stroke(); }
      for (let j = 0; j <= ROWS; j++) { ctx.beginPath(); ctx.moveTo(0, j * s / ROWS); ctx.lineTo(s, j * s / ROWS); ctx.stroke(); }
    }
    const cw = s / COLS, ch = s / ROWS;
    for (let j = 0; j < ROWS; j++) {
      for (let i = 0; i < COLS; i++) {
        const hasWindow = r() < 0.42; // 半分以上のパネルは無窓の壁
        if (!hasWindow) { r(); continue; }
        const w = cw * 0.42, h = ch * 0.44;
        const x = i * cw + (cw - w) / 2, y = j * ch + (ch - h) / 2;
        const lit = r() < litRate * 3.5; // 開口が少ない分、点灯率を上げて視認性を確保
        if (emissiveMode) {
          const b = 0.6 + r() * 0.4;
          ctx.fillStyle = lit ? `rgb(${(255 * b) | 0},${(196 * b) | 0},${(112 * b) | 0})` : '#000000';
        } else {
          ctx.fillStyle = lit ? 'rgba(255,206,152,0.95)' : 'rgba(17,19,23,0.92)';
        }
        ctx.fillRect(x, y, w, h);
        if (!emissiveMode) {
          ctx.fillStyle = 'rgba(70,72,74,0.6)';
          ctx.fillRect(x - w * 0.06, y - h * 0.06, w * 1.12, h * 0.1);
        }
      }
    }
    if (!emissiveMode) {
      for (let i = 0; i < 26; i++) {
        const x = r() * s, y = r() * s, rad = r.range(s * 0.02, s * 0.08);
        const g = ctx.createRadialGradient(x, y, 0, x, y, rad);
        g.addColorStop(0, 'rgba(20,20,22,0.3)'); g.addColorStop(1, 'rgba(20,20,22,0)');
        ctx.fillStyle = g; ctx.fillRect(x - rad, y - rad, rad * 2, rad * 2);
      }
    }
  };
}

/**
 * 窓グリッドのファサード。albedo と emissive を同じ乱数列で描くので
 * 点灯している窓の位置が一致する。`style` で 'ribbon'（連続ガラス帯）/
 * 'panel'（プレキャスト・低開口率）に分岐し、隣接する棟のファサードが
 * 同じリズムに揃って「反復している」と分かってしまう問題を減らす。
 */
function makeFacadeDrawer(seed, litRate, emissiveMode, style) {
  if (style === 'ribbon') return makeRibbonDrawer(seed, litRate, emissiveMode);
  if (style === 'panel') return makePanelDrawer(seed, litRate, emissiveMode);
  return (ctx, s) => {
    const r = makeRng(seed);
    // ROWS=18 で 70 m 基準テクスチャの床ピッチが ≈ 3.9 m になる（3.5〜4 m の
    // 実寸フロアラインが「これは 300 m 級の建物だ」と伝えるスケール手がかり）。
    const COLS = 12, ROWS = 18;
    ctx.fillStyle = emissiveMode ? '#000000' : '#3c4046';
    ctx.fillRect(0, 0, s, s);
    const cw = s / COLS, ch = s / ROWS;
    for (let j = 0; j < ROWS; j++) {
      // 床スラブの帯（コンクリート）
      if (!emissiveMode) {
        const v = 118 + (r() * 26 | 0);
        ctx.fillStyle = `rgb(${v},${v + 2},${v + 4})`;
      } else { r(); ctx.fillStyle = '#000000'; }
      ctx.fillRect(0, j * ch, s, ch * 0.26);
      for (let i = 0; i < COLS; i++) {
        const x = i * cw + cw * 0.12, y = j * ch + ch * 0.30;
        const w = cw * 0.76, h = ch * 0.62;
        const q = r();
        const b = r();
        if (q < litRate * 0.6) {
          const k = 0.5 + b * 0.5;
          ctx.fillStyle = `rgb(${255 * k | 0},${(184 * k) | 0},${(104 * k) | 0})`;
        } else if (q < litRate * 0.85) {
          const k = 0.45 + b * 0.5;
          ctx.fillStyle = `rgb(${(158 * k) | 0},${(208 * k) | 0},${(255 * k) | 0})`;
        } else if (q < litRate) {
          ctx.fillStyle = '#ffffff';
        } else {
          if (emissiveMode) { ctx.fillStyle = '#000000'; }
          else { const v = 12 + (b * 22 | 0); ctx.fillStyle = `rgb(${v},${v + 3},${v + 8})`; }
        }
        ctx.fillRect(x, y, w, h);
        if (!emissiveMode && q >= litRate) {
          const g = ctx.createLinearGradient(x, y, x + w, y + h);
          g.addColorStop(0, 'rgba(110,140,175,0.30)');
          g.addColorStop(0.55, 'rgba(35,48,62,0.06)');
          g.addColorStop(1, 'rgba(80,100,124,0.18)');
          ctx.fillStyle = g;
          ctx.fillRect(x, y, w, h);
        }
        // 縦の方立
        if (!emissiveMode) {
          const v = 88 + (r() * 20 | 0);
          ctx.fillStyle = `rgb(${v},${v + 1},${v + 3})`;
          ctx.fillRect(i * cw, j * ch + ch * 0.26, cw * 0.12, ch * 0.74);
        } else { r(); }
      }
    }
    if (!emissiveMode) {
      // 汚れの垂れ
      for (let i = 0; i < 60; i++) {
        const x = r() * s, y = r() * s * 0.7;
        const g = ctx.createLinearGradient(x, y, x, y + s * 0.35);
        g.addColorStop(0, `rgba(16,15,14,${r.range(0.25, 0.7)})`);
        g.addColorStop(1, 'rgba(16,15,14,0)');
        ctx.fillStyle = g;
        ctx.fillRect(x, y, r.range(2, 14), s * 0.35);
      }
    }
  };
}

/** 波板サイディング（倉庫の外壁） */
function drawSiding(ctx, s) {
  const r = makeRng(0x8811);
  ctx.fillStyle = '#8b8f92';
  ctx.fillRect(0, 0, s, s);
  for (let i = 0; i < s; i += 8) {
    const g = ctx.createLinearGradient(i, 0, i + 8, 0);
    g.addColorStop(0, 'rgba(255,255,255,0.16)');
    g.addColorStop(0.5, 'rgba(0,0,0,0.0)');
    g.addColorStop(1, 'rgba(0,0,0,0.30)');
    ctx.fillStyle = g;
    ctx.fillRect(i, 0, 8, s);
  }
  ctx.fillStyle = 'rgba(30,32,34,0.55)';
  for (let j = 0; j < 5; j++) ctx.fillRect(0, j * s / 4 - 2, s, 3);
  for (let i = 0; i < 40; i++) {
    const x = r() * s, y = r() * s * 0.7;
    const g = ctx.createLinearGradient(x, y, x, y + s * 0.35);
    g.addColorStop(0, `rgba(88,52,30,${r.range(0.2, 0.6)})`);
    g.addColorStop(1, 'rgba(88,52,30,0)');
    ctx.fillStyle = g;
    ctx.fillRect(x, y, r.range(3, 18), s * 0.35);
  }
}

function drawSoftBlob(ctx, s) {
  const c = s / 2;
  const g = ctx.createRadialGradient(c, c, 0, c, c, c);
  g.addColorStop(0, 'rgba(255,255,255,0.85)');
  g.addColorStop(0.35, 'rgba(255,255,255,0.35)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, s, s);
}

// ---------------------------------------------------------------------------
// InstancedMesh バッチャ
// ---------------------------------------------------------------------------
class Batcher {
  constructor() {
    this.groups = new Map();
    this.count = 0;
  }
  _g(geometry, material, shadow) {
    const key = geometry.uuid + '|' + material.uuid + '|' + (shadow ? 1 : 0);
    let g = this.groups.get(key);
    if (!g) { g = { geometry, material, shadow, m: [], c: [] }; this.groups.set(key, g); }
    return g;
  }
  raw(geometry, material, matrix, color, shadow) {
    const g = this._g(geometry, material, shadow);
    g.m.push(matrix.clone());
    g.c.push(color ? color.clone() : WHITE);
    this.count++;
  }
  /** 軸整列の直方体（ry でヨー回転） */
  box(mat, x, y, z, sx, sy, sz, ry = 0, o) {
    _e.set(0, ry, 0);
    _q.setFromEuler(_e);
    _m4.compose(_p.set(x, y, z), _q, _sc.set(sx, sy, sz));
    this.raw(BOX(), mat, _m4, o && o.color, o && o.shadow);
    return this;
  }
  boxE(mat, x, y, z, sx, sy, sz, rx, ry, rz, o) {
    _e.set(rx, ry, rz);
    _q.setFromEuler(_e);
    _m4.compose(_p.set(x, y, z), _q, _sc.set(sx, sy, sz));
    this.raw(BOX(), mat, _m4, o && o.color, o && o.shadow);
    return this;
  }
  /** 縦向きの円柱 */
  cyl(mat, x, y, z, radius, height, seg = 12, o) {
    _e.set(0, (o && o.ry) || 0, 0);
    _q.setFromEuler(_e);
    _m4.compose(_p.set(x, y, z), _q, _sc.set(radius * 2, height, radius * 2));
    this.raw(CYL(seg), mat, _m4, o && o.color, o && o.shadow);
    return this;
  }
  cone(mat, x, y, z, radius, height, seg = 12, o) {
    _m4.compose(_p.set(x, y, z), _q.identity(), _sc.set(radius * 2, height, radius * 2));
    this.raw(CONE(seg), mat, _m4, o && o.color, o && o.shadow);
    return this;
  }
  sphere(mat, x, y, z, radius, seg = 12, o) {
    _m4.compose(_p.set(x, y, z), _q.identity(), _sc.set(radius * 2, radius * 2, radius * 2));
    this.raw(SPHERE(seg), mat, _m4, o && o.color, o && o.shadow);
    return this;
  }
  /** 地面デカール（水平プレーン） */
  decal(mat, x, y, z, sx, sz, ry = 0, o) {
    _e.set(0, ry, 0);
    _q.setFromEuler(_e);
    _m4.compose(_p.set(x, y, z), _q, _sc.set(sx, 1, sz));
    this.raw(PLANE(), mat, _m4, o && o.color, false);
    return this;
  }
  /** 2 点を結ぶ円柱（ブレース / ケーブル / パイプ） */
  strut(mat, ax, ay, az, bx, by, bz, radius, seg = 8, o) {
    const dx = bx - ax, dy = by - ay, dz = bz - az;
    const len = Math.hypot(dx, dy, dz);
    if (len < 1e-4) return this;
    _dir.set(dx / len, dy / len, dz / len);
    _q.setFromUnitVectors(UP, _dir);
    _m4.compose(_p.set((ax + bx) / 2, (ay + by) / 2, (az + bz) / 2), _q, _sc.set(radius * 2, len, radius * 2));
    this.raw(CYL(seg), mat, _m4, o && o.color, o && o.shadow);
    return this;
  }
  /** 2 点を結ぶ角材 */
  beam(mat, ax, ay, az, bx, by, bz, w, h, o) {
    const dx = bx - ax, dy = by - ay, dz = bz - az;
    const len = Math.hypot(dx, dy, dz);
    if (len < 1e-4) return this;
    _dir.set(dx / len, dy / len, dz / len);
    _q.setFromUnitVectors(UP, _dir);
    _m4.compose(_p.set((ax + bx) / 2, (ay + by) / 2, (az + bz) / 2), _q, _sc.set(w, len, h));
    this.raw(BOX(), mat, _m4, o && o.color, o && o.shadow);
    return this;
  }
  build(root) {
    let draws = 0;
    for (const g of this.groups.values()) {
      const n = g.m.length;
      const im = new THREE.InstancedMesh(g.geometry, g.material, n);
      for (let i = 0; i < n; i++) {
        im.setMatrixAt(i, g.m[i]);
        im.setColorAt(i, g.c[i]);
      }
      im.instanceMatrix.needsUpdate = true;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
      im.castShadow = !!g.shadow;
      im.receiveShadow = true;
      im.matrixAutoUpdate = false;
      im.updateMatrix();
      im.computeBoundingSphere();
      root.add(im);
      draws++;
    }
    return draws;
  }
}

// ---------------------------------------------------------------------------
// 動的な発光要素（点滅灯）のプール
// ---------------------------------------------------------------------------
class BeaconField {
  constructor(material, geometry) {
    this.material = material;
    this.geometry = geometry;
    this.items = [];
  }
  add(x, y, z, radius, colorHex, intensity, period, duty, phase, mode) {
    this.items.push({
      m: new THREE.Matrix4().compose(
        new THREE.Vector3(x, y, z), new THREE.Quaternion(), new THREE.Vector3(radius * 2, radius * 2, radius * 2),
      ),
      base: new THREE.Color(colorHex),
      intensity, period, duty, phase, mode: mode || 'blink',
    });
  }
  build(root) {
    const n = this.items.length;
    if (!n) return 0;
    const im = new THREE.InstancedMesh(this.geometry, this.material, n);
    for (let i = 0; i < n; i++) { im.setMatrixAt(i, this.items[i].m); im.setColorAt(i, this.items[i].base); }
    im.instanceMatrix.needsUpdate = true;
    im.instanceColor.setUsage(THREE.DynamicDrawUsage);
    im.frustumCulled = false;
    im.matrixAutoUpdate = false;
    im.updateMatrix();
    root.add(im);
    this.mesh = im;
    return 1;
  }
  update(elapsed) {
    const im = this.mesh;
    if (!im) return;
    const arr = im.instanceColor.array;
    for (let i = 0; i < this.items.length; i++) {
      const it = this.items[i];
      const t = ((elapsed + it.phase) % it.period) / it.period;
      let k;
      if (it.mode === 'blink') k = t < it.duty ? 1 : 0.035;
      else if (it.mode === 'double') k = (t < it.duty || (t > 0.16 && t < 0.16 + it.duty)) ? 1 : 0.035;
      else if (it.mode === 'rotate') k = 0.05 + 0.95 * Math.pow(Math.max(0, Math.cos(t * TAU)), 8);
      else k = 0.75 + 0.25 * Math.sin(t * TAU * 3);
      const g = k * it.intensity;
      arr[i * 3 + 0] = it.base.r * g;
      arr[i * 3 + 1] = it.base.g * g;
      arr[i * 3 + 2] = it.base.b * g;
    }
    im.instanceColor.needsUpdate = true;
  }
}

// ---------------------------------------------------------------------------
// メイン
// ---------------------------------------------------------------------------
export function buildArena({ materials }) {
  const root = new THREE.Group();
  root.name = 'arena';

  const rng = makeRng(0x4143342f);
  const batch = new Batcher();
  const colliders = [];
  const blockers = []; // 建物配置の排他ゾーン
  const roofSpots = [];
  const turretSpots = [];

  // --- マテリアル ---------------------------------------------------------
  const M = {
    concrete: materials.get('concrete'),
    concreteStained: materials.get('concreteStained'),
    metalBare: materials.get('metalBare'),
    metalWorn: materials.get('metalWorn'),
    rusted: materials.get('rustedSteel'),
    frame: materials.get('frame'),
    hazard: materials.get('hazardStripe'),
    grate: materials.get('grate'),
    glass: materials.get('glassDark'),
    armorGrey: materials.get('armorGrey'),
    armorDark: materials.get('armorDark'),
  };
  const EM = {
    warmWindow: materials.emissive(0xffbe72, 0.85),
    coldWindow: materials.emissive(0x9fd8ff, 0.7),
    amber: materials.emissive(0xffa020, 1.9),
    red: materials.emissive(0xff2a18, 2.4),
    flood: materials.emissive(0xfff0d0, 3.0),
    green: materials.emissive(0x40ff9a, 0.9),
    hot: materials.emissive(0xff7a2a, 5.0),
  };
  // 点滅灯は instanceColor で HDR 値を直接与えるので白 x1 を基材にする
  const beaconMat = materials.emissive(0xffffff, 1.0);

  // --- ローカル生成のマテリアル（地面 / 遠景 / ヘイズ） ---------------------
  const localMaterials = [];
  const localTextures = [];
  const localTexturesLate = localTextures;
  const groundTex = canvasTex(512, drawConcrete, 150);
  const groundMat = new THREE.MeshStandardMaterial({
    map: groundTex, color: 0x90948f, roughness: 0.95, metalness: 0.0,
  });
  const macroTex = canvasTex(512, drawMacro, 9);
  const macroMat = new THREE.MeshBasicMaterial({
    map: macroTex, transparent: true, depthWrite: false, opacity: 0.5, blending: THREE.NormalBlending,
  });
  const padTex = canvasTex(1024, drawPadMarkings, 1);
  const padMat = new THREE.MeshStandardMaterial({
    map: padTex, transparent: true, depthWrite: false, roughness: 0.85, metalness: 0.0,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  });
  const roadTex = canvasTex(256, drawRoad, 1);
  const roadMat = new THREE.MeshStandardMaterial({
    map: roadTex, roughness: 0.92, metalness: 0.0,
    polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
  });
  // 遠景スカイライン用の安価な 2 トーン unlit シェーダ。MeshBasicMaterial だと
  // 陽の当たる面と陰の面の区別がゼロになり「積み上げた白い紙」に見えてしまう
  // ので、面法線と太陽方向の内積だけで明暗を 2 値に割る安価な擬似陰影を掛ける。
  // フォグは three.js の標準 fog_* チャンクをそのまま使い、scene.fog に追従させる。
  const skylineMat = new THREE.ShaderMaterial({
    uniforms: {
      sunDir: { value: new THREE.Vector3(-0.55, 0.62, 0.56).normalize() },
      litTone: { value: new THREE.Color(0xc9cdd1) },
      shadowTone: { value: new THREE.Color(0xa8adb3) },
      fogColor: { value: new THREE.Color(0x93a1b0) },
      fogDensity: { value: 0.00016 },
    },
    vertexShader: `
      varying vec3 vNormalW;
      varying vec3 vTint;
      #include <fog_pars_vertex>
      void main() {
        vNormalW = normalize(mat3(instanceMatrix) * normal);
        vTint = instanceColor;
        vec4 worldPos = modelMatrix * instanceMatrix * vec4(position, 1.0);
        vec4 mvPosition = viewMatrix * worldPos;
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }
    `,
    fragmentShader: `
      uniform vec3 sunDir;
      uniform vec3 litTone;
      uniform vec3 shadowTone;
      varying vec3 vNormalW;
      varying vec3 vTint;
      #include <fog_pars_fragment>
      void main() {
        float ndl = dot(normalize(vNormalW), normalize(sunDir));
        float t = step(0.0, ndl);
        vec3 base = mix(shadowTone, litTone, t);
        gl_FragColor = vec4(base * vTint, 1.0);
        #include <fog_fragment>
      }
    `,
    fog: true,
  });

  // --- ファサード: 実寸に合わせて repeat をバケット化して共有 ---
  // 窓グリッド 2 種に加え、リボン窓（連続ガラス帯）とプレキャストパネル
  // （低開口率）を追加。同じ寸法帯の建物が隣り合っても同一パターンの
  // 反復に見えないよう、根本的にリズムの違う 4 語彙にした。
  const FACADE_SEEDS = [
    [0xa11ce, 0.075, 'grid'],
    [0x5eed2, 0.022, 'grid'],
    [0x3fa21, 0.05, 'ribbon'],
    [0x77c30, 0.028, 'panel'],
  ];
  const facadeSrc = FACADE_SEEDS.map(([sd, lit, style]) => ({
    style,
    albedo: canvasTex(512, makeFacadeDrawer(sd, lit, false, style), 1),
    emis: canvasTex(512, makeFacadeDrawer(sd, lit, true, style), 1),
  }));
  for (const f of facadeSrc) localTexturesLate.push(f.albedo, f.emis);
  const facadeCache = new Map();
  // 窓 1 枚 ≈ 7 m（テクスチャは 12x10 マス）→ 84 m x 70 m で 1 リピート
  const RX_STEPS = [0.5, 0.75, 1, 1.5, 2.2];
  const RY_STEPS = [0.5, 0.8, 1.2, 1.8, 2.6];
  const snap = (v, arr) => arr.reduce((a, b) => (Math.abs(b - v) < Math.abs(a - v) ? b : a));
  function facadeMat(w, h, variant) {
    const rx = snap(w / 84, RX_STEPS);
    const ry = snap(h / 70, RY_STEPS);
    const key = variant + '|' + rx + '|' + ry;
    let m = facadeCache.get(key);
    if (!m) {
      const src = facadeSrc[variant];
      const t = src.albedo.clone(); t.needsUpdate = true;
      t.repeat.set(rx, ry); t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.colorSpace = THREE.SRGBColorSpace;
      const te = src.emis.clone(); te.needsUpdate = true;
      te.repeat.set(rx, ry); te.wrapS = te.wrapT = THREE.RepeatWrapping;
      te.colorSpace = THREE.SRGBColorSpace;
      // スタイルごとに質感を変える：リボンはガラス面が支配的で艶があり、
      // パネルは打ち放しに近い無彩色の質感にする。
      const rough = src.style === 'panel' ? 0.80 : src.style === 'ribbon' ? 0.34 : 0.52;
      const metal = src.style === 'panel' ? 0.08 : src.style === 'ribbon' ? 0.38 : 0.25;
      const emisI = src.style === 'ribbon' ? 1.35 : 1.15;
      m = new THREE.MeshStandardMaterial({
        map: t, emissiveMap: te, emissive: 0xffffff, emissiveIntensity: emisI,
        roughness: rough, metalness: metal,
      });
      facadeCache.set(key, m);
      localMaterials.push(m);
      localTexturesLate.push(t, te);
    }
    return m;
  }
  const sidingTex = canvasTex(256, drawSiding, 1);
  const sidingMat = new THREE.MeshStandardMaterial({ map: sidingTex, color: 0x9aa0a4, roughness: 0.72, metalness: 0.55 });
  localMaterials.push(sidingMat);
  localTexturesLate.push(sidingTex);
  const hazeTex = canvasTex(256, drawHazeGradient, 1, false);
  const blobTex = canvasTex(128, drawSoftBlob, 1, false);
  localMaterials.push(groundMat, macroMat, padMat, roadMat, skylineMat);
  localTextures.push(groundTex, macroTex, padTex, roadTex, hazeTex, blobTex);

  const beacons = new BeaconField(beaconMat, SPHERE(8));

  // [worst-first review] 彩度の高いテラコッタ／オークル／ウッドトーンは
  // 鋼と打ち放しコンクリートの無彩色パレットを壊し、青い推進炎のアクセントを
  // 弱める。れんが寄りの色は 0x6b6360、木材寄りの色は 0x7a7570 側へ寄せる。
  const CONTAINER_COLORS = [
    new THREE.Color(0.46, 0.40, 0.37), new THREE.Color(0.24, 0.40, 0.52),
    new THREE.Color(0.50, 0.47, 0.39), new THREE.Color(0.34, 0.44, 0.32),
    new THREE.Color(0.52, 0.52, 0.54), new THREE.Color(0.40, 0.34, 0.33),
    new THREE.Color(0.50, 0.48, 0.46),
  ];

  // --- コライダーヘルパ ----------------------------------------------------
  function colBox(x, y, z, hx, hy, hz, ry = 0) {
    colliders.push({
      kind: 'box',
      center: new THREE.Vector3(x, y, z),
      halfExtents: new THREE.Vector3(hx, hy, hz),
      quaternion: new THREE.Quaternion().setFromEuler(new THREE.Euler(0, ry, 0)),
    });
  }
  function colCyl(x, y, z, radius, halfHeight) {
    colliders.push({ kind: 'cylinder', center: new THREE.Vector3(x, y, z), radius, halfHeight });
  }
  function blockCircle(x, z, r) { blockers.push({ x, z, r }); }

  // =========================================================================
  // 1. 地面 / 舗装
  // =========================================================================
  const GROUND_SIZE = 9000;
  {
    const g = new THREE.PlaneGeometry(GROUND_SIZE, GROUND_SIZE, 1, 1);
    const m = new THREE.Mesh(g, groundMat);
    m.rotation.x = -Math.PI / 2;
    m.receiveShadow = true;
    m.matrixAutoUpdate = false;
    m.updateMatrix();
    root.add(m);

    const mg = new THREE.PlaneGeometry(GROUND_SIZE, GROUND_SIZE, 1, 1);
    const mm = new THREE.Mesh(mg, macroMat);
    mm.rotation.x = -Math.PI / 2;
    mm.position.y = 0.06;
    mm.renderOrder = 1;
    mm.matrixAutoUpdate = false;
    mm.updateMatrix();
    root.add(mm);
  }

  const ARENA_R = 250;
  {
    // CircleGeometry + rotation.x=-90° は世界 +X <- ローカル u をそのまま写すため、
    // 既定の up=(0,1,0) を持つ実カメラが真上から見下ろすと文字が左右反転して見える
    // （キャンバス由来の非対称なグリフだけが症状として顕在化するバグ）。
    // U を反転してキャンバスの左右と世界 X の左右を一致させる。
    const padGeo = new THREE.CircleGeometry(ARENA_R + 14, 72);
    {
      const uv = padGeo.attributes.uv;
      for (let vi = 0; vi < uv.count; vi++) uv.setX(vi, 1 - uv.getX(vi));
      uv.needsUpdate = true;
    }
    const pad = new THREE.Mesh(padGeo, padMat);
    pad.rotation.x = -Math.PI / 2;
    pad.position.y = 0.12;
    pad.renderOrder = 2;
    pad.receiveShadow = true;
    pad.matrixAutoUpdate = false;
    pad.updateMatrix();
    root.add(pad);
  }

  // 放射状の誘導路
  {
    const roads = [
      { a: -Math.PI / 2, len: 900, w: 74 },
      { a: Math.PI / 2, len: 820, w: 74 },
      { a: 0, len: 760, w: 58 },
      { a: Math.PI, len: 760, w: 58 },
      { a: Math.PI * 0.28, len: 620, w: 44 },
      { a: Math.PI * 1.24, len: 640, w: 44 },
    ];
    for (const r of roads) {
      const g = new THREE.PlaneGeometry(r.w, r.len, 1, 1);
      const uv = g.attributes.uv;
      for (let i = 0; i < uv.count; i++) uv.setY(i, uv.getY(i) * (r.len / r.w) * 0.5);
      uv.needsUpdate = true;
      const mesh = new THREE.Mesh(g, roadMat);
      mesh.rotation.x = -Math.PI / 2;
      mesh.rotation.z = -r.a;
      mesh.position.set(Math.cos(r.a) * (ARENA_R + r.len / 2 - 30), 0.09, Math.sin(r.a) * (ARENA_R + r.len / 2 - 30));
      mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      root.add(mesh);
    }
  }

  // --- 地面デカール（油染み / 焼け跡 / 白線） -----------------------------
  {
    const stainMat = new THREE.MeshBasicMaterial({
      map: blobTex, color: 0x14161a, transparent: true, opacity: 0.55,
      depthWrite: false, fog: true,
    });
    const scorchMat = new THREE.MeshBasicMaterial({
      map: blobTex, color: 0x241a12, transparent: true, opacity: 0.6,
      depthWrite: false, fog: true,
    });
    const paintMat = new THREE.MeshBasicMaterial({
      color: 0xb8bcc0, transparent: true, opacity: 0.20, depthWrite: false, fog: true,
    });
    const paintY = new THREE.MeshBasicMaterial({
      color: 0xc8a52e, transparent: true, opacity: 0.30, depthWrite: false, fog: true,
    });
    localMaterials.push(stainMat, scorchMat, paintMat, paintY);
    for (let i = 0; i < 46; i++) {
      const a = rng() * TAU, r0 = rng.range(260, 1000);
      const s2 = rng.range(120, 340);
      batch.decal(stainMat, Math.cos(a) * r0, 0.15, Math.sin(a) * r0, s2, s2 * rng.range(0.5, 1.4), rng() * TAU,
        { color: new THREE.Color(0.5, 0.52, 0.55) });
    }
    for (let i = 0; i < 300; i++) {
      const a = rng() * TAU, r0 = rng.range(40, 1050);
      const s = rng.range(12, 90);
      batch.decal(rng() < 0.7 ? stainMat : scorchMat,
        Math.cos(a) * r0, 0.16, Math.sin(a) * r0, s, s * rng.range(0.5, 1.6), rng() * TAU);
    }
    // 誘導白線（同心 + 放射）
    for (let ring = 0; ring < 5; ring++) {
      const rr = 330 + ring * 160;
      const n = Math.round(rr / 9);
      for (let i = 0; i < n; i++) {
        if ((i % 3) === 0) continue;
        const a = (i / n) * TAU;
        batch.decal(ring % 2 ? paintY : paintMat, Math.cos(a) * rr, 0.18, Math.sin(a) * rr, 8, 1.1, -a);
      }
    }
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * TAU + 0.11;
      for (let i = 0; i < 24; i++) {
        const r0 = 300 + i * 26;
        batch.decal(paintMat, Math.cos(a) * r0, 0.18, Math.sin(a) * r0, 1.1, 10, -a);
      }
    }
    // 駐機マーク
    for (let k = 0; k < 26; k++) {
      const a = rng() * TAU, r0 = rng.range(330, 950);
      const x = Math.cos(a) * r0, z = Math.sin(a) * r0, ry = rng() * TAU;
      const w = rng.range(26, 46), d = rng.range(20, 34);
      for (const s of [-1, 1]) {
        batch.decal(paintY, x + Math.cos(ry) * s * w / 2, 0.19, z - Math.sin(ry) * s * w / 2, 1.2, d, ry);
        batch.decal(paintY, x + Math.sin(ry) * s * d / 2, 0.19, z + Math.cos(ry) * s * d / 2, w, 1.2, ry);
      }
    }
  }

  // --- [AP2] 舗装のサーフェス：目地 / 打ち継ぎ / 打ち直しパッチ / 轍 / 排水溝 ---
  // 地面が「灰色の平面」に見える最大の原因は、実寸のスケール手がかりが
  // 何も置かれていないこと。以下はすべて水平デカール（1 ジオメトリ）なので
  // マテリアル数 = 描画コール数（+6）で済む。
  {
    const flat = (hex, op) => {
      const m = new THREE.MeshBasicMaterial({
        color: hex, transparent: true, opacity: op, depthWrite: false, fog: true,
      });
      localMaterials.push(m);
      return m;
    };
    const jointMat = flat(0x15171a, 0.62);   // コンクリート版の目地
    const seamMat = flat(0x0e1012, 0.72);    // 伸縮目地（太い）
    const patchMat = flat(0xffffff, 0.16);   // 打ち直し / 経年差（instanceColor で明暗）
    const asphaltMat = flat(0x24262b, 0.34); // アスファルト補修
    const scuffMat = flat(0x0d0e11, 0.34);   // タイヤ痕 / 履帯痕
    const chalkMat = flat(0xd6dade, 0.30);   // 退色した白線

    // ---- 1) 打ち直しパッチ（大判・グリッド整合）: 「1 枚のタイル」感を壊す ----
    // 先に敷いて、その上に目地を載せる。
    const SLAB = 16;                          // 版の一辺 [m]
    const snapG = (v) => Math.round(v / SLAB) * SLAB;
    for (let i = 0; i < 120; i++) {
      const a = rng() * TAU, r0 = rng.range(60, 1080);
      const cx = snapG(Math.cos(a) * r0), cz = snapG(Math.sin(a) * r0);
      const w = SLAB * rng.int(2, 8), d = SLAB * rng.int(2, 7);
      const k = rng();
      if (k < 0.22) {
        // 黒っぽいアスファルト補修
        batch.decal(asphaltMat, cx, 0.135, cz, w, d, 0);
      } else {
        const v = rng() < 0.5 ? rng.range(0.62, 0.88) : rng.range(1.05, 1.30);
        batch.decal(patchMat, cx, 0.13, cz, w, d, 0,
          { color: new THREE.Color(v, v * 0.985, v * 0.95) });
      }
    }
    // 小さめの補修パッチ（不整形）
    for (let i = 0; i < 150; i++) {
      const a = rng() * TAU, r0 = rng.range(40, 1000);
      const w = rng.range(6, 26), d = rng.range(5, 20);
      batch.decal(rng() < 0.45 ? asphaltMat : patchMat,
        Math.cos(a) * r0, 0.145, Math.sin(a) * r0, w, d, rng() * TAU,
        { color: new THREE.Color(0.7, 0.68, 0.66) });
    }

    // ---- 2) 版目地グリッド（16 m）＋ 伸縮目地（80 m） ----
    // 内側は密、外側は粗い版割にして「同じテクスチャの繰り返し」を避ける。
    const grid = (half, pitch, len, mat, wJoint, y) => {
      const n = Math.floor(half / pitch);
      for (let i = -n; i <= n; i++) {
        const p = i * pitch;
        batch.decal(mat, p, y, 0, wJoint, len, 0);
        batch.decal(mat, 0, y, p, len, wJoint, 0);
      }
    };
    grid(384, SLAB, 780, jointMat, 0.34, 0.20);          // 中央エプロン（密）
    grid(1040, SLAB * 3, 2100, jointMat, 0.5, 0.19);     // 外周（粗い版割）
    grid(1040, SLAB * 5, 2100, seamMat, 1.3, 0.205);     // 伸縮目地
    // 斜めの打ち継ぎ（施工ロットの境界）
    for (let i = 0; i < 10; i++) {
      const a = rng() * TAU, r0 = rng.range(200, 900);
      batch.decal(seamMat, Math.cos(a) * r0, 0.21, Math.sin(a) * r0, 1.6, rng.range(200, 620), rng() * TAU);
    }

    // ---- 3) 轍 / 履帯痕（誘導路と発着パッドの動線） ----
    for (let k = 0; k < 26; k++) {
      const a = rng() * TAU;
      const r0 = rng.range(280, 980), r1 = r0 + rng.range(120, 420);
      const wob = rng.range(-0.10, 0.10);
      const steps = 10;
      for (let i = 0; i < steps; i++) {
        const t0 = i / steps, t1 = (i + 1) / steps;
        const aa = a + wob * (t0 - 0.5);
        const rr = lerp(r0, r1, (t0 + t1) / 2);
        const seg = (r1 - r0) / steps * 1.12;
        for (const s of [-1, 1]) {
          const off = s * 2.6;
          batch.decal(scuffMat,
            Math.cos(aa) * rr - Math.sin(aa) * off, 0.17,
            Math.sin(aa) * rr + Math.cos(aa) * off, 1.5, seg, -aa);
        }
      }
    }
    // パッド周りの旋回痕（円弧）
    for (let k = 0; k < 8; k++) {
      const rr = rng.range(90, 232);
      const a0 = rng() * TAU, span = rng.range(0.5, 1.9);
      const n = Math.round(span * rr / 9);
      for (let i = 0; i < n; i++) {
        const a = a0 + (i / n) * span;
        batch.decal(scuffMat, Math.cos(a) * rr, 0.175, Math.sin(a) * rr, 2.2, 10, -a);
      }
    }

    // ---- 4) 排水溝（実体のあるトレンチ + グレーチング + 集水桝） ----
    // 人間スケールの手がかりとしても効く。
    const drainRun = (x0, z0, x1, z1) => {
      const dx = x1 - x0, dz = z1 - z0;
      const len = Math.hypot(dx, dz);
      const ry = Math.atan2(dx, dz);
      const n = Math.round(len / 12);
      // 溝底（暗い帯）
      batch.decal(seamMat, (x0 + x1) / 2, 0.22, (z0 + z1) / 2, 2.6, len, ry);
      for (let i = 0; i < n; i++) {
        const t = (i + 0.5) / n;
        const px = lerp(x0, x1, t), pz = lerp(z0, z1, t);
        // グレーチング蓋（1 枚 = 1.2 m。人間スケールの基準）
        batch.box(M.grate, px, 0.28, pz, 2.2, 0.28, 10.4, ry);
        // 縁石
        for (const s of [-1, 1]) {
          batch.box(M.concrete, px + Math.cos(ry) * s * 1.7, 0.35, pz - Math.sin(ry) * s * 1.7, 0.55, 0.7, 11.4, ry,
            { color: new THREE.Color(1.12, 1.12, 1.1) });
        }
        // 集水桝
        if (i % 5 === 2) {
          batch.box(M.frame, px, 0.42, pz, 3.4, 0.5, 3.4, ry);
          batch.box(M.grate, px, 0.6, pz, 2.8, 0.22, 2.8, ry, { color: new THREE.Color(0.5, 0.5, 0.52) });
        }
      }
    };
    drainRun(-1000, -300, 1000, -300);
    drainRun(-1000, 300, 1000, 300);
    drainRun(-300, -1000, -300, 1000);
    drainRun(300, -1000, 300, 1000);
    drainRun(-620, -620, 620, 620);

    // ---- 5) 追加の路面標示（工業コンプレックスらしい書式） ----
    // 立入禁止ハッチング
    for (let k = 0; k < 22; k++) {
      const a = rng() * TAU, r0 = rng.range(300, 980);
      const x = Math.cos(a) * r0, z = Math.sin(a) * r0, ry = rng() < 0.6 ? 0 : rng() * TAU;
      const w = rng.range(26, 60), d = rng.range(18, 40);
      const nh = Math.round(w / 4);
      for (let i = 0; i < nh; i++) {
        const lx = -w / 2 + (i + 0.5) * (w / nh);
        batch.decal(chalkMat, x + lx * Math.cos(ry), 0.185, z - lx * Math.sin(ry), 1.0, d, ry + 0.5);
      }
      // 外枠
      for (const s of [-1, 1]) {
        batch.decal(chalkMat, x + Math.cos(ry) * s * w / 2, 0.19, z - Math.sin(ry) * s * w / 2, 1.2, d, ry);
        batch.decal(chalkMat, x + Math.sin(ry) * s * d / 2, 0.19, z + Math.cos(ry) * s * d / 2, w, 1.2, ry);
      }
    }
    // 誘導路のセンターライン（黄）とショルダー（白）: 放射路に沿わせる
    for (const ra of [-Math.PI / 2, Math.PI / 2, 0, Math.PI, Math.PI * 0.28, Math.PI * 1.24]) {
      for (let i = 0; i < 46; i++) {
        const r0 = 270 + i * 20;
        batch.decal(chalkMat, Math.cos(ra) * r0, 0.20, Math.sin(ra) * r0, 0.9, 12, -ra,
          { color: new THREE.Color(1.5, 1.2, 0.35) });
        for (const s of [-1, 1]) {
          const off = s * 27;
          batch.decal(chalkMat, Math.cos(ra) * r0 - Math.sin(ra) * off, 0.20,
            Math.sin(ra) * r0 + Math.cos(ra) * off, 0.7, 20, -ra);
        }
      }
    }
  }

  // アリーナ外周の誘導灯（緑/白の点線）
  for (let i = 0; i < 120; i++) {
    const a = (i / 120) * TAU;
    const x = Math.cos(a) * (ARENA_R + 8), z = Math.sin(a) * (ARENA_R + 8);
    batch.box(M.frame, x, 0.45, z, 1.6, 0.9, 1.6, a);
    batch.box(i % 6 === 0 ? EM.amber : EM.green, x, 0.9, z, 0.6, 0.22, 0.6, a);
  }

  // =========================================================================
  // 2. 汎用パーツ
  // =========================================================================
  /** デッキ + 手すり。返り値は天面の y */
  function deck(cx, y, cz, w, d, ry = 0, opts = {}) {
    const th = opts.thickness || 1.2;
    batch.box(opts.mat || M.grate, cx, y - th / 2, cz, w, th, d, ry, { shadow: !!opts.shadow });
    if (opts.rail !== false) railRect(cx, y, cz, w, d, ry, opts.railH || 2.4);
    return y;
  }
  function railRect(cx, y, cz, w, d, ry = 0, h = 2.4) {
    const cos = Math.cos(ry), sin = Math.sin(ry);
    const tx = (lx, lz) => cx + lx * cos + lz * sin;
    const tz = (lx, lz) => cz - lx * sin + lz * cos;
    const step = 4.5;
    const edges = [
      { ax: -w / 2, az: -d / 2, bx: w / 2, bz: -d / 2 },
      { ax: -w / 2, az: d / 2, bx: w / 2, bz: d / 2 },
      { ax: -w / 2, az: -d / 2, bx: -w / 2, bz: d / 2 },
      { ax: w / 2, az: -d / 2, bx: w / 2, bz: d / 2 },
    ];
    for (const e of edges) {
      const len = Math.hypot(e.bx - e.ax, e.bz - e.az);
      const n = Math.max(2, Math.round(len / step));
      for (let i = 0; i <= n; i++) {
        const t = i / n;
        const lx = lerp(e.ax, e.bx, t), lz = lerp(e.az, e.bz, t);
        batch.box(M.frame, tx(lx, lz), y + h / 2, tz(lx, lz), 0.28, h, 0.28, ry);
      }
      // 横棒 2 本
      const mx = (e.ax + e.bx) / 2, mz = (e.az + e.bz) / 2;
      const horiz = Math.abs(e.bx - e.ax) > Math.abs(e.bz - e.az);
      for (const hy of [h * 0.55, h * 0.98]) {
        batch.box(M.frame, tx(mx, mz), y + hy, tz(mx, mz),
          horiz ? len : 0.18, 0.18, horiz ? 0.18 : len, ry);
      }
    }
  }
  /** 4 脚のラチストラス塔 */
  function latticeTower(cx, cz, height, baseW, topW, mat, segH = 12, legR = 1.1, baseY = 0) {
    const segs = Math.max(2, Math.round(height / segH));
    const wAt = (t) => lerp(baseW, topW, t);
    const legs = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
    for (let s = 0; s < segs; s++) {
      const t0 = s / segs, t1 = (s + 1) / segs;
      const y0 = baseY + t0 * height, y1 = baseY + t1 * height;
      const w0 = wAt(t0) / 2, w1 = wAt(t1) / 2;
      for (let l = 0; l < 4; l++) {
        const [sx, sz] = legs[l];
        batch.strut(mat, cx + sx * w0, y0, cz + sz * w0, cx + sx * w1, y1, cz + sz * w1, legR, 6);
        const [nx, nz] = legs[(l + 1) % 4];
        // X ブレース
        batch.strut(mat, cx + sx * w0, y0, cz + sz * w0, cx + nx * w1, y1, cz + nz * w1, legR * 0.42, 5);
        batch.strut(mat, cx + nx * w0, y0, cz + nz * w0, cx + sx * w1, y1, cz + sz * w1, legR * 0.42, 5);
        // 水平材
        batch.strut(mat, cx + sx * w1, y1, cz + sz * w1, cx + nx * w1, y1, cz + nz * w1, legR * 0.55, 5);
      }
    }
  }
  /** 平面トラス梁（橋/コンベア用）。axis: 'x' | 'z' */
  function trussBeam(mat, x0, y, z0, x1, z1, w, h, cell = 14) {
    const dx = x1 - x0, dz = z1 - z0;
    const len = Math.hypot(dx, dz);
    const ux = dx / len, uz = dz / len;
    const px = -uz, pz = ux;
    const n = Math.max(2, Math.round(len / cell));
    const P = (t, side, yy) => [x0 + ux * len * t + px * side * w / 2, yy, z0 + uz * len * t + pz * side * w / 2];
    for (const side of [-1, 1]) {
      for (let i = 0; i < n; i++) {
        const t0 = i / n, t1 = (i + 1) / n;
        const a0 = P(t0, side, y), a1 = P(t1, side, y);
        const b0 = P(t0, side, y + h), b1 = P(t1, side, y + h);
        batch.beam(mat, a0[0], a0[1], a0[2], a1[0], a1[1], a1[2], 1.3, 1.3);
        batch.beam(mat, b0[0], b0[1], b0[2], b1[0], b1[1], b1[2], 1.3, 1.3);
        batch.strut(mat, a0[0], a0[1], a0[2], b1[0], b1[1], b1[2], 0.5, 5);
        batch.strut(mat, b0[0], b0[1], b0[2], a1[0], a1[1], a1[2], 0.5, 5);
        batch.strut(mat, a0[0], a0[1], a0[2], b0[0], b0[1], b0[2], 0.55, 5);
      }
    }
    // 横つなぎ
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      const l = P(t, -1, y + h), r = P(t, 1, y + h);
      batch.strut(mat, l[0], l[1], l[2], r[0], r[1], r[2], 0.55, 5);
      const l2 = P(t, -1, y), r2 = P(t, 1, y);
      batch.strut(mat, l2[0], l2[1], l2[2], r2[0], r2[1], r2[2], 0.55, 5);
    }
  }

  // =========================================================================
  // 3. ランドマーク A — 打ち上げガントリー（最高 320 m）
  // =========================================================================
  const GANTRY = { x: -430, z: -430 };
  {
    const { x: gx, z: gz } = GANTRY;
    blockCircle(gx, gz, 215);

    // 打ち上げパッド
    batch.box(M.concrete, gx, 2, gz, 190, 4, 190, 0, { shadow: true, color: new THREE.Color(0.66, 0.66, 0.64) });
    colBox(gx, 2, gz, 95, 2, 95);
    batch.box(M.concreteStained, gx, 5.5, gz, 120, 3, 120, 0, { shadow: true });
    // 導炎路（V 字の偏向板）
    for (const s of [-1, 1]) {
      batch.boxE(M.concreteStained, gx + s * 46, 14, gz, 40, 60, 116, 0, 0, s * 0.62, { shadow: true });
      colBox(gx + s * 46, 14, gz, 26, 22, 58);
    }
    // ハザード帯
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * TAU + Math.PI / 4;
      batch.box(M.hazard, gx + Math.cos(a) * 84, 4.6, gz + Math.sin(a) * 84, 46, 0.6, 12, -a);
    }

    // 主塔（ラチス、320 m）
    const TH = 316;
    latticeTower(gx - 46, gz, TH, 42, 26, M.rusted, 15, 1.7);
    colBox(gx - 46, TH / 2, gz, 22, TH / 2, 22);
    // 塔のデッキ
    for (const y of [64, 126, 188, 246, 292]) {
      const w = lerp(46, 30, y / TH);
      deck(gx - 46, y, gz, w, w, 0, { shadow: true });
      colBox(gx - 46, y - 1, gz, w / 2, 1.5, w / 2);
    }
    // エレベータシャフト
    batch.box(M.metalWorn, gx - 46 - 24, 150, gz, 9, 300, 9, 0, { shadow: true });
    // 頂部マスト
    batch.strut(M.frame, gx - 46, TH, gz, gx - 46, TH + 22, gz, 0.9, 6);
    beacons.add(gx - 46, TH + 23, gz, 2.6, 0xff2a18, 6.0, 1.6, 0.14, 0, 'double');
    for (const y of [90, 150, 210, 262]) beacons.add(gx - 46, y, gz + 15, 1.9, 0xff2a18, 4.4, 2.0, 0.1, y * 0.01, 'blink');

    // ロケット本体
    const RY = 232;
    batch.cyl(M.armorGrey, gx + 22, RY / 2 + 8, gz, 12.5, RY, 24, { shadow: true });
    colCyl(gx + 22, RY / 2 + 8, gz, 14, RY / 2);
    // 黒帯
    for (const y of [40, 96, 158]) batch.cyl(M.armorDark, gx + 22, y, gz, 12.8, 9, 24);
    batch.cone(M.armorGrey, gx + 22, RY + 8 + 22, gz, 12.5, 44, 24, { shadow: true });
    colCyl(gx + 22, RY + 8 + 20, gz, 10, 22);
    // ブースター 4 本
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * TAU + Math.PI / 4;
      const bx = gx + 22 + Math.cos(a) * 17, bz = gz + Math.sin(a) * 17;
      batch.cyl(M.metalBare, bx, 60, bz, 5.6, 104, 16, { shadow: true });
      batch.cone(M.metalBare, bx, 118, bz, 5.6, 14, 16);
      batch.cone(M.armorDark, bx, 6, bz, 4.6, 9, 16);
    }
    // サービスアーム
    for (const y of [58, 118, 176, 214]) {
      batch.box(M.rusted, gx - 12, y, gz, 52, 3.2, 7, 0, { shadow: true });
      batch.box(M.frame, gx - 12, y + 4.6, gz, 52, 0.4, 6, 0);
      railRect(gx - 12, y + 1.8, gz, 52, 7, 0, 2.2);
    }
    // パッド周りの投光塔
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * TAU + 0.3;
      const fx = gx + Math.cos(a) * 118, fz = gz + Math.sin(a) * 118;
      latticeTower(fx, fz, 54, 7, 4.5, M.frame, 11, 0.45);
      batch.box(M.metalWorn, fx, 56, fz, 8, 2.4, 3.4, -a);
      batch.box(EM.flood, fx + Math.cos(a + Math.PI) * 1.8, 56, fz + Math.sin(a + Math.PI) * 1.8, 7, 1.7, 0.6, -a);
      colBox(fx, 27, fz, 4, 27, 4);
    }
    // 屋上/砲台スポット
    roofSpots.push(new THREE.Vector3(gx - 46, 127, gz));
    roofSpots.push(new THREE.Vector3(gx - 46, 247, gz));
    roofSpots.push(new THREE.Vector3(gx + 60, 6, gz + 60));
    turretSpots.push({ pos: new THREE.Vector3(gx - 46, 190, gz + 16), normal: new THREE.Vector3(0.3, 0.15, 0.94).normalize() });
  }

  // =========================================================================
  // 4. ランドマーク B — 精製プラント（クラッキング塔群）
  // =========================================================================
  const REFINERY = { x: 470, z: -400 };
  {
    const { x: rx, z: rz } = REFINERY;
    blockCircle(rx, rz, 245);

    batch.box(M.concreteStained, rx, 1.2, rz, 300, 2.4, 300, 0, { shadow: true, color: new THREE.Color(0.62, 0.62, 0.6) });

    // [worst-first review] 精製プラントは「二番手の塊（80〜150 m）」であって
    // ランドマーク（ガントリー 316 m）を追い越してはいけない。最高塔を 145 m に
    // 抑えて再スケール。
    const columns = [
      { dx: -78, dz: -62, r: 11, h: 138 },
      { dx: -34, dz: -76, r: 8.5, h: 108 },
      { dx: 14, dz: -58, r: 14, h: 145 },
      { dx: 62, dz: -74, r: 9.5, h: 96 },
      { dx: -66, dz: 12, r: 12.5, h: 128 },
      { dx: -8, dz: 24, r: 7.5, h: 82 },
      { dx: 52, dz: 8, r: 10.5, h: 134 },
      { dx: 100, dz: -14, r: 8, h: 72 },
    ];
    for (let i = 0; i < columns.length; i++) {
      const c = columns[i];
      const cx = rx + c.dx, cz = rz + c.dz;
      batch.cyl(M.concrete, cx, 3.5, cz, c.r + 3, 7, 16, { shadow: true });
      batch.cyl(i % 3 === 0 ? M.metalWorn : M.rusted, cx, 7 + c.h / 2, cz, c.r, c.h, 20, { shadow: true });
      batch.cone(M.metalWorn, cx, 7 + c.h + c.r * 0.5, cz, c.r, c.r * 1.4, 20);
      colCyl(cx, 7 + c.h / 2, cz, c.r + 1.5, c.h / 2 + 4);
      // プラットフォームリング
      const rings = Math.floor(c.h / 26);
      for (let k = 1; k <= rings; k++) {
        const y = 7 + (k / (rings + 1)) * c.h;
        batch.cyl(M.grate, cx, y, cz, c.r + 4.2, 0.7, 20);
        // 手すり
        for (let s = 0; s < 12; s++) {
          const a = (s / 12) * TAU;
          batch.box(M.frame, cx + Math.cos(a) * (c.r + 4), y + 1.3, cz + Math.sin(a) * (c.r + 4), 0.25, 2.4, 0.25, -a);
        }
        batch.cyl(M.frame, cx, y + 2.4, cz, c.r + 4.2, 0.18, 20);
      }
      // 梯子ケージ
      batch.strut(M.frame, cx + c.r + 1.2, 7, cz, cx + c.r + 1.2, 7 + c.h, cz, 0.9, 6);
      if (c.h > 120) beacons.add(cx, 7 + c.h + c.r * 1.4, cz, 2.0, 0xff2a18, 4.2, 2.4, 0.1, i * 0.31, 'blink');
      // 側面の作業灯
      batch.box(EM.warmWindow, cx + c.r * 0.98, 22, cz, 1.2, 1.2, 1.2, 0);
    }

    // 球形タンク
    for (let i = 0; i < 4; i++) {
      const a = i * 1.55 + 0.6;
      const sx = rx - 130 + (i % 2) * 62, sz = rz + 92 + Math.floor(i / 2) * 66;
      batch.sphere(M.metalWorn, sx, 30, sz, 21, 20, { shadow: true, color: new THREE.Color(0.86, 0.88, 0.9) });
      colCyl(sx, 26, sz, 22, 24);
      for (let l = 0; l < 6; l++) {
        const la = (l / 6) * TAU;
        batch.strut(M.rusted, sx + Math.cos(la) * 15, 0, sz + Math.sin(la) * 15, sx + Math.cos(la) * 17, 28, sz + Math.sin(la) * 17, 1.1, 6);
      }
      batch.cyl(M.grate, sx, 51, sz, 8, 0.6, 12);
      railRect(sx, 51.6, sz, 15, 15, 0, 2.0);
    }

    // 円筒タンク列
    for (let i = 0; i < 6; i++) {
      const tx = rx + 150 + (i % 3) * 62, tz = rz + 70 + Math.floor(i / 3) * 68;
      const h = rng.range(18, 30), r = rng.range(20, 28);
      batch.cyl(M.metalWorn, tx, h / 2, tz, r, h, 20, { shadow: true, color: new THREE.Color(0.9, 0.9, 0.88) });
      batch.cyl(M.rusted, tx, h + 1.2, tz, r * 1.02, 2.4, 20);
      batch.cyl(M.frame, tx, h + 3.2, tz, r * 0.2, 2.2, 8);
      colCyl(tx, h / 2, tz, r + 1, h / 2 + 2);
      for (let s = 0; s < 10; s++) {
        const a = (s / 10) * TAU;
        batch.box(M.frame, tx + Math.cos(a) * r * 1.02, h + 3.6, tz + Math.sin(a) * r * 1.02, 0.25, 2.2, 0.25, -a);
      }
      roofSpots.push(new THREE.Vector3(tx, h + 3, tz));
    }

    // フレアスタック（先端に炎。二番手の塊に収まる高さへ）
    const fx = rx + 140, fz = rz - 110;
    latticeTower(fx, fz, 138, 16, 9, M.rusted, 14, 0.8);
    batch.cyl(M.rusted, fx, 69, fz, 3.4, 138, 12, { shadow: true });
    colCyl(fx, 69, fz, 9, 69);
    beacons.add(fx, 142, fz, 2.2, 0xff2a18, 5.0, 1.7, 0.12, 0.4, 'blink');

    // パイプラック（塔をつなぐ）
    for (let i = 0; i < 5; i++) {
      const y = 12 + i * 3.4;
      batch.strut(M.metalWorn, rx - 120, y, rz - 30, rx + 130, y, rz - 30, 1.5 + (i % 2) * 0.6, 8,
        { color: new THREE.Color(0.8 + i * 0.04, 0.78, 0.74) });
    }
    for (let i = 0; i < 9; i++) {
      const px = rx - 120 + i * 31;
      batch.box(M.rusted, px, 12, rz - 30, 2.4, 24, 2.4);
      batch.box(M.rusted, px, 25, rz - 30, 14, 2, 2.4);
      if (i % 3 === 0) colBox(px, 12, rz - 30, 3, 12, 3);
    }
    colBox(rx + 5, 20, rz - 30, 128, 9, 4);

    turretSpots.push({ pos: new THREE.Vector3(rx + 14, 150, rz - 58 - 15), normal: new THREE.Vector3(0, 0.2, -0.98).normalize() });
    roofSpots.push(new THREE.Vector3(rx - 130, 52, rz + 92));
    roofSpots.push(new THREE.Vector3(rx + 14, 205, rz - 58));
  }

  // 参照用（フレアの炎はアニメーションするので個別メッシュ）
  const flare = new THREE.Group();
  {
    const fx = REFINERY.x + 140, fz = REFINERY.z - 110;
    const cone = new THREE.Mesh(CONE(10), materials.emissive(0xff7a2a, 6.0));
    cone.scale.set(11, 26, 11);
    cone.position.set(0, 13, 0);
    const core = new THREE.Mesh(CONE(10), materials.emissive(0xffd9a0, 9.0));
    core.scale.set(5.2, 16, 5.2);
    core.position.set(0, 8, 0);
    flare.add(cone, core);
    flare.position.set(fx, 140, fz);
    root.add(flare);
    flare.userData.cone = cone;
    flare.userData.core = core;
  }

  // =========================================================================
  // 5. ランドマーク C — 巨大ハンガー（扉が半開き、内部に進入可能）
  // =========================================================================
  const HANGAR = { x: -600, z: 330, w: 360, d: 220, h: 96 };
  {
    const H = HANGAR;
    blockCircle(H.x, H.z, 280);
    const wallT = 6;
    const x0 = H.x - H.w / 2, x1 = H.x + H.w / 2;
    const z0 = H.z - H.d / 2, z1 = H.z + H.d / 2;

    // 側壁（+X 面が扉。アリーナ側を向く）
    batch.box(M.concrete, H.x, H.h / 2, z0 + wallT / 2, H.w, H.h, wallT, 0, { shadow: true });
    batch.box(M.concrete, H.x, H.h / 2, z1 - wallT / 2, H.w, H.h, wallT, 0, { shadow: true });
    batch.box(M.concrete, x0 + wallT / 2, H.h / 2, H.z, wallT, H.h, H.d, 0, { shadow: true });
    colBox(H.x, H.h / 2, z0 + wallT / 2, H.w / 2, H.h / 2, wallT / 2);
    colBox(H.x, H.h / 2, z1 - wallT / 2, H.w / 2, H.h / 2, wallT / 2);
    colBox(x0 + wallT / 2, H.h / 2, H.z, wallT / 2, H.h / 2, H.d / 2);

    // 屋根（着地可能）
    batch.box(M.concreteStained, H.x, H.h + 2, H.z, H.w, 4, H.d, 0, { shadow: true });
    colBox(H.x, H.h + 2, H.z, H.w / 2, 2, H.d / 2);
    // パラペット
    for (const s of [-1, 1]) {
      batch.box(M.concrete, H.x, H.h + 6, H.z + s * (H.d / 2 - 1.5), H.w, 4, 3);
      batch.box(M.concrete, H.x + s * (H.w / 2 - 1.5), H.h + 6, H.z, 3, 4, H.d);
    }
    // クリアストーリー（屋根上の採光帯）
    batch.box(M.metalWorn, H.x, H.h + 12, H.z, H.w * 0.7, 12, 34, 0, { shadow: true });
    for (const s of [-1, 1]) batch.box(EM.coldWindow, H.x, H.h + 13, H.z + s * 17.2, H.w * 0.68, 5.5, 0.5);
    colBox(H.x, H.h + 12, H.z, H.w * 0.35, 6, 17);

    // 扉フレーム（+X 面）
    batch.box(M.rusted, x1 - 2, H.h - 4, H.z, 8, 10, H.d, 0, { shadow: true });
    for (const s of [-1, 1]) batch.box(M.rusted, x1 - 2, (H.h - 8) / 2, H.z + s * (H.d / 2 - 5), 8, H.h - 8, 10, 0, { shadow: true });
    colBox(x1 - 2, H.h - 4, H.z, 4, 5, H.d / 2);
    // 扉本体（左右に開いて中央 62 m が開口）
    const leafW = (H.d - 20 - 62) / 2;
    for (const s of [-1, 1]) {
      const lz = H.z + s * (62 / 2 + leafW / 2);
      batch.box(M.metalWorn, x1 - 3.5, (H.h - 10) / 2, lz, 4, H.h - 12, leafW, 0, { shadow: true });
      // 扉のリブ
      for (let i = 0; i < 7; i++) {
        batch.box(M.rusted, x1 - 6.2, 6 + i * ((H.h - 20) / 6), lz, 1.6, 2.2, leafW * 0.96);
      }
      batch.box(M.hazard, x1 - 6.4, 3.2, lz, 1.4, 5, leafW * 0.96);
      colBox(x1 - 3.5, (H.h - 10) / 2, lz, 2, (H.h - 12) / 2, leafW / 2);
    }
    // 扉上の梁
    batch.box(M.rusted, x1 - 3.5, H.h - 12, H.z, 5, 6, 62);

    // 内部
    batch.box(M.concreteStained, H.x, 0.4, H.z, H.w - 14, 0.8, H.d - 14);
    // 天井の照明帯（発光）
    for (let i = 0; i < 6; i++) {
      const lz = H.z - 70 + i * 28;
      batch.box(EM.coldWindow, H.x + 20, H.h - 8, lz, H.w * 0.62, 1.0, 3.2, 0, { color: new THREE.Color(0.85, 0.95, 1) });
    }
    // 内部の門型クレーン
    for (const s of [-1, 1]) batch.box(M.frame, H.x + s * 60, H.h - 24, H.z, 6, 4, H.d - 20);
    batch.box(M.frame, H.x + 10, H.h - 30, H.z + 20, 30, 8, 10);
    // 内部の整備架台
    for (let i = 0; i < 4; i++) {
      const bx = H.x - 110 + i * 74;
      batch.box(M.frame, bx, 9, H.z - 52, 22, 18, 22);
      batch.box(M.grate, bx, 18.6, H.z - 52, 30, 1.2, 30);
      railRect(bx, 19.2, H.z - 52, 30, 30, 0, 2.2);
      colBox(bx, 9, H.z - 52, 15, 9.5, 15);
      batch.box(M.frame, bx + 20, 7, H.z + 46, 16, 14, 30);
      colBox(bx + 20, 7, H.z + 46, 8, 7, 15);
    }

    // 外壁のリブ（ピラスター）とディテール
    for (let i = 0; i <= 14; i++) {
      const px = x0 + 8 + (i / 14) * (H.w - 16);
      for (const s of [-1, 1]) {
        batch.box(M.concreteStained, px, H.h / 2, H.z + s * (H.d / 2 + 1.6), 5, H.h, 3.4, 0, { shadow: true });
      }
    }
    for (const s of [-1, 1]) {
      // 帯状の窓
      batch.box(EM.warmWindow, H.x, H.h * 0.78, H.z + s * (H.d / 2 + 0.4), H.w * 0.9, 4.5, 0.6, 0, { color: new THREE.Color(0.7, 0.62, 0.5) });
      batch.box(M.rusted, H.x, H.h * 0.42, H.z + s * (H.d / 2 + 1.0), H.w * 0.96, 2.4, 2.0);
      batch.box(M.hazard, H.x, 2.6, H.z + s * (H.d / 2 + 1.2), H.w * 0.96, 5.2, 1.2);
    }
    // 背面のダクト群
    for (let i = 0; i < 5; i++) {
      const dz = H.z - 80 + i * 40;
      batch.cyl(M.metalWorn, x0 - 8, 40, dz, 5, 78, 12, { shadow: true });
      batch.cyl(M.rusted, x0 - 8, 80, dz, 6.5, 5, 12);
    }
    // 屋上の設備
    const rr = makeRng(0x2222);
    for (let i = 0; i < 26; i++) {
      const ux = H.x + rr.range(-H.w * 0.45, H.w * 0.45);
      const uz = H.z + rr.range(-H.d * 0.42, H.d * 0.42);
      if (Math.abs(uz - H.z) < 20 && Math.abs(ux - H.x) < H.w * 0.36) continue;
      const uw = rr.range(7, 18), uh = rr.range(3.5, 9), ud = rr.range(7, 16);
      batch.box(M.metalWorn, ux, H.h + 4 + uh / 2, uz, uw, uh, ud, rr.range(-0.2, 0.2), { shadow: true });
      batch.box(M.grate, ux, H.h + 4 + uh + 0.4, uz, uw * 0.7, 0.8, ud * 0.7, 0);
      if (i % 5 === 0) batch.cyl(M.rusted, ux, H.h + 4 + uh + 5, uz, 1.6, 10, 8);
    }
    // 屋上の通路
    deck(H.x, H.h + 5.6, H.z - H.d * 0.36, H.w * 0.9, 6, 0, { mat: M.grate });
    // 屋上のマスト + 航空障害灯
    for (const s of [-1, 1]) {
      const mx = H.x + s * (H.w / 2 - 22);
      latticeTower(mx, H.z + s * (H.d / 2 - 22), 46, 8, 4, M.frame, 11, 0.5, H.h + 4);
      // (基部は屋根の上)
      beacons.add(mx, H.h + 52, H.z + s * (H.d / 2 - 22), 2.2, 0xff2a18, 4.6, 2.2, 0.11, s * 0.5, 'blink');
    }
    roofSpots.push(new THREE.Vector3(H.x - 90, H.h + 4, H.z - 60));
    roofSpots.push(new THREE.Vector3(H.x + 70, H.h + 4, H.z + 70));
    roofSpots.push(new THREE.Vector3(H.x + 100, 20, H.z));
    turretSpots.push({ pos: new THREE.Vector3(H.x + 60, H.h + 6, H.z - 90), normal: new THREE.Vector3(0.5, 0.3, -0.8).normalize() });
    turretSpots.push({ pos: new THREE.Vector3(x1 + 2, 62, H.z - 80), normal: new THREE.Vector3(1, 0.1, 0).normalize() });
  }

  // ハンガー塔の脚（屋上マストの下端を隠す）
  // =========================================================================
  // 6. ランドマーク D — 冷却塔
  // =========================================================================
  const coolingTowers = [
    { x: 600, z: 470, h: 148, base: 58 },
    { x: 780, z: 300, h: 128, base: 48 },
    { x: 470, z: 640, h: 112, base: 42 },
  ];
  const coolingSteam = [];
  {
    const shellMat = M.concreteStained;
    for (const t of coolingTowers) {
      blockCircle(t.x, t.z, t.base + 55);
      const pts = [];
      const prof = [
        [0.00, 1.00], [0.10, 0.86], [0.22, 0.74], [0.36, 0.64],
        [0.52, 0.57], [0.66, 0.545], [0.80, 0.555], [0.92, 0.585], [1.00, 0.615],
      ];
      for (const [ty, tr] of prof) pts.push(new THREE.Vector2(tr * t.base, ty * t.h));
      const g = new THREE.LatheGeometry(pts, 40);
      const mesh = new THREE.Mesh(g, shellMat);
      mesh.position.set(t.x, 0, t.z);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      mesh.material = shellMat;
      g.computeVertexNormals();
      root.add(mesh);
      // 裏面も見えるように
      mesh.material.side = THREE.DoubleSide;

      // コライダー（3 段の円柱で近似）
      colCyl(t.x, t.h * 0.12, t.z, t.base * 0.86, t.h * 0.12);
      colCyl(t.x, t.h * 0.42, t.z, t.base * 0.62, t.h * 0.18);
      colCyl(t.x, t.h * 0.82, t.z, t.base * 0.58, t.h * 0.22);

      // 基部の斜め支柱
      const nStrut = 34;
      for (let i = 0; i < nStrut; i++) {
        const a = (i / nStrut) * TAU;
        const a2 = a + TAU / nStrut * 0.85;
        batch.strut(M.concrete, t.x + Math.cos(a) * t.base * 1.02, 0, t.z + Math.sin(a) * t.base * 1.02,
          t.x + Math.cos(a2) * t.base * 0.88, t.h * 0.12, t.z + Math.sin(a2) * t.base * 0.88, 1.6, 6, { shadow: true });
      }
      // 天端のリング + 灯火
      batch.cyl(M.frame, t.x, t.h + 0.6, t.z, t.base * 0.62, 1.2, 32);
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * TAU;
        beacons.add(t.x + Math.cos(a) * t.base * 0.61, t.h + 2.4, t.z + Math.sin(a) * t.base * 0.61,
          1.5, 0xff2a18, 3.4, 2.6, 0.2, i * 0.12, 'blink');
      }
      // 汚れ帯 / 縦のリブ（巨大さを出す）
      batch.cyl(M.rusted, t.x, t.h * 0.06, t.z, t.base * 0.93, t.h * 0.03, 32);
      const rAt = (ty) => {
        const prof2 = [[0, 1], [0.1, 0.86], [0.22, 0.74], [0.36, 0.64], [0.52, 0.57],
          [0.66, 0.545], [0.8, 0.555], [0.92, 0.585], [1, 0.615]];
        for (let k = 0; k < prof2.length - 1; k++) {
          if (ty >= prof2[k][0] && ty <= prof2[k + 1][0]) {
            const f = (ty - prof2[k][0]) / (prof2[k + 1][0] - prof2[k][0]);
            return lerp(prof2[k][1], prof2[k + 1][1], f) * t.base;
          }
        }
        return prof2[prof2.length - 1][1] * t.base;
      };
      for (let i = 0; i < 24; i++) {
        const a = (i / 24) * TAU;
        for (let k = 0; k < 7; k++) {
          const ty0 = 0.12 + k * 0.125, ty1 = 0.12 + (k + 1) * 0.125;
          if (ty1 > 1) break;
          const r0 = rAt(ty0), r1 = rAt(ty1);
          batch.strut(M.concreteStained, t.x + Math.cos(a) * r0 * 1.005, ty0 * t.h, t.z + Math.sin(a) * r0 * 1.005,
            t.x + Math.cos(a) * r1 * 1.005, ty1 * t.h, t.z + Math.sin(a) * r1 * 1.005, 0.9, 4);
        }
      }
      // 水平の打ち継ぎ
      for (let k = 1; k < 8; k++) {
        const ty = 0.12 + k * 0.11;
        if (ty > 0.98) break;
        batch.cyl(M.concreteStained, t.x, ty * t.h, t.z, rAt(ty) * 1.012, 1.1, 32,
          { color: new THREE.Color(0.86, 0.86, 0.85) });
      }

      // 蒸気
      const steamMat = new THREE.SpriteMaterial({
        map: blobTex, color: 0xcfd8e0, transparent: true, opacity: 0.16,
        depthWrite: false, blending: THREE.NormalBlending, fog: true,
      });
      for (let i = 0; i < 3; i++) {
        const sp = new THREE.Sprite(steamMat);
        const sc = t.base * (1.4 + i * 0.5);
        sp.scale.set(sc, sc * 0.75, 1);
        sp.position.set(t.x, t.h + 18 + i * 30, t.z);
        sp.renderOrder = 4;
        root.add(sp);
        coolingSteam.push({ sp, base: t.h + 18 + i * 30, amp: 12 + i * 6, phase: i * 1.7 + t.x * 0.01, sc });
      }
      roofSpots.push(new THREE.Vector3(t.x, t.h + 1.6, t.z + t.base * 0.4));
    }
    turretSpots.push({
      pos: new THREE.Vector3(coolingTowers[0].x - coolingTowers[0].base * 0.62, coolingTowers[0].h + 3, coolingTowers[0].z),
      normal: new THREE.Vector3(-1, 0.25, 0).normalize(),
    });
  }

  // =========================================================================
  // 7. ランドマーク E — アリーナを横断する吊りパイプライン橋（y=122）
  // =========================================================================
  const BRIDGE = { z: -150, y: 122, halfSpan: 760 };
  {
    const B = BRIDGE;
    const pylonX = [-700, -300, 300, 700];
    const deckW = 30;

    // トラス桁
    trussBeam(M.rusted, -B.halfSpan, B.y - 9, B.z, B.halfSpan, B.z, deckW, 9, 20);
    // 走行デッキ
    batch.box(M.grate, 0, B.y, B.z, B.halfSpan * 2, 1.4, deckW, 0, { shadow: true });
    railRect(0, B.y + 0.7, B.z, B.halfSpan * 2, deckW, 0, 2.6);
    // コライダーは 10 分割
    for (let i = 0; i < 6; i++) {
      const cx = -B.halfSpan + (i + 0.5) * (B.halfSpan * 2 / 6);
      colBox(cx, B.y - 4.5, B.z, B.halfSpan / 6, 6, deckW / 2);
    }
    // 大口径パイプ 4 本
    const pipeCols = [new THREE.Color(0.82, 0.84, 0.86), new THREE.Color(0.68, 0.55, 0.44),
      new THREE.Color(0.86, 0.86, 0.84), new THREE.Color(0.6, 0.62, 0.66)];
    for (let i = 0; i < 4; i++) {
      const off = -10.5 + i * 7;
      batch.strut(M.metalWorn, -B.halfSpan, B.y + 4.5, B.z + off, B.halfSpan, B.y + 4.5, B.z + off, 3.1, 12, { color: pipeCols[i], shadow: true });
      // 保温バンド
      for (let k = 0; k < 26; k++) {
        const px = -B.halfSpan + (k / 25) * B.halfSpan * 2;
        batch.cyl(M.rusted, px, B.y + 4.5, B.z + off, 3.5, 1.4, 12, { ry: 0 });
      }
    }
    // 支柱（A 型パイロン）
    for (const px of pylonX) {
      const ph = B.y + 62;
      // 基礎
      batch.box(M.concreteStained, px, 1.6, B.z, 76, 3.2, 62, 0, { shadow: true });
      batch.box(M.concrete, px, 6, B.z, 56, 10, 44, 0, { shadow: true });
      colBox(px, 6, B.z, 28, 6, 22);
      for (const s of [-1, 1]) {
        // 台形の脚（3 段でテーパーさせる）
        for (let k = 0; k < 4; k++) {
          const t0 = k / 4, t1 = (k + 1) / 4;
          const w0 = lerp(17, 5, t0), w1 = lerp(17, 5, t1);
          const o0 = lerp(21, 0, t0), o1 = lerp(21, 0, t1);
          const y0 = 10 + t0 * (ph - 14), y1 = 10 + t1 * (ph - 14);
          batch.beam(M.concrete, px + s * o0, y0, B.z, px + s * o1, y1, B.z, w0, 20, { shadow: true });
        }
        colBox(px + s * 12, B.y / 2, B.z, 11, B.y / 2, 11);
        // 汚れ帯
        batch.box(M.concreteStained, px + s * 16, 26, B.z, 15, 3, 22, 0);
      }
      // 横梁
      for (const yy of [46, 88]) {
        const o = lerp(21, 0, (yy - 10) / (ph - 14));
        batch.box(M.concrete, px, yy, B.z, o * 2 + 12, 8, 18, 0, { shadow: true });
      }
      batch.box(M.concrete, px, ph - 4, B.z, 16, 14, 22, 0, { shadow: true });
      batch.box(M.rusted, px, ph + 3, B.z, 10, 3, 14, 0);
      // 支承部
      batch.box(M.concrete, px, B.y - 12, B.z, 52, 9, 38, 0, { shadow: true });
      batch.box(M.rusted, px, B.y - 6, B.z, 54, 3, 40, 0);
      colBox(px, B.y - 12, B.z, 26, 5, 19);
      railRect(px, B.y - 7, B.z, 52, 38, 0, 2.4);
      beacons.add(px, ph + 4, B.z, 2.4, 0xff2a18, 5.2, 2.0, 0.12, px * 0.002, 'double');
      // ケーブルステイ
      for (let i = 1; i <= 7; i++) {
        const d = i * 42;
        for (const s of [-1, 1]) {
          batch.strut(M.frame, px, ph - 4, B.z, clamp(px + s * d, -B.halfSpan, B.halfSpan), B.y + 6, B.z - deckW / 2 + 2, 0.42, 5);
          batch.strut(M.frame, px, ph - 4, B.z, clamp(px + s * d, -B.halfSpan, B.halfSpan), B.y + 6, B.z + deckW / 2 - 2, 0.42, 5);
        }
      }
      roofSpots.push(new THREE.Vector3(px, B.y + 2, B.z));
    }
    // デッキ端の走行灯
    for (let i = 0; i < 40; i++) {
      const lx = -B.halfSpan + (i / 39) * B.halfSpan * 2;
      for (const s of [-1, 1]) batch.box(EM.amber, lx, B.y + 3.2, B.z + s * (deckW / 2 - 0.6), 1.0, 0.7, 0.6);
    }
    // ときどき点滅する赤灯
    for (let i = 0; i < 8; i++) {
      beacons.add(-B.halfSpan + (i / 7) * B.halfSpan * 2, B.y + 7, B.z, 1.7, 0xff5a20, 3.4, 1.4, 0.18, i * 0.17, 'blink');
    }
    turretSpots.push({ pos: new THREE.Vector3(-120, B.y + 3, B.z + 16), normal: new THREE.Vector3(0, 0.3, 0.95).normalize() });
  }

  // 低層のコンベア橋（x=210, y=66）— 立体交差を作る
  {
    const cx = 210, y = 66, z0 = -520, z1 = 560;
    trussBeam(M.rusted, cx, y - 7, z0, cx, z1, 18, 7, 22);
    // 密閉コンベアハウス（一本の長い箱にせず、セグメント + リブで分節する）
    const segN = 30;
    for (let i = 0; i < segN; i++) {
      const zz = z0 + (i + 0.5) * ((z1 - z0) / segN);
      const segL = (z1 - z0) / segN;
      const v = 0.86 + ((i * 7919) % 23) / 100;
      batch.box(M.metalWorn, cx, y + 3, zz, 14, 7, segL * 0.985, 0, { shadow: true, color: new THREE.Color(v, v * 0.99, v * 0.96) });
      // リブ
      batch.box(M.rusted, cx, y + 3, zz - segL * 0.5, 15.4, 7.6, 1.0, 0, { color: new THREE.Color(0.72, 0.6, 0.5) });
      // 上部の点検通路
      if (i % 2 === 0) batch.box(M.grate, cx, y + 6.9, zz, 5, 0.5, segL * 0.9, 0);
    }
    // 屋根の稜線 + 側面のダクト
    batch.box(M.rusted, cx, y + 7.2, (z0 + z1) / 2, 3.4, 1.2, z1 - z0, 0);
    for (const s of [-1, 1]) {
      batch.strut(M.metalWorn, cx + s * 8.2, y + 0.4, z0, cx + s * 8.2, y + 0.4, z1, 1.4, 8,
        { color: new THREE.Color(0.78, 0.74, 0.7) });
    }
    for (let i = 0; i < 8; i++) {
      const zz = z0 + (i + 0.5) * ((z1 - z0) / 8);
      colBox(cx, y - 1, zz, 9, 9, (z1 - z0) / 16);
    }
    for (const pz of [-460, -300, 320, 480]) {
      latticeTower(cx, pz, y - 8, 22, 14, M.rusted, 13, 1.0);
      colBox(cx, (y - 8) / 2, pz, 11, (y - 8) / 2, 11);
      batch.box(M.rusted, cx, y - 9, pz, 30, 4, 30, 0, { shadow: true });
    }
    for (let i = 0; i < 24; i++) {
      const zz = z0 + (i / 23) * (z1 - z0);
      batch.box(EM.warmWindow, cx + 7.2, y + 3, zz, 0.5, 1.0, 6, 0, { color: new THREE.Color(0.9, 0.72, 0.4) });
    }
    // 幅 14 m のギャラリー屋根は交戦地点として狭く、カメラが構造体に埋まる。
    // 代わりに支持塔の 30x30 プラットフォームを着地点にする。
    roofSpots.push(new THREE.Vector3(cx, y - 6.5, 320));
  }

  // =========================================================================
  // 8. 管制塔 + 回転レーダー
  // =========================================================================
  const radar = new THREE.Group();
  const CONTROL = { x: 330, z: 330 };
  {
    const c = CONTROL;
    blockCircle(c.x, c.z, 80);
    batch.cyl(M.concrete, c.x, 1.5, c.z, 22, 3, 16, { shadow: true });
    batch.cyl(M.concrete, c.x, 44, c.z, 10, 88, 16, { shadow: true });
    colCyl(c.x, 44, c.z, 12, 44);
    for (let i = 0; i < 5; i++) batch.cyl(M.concreteStained, c.x, 12 + i * 17, c.z, 11.2, 1.6, 16);
    // 管制キャブ
    batch.cyl(M.metalWorn, c.x, 92, c.z, 19, 8, 12, { shadow: true });
    batch.cyl(EM.coldWindow, c.x, 97.4, c.z, 19.6, 4.4, 12, { color: new THREE.Color(0.55, 0.78, 1.0) });
    batch.cyl(M.armorDark, c.x, 101.5, c.z, 20.5, 3.2, 12, { shadow: true });
    colCyl(c.x, 96, c.z, 21, 9);
    deck(c.x, 88, c.z, 44, 44, 0, { mat: M.grate });
    colBox(c.x, 87, c.z, 22, 1.5, 22);
    beacons.add(c.x, 116, c.z, 2.2, 0xff2a18, 4.6, 1.9, 0.13, 0.2, 'blink');
    batch.strut(M.frame, c.x, 103, c.z, c.x, 115, c.z, 0.6, 6);
    // 回転レーダー
    const dishArm = new THREE.Mesh(BOX(), M.frame);
    dishArm.scale.set(2, 6, 2); dishArm.position.set(0, 3, 0);
    const dish = new THREE.Mesh(new THREE.SphereGeometry(0.5, 20, 10, 0, TAU, 0, Math.PI * 0.42), M.metalBare);
    dish.scale.set(26, 16, 26);
    dish.position.set(0, 7, 0);
    dish.rotation.x = Math.PI * 0.72;
    const feed = new THREE.Mesh(CYL(6), M.frame);
    feed.scale.set(1.2, 12, 1.2);
    feed.position.set(0, 12, 5.5);
    feed.rotation.x = -0.6;
    radar.add(dishArm, dish, feed);
    radar.position.set(c.x, 103, c.z);
    root.add(radar);
    roofSpots.push(new THREE.Vector3(c.x, 88, c.z));
    turretSpots.push({ pos: new THREE.Vector3(c.x - 21, 78, c.z), normal: new THREE.Vector3(-0.9, 0.25, -0.35).normalize() });
  }

  // =========================================================================
  // 9. 排熱塔（縞模様の煙突）
  // =========================================================================
  {
    // 細い煙突は「二番手の塊」ではなくあくまで三番手のアクセントなので、
    // ランドマークの塔（316 m）を大きく下回る高さに抑える。
    const stacks = [
      { x: 200, z: -560, r: 9, h: 128 },
      { x: 268, z: -620, r: 7, h: 104 },
      { x: -140, z: 700, r: 8.5, h: 116 },
      { x: -240, z: 760, r: 6.5, h: 92 },
      { x: 820, z: -120, r: 8, h: 122 },
    ];
    for (let i = 0; i < stacks.length; i++) {
      const s = stacks[i];
      blockCircle(s.x, s.z, s.r + 40);
      batch.cyl(M.concrete, s.x, 4, s.z, s.r * 2.1, 8, 16, { shadow: true });
      batch.cyl(M.concreteStained, s.x, s.h / 2 + 8, s.z, s.r, s.h, 18, { shadow: true });
      colCyl(s.x, s.h / 2 + 8, s.z, s.r + 1, s.h / 2 + 8);
      // 紅白帯
      const bands = 5;
      for (let k = 0; k < bands; k++) {
        const y = 8 + s.h * (0.55 + (k / bands) * 0.42);
        batch.cyl(k % 2 ? M.armorGrey : M.rusted, s.x, y, s.z, s.r * 1.03, s.h * 0.05, 18,
          { color: k % 2 ? new THREE.Color(1.1, 1.1, 1.1) : new THREE.Color(1.3, 0.42, 0.3) });
      }
      batch.cyl(M.rusted, s.x, s.h + 9, s.z, s.r * 1.15, 3.5, 18);
      // 螺旋階段（外周）
      for (let k = 0; k < 26; k++) {
        const t = k / 26;
        const a = t * TAU * 3.2;
        batch.box(M.frame, s.x + Math.cos(a) * (s.r + 2.4), 10 + t * s.h * 0.94, s.z + Math.sin(a) * (s.r + 2.4), 5, 0.5, 2.2, -a);
      }
      beacons.add(s.x, s.h + 12, s.z, 2.3, 0xff2a18, 4.8, 2.1, 0.12, i * 0.27, 'blink');
      beacons.add(s.x, s.h * 0.6, s.z + s.r + 1, 1.6, 0xff2a18, 3.2, 2.1, 0.12, i * 0.27 + 0.5, 'blink');
    }
  }

  // =========================================================================
  // 10. 建物リング（工業タイポロジーの混成）
  // =========================================================================
  const buildings = [];
  {
    const isBlocked = (x, z, r) => {
      for (const b of blockers) {
        const d = Math.hypot(x - b.x, z - b.z);
        if (d < b.r + r) return true;
      }
      if (Math.abs(z - BRIDGE.z) < 46 + r) return true;
      if (Math.abs(x - 210) < 40 + r) return true;
      const ang = Math.atan2(z, x);
      const dist = Math.hypot(x, z);
      for (const ra of [-Math.PI / 2, Math.PI / 2, 0, Math.PI, Math.PI * 0.28, Math.PI * 1.24]) {
        const dA = Math.abs(((ang - ra + Math.PI * 3) % TAU) - Math.PI);
        if (dA * dist < 46 + r) return true;
      }
      return false;
    };
    const placed = [];
    let attempts = 0;
    while (buildings.length < 76 && attempts < 9000) {
      attempts++;
      const a = rng() * TAU;
      const dist = 300 + Math.pow(rng(), 0.58) * 760;
      const x = Math.cos(a) * dist, z = Math.sin(a) * dist;
      const t = (dist - 300) / 760;
      const roll = rng();
      let type;
      if (roll < 0.30) type = 'warehouse';
      else if (roll < 0.46) type = 'plant';
      else if (roll < 0.60) type = 'silos';
      else if (roll < 0.80) type = 'block';
      else type = 'tower';
      let w, d, h;
      if (type === 'warehouse') { w = rng.range(70, 190); d = rng.range(46, 120); h = rng.range(20, 38); }
      else if (type === 'plant') { w = rng.range(46, 96); d = rng.range(40, 84); h = rng.range(34, 76); }
      else if (type === 'silos') { w = rng.range(48, 104); d = rng.range(34, 62); h = rng.range(34, 68); }
      else if (type === 'block') { w = rng.range(38, 86); d = rng.range(36, 78); h = rng.range(30, 58) + t * rng.range(0, 44); }
      else { w = rng.range(32, 62); d = rng.range(30, 58); h = rng.range(50, 88) + t * rng.range(0, 46); }
      const rad = Math.max(w, d) * 0.62;
      if (isBlocked(x, z, rad)) continue;
      let ok = true;
      for (const p of placed) if (Math.hypot(x - p.x, z - p.z) < rad + p.r + 20) { ok = false; break; }
      if (!ok) continue;
      placed.push({ x, z, r: rad });
      buildings.push({ x, z, w, d, h, ry: rng.range(-Math.PI, Math.PI) * (rng() < 0.6 ? 0.06 : 1), type, dist });
    }

    // --- 明示的なキャニオン（高い棟を平行に 2 列並べて峡谷を作る） ---
    const canyonDefs = [
      { a: 0.60, r0: 330, r1: 760, gap: 58 },
      { a: 2.42, r0: 320, r1: 700, gap: 66 },
      { a: 4.02, r0: 330, r1: 720, gap: 54 },
      { a: 5.42, r0: 330, r1: 640, gap: 70 },
    ];
    for (const c of canyonDefs) {
      const ux = Math.cos(c.a), uz = Math.sin(c.a);
      const px = -Math.sin(c.a), pz = Math.cos(c.a);
      let t = c.r0;
      while (t < c.r1) {
        const w = rng.range(44, 78);
        const d = rng.range(34, 58);
        for (const s of [-1, 1]) {
          const off = c.gap / 2 + d / 2;
          const bx = ux * t + px * s * off, bz = uz * t + pz * s * off;
          const rad = Math.max(w, d) * 0.6;
          if (isBlocked(bx, bz, rad * 0.5)) continue;
          let ok = true;
          for (const p of placed) if (Math.hypot(bx - p.x, bz - p.z) < rad + p.r) { ok = false; break; }
          if (!ok) continue;
          placed.push({ x: bx, z: bz, r: rad });
          buildings.push({
            x: bx, z: bz, w, d, h: rng.range(52, 118), ry: -c.a,
            type: rng() < 0.55 ? 'tower' : 'block', dist: t,
          });
        }
        t += w + rng.range(10, 26);
      }
    }

    // --- アリーナ縁の高層スラブ（囲まれている感を出す） ---
    for (let i = 0; i < 26; i++) {
      const a = (i / 26) * TAU + rng.range(-0.08, 0.08);
      const dist = rng.range(300, 440);
      const x = Math.cos(a) * dist, z = Math.sin(a) * dist;
      const w = rng.range(40, 84), d = rng.range(36, 66);
      const rad = Math.max(w, d) * 0.6;
      if (isBlocked(x, z, rad * 0.6)) continue;
      let ok = true;
      for (const p of placed) if (Math.hypot(x - p.x, z - p.z) < rad + p.r * 0.8) { ok = false; break; }
      if (!ok) continue;
      placed.push({ x, z, r: rad });
      buildings.push({
        x, z, w, d, h: rng.range(55, 128), ry: -a + rng.range(-0.25, 0.25),
        type: rng() < 0.65 ? 'tower' : 'plant', dist,
      });
    }

    for (let i = 0; i < buildings.length; i++) {
      const b = buildings[i];
      const cos = Math.cos(b.ry), sin = Math.sin(b.ry);
      const T = (lx, lz) => [b.x + lx * cos + lz * sin, b.z - lx * sin + lz * cos];
      const v = rng.range(0.55, 1.06);
      let col;
      const tintRoll = rng();
      // 彩度を落として鋼/コンクリートの無彩色パレットに寄せる（れんが色は
      // 0x6b6360、オークルも同系統へ）。ティールだけは彩度が低いので残す。
      if (tintRoll < 0.10) col = new THREE.Color(v * 1.02, v * 0.95, v * 0.90);      // 褪せた赤錆（弱め）
      else if (tintRoll < 0.18) col = new THREE.Color(v * 0.66, v * 0.88, v * 0.92); // 褪せたティール
      else if (tintRoll < 0.25) col = new THREE.Color(v * 1.00, v * 0.97, v * 0.86); // 褪せたオーカー（弱め）
      else {
        const warm = rng.range(-0.07, 0.10);
        col = new THREE.Color(v * (1 + warm), v * (1 + warm * 0.35), v * (1 - warm * 0.55));
      }
      const rusty = rng() < 0.26;
      const mat = rusty ? M.rusted : (rng() < 0.42 ? M.concreteStained : M.concrete);

      // --- 基礎エプロン（接地感を出す） ---
      batch.box(M.concreteStained, b.x, 0.5, b.z, b.w + rng.range(6, 20), 1.0, b.d + rng.range(6, 18), b.ry,
        { color: col.clone().multiplyScalar(0.50) });
      // --- 主塊 ---
      const plinth = rng.range(3, 7);
      batch.box(M.concrete, b.x, plinth / 2, b.z, b.w + 5, plinth, b.d + 5, b.ry, { shadow: true, color: col.clone().multiplyScalar(0.72) });
      batch.box(mat, b.x, b.h / 2, b.z, b.w, b.h, b.d, b.ry, { shadow: true, color: col });
      const colH = b.h + (b.type === 'warehouse' ? 9 : b.type === 'silos' ? 30 : 4);
      colBox(b.x, colH / 2, b.z, b.w / 2 + 2, colH / 2, b.d / 2 + 2, b.ry);
      batch.box(M.concreteStained, b.x, b.h + 1.7, b.z, b.w + 3, 3.4, b.d + 3, b.ry, { shadow: true, color: col.clone().multiplyScalar(0.8) });

      // --- 縦リブ / 桁 ---
      const ribs = Math.max(3, Math.round(b.w / 15));
      for (let k = 0; k <= ribs; k++) {
        const lx = -b.w / 2 + (k / ribs) * b.w;
        for (const s of [-1, 1]) {
          const [px, pz] = T(lx, s * (b.d / 2 + 1.2));
          batch.box(mat, px, b.h / 2, pz, 3.6, b.h, 2.6, b.ry, { color: col.clone().multiplyScalar(1.08) });
        }
      }
      const ribsD = Math.max(3, Math.round(b.d / 15));
      for (let k = 0; k <= ribsD; k++) {
        const lz = -b.d / 2 + (k / ribsD) * b.d;
        for (const s of [-1, 1]) {
          const [px, pz] = T(s * (b.w / 2 + 1.2), lz);
          batch.box(mat, px, b.h / 2, pz, 2.6, b.h, 3.6, b.ry, { color: col.clone().multiplyScalar(1.08) });
        }
      }
      // 水平の見切り
      for (const yy of [b.h * 0.34, b.h * 0.68]) {
        if (rng() < 0.45) continue;
        batch.box(M.rusted, b.x, yy, b.z, b.w + 3.4, 1.8, b.d + 3.4, b.ry, { color: col.clone().multiplyScalar(0.7) });
      }

      // --- タイプ別ディテール ---
      if (b.type === 'warehouse') {
        // ノコギリ屋根
        const bays = Math.max(3, Math.round(b.w / 22));
        for (let k = 0; k < bays; k++) {
          const lx = -b.w / 2 + (k + 0.5) * (b.w / bays);
          const [px, pz] = T(lx, 0);
          batch.boxE(M.metalWorn, px, b.h + 6.5, pz, b.w / bays * 0.9, 1.2, b.d * 0.99, 0, b.ry, 0.30, { shadow: true, color: col.clone().multiplyScalar(0.42) });
          const [qx, qz] = T(lx + b.w / bays * 0.3, 0);
          const glazed = rng() < 0.3;
          batch.box(glazed ? EM.coldWindow : M.glass, qx, b.h + 8.4, qz, b.w / bays * 0.30, 3.4, b.d * 0.96, b.ry,
            { color: glazed ? new THREE.Color(0.30, 0.36, 0.44) : new THREE.Color(0.45, 0.5, 0.55) });
        }
        // 大型シャッター扉
        for (let k = 0; k < 3; k++) {
          const lx = -b.w * 0.3 + k * b.w * 0.3;
          const [px, pz] = T(lx, b.d / 2 + 1.6);
          batch.box(M.rusted, px, plinth + b.h * 0.28, pz, b.w * 0.16, b.h * 0.52, 1.4, b.ry, { color: new THREE.Color(0.6, 0.55, 0.5) });
          batch.box(M.hazard, px, plinth + b.h * 0.54 + 1, pz, b.w * 0.17, 1.4, 1.6, b.ry);
        }
        // 積み下ろしランプ
        const [rx0, rz0] = T(0, b.d / 2 + 9);
        batch.box(M.concreteStained, rx0, 1.8, rz0, b.w * 0.8, 3.6, 16, b.ry, { color: col });
      } else if (b.type === 'plant') {
        // 屋上の露出プラント（ラチス＋タンク＋煙突）
        latticeTower(b.x, b.z, rng.range(26, 56), Math.min(b.w, b.d) * 0.62, Math.min(b.w, b.d) * 0.36, M.rusted, 13, 0.85, b.h + 3.4);
        for (let k = 0; k < 3; k++) {
          const [px, pz] = T(rng.range(-b.w * 0.3, b.w * 0.3), rng.range(-b.d * 0.3, b.d * 0.3));
          const th = rng.range(14, 34), tr = rng.range(5, 11);
          batch.cyl(M.metalWorn, px, b.h + th / 2 + 3, pz, tr, th, 14, { shadow: true, color: col });
          batch.cyl(M.rusted, px, b.h + th + 4, pz, tr * 1.06, 2, 14);
        }
        const [sx, sz] = T(b.w * 0.34, -b.d * 0.3);
        const sh = rng.range(40, 82);
        batch.cyl(M.concreteStained, sx, b.h + sh / 2, sz, 4.5, sh, 12, { shadow: true, color: col });
        colCyl(sx, b.h + sh / 2, sz, 5.5, sh / 2);
        beacons.add(sx, b.h + sh + 3, sz, 1.7, 0xff2a18, 4.0, 2.2, 0.11, i * 0.2, 'blink');
        // 側面の配管
        for (let k = 0; k < 4; k++) {
          const lz = -b.d / 2 + (k + 0.6) * (b.d / 5);
          const [ax, az] = T(b.w / 2 + 2.6, lz);
          batch.strut(M.metalWorn, ax, 6, az, ax, b.h + 6, az, 1.3, 8, { color: new THREE.Color(0.82, 0.8, 0.76) });
        }
      } else if (b.type === 'silos') {
        const n = 3 + (rng() * 4 | 0);
        const sr = Math.min(b.d * 0.42, b.w / (n * 2.1));
        for (let k = 0; k < n; k++) {
          const lx = -b.w / 2 + (k + 0.5) * (b.w / n);
          const [px, pz] = T(lx, 0);
          const sh = b.h + rng.range(6, 26);
          batch.cyl(M.concreteStained, px, sh / 2, pz, sr, sh, 18, { shadow: true, color: col });
          batch.cone(M.metalWorn, px, sh + sr * 0.4, pz, sr * 1.04, sr * 0.85, 18, { color: col });
          if (k === 0) beacons.add(px, sh + sr * 0.9 + 2, pz, 1.5, 0xffa020, 3.0, 1.7, 0.16, i * 0.24, 'blink');
        }
        // 頂部のコンベアハウス
        const [hx, hz] = T(0, 0);
        batch.box(M.rusted, hx, b.h + 26, hz, b.w * 1.02, 8, sr * 1.5, b.ry, { shadow: true, color: col });
        // 斜めコンベア
        const [ex, ez] = T(-b.w / 2 - 34, 0);
        batch.beam(M.rusted, ex, 4, ez, hx - b.w / 2 * cos, b.h + 24, hz + b.w / 2 * sin, 7, 7, { shadow: true });
      } else if (b.type === 'tower' || b.type === 'block') {
        // 段付きのマッス
        if (rng() < 0.5) {
          batch.box(mat, b.x, b.h + b.h * 0.10, b.z, b.w * 0.62, b.h * 0.20, b.d * 0.62, b.ry, { shadow: true, color: col });
          colBox(b.x, b.h + b.h * 0.10, b.z, b.w * 0.32, b.h * 0.10, b.d * 0.32, b.ry);
        }
        // ファサード（テクスチャで実寸に合わせる）: 窓グリッド 2 種 +
        // リボン窓 + プレキャストパネルの 4 語彙からランダムに選ぶ。
        // 隣接する棟が同じパターンを見せる確率を下げる。
        const vRoll = rng();
        const variant = vRoll < 0.30 ? 0 : vRoll < 0.55 ? 1 : vRoll < 0.79 ? 2 : 3;
        const fy0 = plinth + 2, fy1 = b.h - 2;
        const fh = fy1 - fy0;
        const fmW = facadeMat(b.w * 0.92, fh, variant);
        const fmD = facadeMat(b.d * 0.92, fh, variant);
        for (const s of [-1, 1]) {
          const [px, pz] = T(0, s * (b.d / 2 + 0.35));
          batch.box(fmW, px, (fy0 + fy1) / 2, pz, b.w * 0.92, fh, 0.5, b.ry);
          const [qx, qz] = T(s * (b.w / 2 + 0.35), 0);
          batch.box(fmD, qx, (fy0 + fy1) / 2, qz, 0.5, fh, b.d * 0.92, b.ry);
        }
        // 設備階の帯（テクスチャの繰り返しを断ち切る）
        const nMech = 1 + (rng() * 2 | 0);
        for (let k = 0; k < nMech; k++) {
          const my = lerp(fy0 + fh * 0.18, fy1 - fh * 0.12, rng());
          const mh = rng.range(5, 10);
          batch.box(mat, b.x, my, b.z, b.w + 2.6, mh, b.d + 2.6, b.ry, { shadow: true, color: col.clone().multiplyScalar(0.9) });
          batch.box(M.rusted, b.x, my + mh / 2 + 0.5, b.z, b.w + 4, 1.2, b.d + 4, b.ry, { color: col.clone().multiplyScalar(0.6) });
          // ルーバー
          const nl = Math.max(3, Math.round(b.w / 9));
          for (let q = 0; q < nl; q++) {
            const lx = -b.w / 2 + (q + 0.5) * (b.w / nl);
            for (const s of [-1, 1]) {
              const [px, pz] = T(lx, s * (b.d / 2 + 1.5));
              batch.box(M.grate, px, my, pz, b.w / nl * 0.6, mh * 0.6, 0.6, b.ry, { color: new THREE.Color(0.4, 0.42, 0.44) });
            }
          }
        }
        // 角のコア（垂直の分節）
        for (const sx of [-1, 1]) {
          for (const sz of [-1, 1]) {
            const [px, pz] = T(sx * (b.w / 2 - 2), sz * (b.d / 2 - 2));
            batch.box(mat, px, (plinth + b.h) / 2, pz, 8, b.h - plinth, 8, b.ry, { shadow: true, color: col.clone().multiplyScalar(0.94) });
          }
        }
      }
      if (b.type === 'warehouse' || b.type === 'plant') {
        // 上部だけの帯状の窓
        const fh = Math.min(9, b.h * 0.24);
        const fy = b.h - fh * 0.7 - 3;
        const fmW = facadeMat(b.w * 0.9, fh, rng() < 0.5 ? 0 : 1);
        for (const s of [-1, 1]) {
          const [px, pz] = T(0, s * (b.d / 2 + 0.35));
          batch.box(fmW, px, fy, pz, b.w * 0.9, fh, 0.5, b.ry);
        }
        // 波板サイディング
        for (const s of [-1, 1]) {
          const [qx, qz] = T(s * (b.w / 2 + 0.28), 0);
          batch.box(sidingMat, qx, plinth + (b.h - plinth) / 2, qz, 0.4, b.h - plinth - 4, b.d * 0.94, b.ry, { color: col });
        }
      }

      // =====================================================================
      // [AP2] シルエットとファサードの変化
      //   ・同じ寸法の灰色スラブが並ぶのを避ける（セットバック / 片流れ /
      //     露出フレーム / 屋上ペントハウス）
      //   ・窓の等間隔リズムを、無窓のコア・ルーバー帯・板張りで壊す
      // =====================================================================
      const topBase = b.type === 'warehouse' ? b.h + 8 : b.h + 3.4;
      let roofY = topBase;
      // 屋上に実際に立てる床面の寸法（セットバックで縮んだ場合はそれに追従させる）。
      // これを b.w/b.d の代わりに使わないと、狭くなった最上段の外側の空中に
      // 設備が浮いて見える（確認済みの浮遊バグの主因）。
      let roofW = b.w, roofD = b.d;
      {
        const sil = rng();
        if ((b.type === 'tower' || b.type === 'block') && sil < 0.34) {
          // --- 多段セットバック（塔がテーパーする）。合計の積み増しは
          //     b.h の 45% までに抑え、単体の建物がランドマークの塔（316 m）を
          //     追い越さないようにする。 ---
          let cw = b.w, cd = b.d, cy = b.h;
          const tiers = 2 + (rng() * 2 | 0);
          for (let t = 0; t < tiers; t++) {
            const th = b.h * rng.range(0.07, 0.13);
            cw *= rng.range(0.62, 0.82); cd *= rng.range(0.62, 0.82);
            batch.box(mat, b.x, cy + th / 2, b.z, cw, th, cd, b.ry, { shadow: true, color: col });
            batch.box(M.concreteStained, b.x, cy + th + 1.1, b.z, cw + 2.4, 2.2, cd + 2.4, b.ry,
              { color: col.clone().multiplyScalar(0.8) });
            // セットバックのテラスに設備
            for (let u = 0; u < 2; u++) {
              const [ux, uz] = T(rng.range(-cw * 0.6, cw * 0.6), rng.range(-cd * 0.6, cd * 0.6));
              batch.box(M.metalWorn, ux, cy + 2.2, uz, rng.range(4, 9), 4.4, rng.range(4, 9), b.ry, { color: col });
            }
            cy += th;
          }
          colBox(b.x, (b.h + cy) / 2, b.z, cw / 2, (cy - b.h) / 2, cd / 2, b.ry);
          roofY = cy + 2.2;
          roofW = cw; roofD = cd;
        } else if (b.type !== 'silos' && sil < 0.52) {
          // --- 片流れ / 切妻の屋根（工場棟のシルエット） ---
          const rise = Math.min(b.w, b.d) * rng.range(0.16, 0.30);
          if (rng() < 0.55) {
            // 切妻
            for (const s of [-1, 1]) {
              batch.boxE(M.metalWorn, b.x + Math.cos(b.ry) * s * b.w * 0.25,
                b.h + 3.4 + rise * 0.5, b.z - Math.sin(b.ry) * s * b.w * 0.25,
                b.w * 0.54, 1.4, b.d * 1.01, 0, b.ry, -s * Math.atan2(rise, b.w * 0.5),
                { shadow: true, color: col.clone().multiplyScalar(1.06) });
            }
            // 妻壁
            for (const s of [-1, 1]) {
              const [gx, gz] = T(0, s * (b.d / 2));
              batch.box(mat, gx, b.h + 3.4 + rise * 0.3, gz, b.w * 0.99, rise * 0.6, 1.2, b.ry, { color: col });
            }
            // 棟のベンチレータ
            for (let k = 0; k < Math.max(2, (b.d / 22) | 0); k++) {
              const [vx, vz] = T(0, -b.d / 2 + (k + 0.5) * (b.d / Math.max(2, (b.d / 22) | 0)));
              batch.box(M.rusted, vx, b.h + 4.4 + rise, vz, 5.5, 2.6, 8, b.ry, { color: col });
              batch.box(M.grate, vx, b.h + 6.0 + rise, vz, 6.2, 0.5, 8.6, b.ry);
            }
            roofY = b.h + 3.4 + rise;
          } else {
            // 片流れ
            batch.boxE(M.metalWorn, b.x, b.h + 3.4 + rise * 0.5, b.z,
              b.w * 1.02, 1.4, b.d * 1.02, 0, b.ry, Math.atan2(rise, b.w),
              { shadow: true, color: col.clone().multiplyScalar(1.06) });
            const [hx2, hz2] = T(-b.w / 2, 0);
            batch.box(mat, hx2, b.h + 3.4 + rise * 0.5, hz2, 1.6, rise, b.d, b.ry, { color: col });
            roofY = b.h + 3.4 + rise * 0.7;
          }
        }

        // --- 露出した構造フレーム（外骨格） ---
        if (rng() < 0.30) {
          const bays = Math.max(2, Math.round(b.h / 16));
          for (const sx of [-1, 1]) {
            for (const sz of [-1, 1]) {
              const [cxx, czz] = T(sx * (b.w / 2 + 1.6), sz * (b.d / 2 + 1.6));
              batch.box(M.rusted, cxx, b.h / 2, czz, 3.2, b.h + 5, 3.2, b.ry,
                { shadow: true, color: col.clone().multiplyScalar(0.9) });
            }
          }
          for (let k = 1; k < bays; k++) {
            const yy = (k / bays) * b.h;
            for (const s of [-1, 1]) {
              const [ax, az] = T(-b.w / 2 - 1.6, s * (b.d / 2 + 1.6));
              const [bx2, bz2] = T(b.w / 2 + 1.6, s * (b.d / 2 + 1.6));
              batch.beam(M.rusted, ax, yy, az, bx2, yy, bz2, 1.5, 1.5, { color: col.clone().multiplyScalar(0.9) });
            }
          }
        }

        // --- 窓リズムの破壊：無窓のコア / ルーバー帯 / 板張り ---
        if (b.type === 'tower' || b.type === 'block') {
          // 設備コア（無窓の縦帯）
          const coreW = b.w * rng.range(0.14, 0.26);
          const coreOff = rng.range(-0.28, 0.28) * b.w;
          for (const s of [-1, 1]) {
            const [px, pz] = T(coreOff, s * (b.d / 2 + 0.7));
            batch.box(mat, px, b.h * 0.52, pz, coreW, b.h * 0.9, 0.9, b.ry,
              { color: col.clone().multiplyScalar(0.94) });
            // コアの通気ルーバー
            for (let k = 0; k < 5; k++) {
              batch.box(M.grate, px, b.h * (0.18 + k * 0.16), pz, coreW * 0.72, 3.2, 1.2, b.ry);
            }
          }
          // 水平のスパンドレル / ルーバー帯（2〜3 段）
          const nb = 1 + (rng() * 3 | 0);
          for (let k = 0; k < nb; k++) {
            const yy = b.h * rng.range(0.18, 0.86);
            batch.box(M.rusted, b.x, yy, b.z, b.w + 2.2, rng.range(2.4, 5.2), b.d + 2.2, b.ry,
              { color: col.clone().multiplyScalar(0.72) });
          }
          // 板張り / 焼け落ちた区画（暗い矩形パネル）
          for (let k = 0; k < 3; k++) {
            if (rng() > 0.5) continue;
            const s = rng() < 0.5 ? -1 : 1;
            const [px, pz] = T(rng.range(-0.34, 0.34) * b.w, s * (b.d / 2 + 0.75));
            batch.box(M.armorDark, px, b.h * rng.range(0.2, 0.85), pz,
              b.w * rng.range(0.1, 0.22), b.h * rng.range(0.06, 0.16), 0.6, b.ry,
              { color: new THREE.Color(0.30, 0.29, 0.28) });
          }
        }

        // --- 外部ダクト / 配管ライザー（工業感の主役） ---
        if (rng() < 0.62) {
          const sSide = rng() < 0.5 ? -1 : 1;
          const wSide = rng() < 0.5 ? -1 : 1;
          const nD = 1 + (rng() * 3 | 0);
          for (let k = 0; k < nD; k++) {
            const lz = rng.range(-0.32, 0.32) * b.d;
            const [dx0, dz0] = T(wSide * (b.w / 2 + 2.4), lz);
            const dw = rng.range(3.2, 6.5);
            const top = b.h * rng.range(0.7, 1.0);
            batch.box(M.metalWorn, dx0, top / 2 + 2, dz0, dw, top, dw * 0.7, b.ry,
              { shadow: true, color: new THREE.Color(0.86, 0.86, 0.83) });
            // ダクトのフランジ
            for (let f = 1; f * 12 < top; f++) {
              batch.box(M.rusted, dx0, f * 12, dz0, dw + 1.1, 0.9, dw * 0.7 + 1.1, b.ry);
            }
            // 頂部のエルボ + ファン
            batch.box(M.metalWorn, dx0, top + 3.4, dz0, dw, 3.0, dw * 2.6, b.ry, { color: new THREE.Color(0.86, 0.86, 0.83) });
            batch.cyl(M.grate, dx0, top + 6.0, dz0, dw * 0.62, 2.2, 10);
          }
          // 配管ライザー（細い束）
          for (let k = 0; k < 4; k++) {
            const [rx2, rz2] = T(sSide * (b.w / 2 + 1.5), -b.d * 0.34 + k * (b.d * 0.22));
            batch.strut(M.metalWorn, rx2, 3, rz2, rx2, b.h * rng.range(0.55, 0.98), rz2, 0.75, 6,
              { color: new THREE.Color(0.78, 0.74, 0.68) });
          }
          // ケーブルトレイ（水平）
          const cty = b.h * rng.range(0.25, 0.6);
          const [ca, cb] = [T(-b.w / 2 - 2, b.d / 2 + 2.2), T(b.w / 2 + 2, b.d / 2 + 2.2)];
          batch.beam(M.grate, ca[0], cty, ca[1], cb[0], cty, cb[1], 2.6, 0.9);
          batch.beam(M.frame, ca[0], cty - 1.0, ca[1], cb[0], cty - 1.0, cb[1], 0.5, 0.5);
        }

        // --- 屋上ペントハウス（階段室 / EV 機械室）＋ 高置水槽 ---
        //   すべて roofW/roofD（セットバックで縮んだ場合は縮んだ寸法）を
        //   基準にオフセットする。b.w/b.d のままだと、狭くなった最上段の
        //   縁からはみ出して宙に浮いて見える。
        if (b.type !== 'silos') {
          const [hx3, hz3] = T(rng.range(-0.22, 0.22) * roofW, rng.range(-0.22, 0.22) * roofD);
          const ph = rng.range(6, 13);
          batch.box(mat, hx3, roofY + ph / 2, hz3, rng.range(9, 18), ph, rng.range(8, 16), b.ry,
            { shadow: true, color: col.clone().multiplyScalar(0.95) });
          batch.box(M.concreteStained, hx3, roofY + ph + 0.8, hz3, 20, 1.6, 18, b.ry,
            { color: col.clone().multiplyScalar(0.8) });
          if (rng() < 0.5) {
            batch.box(EM.warmWindow, hx3, roofY + ph * 0.6, hz3 + 0.1, 3.2, 2.0, 0.4, b.ry,
              { color: new THREE.Color(0.8, 0.62, 0.36) });
          }
          // 高置水槽（4 本脚 + タンク）— 人スケールの手がかり
          if (rng() < 0.44) {
            const [wx, wz] = T(rng.range(-0.3, 0.3) * roofW, rng.range(-0.3, 0.3) * roofD);
            const tr = rng.range(3.5, 6.5), legH = rng.range(5, 10);
            for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
              batch.box(M.frame, wx + sx * tr * 0.7, roofY + legH / 2, wz + sz * tr * 0.7, 0.7, legH, 0.7, b.ry);
            }
            batch.cyl(M.metalWorn, wx, roofY + legH + tr * 0.75, wz, tr, tr * 1.5, 12,
              { shadow: true, color: new THREE.Color(0.84, 0.84, 0.80) });
            batch.cone(M.rusted, wx, roofY + legH + tr * 1.9, wz, tr * 1.05, tr * 0.7, 12);
            batch.strut(M.frame, wx + tr, roofY, wz, wx + tr, roofY + legH + tr, wz, 0.35, 5);
          }
          // 冷却ファンバンク
          if (rng() < 0.5) {
            const [fx2, fz2] = T(rng.range(-0.3, 0.3) * roofW, rng.range(-0.3, 0.3) * roofD);
            const nf = 2 + (rng() * 3 | 0);
            batch.box(M.frame, fx2, roofY + 1.6, fz2, nf * 6.4, 3.2, 6.4, b.ry, { color: col });
            for (let k = 0; k < nf; k++) {
              const off = (k - (nf - 1) / 2) * 6.4;
              batch.cyl(M.grate, fx2 + Math.cos(b.ry) * off, roofY + 3.5, fz2 - Math.sin(b.ry) * off, 2.7, 0.6, 10);
            }
          }
          // 屋上のパラペット手すり（スケール基準。実際の手すり高 1.1 m）
          if (rng() < 0.5) railRect(b.x, roofY + 0.2, b.z, roofW - 2, roofD - 2, b.ry, 1.1);
          // 換気筒のクラスタ
          const nv = 2 + (rng() * 4 | 0);
          for (let k = 0; k < nv; k++) {
            const [vx2, vz2] = T(rng.range(-0.4, 0.4) * roofW, rng.range(-0.4, 0.4) * roofD);
            const vh = rng.range(3, 9);
            batch.cyl(M.rusted, vx2, roofY + vh / 2, vz2, rng.range(0.7, 1.7), vh, 8, { color: col });
            batch.cone(M.metalWorn, vx2, roofY + vh + 0.9, vz2, rng.range(1.0, 2.0), 1.8, 8);
          }
          // アンテナ / パラボラ
          if (rng() < 0.34) {
            const [ax2, az2] = T(rng.range(-0.35, 0.35) * roofW, rng.range(-0.35, 0.35) * roofD);
            batch.strut(M.frame, ax2, roofY, az2, ax2, roofY + rng.range(8, 20), az2, 0.35, 5);
            for (let k = 0; k < 3; k++) {
              batch.box(M.frame, ax2, roofY + 6 + k * 3.4, az2, 5.5, 0.28, 0.28, b.ry + k * 0.7);
            }
          }
          if (rng() < 0.30) {
            const [dx3, dz3] = T(rng.range(-0.35, 0.35) * roofW, rng.range(-0.35, 0.35) * roofD);
            batch.box(M.frame, dx3, roofY + 1.2, dz3, 2.4, 2.4, 2.4, b.ry);
            batch.sphere(M.metalBare, dx3, roofY + 4.2, dz3, 2.6, 10, { color: new THREE.Color(0.9, 0.9, 0.88) });
          }
        }

        // --- 接地部のスケール手がかり：通用口 / 庇 / 外階段 / 車止め ---
        {
          const sFace = rng() < 0.5 ? -1 : 1;
          // 通用口（高さ 2.4 m）× 2
          for (let k = 0; k < 2; k++) {
            const [dx4, dz4] = T(rng.range(-0.34, 0.34) * b.w, sFace * (b.d / 2 + 0.6));
            batch.box(M.armorDark, dx4, plinth + 1.2, dz4, 2.2, 2.4, 0.7, b.ry,
              { color: new THREE.Color(0.28, 0.28, 0.30) });
            batch.box(M.metalWorn, dx4, plinth + 3.0, dz4 + sFace * 0.9, 4.4, 0.35, 2.2, b.ry,
              { color: new THREE.Color(0.8, 0.8, 0.78) });
            batch.box(EM.warmWindow, dx4, plinth + 3.4, dz4, 1.5, 0.45, 0.4, b.ry,
              { color: new THREE.Color(0.9, 0.66, 0.32) });
            // 段差 2 段
            batch.box(M.concrete, dx4, plinth * 0.5, dz4 + sFace * 1.1, 3.2, plinth, 2.2, b.ry,
              { color: col.clone().multiplyScalar(0.85) });
          }
          // 外部階段（折り返し）
          if (rng() < 0.40) {
            const [s0x, s0z] = T(b.w / 2 + 3.0, -b.d * 0.3);
            const flights = Math.max(2, Math.round(b.h / 18));
            for (let f = 0; f < flights; f++) {
              const y0 = plinth + f * (b.h - plinth) / flights;
              const y1 = plinth + (f + 1) * (b.h - plinth) / flights;
              const dirZ = f % 2 ? -1 : 1;
              const [ax3, az3] = T(b.w / 2 + 3.0, -b.d * 0.3 + dirZ * 0);
              const [bx3, bz3] = T(b.w / 2 + 3.0, -b.d * 0.3 + dirZ * 9);
              batch.beam(M.grate, ax3, y0, az3, bx3, y1, bz3, 2.6, 0.5, { color: new THREE.Color(0.7, 0.7, 0.7) });
              batch.beam(M.frame, ax3, y0 + 1.1, az3, bx3, y1 + 1.1, bz3, 0.2, 0.2);
              // 踊り場
              batch.box(M.grate, bx3, y1, bz3, 3.2, 0.4, 3.2, b.ry);
              batch.box(M.frame, bx3, y1 + 1.1, bz3, 3.2, 0.16, 0.16, b.ry);
            }
            batch.strut(M.frame, s0x, 0, s0z, s0x, b.h, s0z, 0.6, 6);
          }
          // 昇降梯子（ケージ付き）
          if (rng() < 0.5) {
            const [lx4, lz4] = T(-b.w / 2 - 1.2, rng.range(-0.3, 0.3) * b.d);
            for (const s of [-1, 1]) batch.strut(M.frame, lx4, plinth, lz4 + s * 0.35, lx4, roofY, lz4 + s * 0.35, 0.14, 4);
            for (let k = 0; k * 3 < roofY - plinth; k++) {
              batch.box(M.frame, lx4, plinth + k * 3, lz4, 0.2, 0.14, 1.5, b.ry);
            }
          }
          // 車止め / ジャージーバリア
          const nb2 = 2 + (rng() * 4 | 0);
          for (let k = 0; k < nb2; k++) {
            const [bx4, bz4] = T(rng.range(-0.5, 0.5) * b.w, (rng() < 0.5 ? -1 : 1) * (b.d / 2 + rng.range(6, 16)));
            batch.box(M.concrete, bx4, 0.9, bz4, 5.6, 1.8, 1.1, b.ry + rng.range(-0.15, 0.15),
              { color: new THREE.Color(1.05, 1.04, 1.0) });
            batch.box(M.hazard, bx4, 1.85, bz4, 5.6, 0.35, 1.3, b.ry);
          }
        }
      }

      // --- 屋上設備（全タイプ共通） ---
      //   roofY/roofW/roofD を使う：セットバックで屋根が上がって縮んでいる場合、
      //   b.h/b.w/b.d のままだと縮んだ屋根の脇の空中に設備が浮いて見える。
      const nUnits = 2 + (rng() * 6 | 0);
      for (let u = 0; u < nUnits; u++) {
        const lx = rng.range(-roofW * 0.36, roofW * 0.36), lz = rng.range(-roofD * 0.36, roofD * 0.36);
        const [px, pz] = T(lx, lz);
        const uw = rng.range(5, 16), uh = rng.range(3, 10), ud = rng.range(5, 15);
        batch.box(M.metalWorn, px, roofY + uh / 2, pz, uw, uh, ud, b.ry + rng.range(-0.4, 0.4), { shadow: true, color: col });
        if (rng() < 0.4) batch.cyl(M.rusted, px, roofY + uh + 4.5, pz, 1.5, 9, 8, { color: col });
        if (rng() < 0.25) batch.box(M.grate, px, roofY + uh + 0.5, pz, uw * 0.75, 0.7, ud * 0.75, b.ry);
      }
      // 屋上のアンテナ / 灯火
      if (b.h > 70) {
        const [px, pz] = T(roofW * 0.3, roofD * 0.3);
        latticeTower(px, pz, 30, 6, 3, M.frame, 9, 0.4, roofY);
        beacons.add(px, roofY + 32.6, pz, 1.6, 0xff2a18, 4.2, 2.3, 0.1, i * 0.19, 'blink');
      } else if (rng() < 0.55) {
        const [px, pz] = T(roofW * 0.36, -roofD * 0.36);
        beacons.add(px, roofY + 1.2, pz, 1.3, 0xffa020, 3.0, 1.5, 0.2, i * 0.23, 'blink');
      }
      if (b.h > 34 && b.h < 110 && b.w > 50 && b.d > 46 && b.type !== 'silos') {
        roofSpots.push(new THREE.Vector3(b.x, b.h + 3.6, b.z));
      }
      // 外壁のキャットウォーク / 非常階段
      if (rng() < 0.42) {
        const y = b.h * rng.range(0.4, 0.78);
        const [px, pz] = T(0, b.d / 2 + 3.6);
        deck(px, y, pz, b.w * 0.9, 5, b.ry, { mat: M.grate });
        const [sx2, sz2] = T(b.w * 0.42, b.d / 2 + 3.6);
        batch.strut(M.frame, sx2, 0, sz2, sx2, y, sz2, 0.9, 6);
      }
      // --- 敷地まわりの小物（コライダー無し、6 m 未満） ---
      // [worst-first review] 全棟の周囲に均等にクレート/タンクを撒くと
      // 「等間隔・等コントラストの孤立クラッター」になり、ランドマークが
      // 埋もれる。密度を約 4 割落とし、さらに 3 棟に 1 棟は完全に空けて
      // メリハリ（密集ヤード vs 何もない舗装）を作る。
      const nClutter = rng() < 0.32 ? 0 : 1 + (rng() * 4 | 0);
      for (let u = 0; u < nClutter; u++) {
        const ea = rng() * TAU;
        const er = Math.max(b.w, b.d) * 0.5 + rng.range(8, 34);
        const cx2 = b.x + Math.cos(ea) * er, cz2 = b.z + Math.sin(ea) * er;
        const pick = rng();
        if (pick < 0.34) {
          // コンテナ / 資材
          const stack = 1 + (rng() * 2.4 | 0);
          for (let k = 0; k < stack; k++) {
            batch.box(M.metalWorn, cx2, 1.5 + k * 3, cz2, 12.4, 2.9, 2.85, ea,
              { color: CONTAINER_COLORS[(rng() * CONTAINER_COLORS.length) | 0] });
          }
        } else if (pick < 0.52) {
          // パイプの束
          for (let k = 0; k < 5; k++) {
            batch.strut(M.rusted, cx2 - Math.sin(ea) * 9, 1.2 + (k % 2) * 2.2, cz2 - Math.cos(ea) * 9,
              cx2 + Math.sin(ea) * 9, 1.2 + (k % 2) * 2.2, cz2 + Math.cos(ea) * 9, 1.1, 6,
              { color: new THREE.Color(0.8, 0.72, 0.62) });
          }
        } else if (pick < 0.68) {
          // 小屋 / 電気室
          batch.box(M.concreteStained, cx2, 2.6, cz2, rng.range(7, 14), 5.2, rng.range(6, 11), ea, { color: col });
          batch.box(M.rusted, cx2, 5.5, cz2, rng.range(7, 14), 0.8, rng.range(6, 11), ea, { color: col });
        } else if (pick < 0.82) {
          // 防護柵
          for (let k = 0; k < 4; k++) {
            batch.box(M.concrete, cx2 + Math.cos(ea + 1.57) * k * 7, 1.6, cz2 + Math.sin(ea + 1.57) * k * 7, 6.4, 3.2, 1.4, ea);
          }
        } else if (pick < 0.92) {
          // タンク
          const tr = rng.range(3.5, 6.5);
          batch.cyl(M.metalWorn, cx2, tr * 0.9, cz2, tr, tr * 1.8, 12, { color: new THREE.Color(0.86, 0.85, 0.8) });
          batch.cyl(M.rusted, cx2, tr * 1.85, cz2, tr * 1.04, 0.7, 12);
        } else {
          // 瓦礫の山
          for (let k = 0; k < 6; k++) {
            const s2 = rng.range(1.2, 3.6);
            batch.boxE(M.concreteStained, cx2 + rng.range(-6, 6), s2 * 0.4, cz2 + rng.range(-6, 6),
              s2 * 1.8, s2, s2 * 1.6, rng.range(-0.4, 0.4), rng() * TAU, rng.range(-0.4, 0.4),
              { color: col.clone().multiplyScalar(0.85) });
          }
        }
      }
      // 隣接棟をつなぐ渡り廊下
      if (rng() < 0.13 && i > 0) {
        const o = buildings[(i * 7 + 3) % buildings.length];
        const dd = Math.hypot(o.x - b.x, o.z - b.z);
        if (dd > 40 && dd < 180) {
          const y = Math.min(b.h, o.h) * 0.7;
          batch.beam(M.rusted, b.x, y, b.z, o.x, y, o.z, 8, 7, { shadow: true });
          batch.beam(M.grate, b.x, y + 4.2, b.z, o.x, y + 4.2, o.z, 8.4, 0.6);
          colBox((b.x + o.x) / 2, y, (b.z + o.z) / 2, dd / 2, 5, 5, Math.atan2(b.x - o.x, b.z - o.z));
        }
      }
    }
  }

  // =========================================================================
  // 11. コンテナヤード
  // =========================================================================
  function containerYard(cx, cz, ry, cols, rows) {
    blockCircle(cx, cz, Math.max(cols * 14, rows * 15) * 0.8);
    const CW = 12.6, CH = 3.0, CD = 2.9;
    const cos = Math.cos(ry), sin = Math.sin(ry);
    const T = (lx, lz) => [cx + lx * cos + lz * sin, cz - lx * sin + lz * cos];
    let maxByQuad = [0, 0, 0, 0];
    for (let i = 0; i < cols; i++) {
      for (let j = 0; j < rows; j++) {
        const lx = (i - (cols - 1) / 2) * (CW + 2.6);
        const lz = (j - (rows - 1) / 2) * (CD + 1.4);
        if (rng() < 0.10) continue;
        const stack = 1 + (rng() * 4.4 | 0);
        for (let k = 0; k < stack; k++) {
          const [px, pz] = T(lx + rng.range(-0.5, 0.5), lz);
          const c = CONTAINER_COLORS[(rng() * CONTAINER_COLORS.length) | 0];
          batch.box(M.metalWorn, px, CH / 2 + k * CH, pz, CW, CH * 0.96, CD, ry + rng.range(-0.02, 0.02),
            { color: c, shadow: k === stack - 1 });
          // リブ（端部）
          for (const s of [-1, 1]) {
            batch.box(M.rusted, px + s * (CW / 2 - 0.2) * cos, CH / 2 + k * CH, pz - s * (CW / 2 - 0.2) * sin,
              0.5, CH * 0.94, CD * 1.02, ry, { color: c.clone().multiplyScalar(0.8) });
          }
        }
        const qi = (lx > 0 ? 1 : 0) + (lz > 0 ? 2 : 0);
        maxByQuad[qi] = Math.max(maxByQuad[qi], stack * CH);
      }
    }
    // 4 象限のコライダー
    const hw = (cols / 2) * (CW + 2.6) / 2, hd = (rows / 2) * (CD + 1.4) / 2;
    for (let q = 0; q < 2; q++) {
      const sx = q ? 1 : -1;
      const hMax = Math.max(maxByQuad[q], maxByQuad[q + 2]);
      const [px, pz] = T(sx * hw, 0);
      colBox(px, hMax / 2, pz, hw + 4, Math.max(3, hMax / 2), hd * 2 + 3, ry);
    }
    roofSpots.push(new THREE.Vector3(cx, Math.max(...maxByQuad) + 1, cz));
    return { cx, cz, ry, hw: (cols * (CW + 2.6)) / 2, hd: (rows * (CD + 1.4)) / 2 };
  }
  const yards = [
    containerYard(-250, -680, 0.16, 10, 22),
    containerYard(120, 640, -0.3, 9, 20),
    containerYard(-760, -180, 0.9, 8, 18),
    containerYard(700, 130, -0.15, 7, 16),
  ];

  // 門型クレーン（ヤードをまたぐ）
  {
    for (const y of yards) {
      const cos = Math.cos(y.ry), sin = Math.sin(y.ry);
      const T = (lx, lz) => [y.cx + lx * cos + lz * sin, y.cz - lx * sin + lz * cos];
      const gh = 62, half = y.hd + 14;
      for (const lx of [-y.hw * 0.5, y.hw * 0.55]) {
        for (const s of [-1, 1]) {
          const [px, pz] = T(lx, s * half);
          batch.box(M.rusted, px, gh / 2, pz, 5, gh, 5, y.ry, { shadow: true });
          batch.box(M.frame, px, 3, pz, 11, 6, 11, y.ry);
          if (s < 0) colBox(px, gh / 2, pz, 4, gh / 2, half + 14, y.ry);
        }
        const [ax, az] = T(lx, -half - 12), [bx, bz] = T(lx, half + 12);
        batch.beam(M.rusted, ax, gh + 4, az, bx, gh + 4, bz, 8, 7, { shadow: true });
        colBox((ax + bx) / 2, gh + 4, (az + bz) / 2, 5, 5, half + 12, y.ry);
        // トラス補剛
        const n = 12;
        for (let i = 0; i < n; i++) {
          const t0 = i / n, t1 = (i + 1) / n;
          const p0 = [lerp(ax, bx, t0), lerp(az, bz, t0)], p1 = [lerp(ax, bx, t1), lerp(az, bz, t1)];
          batch.strut(M.rusted, p0[0], gh + 8, p0[1], p1[0], gh + 16, p1[1], 0.6, 5);
          batch.strut(M.rusted, p0[0], gh + 16, p0[1], p1[0], gh + 8, p1[1], 0.6, 5);
        }
        batch.beam(M.rusted, ax, gh + 17, az, bx, gh + 17, bz, 4, 3);
        // トロリー + キャブ
        const [tx, tz] = T(lx, (rng() - 0.5) * half);
        batch.box(M.metalWorn, tx, gh - 2, tz, 10, 8, 12, y.ry, { shadow: true });
        batch.box(EM.warmWindow, tx, gh - 1, tz + 6.2, 7, 3, 0.5, y.ry, { color: new THREE.Color(0.8, 0.6, 0.3) });
        batch.strut(M.frame, tx, gh - 6, tz, tx, 24, tz, 0.35, 5);
        batch.box(M.rusted, tx, 22, tz, 8, 4, 8, y.ry);
        const [nx, nz] = T(lx, half);
        beacons.add(nx, gh + 22, nz, 1.6, 0xffa020, 3.2, 1.3, 0.2, lx * 0.01, 'blink');
      }
      roofSpots.push(new THREE.Vector3(...(() => { const [a, b] = T(0, 0); return [a, gh + 8, b]; })()));
    }
  }

  // =========================================================================
  // 12. 変電所 / 送電鉄塔
  // =========================================================================
  {
    const SUB = { x: -180, z: 620 };
    blockCircle(SUB.x, SUB.z, 130);
    batch.box(M.concreteStained, SUB.x, 0.6, SUB.z, 230, 1.2, 170, 0, { color: new THREE.Color(0.6, 0.6, 0.58) });
    for (let i = 0; i < 5; i++) {
      for (let j = 0; j < 4; j++) {
        const tx = SUB.x - 90 + i * 45, tz = SUB.z - 60 + j * 40;
        batch.box(M.metalWorn, tx, 6, tz, 14, 12, 12, 0, { shadow: true });
        batch.box(M.rusted, tx, 13, tz, 16, 2, 14);
        if (j === 0) colBox(tx, 8, tz, 8, 10, 68);
        for (let k = 0; k < 3; k++) {
          batch.cyl(M.glass, tx - 5 + k * 5, 18, tz, 1.5, 9, 8, { color: new THREE.Color(0.7, 0.75, 0.8) });
          batch.cyl(M.frame, tx - 5 + k * 5, 23.5, tz, 2.4, 1, 8);
        }
        if (i === 0 && j === 0) beacons.add(tx, 26, tz, 1.2, 0x40ff9a, 2.4, 3.0, 0.3, 0, 'pulse');
      }
    }
    // 送電鉄塔とケーブル
    const pylons = [];
    for (let i = 0; i < 5; i++) {
      const px = SUB.x + 130 + i * 150, pz = SUB.z + 40 + Math.sin(i) * 60;
      latticeTower(px, pz, 96, 26, 10, M.frame, 14, 0.7);
      if (i % 2 === 0) colBox(px, 48, pz, 14, 48, 14);
      for (const yy of [66, 80, 94]) {
        batch.box(M.frame, px, yy, pz, 54, 1.4, 1.4);
        for (const s of [-1, 1]) batch.strut(M.frame, px + s * 26, yy, pz, px + s * 26, yy - 4, pz, 0.5, 5);
      }
      pylons.push({ px, pz });
      beacons.add(px, 100, pz, 1.5, 0xff2a18, 3.4, 2.5, 0.1, i * 0.3, 'blink');
    }
    for (let i = 0; i < pylons.length - 1; i++) {
      const a = pylons[i], b = pylons[i + 1];
      for (const yy of [66, 80, 94]) {
        for (const s of [-1, 1]) {
          const sag = 8;
          const segs = 6;
          for (let k = 0; k < segs; k++) {
            const t0 = k / segs, t1 = (k + 1) / segs;
            const y0 = yy - Math.sin(t0 * Math.PI) * sag, y1 = yy - Math.sin(t1 * Math.PI) * sag;
            batch.strut(M.armorDark, lerp(a.px + s * 26, b.px + s * 26, t0), y0, lerp(a.pz, b.pz, t0),
              lerp(a.px + s * 26, b.px + s * 26, t1), y1, lerp(a.pz, b.pz, t1), 0.3, 4);
          }
        }
      }
    }
  }

  // =========================================================================
  // 13. アリーナ床の遮蔽物（低め＝飛行を邪魔しない）
  // =========================================================================
  {
    // 防爆壁（内側リング）
    const nWall = 30;
    for (let i = 0; i < nWall; i++) {
      const a = (i / nWall) * TAU + 0.1;
      // 道路の位置は空ける
      let skip = false;
      for (const ra of [-Math.PI / 2, Math.PI / 2, 0, Math.PI, Math.PI * 0.28, Math.PI * 1.24]) {
        if (Math.abs(((a - ra + Math.PI * 3) % TAU) - Math.PI) < 0.16) skip = true;
      }
      if (skip) continue;
      const r0 = ARENA_R - 16 + rng.range(-8, 8);
      const x = Math.cos(a) * r0, z = Math.sin(a) * r0;
      const h = rng.range(12, 21), w = rng.range(30, 56);
      const ry = -a + rng.range(-0.2, 0.2);
      const cs = Math.cos(ry), sn = Math.sin(ry);
      const shade = new THREE.Color(rng.range(0.78, 1.05), rng.range(0.78, 1.02), rng.range(0.76, 1.0));
      batch.box(M.concrete, x, h / 2, z, w, h, 5, ry, { shadow: true, color: shade });
      // 下部の汚れ帯 + 天端キャップ
      batch.box(M.concreteStained, x, h * 0.16, z, w + 0.4, h * 0.32, 5.4, ry, { color: shade.clone().multiplyScalar(0.72) });
      batch.box(M.concrete, x, h + 0.55, z, w + 1.6, 1.1, 6.4, ry, { shadow: true, color: shade });
      // 控え壁（外側）
      const nb = Math.max(2, Math.round(w / 12));
      for (let k = 0; k <= nb; k++) {
        const lx = -w / 2 + (k / nb) * w;
        const bx = x + lx * cs + Math.cos(a) * 3.4, bz = z - lx * sn + Math.sin(a) * 3.4;
        batch.box(M.concrete, bx, h * 0.42, bz, 2.6, h * 0.84, 8, ry, { shadow: true, color: shade.clone().multiplyScalar(0.94) });
      }
      // 内側のハザード縦縞（帯ではなく縞）
      for (let k = 0; k < nb; k++) {
        const lx = -w / 2 + (k + 0.5) * (w / nb);
        const hx = x + lx * cs - Math.cos(a) * 2.7, hz = z - lx * sn - Math.sin(a) * 2.7;
        batch.box(M.hazard, hx, h * 0.30, hz, 2.4, h * 0.5, 0.5, ry);
      }
      colBox(x, h / 2, z, w / 2, h / 2, 5, ry);
      if (i % 4 === 0) beacons.add(x, h + 2.0, z, 0.9, 0xffa020, 2.6, 1.8, 0.15, i * 0.2, 'blink');
    }
    // 床の遮蔽ブロック（低い残骸/構造）
    for (let i = 0; i < 22; i++) {
      const a = rng() * TAU, r0 = rng.range(60, ARENA_R - 40);
      const x = Math.cos(a) * r0, z = Math.sin(a) * r0;
      const w = rng.range(14, 34), h = rng.range(7, 16), d = rng.range(12, 28);
      const ry = rng.range(0, TAU);
      batch.box(rng() < 0.5 ? M.concreteStained : M.rusted, x, h / 2, z, w, h, d, ry, { shadow: true });
      batch.box(M.frame, x, h + 0.6, z, w * 0.8, 1.2, d * 0.8, ry);
      colBox(x, h / 2, z, w / 2, h / 2, d / 2, ry);
      if (rng() < 0.4) {
        batch.box(M.hazard, x, 1.6, z, w + 0.4, 3.2, d + 0.4, ry);
      }
      if (rng() < 0.35) beacons.add(x, h + 2.4, z, 1.1, 0xffa020, 2.6, 2.0, 0.14, i * 0.3, 'blink');
    }
    // 中央の給油/整備リグ
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * TAU + 0.6;
      const x = Math.cos(a) * 130, z = Math.sin(a) * 130;
      batch.cyl(M.metalWorn, x, 9, z, 13, 18, 16, { shadow: true });
      batch.cyl(M.rusted, x, 18.6, z, 13.6, 1.6, 16);
      batch.cyl(M.frame, x, 22, z, 3, 6, 8);
      colCyl(x, 9, z, 14, 10);
      batch.box(EM.green, x, 20.5, z + 13.2, 2, 0.8, 0.5);
      railRect(x, 19.4, z, 24, 24, 0, 2.0);
      roofSpots.push(new THREE.Vector3(x, 20, z));
    }
    // 瓦礫
    for (let i = 0; i < 220; i++) {
      const a = rng() * TAU, r0 = rng.range(30, 1000);
      const x = Math.cos(a) * r0, z = Math.sin(a) * r0;
      const s = rng.range(1.4, 6.5);
      batch.boxE(rng() < 0.6 ? M.concreteStained : M.rusted, x, s * 0.3, z,
        s * rng.range(1, 2.4), s * 0.7, s * rng.range(1, 2.2),
        rng.range(-0.3, 0.3), rng() * TAU, rng.range(-0.3, 0.3),
        { color: new THREE.Color(0.8 + rng() * 0.4, 0.8 + rng() * 0.35, 0.78 + rng() * 0.35) });
    }
    // 投光器（アリーナ照明）
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * TAU + 0.31;
      const x = Math.cos(a) * (ARENA_R + 46), z = Math.sin(a) * (ARENA_R + 46);
      latticeTower(x, z, 72, 9, 5, M.frame, 12, 0.5);
      colBox(x, 36, z, 5, 36, 5);
      batch.box(M.metalWorn, x, 75, z, 14, 4, 4, -a);
      for (let k = 0; k < 3; k++) {
        batch.box(EM.flood, x + Math.cos(a + Math.PI) * 2.2, 75, z + Math.sin(a + Math.PI) * 2.2, 4, 3, 0.8, -a);
      }
      turretSpots.length < 12 && i === 3 && turretSpots.push({
        pos: new THREE.Vector3(x, 74, z), normal: new THREE.Vector3(-Math.cos(a), 0.2, -Math.sin(a)).normalize(),
      });
    }
  }

  // =========================================================================
  // 14. 外周のパイプライン（地上を這う配管）
  // =========================================================================
  {
    const runs = [
      { a0: 0.4, a1: 1.5, r: 560 },
      { a0: 2.0, a1: 3.1, r: 640 },
      { a0: 3.5, a1: 4.6, r: 520 },
      { a0: 5.0, a1: 6.1, r: 700 },
    ];
    for (const run of runs) {
      const segs = 22;
      for (let i = 0; i < segs; i++) {
        const t0 = i / segs, t1 = (i + 1) / segs;
        const a0 = lerp(run.a0, run.a1, t0), a1 = lerp(run.a0, run.a1, t1);
        const x0 = Math.cos(a0) * run.r, z0 = Math.sin(a0) * run.r;
        const x1 = Math.cos(a1) * run.r, z1 = Math.sin(a1) * run.r;
        for (let k = 0; k < 3; k++) {
          batch.strut(M.metalWorn, x0, 9 + k * 3.4, z0, x1, 9 + k * 3.4, z1, 1.5, 8,
            { color: new THREE.Color(0.86 - k * 0.08, 0.82, 0.78) });
        }
        if (i % 2 === 0) {
          batch.box(M.rusted, x0, 5, z0, 3, 10, 3, -a0);
          batch.box(M.rusted, x0, 16.5, z0, 12, 2, 3, -a0);
        }
        if (i % 11 === 0) colBox(x0, 9, z0, 9, 9, 9);
      }
    }
  }

  // =========================================================================
  // [AP2] 14b. 中景の工業ベルト
  //   ランドマーク（300 m 級）と開けた床の間が空きすぎて密度が出ない。
  //   パイプラック / コンベアギャラリー / サイロ群 / 変電ヤード /
  //   キャットウォーク / 金網フェンス / 足場 / 作業車両 / 投光柱で埋める。
  //   すべて高さ 40 m 以下なので飛行ラインは塞がない。
  // =========================================================================
  {
    // --- 金網フェンス用テクスチャ（1 マテリアル = 1 描画コール） ---
    const fenceTex = canvasTex(256, (ctx, s) => {
      ctx.clearRect(0, 0, s, s);
      ctx.strokeStyle = 'rgba(196,201,206,0.95)';
      ctx.lineWidth = Math.max(1.5, s / 128);
      for (let i = -s; i < s * 2; i += s / 16) {
        ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i + s, s); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(i, s); ctx.lineTo(i + s, 0); ctx.stroke();
      }
    }, 1);
    fenceTex.repeat.set(12, 2.4);
    const fenceMat = new THREE.MeshStandardMaterial({
      map: fenceTex, alphaTest: 0.42, side: THREE.DoubleSide,
      roughness: 0.8, metalness: 0.4, color: 0x9aa0a6,
    });
    localMaterials.push(fenceMat);
    localTextures.push(fenceTex);

    // --- 立体交差の「下面」ディテール -------------------------------------
    // 低空戦闘ではコンベア橋 / パイプライン橋の裏側を至近距離で見る。
    // 素の箱のままだと巨大なのっぺりした板に見えるので、補剛材・ケーブル
    // トレイ・照明・ハザード帯を入れて構造物として読ませる。
    {
      // (a) 低層コンベア橋 x=210, y=66
      const cx = 210, y = 66, z0 = -520, z1 = 560;
      const n = Math.round((z1 - z0) / 12);
      for (let i = 0; i < n; i++) {
        const zz = z0 + (i + 0.5) * ((z1 - z0) / n);
        // 横リブ（下フランジ）
        batch.box(M.rusted, cx, y - 0.9, zz, 15.2, 0.9, 1.1, 0, { color: new THREE.Color(0.66, 0.5, 0.4) });
        // 吊りボルト
        for (const s of [-1, 1]) batch.box(M.frame, cx + s * 6.2, y - 1.6, zz, 0.25, 1.6, 0.25, 0);
        if (i % 4 === 0) {
          // ジャンクションボックス
          batch.box(M.metalWorn, cx + 6.6, y - 2.2, zz, 1.6, 2.0, 1.2, 0, { color: new THREE.Color(0.7, 0.72, 0.7) });
        }
        if (i % 3 === 0) {
          // 下面の作業灯
          batch.box(EM.warmWindow, cx, y - 1.9, zz, 1.0, 0.3, 2.4, 0, { color: new THREE.Color(0.95, 0.72, 0.38) });
        }
      }
      // 側面：至近距離で「黒い板」に見えないよう細かいリブと設備を付ける
      const ns = Math.round((z1 - z0) / 7);
      for (let i = 0; i < ns; i++) {
        const zz = z0 + (i + 0.5) * ((z1 - z0) / ns);
        const v = 0.80 + ((i * 3571) % 29) / 100;
        for (const s of [-1, 1]) {
          batch.box(M.rusted, cx + s * 7.3, y + 3, zz, 1.0, 6.6, 0.7, 0, { color: new THREE.Color(v, v * 0.86, v * 0.76) });
        }
        if (i % 5 === 0) {
          for (const s of [-1, 1]) {
            // 側面の作業灯 + ブラケット
            batch.box(M.frame, cx + s * 8.0, y + 5.4, zz, 1.6, 0.3, 0.3, 0);
            batch.box(EM.warmWindow, cx + s * 8.6, y + 5.1, zz, 0.7, 0.5, 0.9, 0, { color: new THREE.Color(0.95, 0.7, 0.36) });
          }
        }
        if (i % 11 === 3) {
          // 点検ハッチ
          batch.box(M.metalWorn, cx + 7.5, y + 1.6, zz, 0.4, 2.4, 1.6, 0, { color: new THREE.Color(0.62, 0.62, 0.60) });
          batch.box(M.hazard, cx + 7.7, y + 0.3, zz, 0.3, 0.6, 1.8, 0);
        }
      }
      // 側面のケーブルトレイ + 配管（縦方向のスケール手がかり）
      for (const s of [-1, 1]) {
        batch.box(M.grate, cx + s * 8.4, y + 4.2, (z0 + z1) / 2, 1.6, 0.4, z1 - z0, 0);
        batch.strut(M.metalWorn, cx + s * 8.4, y - 0.2, z0, cx + s * 8.4, y - 0.2, z1, 0.55, 6,
          { color: new THREE.Color(0.74, 0.70, 0.62) });
        batch.strut(M.metalWorn, cx + s * 8.9, y + 1.4, z0, cx + s * 8.9, y + 1.4, z1, 0.38, 6,
          { color: new THREE.Color(0.66, 0.58, 0.46) });
      }
      // ケーブルトレイ 2 段 + 導管
      for (let k = 0; k < 2; k++) {
        batch.box(M.grate, cx - 5.4, y - 1.5 - k * 1.3, (z0 + z1) / 2, 2.6, 0.35, z1 - z0, 0);
        batch.strut(M.metalWorn, cx + 5.0, y - 1.4 - k * 1.2, z0, cx + 5.0, y - 1.4 - k * 1.2, z1, 0.42, 6,
          { color: new THREE.Color(0.72, 0.68, 0.6) });
      }
      // 下フランジのハザード帯（縁を読ませる）
      for (const s of [-1, 1]) {
        batch.box(M.hazard, cx + s * 7.3, y - 0.35, (z0 + z1) / 2, 1.0, 0.9, z1 - z0, 0);
      }
      // 保守用の吊り足場（部分的に）
      for (const seg of [[-380, -240], [40, 200], [380, 500]]) {
        batch.box(M.grate, cx - 9.2, y - 3.4, (seg[0] + seg[1]) / 2, 4.0, 0.4, seg[1] - seg[0], 0);
        const m = Math.round((seg[1] - seg[0]) / 6);
        for (let i = 0; i <= m; i++) {
          const zz = lerp(seg[0], seg[1], i / m);
          batch.box(M.frame, cx - 9.2, y - 2.3, zz, 0.16, 2.2, 0.16, 0);
          batch.strut(M.frame, cx - 7.4, y - 0.9, zz, cx - 11.0, y - 3.4, zz, 0.14, 4);
        }
        batch.box(M.frame, cx - 11.1, y - 2.3, (seg[0] + seg[1]) / 2, 0.14, 0.14, seg[1] - seg[0], 0);
      }

      // (b) 吊りパイプライン橋 z=-150, y=122
      const B = BRIDGE, dW = 30;
      const nb = Math.round(B.halfSpan * 2 / 16);
      for (let i = 0; i < nb; i++) {
        const xx = -B.halfSpan + (i + 0.5) * (B.halfSpan * 2 / nb);
        batch.box(M.rusted, xx, B.y - 1.2, B.z, 1.2, 1.0, dW + 1.5, 0, { color: new THREE.Color(0.64, 0.48, 0.38) });
        if (i % 3 === 0) batch.box(EM.warmWindow, xx, B.y - 1.9, B.z, 2.0, 0.3, 1.0, 0, { color: new THREE.Color(0.9, 0.68, 0.34) });
        if (i % 5 === 0) batch.box(M.metalWorn, xx, B.y - 2.6, B.z + dW * 0.32, 1.8, 2.2, 1.4, 0, { color: new THREE.Color(0.7, 0.72, 0.7) });
      }
      for (const s of [-1, 1]) {
        batch.box(M.hazard, 0, B.y - 0.4, B.z + s * (dW / 2 + 0.4), B.halfSpan * 2, 1.0, 1.0, 0);
        batch.box(M.grate, 0, B.y - 1.9, B.z + s * (dW * 0.36), 2.4, 0.35, B.halfSpan * 2, 0);
      }
    }

    const PIPE_COLS = [
      new THREE.Color(0.84, 0.84, 0.82), new THREE.Color(0.72, 0.60, 0.44),
      new THREE.Color(0.56, 0.62, 0.68), new THREE.Color(0.80, 0.76, 0.62),
      new THREE.Color(0.50, 0.54, 0.50),
    ];

    // --- 空き地判定 ------------------------------------------------------
    const ROAD_A = [-Math.PI / 2, Math.PI / 2, 0, Math.PI, Math.PI * 0.28, Math.PI * 1.24];
    function freeAt(x, z, r) {
      const dist = Math.hypot(x, z);
      if (dist < 262 + r * 0.4 || dist > 1090) return false;
      for (const bl of blockers) if (Math.hypot(x - bl.x, z - bl.z) < bl.r + r * 0.7) return false;
      for (const bb of buildings) {
        if (Math.hypot(x - bb.x, z - bb.z) < Math.max(bb.w, bb.d) * 0.56 + r * 0.7 + 3) return false;
      }
      if (Math.abs(z - BRIDGE.z) < 34 + r * 0.4) return false;
      if (Math.abs(x - 210) < 30 + r * 0.4) return false;
      const ang = Math.atan2(z, x);
      for (const ra of ROAD_A) {
        const dA = Math.abs(((ang - ra + Math.PI * 3) % TAU) - Math.PI);
        if (dA * dist < 40 + r * 0.5) return false;
      }
      return true;
    }
    function findSpot(r, tries = 90, rMin = 280, rMax = 900) {
      for (let t = 0; t < tries; t++) {
        const a = rng() * TAU, d = rMin + Math.pow(rng(), 0.7) * (rMax - rMin);
        const x = Math.cos(a) * d, z = Math.sin(a) * d;
        if (freeAt(x, z, r)) return [x, z, a];
      }
      return null;
    }
    function lineFree(x0, z0, x1, z1, r) {
      for (let i = 0; i <= 8; i++) {
        const t = i / 8;
        if (!freeAt(lerp(x0, x1, t), lerp(z0, z1, t), r)) return false;
      }
      return true;
    }

    // --- 部品 ------------------------------------------------------------
    /** 多段パイプラック（工業景観の骨格） */
    function pipeRack(x0, z0, x1, z1, tiers = 3, h0 = 8) {
      const len = Math.hypot(x1 - x0, z1 - z0);
      const ry = Math.atan2(x1 - x0, z1 - z0);
      const nb = Math.max(3, Math.round(len / 26));
      const W = 9;
      for (let k = 0; k <= nb; k++) {
        const t = k / nb;
        const px = lerp(x0, x1, t), pz = lerp(z0, z1, t);
        // 門型フレーム
        for (const s of [-1, 1]) {
          batch.box(M.rusted, px + Math.cos(ry) * s * W / 2, (h0 + tiers * 3.4) / 2, pz - Math.sin(ry) * s * W / 2,
            1.9, h0 + tiers * 3.4, 1.9, ry, { shadow: true });
        }
        for (let ti = 0; ti < tiers; ti++) {
          batch.box(M.rusted, px, h0 + ti * 3.4, pz, W + 2, 1.0, 1.7, ry);
        }
        if (k % 6 === 0) colBox(px, (h0 + tiers * 3.4) / 2, pz, 5.5, (h0 + tiers * 3.4) / 2, 2.5, ry);
      }
      // パイプ本体
      for (let ti = 0; ti < tiers; ti++) {
        const np = 2 + (ti % 2);
        for (let p = 0; p < np; p++) {
          const off = (p - (np - 1) / 2) * (W / np);
          const rr = 0.85 + (p === 0 ? 0.7 : 0) + ti * 0.1;
          batch.strut(M.metalWorn,
            x0 + Math.cos(ry) * off, h0 + ti * 3.4 + 1.2, z0 - Math.sin(ry) * off,
            x1 + Math.cos(ry) * off, h0 + ti * 3.4 + 1.2, z1 - Math.sin(ry) * off,
            rr, 8, { color: PIPE_COLS[(p + ti) % PIPE_COLS.length], shadow: ti === tiers - 1 });
        }
      }
      // 伸縮ループ（1 箇所だけ盛り上げる）
      const lt = rng.range(0.3, 0.7);
      const lx = lerp(x0, x1, lt), lz = lerp(z0, z1, lt);
      const top = h0 + tiers * 3.4 + 7;
      for (const s of [-1, 1]) {
        batch.strut(M.metalWorn, lx + Math.sin(ry) * s * 7, h0 + 1.2, lz + Math.cos(ry) * s * 7,
          lx + Math.sin(ry) * s * 7, top, lz + Math.cos(ry) * s * 7, 1.0, 8, { color: PIPE_COLS[1] });
      }
      batch.strut(M.metalWorn, lx + Math.sin(ry) * 7, top, lz + Math.cos(ry) * 7,
        lx - Math.sin(ry) * 7, top, lz - Math.cos(ry) * 7, 1.0, 8, { color: PIPE_COLS[1] });
      // バルブ / 計器
      for (let k = 0; k < 5; k++) {
        const t = rng();
        const vx = lerp(x0, x1, t), vz = lerp(z0, z1, t);
        batch.cyl(M.rusted, vx, h0 + 2.4, vz, 1.5, 1.2, 10, { color: new THREE.Color(1.2, 0.4, 0.32) });
        batch.strut(M.frame, vx, h0 + 2.4, vz, vx, h0 + 4.6, vz, 0.25, 5);
      }
      // 保守用キャットウォーク
      const cwY = h0 + tiers * 3.4 + 0.4;
      batch.beam(M.grate, x0, cwY, z0, x1, cwY, z1, 3.0, 0.4);
      const nR = Math.max(2, Math.round(len / 9));
      for (let k = 0; k <= nR; k++) {
        const t = k / nR;
        for (const s of [-1, 1]) {
          batch.box(M.frame, lerp(x0, x1, t) + Math.cos(ry) * s * 1.5, cwY + 1.1, lerp(z0, z1, t) - Math.sin(ry) * s * 1.5,
            0.16, 2.2, 0.16, ry);
        }
      }
      for (const s of [-1, 1]) {
        batch.beam(M.frame, x0 + Math.cos(ry) * s * 1.5, cwY + 2.1, z0 - Math.sin(ry) * s * 1.5,
          x1 + Math.cos(ry) * s * 1.5, cwY + 2.1, z1 - Math.sin(ry) * s * 1.5, 0.14, 0.14);
      }
      // 端部の昇降階段
      for (const [ex, ez] of [[x0, z0], [x1, z1]]) {
        const dirX = Math.sin(ry + Math.PI / 2), dirZ = Math.cos(ry + Math.PI / 2);
        const flights = Math.max(2, Math.round(cwY / 6));
        for (let f = 0; f < flights; f++) {
          const y0 = (f / flights) * cwY, y1 = ((f + 1) / flights) * cwY;
          const s = f % 2 ? -1 : 1;
          batch.beam(M.grate, ex + dirX * 8 * s, y0, ez + dirZ * 8 * s, ex + dirX * 8 * -s, y1, ez + dirZ * 8 * -s, 2.2, 0.4);
        }
      }
      // 幅 3 m のキャットウォークは着地点として狭すぎるので roofSpots には入れない。
    }

    /** 密閉コンベアギャラリー（トラス上の箱） */
    function conveyorGallery(x0, z0, x1, z1, y) {
      const len = Math.hypot(x1 - x0, z1 - z0);
      const ry = Math.atan2(x1 - x0, z1 - z0);
      trussBeam(M.rusted, x0, y - 6, z0, x1, z1, 12, 6, 20);
      batch.box(M.metalWorn, (x0 + x1) / 2, y + 2.6, (z0 + z1) / 2, 10, 6, len, ry,
        { shadow: true, color: new THREE.Color(0.80, 0.78, 0.74) });
      // 側面リブ
      const nrb = Math.round(len / 8);
      for (let k = 0; k < nrb; k++) {
        const t = (k + 0.5) / nrb;
        batch.box(M.rusted, lerp(x0, x1, t), y + 2.6, lerp(z0, z1, t), 10.6, 6.4, 0.8, ry);
      }
      // 側窓
      for (const s of [-1, 1]) {
        batch.box(EM.warmWindow, (x0 + x1) / 2 + Math.cos(ry) * s * 5.2, y + 3.6, (z0 + z1) / 2 - Math.sin(ry) * s * 5.2,
          0.4, 1.2, len * 0.94, ry, { color: new THREE.Color(0.72, 0.56, 0.30) });
      }
      // 支持塔
      const np = Math.max(2, Math.round(len / 70));
      for (let k = 0; k <= np; k++) {
        const t = k / np;
        const px = lerp(x0, x1, t), pz = lerp(z0, z1, t);
        latticeTower(px, pz, y - 6, 13, 9, M.rusted, 12, 0.7);
        colBox(px, (y - 6) / 2, pz, 7, (y - 6) / 2, 7);
        batch.box(M.rusted, px, y - 6.5, pz, 18, 2.4, 18, ry, { shadow: true });
      }
    }

    /** サイロ群 + ヘッドハウス */
    function siloCluster(cx, cz, ry, n) {
      const r = rng.range(6.5, 10);
      const h = rng.range(28, 52);
      for (let k = 0; k < n; k++) {
        const off = (k - (n - 1) / 2) * (r * 2.15);
        const px = cx + Math.cos(ry) * off, pz = cz - Math.sin(ry) * off;
        batch.cyl(M.concreteStained, px, h / 2, pz, r, h, 16, { shadow: true, color: new THREE.Color(1.02, 1.0, 0.96) });
        batch.cyl(M.rusted, px, h + 0.8, pz, r * 1.04, 1.6, 16);
        batch.cone(M.metalWorn, px, h + 3.2, pz, r * 0.96, 4.2, 16);
        // ホッパー
        batch.cone(M.rusted, px, 3.5, pz, r * 0.55, -5, 12);
        if (k % 2 === 0) colCyl(px, h / 2, pz, r + 1, h / 2);
      }
      const W = n * r * 2.15;
      // ヘッドハウス
      batch.box(M.rusted, cx, h + 8, cz, W, 9, r * 2.2, ry, { shadow: true, color: new THREE.Color(0.78, 0.74, 0.68) });
      batch.box(M.grate, cx, h + 13, cz, W + 2, 0.6, r * 2.6, ry);
      railRect(cx, h + 13.4, cz, W + 2, r * 2.6, ry, 2.0);
      // 斜行コンベア
      const ex = cx - Math.cos(ry) * (W / 2 + 30), ez = cz + Math.sin(ry) * (W / 2 + 30);
      batch.beam(M.rusted, ex, 3, ez, cx - Math.cos(ry) * W / 2, h + 6, cz + Math.sin(ry) * W / 2, 5.5, 5.5, { shadow: true });
      batch.box(M.metalWorn, ex, 4, ez, 14, 8, 12, ry, { shadow: true });
      // 積み出しシュート + トラック待機スペース
      batch.box(M.frame, cx + Math.cos(ry) * (W / 2 + 8), 5, cz - Math.sin(ry) * (W / 2 + 8), 8, 10, 10, ry);
      beacons.add(cx, h + 15, cz, 1.5, 0xffa020, 3.0, 1.9, 0.16, rng() * 3, 'blink');
      // ヘッドハウス天端は狭いので敵の着地点にはしない。
    }

    /** 変電ヤード（金網に囲まれた機器群） */
    function switchyard(cx, cz, ry) {
      const W = 74, D = 52;
      const cos = Math.cos(ry), sin = Math.sin(ry);
      const T2 = (lx, lz) => [cx + lx * cos + lz * sin, cz - lx * sin + lz * cos];
      batch.box(M.concreteStained, cx, 0.35, cz, W + 10, 0.7, D + 10, ry, { color: new THREE.Color(0.92, 0.92, 0.9) });
      // 変圧器 3 台
      for (let k = 0; k < 3; k++) {
        const [px, pz] = T2(-W / 2 + 14 + k * 22, -6);
        batch.box(M.metalWorn, px, 4.5, pz, 11, 9, 9, ry, { shadow: true, color: new THREE.Color(0.66, 0.68, 0.70) });
        // 放熱フィン
        for (let f = 0; f < 6; f++) {
          batch.box(M.frame, px + cos * (-5 + f * 2) , 4.5, pz - sin * (-5 + f * 2), 0.5, 8, 11.5, ry);
        }
        batch.box(M.rusted, px, 9.6, pz, 12, 1.4, 10, ry);
        // ブッシング
        for (let bI = 0; bI < 3; bI++) {
          const [qx, qz] = T2(-W / 2 + 14 + k * 22 - 3.5 + bI * 3.5, -6 + 3);
          batch.cyl(M.glass, qx, 13.5, qz, 0.75, 6.5, 8, { color: new THREE.Color(0.72, 0.76, 0.80) });
          batch.cyl(M.frame, qx, 17.2, qz, 1.3, 0.7, 8);
        }
        colBox(px, 4.5, pz, 6, 5, 5, ry);
      }
      // 母線ガントリー
      for (let k = 0; k < 4; k++) {
        const [px, pz] = T2(-W / 2 + 8 + k * 20, 16);
        latticeTower(px, pz, 22, 5, 3, M.frame, 8, 0.35);
        for (const yy of [17, 21]) batch.box(M.frame, px, yy, pz, 18, 0.8, 0.8, ry);
      }
      for (const yy of [17, 21]) {
        const [a0x, a0z] = T2(-W / 2 + 8, 16), [a1x, a1z] = T2(-W / 2 + 8 + 3 * 20, 16);
        batch.strut(M.armorDark, a0x, yy, a0z, a1x, yy, a1z, 0.16, 4);
      }
      // 避雷針
      for (const s of [-1, 1]) {
        const [px, pz] = T2(s * W / 2, -D / 2);
        batch.strut(M.frame, px, 0, pz, px, 30, pz, 0.4, 5);
        beacons.add(px, 31, pz, 1.1, 0xff2a18, 2.6, 2.4, 0.12, rng() * 3, 'blink');
      }
      // 制御建屋（通用口付きで人スケールを与える）
      const [hx, hz] = T2(W / 2 - 10, D / 2 - 9);
      batch.box(M.concrete, hx, 3.4, hz, 16, 6.8, 12, ry, { shadow: true, color: new THREE.Color(1.0, 0.99, 0.96) });
      batch.box(M.concreteStained, hx, 7.1, hz, 17, 0.8, 13, ry);
      batch.box(M.armorDark, hx + sin * 6.1, 1.2, hz + cos * 6.1, 2.2, 2.4, 0.4, ry, { color: new THREE.Color(0.3, 0.3, 0.32) });
      batch.box(EM.warmWindow, hx + sin * 6.1, 4.6, hz + cos * 6.1, 8, 1.6, 0.4, ry, { color: new THREE.Color(0.85, 0.66, 0.34) });
      colBox(hx, 3.4, hz, 8, 3.4, 6, ry);
      // 金網フェンス
      fenceRect(cx, cz, W + 12, D + 12, ry);
      blockCircle(cx, cz, Math.max(W, D) * 0.62);
    }

    /** 金網フェンス（矩形） */
    function fenceRect(cx, cz, w, d, ry) {
      const cos = Math.cos(ry), sin = Math.sin(ry);
      const T2 = (lx, lz) => [cx + lx * cos + lz * sin, cz - lx * sin + lz * cos];
      const edges = [
        [-w / 2, -d / 2, w / 2, -d / 2], [-w / 2, d / 2, w / 2, d / 2],
        [-w / 2, -d / 2, -w / 2, d / 2], [w / 2, -d / 2, w / 2, d / 2],
      ];
      for (const e of edges) {
        const len = Math.hypot(e[2] - e[0], e[3] - e[1]);
        const n = Math.max(1, Math.round(len / 24));
        for (let i = 0; i < n; i++) {
          const t = (i + 0.5) / n;
          const [px, pz] = T2(lerp(e[0], e[2], t), lerp(e[1], e[3], t));
          const eRy = ry + Math.atan2(e[2] - e[0], e[3] - e[1]);
          batch.box(fenceMat, px, 2.5, pz, 0.12, 4.6, len / n, eRy);
          batch.box(M.frame, px, 4.9, pz, 0.22, 0.22, len / n, eRy);
        }
        // 支柱
        for (let i = 0; i <= n * 4; i++) {
          const t = i / (n * 4);
          const [px, pz] = T2(lerp(e[0], e[2], t), lerp(e[1], e[3], t));
          batch.cyl(M.frame, px, 2.6, pz, 0.16, 5.4, 5);
        }
      }
    }

    /** 作業車両（11.5 m のメックと比べるためのスケール基準） */
    function vehicle(x, z, ry, kind) {
      const cos = Math.cos(ry), sin = Math.sin(ry);
      const F = (lx, lz) => [x + lx * cos + lz * sin, z - lx * sin + lz * cos];
      const wheel = (lx, lz, r) => {
        const [px, pz] = F(lx, lz);
        batch.strut(M.armorDark, px - cos * 0.35, r, pz + sin * 0.35, px + cos * 0.35, r, pz - sin * 0.35, r, 8,
          { color: new THREE.Color(0.22, 0.22, 0.24) });
      };
      const body = new THREE.Color(rng.range(0.42, 0.86), rng.range(0.40, 0.78), rng.range(0.36, 0.70));
      if (kind === 0) {
        // タンクローリー
        const [cx2, cz2] = F(0, 4.6);
        batch.box(M.metalWorn, cx2, 2.6, cz2, 3.2, 3.2, 3.4, ry, { color: body });
        batch.box(M.glass, cx2, 3.5, cz2 + 1.6 * cos, 2.6, 1.4, 0.4, ry, { color: new THREE.Color(0.3, 0.36, 0.42) });
        const [ax, az] = F(0, -6), [bx, bz] = F(0, 3);
        batch.strut(M.metalBare, ax, 2.7, az, bx, 2.7, bz, 1.55, 12, { color: new THREE.Color(0.86, 0.87, 0.88) });
        batch.box(M.frame, x, 1.1, z, 2.6, 0.7, 12, ry);
        for (const lz of [-5, -3.2, 3.4]) for (const s of [-1.5, 1.5]) wheel(s, lz, 0.85);
        const [tx2, tz2] = F(0, -6.4);
        batch.box(M.hazard, tx2, 2.7, tz2, 3.0, 1.4, 0.3, ry);
      } else if (kind === 1) {
        // フラットベッド
        batch.box(M.metalWorn, ...[F(0, 4.2)[0], 2.5, F(0, 4.2)[1]], 3.2, 3.0, 3.6, ry, { color: body });
        batch.box(M.glass, ...[F(0, 5.6)[0], 3.4, F(0, 5.6)[1]], 2.6, 1.3, 0.4, ry, { color: new THREE.Color(0.3, 0.36, 0.42) });
        batch.box(M.rusted, x, 1.5, z, 3.0, 0.8, 13, ry);
        for (let k = 0; k < 2; k++) {
          batch.box(M.metalWorn, ...[F(0, -3 + k * 4)[0], 3.2, F(0, -3 + k * 4)[1]], 2.7, 2.6, 3.4, ry,
            { color: CONTAINER_COLORS[(rng() * CONTAINER_COLORS.length) | 0] });
        }
        for (const lz of [-5, -3.2, 3.6]) for (const s of [-1.4, 1.4]) wheel(s, lz, 0.8);
      } else {
        // トーイングトラクタ / フォークリフト
        batch.box(M.metalWorn, x, 1.5, z, 2.4, 2.0, 4.2, ry, { color: body });
        batch.box(M.frame, ...[F(0, 0)[0], 3.4, F(0, 0)[1]], 2.2, 0.2, 2.2, ry);
        for (const s of [-1.1, 1.1]) for (const lz of [-1.4, 1.4]) wheel(s, lz, 0.6);
        batch.box(EM.amber, ...[F(0, 0)[0], 3.7, F(0, 0)[1]], 0.4, 0.4, 0.4, ry);
        // マスト
        for (const s of [-0.7, 0.7]) batch.box(M.rusted, ...[F(s, 2.3)[0], 3.0, F(s, 2.3)[1]], 0.3, 6.0, 0.3, ry);
      }
    }

    /** 現場事務所 / 資材ヤードの小物 */
    function siteClutter(x, z, ry) {
      const cos = Math.cos(ry), sin = Math.sin(ry);
      const F = (lx, lz) => [x + lx * cos + lz * sin, z - lx * sin + lz * cos];
      const pick = rng();
      if (pick < 0.28) {
        // 現場ハウス（ドアと窓で人スケール）
        const st = 1 + (rng() * 2 | 0);
        for (let k = 0; k < st; k++) {
          batch.box(M.metalWorn, x, 1.5 + k * 3.1, z, 12.2, 2.9, 3.0, ry,
            { shadow: k === st - 1, color: new THREE.Color(0.82, 0.82, 0.78) });
          batch.box(M.armorDark, ...[F(-3.5, 1.6)[0], 1.2 + k * 3.1, F(-3.5, 1.6)[1]], 1.0, 2.2, 0.3, ry,
            { color: new THREE.Color(0.3, 0.3, 0.32) });
          batch.box(EM.warmWindow, ...[F(1.5, 1.6)[0], 2.0 + k * 3.1, F(1.5, 1.6)[1]], 3.4, 1.2, 0.3, ry,
            { color: new THREE.Color(0.85, 0.68, 0.38) });
        }
        // 外階段
        batch.beam(M.grate, ...[F(-3.5, 3.4)[0], 0.1, F(-3.5, 3.4)[1], F(-3.5, 1.8)[0], 1.0 + (st - 1) * 3.1, F(-3.5, 1.8)[1]], 1.4, 0.3);
      } else if (pick < 0.46) {
        // 足場
        const W = rng.range(14, 26), H = rng.range(10, 22), D = rng.range(6, 10);
        const nx = Math.round(W / 3), ny = Math.round(H / 2.6);
        for (let i = 0; i <= nx; i++) {
          for (const s of [-1, 1]) {
            const [px, pz] = F(-W / 2 + i * (W / nx), s * D / 2);
            batch.cyl(M.frame, px, H / 2, pz, 0.2, H, 5);
          }
        }
        for (let j = 1; j <= ny; j++) {
          const yy = j * (H / ny);
          for (const s of [-1, 1]) {
            const [ax, az] = F(-W / 2, s * D / 2), [bx, bz] = F(W / 2, s * D / 2);
            batch.beam(M.frame, ax, yy, az, bx, yy, bz, 0.18, 0.18);
            if (j % 2 === 0) batch.beam(M.grate, ax, yy + 0.2, az, bx, yy + 0.2, bz, 2.2, 0.25);
          }
          // 筋交い
          const [ax, az] = F(-W / 2, D / 2), [bx, bz] = F(W / 2, D / 2);
          batch.strut(M.frame, ax, yy - H / ny, az, bx, yy, bz, 0.13, 4);
        }
      } else if (pick < 0.60) {
        // ガスボンベ架 + ドラム缶
        for (let k = 0; k < 8; k++) {
          const [px, pz] = F(-3.5 + (k % 4) * 2.4, (k > 3 ? 1.4 : 0));
          batch.cyl(M.metalWorn, px, 1.3, pz, 0.45, 2.6, 8,
            { color: k % 3 === 0 ? new THREE.Color(1.2, 0.5, 0.4) : new THREE.Color(0.5, 0.62, 0.72) });
        }
        batch.box(M.frame, x, 1.4, z, 11, 0.2, 4.4, ry);
        batch.box(M.frame, x, 2.6, z, 11, 0.2, 4.4, ry);
        for (let k = 0; k < 5; k++) {
          const [px, pz] = F(rng.range(-8, 8), rng.range(-7, -3));
          batch.cyl(M.rusted, px, 0.85, pz, 0.62, 1.7, 10,
            { color: new THREE.Color(rng.range(0.5, 1.1), rng.range(0.35, 0.7), 0.3) });
        }
      } else if (pick < 0.74) {
        // スキップ / 廃材
        batch.boxE(M.rusted, x, 1.6, z, 8.6, 3.2, 4.0, 0, ry, 0.03, { color: new THREE.Color(0.52, 0.46, 0.42) });
        for (let k = 0; k < 5; k++) {
          const s = rng.range(0.6, 1.8);
          batch.boxE(M.concreteStained, x + rng.range(-3, 3), 3.2 + rng() * 1.2, z + rng.range(-1.4, 1.4),
            s * 1.6, s * 0.6, s * 1.2, rng.range(-0.5, 0.5), rng() * TAU, rng.range(-0.5, 0.5));
        }
      } else if (pick < 0.88) {
        // ケーブルドラム + ホースリール
        for (let k = 0; k < 3; k++) {
          const [px, pz] = F(-4 + k * 4, rng.range(-2, 2));
          const r = rng.range(1.6, 2.6);
          batch.cyl(M.rusted, px, r, pz, r, 2.2, 12, { ry: Math.PI / 2, color: new THREE.Color(0.62, 0.5, 0.38) });
        }
      } else {
        // 資材（H 鋼 / 鋼管の束）
        for (let k = 0; k < 6; k++) {
          const [ax, az] = F(-9, -1.5 + (k % 3) * 1.5);
          const [bx, bz] = F(9, -1.5 + (k % 3) * 1.5);
          batch.strut(M.rusted, ax, 0.7 + ((k / 3) | 0) * 1.4, az, bx, 0.7 + ((k / 3) | 0) * 1.4, bz, 0.65, 6,
            { color: new THREE.Color(0.74, 0.66, 0.56) });
        }
        batch.box(M.frame, x, 0.25, z, 20, 0.5, 6, ry);
      }
    }

    /** 投光柱（14〜24 m。人スケールと夜景のアクセント） */
    function floodMast(x, z, a, h) {
      batch.cyl(M.frame, x, h / 2, z, 0.55, h, 8, { color: new THREE.Color(0.8, 0.8, 0.82) });
      batch.box(M.concrete, x, 0.9, z, 3.0, 1.8, 3.0, a);
      batch.box(M.metalWorn, x, h + 0.9, z, 6.0, 1.6, 1.8, -a);
      for (let k = 0; k < 3; k++) {
        batch.box(EM.flood, x + Math.cos(a + Math.PI) * 1.0 + Math.cos(-a) * (k - 1) * 2.0, h + 0.9,
          z + Math.sin(a + Math.PI) * 1.0 - Math.sin(-a) * (k - 1) * 2.0, 1.7, 1.2, 0.5, -a);
      }
      // 昇降用ステップ
      for (let k = 1; k * 2.4 < h; k++) batch.box(M.frame, x, k * 2.4, z, 1.2, 0.14, 0.14, a + k * 0.6);
    }

    // --- 配置 ------------------------------------------------------------
    // 1) パイプラック網
    let racks = 0;
    for (let t = 0; t < 260 && racks < 7; t++) {
      const a = rng() * TAU, d = rng.range(300, 780);
      const x0 = Math.cos(a) * d, z0 = Math.sin(a) * d;
      const dir = rng() * TAU, len = rng.range(120, 280);
      const x1 = x0 + Math.cos(dir) * len, z1 = z0 + Math.sin(dir) * len;
      if (!lineFree(x0, z0, x1, z1, 16)) continue;
      pipeRack(x0, z0, x1, z1, 2 + (rng() * 3 | 0), rng.range(7, 12));
      racks++;
    }
    // 2) コンベアギャラリー（互いに交差させない：空中で貫通すると嘘になる）
    const galSegs = [];
    const segCross = (a, b, c, d) => {
      const s1x = b[0] - a[0], s1z = b[1] - a[1], s2x = d[0] - c[0], s2z = d[1] - c[1];
      const den = -s2x * s1z + s1x * s2z;
      if (Math.abs(den) < 1e-6) return false;
      const s = (-s1z * (a[0] - c[0]) + s1x * (a[1] - c[1])) / den;
      const u = (s2x * (a[1] - c[1]) - s2z * (a[0] - c[0])) / den;
      return s >= -0.05 && s <= 1.05 && u >= -0.05 && u <= 1.05;
    };
    let gals = 0;
    for (let t = 0; t < 260 && gals < 4; t++) {
      const a = rng() * TAU, d = rng.range(320, 720);
      const x0 = Math.cos(a) * d, z0 = Math.sin(a) * d;
      const dir = rng() * TAU, len = rng.range(160, 320);
      const x1 = x0 + Math.cos(dir) * len, z1 = z0 + Math.sin(dir) * len;
      if (!lineFree(x0, z0, x1, z1, 24)) continue;
      let cross = false;
      for (const g of galSegs) if (segCross([x0, z0], [x1, z1], g[0], g[1])) { cross = true; break; }
      if (cross) continue;
      galSegs.push([[x0, z0], [x1, z1]]);
      conveyorGallery(x0, z0, x1, z1, rng.range(26, 40));
      gals++;
    }
    // 3) サイロ群
    let silos = 0;
    for (let t = 0; t < 200 && silos < 4; t++) {
      const sp = findSpot(46, 40, 300, 860);
      if (!sp) continue;
      siloCluster(sp[0], sp[1], rng() * TAU, 3 + (rng() * 4 | 0));
      blockCircle(sp[0], sp[1], 48);
      silos++;
    }
    // 4) 変電ヤード
    let yardsN = 0;
    for (let t = 0; t < 200 && yardsN < 3; t++) {
      const sp = findSpot(58, 40, 300, 880);
      if (!sp) continue;
      switchyard(sp[0], sp[1], rng() * TAU);
      yardsN++;
    }
    // 5) 資材ヤード（金網で囲った区画）
    let lots = 0;
    for (let t = 0; t < 240 && lots < 6; t++) {
      const sp = findSpot(52, 40, 290, 940);
      if (!sp) continue;
      const [lx, lz] = sp;
      const ry = rng() * TAU;
      const W = rng.range(60, 110), D = rng.range(44, 80);
      batch.decal(roadMat, lx, 0.16, lz, W, D, ry);
      fenceRect(lx, lz, W, D, ry);
      const cos = Math.cos(ry), sin = Math.sin(ry);
      const nItems = 4 + (rng() * 5 | 0);
      for (let k = 0; k < nItems; k++) {
        const ox = rng.range(-0.36, 0.36) * W, oz = rng.range(-0.34, 0.34) * D;
        siteClutter(lx + ox * cos + oz * sin, lz - ox * sin + oz * cos, ry + rng.range(-0.4, 0.4));
      }
      for (let k = 0; k < 3; k++) {
        const ox = rng.range(-0.38, 0.38) * W, oz = rng.range(-0.36, 0.36) * D;
        vehicle(lx + ox * cos + oz * sin, lz - ox * sin + oz * cos, ry + rng.range(-0.5, 0.5), (rng() * 3) | 0);
      }
      floodMast(lx + (W / 2 - 4) * cos, lz - (W / 2 - 4) * sin, ry, rng.range(15, 22));
      blockCircle(lx, lz, Math.max(W, D) * 0.55);
      lots++;
    }
    // 6) 単発の小物・車両。[worst-first review] このループが「隙間を全部
    //    埋める」ことで、密集ヤードと空アスファルトの対比を消してしまい
    //    「等間隔の孤立クラッター」を作っていた主因。試行回数を約 4 割減らし、
    //    genuinely empty な舗装を残す。
    for (let t = 0; t < 2000; t++) {
      const a = rng() * TAU, d = 268 + Math.pow(rng(), 1.7) * 760;
      const x = Math.cos(a) * d, z = Math.sin(a) * d;
      if (!freeAt(x, z, 9)) continue;
      const k = rng();
      if (k < 0.42) siteClutter(x, z, rng() * TAU);
      else if (k < 0.66) vehicle(x, z, rng() * TAU, (rng() * 3) | 0);
      else if (k < 0.80) floodMast(x, z, rng() * TAU, rng.range(14, 24));
      else {
        // 独立した金網フェンス（境界を感じさせる）
        const ry = rng() * TAU, len = rng.range(50, 140);
        const n = Math.max(2, Math.round(len / 24));
        for (let i = 0; i < n; i++) {
          const off = (i + 0.5 - n / 2) * (len / n);
          const px = x + Math.cos(ry) * off, pz = z - Math.sin(ry) * off;
          batch.box(fenceMat, px, 2.5, pz, 0.12, 4.6, len / n, ry);
          batch.box(M.frame, px, 4.9, pz, 0.22, 0.22, len / n, ry);
          batch.cyl(M.frame, px + Math.cos(ry) * len / n / 2, 2.6, pz - Math.sin(ry) * len / n / 2, 0.16, 5.4, 5);
        }
      }
    }
    // 7) アリーナ床にも数台だけ置いてスケールを直接比較させる
    for (let k = 0; k < 9; k++) {
      const a = (k / 9) * TAU + 0.7;
      const d = 150 + (k % 3) * 34;
      vehicle(Math.cos(a) * d, Math.sin(a) * d, a + 1.2, (rng() * 3) | 0);
    }
    for (let k = 0; k < 12; k++) {
      const a = (k / 12) * TAU + 0.2;
      const d = ARENA_R - rng.range(30, 90);
      floodMast(Math.cos(a) * d, Math.sin(a) * d, a + Math.PI, rng.range(13, 18));
    }

    // ---------------------------------------------------------------------
    // 8) 近景（アリーナ床）の使い込み感
    //    プレイヤーが最も長く見る面なので、油だまり・瓦礫・轍を集中させる。
    // ---------------------------------------------------------------------
    const oilMat = new THREE.MeshBasicMaterial({
      map: blobTex, color: 0x0a0b0d, transparent: true, opacity: 0.62, depthWrite: false, fog: true,
    });
    const grimeMat = new THREE.MeshBasicMaterial({
      map: blobTex, color: 0x2b2620, transparent: true, opacity: 0.34, depthWrite: false, fog: true,
    });
    localMaterials.push(oilMat, grimeMat);
    // 油だまり（機材・車両の下に溜まる想定で中心寄りに密）
    for (let i = 0; i < 420; i++) {
      const a = rng() * TAU;
      const d = 24 + Math.pow(rng(), 2.1) * 900;
      const s = rng.range(3, 26) * (d < 260 ? 0.7 : 1);
      batch.decal(rng() < 0.55 ? oilMat : grimeMat,
        Math.cos(a) * d, 0.155, Math.sin(a) * d, s, s * rng.range(0.5, 1.7), rng() * TAU);
    }
    // 通行で磨かれた帯（放射路の轍を床まで延長）
    for (const ra of [-Math.PI / 2, Math.PI / 2, 0, Math.PI, Math.PI * 0.28, Math.PI * 1.24]) {
      for (let i = 0; i < 26; i++) {
        const d = 30 + i * 9;
        for (const s of [-1, 1]) {
          const off = s * rng.range(4, 9);
          batch.decal(grimeMat, Math.cos(ra) * d - Math.sin(ra) * off, 0.16,
            Math.sin(ra) * d + Math.cos(ra) * off, 5.5, 11, -ra);
        }
      }
    }
    // 瓦礫 / 破片（質量のある残骸: 大中小のサイズ階層 + 寄り集まり + 破断面）
    // [rubble_r1] 平たい板 2 種（スラブ片・ねじれ鋼板）の出現率を約 4 割に抑え、
    // 折れた H 鋼を新設。既存の箱/円錐ジオメトリと共有マテリアルのみ使うため
    // draw call は増えない（インスタンス数のみ増加）。配置数（460 箇所）は不変。
    for (let i = 0; i < 460; i++) {
      const a = rng() * TAU;
      const d = 26 + Math.pow(rng(), 1.9) * 950;
      const x = Math.cos(a) * d, z = Math.sin(a) * d;
      const k = rng();
      if (k < 0.14) {
        // 割れたスラブ片: 小さめに抑え、7 割は斜めに立て掛けて休ませる（真上からでも
        // カードに見えない厚みのある破片として読ませる）。破断面に露出鉄筋の小口も追加。
        // [rubble2_r1] 残る「平たい板」の一因だったため、立て掛け比率と傾き下限を引き上げ、
        // 非立て掛け時も厚みを増やしてカード感を抑える。
        const s = rng.range(1.5, 3.4);
        const th = rng.range(0.42, 0.95);
        const leaning = rng() < 0.7;
        const tilt = leaning ? rng.range(0.4, 0.8) * (rng() < 0.5 ? 1 : -1) : rng.range(-0.16, 0.16);
        const y = th * 0.5 * Math.cos(tilt) + s * 0.42 * Math.abs(Math.sin(tilt));
        batch.boxE(M.concreteStained, x, y, z, s, th, s * rng.range(0.5, 1.1),
          tilt, rng() * TAU, rng.range(-0.3, 0.3),
          { color: new THREE.Color(0.86, 0.85, 0.82) });
        batch.boxE(M.rusted, x + Math.cos(tilt) * s * 0.4, y * 0.7 + th * 0.4, z, th * 1.3, th * 1.5, s * 0.28,
          0, rng() * TAU, 0, { color: new THREE.Color(0.6, 0.4, 0.28) });
      } else if (k < 0.40) {
        // コンクリート塊: 大中小の階層（大は稀にして質量差を強調）。半数弱は随伴片を伴い寄り集まる
        const tier = rng();
        const s = tier < 0.12 ? rng.range(3.6, 5.8) : tier < 0.45 ? rng.range(1.8, 3.4) : rng.range(0.8, 1.7);
        batch.boxE(M.concrete, x, s * 0.38, z, s * 1.5, s * (0.75 + rng() * 0.3), s * 1.2,
          rng.range(-0.42, 0.42), rng() * TAU, rng.range(-0.42, 0.42),
          { color: new THREE.Color(1.0, 0.99, 0.96) });
        if (rng() < 0.45) {
          const s2 = s * rng.range(0.32, 0.55);
          batch.boxE(M.concrete, x + rng.range(-s, s) * 0.8, s2 * 0.35, z + rng.range(-s, s) * 0.8,
            s2 * 1.4, s2 * 0.8, s2 * 1.1, rng.range(-0.5, 0.5), rng() * TAU, rng.range(-0.5, 0.5),
            { color: new THREE.Color(0.97, 0.96, 0.92) });
        }
      } else if (k < 0.58) {
        // 鉄筋 / 鋼材の散乱
        const ry = rng() * TAU, len = rng.range(4, 13);
        for (let q = 0; q < 3; q++) {
          const o = (q - 1) * 0.5;
          batch.strut(M.rusted, x + Math.cos(ry) * -len / 2 + o, 0.18, z - Math.sin(ry) * -len / 2,
            x + Math.cos(ry) * len / 2 + o, 0.18, z - Math.sin(ry) * len / 2, 0.16, 4,
            { color: new THREE.Color(0.72, 0.44, 0.28) });
        }
      } else if (k < 0.68) {
        // 折れた H 鋼（ウェブ + フランジ 2 枚で断面のある鋼材として読ませる）
        const ry = rng() * TAU, len = rng.range(3.5, 8);
        const tilt = rng.range(0.12, 0.5) * (rng() < 0.5 ? 1 : -1);
        const y0 = 0.4 + Math.abs(tilt) * len * 0.16;
        batch.boxE(M.rusted, x, y0, z, len, 0.5, 0.9, 0, ry, tilt,
          { color: new THREE.Color(0.68, 0.46, 0.32) });
        for (const s of [-1, 1]) {
          batch.boxE(M.rusted, x + s * 0.42 * Math.cos(tilt), y0, z, len * 0.94, 0.16, 0.9,
            0, ry, tilt, { color: new THREE.Color(0.62, 0.42, 0.3) });
        }
      } else if (k < 0.84) {
        // 砂利・瓦礫の山（裾の小片 + 頂に塊を 1 個載せて積み重なりを作る）
        const s = rng.range(2.6, 6.4);
        batch.cone(M.concreteStained, x, s * 0.3, z, s, s * 0.62, 8,
          { color: new THREE.Color(0.85, 0.83, 0.78) });
        batch.boxE(M.concrete, x + rng.range(-s * 0.3, s * 0.3), s * 0.62, z + rng.range(-s * 0.3, s * 0.3),
          s * 0.6, s * 0.42, s * 0.5, rng.range(-0.4, 0.4), rng() * TAU, rng.range(-0.4, 0.4),
          { color: new THREE.Color(0.95, 0.93, 0.88) });
        for (let q = 0; q < 3; q++) {
          batch.boxE(M.concreteStained, x + rng.range(-s, s), 0.25, z + rng.range(-s, s),
            1.2, 0.4, 1.0, 0, rng() * TAU, 0);
        }
      } else {
        // ねじれた鋼板: 折れ目で 2 枚に割り、片方を明確に立ち上げて「く」の字の
        // 折れ跡として読ませる（2 枚とも寝かせると重なった平板に見えてしまうため）。
        // [rubble2_r1] 従来は両方とも tilt ±0.4rad 止まりで、遠目には 1 枚の平板に
        // 見えていた。片翼の傾きを明確に増やし、折れ目の高さも上げる。
        const w = rng.range(2.6, 6.6), d2 = rng.range(2, 5.5), ry = rng() * TAU;
        const foldUp = rng.range(0.55, 1.0) * (rng() < 0.5 ? 1 : -1);
        batch.boxE(M.rusted, x - Math.cos(ry) * w * 0.22, 0.4, z + Math.sin(ry) * w * 0.22,
          w * 0.5, rng.range(0.32, 0.58), d2, rng.range(-0.25, 0.25), ry, rng.range(-0.5, 0.5),
          { color: new THREE.Color(0.78, 0.52, 0.34) });
        batch.boxE(M.rusted, x + Math.cos(ry) * w * 0.22, 0.55 + Math.abs(foldUp) * w * 0.22, z - Math.sin(ry) * w * 0.22,
          w * 0.5, rng.range(0.32, 0.62), d2 * 0.94, foldUp, ry, rng.range(-0.5, 0.5),
          { color: new THREE.Color(0.72, 0.48, 0.32) });
      }
    }
    // アリーナ外縁の作業エリア（機材と人スケールの手がかりを密に置く）
    for (let k = 0; k < 26; k++) {
      const a = (k / 26) * TAU + 0.13;
      const d = ARENA_R - rng.range(6, 46);
      const x = Math.cos(a) * d, z = Math.sin(a) * d;
      siteClutter(x, z, -a + rng.range(-0.4, 0.4));
      if (k % 3 === 0) vehicle(x + Math.cos(a) * 16, z + Math.sin(a) * 16, -a, (rng() * 3) | 0);
      // 電源ケーブルの這わせ
      const ry = -a + rng.range(-0.6, 0.6);
      for (let q = 0; q < 3; q++) {
        const off = (q - 1) * 0.6;
        batch.strut(M.armorDark, x + Math.cos(ry) * -14, 0.22 + off * 0.1, z - Math.sin(ry) * -14,
          x + Math.cos(ry) * 14, 0.22 + off * 0.1, z - Math.sin(ry) * 14, 0.14, 4);
      }
    }
    // 瓦礫だまり（均一な散布ではなく「溜まる場所」を作る）
    // [rubble_r1] 大きな崩れた壁片（アンカー）をほぼ必須にし、その脇に中片を
    // 寄り掛からせて「単体で転がる」のではなく積み重なって見えるようにする。
    for (let c = 0; c < 46; c++) {
      const ca = rng() * TAU, cd = 40 + Math.pow(rng(), 1.5) * 900;
      const ccx = Math.cos(ca) * cd, ccz = Math.sin(ca) * cd;
      const R = rng.range(10, 34);
      // 下地の土砂
      batch.decal(grimeMat, ccx, 0.165, ccz, R * 2.4, R * 2.0, rng() * TAU);
      const n = 12 + (rng() * 22 | 0);
      for (let i = 0; i < n; i++) {
        const a = rng() * TAU, r0 = Math.pow(rng(), 0.6) * R;
        const x = ccx + Math.cos(a) * r0, z = ccz + Math.sin(a) * r0;
        const s = rng.range(0.7, 3.2) * (1 - r0 / R * 0.5);
        if (rng() < 0.58) {
          // [rubble2_r1] だまりの主要片。人数(46 山 × 最大 34 個)が多く、旧来の
          // s*1.7 x s*0.7 x s*1.3・傾き ±0.5rad はクラスタで見ると「平たいタン色の板の山」に
          // 読めていた（既存の瓦礫/破片ループの平たい板 2 種とは別系統で、CP19 は未着手だった）。
          // 幅を詰めて厚みを増し、半数は 0.4rad 超で明確に立て掛けて休ませる。
          const leaning = rng() < 0.5;
          const tiltX = leaning ? rng.range(0.4, 0.85) * (rng() < 0.5 ? 1 : -1) : rng.range(-0.22, 0.22);
          const tiltZ = leaning ? rng.range(-0.35, 0.35) : rng.range(-0.22, 0.22);
          batch.boxE(M.concreteStained, x, s * 0.5, z, s * 1.35, s * 0.95, s * 1.05,
            tiltX, rng() * TAU, tiltZ,
            { color: new THREE.Color(0.95, 0.94, 0.9) });
        } else if (rng() < 0.8) {
          batch.strut(M.rusted, x - 1.5, 0.2, z, x + rng.range(2, 6), 0.2, z + rng.range(-3, 3), 0.15, 4,
            { color: new THREE.Color(0.72, 0.44, 0.28) });
        } else {
          // 小片が寄り重なった対（単体の平たい板ではなく厚みのある積み重なりとして読ませる）
          const s2 = s * 0.62, oa = rng() * TAU;
          batch.boxE(M.concreteStained, x, s2 * 0.42, z, s2 * 1.3, s2 * 0.85, s2 * 1.0,
            rng.range(-0.4, 0.4), oa, rng.range(-0.4, 0.4),
            { color: new THREE.Color(0.93, 0.92, 0.87) });
          batch.boxE(M.concrete, x + Math.cos(oa) * s2 * 0.9, s2 * 0.32, z + Math.sin(oa) * s2 * 0.9,
            s2 * 0.8, s2 * 0.65, s2 * 0.7, rng.range(-0.5, 0.5), rng() * TAU, rng.range(-0.5, 0.5),
            { color: new THREE.Color(0.97, 0.96, 0.92) });
        }
      }
      // 崩れた壁片（アンカー塊。山の大きさに応じてスケールし、大半のだまりに 1 個は置く）
      if (rng() < 0.8) {
        const aw = R * rng.range(0.3, 0.5), ah = rng.range(2.2, 3.6), ad = R * rng.range(0.16, 0.3);
        const ax = ccx + rng.range(-R * 0.6, R * 0.6), az = ccz + rng.range(-R * 0.6, R * 0.6);
        const arz = rng.range(-0.25, 0.25);
        batch.boxE(M.concrete, ax, ah * 0.5, az, aw, ah, ad, arz, rng() * TAU, rng.range(-0.2, 0.2),
          { shadow: true, color: new THREE.Color(1.0, 0.99, 0.95) });
        // 脇に寄り掛かる中片（積み重なりを作る）
        for (let q = 0; q < 2; q++) {
          const s2 = rng.range(1.1, 2.4);
          const off = aw * 0.5 + s2 * 0.6;
          const oa = rng() * TAU;
          batch.boxE(M.concreteStained, ax + Math.cos(oa) * off, s2 * 0.4, az + Math.sin(oa) * off,
            s2 * 1.5, s2 * 0.8, s2 * 1.1, rng.range(-0.5, 0.5), rng() * TAU, rng.range(-0.35, 0.6),
            { color: new THREE.Color(0.92, 0.9, 0.86) });
        }
      }
    }
    // 着弾痕（放射状の飛散を伴うクレーター）
    for (let c = 0; c < 30; c++) {
      const ca = rng() * TAU, cd = 60 + Math.pow(rng(), 1.4) * 700;
      const x = Math.cos(ca) * cd, z = Math.sin(ca) * cd;
      const R = rng.range(4, 13);
      batch.decal(oilMat, x, 0.168, z, R * 2.2, R * 2.2, rng() * TAU);
      for (let i = 0; i < 10; i++) {
        const a = rng() * TAU, r0 = R * rng.range(0.9, 2.6);
        batch.decal(grimeMat, x + Math.cos(a) * r0, 0.163, z + Math.sin(a) * r0,
          1.6, r0 * 0.8, -a);
      }
      // 縁のめくれ
      for (let i = 0; i < 7; i++) {
        const a = (i / 7) * TAU + rng.range(-0.3, 0.3);
        batch.boxE(M.concreteStained, x + Math.cos(a) * R * 0.9, 0.5, z + Math.sin(a) * R * 0.9,
          R * 0.5, 0.9, R * 0.35, rng.range(-0.5, -0.15), -a, 0,
          { color: new THREE.Color(0.9, 0.88, 0.85) });
      }
    }
    // 床の機材パッド（黄枠 + 縁石）
    for (let k = 0; k < 14; k++) {
      const a = rng() * TAU, d = rng.range(70, 235);
      const x = Math.cos(a) * d, z = Math.sin(a) * d, ry = rng() * TAU;
      const W = rng.range(16, 30), D = rng.range(12, 22);
      batch.decal(roadMat, x, 0.17, z, W, D, ry);
      for (const s of [-1, 1]) {
        batch.box(M.hazard, x + Math.cos(ry) * s * W / 2, 0.28, z - Math.sin(ry) * s * W / 2, 0.8, 0.5, D, ry);
        batch.box(M.hazard, x + Math.sin(ry) * s * D / 2, 0.28, z + Math.cos(ry) * s * D / 2, W, 0.5, 0.8, ry);
      }
      // 係留リング
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
        batch.cyl(M.frame, x + sx * W * 0.3 * Math.cos(ry) + sz * D * 0.3 * Math.sin(ry), 0.3,
          z - sx * W * 0.3 * Math.sin(ry) + sz * D * 0.3 * Math.cos(ry), 0.5, 0.4, 6);
      }
    }
  }

  // =========================================================================
  // 15. 遠景スカイライン
  // =========================================================================
  {
    const rings = [
      { r0: 1250, r1: 1650, n: 110, h0: 60, h1: 210, c0: 0.040, c1: 0.085 },
      { r0: 1750, r1: 2400, n: 130, h0: 90, h1: 340, c0: 0.075, c1: 0.145 },
      { r0: 2500, r1: 3300, n: 105, h0: 130, h1: 470, c0: 0.14, c1: 0.24 },
    ];
    const skyBatch = new Batcher();
    for (const ring of rings) {
      for (let i = 0; i < ring.n; i++) {
        const a = (i / ring.n) * TAU + rng.range(-0.02, 0.02);
        const d = rng.range(ring.r0, ring.r1);
        const x = Math.cos(a) * d, z = Math.sin(a) * d;
        const h = rng.range(ring.h0, ring.h1) * (0.55 + rng() * 0.85);
        const w = rng.range(50, 200), dd = rng.range(50, 180);
        const t = rng();
        const v = lerp(ring.c0, ring.c1, t) * rng.range(0.82, 1.2);
        const col = new THREE.Color(v * 0.94, v * 0.99, v * 1.10);
        const kind = rng();
        // [facade_r1] スラブ 1 種に偏っていた輪郭の語彙を 6 種に拡張。
        // 「段状にすぼまる塔」と「対角ブレースの産業トラス」を新設し、
        // 冷却塔・ガントリーは温存。ただしこれは主戦場の外（半径 1250m〜）の
        // 背景装飾で、80〜150m 帯のランドマーク階層やコライダーには一切関与しない。
        if (kind < 0.32) {
          // スラブ棟（頂部の付帯構造はそのまま）
          skyBatch.box(skylineMat, x, h / 2, z, w, h, dd, a + rng.range(-0.5, 0.5), { color: col });
          if (rng() < 0.4) skyBatch.box(skylineMat, x, h + h * 0.13, z, w * 0.55, h * 0.26, dd * 0.55, a, { color: col });
          if (rng() < 0.25) skyBatch.cyl(skylineMat, x, h + h * 0.22, z, 2.5, h * 0.44, 6, { color: col });
        } else if (kind < 0.50) {
          // 段状にすぼまる塔（先端にマスト）: AC4 都市に多い、上に行くほど
          // テーパーするタワーのシルエット。3〜4 段。
          const tiers = 3 + ((rng() * 2) | 0);
          let cw = w, cdz = dd, cy = 0;
          const tierH = h / tiers;
          for (let ti = 0; ti < tiers; ti++) {
            const th = tierH * rng.range(0.85, 1.2);
            skyBatch.box(skylineMat, x, cy + th / 2, z, cw, th, cdz, a, { color: col });
            cy += th;
            cw *= rng.range(0.64, 0.80); cdz *= rng.range(0.64, 0.80);
          }
          skyBatch.cyl(skylineMat, x, cy + h * 0.09, z, Math.max(1.6, cw * 0.16), h * 0.18, 6, { color: col });
        } else if (kind < 0.64) {
          // 煙突群
          for (let k = 0; k < 2 + (rng() * 3 | 0); k++) {
            skyBatch.cyl(skylineMat, x + rng.range(-40, 40), h * 0.55, z + rng.range(-40, 40),
              rng.range(6, 16), h * 1.1, 10, { color: col });
          }
          skyBatch.box(skylineMat, x, h * 0.16, z, w, h * 0.32, dd, a, { color: col });
        } else if (kind < 0.78) {
          // 産業トラス / フレアスタック（対角ブレースで組んだ 4 本脚 + 頂部の炎口）
          const legR = Math.max(2, w * 0.05);
          const halfX = w * 0.42, halfZ = dd * 0.42;
          const legs = [[-halfX, -halfZ], [halfX, -halfZ], [-halfX, halfZ], [halfX, halfZ]];
          for (const [lx, lz] of legs) {
            skyBatch.cyl(skylineMat, x + lx, h / 2, z + lz, legR, h, 6, { color: col });
          }
          const braceLevels = 3 + ((rng() * 2) | 0);
          for (let bl = 0; bl < braceLevels; bl++) {
            const y0 = (bl / braceLevels) * h, y1 = ((bl + 1) / braceLevels) * h;
            for (const s of [-1, 1]) {
              skyBatch.strut(skylineMat, x - halfX, y0, z + s * halfZ, x + halfX, y1, z + s * halfZ, legR * 0.5, 6, { color: col });
              skyBatch.strut(skylineMat, x + halfX, y0, z + s * halfZ, x - halfX, y1, z + s * halfZ, legR * 0.5, 6, { color: col });
            }
          }
          skyBatch.cone(skylineMat, x, h + 6, z, Math.max(2.5, w * 0.06), 12, 6, { color: col });
        } else if (kind < 0.90) {
          // 冷却塔シルエット
          const cr = rng.range(28, 62);
          skyBatch.cyl(skylineMat, x, h * 0.16, z, cr, h * 0.32, 14, { color: col });
          skyBatch.cyl(skylineMat, x, h * 0.55, z, cr * 0.66, h * 0.48, 14, { color: col });
          skyBatch.cyl(skylineMat, x, h * 0.86, z, cr * 0.72, h * 0.14, 14, { color: col });
        } else {
          // ガントリー / クレーンのシルエット
          const gh = h * 0.9;
          for (const s of [-1, 1]) {
            skyBatch.box(skylineMat, x + s * w * 0.32, gh / 2, z, 9, gh, 9, a, { color: col });
          }
          skyBatch.box(skylineMat, x, gh, z, w * 0.9, 12, 14, a, { color: col });
          skyBatch.box(skylineMat, x + w * 0.5, gh - 6, z, w * 0.5, 7, 9, a, { color: col });
        }
      }
    }
    skyBatch.build(root);
  }

  // =========================================================================
  // 16. ヘイズ（円筒シェル）
  // =========================================================================
  const hazeShells = [];
  {
    const specs = [
      { r: 1250, h: 150, o: 0.10, c: 0x93a5b8, sp: 0.006 },
      { r: 1900, h: 240, o: 0.17, c: 0x9aabbd, sp: -0.004 },
      { r: 2700, h: 380, o: 0.25, c: 0xa4b3c2, sp: 0.0025 },
      { r: 3600, h: 560, o: 0.34, c: 0xaebbc8, sp: -0.0015 },
    ];
    for (const s of specs) {
      const g = new THREE.CylinderGeometry(s.r, s.r, s.h, 48, 1, true);
      const m = new THREE.MeshBasicMaterial({
        map: hazeTex, color: s.c, transparent: true, opacity: s.o,
        depthWrite: false, side: THREE.BackSide, fog: false,
      });
      const mesh = new THREE.Mesh(g, m);
      mesh.position.y = s.h / 2 - 24;
      mesh.renderOrder = 6;
      root.add(mesh);
      hazeShells.push({ mesh, sp: s.sp });
      localMaterials.push(m);
    }
  }

  // =========================================================================
  // 17. 投光器の光芒（安価な錐体）
  // =========================================================================
  {
    const coneMat = new THREE.MeshBasicMaterial({
      color: 0x8098b0, transparent: true, opacity: 0.022,
      depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, fog: true,
    });
    localMaterials.push(coneMat);
    const shaft = new Batcher();
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * TAU + 0.31;
      const x = Math.cos(a) * (ARENA_R + 46), z = Math.sin(a) * (ARENA_R + 46);
      const tx = Math.cos(a) * (ARENA_R - 60), tz = Math.sin(a) * (ARENA_R - 60);
      const dx = tx - x, dz = tz - z, dy = -74;
      const len = Math.hypot(dx, dy, dz);
      _dir.set(dx / len, dy / len, dz / len);
      _q.setFromUnitVectors(UP, _dir.clone().negate());
      _m4.compose(_p.set(x + dx * 0.5, 74 + dy * 0.5, z + dz * 0.5), _q, _sc.set(26, len, 26));
      shaft.raw(CONE(10), coneMat, _m4, null, false);
    }
    shaft.build(root);
  }

  // =========================================================================
  // バッチ確定
  // =========================================================================
  let drawCalls = batch.build(root);
  drawCalls += beacons.build(root);

  // =========================================================================
  // スポーン
  // =========================================================================
  const spawns = { player: null, enemies: [], turrets: [], boss: null };
  spawns.player = new THREE.Vector3(0, 0, -900);

  // 敵: 床 8 + 屋上 6
  const floorSpawns = [];
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * TAU + 0.4;
    const r0 = 110 + (i % 3) * 55;
    floorSpawns.push(new THREE.Vector3(Math.cos(a) * r0, 0, Math.sin(a) * r0));
  }
  // 屋上スポットは中心に近い順に選び、重複を避ける
  roofSpots.sort((a, b) => (a.x * a.x + a.z * a.z) - (b.x * b.x + b.z * b.z));
  const chosenRoofs = [];
  // [AP2] 交戦地点は「上に十分な空きがある広い面」に限る。
  //   ギャラリー橋やパイプライン橋の直下 / 直近だと追従カメラが構造体に埋まる。
  const roofClear = (s) => {
    if (Math.abs(s.x - 210) < 46 && s.y < 92 && s.z > -540 && s.z < 580) return false; // コンベア橋
    if (Math.abs(s.z - BRIDGE.z) < 58 && s.y < BRIDGE.y + 22 && Math.abs(s.x) < BRIDGE.halfSpan + 20) return false;
    for (const t of coolingTowers) if (Math.hypot(s.x - t.x, s.z - t.z) < t.base * 1.15 && s.y < t.h) return false;
    return true;
  };
  for (const s of roofSpots) {
    if (s.y < 12 || s.y > 200) continue;
    if (!roofClear(s)) continue;
    let ok = true;
    for (const c of chosenRoofs) if (c.distanceTo(s) < 150) { ok = false; break; }
    if (ok) chosenRoofs.push(s.clone().setY(s.y + 1));
    if (chosenRoofs.length >= 6) break;
  }
  while (chosenRoofs.length < 6) {
    const a = rng() * TAU;
    chosenRoofs.push(new THREE.Vector3(Math.cos(a) * 300, 40, Math.sin(a) * 300));
  }
  spawns.enemies = floorSpawns.concat(chosenRoofs).slice(0, 14);
  while (spawns.enemies.length < 14) {
    const a = rng() * TAU;
    spawns.enemies.push(new THREE.Vector3(Math.cos(a) * 200, 0, Math.sin(a) * 200));
  }

  // 砲台: 構造物表面 + 外向き法線
  spawns.turrets = turretSpots.slice(0, 6);
  while (spawns.turrets.length < 6) {
    const a = rng() * TAU;
    spawns.turrets.push({
      pos: new THREE.Vector3(Math.cos(a) * (ARENA_R + 40), 30, Math.sin(a) * (ARENA_R + 40)),
      normal: new THREE.Vector3(-Math.cos(a), 0.15, -Math.sin(a)).normalize(),
    });
  }

  // ボス: 反対側の高所（ハンガー屋上の外れ）
  spawns.boss = new THREE.Vector3(80, 150, 760);

  // =========================================================================
  // 更新
  // =========================================================================
  let radarAngle = 0;
  function update(dt, elapsed) {
    beacons.update(elapsed);
    radarAngle += dt * 0.46;
    radar.rotation.y = radarAngle;
    // フレア
    const f = 1 + Math.sin(elapsed * 7.3) * 0.12 + Math.sin(elapsed * 3.1) * 0.09;
    flare.userData.cone.scale.set(11 * f, 26 * (0.85 + f * 0.2), 11 * f);
    flare.userData.core.scale.set(5.2 * f, 16 * (0.9 + f * 0.15), 5.2 * f);
    flare.rotation.y = elapsed * 0.7;
    // ヘイズのドリフト
    for (const h of hazeShells) {
      h.mesh.rotation.y += h.sp * dt;
      h.mesh.updateMatrix();
    }
    // 蒸気
    for (const s of coolingSteam) {
      const t = (elapsed * 0.06 + s.phase) % 1;
      s.sp.position.y = s.base + t * s.amp;
      s.sp.material.opacity = 0.16;
      s.sp.scale.set(s.sc * (1 + t * 0.35), s.sc * 0.75 * (1 + t * 0.3), 1);
    }
  }

  root.matrixAutoUpdate = false;
  root.updateMatrix();

  const api = {
    root,
    colliders,
    ground: { y: 0, radius: 1100 },
    spawns,
    update,
    stats: { drawCalls, instances: batch.count, colliders: colliders.length },
    dispose() {
      for (const m of localMaterials) m.dispose();
      for (const t of localTextures) t.dispose();
    },
  };
  return api;
}
