/**
 * 量産兵器 MT（マッスルトレーサー）と固定砲台の手続き的モデル。
 *
 * 設計方針：
 *  - NEXT よりも明確に「粗い」。溶接・リベット・むき出しの油圧・
 *    ステンシルの部隊番号・関節まわりの錆で「工場で数を作った兵器」を出す。
 *  - シルエットと明度差を最優先（交戦距離 100〜400 m で読めること）。
 *    左右非対称（右＝重機関砲 / 左＝スラブ盾）、幅広の足、低い頭。
 *  - 箱はすべて ExtrudeGeometry のベベルで 12 辺を面取りしてある（レゴ回避）。
 *  - リベットは InstancedMesh、静的メッシュはボーン単位・マテリアル単位で
 *    マージしてドローコールを詰める。
 *
 * 座標系：1 unit = 1 m、Y-up、機体前方 +Z、原点は両足の接地中心。
 */

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const HIP_Y = 4.3; // enemies.js の歩行アニメがこの値を直接書き戻すので固定

/* ------------------------------------------------------------------ *
 * ジオメトリ・キャッシュ
 * ------------------------------------------------------------------ */

const GEO = new Map();
function cached(key, fn) {
  let g = GEO.get(key);
  if (!g) {
    g = fn();
    GEO.set(key, g);
  }
  return g;
}
const n2 = (v) => Math.round(v * 1000) / 1000;
const keyPts = (pts) => pts.map((p) => n2(p[0]) + ',' + n2(p[1])).join(';');

/** 2D 輪郭を +Z に押し出す（両端にベベル）。 */
function polyRaw(pts, depth, bev) {
  const b = Math.max(0.0008, Math.min(bev, depth * 0.36));
  const shape = new THREE.Shape();
  shape.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) shape.lineTo(pts[i][0], pts[i][1]);
  shape.closePath();
  const g = new THREE.ExtrudeGeometry(shape, {
    depth: Math.max(depth - b * 2, 1e-4),
    bevelEnabled: true,
    bevelThickness: b,
    bevelSize: b,
    bevelOffset: 0,
    bevelSegments: 1,
    steps: 1,
    curveSegments: 1,
  });
  g.translate(0, 0, -(depth / 2 - b));
  return g;
}

function polyZ(pts, depth, bev = 0.03) {
  return cached('pz|' + keyPts(pts) + '|' + n2(depth) + '|' + n2(bev), () => polyRaw(pts, depth, bev));
}
/** XZ 断面（shape の y = world z）を Y 方向に押し出した水平板 */
function polyY(pts, height, bev = 0.03) {
  return cached('py|' + keyPts(pts) + '|' + n2(height) + '|' + n2(bev), () => {
    const g = polyRaw(pts, height, bev);
    g.rotateX(Math.PI / 2);
    return g;
  });
}
/** ZY 断面（shape の x = world z）を X 方向に押し出した側面板 */
function polyX(pts, width, bev = 0.03) {
  return cached('px|' + keyPts(pts) + '|' + n2(width) + '|' + n2(bev), () => {
    const g = polyRaw(pts, width, bev);
    g.rotateY(-Math.PI / 2);
    return g;
  });
}

/** 12 辺すべて面取りされた箱 */
function box(w, h, d, bev = 0.03, cut = null) {
  const c = Math.max(0.001, Math.min(cut == null ? bev : cut, w * 0.45, h * 0.45));
  const hw = w / 2;
  const hh = h / 2;
  return polyZ(
    [
      [-hw + c, -hh], [hw - c, -hh], [hw, -hh + c], [hw, hh - c],
      [hw - c, hh], [-hw + c, hh], [-hw, hh - c], [-hw, -hh + c],
    ],
    d,
    bev,
  );
}

/** 上下で幅の違う箱（テーパー） */
function taper(wBot, wTop, h, d, bev = 0.03, cut = 0.05) {
  const c = Math.min(cut, wTop * 0.4, h * 0.3);
  const bt = wTop / 2;
  const bb = wBot / 2;
  const hh = h / 2;
  return polyZ(
    [
      [-bb + c, -hh], [bb - c, -hh], [bb, -hh + c], [bt, hh - c],
      [bt - c, hh], [-bt + c, hh], [-bt, hh - c], [-bb, -hh + c],
    ],
    d,
    bev,
  );
}

/** くさび（ガセット / つま先の傾斜） */
function wedge(len, h, thick) {
  return polyX([[-len / 2, -h / 2], [len / 2, -h / 2], [-len / 2, h / 2]], thick, 0.02);
}

function cylY(rt, rb, h, seg = 12, open = false) {
  return cached(`cy|${n2(rt)}|${n2(rb)}|${n2(h)}|${seg}|${open}`, () => new THREE.CylinderGeometry(rt, rb, h, seg, 1, open));
}
function cylZ(rt, rb, h, seg = 12) {
  return cached(`cz|${n2(rt)}|${n2(rb)}|${n2(h)}|${seg}`, () => {
    const g = new THREE.CylinderGeometry(rt, rb, h, seg, 1);
    g.rotateX(Math.PI / 2);
    return g;
  });
}
function cylX(rt, rb, h, seg = 12) {
  return cached(`cx|${n2(rt)}|${n2(rb)}|${n2(h)}|${seg}`, () => {
    const g = new THREE.CylinderGeometry(rt, rb, h, seg, 1);
    g.rotateZ(Math.PI / 2);
    return g;
  });
}
function sph(r, s = 10) {
  return cached(`sp|${n2(r)}|${s}`, () => new THREE.SphereGeometry(r, s, Math.max(4, s >> 1)));
}
/** Z 軸まわりのリング（砲身の冷却フィン等） */
function ringZ(r, t, seg = 14) {
  return cached(`rz|${n2(r)}|${n2(t)}|${seg}`, () => new THREE.TorusGeometry(r, t, 5, seg));
}
/** Y 軸まわりのリング */
function ringY(r, t, seg = 20) {
  return cached(`ry|${n2(r)}|${n2(t)}|${seg}`, () => {
    const g = new THREE.TorusGeometry(r, t, 5, seg);
    g.rotateX(Math.PI / 2);
    return g;
  });
}
/** ロケットノズル（開口は -Z） */
function bell(rThroat, rMouth, len, seg = 14) {
  return cached(`bl|${n2(rThroat)}|${n2(rMouth)}|${n2(len)}|${seg}`, () => {
    const pts = [];
    const N = 6;
    const wall = Math.max(0.012, rMouth * 0.07);
    for (let i = 0; i <= N; i++) {
      const u = i / N;
      pts.push(new THREE.Vector2(rThroat + (rMouth - rThroat) * Math.pow(u, 1.7), u * len));
    }
    for (let i = N; i >= 0; i--) {
      const u = i / N;
      pts.push(new THREE.Vector2(rThroat + (rMouth - rThroat) * Math.pow(u, 1.7) + wall, u * len));
    }
    const g = new THREE.LatheGeometry(pts, seg);
    g.rotateX(-Math.PI / 2);
    g.translate(0, 0, len / 2);
    return g;
  });
}
/** ケーブル束 / 油圧ホース */
function hose(points, r, seg = 12) {
  const key = 'hs|' + points.map((p) => n2(p[0]) + ',' + n2(p[1]) + ',' + n2(p[2])).join(';') + '|' + n2(r);
  return cached(key, () => {
    const curve = new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(p[0], p[1], p[2])));
    return new THREE.TubeGeometry(curve, seg, r, 5, false);
  });
}

/* ------------------------------------------------------------------ *
 * 手続きデカール（ステンシル番号 / 錆だれ / 注意書き）
 * ------------------------------------------------------------------ */

function rngOf(seed) {
  let s = (seed | 0) || 1;
  return () => {
    s = Math.imul(s ^ (s >>> 15), 2246822519);
    s = (s + 0x9e3779b9) | 0;
    let t = s ^ (s >>> 13);
    t = Math.imul(t, 3266489917);
    return ((t ^ (t >>> 16)) >>> 0) / 4294967296;
  };
}

const TEX_CACHE = new Map();
const DECAL_MAT = new Map();

function canvasOf(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

function makeTex(canvas, srgb) {
  const t = new THREE.CanvasTexture(canvas);
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  t.anisotropy = 8;
  t.needsUpdate = true;
  return t;
}

/** ステンシル文字（部隊番号）。カスレと塗装の欠けが入る。 */
function stencilTex(label, opts = {}) {
  const key = 'st|' + label + '|' + (opts.color || '') + '|' + (opts.bars === false ? 0 : 1);
  let t = TEX_CACHE.get(key);
  if (t) return t;
  const W = 512;
  const H = 256;
  const c = canvasOf(W, H);
  const x = c.getContext('2d');
  const rng = rngOf(label.length * 7919 + label.charCodeAt(0) * 131);

  x.clearRect(0, 0, W, H);
  x.fillStyle = opts.color || '#cdc6b4';
  const size = opts.size || 150;
  x.font = `bold ${size}px "Arial Black","Arial Bold",Impact,sans-serif`;
  x.textAlign = 'center';
  x.textBaseline = 'middle';
  x.fillText(label, W / 2, H / 2 + size * 0.05);

  x.globalCompositeOperation = 'destination-out';
  if (opts.bars !== false) {
    // ステンシル板のブリッジ
    x.fillRect(0, H * 0.33, W, H * 0.035);
    x.fillRect(0, H * 0.63, W, H * 0.035);
  }
  // 塗装の欠け・カスレ
  for (let i = 0; i < 260; i++) {
    const r = 1 + rng() * 7;
    x.globalAlpha = 0.35 + rng() * 0.65;
    x.beginPath();
    x.arc(rng() * W, rng() * H, r, 0, Math.PI * 2);
    x.fill();
  }
  // 横方向のスクラッチ
  for (let i = 0; i < 22; i++) {
    x.globalAlpha = 0.5 + rng() * 0.5;
    const y = rng() * H;
    x.fillRect(rng() * W * 0.7, y, 20 + rng() * 130, 1 + rng() * 2.5);
  }
  x.globalAlpha = 1;
  x.globalCompositeOperation = 'source-over';

  t = makeTex(c, true);
  TEX_CACHE.set(key, t);
  return t;
}

/** 関節下の錆だれ。上端が濃く、下に向かって筋状に切れる。 */
function rustStreakTex() {
  const key = 'rust';
  let t = TEX_CACHE.get(key);
  if (t) return t;
  const W = 256;
  const H = 256;
  const c = canvasOf(W, H);
  const x = c.getContext('2d');
  const rng = rngOf(4242);
  x.clearRect(0, 0, W, H);
  for (let i = 0; i < 70; i++) {
    const px = rng() * W;
    const w = 1 + rng() * 7;
    const len = H * (0.2 + rng() * 0.75);
    const g = x.createLinearGradient(0, 0, 0, len);
    const a = 0.16 + rng() * 0.5;
    g.addColorStop(0, `rgba(74,46,28,${a})`);
    g.addColorStop(0.25, `rgba(96,58,32,${a * 0.85})`);
    g.addColorStop(1, 'rgba(60,38,24,0)');
    x.fillStyle = g;
    x.fillRect(px, 0, w, len);
  }
  // 上端の濃い溜まり
  const cap = x.createLinearGradient(0, 0, 0, H * 0.16);
  cap.addColorStop(0, 'rgba(66,40,24,0.72)');
  cap.addColorStop(1, 'rgba(66,40,24,0)');
  x.fillStyle = cap;
  x.fillRect(0, 0, W, H * 0.16);
  t = makeTex(c, true);
  TEX_CACHE.set(key, t);
  return t;
}

function decalMat(tex, opts = {}) {
  let m = DECAL_MAT.get(tex.uuid);
  if (m) return m;
  m = new THREE.MeshStandardMaterial({
    map: tex,
    transparent: true,
    alphaTest: opts.alphaTest ?? 0.06,
    depthWrite: false,
    roughness: 0.88,
    metalness: 0.0,
    envMapIntensity: 0.8,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -3,
    side: THREE.FrontSide,
  });
  m.name = 'decal';
  DECAL_MAT.set(tex.uuid, m);
  return m;
}

/* ------------------------------------------------------------------ *
 * マテリアル取得（本物の MaterialLibrary が来なかった時のための保険つき）
 * ------------------------------------------------------------------ */

const FALLBACK_SPEC = {
  enemyArmor: [0x6f6a58, 0.55, 0.55],
  frame: [0x2a2e33, 0.9, 0.5],
  metalWorn: [0x7c8189, 0.95, 0.55],
  metalBare: [0x9aa2aa, 1.0, 0.28],
  rustedSteel: [0x6a4a38, 0.6, 0.85],
  hazardStripe: [0xc8a52e, 0.4, 0.55],
  glassDark: [0x090d12, 0.5, 0.1],
  rubber: [0x1a1c1e, 0.1, 0.92],
  concrete: [0x6b6f73, 0.0, 0.95],
};
const FALLBACK = new Map();

function matOf(materials, name, overrides) {
  try {
    if (materials && typeof materials.get === 'function') {
      const m = materials.get(name, overrides);
      if (m) return m;
    }
  } catch (e) {
    /* fallthrough */
  }
  const key = name + '|' + (overrides ? JSON.stringify(overrides) : '');
  if (!FALLBACK.has(key)) {
    const s = FALLBACK_SPEC[name] || FALLBACK_SPEC.enemyArmor;
    const m = new THREE.MeshStandardMaterial({ color: s[0], metalness: s[1], roughness: s[2] });
    if (overrides && overrides.color != null) m.color.set(overrides.color);
    FALLBACK.set(key, m);
  }
  return FALLBACK.get(key);
}

function emiOf(materials, hex, intensity) {
  try {
    if (materials && typeof materials.emissive === 'function') {
      const m = materials.emissive(hex, intensity);
      if (m) return m;
    }
  } catch (e) {
    /* fallthrough */
  }
  const key = 'e' + hex + '_' + intensity;
  if (!FALLBACK.has(key)) {
    FALLBACK.set(key, new THREE.MeshBasicMaterial({ color: new THREE.Color(hex).multiplyScalar(intensity), fog: false }));
  }
  return FALLBACK.get(key);
}

/* ------------------------------------------------------------------ *
 * 静的メッシュのベイク（同一ボーン・同一マテリアルをマージ）
 * ------------------------------------------------------------------ */

/**
 * アニメーションするピボット（userData.pivot）を境界に、その配下の静的メッシュを
 * マテリアル単位でまとめてピボット直下の 1 メッシュに焼き込む。
 * 発光・デカール・InstancedMesh（noMerge）はそのまま残す。
 */
function bakeStatic(root) {
  const pivots = [];
  root.traverse((o) => {
    if (o === root || o.userData.pivot) pivots.push(o);
  });

  for (const P of pivots) {
    const groups = new Map();
    const collect = (node, mat) => {
      for (const child of node.children.slice()) {
        if (child.userData.pivot) continue;
        child.updateMatrix();
        const m = new THREE.Matrix4().multiplyMatrices(mat, child.matrix);
        const mergeable = child.isMesh && !child.isInstancedMesh && !child.userData.noMerge && child.children.length === 0;
        if (mergeable) {
          const key = child.material.uuid;
          if (!groups.has(key)) groups.set(key, []);
          groups.get(key).push({ mesh: child, m });
        } else if (child.children.length) {
          collect(child, m);
        }
      }
    };
    collect(P, new THREE.Matrix4());

    for (const list of groups.values()) {
      if (list.length < 2) continue;
      const geos = [];
      for (const it of list) {
        let g = it.mesh.geometry.clone();
        if (g.index) g = g.toNonIndexed();
        for (const k of Object.keys(g.attributes)) {
          if (k !== 'position' && k !== 'normal' && k !== 'uv') g.deleteAttribute(k);
        }
        g.applyMatrix4(it.m);
        geos.push(g);
      }
      let out = null;
      try {
        out = mergeGeometries(geos, false);
      } catch (e) {
        out = null;
      }
      for (const g of geos) g.dispose();
      if (!out) continue;
      const cast = list.some((it) => it.mesh.castShadow);
      for (const it of list) it.mesh.removeFromParent();
      const mesh = new THREE.Mesh(out, list[0].mesh.material);
      mesh.castShadow = cast;
      mesh.receiveShadow = false;
      mesh.name = (P.name || 'part') + '_batch';
      // このジオメトリだけは mergeGeometries が新規に作ったもので、共有キャッシュに
      // 載っていない。再出撃でモデルを作り直すとき、これだけを dispose する目印。
      mesh.userData.bakedGeometry = true;
      P.add(mesh);
    }
  }
}

function countDraws(root) {
  let n = 0;
  root.traverse((o) => {
    if (o.isMesh) n++;
  });
  return n;
}

/* ------------------------------------------------------------------ *
 * 組み立て用の小道具
 * ------------------------------------------------------------------ */

function makeCtx(materials) {
  const ctx = {
    prims: 0,
    M: (name, ov) => matOf(materials, name, ov),
    E: (hex, i) => emiOf(materials, hex, i),
  };
  /** メッシュ追加 */
  ctx.A = (parent, geo, mat, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) => {
    const m = new THREE.Mesh(geo, typeof mat === 'string' ? ctx.M(mat) : mat);
    m.position.set(x, y, z);
    if (rx || ry || rz) m.rotation.set(rx, ry, rz);
    m.castShadow = true;
    parent.add(m);
    ctx.prims++;
    return m;
  };
  /** マージ対象外（発光 / アニメする物） */
  ctx.An = (parent, geo, mat, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) => {
    const m = ctx.A(parent, geo, mat, x, y, z, rx, ry, rz);
    m.userData.noMerge = true;
    m.castShadow = false;
    return m;
  };
  ctx.G = (parent, x = 0, y = 0, z = 0, name = '') => {
    const g = new THREE.Group();
    g.position.set(x, y, z);
    if (name) g.name = name;
    parent.add(g);
    return g;
  };
  /** アニメーションするピボット（ベイク境界） */
  ctx.Gp = (parent, x = 0, y = 0, z = 0, name = '') => {
    const g = ctx.G(parent, x, y, z, name);
    g.userData.pivot = true;
    return g;
  };
  /** リベット / ボルトを InstancedMesh で一括 */
  ctx.rivets = (parent, list, r = 0.055, h = 0.05, matName = 'metalBare', axis = 'z') => {
    const geo = axis === 'z' ? cylZ(r, r * 1.2, h, 6) : axis === 'x' ? cylX(r, r * 1.2, h, 6) : cylY(r, r * 1.2, h, 6);
    const im = new THREE.InstancedMesh(geo, ctx.M(matName), list.length);
    const m4 = new THREE.Matrix4();
    for (let i = 0; i < list.length; i++) {
      m4.makeTranslation(list[i][0], list[i][1], list[i][2]);
      im.setMatrixAt(i, m4);
    }
    im.instanceMatrix.needsUpdate = true;
    im.castShadow = false;
    im.userData.noMerge = true;
    parent.add(im);
    ctx.prims++;
    return im;
  };
  /** 平面デカール */
  ctx.decal = (parent, tex, w, h, x, y, z, rx = 0, ry = 0, rz = 0) => {
    const m = new THREE.Mesh(cached(`pl|${n2(w)}|${n2(h)}`, () => new THREE.PlaneGeometry(w, h)), decalMat(tex));
    m.position.set(x, y, z);
    m.rotation.set(rx, ry, rz);
    m.userData.noMerge = true;
    m.castShadow = false;
    m.renderOrder = 2;
    parent.add(m);
    ctx.prims++;
    return m;
  };
  /** 溶接ビード（細い箱を少し浮かせる） */
  ctx.weld = (parent, len, x, y, z, axis = 'x', mat = 'metalWorn') => {
    const g = axis === 'x' ? box(len, 0.055, 0.055, 0.018) : axis === 'z' ? box(0.055, 0.055, len, 0.018) : box(0.055, len, 0.055, 0.018);
    const m = ctx.A(parent, g, mat, x, y, z);
    m.castShadow = false;
    return m;
  };
  return ctx;
}

const UNIT_LABELS = ['07', '14', '23', 'A-2', '31', '08'];

/**
 * 量産機の配色。
 * 押し出し箱の UV は「メートル」なので、装甲テクスチャは repeat < 1 に落として
 * 1 枚のパネル分割が 3 m 程度を覆うようにする（＝レンガ壁化を防ぐ）。
 * 円柱系は UV 0..1 なのでスケールしない別マテリアルを使う。
 */
function palette(c) {
  const armorTint = 0x504b3c; // 褪せたオリーブドラブ
  // 量産機の塗装はクリアコートを持たない艶消し。空の映り込みで白飛びさせない。
  const flat = { clearcoat: 0.08, clearcoatRoughness: 0.7, envMapIntensity: 0.5 };
  return {
    ARM: c.M('enemyArmor', { color: armorTint, textureRepeat: [0.3, 0.3], ...flat }),
    armDark: c.M('enemyArmor', { color: 0x2b2a26, textureRepeat: [0.3, 0.3], ...flat }),
    armCyl: c.M('enemyArmor', { color: armorTint, ...flat }),
    // 生地金属は roughnessMap を外して一様に粗くする（鏡面のギラつきを殺す）
    // CP17: WORN/BARE/RUST は albedo luma 0.55〜0.69 相当で、ARM/FRAME/armDark（0.16〜0.30）
    // より遥かに明るいまま取り残されていた。ピストン筒・ノズルベル・弾薬箱・靴底・
    // リベットなど表面積の大きい箇所に使われているため、ここが交戦距離での
    // 「淡く浮く」の主因だった。自機の暗色化（CP16）と揃うよう luma 0.31〜0.41 帯に落とす。
    // BARE だけ僅かに明るく残し、量産機の「小物だけタイトなハイライト」を維持する。
    FRAME: c.M('frame', { color: 0x474c53, textureRepeat: [0.55, 0.55], envMapIntensity: 0.4, roughnessMap: null, roughness: 0.78 }),
    WORN: c.M('metalWorn', { color: 0x554f47, textureRepeat: [0.55, 0.55], envMapIntensity: 0.35, roughnessMap: null, roughness: 0.66 }),
    BARE: c.M('metalBare', { color: 0x6c695d, envMapIntensity: 0.5, roughnessMap: null, roughness: 0.34 }),
    RUST: c.M('rustedSteel', { color: 0x5c5347, textureRepeat: [0.45, 0.45], envMapIntensity: 0.42 }),
    HAZ: c.M('hazardStripe', { textureRepeat: [0.8, 0.8], envMapIntensity: 0.5 }),
    // 円筒に巻くハザード帯（UV が 0..1 一周なので周方向に細かく刻む）
    HAZC: c.M('hazardStripe', { textureRepeat: [9, 1], envMapIntensity: 0.5 }),
    RUB: c.M('rubber'),
  };
}

/* ================================================================== *
 * MT（二脚の量産機／全高 約 7.5 m）
 * ================================================================== */

function buildBiped(materials, seed) {
  const c = makeCtx(materials);
  const { A, An, G, Gp } = c;
  const rng = rngOf(seed * 977 + 13);
  const label = UNIT_LABELS[Math.floor(rng() * UNIT_LABELS.length) % UNIT_LABELS.length];

  const P = palette(c);
  const { ARM, FRAME, WORN, BARE, RUST, HAZ, RUB, armDark, armCyl } = P;

  const root = new THREE.Group();
  root.name = 'mt';

  /* ---------------- 腰 ---------------- */
  const hip = Gp(root, 0, HIP_Y, 0, 'hip');
  A(hip, box(2.35, 1.0, 1.75, 0.05), FRAME, 0, -0.1, 0);
  A(hip, taper(2.6, 2.2, 0.55, 1.9, 0.05), ARM, 0, 0.35, 0.0); // 腰上面の装甲
  A(hip, box(2.0, 0.5, 0.45, 0.04), armDark, 0, -0.35, 0.95); // 前面プレート
  A(hip, box(1.5, 0.45, 0.35, 0.04), RUST, 0, -0.3, -0.95); // 後部の錆びたブロック
  A(hip, cylX(0.42, 0.42, 2.7, 10), RUST, 0, -0.42, 0); // 股関節シャフト
  c.rivets(
    hip,
    [[-0.85, 0.62, 0.6], [-0.3, 0.62, 0.6], [0.3, 0.62, 0.6], [0.85, 0.62, 0.6],
     [-0.85, 0.62, -0.6], [-0.3, 0.62, -0.6], [0.3, 0.62, -0.6], [0.85, 0.62, -0.6]],
    0.06, 0.06, BARE, 'y',
  );

  /* ---------------- 脚 ---------------- */
  const legs = [];
  for (const side of [-1, 1]) {
    const leg = Gp(hip, side * 1.15, -0.5, 0, 'leg');

    // 大腿：フレーム芯 + 外側/前面の装甲板
    A(leg, cylX(0.38, 0.38, 1.36, 10), FRAME, side * -0.1, 0, 0);
    A(leg, cylX(0.44, 0.44, 0.3, 10), RUST, side * 0.42, 0, 0); // 錆びた軸受けカラー
    A(leg, box(0.84, 1.7, 1.08, 0.05), FRAME, 0, -0.9, 0);
    A(leg, box(0.34, 1.62, 1.32, 0.045), ARM, side * 0.58, -0.88, 0.02);
    A(leg, box(0.98, 1.46, 0.3, 0.045), ARM, 0, -0.85, 0.66);
    A(leg, cylY(0.16, 0.16, 0.9, 8), WORN, 0, -0.42, -0.72); // 大腿ピストン筒
    A(leg, cylY(0.09, 0.09, 0.95, 8), BARE, 0, -1.2, -0.72); // ロッド
    if (side > 0) c.decal(leg, stencilTex(label), 0.85, 0.42, side * 0.78, -0.95, 0.02, 0, side * Math.PI / 2, 0);

    // 膝
    const knee = Gp(leg, 0, -1.8, 0, 'knee');
    A(knee, box(0.9, 0.72, 1.06, 0.05), FRAME, 0, 0, 0);
    A(knee, cylX(0.45, 0.45, 1.52, 12), FRAME, 0, 0, 0);
    A(knee, cylX(0.2, 0.2, 1.62, 8), WORN, 0, 0, 0); // ハブ
    A(knee, box(0.8, 0.66, 0.28, 0.04), armDark, 0, 0.06, 0.66, -0.25, 0, 0); // 膝当て

    // 脛
    A(knee, box(0.86, 1.5, 1.02, 0.05), FRAME, 0, -0.82, 0);
    A(knee, box(0.34, 1.44, 1.22, 0.045), ARM, side * 0.55, -0.8, 0.0);
    A(knee, taper(1.06, 0.94, 1.36, 0.32, 0.045), ARM, 0, -0.8, 0.66);
    A(knee, box(0.84, 1.0, 0.4, 0.04), armDark, 0, -0.62, -0.66); // ふくらはぎ
    // 脛の露出ピストン（前面 2 本）
    for (const px of [-0.42, 0.42]) {
      A(knee, cylY(0.135, 0.135, 0.78, 8), WORN, px, -0.42, 0.98);
      A(knee, cylY(0.078, 0.078, 0.86, 8), BARE, px, -1.14, 0.98);
    }
    A(knee, hose([[side * 0.42, -0.1, -0.62], [side * 0.5, -0.75, -0.78], [side * 0.36, -1.35, -0.6]], 0.075), RUB);
    c.decal(knee, rustStreakTex(), 0.9, 0.75, side * 0.78, -0.55, 0.02, 0, side * Math.PI / 2, 0);

    // 足首・足
    const ankle = Gp(knee, 0, -1.55, 0, 'ankle');
    A(ankle, cylX(0.32, 0.32, 0.98, 10), RUST, 0, 0, 0);
    A(ankle, box(1.85, 0.32, 3.0, 0.05), FRAME, 0, -0.29, 0.25); // 接地する厚いソール
    A(ankle, taper(1.86, 1.5, 0.46, 2.5, 0.05), armDark, 0, -0.03, 0.3);
    A(ankle, box(1.7, 0.3, 0.8, 0.04), RUST, 0, -0.27, 2.06); // つま先
    A(ankle, wedge(0.6, 0.34, 1.66), FRAME, 0, -0.24, 2.42, 0, 0, Math.PI);
    A(ankle, box(1.56, 0.08, 0.52, 0.02), HAZ, 0, -0.09, 2.06); // つま先のハザード帯
    A(ankle, box(1.05, 0.5, 0.5, 0.04), FRAME, 0, -0.14, -1.5); // かかと

    legs.push({ root: leg, knee, ankle, side });
  }

  /* ---------------- 胴（コクピット） ---------------- */
  const torso = Gp(hip, 0, 0.75, 0, 'torso');
  A(torso, box(2.1, 0.7, 1.6, 0.05), FRAME, 0, -0.3, 0); // 腰接続
  A(torso, cylY(0.75, 0.85, 0.5, 12), RUST, 0, -0.42, 0); // 旋回リング
  const hull = A(torso, taper(3.15, 2.95, 1.9, 2.3, 0.06, 0.14), ARM, 0, 0.72, 0);
  hull.name = 'hull';
  A(torso, box(3.0, 0.18, 2.05, 0.04), armDark, 0, 1.72, -0.05); // ルーフ
  A(torso, box(2.95, 1.05, 0.42, 0.05), ARM, 0, 0.72, 1.28, -0.32, 0, 0); // 傾斜前面装甲
  // 乗降ハッチ（中心を外した実用的な配置）＋覗き窓
  A(torso, box(1.05, 0.85, 0.14, 0.03), armDark, -0.72, 1.0, 1.33, -0.32, 0, 0);
  A(torso, box(0.62, 0.2, 0.08, 0.02), 'glassDark', -0.72, 1.16, 1.4, -0.32, 0, 0);
  A(torso, cylX(0.05, 0.05, 0.24, 6), BARE, -0.16, 1.28, 1.38, -0.32, 0, 0); // ヒンジ
  A(torso, cylX(0.05, 0.05, 0.24, 6), BARE, -0.16, 0.74, 1.24, -0.32, 0, 0);
  A(torso, box(1.5, 0.34, 0.16, 0.03), FRAME, 0.78, 1.06, 1.34, -0.32, 0, 0); // 増加装甲板
  A(torso, box(2.9, 0.16, 0.3, 0.03), armDark, 0, 1.45, 1.24, -0.32, 0, 0); // 庇
  // 側面スポンソン + 排熱ルーバー
  for (const s of [-1, 1]) {
    A(torso, box(0.42, 1.25, 1.5, 0.045), armDark, s * 1.66, 0.62, -0.15);
    A(torso, box(0.2, 0.9, 0.9, 0.03), FRAME, s * 1.9, 0.62, -0.2);
  }
  for (let i = 0; i < 4; i++) {
    A(torso, box(2.1, 0.11, 0.24, 0.02), FRAME, 0, 0.28 + i * 0.26, -1.16, -0.3, 0, 0);
  }
  A(torso, box(2.3, 1.2, 0.35, 0.045), RUST, 0, 1.05, -1.2); // 背面パネル（錆）
  // 溶接ビード
  c.weld(torso, 3.0, 0, -0.2, 1.13, 'x', WORN);
  c.weld(torso, 3.0, 0, 1.62, 1.05, 'x', WORN);
  c.weld(torso, 2.2, 1.55, 0.72, 0, 'z', WORN);
  c.weld(torso, 2.2, -1.55, 0.72, 0, 'z', WORN);
  c.rivets(
    torso,
    [[-1.3, 1.64, 0.85], [-0.65, 1.64, 0.85], [0, 1.64, 0.85], [0.65, 1.64, 0.85], [1.3, 1.64, 0.85],
     [-1.3, 1.64, -0.9], [-0.65, 1.64, -0.9], [0, 1.64, -0.9], [0.65, 1.64, -0.9], [1.3, 1.64, -0.9],
     [-1.52, 0.1, 0.6], [-1.52, 0.1, -0.6], [1.52, 0.1, 0.6], [1.52, 0.1, -0.6]],
    0.06, 0.06, BARE, 'y',
  );
  c.decal(torso, stencilTex(label), 1.5, 0.75, -1.6, 0.75, 0.55, 0, -Math.PI / 2, 0);
  c.decal(torso, stencilTex('MT', { bars: false, size: 130 }), 1.1, 0.55, 1.6, 1.0, 0.4, 0, Math.PI / 2, 0);
  c.decal(torso, rustStreakTex(), 1.6, 1.1, 0, 0.9, 1.19, -0.32, 0, 0);

  /* ---------------- 頭（センサ） ---------------- */
  const head = Gp(torso, 0, 2.02, 0.62, 'head');
  A(head, cylY(0.36, 0.44, 0.5, 10), FRAME, 0, -0.32, -0.2);
  A(head, box(1.0, 0.45, 0.9, 0.04), FRAME, 0, -0.16, -0.35); // 首の付け根の張り出し
  A(head, taper(1.5, 1.28, 0.68, 1.05, 0.05), armDark, 0, 0.1, 0);
  A(head, box(1.56, 0.22, 0.9, 0.035), ARM, 0, 0.46, 0.06, 0.2, 0, 0); // 庇
  A(head, box(1.3, 0.2, 0.24, 0.03), ARM, 0, -0.26, 0.44); // 顎
  const visor = An(head, box(1.02, 0.15, 0.06, 0.015), c.E(0xff6a12, 3.2), 0, 0.06, 0.5);
  visor.name = 'visor';
  A(head, cylX(0.17, 0.17, 1.66, 8), WORN, 0, 0.05, -0.16); // 側面センサポッド
  A(head, box(0.26, 0.3, 0.34, 0.03), FRAME, 0.78, 0.05, -0.1);
  A(head, box(0.26, 0.3, 0.34, 0.03), FRAME, -0.78, 0.05, -0.1);
  A(head, cylY(0.035, 0.03, 0.95, 6), BARE, 0.5, 0.7, -0.35, 0, 0, 0.16);
  const beacon = An(head, sph(0.05, 8), c.E(0xff3a2a, 3.0), 0.58, 1.17, -0.35);

  /* ---------------- 右腕：重機関砲 ---------------- */
  const armR = G(torso, -1.92, 1.05, 0, 'armR');
  A(armR, taper(1.35, 1.15, 1.15, 1.75, 0.05), armDark, -0.16, 0.3, -0.05); // 肩アーマー
  A(armR, box(1.42, 0.16, 0.5, 0.03), HAZ, -0.16, 0.9, 0.55);
  A(armR, cylX(0.42, 0.42, 0.7, 10), RUST, 0.25, 0.1, 0);
  A(armR, box(0.82, 0.95, 0.86, 0.045), FRAME, -0.05, -0.5, 0);
  A(armR, hose([[0.3, 0.25, -0.35], [0.55, -0.35, -0.5], [0.42, -0.95, -0.3]], 0.07), RUB);

  const cannon = Gp(armR, -0.05, -1.05, 0, 'cannon');
  A(cannon, box(0.95, 0.9, 2.3, 0.045), FRAME, 0, 0, 0.85); // 機関部
  A(cannon, box(1.0, 0.24, 1.7, 0.03), armDark, 0, 0.55, 0.9); // 放熱シールド
  A(cannon, box(0.62, 0.85, 1.15, 0.04), FRAME, -0.78, -0.12, 0.35); // 角形の弾薬箱
  A(cannon, box(0.66, 0.14, 1.2, 0.03), HAZ, -0.78, 0.34, 0.35);
  A(cannon, box(0.2, 0.5, 0.5, 0.03), FRAME, -0.42, -0.1, 0.35);
  A(cannon, hose([[-0.42, -0.28, 0.45], [-0.24, -0.4, 0.72], [-0.04, -0.34, 0.98]], 0.1), RUB); // 給弾ベルト
  A(cannon, cylZ(0.27, 0.29, 1.5, 12), WORN, 0, 0.02, 2.35); // 砲身シュラウド
  for (let i = 0; i < 3; i++) A(cannon, ringZ(0.3, 0.05, 12), FRAME, 0, 0.02, 1.85 + i * 0.45);
  A(cannon, cylZ(0.15, 0.16, 1.5, 10), FRAME, 0, 0.02, 3.5);
  A(cannon, cylZ(0.24, 0.24, 0.45, 10), FRAME, 0, 0.02, 4.15); // マズルブレーキ
  A(cannon, box(0.62, 0.1, 0.3, 0.02), FRAME, 0, 0.02, 4.12);
  A(cannon, cylZ(0.1, 0.1, 1.3, 8), BARE, 0, 0.5, 1.75); // 復座ロッド
  A(cannon, box(0.3, 0.3, 0.5, 0.03), WORN, 0, 0.5, 0.95);
  const muzzle = new THREE.Object3D();
  muzzle.name = 'muzzle';
  muzzle.position.set(0, 0.02, 4.45);
  cannon.add(muzzle);

  /* ---------------- 左腕：スラブ盾 ---------------- */
  const armL = G(torso, 1.92, 1.05, 0, 'armL');
  A(armL, taper(1.35, 1.15, 1.15, 1.75, 0.05), armDark, 0.16, 0.3, -0.05);
  A(armL, cylX(0.42, 0.42, 0.7, 10), RUST, -0.25, 0.1, 0);
  A(armL, box(0.82, 0.95, 0.86, 0.045), FRAME, 0.05, -0.5, 0);
  A(armL, box(0.7, 0.7, 0.7, 0.04), WORN, 0.1, -1.15, 0.1);
  // 盾（少し前傾・外向き）
  const shield = G(armL, 0.62, -1.25, 0.42, 'shield');
  shield.rotation.set(0, -0.12, 0.1);
  A(shield, box(0.26, 3.1, 2.15, 0.05, 0.22), ARM, 0, 0, 0);
  A(shield, box(0.12, 3.2, 0.22, 0.03), FRAME, 0.12, 0, 1.02); // 縁のフレーム
  A(shield, box(0.12, 3.2, 0.22, 0.03), FRAME, 0.12, 0, -1.02);
  A(shield, box(0.16, 0.24, 2.2, 0.03), FRAME, 0.13, 1.5, 0);
  A(shield, box(0.16, 0.24, 2.2, 0.03), FRAME, 0.13, -1.5, 0);
  A(shield, box(0.22, 2.5, 0.36, 0.04), armDark, 0.16, 0.15, 0); // 中央リブ
  A(shield, box(0.1, 0.2, 1.1, 0.02), 'glassDark', 0.2, 1.05, 0); // のぞき窓
  A(shield, box(0.14, 0.4, 2.1, 0.03), HAZ, 0.16, -1.28, 0);
  A(shield, box(0.35, 0.5, 0.55, 0.04), RUST, -0.2, -1.3, 0.4); // 裏の増加装甲ブロック
  c.rivets(
    shield,
    [[0.2, 1.42, 0.85], [0.2, 0.7, 0.85], [0.2, 0.0, 0.85], [0.2, -0.7, 0.85], [0.2, -1.42, 0.85],
     [0.2, 1.42, -0.85], [0.2, 0.7, -0.85], [0.2, 0.0, -0.85], [0.2, -0.7, -0.85], [0.2, -1.42, -0.85]],
    0.07, 0.07, BARE, 'x',
  );
  c.decal(shield, stencilTex(label), 1.55, 0.78, 0.31, 0.1, 0.0, 0, Math.PI / 2, Math.PI / 2);
  c.decal(shield, rustStreakTex(), 1.6, 1.2, 0.3, -0.5, 0, 0, Math.PI / 2, Math.PI / 2);
  // 盾のブレース
  A(armL, cylZ(0.09, 0.09, 0.9, 6), BARE, 0.35, -0.8, 0.4, 0.5, 0.3, 0);
  A(armL, cylZ(0.09, 0.09, 0.9, 6), BARE, 0.35, -1.8, 0.4, -0.5, 0.3, 0);

  /* ---------------- 背部スラスタパック ---------------- */
  const pack = G(torso, 0, 0.95, -1.55, 'pack');
  A(pack, box(2.3, 1.5, 0.85, 0.05), FRAME, 0, 0, 0);
  A(pack, box(2.4, 0.22, 0.95, 0.03), armDark, 0, 0.82, 0.02);
  for (const s of [-1, 1]) {
    A(pack, cylZ(0.28, 0.28, 1.0, 10), WORN, s * 0.86, 0.55, -0.15); // 燃料タンク
    A(pack, ringZ(0.3, 0.045, 10), BARE, s * 0.86, 0.55, 0.15);
    A(pack, hose([[s * 0.86, 0.55, -0.6], [s * 0.75, 0.0, -0.7], [s * 0.62, -0.45, -0.42]], 0.06), RUB);
  }
  for (let i = 0; i < 5; i++) A(pack, box(1.7, 0.5, 0.07, 0.02), WORN, 0, -0.15, -0.5 - i * 0.075); // 放熱フィン
  A(pack, box(0.3, 1.9, 1.5, 0.04), armDark, 0, 0.1, -0.62); // 中央の背骨（左右対称の「顔」化を崩す）
  A(pack, box(0.46, 0.34, 0.34, 0.03), RUST, 0, -0.66, -0.5);
  const nozzles = [];
  for (const s of [-1, 1]) {
    A(pack, bell(0.26, 0.42, 0.72, 14), WORN, s * 0.62, -0.45, -0.62, 0, 0, 0);
    An(pack, cylZ(0.24, 0.24, 0.04, 12), c.E(0xff7a2a, 1.3), s * 0.62, -0.45, -0.72);
    // ノズル口の十字桟（真後ろから「目」に見えるのを崩す）
    A(pack, box(0.8, 0.07, 0.07, 0.02), FRAME, s * 0.62, -0.45, -0.95);
    A(pack, box(0.07, 0.8, 0.07, 0.02), FRAME, s * 0.62, -0.45, -0.95);
    const node = new THREE.Object3D();
    node.position.set(s * 0.62, -0.45, -1.05);
    node.rotation.y = Math.PI; // +Z がノズルの外向き
    pack.add(node);
    nozzles.push(node);
  }
  // 警告灯
  A(pack, cylY(0.11, 0.13, 0.16, 8), FRAME, -0.95, 0.98, 0);
  const strobe = An(pack, sph(0.13, 8), c.E(0xffa018, 3.4), -0.95, 1.13, 0);
  A(pack, ringY(0.14, 0.02, 8), BARE, -0.95, 1.13, 0);
  c.decal(pack, rustStreakTex(), 1.6, 0.9, 0, 0.1, 0.45, 0, 0, 0);

  /* ---------------- 仕上げ ---------------- */
  root.traverse((o) => {
    if (o.isMesh && !o.userData.noMerge) o.castShadow = true;
  });
  const prims = c.prims;
  bakeStatic(root);
  const draws = countDraws(root);

  let t = rng() * 10;
  const model = {
    root,
    hip,
    torso,
    head,
    legs,
    cannon,
    armR,
    armL,
    muzzle,
    nozzles,
    visor,
    variant: 'mt',
    stats: { prims, draws },
    update(dt, state) {
      t += dt || 0;
      // 警告灯のフラッシュ（共有マテリアルを汚さないようスケールで表現）
      const f = Math.pow(Math.max(0, Math.sin(t * 3.4)), 6);
      strobe.scale.setScalar(0.55 + f * 0.9);
      beacon.scale.setScalar(0.7 + Math.pow(Math.max(0, Math.sin(t * 2.1 + 1.2)), 8) * 0.9);
      // アンテナの微振動 + バイザーの微かな明滅
      head.rotation.z = Math.sin(t * 0.9) * 0.012;
      const alert = state && state.alert ? 1 : 0;
      visor.scale.x = 1 + Math.sin(t * 7.0) * 0.02 * (1 + alert * 3);
    },
  };
  return model;
}

/* ================================================================== *
 * 固定砲台（全高 約 5 m・構造物にボルト留め）
 * ================================================================== */

function buildTurret(materials, seed) {
  const c = makeCtx(materials);
  const { A, An, G, Gp } = c;
  const rng = rngOf(seed * 613 + 71);
  const label = UNIT_LABELS[Math.floor(rng() * UNIT_LABELS.length) % UNIT_LABELS.length];

  const P = palette(c);
  const { ARM, FRAME, WORN, BARE, RUST, HAZ, RUB, armDark, armCyl } = P;

  const root = new THREE.Group();
  root.name = 'turret';

  /* ---------------- 基部：構造物にボルト留めされたフランジ ---------------- */
  const base = Gp(root, 0, 0, 0, 'base');
  A(base, box(4.3, 0.3, 4.3, 0.05), FRAME, 0, 0.15, 0); // ベースフランジ
  A(base, box(4.5, 0.12, 4.5, 0.03), RUST, 0, 0.04, 0); // 構造物との合わせ面
  const bolt = [];
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2 + 0.26;
    bolt.push([Math.cos(a) * 1.82, 0.33, Math.sin(a) * 1.82]);
  }
  c.rivets(base, bolt, 0.12, 0.18, BARE, 'y');
  // ガセット（フランジと台座をつなぐ三角補強）
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
    const g = A(base, wedge(0.95, 0.8, 0.14), FRAME, Math.cos(a) * 1.5, 0.7, Math.sin(a) * 1.5);
    g.rotation.y = -a + Math.PI / 2;
  }
  A(base, cylY(1.5, 1.75, 1.0, 16), FRAME, 0, 0.8, 0); // 台座
  A(base, box(1.2, 0.5, 0.5, 0.04), RUST, 0, 0.45, 1.75); // ケーブル引込みボックス
  A(base, hose([[0, 0.62, 1.9], [0.25, 0.34, 2.4], [1.1, 0.16, 2.7]], 0.11), RUB);
  A(base, cylY(1.78, 1.72, 0.62, 16), armCyl, 0, 1.6, 0); // 装甲リング
  A(base, cylY(1.82, 1.82, 0.2, 16), P.HAZC, 0, 1.72, 0); // ハザード帯
  const ringBolts = [];
  for (let i = 0; i < 14; i++) {
    const a = (i / 14) * Math.PI * 2;
    ringBolts.push([Math.cos(a) * 1.55, 1.92, Math.sin(a) * 1.55]);
  }
  c.rivets(base, ringBolts, 0.055, 0.08, WORN, 'y');
  A(base, cylY(1.24, 1.3, 0.24, 16), WORN, 0, 2.0, 0); // 旋回レース
  c.decal(base, stencilTex(label), 1.15, 0.58, 0, 1.6, 1.84, 0, 0, 0);
  // 台座の縦リブ
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 + 0.4;
    const r = A(base, box(0.26, 0.95, 0.2, 0.03), WORN, Math.cos(a) * 1.6, 0.8, Math.sin(a) * 1.6);
    r.rotation.y = -a + Math.PI / 2;
  }

  /* ---------------- 旋回部 ---------------- */
  const yaw = Gp(root, 0, 2.1, 0, 'yaw');
  A(yaw, cylY(1.2, 1.2, 0.22, 16), FRAME, 0, 0.04, 0);
  A(yaw, taper(3.35, 3.0, 1.95, 3.2, 0.07, 0.2), ARM, 0, 1.0, -0.15); // 主ハウジング
  A(yaw, box(3.0, 0.22, 2.9, 0.04), armDark, 0, 2.06, -0.15); // ルーフ
  A(yaw, box(2.5, 1.5, 0.55, 0.06), armDark, 0, 1.05, 1.5, -0.22, 0, 0); // 傾斜マントレット
  A(yaw, box(1.5, 0.55, 0.32, 0.03), FRAME, 0, 1.85, 1.4, -0.22, 0, 0);
  // 側面の弾薬箱 + むき出しの給弾
  for (const s of [-1, 1]) {
    A(yaw, box(0.7, 1.05, 1.7, 0.045), armDark, s * 1.78, 0.9, -0.45);
    A(yaw, box(0.74, 0.18, 1.75, 0.03), HAZ, s * 1.78, 1.48, -0.45);
    A(yaw, hose([[s * 1.7, 1.45, 0.32], [s * 1.15, 1.85, 0.85], [s * 0.6, 1.6, 1.1]], 0.14), RUB);
    A(yaw, cylX(0.22, 0.22, 0.4, 8), BARE, s * 1.5, 1.45, 0.4);
    A(yaw, box(0.16, 1.0, 1.0, 0.03), FRAME, s * 1.72, 0.35, -0.45);
  }
  A(yaw, box(2.4, 1.0, 0.6, 0.045), FRAME, 0, 1.25, -1.85); // カウンターウェイト
  for (let i = 0; i < 5; i++) A(yaw, box(2.0, 0.45, 0.07, 0.02), WORN, 0, 0.55, -1.7 - i * 0.095); // 放熱フィン
  A(yaw, hose([[0.95, 0.6, -2.0], [1.4, 0.05, -2.2], [1.65, -0.55, -1.75]], 0.09), RUB); // 垂れ下がるケーブル
  c.weld(yaw, 3.2, 0, 0.1, 1.45, 'x', WORN);
  c.weld(yaw, 3.2, 0, 1.95, 1.4, 'x', WORN);
  c.rivets(
    yaw,
    [[-1.3, 2.0, 1.0], [-0.65, 2.0, 1.0], [0, 2.0, 1.0], [0.65, 2.0, 1.0], [1.3, 2.0, 1.0],
     [-1.3, 2.0, -1.25], [-0.65, 2.0, -1.25], [0, 2.0, -1.25], [0.65, 2.0, -1.25], [1.3, 2.0, -1.25]],
    0.065, 0.07, BARE, 'y',
  );
  c.decal(yaw, stencilTex(label), 1.5, 0.75, -1.6, 1.05, 0.3, 0, -Math.PI / 2, 0);
  c.decal(yaw, rustStreakTex(), 1.6, 1.1, 1.6, 0.8, 0.25, 0, Math.PI / 2, 0);
  c.decal(yaw, rustStreakTex(), 1.5, 1.0, -1.6, 0.7, -0.6, 0, -Math.PI / 2, 0);

  // センサヘッド
  const head = Gp(yaw, 0, 2.32, 0.6, 'head');
  A(head, cylY(0.22, 0.26, 0.3, 8), FRAME, 0, -0.2, 0);
  A(head, taper(1.1, 0.95, 0.46, 0.72, 0.035), FRAME, 0, 0.05, 0);
  A(head, box(1.14, 0.15, 0.62, 0.03), armDark, 0, 0.29, 0.06, 0.2, 0, 0);
  A(head, box(0.96, 0.24, 0.08, 0.02), armDark, 0, 0.02, 0.34);
  const visor = An(head, box(0.84, 0.13, 0.05, 0.015), c.E(0xff6a12, 3.1), 0, 0.02, 0.38);
  A(head, cylY(0.03, 0.025, 0.8, 6), BARE, -0.42, 0.5, -0.15, 0, 0, 0.2);

  // 警告灯（回転灯）
  A(yaw, cylY(0.15, 0.19, 0.22, 8), FRAME, -1.1, 2.16, -0.95);
  const strobe = An(yaw, sph(0.17, 10), c.E(0xffa018, 3.4), -1.1, 2.36, -0.95);
  A(yaw, ringY(0.185, 0.022, 10), BARE, -1.1, 2.36, -0.95);
  A(yaw, cylY(0.03, 0.03, 0.4, 6), BARE, -1.1, 2.36, -0.95);

  /* ---------------- 俯仰部：連装砲 ---------------- */
  const cannon = Gp(yaw, 0, 1.1, 1.0, 'cannon');
  A(cannon, box(1.7, 0.9, 1.25, 0.05), FRAME, 0, 0, 0.05);
  A(cannon, cylX(0.3, 0.3, 2.3, 10), RUST, 0, 0, 0);
  A(cannon, box(1.85, 0.55, 0.38, 0.04), armDark, 0, 0.45, 0.45, -0.25, 0, 0);
  for (const s of [-1, 1]) {
    A(cannon, cylZ(0.28, 0.3, 1.6, 12), WORN, s * 0.52, -0.02, 1.3);
    for (let i = 0; i < 3; i++) A(cannon, ringZ(0.31, 0.05, 12), FRAME, s * 0.52, -0.02, 0.85 + i * 0.45);
    A(cannon, cylZ(0.17, 0.18, 1.7, 10), FRAME, s * 0.52, -0.02, 2.7);
    A(cannon, cylZ(0.25, 0.25, 0.42, 10), WORN, s * 0.52, -0.02, 3.5);
    A(cannon, box(0.6, 0.1, 0.3, 0.02), WORN, s * 0.52, -0.02, 3.46);
    // 俯仰ピストン
    A(cannon, cylZ(0.12, 0.12, 0.9, 8), WORN, s * 0.85, -0.5, -0.4, 0.35, 0, 0);
    A(cannon, cylZ(0.07, 0.07, 0.85, 8), BARE, s * 0.85, -0.24, 0.28, 0.35, 0, 0);
  }
  const muzzle = new THREE.Object3D();
  muzzle.name = 'muzzle';
  muzzle.position.set(0, -0.02, 3.8);
  cannon.add(muzzle);

  root.traverse((o) => {
    if (o.isMesh && !o.userData.noMerge) o.castShadow = true;
  });
  const prims = c.prims;
  bakeStatic(root);
  const draws = countDraws(root);

  let t = rng() * 10;
  return {
    root,
    hip: base,
    torso: yaw,
    yaw,
    head,
    legs: [],
    cannon,
    muzzle,
    nozzles: [],
    visor,
    variant: 'turret',
    stats: { prims, draws },
    update(dt) {
      t += dt || 0;
      const f = Math.pow(Math.max(0, Math.sin(t * 2.6)), 5);
      strobe.scale.setScalar(0.5 + f * 1.0);
      visor.scale.x = 1 + Math.sin(t * 6.2) * 0.03;
    },
  };
}

/* ================================================================== *
 * 公開 API
 * ================================================================== */

/**
 * 量産機の見た目を組む。
 * @param {object} opts
 * @param {import('../fx/materials.js').MaterialLibrary} opts.materials
 * @param {'mt'|'turret'} [opts.variant]
 * @param {number} [opts.seed] 部隊番号デカールの選択に使う
 */
export function buildMT({ materials, variant = 'mt', seed = 0 } = {}) {
  return variant === 'turret' ? buildTurret(materials, seed) : buildBiped(materials, seed);
}

export default buildMT;
