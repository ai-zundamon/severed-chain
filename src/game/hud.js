/**
 * HUD。2D キャンバスに直接描く。
 *
 * 設計方針（AC4 / fA のコクピット HUD）:
 *  - 線は細く、角は「直角ブラケット」と「面取り」。丸角は使わない。
 *  - 情報の階層は AP > EN > ロックオン > 弾薬 / レーダー > 補助情報。
 *  - ゲージは塗りつぶしではなく「セグメント」。目盛りとノッチで機械的に見せる。
 *  - 走査線・微細なフリッカ・色収差で「投影された表示」に見せる。
 *
 * レイアウトは _computeLayout() の 1 パスで全矩形を確定させる。
 * 各要素は互いの矩形から相対配置されるため、どのアスペクト比でも重ならない。
 */

import * as THREE from 'three';
import { clamp, clamp01, damp, formatTime } from '../core/util.js';

// ---- パレット ----
// アクセントは 2 系統だけ。自機＝シアン、敵性＝アンバーレッド。
// 白は「数値」専用の中立色として使い、色数を増やさない。
const HOSTILE = [255, 138, 64]; // 敵性（レーダー接触・ロック・敵 AP）
const HOSTILE_DEEP = [255, 98, 58]; // 敵性の強調（ボス・クリティカル脈動）
const RGB = {
  cyan: [138, 236, 255],
  cyanDeep: [64, 176, 210],
  white: [228, 242, 252],
  // 以下は互換のためのエイリアス。実体は 2 アクセントのみ。
  red: HOSTILE_DEEP,
  amber: HOSTILE,
  orange: HOSTILE,
  green: [138, 236, 255],
  ink: [1, 9, 15],
};
const rgba = (c, a) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;

const CYAN = rgba(RGB.cyan, 0.92);
const CYAN_MID = rgba(RGB.cyan, 0.62);
const CYAN_DIM = rgba(RGB.cyan, 0.46);
const CYAN_FAINT = rgba(RGB.cyan, 0.22);
const WHITE = rgba(RGB.white, 0.94);
const RED = rgba(RGB.red, 1);
const AMBER = rgba(RGB.amber, 1);
const ORANGE = rgba(RGB.orange, 1);
// 文字の可読性は「ぼかし」ではなく 1px の暗い縁取りだけで確保する
const INK_EDGE = 'rgba(0,6,11,0.80)';

const MONO = '"Consolas","SF Mono","DejaVu Sans Mono","Menlo",monospace';
// 8px を下回ると等幅フォントが潰れて読めなくなるので下限を切る
const font = (px, weight) => `${weight ? weight + ' ' : ''}${Math.max(8, Math.round(px))}px ${MONO}`;

const BULLET_SPEED = 620; // AR-Ω 05 のバレット速度（先読み点の計算に使う）
const RADAR_RANGE = 700;

const _proj = new THREE.Vector3();
const _lead = new THREE.Vector3();

export class HUD {
  constructor(canvas, camera) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.camera = camera;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.time = 0;

    this.warning = null;
    this.warningTimer = 0;
    this.warningDuration = 1;
    this.damageDirs = [];
    this.hitMarker = 0;
    this.killMarker = 0;

    // 遅延追従する「被弾ゴースト」値
    this.apGhost = 1;
    this.enGhost = 1;
    this.bossGhost = 1;
    this.lockFlash = 0;
    this.wasLocked = false;
    this.reticleSize = 160;

    this._resize();
    this._onResize = () => this._resize();
    window.addEventListener('resize', this._onResize);
  }

  // ============================================================ 基盤

  _resize() {
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(320, window.innerWidth);
    const h = Math.max(240, window.innerHeight);
    this.canvas.width = Math.floor(w * this.dpr);
    this.canvas.height = Math.floor(h * this.dpr);
    this.canvas.style.width = w + 'px';
    this.canvas.style.height = h + 'px';
    this.w = w;
    this.h = h;
    this._computeLayout();
    this._buildScanPattern();
  }

  /**
   * 全レイアウト矩形をここで確定させる。
   * 右下は「レーダー → その上に武装」という依存順で積むため、決して衝突しない。
   */
  _computeLayout() {
    const w = this.w;
    const h = this.h;
    // 下限を 0.86 にして、狭い画面でも文字が潰れないようにする
    const s = clamp(Math.min(w / 1600, h / 900), 0.86, 1.30);
    const m = Math.round(22 * s + 10);
    const L = { s, m, w, h, cx: w * 0.5, cy: h * 0.5 };
    L.safe = { x: m, y: m, w: w - m * 2, h: h - m * 2 };

    // --- 右下：レーダー（右下クラスタのアンカー） ---
    const rr = Math.round(clamp(78 * s, 46, 94));
    L.radar = { r: rr, cx: w - m - rr, cy: h - m - rr, top: h - m - rr * 2, left: w - m - rr * 2 };

    // --- 右下：武装（レーダーの真上に積む。これが旧レイアウトの衝突原因だった） ---
    const rowH = Math.round(30 * s);
    const wpBottom = L.radar.top - Math.round(22 * s);
    L.weapons = {
      right: w - m,
      bottom: wpBottom,
      rowH,
      barW: Math.round(clamp(148 * s, 96, 190)),
      top: wpBottom - rowH * 3,
    };
    L.weapons.headerY = L.weapons.top - Math.round(14 * s);

    // --- 右上：速度 / 高度 ---
    L.speed = { right: w - m, top: m + Math.round(8 * s), h: Math.round(84 * s) };
    L.speed.bottom = L.speed.top + L.speed.h;

    // --- 左上：AP（最重要ゲージ） ---
    const apW = Math.round(clamp(302 * s, 188, 384));
    L.ap = {
      x: m,
      y: m + Math.round(6 * s),
      w: apW,
      barH: Math.round(clamp(18 * s, 12, 22)),
    };
    L.ap.numY = L.ap.y + Math.round(38 * s);
    L.ap.barY = L.ap.y + Math.round(60 * s);
    L.ap.bottom = L.ap.barY + L.ap.barH + Math.round(12 * s);

    // --- 左下：システムステータス（静かな補助情報） ---
    L.sys = { x: m, bottom: h - m, w: Math.round(156 * s), lineH: Math.round(13 * s) };

    // --- 下中央：EN ---
    const sideReserve =
      Math.max(rr * 2, L.weapons.barW + Math.round(70 * s), L.sys.w) + m + Math.round(26 * s);
    const enW = Math.round(clamp(Math.min(468 * s, w - sideReserve * 2), 180, 520));
    L.en = { w: enW, h: Math.round(clamp(14 * s, 10, 18)), cx: w * 0.5 };
    L.en.x = Math.round(w * 0.5 - enW * 0.5);
    L.en.y = h - m - L.en.h - Math.round(10 * s);

    // --- 上中央：ミッション / ボス ---
    const centerReserve = m + Math.max(apW, Math.round(150 * s)) + Math.round(26 * s);
    L.centerW = Math.max(220, w - centerReserve * 2);
    L.mission = { cx: w * 0.5, y: m, maxW: L.centerW };
    L.boss = {
      w: Math.round(Math.min(680 * s, L.centerW)),
      y: m + Math.round(92 * s),
      h: Math.round(clamp(8.5 * s, 6, 11)), // 旧比 約半分。アウトラインのみで太さは要らない
    };
    L.boss.x = Math.round(w * 0.5 - L.boss.w * 0.5);

    // --- 画面外インジケータを置く楕円リング（四隅のクラスタを避ける半径） ---
    L.ring = {
      rx: Math.max(w * 0.22, w * 0.5 - (m + 152 * s)),
      ry: Math.max(h * 0.22, h * 0.5 - (m + 132 * s)),
    };

    this.L = L;
  }

  _buildScanPattern() {
    const c = document.createElement('canvas');
    c.width = 1;
    c.height = 4;
    const g = c.getContext('2d');
    g.fillStyle = 'rgba(0,0,0,0.13)';
    g.fillRect(0, 0, 1, 1);
    g.fillStyle = 'rgba(150,235,255,0.022)';
    g.fillRect(0, 2, 1, 1);
    this._scanPattern = this.ctx.createPattern(c, 'repeat');
  }

  showWarning(text, duration = 2.0) {
    this.warning = text;
    this.warningTimer = duration;
    this.warningDuration = duration;
  }

  addDamageDirection(worldPos, playerPos, playerYaw) {
    const dx = worldPos.x - playerPos.x;
    const dz = worldPos.z - playerPos.z;
    // 描画側は「0 = 正面 / 正 = 画面右」で arc を回す（ctx.rotate は時計回り）。
    // 前方が (sin yaw, 0, cos yaw) のとき画面右は (-cos yaw, 0, sin yaw) なので、
    // ワールド方位 atan2(dx, dz) は yaw から引くのではなく **yaw から引かれる側**。
    // 以前は atan2(dx,dz) - yaw で、被弾方向が左右反転していた。
    const angle = playerYaw - Math.atan2(dx, dz);
    this.damageDirs.push({ angle, life: 1.2 });
  }

  // ============================================================ 描画ユーティリティ

  /** 1px 線が dpr 1 / 2 どちらでも滲まないよう半ピクセルに載せる */
  _l(ctx, x1, y1, x2, y2) {
    ctx.moveTo(Math.round(x1) + 0.5, Math.round(y1) + 0.5);
    ctx.lineTo(Math.round(x2) + 0.5, Math.round(y2) + 0.5);
  }

  _rect(ctx, x, y, w, h) {
    const x0 = Math.round(x) + 0.5;
    const y0 = Math.round(y) + 0.5;
    ctx.rect(x0, y0, Math.round(w) - 1, Math.round(h) - 1);
  }

  /** 角括弧。corner が正なら内向きのカギ線を描く */
  _brackets(ctx, x, y, w, h, len, which = 15) {
    ctx.beginPath();
    if (which & 1) {
      this._l(ctx, x, y + len, x, y);
      this._l(ctx, x, y, x + len, y);
    }
    if (which & 2) {
      this._l(ctx, x + w - len, y, x + w, y);
      this._l(ctx, x + w, y, x + w, y + len);
    }
    if (which & 4) {
      this._l(ctx, x, y + h - len, x, y + h);
      this._l(ctx, x, y + h, x + len, y + h);
    }
    if (which & 8) {
      this._l(ctx, x + w - len, y + h, x + w, y + h);
      this._l(ctx, x + w, y + h, x + w, y + h - len);
    }
    ctx.stroke();
  }

  /** 面取り（八角）パス。角の丸みを一切使わずに「機械の枠」を作る */
  _chamferPath(ctx, x, y, w, h, c) {
    const x0 = Math.round(x) + 0.5;
    const y0 = Math.round(y) + 0.5;
    const x1 = x0 + Math.round(w) - 1;
    const y1 = y0 + Math.round(h) - 1;
    ctx.beginPath();
    ctx.moveTo(x0 + c, y0);
    ctx.lineTo(x1 - c, y0);
    ctx.lineTo(x1, y0 + c);
    ctx.lineTo(x1, y1 - c);
    ctx.lineTo(x1 - c, y1);
    ctx.lineTo(x0 + c, y1);
    ctx.lineTo(x0, y1 - c);
    ctx.lineTo(x0, y0 + c);
    ctx.closePath();
  }

  /**
   * 明るい空の上でも HUD が読めるようにする暗幕。
   * 硬い縁が出ないよう、上下は全幅の縦グラデ、四隅は放射グラデだけで作る。
   */
  _drawScrims(ctx, L) {
    const s = L.s;
    const bandT = Math.round(150 * s);
    const bandB = Math.round(150 * s);
    let g = ctx.createLinearGradient(0, 0, 0, bandT);
    g.addColorStop(0, 'rgba(1,9,15,0.34)');
    g.addColorStop(1, 'rgba(1,9,15,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, L.w, bandT);

    g = ctx.createLinearGradient(0, L.h - bandB, 0, L.h);
    g.addColorStop(0, 'rgba(1,9,15,0)');
    g.addColorStop(1, 'rgba(1,9,15,0.36)');
    ctx.fillStyle = g;
    ctx.fillRect(0, L.h - bandB, L.w, bandB);

    const cr = Math.round(300 * s);
    for (const [x, y] of [[0, 0], [L.w, 0], [0, L.h], [L.w, L.h]]) {
      const rg = ctx.createRadialGradient(x, y, 0, x, y, cr);
      rg.addColorStop(0, 'rgba(1,9,15,0.30)');
      rg.addColorStop(1, 'rgba(1,9,15,0)');
      ctx.fillStyle = rg;
      ctx.fillRect(x - cr, y - cr, cr * 2, cr * 2);
    }
  }

  /** 20% 濃度の暗いバッキングプレート。ぼかしは使わない（明るい床の上での可読性用） */
  _plate(ctx, x, y, w, h, a = 0.22) {
    ctx.fillStyle = `rgba(1,9,15,${a})`;
    ctx.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
  }

  /**
   * 文字の塊だけを柔らかく沈める楕円グラデーション。_plate() の矩形は縁が硬く、
   * AP ラベルのように短い文字列の裏に敷くと「カード」に見えてしまうため、
   * 中心から放射状に減衰させて縁を作らない版を用意した（_drawScrims の隅と同じ手法）。
   * ぼかし（shadowBlur）は使わない — グラデーション自体は 1 回の fill で済むので軽い。
   */
  _softScrim(ctx, cx, cy, rx, ry, a = 0.4) {
    rx = Math.max(1, rx);
    ry = Math.max(1, ry);
    const rMax = Math.max(rx, ry);
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, rMax);
    g.addColorStop(0, `rgba(1,9,15,${a})`);
    g.addColorStop(0.62, `rgba(1,9,15,${a * 0.6})`);
    g.addColorStop(1, 'rgba(1,9,15,0)');
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(rx / rMax, ry / rMax);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(0, 0, rMax, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  /**
   * 白飛びした空の上でもヘアラインが読めるようにする二重ストローク。
   * shadowBlur の代わり: 同じパスを「暗い縁取り(太)」→「本色(細)」の順で 2 回なぞるだけなので
   * ラスタライズのぼかしコストが無い。パスを beginPath() した直後、まだ stroke() していない
   * 状態で呼ぶこと（同一パスを消費せず 2 回ストロークできる）。
   */
  _halo(ctx, color, lw = 1) {
    ctx.lineWidth = lw + 1.3;
    ctx.strokeStyle = 'rgba(0,5,9,0.6)';
    ctx.stroke();
    ctx.lineWidth = lw;
    ctx.strokeStyle = color;
    ctx.stroke();
  }

  /**
   * ティックゲージ。塗り面積ではなく「ティックの本数」で値を読ませる。
   * 面塗り・グラデーション・照りは一切使わない。枠はヘアライン 1px。
   * ghost には直前値を渡すと、減った分だけ空ティックが敵性色で残る。
   */
  _tickBar(ctx, x, y, w, h, ratio, opt) {
    const segs = opt.segs || 20;
    const x0 = Math.round(x);
    const y0 = Math.round(y);
    const bw = Math.round(w);
    const bh = Math.max(3, Math.round(h));
    const tw = opt.tickW || (bh >= 9 ? 2 : 1); // ティックは 1〜2px 幅
    const inset = opt.frame === false ? 0 : Math.max(1, Math.round(bh * 0.22));
    const ty = y0 + inset;
    const th = Math.max(1, bh - inset * 2);
    const step = (bw - tw) / Math.max(1, segs - 1);

    const lit = Math.round(ratio * segs);
    const ghostLit = Math.round(clamp01(opt.ghost != null ? opt.ghost : ratio) * segs);

    const on = opt.fill;
    const off = opt.empty || rgba(RGB.cyan, 0.13);
    const ghostCol = opt.ghostColor || null;

    for (let i = 0; i < segs; i++) {
      const px = Math.round(x0 + i * step);
      if (i < lit) ctx.fillStyle = on;
      else if (ghostCol && i < ghostLit) ctx.fillStyle = ghostCol;
      else ctx.fillStyle = off;
      ctx.fillRect(px, ty, tw, th);
    }

    // ヘアライン枠（1px・半ピクセル載せ）
    if (opt.frame !== false) {
      ctx.strokeStyle = opt.frameColor || rgba(RGB.cyan, 0.3);
      ctx.lineWidth = 1;
      ctx.beginPath();
      this._rect(ctx, x0, y0, bw, bh);
      ctx.stroke();
    }
    // 先端のキャレット（読み取りの当たり。塗り面ではなく 1px の縦線）
    if (opt.head && lit > 0 && lit < segs) {
      const hx = Math.round(x0 + (lit - 1) * step + tw);
      ctx.fillStyle = rgba(RGB.white, 0.9);
      ctx.fillRect(hx, y0, 1, bh);
    }
  }

  /**
   * テキスト。ドロップシャドウは使わず、1px の暗い縁取りだけで浮かせる。
   * o.strong を立てると _halo() と同じ思想（同一パスを暗い太パス→通常パスの順で
   * 2 回なぞる）を文字にも適用する。最も明るい空を背負う数少ない要素専用。
   * ラスタライズのぼかしは一切使わないので shadowBlur とはコストも見た目も別物。
   */
  _text(ctx, str, x, y, o) {
    ctx.font = o.font;
    ctx.textAlign = o.align || 'left';
    if (o.edge !== false) {
      ctx.lineJoin = 'round';
      if (o.strong) {
        ctx.lineWidth = 3.6;
        ctx.strokeStyle = 'rgba(0,4,8,0.65)';
        ctx.strokeText(str, x, y);
      }
      ctx.lineWidth = o.strong ? 2.1 : 2;
      ctx.strokeStyle = INK_EDGE;
      ctx.strokeText(str, x, y);
      ctx.lineJoin = 'miter';
      ctx.lineWidth = 1;
    }
    ctx.fillStyle = o.color;
    ctx.fillText(str, x, y);
  }

  /** 字間を空けた小文字組み（AC4 のテクニカルなキャプション用） */
  _track(ctx, str, x, y, o, sp) {
    ctx.font = o.font;
    const gap = sp != null ? sp : 1.5;
    let total = 0;
    for (let i = 0; i < str.length; i++) total += ctx.measureText(str[i]).width + gap;
    total -= gap;
    let cx = x;
    if (o.align === 'center') cx = x - total * 0.5;
    else if (o.align === 'right') cx = x - total;
    const oo = { font: o.font, color: o.color, align: 'left', edge: o.edge };
    for (let i = 0; i < str.length; i++) {
      this._text(ctx, str[i], cx, y, oo);
      cx += ctx.measureText(str[i]).width + gap;
    }
    return total;
  }

  /** maxW に収まるフォントサイズを返す */
  _fitFont(ctx, str, basePx, maxW, weight) {
    let px = basePx;
    for (let i = 0; i < 8; i++) {
      ctx.font = font(px, weight);
      if (ctx.measureText(str).width <= maxW || px <= 8) break;
      px -= 1;
    }
    return px;
  }

  /** 文字間隔を空けた表記（ボス名などの「格」を作る） */
  _spaced(str, sp = ' ') {
    return str.split('').join(sp);
  }

  // ============================================================ メイン

  draw(dt, data) {
    const ctx = this.ctx;
    this.time += dt;
    if (!this.L || this.L.w !== this.w || this.L.h !== this.h) this._computeLayout();
    const L = this.L;

    // 微細なフリッカと稀なグリッチ
    const f = 0.962 + 0.038 * Math.abs(Math.sin(this.time * 6.3) * Math.cos(this.time * 2.1));
    const gp = (this.time * 0.31) % 6.0;
    const glitch = gp < 0.07 ? 1 - gp / 0.07 : 0;
    this.chroma = 0.55 + glitch * 2.4;

    ctx.save();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.w, this.h);
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'miter';
    ctx.textBaseline = 'middle';

    this._drawScrims(ctx, L);
    this._drawScanlines(ctx, glitch);

    ctx.save();
    ctx.globalAlpha = f;
    if (glitch > 0) ctx.translate(Math.round(glitch * 3) - 1, 0);
    // shadowBlur は使わない（重い上に滲んで「投影ガラス」感が失われる）。
    // 明るい空の上での可読性は _text() の 1px 縁取りと _halo() の二重ストロークだけで確保する。

    // 背景クラスタ（暗幕 + フレーム）
    this._drawFrame(ctx, L);

    // 世界に紐づくもの
    this._drawTargetMarkers(ctx, data, L);
    this._drawOffscreenMarkers(ctx, data, L);
    this._drawReticle(ctx, data, L);

    // 固定パネル
    this._drawAP(ctx, data, L, dt);
    this._drawEN(ctx, data, L, dt);
    this._drawWeapons(ctx, data, L);
    this._drawRadar(ctx, data, L);
    this._drawSpeed(ctx, data, L);
    this._drawSystem(ctx, data, L);
    this._drawMission(ctx, data, L);
    if (data.boss && data.boss.active && data.boss.alive) this._drawBossBar(ctx, data, L, dt);

    // 一時的な演出
    this._drawDamageDirections(ctx, L, dt);
    this._drawWarning(ctx, L, dt);
    this._drawMarkers(ctx, L, dt);
    ctx.restore();

    ctx.restore();
  }

  // ============================================================ パーツ

  _drawScanlines(ctx, glitch) {
    if (!this._scanPattern) return;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const dw = this.canvas.width;
    const dh = this.canvas.height;
    ctx.translate(0, Math.floor(this.time * 26) % 4);
    ctx.fillStyle = this._scanPattern;
    ctx.fillRect(0, -4, dw, dh + 8);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    // ゆっくり降りる明るいロールバンド
    const band = ((this.time * 0.13) % 1) * (dh + 260) - 130;
    const g = ctx.createLinearGradient(0, band - 90, 0, band + 90);
    g.addColorStop(0, 'rgba(150,235,255,0)');
    g.addColorStop(0.5, `rgba(150,235,255,${0.016 + glitch * 0.05})`);
    g.addColorStop(1, 'rgba(150,235,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, band - 90, dw, 180);
    ctx.restore();
  }

  _drawFrame(ctx, L) {
    const s = L.s;
    // 外周ブラケット
    ctx.strokeStyle = CYAN_DIM;
    ctx.lineWidth = 1;
    const m = Math.round(L.m * 0.62);
    const len = Math.round(34 * s);
    this._brackets(ctx, m, m, L.w - m * 2, L.h - m * 2, len);

    // 辺の目盛り（画面外インジケータの方位目盛りも兼ねる）
    ctx.strokeStyle = CYAN_FAINT;
    ctx.beginPath();
    for (let i = -4; i <= 4; i++) {
      const x = L.cx + i * Math.round(64 * s);
      const big = i % 2 === 0;
      this._l(ctx, x, m, x, m + (big ? 7 : 4));
      this._l(ctx, x, L.h - m, x, L.h - m - (big ? 7 : 4));
    }
    ctx.stroke();
  }

  // ---- 左上：AP（最重要） ----

  _drawAP(ctx, data, L, dt) {
    const A = L.ap;
    const s = L.s;
    const mech = data.mech;
    const ratio = clamp01(mech.state.apRatio);
    this.apGhost = ratio > this.apGhost ? ratio : damp(this.apGhost, ratio, 2.4, dt);
    const critical = ratio < 0.28;
    const warn = ratio < 0.55;
    const pulse = critical ? 0.6 + 0.4 * Math.sin(this.time * 10) : 1;
    const mainCol = critical ? RGB.red : warn ? RGB.amber : RGB.cyan;
    const apNum = String(Math.max(0, Math.ceil(mech.ap))).padStart(5, '0');
    const apPx = clamp(36 * s, 24, 44);

    // 明るい空の上でラベル/数値が飛ぶ対策：文字の塊だけを柔らかく沈める楕円グラデーション。
    // 矩形の暗幕だと短い文字列の裏では「カード」に見えてしまうため、内容幅で中心を取り
    // 縁のない放射減衰にする（_drawScrims の隅と同じ手法。ぼかしは使わない）。
    ctx.font = font(9 * s);
    const labelContentW = 24 * s + ctx.measureText('ARMOR POINT').width;
    ctx.font = font(apPx, 'bold');
    const numContentW = ctx.measureText(apNum).width + 70 * s; // "/ maxAP" 分の余白込み
    const contentW = Math.max(labelContentW, numContentW);
    const scrimCx = A.x + contentW * 0.5;
    const scrimCy = (A.y + A.numY) * 0.5 + 2 * s;
    this._softScrim(ctx, scrimCx, scrimCy, contentW * 0.5 + 22 * s, (A.numY - A.y) * 0.5 + 22 * s, 0.4);

    // 左の縦アクセント + 上のカギ線
    ctx.strokeStyle = rgba(mainCol, critical ? pulse : 0.85);
    ctx.lineWidth = 1;
    ctx.beginPath();
    this._l(ctx, A.x - 6, A.y - 4, A.x - 6, A.barY + A.barH + 2);
    this._l(ctx, A.x - 6, A.y - 4, A.x + 26 * s, A.y - 4);
    ctx.stroke();
    ctx.fillStyle = rgba(mainCol, critical ? pulse : 0.9);
    ctx.fillRect(A.x - 8, A.y - 4, 3, Math.round(14 * s));

    // ラベル行（strong: 明るい空を背負う最重要ラベルなので二重縁取りを使う）
    this._text(ctx, 'AP', A.x, A.y + 2, {
      font: font(11 * s, 'bold'),
      color: rgba(mainCol, 0.95),
      strong: true,
    });
    this._text(ctx, 'ARMOR POINT', A.x + Math.round(24 * s), A.y + 2, {
      font: font(9 * s),
      color: rgba(RGB.cyan, 0.72),
      strong: true,
    });
    if (critical) {
      this._text(ctx, 'DAMAGE CRITICAL', A.x + A.w, A.y + 2, {
        font: font(9.5 * s, 'bold'),
        color: rgba(RGB.red, pulse),
        align: 'right',
        strong: true,
      });
    } else if (warn) {
      this._text(ctx, 'CAUTION', A.x + A.w, A.y + 2, {
        font: font(9.5 * s),
        color: rgba(RGB.amber, 0.85),
        align: 'right',
        strong: true,
      });
    }

    // 大きな数値（HUD 中で最大の文字。ここが最優先で目に入る）
    this._text(ctx, apNum, A.x, A.numY, {
      font: font(apPx, 'bold'),
      color: critical ? rgba(RGB.red, pulse) : WHITE,
      chroma: this.chroma,
      strong: true,
    });
    // 最大値は数値の右に並べる。バーとは 22px 空けて混み合わせない
    ctx.font = font(apPx, 'bold');
    const numW = ctx.measureText(apNum).width;
    this._text(ctx, `/ ${mech.T.apMax}`, A.x + numW + Math.round(12 * s), A.numY + Math.round(7 * s), {
      font: font(12 * s),
      color: rgba(RGB.cyan, 0.72),
    });

    // セグメントゲージ
    const bx = A.x;
    const by = A.barY;
    const bw = A.w;
    const bh = A.barH;
    ctx.fillStyle = 'rgba(1,9,15,0.5)';
    ctx.fillRect(bx, by, bw, bh);
    this._tickBar(ctx, bx, by, bw, bh, ratio, {
      segs: 26,
      fill: critical ? rgba(RGB.red, pulse) : rgba(RGB.cyan, 0.92),
      empty: rgba(RGB.cyan, 0.11),
      ghost: this.apGhost,
      ghostColor: rgba(RGB.red, 0.5),
      head: true,
      sheen: true,
    });
    // 枠 + 目盛り
    ctx.strokeStyle = rgba(mainCol, 0.55);
    ctx.lineWidth = 1;
    ctx.beginPath();
    this._rect(ctx, bx - 1, by - 1, bw + 2, bh + 2);
    ctx.stroke();
    ctx.strokeStyle = CYAN_MID;
    ctx.beginPath();
    for (let i = 1; i < 4; i++) {
      const gx = bx + (bw * i) / 4;
      this._l(ctx, gx, by + bh + 2, gx, by + bh + 6);
    }
    this._l(ctx, bx, by + bh + 4, bx, by + bh + 8);
    this._l(ctx, bx + bw, by + bh + 4, bx + bw, by + bh + 8);
    ctx.stroke();
  }

  // ---- 下中央：EN ----

  _drawEN(ctx, data, L, dt) {
    const E = L.en;
    const s = L.s;
    const st = data.mech.state;
    const ratio = clamp01(st.enRatio);
    this.enGhost = ratio > this.enGhost ? ratio : damp(this.enGhost, ratio, 3.2, dt);
    const over = st.overheated;
    const low = ratio < 0.25;
    const pulse = over ? 0.5 + 0.5 * Math.sin(this.time * 15) : 1;
    const col = over ? RGB.red : low ? RGB.amber : RGB.cyan;

    const c = Math.round(E.h * 0.5);
    // 枠（面取り）
    ctx.strokeStyle = rgba(col, over ? pulse : 0.62);
    ctx.lineWidth = 1;
    this._chamferPath(ctx, E.x - 3, E.y - 3, E.w + 6, E.h + 6, c);
    ctx.fillStyle = 'rgba(1,9,15,0.42)';
    ctx.fill();
    ctx.stroke();

    this._tickBar(ctx, E.x, E.y, E.w, E.h, ratio, {
      segs: 32,
      fill: over ? rgba(RGB.red, pulse) : low ? rgba(RGB.amber, 0.95) : rgba(RGB.cyan, 0.9),
      empty: rgba(RGB.cyan, 0.1),
      ghost: this.enGhost,
      ghostColor: rgba(RGB.white, 0.16),
      head: true,
      sheen: true,
    });

    // ラベル（左端）と数値（右端）— バーの上に重ねず外に置く
    const lab = over ? 'EN — OVERHEAT' : 'EN';
    this._text(ctx, lab, E.x - 2, E.y - Math.round(11 * s), {
      font: font(10 * s, over ? 'bold' : ''),
      color: over ? rgba(RGB.red, pulse) : CYAN_MID,
    });
    this._text(ctx, String(Math.round(data.mech.en)).padStart(4, '0'), E.x + E.w + 2, E.y - Math.round(11 * s), {
      font: font(10 * s),
      color: CYAN_MID,
      align: 'right',
    });

    // QB のリチャージを下のピップで表現
    const qbReady = clamp01(1 - (data.mech.qbCooldown || 0) / 0.26);
    const pips = 8;
    const pw = Math.round(E.w / (pips * 2));
    ctx.fillStyle = CYAN_FAINT;
    for (let i = 0; i < pips; i++) {
      const px = Math.round(E.x + E.w * 0.5 - (pips * pw * 2 - pw) * 0.5 + i * pw * 2);
      const on = qbReady * pips > i;
      ctx.fillStyle = on ? rgba(RGB.cyan, qbReady >= 1 ? 0.8 : 0.5) : rgba(RGB.cyan, 0.12);
      ctx.fillRect(px, E.y + E.h + Math.round(6 * s), pw, 2);
    }
    this._text(ctx, 'QB', E.x - 2, E.y + E.h + Math.round(7 * s), {
      font: font(8.5 * s),
      color: qbReady >= 1 ? CYAN_MID : rgba(RGB.amber, 0.7),
    });
  }

  // ---- 右下上段：武装 ----

  _drawWeapons(ctx, data, L) {
    const W = L.weapons;
    const s = L.s;
    const st = data.loadout;

    this._text(ctx, 'WEAPON SYSTEM', W.right, W.headerY, {
      font: font(9 * s),
      color: CYAN_DIM,
      align: 'right',
    });
    ctx.strokeStyle = CYAN_FAINT;
    ctx.lineWidth = 1;
    ctx.beginPath();
    this._l(ctx, W.right - W.barW - 46 * s, W.headerY + 7, W.right, W.headerY + 7);
    ctx.stroke();

    const rows = [
      {
        slot: 'R-ARM',
        name: 'AR-05 SHRIKE',
        value: st.reloading ? 'RELOAD' : String(st.rifleAmmo).padStart(3, '0'),
        ready: !st.reloading,
        bar: st.reloading ? st.reloadProgress : st.rifleAmmo / st.rifleMagazine,
        segs: 20,
      },
      {
        slot: 'SHLDR',
        name: 'VM-31',
        value: String(st.missileAmmo).padStart(2, '0'),
        ready: st.missileReady,
        bar: st.missileCooldown,
        segs: 14,
      },
      {
        slot: 'L-ARM',
        name: 'MOONLIGHT',
        value: st.bladeReady ? 'READY' : 'CHARGE',
        ready: st.bladeReady,
        bar: st.bladeReady ? 1 : 0,
        segs: 10,
      },
    ];

    rows.forEach((row, i) => {
      const ry = W.top + i * W.rowH;
      const col = row.ready ? RGB.cyan : RGB.amber;
      // 左のスロット記号
      ctx.fillStyle = rgba(col, row.ready ? 0.85 : 0.6);
      ctx.fillRect(W.right - W.barW - Math.round(44 * s), ry + Math.round(2 * s), 2, Math.round(13 * s));
      this._text(ctx, row.slot, W.right - W.barW - Math.round(38 * s), ry + Math.round(8 * s), {
        font: font(9.5 * s),
        color: CYAN_DIM,
      });
      // 値の実測幅ぶんを空けてから名前を右詰めする（狭い画面での重なりを防ぐ）
      const vFont = font(13 * s, 'bold');
      ctx.font = vFont;
      const vw = ctx.measureText(row.value).width;
      this._text(ctx, row.value, W.right, ry + Math.round(8 * s), {
        font: vFont,
        color: rgba(col, row.ready ? 1 : 0.9),
        align: 'right',
      });
      this._text(ctx, row.name, W.right - vw - Math.round(9 * s), ry + Math.round(8 * s), {
        font: font(9.5 * s),
        color: rgba(RGB.cyan, 0.68),
        align: 'right',
      });
      // 細いセグメントストリップ
      const bx = W.right - W.barW;
      const by = ry + Math.round(16 * s);
      this._tickBar(ctx, bx, by, W.barW, Math.max(2, Math.round(3.2 * s)), clamp01(row.bar), {
        segs: row.segs,
        gap: 1,
        fill: rgba(col, row.ready ? 0.85 : 0.75),
        empty: rgba(RGB.cyan, 0.1),
      });
    });
  }

  // ---- 右下：レーダー ----

  _drawRadar(ctx, data, L) {
    const R = L.radar;
    const r = R.r;
    const s = L.s;
    const yaw = data.cameraYaw;

    ctx.save();
    ctx.translate(Math.round(R.cx) + 0.5, Math.round(R.cy) + 0.5);

    // 背景の暗円
    ctx.fillStyle = 'rgba(1,9,15,0.36)';
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.fill();

    // 視野ウェッジ
    const halfFov = Math.atan(Math.tan((this.camera.fov * Math.PI) / 360) * (this.camera.aspect || 1.6));
    const gw = ctx.createRadialGradient(0, 0, 0, 0, 0, r);
    gw.addColorStop(0, rgba(RGB.cyan, 0.18));
    gw.addColorStop(1, rgba(RGB.cyan, 0));
    ctx.fillStyle = gw;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.arc(0, 0, r, -Math.PI / 2 - halfFov, -Math.PI / 2 + halfFov);
    ctx.closePath();
    ctx.fill();

    // リングと十字
    ctx.lineWidth = 1;
    ctx.strokeStyle = CYAN_MID;
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = CYAN_FAINT;
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.66, 0, Math.PI * 2);
    ctx.moveTo(r * 0.33, 0);
    ctx.arc(0, 0, r * 0.33, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = CYAN_DIM;
    ctx.beginPath();
    this._l(ctx, -r, 0, r, 0);
    this._l(ctx, 0, -r, 0, r);
    ctx.stroke();

    // 方位目盛り（30度刻み、正面だけ長く）
    ctx.strokeStyle = CYAN_MID;
    ctx.beginPath();
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2 - Math.PI / 2;
      const len = i % 3 === 0 ? 7 : 4;
      ctx.moveTo(Math.cos(a) * r, Math.sin(a) * r);
      ctx.lineTo(Math.cos(a) * (r - len), Math.sin(a) * (r - len));
    }
    ctx.stroke();

    // スイープ（残光つき）
    const sweep = (this.time * 1.5) % (Math.PI * 2);
    for (let i = 0; i < 7; i++) {
      const a = sweep - i * 0.09;
      ctx.strokeStyle = rgba(RGB.cyan, 0.34 * (1 - i / 7));
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(Math.sin(a) * r, -Math.cos(a) * r);
      ctx.stroke();
    }

    // 敵ブリップ
    const scale = r / RADAR_RANGE;
    for (const e of data.entities) {
      if (!e.alive || e.faction === 'player' || e.active === false) continue;
      const dx = e.position.x - data.playerPosition.x;
      const dz = e.position.z - data.playerPosition.z;
      // レーダーは「上 = 機体前方 / 右 = 画面右」。
      // 前方 (sin yaw, 0, cos yaw) に対する画面右は (-cos yaw, 0, sin yaw) なので、
      // 各成分はその内積で取る。以前は単純な -yaw 回転で、鏡像になっていた
      // （yaw が 0 / π 付近では左右が逆、±π/2 付近では偶然合う、という状態だった）。
      const rx = -dx * Math.cos(yaw) + dz * Math.sin(yaw);
      const rz = dx * Math.sin(yaw) + dz * Math.cos(yaw);
      let px = rx * scale;
      let py = -rz * scale;
      const d = Math.hypot(px, py);
      const outside = d > r - 4;
      if (outside) {
        px = (px / d) * (r - 4);
        py = (py / d) * (r - 4);
      }
      const isBoss = e.faction === 'boss';
      const isTarget = e === data.target;
      const size = isBoss ? 4.4 : 2.6;
      ctx.fillStyle = isBoss ? RED : outside ? rgba(RGB.orange, 0.45) : rgba(RGB.orange, 0.95);
      ctx.beginPath();
      ctx.moveTo(px, py - size);
      ctx.lineTo(px + size, py);
      ctx.lineTo(px, py + size);
      ctx.lineTo(px - size, py);
      ctx.closePath();
      ctx.fill();
      if (isBoss) {
        ctx.strokeStyle = rgba(RGB.red, 0.5 + 0.4 * Math.sin(this.time * 5));
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(px, py, 7, 0, Math.PI * 2);
        ctx.stroke();
      }
      if (isTarget) {
        ctx.strokeStyle = rgba(RGB.white, 0.8);
        ctx.lineWidth = 1;
        ctx.beginPath();
        this._rect(ctx, px - 5, py - 5, 10, 10);
        ctx.stroke();
      }
    }

    // 自機
    ctx.fillStyle = WHITE;
    ctx.beginPath();
    ctx.moveTo(0, -6);
    ctx.lineTo(4, 4.5);
    ctx.lineTo(0, 2);
    ctx.lineTo(-4, 4.5);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    // 外枠ブラケットとラベル
    ctx.strokeStyle = CYAN_DIM;
    ctx.lineWidth = 1;
    this._brackets(ctx, R.cx - r - 6, R.cy - r - 6, r * 2 + 12, r * 2 + 12, Math.round(13 * s));
    this._text(ctx, `RNG ${RADAR_RANGE}`, R.cx + r + 6, R.cy + r + 1, {
      font: font(8.5 * s),
      color: CYAN_DIM,
      align: 'right',
    });
    this._text(ctx, 'RADAR', R.cx - r - 6, R.cy - r - 12, {
      font: font(9 * s),
      color: CYAN_DIM,
    });
  }

  // ---- 右上：速度 / 高度 ----

  _drawSpeed(ctx, data, L) {
    const s = L.s;
    const mech = data.mech;
    const x = L.speed.right;
    const y = L.speed.top;
    const kph = Math.round(mech.state.speed * 3.6);
    const ob = mech.state.overBoost;

    // AP パネルと同じ理由：明るい空の上でこの数値・ALT が飛ばないよう内容幅の
    // 楕円グラデーションで沈める（矩形の硬い縁は作らない）。
    ctx.font = font(clamp(30 * s, 20, 38), 'bold');
    const kphW = ctx.measureText(String(kph).padStart(4, '0')).width;
    ctx.font = font(12 * s);
    const altW = ctx.measureText('ALT 0000').width;
    const contentW = Math.max(kphW, altW) + 10 * s;
    const scrimTop = y - Math.round(2 * s);
    const scrimBottom = y + Math.round(58 * s);
    this._softScrim(
      ctx,
      x - contentW * 0.5,
      (scrimTop + scrimBottom) * 0.5,
      contentW * 0.5 + 16 * s,
      (scrimBottom - scrimTop) * 0.5 + 10 * s,
      0.4
    );

    this._text(ctx, String(kph).padStart(4, '0'), x, y + Math.round(16 * s), {
      font: font(clamp(30 * s, 20, 38), 'bold'),
      color: ob ? AMBER : WHITE,
      align: 'right',
      chroma: this.chroma,
      strong: true,
    });
    this._text(ctx, 'km/h', x, y + Math.round(35 * s), {
      font: font(9.5 * s),
      color: rgba(RGB.cyan, 0.68),
      align: 'right',
      strong: true,
    });

    // 速度の縦バー（右端に沿わせる）
    const sr = clamp01(mech.state.speedRatio);
    const bx = x + 6;
    const by = y + Math.round(2 * s);
    const bh = Math.round(34 * s);
    ctx.fillStyle = rgba(RGB.cyan, 0.12);
    ctx.fillRect(bx, by, 3, bh);
    ctx.fillStyle = ob ? AMBER : rgba(RGB.cyan, 0.85);
    ctx.fillRect(bx, by + bh * (1 - sr), 3, bh * sr);

    ctx.strokeStyle = CYAN_FAINT;
    ctx.lineWidth = 1;
    ctx.beginPath();
    this._l(ctx, x - Math.round(96 * s), y + Math.round(42 * s), x, y + Math.round(42 * s));
    ctx.stroke();

    this._text(ctx, `ALT ${String(Math.max(0, Math.round(mech.position.y))).padStart(4, '0')}`, x, y + Math.round(54 * s), {
      font: font(12 * s),
      color: CYAN,
      align: 'right',
      strong: true,
    });

    if (ob) {
      const p = 0.6 + 0.4 * Math.sin(this.time * 12);
      const tw = Math.round(96 * s);
      const th = Math.round(16 * s);
      const tx = x - tw;
      const ty = y + Math.round(64 * s);
      ctx.fillStyle = rgba(RGB.amber, 0.16 * p + 0.08);
      this._chamferPath(ctx, tx, ty, tw, th, 4);
      ctx.fill();
      ctx.strokeStyle = rgba(RGB.amber, p);
      ctx.lineWidth = 1;
      ctx.stroke();
      this._text(ctx, 'OVER BOOST', tx + tw * 0.5, ty + th * 0.5, {
        font: font(9.5 * s, 'bold'),
        color: rgba(RGB.amber, p),
        align: 'center',
      });
    }

    // 高速時の側方スピードライン
    const sr2 = mech.state.speedRatio;
    if (sr2 > 0.25) {
      ctx.strokeStyle = rgba(RGB.cyan, (sr2 - 0.25) * 0.3);
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let i = 0; i < 9; i++) {
        const t = (this.time * (2.2 + sr2 * 4) + i * 0.37) % 1;
        const len = 40 + t * 220 * sr2;
        const off = L.w * 0.13 + i * 34 * s;
        const ly = L.cy + (i - 4) * 26 * s;
        ctx.moveTo(L.cx - off - len, ly);
        ctx.lineTo(L.cx - off, ly);
        ctx.moveTo(L.cx + off, ly);
        ctx.lineTo(L.cx + off + len, ly);
      }
      ctx.stroke();
    }
  }

  // ---- 左下：システム ----

  _drawSystem(ctx, data, L) {
    const s = L.s;
    const x = L.sys.x;
    let y = L.sys.bottom - Math.round(4 * s);
    const lh = L.sys.lineH;

    let hostiles = 0;
    for (const e of data.entities) {
      if (e.alive && e.faction !== 'player' && e.active !== false) hostiles++;
    }

    const lines = [
      ['FCS', data.target ? 'TRACK' : 'SCAN', data.target ? RGB.cyan : RGB.cyanDeep],
      ['GEN', data.mech.state.overheated ? 'RECOVER' : 'NOMINAL', data.mech.state.overheated ? RGB.red : RGB.green],
      ['HOSTILE', String(hostiles).padStart(2, '0'), hostiles > 0 ? RGB.orange : RGB.green],
    ];

    for (let i = lines.length - 1; i >= 0; i--) {
      const [k, v, c] = lines[i];
      this._text(ctx, k, x + Math.round(6 * s), y, { font: font(9 * s), color: CYAN_DIM });
      this._text(ctx, v, x + L.sys.w, y, { font: font(9.5 * s), color: rgba(c, 0.9), align: 'right' });
      ctx.fillStyle = rgba(c, 0.75);
      ctx.fillRect(x, y - Math.round(3.5 * s), 2, Math.round(7 * s));
      y -= lh;
    }
    ctx.strokeStyle = CYAN_FAINT;
    ctx.lineWidth = 1;
    ctx.beginPath();
    this._l(ctx, x, y + Math.round(5 * s), x + L.sys.w, y + Math.round(5 * s));
    ctx.stroke();
    this._text(ctx, 'SYSTEM', x, y - Math.round(4 * s), { font: font(9 * s), color: CYAN_DIM });
  }

  // ---- 上中央：ミッション ----

  _drawMission(ctx, data, L) {
    const s = L.s;
    const cx = L.mission.cx;
    const y = L.mission.y;

    this._text(ctx, 'M I S S I O N', cx, y + Math.round(8 * s), {
      font: font(9 * s),
      color: CYAN_DIM,
      align: 'center',
    });

    const txt = String(data.objectiveText || '');
    const px = this._fitFont(ctx, txt, 15 * s, L.mission.maxW, 'bold');
    this._text(ctx, txt, cx, y + Math.round(26 * s), {
      font: font(px, 'bold'),
      color: WHITE,
      align: 'center',
      chroma: this.chroma * 0.7,
    });

    // 区切りの細線（中央から左右へ伸びる）
    const hw = Math.min(L.centerW * 0.5, ctx.measureText(txt).width * 0.5 + 26 * s);
    ctx.strokeStyle = CYAN_FAINT;
    ctx.lineWidth = 1;
    ctx.beginPath();
    this._l(ctx, cx - hw, y + Math.round(38 * s), cx - Math.round(28 * s), y + Math.round(38 * s));
    this._l(ctx, cx + Math.round(28 * s), y + Math.round(38 * s), cx + hw, y + Math.round(38 * s));
    ctx.stroke();

    const urgent = data.timeRemaining < 45;
    const tcol = urgent ? rgba(RGB.red, 0.6 + 0.4 * Math.sin(this.time * 6)) : CYAN;
    this._text(ctx, formatTime(data.timeRemaining), cx, y + Math.round(38 * s), {
      font: font(12 * s, 'bold'),
      color: tcol,
      align: 'center',
    });
  }

  // ---- 上中央：ボスバー ----

  _drawBossBar(ctx, data, L, dt) {
    const B = L.boss;
    const s = L.s;
    const ratio = clamp01(data.boss.hpRatio);
    this.bossGhost = ratio > this.bossGhost ? ratio : damp(this.bossGhost, ratio, 1.6, dt);
    const phase2 = data.boss.phase === 2;
    const p = 0.75 + 0.25 * Math.sin(this.time * 3.2);

    const titleY = B.y - Math.round(14 * s);

    // NEXT タグ — アウトラインのみ。塗りの「格」は要らない、ヘアラインの識別子で十分
    const tagW = Math.round(46 * s);
    const tagH = Math.round(13 * s);
    const tagX = B.x;
    const tagY = titleY - tagH * 0.5;
    ctx.beginPath();
    ctx.moveTo(tagX + 4, tagY);
    ctx.lineTo(tagX + tagW, tagY);
    ctx.lineTo(tagX + tagW - 4, tagY + tagH);
    ctx.lineTo(tagX, tagY + tagH);
    ctx.closePath();
    this._halo(ctx, rgba(RGB.red, 0.75), 1);
    this._text(ctx, 'NEXT', tagX + tagW * 0.5, tagY + tagH * 0.5 + 0.5, {
      font: font(9.5 * s, 'bold'),
      color: rgba(RGB.red, 0.95),
      align: 'center',
    });

    // designation
    this._text(ctx, this._spaced('RAVENOUS'), tagX + tagW + Math.round(12 * s), titleY, {
      font: font(15 * s, 'bold'),
      color: rgba(RGB.white, 0.96),
    });

    // PHASE / AP の読み値は「敵の属性色」ではなく系のニュートラル色（シアン/白）にして、
    // 明るいコンクリートの上でも読めるようにする（赤地に赤文字を避ける）。
    if (phase2) {
      this._text(ctx, '◤ PHASE 02 — OUTPUT RISING', B.x + B.w, titleY, {
        font: font(10 * s, 'bold'),
        color: rgba(RGB.amber, p),
        align: 'right',
      });
    } else {
      this._text(ctx, 'PHASE 01', B.x + B.w, titleY, {
        font: font(11 * s, 'bold'),
        color: rgba(RGB.cyan, 0.85),
        align: 'right',
      });
    }

    // バー本体 — outline-only。塗りの背景プレートは置かず、ティックと枠だけで構成する
    const bossSegs = 28;
    this._tickBar(ctx, B.x, B.y, B.w, B.h, ratio, {
      segs: bossSegs,
      frame: false,
      fill: rgba(RGB.red, 0.95),
      empty: rgba(RGB.red, 0.14),
      ghost: this.bossGhost,
      ghostColor: rgba(RGB.white, 0.6),
    });
    // 面取り枠（アウトラインのみ、フィンは付けない — 半分の高さでは重すぎる）
    ctx.beginPath();
    this._chamferPath(ctx, B.x - 2, B.y - 2, B.w + 4, B.h + 4, Math.round(B.h * 0.4));
    this._halo(ctx, rgba(RGB.red, 0.7), 1);

    // フェーズ境界（50%）のノッチ
    ctx.strokeStyle = rgba(RGB.amber, 0.85);
    ctx.beginPath();
    this._l(ctx, B.x + B.w * 0.5, B.y - 5, B.x + B.w * 0.5, B.y + B.h + 5);
    ctx.stroke();

    // 数値 — 白 / シアンのシステム色のみ。赤は使わない（濃淡地の上での可読性優先）
    const hpY = B.y + B.h + Math.round(11 * s);
    this._text(ctx, 'AP', B.x, hpY, { font: font(9 * s), color: CYAN_DIM });
    this._text(ctx, `${Math.max(0, Math.ceil(data.boss.hp))}`, B.x + Math.round(18 * s), hpY, {
      font: font(11 * s, 'bold'),
      color: rgba(RGB.white, 0.95),
    });
    this._text(ctx, `/ ${data.boss.maxHp}`, B.x + Math.round(74 * s), hpY, {
      font: font(9 * s),
      color: CYAN_MID,
    });
    this._text(ctx, `${Math.round(ratio * 100)}%`, B.x + B.w, hpY, {
      font: font(11 * s, 'bold'),
      color: rgba(RGB.white, 0.92),
      align: 'right',
    });
  }

  // ---- 中央：レティクル（HUD の主役） ----

  _drawReticle(ctx, data, L) {
    const s = L.s;
    const cx = L.cx;
    const cy = L.cy;
    const t = data.target;
    const lock = clamp01(data.lockProgress || 0);
    const locked = lock >= 0.999 && t && t.alive;

    if (locked && !this.wasLocked) this.lockFlash = 1;
    this.wasLocked = !!locked;
    this.lockFlash = Math.max(0, this.lockFlash - 3.4 * 0.016);

    // --- 常設の中央マーカー ---
    ctx.beginPath();
    for (const a of [0, Math.PI * 0.5, Math.PI, Math.PI * 1.5]) {
      const dx = Math.cos(a);
      const dy = Math.sin(a);
      this._l(ctx, cx + dx * 6, cy + dy * 6, cx + dx * 14, cy + dy * 14);
    }
    this._halo(ctx, CYAN, 1);
    ctx.strokeStyle = CYAN_FAINT;
    ctx.beginPath();
    ctx.arc(cx + 0.5, cy + 0.5, 22, 0, Math.PI * 2);
    ctx.stroke();
    // 対角の極小ティック
    ctx.strokeStyle = CYAN_DIM;
    ctx.beginPath();
    for (const a of [Math.PI * 0.25, Math.PI * 0.75, Math.PI * 1.25, Math.PI * 1.75]) {
      const dx = Math.cos(a);
      const dy = Math.sin(a);
      this._l(ctx, cx + dx * 22, cy + dy * 22, cx + dx * 27, cy + dy * 27);
    }
    ctx.stroke();
    ctx.fillStyle = 'rgba(0,5,9,0.55)';
    ctx.fillRect(Math.round(cx) - 2, Math.round(cy) - 2, 4, 4);
    ctx.fillStyle = CYAN;
    ctx.fillRect(Math.round(cx) - 1, Math.round(cy) - 1, 2, 2);

    if (!t || !t.alive) return;

    _proj.copy(t.position).project(this.camera);
    if (_proj.z > 1) return;
    const sx = (_proj.x * 0.5 + 0.5) * L.w;
    const sy = (-_proj.y * 0.5 + 0.5) * L.h;

    const dist = t.position.distanceTo(data.playerPosition);
    const isBoss = t.faction === 'boss';
    const base = clamp((isBoss ? 5200 : 2600) / Math.max(dist, 20), 26, 150);
    // ロック進行で外から収束する
    const target = base + Math.pow(1 - lock, 1.6) * 130 * s;
    this.reticleSize = damp(this.reticleSize, target, 22, 0.016);
    const size = this.reticleSize + this.lockFlash * 14;
    const col = locked ? RGB.red : RGB.cyan;

    // --- 収束ブラケット ---
    const corner = size * 0.36;
    ctx.beginPath();
    for (const [ox, oy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      const x = sx + ox * size;
      const y = sy + oy * size;
      this._l(ctx, x - ox * corner, y, x, y);
      this._l(ctx, x, y, x, y - oy * corner);
    }
    this._halo(ctx, rgba(col, locked ? 1 : 0.55 + lock * 0.45), locked ? 2 : 1);

    // ブラケットの外側に付く小さな羽（収束中は開いている）
    if (!locked) {
      ctx.strokeStyle = rgba(RGB.cyan, 0.3 + lock * 0.3);
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (const [ox, oy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
        const x = sx + ox * size;
        const y = sy + oy * size;
        this._l(ctx, x, y, x + ox * 7, y + oy * 7);
      }
      ctx.stroke();
    }

    // --- ロック進行アーク ---
    if (!locked) {
      const r = size * 1.24;
      ctx.strokeStyle = rgba(RGB.cyan, 0.16);
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(sx, sy, r, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(sx, sy, r, -Math.PI / 2, -Math.PI / 2 + lock * Math.PI * 2);
      this._halo(ctx, rgba(RGB.cyan, 0.9), 2);
      this._text(ctx, `LOCK ${String(Math.round(lock * 100)).padStart(3, '0')}%`, sx, sy + size + 16, {
        font: font(9.5 * s),
        color: rgba(RGB.cyan, 0.8),
        align: 'center',
      });
    } else {
      // --- ロック確定 ---
      const p = 0.72 + 0.28 * Math.sin(this.time * 9);
      ctx.beginPath();
      ctx.moveTo(sx, sy - size * 0.52);
      ctx.lineTo(sx + size * 0.52, sy);
      ctx.lineTo(sx, sy + size * 0.52);
      ctx.lineTo(sx - size * 0.52, sy);
      ctx.closePath();
      this._halo(ctx, rgba(RGB.red, 0.55 * p), 1);
      // 内側の十字ティック
      ctx.strokeStyle = rgba(RGB.red, 0.85);
      ctx.beginPath();
      this._l(ctx, sx - size * 0.18, sy, sx - size * 0.06, sy);
      this._l(ctx, sx + size * 0.06, sy, sx + size * 0.18, sy);
      ctx.stroke();
      // LOCK ON — 塗りのタグは使わない。ブラケット下に半分のサイズで文字を置くだけ。
      const ty = Math.round(sy + size + Math.round(11 * s));
      const tickW = Math.round(9 * s);
      ctx.strokeStyle = rgba(RGB.red, 0.6 * p);
      ctx.lineWidth = 1;
      ctx.beginPath();
      this._l(ctx, sx - Math.round(28 * s), ty, sx - Math.round(28 * s) + tickW, ty);
      this._l(ctx, sx + Math.round(28 * s) - tickW, ty, sx + Math.round(28 * s), ty);
      ctx.stroke();
      this._track(
        ctx,
        'LOCK ON',
        sx,
        ty,
        { font: font(7 * s, 'bold'), color: rgba(RGB.red, 0.92), align: 'center' },
        1.5 * s
      );
      if (this.lockFlash > 0) {
        ctx.beginPath();
        const fs = size * (1 + (1 - this.lockFlash) * 0.5);
        this._rect(ctx, sx - fs, sy - fs, fs * 2, fs * 2);
        this._halo(ctx, rgba(RGB.white, this.lockFlash * 0.8), 2);
      }
    }

    // --- 先読み点（リードインジケータ） ---
    if (t.velocity) {
      const tof = dist / BULLET_SPEED;
      _lead.copy(t.position).addScaledVector(t.velocity, tof);
      const lp = _proj.copy(_lead).project(this.camera);
      if (lp.z <= 1) {
        const lx = (lp.x * 0.5 + 0.5) * L.w;
        const ly = (-lp.y * 0.5 + 0.5) * L.h;
        const sep = Math.hypot(lx - sx, ly - sy);
        if (sep > 4) {
          ctx.strokeStyle = rgba(RGB.white, 0.28);
          ctx.lineWidth = 1;
          ctx.setLineDash([3, 3]);
          ctx.beginPath();
          this._l(ctx, sx, sy, lx, ly);
          ctx.stroke();
          ctx.setLineDash([]);
        }
        ctx.beginPath();
        ctx.arc(lx, ly, 5.5, 0, Math.PI * 2);
        this._l(ctx, lx - 9, ly, lx - 6, ly);
        this._l(ctx, lx + 6, ly, lx + 9, ly);
        this._l(ctx, lx, ly - 9, lx, ly - 6);
        this._l(ctx, lx, ly + 6, lx, ly + 9);
        this._halo(ctx, rgba(RGB.white, 0.92), 1);
      }
    }

    // --- 対象情報パネル ---
    // 敵性は常にホスティル系（アンバー/赤）1 系統だけを使う。自機系のシアンはここには混ぜない
    // （読み取りブロックの中で色数が増えるほど「フォニーな UI」に見える）。
    const hCol = isBoss ? RGB.red : RGB.amber;
    // 幅はターゲットのブラケット (size) に連動させる。遠距離で箱だけが肥大しないように。
    const panelW = Math.round(clamp(size * 1.7, 56, 128));
    let px = sx + size + Math.round(9 * s);
    let flip = false;
    if (px + panelW > L.safe.x + L.safe.w) {
      px = sx - size - Math.round(9 * s) - panelW;
      flip = true;
    }
    px = clamp(px, L.safe.x, L.safe.x + L.safe.w - panelW);
    const panelH = Math.round(34 * s);
    const py = clamp(sy - Math.round(13 * s), L.safe.y + 10, L.safe.y + L.safe.h - panelH - Math.round(6 * s));

    // 引き出し線
    ctx.beginPath();
    const anchorX = flip ? px + panelW : px;
    this._l(ctx, flip ? sx - size : sx + size, sy, anchorX, sy);
    this._l(ctx, anchorX, sy, anchorX, py + Math.round(5 * s));
    this._halo(ctx, rgba(hCol, 0.55), 1);

    const label = isBoss ? 'NEXT' : t.constructor && t.constructor.name === 'Turret' ? 'TURRET' : 'MT';
    const labelPx = this._fitFont(ctx, label, 10 * s, panelW * 0.55, 'bold');
    this._text(ctx, label, px, py + Math.round(6 * s), {
      font: font(labelPx, 'bold'),
      color: rgba(hCol, 0.95),
    });
    this._text(ctx, `${Math.round(dist)}m`, px + panelW, py + Math.round(6 * s), {
      font: font(10.5 * s, 'bold'),
      color: WHITE,
      align: 'right',
    });
    if (t.maxHp) {
      const hr = clamp01((t.hp || 0) / t.maxHp);
      this._tickBar(ctx, px, py + Math.round(16 * s), panelW, Math.max(3, Math.round(3.5 * s)), hr, {
        segs: 10,
        fill: rgba(hCol, 0.95),
        empty: rgba(hCol, 0.14),
      });
      this._text(ctx, `${Math.round(hr * 100)}%`, px + panelW, py + Math.round(28 * s), {
        font: font(8.5 * s),
        color: rgba(hCol, 0.75),
        align: 'right',
      });
    }
    // _brackets() は内部で stroke() するため _halo() には渡せない。2 回描いて二重化する
    ctx.strokeStyle = 'rgba(0,5,9,0.55)';
    ctx.lineWidth = 2.2;
    this._brackets(ctx, px - 4, py, panelW + 8, panelH, Math.round(7 * s));
    ctx.strokeStyle = rgba(hCol, 0.4);
    ctx.lineWidth = 1;
    this._brackets(ctx, px - 4, py, panelW + 8, panelH, Math.round(7 * s));
  }

  // ---- 画面内の非ターゲット敵 ----

  /**
   * 画面内の非ターゲット敵にブラケットを打つ。
   *
   * 以前はほぼ全ての敵に等重量のブラケット+距離テキストを描いていたため、
   * 遠景で数ピクセルのグレーの塊にすぎない敵にまで印が付き、「デバッグ表示の
   * 散乱」に見えていた（批評指摘）。ここでは:
   *  - MAX_RANGE を超える雑魚は完全にカリング（レーダー圏内でも画面には出さない）。
   *  - サイズ・不透明度に下限を設けず、遠いほど連続的に消えていく（フロア無し）。
   *  - 距離テキストは近い順で最大 NEAR_TEXT 体・TEXT_RANGE 以内だけ。
   * ボスは唯一無二の脅威なので従来通りカリング対象外（薄れはするが消えない）。
   */
  _drawTargetMarkers(ctx, data, L) {
    ctx.lineWidth = 1;
    const MAX_RANGE = 560;
    const NEAR_TEXT = 3;
    const TEXT_RANGE = 300;

    const cand = this._markerCand || (this._markerCand = []);
    cand.length = 0;
    for (const e of data.entities) {
      if (!e.alive || e.faction === 'player' || e === data.target || e.active === false) continue;
      const isBoss = e.faction === 'boss';
      const dist = e.position.distanceTo(data.playerPosition);
      if (!isBoss && dist > MAX_RANGE) continue;
      _proj.copy(e.position).project(this.camera);
      if (_proj.z > 1) continue;
      const sx = (_proj.x * 0.5 + 0.5) * L.w;
      const sy = (-_proj.y * 0.5 + 0.5) * L.h;
      if (sx < -40 || sx > L.w + 40 || sy < -40 || sy > L.h + 40) continue;
      cand.push({ e, dist, sx, sy, isBoss });
    }
    cand.sort((a, b) => a.dist - b.dist);

    let textsDrawn = 0;
    for (const c of cand) {
      const { dist, sx, sy, isBoss } = c;
      // 0 (近接) → 1 (カリング境界) の連続フェード。下限を設けないので境界付近で自然に消える。
      const t = clamp01(dist / MAX_RANGE);
      const fall = Math.pow(1 - t, 1.7);
      const s = isBoss ? clamp(5200 / Math.max(dist, 60), 14, 26) : clamp(26 * fall, 0, 22);
      const a = isBoss ? 0.8 : 0.62 * fall;
      if (!isBoss && (a < 0.05 || s < 2.5)) continue; // 実質不可視なら描かない

      ctx.beginPath();
      for (const [ox, oy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
        const x = sx + ox * s;
        const y = sy + oy * s;
        this._l(ctx, x, y - oy * s * 0.45, x, y);
        this._l(ctx, x, y, x - ox * s * 0.45, y);
      }
      this._halo(ctx, isBoss ? rgba(RGB.red, 0.8) : rgba(RGB.orange, a), 1);

      // 距離テキストは近い順で数体のみ。遠景の点描にキャプションを付けない。
      if (isBoss || (textsDrawn < NEAR_TEXT && dist < TEXT_RANGE)) {
        this._text(ctx, String(Math.round(dist)), sx + s + 4, sy + s, {
          font: font(8.5),
          color: rgba(RGB.orange, Math.max(a, 0.6) * 0.9),
        });
        if (!isBoss) textsDrawn++;
      }
    }
  }

  // ---- 画面外の敵：楕円リング上のシェブロン ----

  _drawOffscreenMarkers(ctx, data, L) {
    const s = L.s;
    const cx = L.cx;
    const cy = L.cy;
    const rx = L.ring.rx;
    const ry = L.ring.ry;
    const pad = 44;

    // 画面外の脅威は近い順に最大 7 体まで。出しすぎると「プログラマ UI」になる
    const cand = this._offCand || (this._offCand = []);
    cand.length = 0;
    for (const e of data.entities) {
      if (!e.alive || e.faction === 'player' || e.active === false) continue;
      const d = e.position.distanceTo(data.playerPosition);
      if (d > 950) continue;
      cand.push({ e, d });
    }
    for (const c of cand) c.k = c.e.faction === 'boss' ? -1 : c.d;
    cand.sort((a, b) => a.k - b.k);

    let drawn = 0;
    for (let ci = 0; ci < cand.length; ci++) {
      const e = cand[ci].e;
      const dist = cand[ci].d;
      if (drawn >= 7 && e.faction !== 'boss') continue;

      _proj.copy(e.position).project(this.camera);
      const behind = _proj.z > 1;
      let nx = _proj.x;
      let ny = _proj.y;
      if (behind) {
        nx = -nx;
        ny = -ny;
      }
      const px = (nx * 0.5 + 0.5) * L.w;
      const py = (-ny * 0.5 + 0.5) * L.h;
      const onScreen =
        !behind && px > -pad && px < L.w + pad && py > -pad && py < L.h + pad;
      if (onScreen) continue;
      drawn++;

      let dx = px - cx;
      let dy = py - cy;
      let len = Math.hypot(dx, dy);
      if (len < 1e-3) {
        dx = 0;
        dy = 1;
        len = 1;
      }
      dx /= len;
      dy /= len;
      // 楕円上の点
      const k = 1 / Math.sqrt((dx * dx) / (rx * rx) + (dy * dy) / (ry * ry));
      const ax = cx + dx * k;
      const ay = cy + dy * k;
      const ang = Math.atan2(dy, dx);

      const isBoss = e.faction === 'boss';
      const col = isBoss ? RGB.red : RGB.orange;
      const a = clamp(1.05 - dist / 950, 0.3, 0.9) * (isBoss ? 1 : 0.88);

      ctx.save();
      ctx.translate(ax, ay);
      ctx.rotate(ang);
      const sz = (isBoss ? 12 : 8.5) * s;
      // 外向きシェブロン（二重線）
      ctx.beginPath();
      ctx.moveTo(-sz * 0.5, -sz * 0.62);
      ctx.lineTo(sz * 0.55, 0);
      ctx.lineTo(-sz * 0.5, sz * 0.62);
      this._halo(ctx, rgba(col, a), isBoss ? 2 : 1.4);
      ctx.strokeStyle = rgba(col, a * 0.45);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(-sz * 1.0, -sz * 0.5);
      ctx.lineTo(-sz * 0.15, 0);
      ctx.lineTo(-sz * 1.0, sz * 0.5);
      ctx.stroke();
      ctx.restore();

      // 近接した脅威だけ距離を出す（情報量を抑える）
      if (isBoss || (drawn <= 3 && dist < 420)) {
        const tx = ax - dx * 16 * s;
        const ty = ay - dy * 16 * s;
        this._text(ctx, `${Math.round(dist)}`, tx, ty, {
          font: font(9 * s, isBoss ? 'bold' : ''),
          color: rgba(col, a),
          align: 'center',
        });
      }
    }
  }

  // ---- 被弾方向 ----

  _drawDamageDirections(ctx, L, dt) {
    const r = Math.min(L.w, L.h) * 0.2;
    for (let i = this.damageDirs.length - 1; i >= 0; i--) {
      const d = this.damageDirs[i];
      d.life -= dt;
      if (d.life <= 0) {
        this.damageDirs.splice(i, 1);
        continue;
      }
      const a = clamp01(d.life / 1.2);
      ctx.save();
      ctx.translate(L.cx, L.cy);
      ctx.rotate(d.angle);
      const push = (1 - a) * 18;
      ctx.beginPath();
      ctx.arc(0, 0, r + push, -Math.PI / 2 - 0.2, -Math.PI / 2 + 0.2);
      this._halo(ctx, rgba(RGB.red, a * 0.9), 3);
      ctx.strokeStyle = rgba(RGB.red, a * 0.4);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(0, 0, r + push + 6, -Math.PI / 2 - 0.32, -Math.PI / 2 + 0.32);
      ctx.stroke();
      ctx.restore();
    }
  }

  // ---- 警告 ----

  _drawWarning(ctx, L, dt) {
    if (this.warningTimer <= 0) return;
    this.warningTimer -= dt;
    const s = L.s;
    const a = 0.74 + 0.26 * Math.sin(this.time * 13);
    const fade = clamp01(this.warningTimer / 0.35);
    const y = L.h * 0.28;
    ctx.font = font(18 * s, 'bold');
    const tw = ctx.measureText(this.warning).width;
    const bw = tw + Math.round(58 * s);
    const bh = Math.round(30 * s);
    const bx = L.cx - bw * 0.5;
    const by = y - bh * 0.5;

    ctx.globalAlpha *= fade;
    ctx.fillStyle = `rgba(22,3,7,${0.52 + 0.18 * a})`;
    this._chamferPath(ctx, bx, by, bw, bh, Math.round(8 * s));
    ctx.fill();
    ctx.strokeStyle = rgba(RGB.red, a);
    ctx.lineWidth = 1;
    ctx.stroke();
    // 上下のルール（警告の「格」を上げる）
    ctx.fillStyle = rgba(RGB.red, a * 0.9);
    ctx.fillRect(bx + Math.round(10 * s), by - 3, bw - Math.round(20 * s), 2);
    ctx.fillRect(bx + Math.round(10 * s), by + bh + 1, bw - Math.round(20 * s), 2);
    // 左右のハザードティック
    ctx.strokeStyle = rgba(RGB.red, a * 0.8);
    ctx.beginPath();
    for (let i = 0; i < 3; i++) {
      this._l(ctx, bx - 6 - i * 4, by + 5, bx - 6 - i * 4, by + bh - 5);
      this._l(ctx, bx + bw + 6 + i * 4, by + 5, bx + bw + 6 + i * 4, by + bh - 5);
    }
    ctx.stroke();
    this._text(ctx, this.warning, L.cx, y + 0.5, {
      font: font(18 * s, 'bold'),
      color: rgba(RGB.red, a),
      align: 'center',
      chroma: this.chroma * 1.6,
    });
    ctx.globalAlpha /= fade;
  }

  // ---- ヒット / キル ----

  _drawMarkers(ctx, L, dt) {
    const cx = L.cx;
    const cy = L.cy;
    if (this.hitMarker > 0) {
      this.hitMarker = damp(this.hitMarker, 0, 12, dt);
      const s = 9 + (1 - this.hitMarker) * 9;
      ctx.strokeStyle = rgba(RGB.white, this.hitMarker);
      ctx.lineWidth = 2;
      ctx.beginPath();
      for (const [dx, dy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
        ctx.moveTo(cx + dx * s * 0.45, cy + dy * s * 0.45);
        ctx.lineTo(cx + dx * s, cy + dy * s);
      }
      ctx.stroke();
    }
    if (this.killMarker > 0) {
      this.killMarker = damp(this.killMarker, 0, 5, dt);
      const k = this.killMarker;
      const s = 20 + (1 - k) * 18;
      ctx.strokeStyle = rgba(RGB.red, k);
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(cx - s, cy - s);
      ctx.lineTo(cx + s, cy + s);
      ctx.moveTo(cx + s, cy - s);
      ctx.lineTo(cx - s, cy + s);
      ctx.stroke();
      ctx.strokeStyle = rgba(RGB.red, k * 0.5);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(cx, cy, s * 1.5, 0, Math.PI * 2);
      ctx.stroke();
    }
  }
}
