/**
 * NEXT（プレイヤー機／ボス機）の手続き的モデル。
 *
 * 設計方針：
 *  - すべて小さなベベル付きプリミティブの積層で作る。ExtrudeGeometry の
 *    bevel を使って「本物の面取り」を持たせ、輪郭ポリゴンの角も落とすことで
 *    12 辺すべてが面取りされた箱を得る（＝レゴ的な見た目を避ける）。
 *  - AC4/fA のシェイプランゲージ：胴は細く前後に深い、肩は大きく張り出す、
 *    脚は全高の 55% 以上、装甲は「大きな面 + 段差 + 細い縁取り」の 3 層構成。
 *  - ボーン（Object3D）ごとにマテリアル単位でジオメトリをマージし、
 *    ドローコールを 50 前後に抑える。アニメーションするパーツは除外。
 *
 * 座標系：1 unit = 1 m、Y-up、機体前方 +Z、原点は両足の接地中心。
 */

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const DEG = Math.PI / 180;
const TAU = Math.PI * 2;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;
const damp = (a, b, l, dt) => lerp(a, b, 1 - Math.exp(-l * dt));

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

/** 2D 輪郭を Z 方向に押し出す。両端に面取りが付く。 */
function plateRaw(pts, depth, bev) {
  const b = Math.max(0.0006, Math.min(bev, depth * 0.38));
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

const keyPts = (pts) => pts.map((p) => n2(p[0]) + ',' + n2(p[1])).join(';');
/** 輪郭をスケールするヘルパ（段差パネル作成用） */
const sc = (pts, kx, ky = kx, dx = 0, dy = 0) => pts.map((p) => [p[0] * kx + dx, p[1] * ky + dy]);

/** XY 断面 → +Z 押し出し（前後方向に厚みを持つ板） */
function plateZ(pts, depth, bev = 0.03) {
  return cached('pz|' + keyPts(pts) + '|' + n2(depth) + '|' + n2(bev), () => plateRaw(pts, depth, bev));
}
/** ZY 断面（shape の x = ワールド z） → X 方向に押し出し（側面プロファイル板） */
function plateX(pts, width, bev = 0.03) {
  return cached('px|' + keyPts(pts) + '|' + n2(width) + '|' + n2(bev), () => {
    const g = plateRaw(pts, width, bev);
    g.rotateY(-Math.PI / 2);
    return g;
  });
}
/** XZ 断面（shape の y = ワールド z） → Y 方向に押し出し（水平板） */
function plateY(pts, height, bev = 0.03) {
  return cached('py|' + keyPts(pts) + '|' + n2(height) + '|' + n2(bev), () => {
    const g = plateRaw(pts, height, bev);
    g.rotateX(Math.PI / 2);
    return g;
  });
}

/** 12 辺すべて面取りされた箱 */
function box(w, h, d, bev = 0.03, cut = null) {
  const c = Math.max(0.0008, Math.min(cut == null ? bev : cut, w * 0.45, h * 0.45));
  const hw = w / 2;
  const hh = h / 2;
  return plateZ(
    [
      [-hw + c, -hh],
      [hw - c, -hh],
      [hw, -hh + c],
      [hw, hh - c],
      [hw - c, hh],
      [-hw + c, hh],
      [-hw, hh - c],
      [-hw, -hh + c],
    ],
    d,
    bev,
  );
}
/** 上下で幅が変わる箱（テーパー） */
function taperBox(wBot, wTop, h, d, bev = 0.03, cut = 0.045) {
  const c = Math.min(cut, wTop * 0.4, h * 0.3);
  const bt = wTop / 2;
  const bb = wBot / 2;
  const hh = h / 2;
  return plateZ(
    [
      [-bb + c, -hh],
      [bb - c, -hh],
      [bb, -hh + c],
      [bt, hh - c],
      [bt - c, hh],
      [-bt + c, hh],
      [-bt, hh - c],
      [-bb, -hh + c],
    ],
    d,
    bev,
  );
}

function cyl(rt, rb, h, seg = 12, open = false) {
  return cached(`cy|${n2(rt)}|${n2(rb)}|${n2(h)}|${seg}|${open}`, () => new THREE.CylinderGeometry(rt, rb, h, seg, 1, open));
}
/** +Z 方向を軸にした円柱（ピストン・砲身用） */
function cylZ(rt, rb, h, seg = 12) {
  return cached(`cz|${n2(rt)}|${n2(rb)}|${n2(h)}|${seg}`, () => {
    const g = new THREE.CylinderGeometry(rt, rb, h, seg, 1);
    g.rotateX(Math.PI / 2);
    return g;
  });
}
function sph(r, s = 10) {
  return cached(`sp|${n2(r)}|${s}`, () => new THREE.SphereGeometry(r, s, Math.max(4, s >> 1)));
}
function torus(r, t, seg = 16) {
  return cached(`to|${n2(r)}|${n2(t)}|${seg}`, () => new THREE.TorusGeometry(r, t, 6, seg));
}
/** ロケットノズル（ベル形状）。開口部は -Z を向く。 */
function nozzle(rThroat, rMouth, len, seg = 20) {
  return cached(`nz|${n2(rThroat)}|${n2(rMouth)}|${n2(len)}|${seg}`, () => {
    const pts = [];
    const N = 7;
    const wall = Math.max(0.012, rMouth * 0.07);
    for (let i = 0; i <= N; i++) {
      const u = i / N;
      pts.push(new THREE.Vector2(rThroat + (rMouth - rThroat) * Math.pow(u, 1.8), u * len));
    }
    for (let i = N; i >= 0; i--) {
      const u = i / N;
      pts.push(new THREE.Vector2(rThroat + (rMouth - rThroat) * Math.pow(u, 1.8) + wall, u * len));
    }
    const g = new THREE.LatheGeometry(pts, seg);
    g.rotateX(-Math.PI / 2); // +Y → -Z（開口が後方）
    g.translate(0, 0, len / 2);
    return g;
  });
}

/** ケーブル束（TubeGeometry） */
function cable(points, r, seg = 14) {
  const key = 'cb|' + points.map((p) => n2(p[0]) + ',' + n2(p[1]) + ',' + n2(p[2])).join(';') + '|' + n2(r);
  return cached(key, () => {
    const curve = new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(p[0], p[1], p[2])));
    return new THREE.TubeGeometry(curve, seg, r, 6, false);
  });
}

/* ------------------------------------------------------------------ *
 * マテリアル
 * ------------------------------------------------------------------ */

const FALLBACK_SPEC = {
  armorWhite: [0xc8ccd0, 0.35, 0.42],
  armorGrey: [0xaeb4ba, 0.55, 0.4],
  armorDark: [0x2a2e33, 0.7, 0.45],
  frame: [0x23272c, 0.85, 0.42],
  metalBare: [0x8d949c, 1.0, 0.28],
  metalWorn: [0x6a6f75, 0.9, 0.55],
  glassDark: [0x0c1116, 0.6, 0.12],
  rubber: [0x18191b, 0.1, 0.9],
  hazardStripe: [0xc8a52e, 0.5, 0.5],
  bossArmor: [0x5a1420, 0.72, 0.34],
  enemyArmor: [0x6a4a38, 0.6, 0.5],
  concrete: [0x6b6f73, 0.0, 0.9],
};
const FALLBACK = new Map();

function matOf(materials, name, overrides) {
  // 既に解決済みの THREE.Material が渡された場合はそのまま通す
  // （P.frame / P.dark を「近黒キャビティ材」に差し替えても M(P.xxx) 呼び出しが壊れないように）
  if (name && name.isMaterial) return name;
  let m = null;
  try {
    m = materials && typeof materials.get === 'function' ? materials.get(name, overrides) : null;
  } catch (e) {
    m = null;
  }
  if (m) return m;
  const key = overrides ? name + '|' + JSON.stringify(overrides) : name;
  if (!FALLBACK.has(key)) {
    const s = FALLBACK_SPEC[name] || FALLBACK_SPEC.armorGrey;
    const mm = new THREE.MeshStandardMaterial({ color: s[0], metalness: s[1], roughness: s[2] });
    if (overrides) {
      if (overrides.color != null) mm.color.set(overrides.color);
      if (overrides.roughness != null) mm.roughness = overrides.roughness;
      if (overrides.metalness != null) mm.metalness = overrides.metalness;
    }
    FALLBACK.set(key, mm);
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
    FALLBACK.set(
      key,
      new THREE.MeshBasicMaterial({ color: new THREE.Color(hex).multiplyScalar(intensity), toneMapped: false }),
    );
  }
  return FALLBACK.get(key);
}

/* ------------------------------------------------------------------ *
 * 静的メッシュのベイク
 * ------------------------------------------------------------------ */

/**
 * ボーン（アニメーションする Object3D）ごとに、その配下の静的メッシュを
 * マテリアル単位でまとめて 1 つのジオメトリに焼き込む。
 * ボーンより下の入れ子グループも階層をまたいで吸い上げるので、
 * 数百のプリミティブがボーンあたり数ドローコールまで落ちる。
 */
function bakeStatic(bakeRoots) {
  let merged = 0;
  const tmp = new THREE.Matrix4();
  for (const R of bakeRoots) {
    const buckets = new Map();
    const victims = [];
    const walk = (node, mat) => {
      for (const c of node.children) {
        if (bakeRoots.has(c)) continue;
        c.updateMatrix();
        const m = new THREE.Matrix4().multiplyMatrices(mat, c.matrix);
        if (c.isMesh) {
          if (c.userData.noMerge || c.children.length > 0) {
            walk(c, m);
            continue;
          }
          const key = c.material.uuid;
          if (!buckets.has(key)) buckets.set(key, { material: c.material, items: [] });
          buckets.get(key).items.push({ mesh: c, m });
          victims.push(c);
        } else {
          walk(c, m);
        }
      }
    };
    walk(R, tmp.identity().clone());

    for (const b of buckets.values()) {
      if (b.items.length < 2) continue;
      const geos = [];
      for (const it of b.items) {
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
      for (const it of b.items) if (it.mesh.parent) it.mesh.parent.remove(it.mesh);
      const mesh = new THREE.Mesh(out, b.material);
      mesh.castShadow = true;
      mesh.receiveShadow = false;
      mesh.name = (R.name || 'part') + '_batch';
      // このジオメトリだけは mergeGeometries が新規に作ったもので、共有キャッシュに
      // 載っていない。再出撃でモデルを作り直すとき、これだけを dispose する目印。
      mesh.userData.bakedGeometry = true;
      R.add(mesh);
      merged++;
    }
  }
  return merged;
}

/* ------------------------------------------------------------------ *
 * 本体
 * ------------------------------------------------------------------ */

/**
 * アセンブルのパーツ id → 形状係数（ASSEMBLE_SPEC 6.4）。
 *
 * 【重要】標準構成のパーツはすべて 1.00（= 恒等）。
 * これにより標準構成のモデルは従来と 1 バイトも変わらず、
 * メッシュ数 203 / 三角形 82,508 が保たれる（icheck 項目 6）。
 *
 * 係数はすべて既存の寸法テーブル D と、部位グループへの**一様スケール**にしか効かない。
 * 非一様スケールを使うと、回転する子（膝・肘）がせん断して破綻するため使わない。
 * メッシュもマテリアルも増減しないので draw call と三角形数は全構成で同じ。
 */
const PART_SHAPE = {
  // 頭部の大きさ
  HEAD_STD: { head: 1.00 },
  HEAD_LGT: { head: 0.88 },
  HEAD_HVY: { head: 1.16 },
  // コア＝肩幅と胸の高さ（コア本体は他部位の親なので一様スケールできない。
  // 肩の張り出しと胸の高さでシルエットを変える）
  CORE_STD: { shoulderX: 1.00, shoulderY: 1.00 },
  CORE_LGT: { shoulderX: 0.93, shoulderY: 0.97 },
  CORE_HVY: { shoulderX: 1.10, shoulderY: 1.04 },
  // 腕＝太さ（一様スケール）と各節の長さ
  ARMS_STD: { arm: 1.00, upperArm: 1.00, foreArm: 1.00 },
  ARMS_LGT: { arm: 0.90, upperArm: 1.02, foreArm: 1.04 },
  ARMS_HVY: { arm: 1.14, upperArm: 0.98, foreArm: 0.96 },
  // 脚＝脚長とスタンス幅。HIP_Y が D から導出されるので接地は自動的に保たれる
  LEGS_STD: { thigh: 1.00, shin: 1.00, ankleY: 1.00, hipX: 1.00 },
  LEGS_LGT: { thigh: 1.02, shin: 1.03, ankleY: 0.96, hipX: 0.92 },
  LEGS_HVY: { thigh: 0.97, shin: 0.96, ankleY: 1.10, hipX: 1.18 },
  // ブースタパック（ノズル径もまとめて変わる）
  BST_STD: { booster: 1.00 },
  BST_QB: { booster: 0.92 },
  BST_OB: { booster: 1.16 },
  // 武装
  WR_RIFLE: { rifle: 1.00 },
  WR_MG: { rifle: 0.86 },
  WR_CANNON: { rifle: 1.30 },
  WL_BLADE: { blade: 1.00 },
  WL_BLADE_L: { blade: 0.84 },
  WL_BLADE_H: { blade: 1.26 },
  SH_MISSILE: { shoulder: 1.00, tubes: 6 },
  SH_MISSILE_S: { shoulder: 0.86, tubes: 4 },
  SH_MISSILE_L: { shoulder: 1.22, tubes: 9 },

  // --- 以下は 10 種化で追加したパーツ（CP26）---
  HEAD_MIN: { head: 0.80 },
  HEAD_STL: { head: 0.92 },
  HEAD_SCAN: { head: 0.86 },
  // 頭部倍率の上限は 1.24 に抑えてある。全高は頭単体ではなく
  // 脚長・コアの胸高・ブースタ径の合算で決まるので、どれか一つを大きく振ると
  // 組み合わせ次第で契約（約 11.5 m）から離れる。
  HEAD_BAL: { head: 1.05 },
  HEAD_CMD: { head: 1.08 },
  HEAD_ARM: { head: 1.16 },
  HEAD_FORT: { head: 1.24 },

  CORE_MIN: { shoulderX: 0.86, shoulderY: 0.94 },
  CORE_AGI: { shoulderX: 0.96, shoulderY: 0.98 },
  CORE_EN: { shoulderX: 0.99, shoulderY: 1.00 },
  CORE_BAL: { shoulderX: 1.04, shoulderY: 1.01 },
  CORE_HEAT: { shoulderX: 1.07, shoulderY: 1.02 },
  CORE_TNK: { shoulderX: 1.14, shoulderY: 1.05 },
  CORE_FORT: { shoulderX: 1.20, shoulderY: 1.07 },

  ARMS_MIN: { arm: 0.82, upperArm: 1.04, foreArm: 1.06 },
  ARMS_AGI: { arm: 0.94, upperArm: 1.01, foreArm: 1.02 },
  ARMS_EN: { arm: 0.97, upperArm: 1.00, foreArm: 1.00 },
  ARMS_BAL: { arm: 1.05, upperArm: 0.99, foreArm: 0.99 },
  ARMS_STAB: { arm: 1.09, upperArm: 0.98, foreArm: 0.97 },
  ARMS_LOAD: { arm: 1.18, upperArm: 0.97, foreArm: 0.96 },
  ARMS_FORT: { arm: 1.24, upperArm: 0.96, foreArm: 0.95 },

  LEGS_MIN: { thigh: 1.03, shin: 1.05, ankleY: 0.92, hipX: 0.86 },
  LEGS_SPR: { thigh: 1.01, shin: 1.02, ankleY: 0.98, hipX: 0.95 },
  LEGS_EN: { thigh: 1.00, shin: 1.01, ankleY: 0.99, hipX: 0.98 },
  LEGS_BAL: { thigh: 0.99, shin: 0.99, ankleY: 1.03, hipX: 1.06 },
  LEGS_LOAD: { thigh: 0.98, shin: 0.97, ankleY: 1.06, hipX: 1.12 },
  LEGS_FORT: { thigh: 0.96, shin: 0.95, ankleY: 1.14, hipX: 1.24 },
  LEGS_SIEGE: { thigh: 0.94, shin: 0.93, ankleY: 1.20, hipX: 1.32 },

  BST_LGT: { booster: 0.84 },
  BST_ECO: { booster: 0.94 },
  BST_BAL: { booster: 1.04 },
  BST_VERT: { booster: 1.06 },
  BST_QB2: { booster: 0.98 },
  BST_OB2: { booster: 1.26 },
  BST_ALL: { booster: 1.14 },

  WR_SMG: { rifle: 0.72 },
  WR_AR2: { rifle: 1.06 },
  WR_LASER: { rifle: 1.02 },
  WR_BR: { rifle: 1.12 },
  WR_HMG: { rifle: 1.18 },
  WR_SNIPE: { rifle: 1.24 },
  WR_HOWITZER: { rifle: 1.42 },

  WL_BLADE_E: { blade: 0.76 },
  WL_BLADE_F: { blade: 0.86 },
  WL_BLADE_M: { blade: 0.92 },
  WL_BLADE_R: { blade: 1.10 },
  WL_BLADE_A: { blade: 1.06 },
  WL_BLADE_P: { blade: 1.16 },
  WL_BLADE_X: { blade: 1.34 },

  SH_MISSILE_XS: { shoulder: 0.74, tubes: 3 },
  SH_MISSILE_M: { shoulder: 0.92, tubes: 5 },
  SH_MISSILE_P: { shoulder: 0.98, tubes: 6 },
  SH_MISSILE_R: { shoulder: 1.08, tubes: 7 },
  SH_MISSILE_C: { shoulder: 1.14, tubes: 8 },
  SH_MISSILE_H: { shoulder: 1.16, tubes: 8 },
  SH_MISSILE_XL: { shoulder: 1.32, tubes: 12 },
};

const NEUTRAL_SHAPE = {
  head: 1, shoulderX: 1, shoulderY: 1,
  arm: 1, upperArm: 1, foreArm: 1,
  thigh: 1, shin: 1, ankleY: 1, hipX: 1,
  booster: 1, rifle: 1, blade: 1, shoulder: 1,
  tubes: 6,
};

/** 構成 → 形状係数。未知の id は無視する（= 恒等）。 */
function shapeOf(assembly) {
  const out = { ...NEUTRAL_SHAPE };
  if (!assembly) return out;
  for (const id of Object.values(assembly)) {
    const s = PART_SHAPE[id];
    if (s) Object.assign(out, s);
  }
  return out;
}

/**
 * 構成 → 造形の様式。スケールでは出せない「構造の違い」を切り替えるための離散値。
 *
 * 標準パーツはすべて 'std' で、'std' の経路は**従来のコードそのもの**。
 * 変種の造形はすべて `if (ST.x !== 'std')` で囲った追加・間引きとして書く。
 * こうしておけば標準構成のモデルが 1 メッシュも変わらない（icheck 項目 6）。
 */
const PART_STYLE = {
  HEAD_LGT: { head: 'lgt' }, HEAD_HVY: { head: 'hvy' },
  CORE_LGT: { core: 'lgt' }, CORE_HVY: { core: 'hvy' },
  ARMS_LGT: { arms: 'lgt' }, ARMS_HVY: { arms: 'hvy' },
  LEGS_LGT: { legs: 'lgt' }, LEGS_HVY: { legs: 'hvy' },
  BST_QB: { booster: 'qb' }, BST_OB: { booster: 'ob' },
  WR_MG: { rifle: 'mg' }, WR_CANNON: { rifle: 'cannon' },
  WL_BLADE_L: { blade: 'short' }, WL_BLADE_H: { blade: 'great' },
  SH_MISSILE_S: { shoulder: 'small' }, SH_MISSILE_L: { shoulder: 'large' },

  // 10 種化（CP26）で追加したパーツ。造形の「族」は 3 種のままで、
  // 各パーツはそのどれかに属しつつ寸法係数（PART_SHAPE）で個体差を出す。
  // 族を 10 個に増やすと造形コードが 10 倍になるうえ、標準構成の同一性を
  // 保ったまま検証する対象も増えるため、族は増やさない判断をした。
  HEAD_MIN: { head: 'lgt' }, HEAD_STL: { head: 'lgt' }, HEAD_SCAN: { head: 'lgt' },
  HEAD_BAL: { head: 'hvy' }, HEAD_CMD: { head: 'hvy' },
  HEAD_ARM: { head: 'hvy' }, HEAD_FORT: { head: 'hvy' },

  CORE_MIN: { core: 'lgt' }, CORE_AGI: { core: 'lgt' }, CORE_EN: { core: 'lgt' },
  CORE_BAL: { core: 'hvy' }, CORE_HEAT: { core: 'hvy' },
  CORE_TNK: { core: 'hvy' }, CORE_FORT: { core: 'hvy' },

  ARMS_MIN: { arms: 'lgt' }, ARMS_AGI: { arms: 'lgt' }, ARMS_EN: { arms: 'lgt' },
  ARMS_BAL: { arms: 'hvy' }, ARMS_STAB: { arms: 'hvy' },
  ARMS_LOAD: { arms: 'hvy' }, ARMS_FORT: { arms: 'hvy' },

  LEGS_MIN: { legs: 'lgt' }, LEGS_SPR: { legs: 'lgt' }, LEGS_EN: { legs: 'lgt' },
  LEGS_BAL: { legs: 'hvy' }, LEGS_LOAD: { legs: 'hvy' },
  LEGS_FORT: { legs: 'hvy' }, LEGS_SIEGE: { legs: 'hvy' },

  BST_LGT: { booster: 'qb' }, BST_ECO: { booster: 'qb' }, BST_QB2: { booster: 'qb' },
  BST_BAL: { booster: 'ob' }, BST_VERT: { booster: 'ob' },
  BST_OB2: { booster: 'ob' }, BST_ALL: { booster: 'ob' },

  WR_SMG: { rifle: 'mg' }, WR_HMG: { rifle: 'mg' }, WR_LASER: { rifle: 'mg' },
  WR_AR2: { rifle: 'std' },
  WR_BR: { rifle: 'cannon' }, WR_SNIPE: { rifle: 'cannon' }, WR_HOWITZER: { rifle: 'cannon' },

  WL_BLADE_E: { blade: 'short' }, WL_BLADE_F: { blade: 'short' }, WL_BLADE_M: { blade: 'short' },
  WL_BLADE_A: { blade: 'std' },
  WL_BLADE_R: { blade: 'great' }, WL_BLADE_P: { blade: 'great' }, WL_BLADE_X: { blade: 'great' },

  SH_MISSILE_XS: { shoulder: 'small' }, SH_MISSILE_M: { shoulder: 'small' },
  SH_MISSILE_P: { shoulder: 'std' }, SH_MISSILE_R: { shoulder: 'std' },
  SH_MISSILE_C: { shoulder: 'large' }, SH_MISSILE_H: { shoulder: 'large' },
  SH_MISSILE_XL: { shoulder: 'large' },
};

const NEUTRAL_STYLE = {
  head: 'std', core: 'std', arms: 'std', legs: 'std',
  booster: 'std', rifle: 'std', blade: 'std', shoulder: 'std',
};

function styleOf(assembly) {
  const out = { ...NEUTRAL_STYLE };
  if (!assembly) return out;
  for (const id of Object.values(assembly)) {
    const s = PART_STYLE[id];
    if (s) Object.assign(out, s);
  }
  return out;
}

export function buildNextMech({ materials, variant = 'player', assembly } = {}) {
  const boss = variant === 'boss';
  // ボスはアセンブル対象外（固定。CP10 の非対称武装と CP18 の撃破演出を保つ）
  const SH = shapeOf(boss ? null : assembly);
  const ST = styleOf(boss ? null : assembly);

  /*
   * 値のコントラスト（AC4 が「コンクリートに溶けない」核心）：
   * 実機の 'frame'/'armorDark' はルック側の露出再調整でアルベドが持ち上がってしまい
   * （0.30〜0.55 相当）フレーム／関節／キャビティがもう「暗部」として機能していなかった。
   * ここで機体専用の近黒バリアントを overrides 経由で作る（共有マテリアルは変更しない）。
   * CAVITY  ≈ 0.05〜0.08 albedo … 関節・奥まった溝・パネル縁の裏当て（rim）
   * RECESS  ≈ 0.10〜0.14 albedo … 二次パネル・トリム・シーム（中間の暗さ）
   */
  const CAVITY = matOf(materials, 'frame', { color: 0x0d0e10, roughness: 0.92, metalness: 0.55 });
  const RECESS = matOf(materials, 'armorDark', { color: 0x1c1f22, roughness: 0.82, metalness: 0.5 });
  /**
   * SCORCH ≈ 焼け・煤けた排気金属。ノズルベル内側のような「空を鏡のように映す
   * 大きな凹面」に明色の metalBare（metalness 1.0 / roughness 0.28）を使うと、
   * 白飛びした空をそのまま反射して丸い白ハイライト＝目玉になる（背面から見て実測）。
   * ここは低反射・高ラフネスの暗い金属にして「熱で焼けたノズルの内側」として
   * 機能させつつ、白い鏡面ハイライトが立たないようにする。
   */
  const SCORCH = matOf(materials, 'metalWorn', { color: 0x211f1c, roughness: 0.88, metalness: 0.6 });

  /*
   * 再評価（CP6 の見落とし）：CP6 は frame/armorDark（縁取り・キャビティ＝表面積の
   * 一部）だけを暗く戻したが、機体の「表面積の大半」を占めるのは armorWhite（主装甲）/
   * armorGrey（副装甲）で、こちらは dirtyWhite（albedo ≈0.78）のまま一度も見直されて
   * いなかった。CP8（黒レベル 0.05→0.085・コントラスト 0.34→0.44・ガンマ 1.16→1.24）と
   * CP15（uShadowLift）はどちらも最終グレードの後処理であって主装甲のアルベドそのものは
   * 変えていないため、交戦距離では「面積の大きい明るい主装甲」が支配的になり
   * クリーム〜白の塊に読めていた。CAVITY/RECESS と地続きの濃度まで落として
   * 「密度の高い暗色 + ハイライトは metalBare/worn の小物だけ」という配分に揃える。
   * MAIN ≈ 0.24 albedo（主装甲：胸・肩・腕・脚の大面積パネル）
   * SEC  ≈ 0.17 albedo（副装甲：段差パネル・甲・膝カウル脇）
   * ボスは main が既に暗いクリムゾン（bossArmor）なので手を付けず、sec だけを
   * 同じ濃度に揃える（従来の共有 armorDark ≈0.32 のままだと副装甲だけ浮いて見えた）。
   */
  const MAIN_ARMOR = matOf(materials, 'armorWhite', { color: 0x3d434a, metalness: 0.88 });
  const SEC_ARMOR = matOf(materials, 'armorGrey', { color: 0x2b3035, metalness: 0.85 });
  const BOSS_SEC_ARMOR = matOf(materials, 'armorDark', { color: 0x271417, metalness: 0.85 });

  const P = boss
    ? {
        main: 'bossArmor',
        sec: BOSS_SEC_ARMOR,
        dark: RECESS,
        // クリムゾン + ブラックに揃える（中間層を明色にすると白斑に見える）
        trim: RECESS,
        frame: CAVITY,
        bare: 'metalBare',
        worn: 'metalWorn',
        scorch: SCORCH,
        glass: 'glassDark',
        rubber: 'rubber',
        accent: 'hazardStripe',
        glow: 0xff3560,
        glowHot: 0xffd0e0,
        eye: 0xff2b40,
        lamp: 0xff2a2a,
      }
    : {
        main: MAIN_ARMOR,
        sec: SEC_ARMOR,
        dark: RECESS,
        // 中間層のパネルは暗色にして白一色にならないようにする（値のコントラスト）
        trim: RECESS,
        frame: CAVITY,
        bare: 'metalBare',
        worn: 'metalWorn',
        scorch: SCORCH,
        glass: 'glassDark',
        rubber: 'rubber',
        accent: 'hazardStripe',
        glow: 0x9fe8ff,
        glowHot: 0xffffff,
        eye: 0x8fe8ff,
        lamp: 0xffb020,
      };

  let primCount = 0;
  const M = (name) => matOf(materials, name);
  const E = (hex, i) => emiOf(materials, hex, i);

  function A(parent, geo, mat, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) {
    const m = new THREE.Mesh(geo, typeof mat === 'string' ? M(mat) : mat);
    m.position.set(x, y, z);
    if (rx || ry || rz) m.rotation.set(rx, ry, rz);
    parent.add(m);
    primCount++;
    return m;
  }
  function An(parent, geo, mat, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) {
    const m = A(parent, geo, mat, x, y, z, rx, ry, rz);
    m.userData.noMerge = true;
    return m;
  }
  function G(parent, x = 0, y = 0, z = 0, name = '') {
    const g = new THREE.Group();
    g.position.set(x, y, z);
    if (name) g.name = name;
    parent.add(g);
    return g;
  }

  function bolts(parent, list, r = 0.03, h = 0.04, mat = P.bare, axis = 'z') {
    const g = axis === 'z' ? cylZ(r, r * 1.2, h, 6) : cyl(r, r * 1.2, h, 6);
    for (const p of list) A(parent, g, mat, p[0], p[1], p[2], axis === 'x' ? 0 : 0, 0, axis === 'x' ? Math.PI / 2 : 0);
  }

  /** 水平スリット吸気口（凹み + 傾いたスラット） */
  function ventSlats(parent, x, y, z, w, h, d, n, rot = [0, 0, 0], slatMat = P.bare) {
    A(parent, box(w, h, d * 0.5, 0.01), P.dark, x, y, z, rot[0], rot[1], rot[2]);
    const step = h / n;
    const slat = box(w * 0.93, step * 0.44, d, 0.007);
    const holder = new THREE.Object3D();
    holder.position.set(x, y, z);
    holder.rotation.set(rot[0], rot[1], rot[2]);
    holder.updateMatrix();
    for (let i = 0; i < n; i++) {
      const v = new THREE.Vector3(0, -h / 2 + step * (i + 0.5), d * 0.18).applyMatrix4(holder.matrix);
      A(parent, slat, slatMat, v.x, v.y, v.z, rot[0] - 0.34, rot[1], rot[2]);
    }
  }
  /** 縦ルーバー */
  function ventFins(parent, x, y, z, w, h, d, n, rot = [0, 0, 0]) {
    A(parent, box(w, h, d * 0.5, 0.01), P.dark, x, y, z, rot[0], rot[1], rot[2]);
    const step = w / n;
    const fin = box(step * 0.36, h * 0.9, d, 0.007);
    const holder = new THREE.Object3D();
    holder.position.set(x, y, z);
    holder.rotation.set(rot[0], rot[1], rot[2]);
    holder.updateMatrix();
    for (let i = 0; i < n; i++) {
      const v = new THREE.Vector3(-w / 2 + step * (i + 0.5), 0, d * 0.18).applyMatrix4(holder.matrix);
      A(parent, fin, P.bare, v.x, v.y, v.z, rot[0], rot[1], rot[2]);
    }
  }
  /** 細い縁取り（パネルの分割線） */
  function strip(parent, w, h, t, mat, x, y, z, rx = 0, ry = 0, rz = 0) {
    return A(parent, box(w, h, t, Math.min(0.012, t * 0.4)), mat, x, y, z, rx, ry, rz);
  }
  /**
   * 装甲板 = 明色の板 + その裏に一回り大きい暗色の板。
   * 正面から見ると白い板のまわりに暗い縁が出て、パネルが浮き上がって見える。
   * これが「AAA ハードサーフェス」に見えるかどうかの分かれ目。
   */
  function armorPlate(parent, axis, pts, depth, mat, x, y, z, opts = {}) {
    const P0 = axis === 'x' ? plateX : axis === 'y' ? plateY : plateZ;
    const rot = opts.rot || [0, 0, 0];
    const grow = opts.grow == null ? 1.075 : opts.grow;
    const sgn = opts.sign == null ? 1 : opts.sign;
    const off = depth * 0.34;
    const dx = axis === 'x' ? -sgn * off : 0;
    const dy = axis === 'y' ? -sgn * off : 0;
    const dz = axis === 'z' ? -sgn * off : 0;
    A(parent, P0(sc(pts, grow, opts.growY == null ? grow : opts.growY), depth * 0.72, 0.02), opts.rim || P.frame,
      x + dx, y + dy, z + dz, rot[0], rot[1], rot[2]);
    return A(parent, P0(pts, depth, opts.bev || 0.05), mat, x, y, z, rot[0], rot[1], rot[2]);
  }
  /** 板の表面に走る暗いシーム（分割線）。板より少し手前に置く。 */
  function seam(parent, axis, len, thick, mat, x, y, z, rot = [0, 0, 0]) {
    const g = axis === 'x' ? box(len, thick, 0.05, 0.008) : axis === 'y' ? box(thick, len, 0.05, 0.008) : box(len, thick, 0.05, 0.008);
    return A(parent, g, mat || P.frame, x, y, z, rot[0], rot[1], rot[2]);
  }
  /**
   * 面の上に小さなパネル / ハッチ / ボルトを決定論的に散らす。
   * 大きな装甲板が「のっぺり」しないようにするための密度づくり。
   */
  function greeblePanel(parent, cx, cy, cz, w, h, t, n, seed, rot = [0, 0, 0]) {
    let s = seed >>> 0;
    const rnd = () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };
    const holder = new THREE.Object3D();
    holder.position.set(cx, cy, cz);
    holder.rotation.set(rot[0], rot[1], rot[2]);
    holder.updateMatrix();
    const mats = [P.dark, P.bare, P.sec, P.dark, P.frame];
    for (let i = 0; i < n; i++) {
      const bw = 0.05 + rnd() * w * 0.34;
      const bh = 0.035 + rnd() * h * 0.24;
      const px = (rnd() - 0.5) * Math.max(0.01, w - bw);
      const py = (rnd() - 0.5) * Math.max(0.01, h - bh);
      const v = new THREE.Vector3(px, py, 0).applyMatrix4(holder.matrix);
      const m = mats[(rnd() * mats.length) | 0];
      if (rnd() < 0.22) A(parent, cylZ(bh * 0.4, bh * 0.45, t * 1.2, 6), P.bare, v.x, v.y, v.z, rot[0], rot[1], rot[2]);
      else A(parent, box(bw, bh, t * (0.55 + rnd() * 0.9), 0.007), m, v.x, v.y, v.z, rot[0], rot[1], rot[2]);
    }
  }
  /* ---------------- 密度づくり用ヘルパ（グリーブル第二世代） ---------------- */

  /** ボルトを直線状に n 個並べる */
  function boltRow(parent, from, to, n, r = 0.024, h = 0.038, mat = P.bare, axis = 'z') {
    const list = [];
    for (let i = 0; i < n; i++) {
      const u = n === 1 ? 0.5 : i / (n - 1);
      list.push([lerp(from[0], to[0], u), lerp(from[1], to[1], u), lerp(from[2], to[2], u)]);
    }
    bolts(parent, list, r, h, mat, axis);
  }

  /** 警告表示板（黒地 + ハザード黄 + 黒帯）。局所 +Z が表。 */
  function placard(parent, x, y, z, w, h, rot = [0, 0, 0]) {
    const g = G(parent, x, y, z);
    g.rotation.set(rot[0], rot[1], rot[2]);
    A(g, box(w, h, 0.028, 0.004), P.dark, 0, 0, 0);
    A(g, box(w * 0.84, h * 0.5, 0.038, 0.004), P.accent, 0, h * 0.18, 0.008);
    A(g, box(w * 0.84, h * 0.16, 0.042, 0.003), P.bare, 0, -h * 0.22, 0.01);
    return g;
  }

  /**
   * 部隊識別マーキング（二連シェブロン + ステンシル帯）。局所 +Z が表。
   * 「無地でのっぺりした、デカール/部隊章の無い装甲」という批評に対応する。
   * 風化した暗い台座の上に、ハザード黄のシェブロンをステンシルで抜いたように重ねる。
   */
  function unitMark(parent, x, y, z, w, h, rot = [0, 0, 0]) {
    const g = G(parent, x, y, z);
    g.rotation.set(rot[0], rot[1], rot[2]);
    A(g, box(w, h, 0.022, 0.004), P.dark, 0, 0, 0); // 汚れて煤けた台座
    const cw = w * 0.72;
    const ch = h * 0.24;
    for (const dy of [1, -1]) {
      A(g, plateZ(
        [[-cw / 2, -ch / 2], [-cw / 2 + ch * 0.6, -ch / 2], [cw / 2, ch / 2], [cw / 2 - ch * 0.6, ch / 2]],
        0.018, 0.005,
      ), P.accent, 0, dy * h * 0.2, 0.01);
    }
    A(g, box(w * 0.62, h * 0.1, 0.026, 0.003), P.bare, 0, 0, 0.012); // ステンシル帯（識別番号の代わり）
    return g;
  }

  /** 塗装が剥げて下地の金属が覗く擦り傷。局所 +Z が表、len 方向は Y。 */
  function scuff(parent, x, y, z, len, w, rot = [0, 0, 0]) {
    A(parent, plateZ([[-w / 2, -len / 2], [w / 2, -len / 2 + w * 0.4], [w * 0.3, len / 2], [-w * 0.4, len / 2 - w * 0.3]], 0.012, 0.004),
      P.worn, x, y, z, rot[0], rot[1], rot[2]);
  }

  /** ノズル周りの放射状の排気煤汚れ。局所 +Z が表、n 本を不均等な長さで散らす。 */
  function sootStreaks(parent, x, y, z, r0, r1, n, seed, rot = [0, 0, 0]) {
    let s = seed >>> 0;
    const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
    const g = G(parent, x, y, z);
    g.rotation.set(rot[0], rot[1], rot[2]);
    for (let i = 0; i < n; i++) {
      const a = (i / n) * TAU + rnd() * 0.5;
      const len = r1 - r0 + rnd() * r0 * 0.6;
      const mid = r0 + len / 2;
      A(g, plateZ([[-0.02, -len / 2], [0.02, -len / 2], [0.012, len / 2], [-0.012, len / 2]], 0.01, 0.003),
        P.scorch, Math.cos(a) * mid, Math.sin(a) * mid, 0, 0, 0, a - Math.PI / 2);
    }
    return g;
  }

  /**
   * 本当に深い凹みベント。縁のリップ（4 本の枠）＋ 奥の暗い底 ＋ 傾いた実体スラット。
   * 面の中に「奥行き」が出るので、平面の間延びを一撃で解消する。局所 +Z が表。
   */
  function deepVent(parent, x, y, z, w, h, n, rot = [0, 0, 0], vertical = false, depth = 0.17) {
    const g = G(parent, x, y, z);
    g.rotation.set(rot[0], rot[1], rot[2]);
    const t = Math.min(0.07, Math.min(w, h) * 0.16);
    A(g, box(w + t * 2, t, 0.1, 0.01), P.sec, 0, h / 2 + t / 2, -0.012);
    A(g, box(w + t * 2, t, 0.1, 0.01), P.sec, 0, -h / 2 - t / 2, -0.012);
    A(g, box(t, h, 0.1, 0.01), P.sec, -w / 2 - t / 2, 0, -0.012);
    A(g, box(t, h, 0.1, 0.01), P.sec, w / 2 + t / 2, 0, -0.012);
    A(g, box(w + t, h + t, 0.05, 0.008), P.dark, 0, 0, -depth); // 奥の底
    if (vertical) {
      const step = w / n;
      const fin = box(step * 0.3, h * 0.96, depth * 0.72, 0.006);
      for (let i = 0; i < n; i++) A(g, fin, P.bare, -w / 2 + step * (i + 0.5), 0, -depth * 0.5, 0, 0.42, 0);
    } else {
      const step = h / n;
      const slat = box(w * 0.96, step * 0.36, depth * 0.72, 0.006);
      for (let i = 0; i < n; i++) A(g, slat, P.bare, 0, -h / 2 + step * (i + 0.5), -depth * 0.5, -0.46, 0, 0);
    }
    return g;
  }

  /** 表面をパネルに分割する目地。nx / ny 分割。局所 +Z が表。 */
  function panelGrid(parent, x, y, z, w, h, nx, ny, rot = [0, 0, 0], mat) {
    const g = G(parent, x, y, z);
    g.rotation.set(rot[0], rot[1], rot[2]);
    const m = mat || P.frame;
    const vb = box(0.03, h, 0.055, 0.005);
    const hb = box(w, 0.03, 0.055, 0.005);
    for (let i = 1; i < nx; i++) A(g, vb, m, -w / 2 + (w / nx) * i, 0, 0);
    for (let i = 1; i < ny; i++) A(g, hb, m, 0, -h / 2 + (h / ny) * i, 0);
    return g;
  }

  /** 装甲の隙間から覗く内部フレーム（横リブの束）。局所 +Z が表。 */
  function ribs(parent, x, y, z, w, h, n, rot = [0, 0, 0]) {
    const g = G(parent, x, y, z);
    g.rotation.set(rot[0], rot[1], rot[2]);
    A(g, box(w + 0.04, h + 0.04, 0.09, 0.01), P.dark, 0, 0, -0.07);
    const step = h / n;
    const rb = box(w, step * 0.46, 0.14, 0.007);
    for (let i = 0; i < n; i++) A(g, rb, P.bare, 0, -h / 2 + step * (i + 0.5), -0.02);
    return g;
  }

  /** 油圧ライン：ゴムホース + 金属クランプ */
  function hoseRun(parent, pts, r, clamps = 2) {
    A(parent, cable(pts, r), P.rubber);
    const cg = box(r * 3.1, r * 3.1, r * 1.5, r * 0.3);
    for (let i = 0; i < clamps; i++) {
      const u = (i + 0.7) / (clamps + 0.4);
      const k = u * (pts.length - 1);
      const i0 = Math.min(pts.length - 2, Math.floor(k));
      const f = k - i0;
      A(parent, cg, P.bare,
        lerp(pts[i0][0], pts[i0 + 1][0], f), lerp(pts[i0][1], pts[i0 + 1][1], f), lerp(pts[i0][2], pts[i0 + 1][2], f));
    }
  }

  /* ============================== 寸法 ============================== */
  const D = {
    ankleY: 0.72 * SH.ankleY,
    shin: 3.62 * SH.shin,
    thigh: 3.52 * SH.thigh,
    hipX: 0.82 * SH.hipX,
    coreY: 0.46,
    shoulderY: 1.94 * SH.shoulderY,
    shoulderX: 2.02 * SH.shoulderX,
    upperArm: 1.42 * SH.upperArm,
    foreArm: 1.7 * SH.foreArm,
  };
  // 逆関節の基準角（この折れ角で立つ）。膝を深く前へ折り、シルエットだけで
  // 逆関節と分かるよう股関節の後退角も強める（脚長を少し伸ばして全高を維持）。
  const REST_HIP = -0.5;
  const REST_KNEE = 1.05;
  const HIP_Y = D.ankleY + D.thigh * Math.cos(REST_HIP) + D.shin * Math.cos(REST_HIP + REST_KNEE);

  const root = new THREE.Group();
  root.name = boss ? 'NEXT_boss' : 'NEXT_player';

  const hipRoot = G(root, 0, HIP_Y, 0, 'hipRoot');
  const core = G(hipRoot, 0, D.coreY, 0, 'core');

  const thrusters = [];
  const lights = [];
  const anim = { eye: [], hatchL: null, hatchR: null, flaps: [], pistons: [], blade: null, intakeFlaps: [] };

  function addThruster(parent, x, y, z, radius, kind, rx = 0, ry = Math.PI, rz = 0) {
    const node = new THREE.Object3D();
    node.position.set(x, y, z);
    node.rotation.set(rx, ry, rz);
    node.name = 'thruster_' + kind;
    parent.add(node);
    thrusters.push({ node, dir: new THREE.Vector3(0, 0, 1), radius, kind });
    return node;
  }
  function addLight(mesh, hex, intensity, period, phase, thrKind) {
    const mat = E(hex, intensity).clone();
    mesh.material = mat;
    mesh.userData.noMerge = true;
    lights.push({
      node: mesh,
      material: mat,
      color: new THREE.Color(hex),
      baseIntensity: intensity,
      period,
      phase,
      thrKind: thrKind || null,
    });
    return mesh;
  }

  /* ============================== 骨盤 ============================== */
  function buildPelvis(p) {
    A(p, box(0.9, 0.66, 0.84, 0.05), P.frame, 0, 0.04, -0.02);
    A(p, taperBox(1.0, 0.78, 0.3, 0.78, 0.04), P.dark, 0, 0.42, -0.02);
    A(p, cyl(0.3, 0.3, 0.44, 12), P.bare, 0, 0.24, -0.14);

    // 前スカート（鋭い V。細くして脚の付け根の暗部を見せる）
    const front = [
      [-0.44, 0.26],
      [0.44, 0.26],
      [0.5, -0.1],
      [0.28, -0.8],
      [0.08, -0.96],
      [-0.08, -0.96],
      [-0.28, -0.8],
      [-0.5, -0.1],
    ];
    A(p, plateZ(front, 0.22, 0.045), P.main, 0, 0.02, 0.48);
    A(p, plateZ([[-0.3, 0.12], [0.3, 0.12], [0.34, -0.16], [0.16, -0.58], [-0.16, -0.58], [-0.34, -0.16]], 0.11, 0.022), P.sec, 0, 0.0, 0.62);
    strip(p, 0.2, 0.11, 0.07, P.accent, 0, -0.48, 0.62);
    bolts(p, [[-0.32, 0.12, 0.62], [0.32, 0.12, 0.62], [-0.17, -0.58, 0.62], [0.17, -0.58, 0.62]], 0.026, 0.045);

    // 後スカート
    const rear = [
      [-0.44, 0.28],
      [0.44, 0.28],
      [0.5, -0.16],
      [0.26, -0.74],
      [-0.26, -0.74],
      [-0.5, -0.16],
    ];
    A(p, plateZ(rear, 0.2, 0.04), P.main, 0, 0.0, -0.48);
    A(p, plateZ(sc(rear, 0.68, 0.68), 0.1, 0.02), P.dark, 0, 0.0, -0.6);
    ventFins(p, 0, -0.14, -0.62, 0.46, 0.24, 0.08, 6, [0, Math.PI, 0]);

    for (const s of [-1, 1]) {
      // サイドスカート（薄く小さく：腰が広がって見えないように）
      const side = [
        [-0.42, 0.3],
        [0.46, 0.22],
        [0.52, -0.2],
        [0.28, -0.92],
        [-0.2, -0.96],
        [-0.46, -0.44],
      ];
      A(p, plateX(side, 0.17, 0.04), P.main, s * 0.62, 0.0, 0);
      A(p, plateX([[-0.28, 0.14], [0.34, 0.06], [0.36, -0.34], [0.14, -0.74], [-0.24, -0.7]], 0.09, 0.02), P.sec, s * 0.72, 0.0, 0);
      strip(p, 0.06, 0.38, 0.12, P.dark, s * 0.74, -0.4, 0.16);
      bolts(p, [[s * 0.73, 0.1, 0.22], [s * 0.73, 0.1, -0.2], [s * 0.73, -0.62, -0.04]], 0.026, 0.045, P.bare, 'x');

      // 腰サイドブースター
      const sb = G(p, s * 0.7, 0.1, -0.42);
      A(sb, taperBox(0.34, 0.28, 0.4, 0.48, 0.035), P.dark, 0, 0, 0);
      A(sb, box(0.28, 0.1, 0.36, 0.02), P.sec, 0, 0.2, 0.02);
      A(sb, nozzle(0.085, 0.14, 0.22, 14), P.scorch, 0, 0, -0.28);
      addLight(An(sb, cylZ(0.105, 0.105, 0.02, 14), E(P.glow, 3.2), 0, 0, -0.33), P.glow, 3.2, 100, 0, 'side');
      addThruster(sb, 0, 0, -0.4, 0.14, 'side');

      // 股関節ハウジング
      A(p, cyl(0.29, 0.29, 0.4, 12), P.frame, s * D.hipX, -0.3, 0, 0, 0, Math.PI / 2);
      A(p, cyl(0.19, 0.23, 0.09, 10), P.bare, s * (D.hipX + 0.2), -0.3, 0, 0, 0, Math.PI / 2);
      A(p, cable([[s * 0.36, 0.18, -0.26], [s * 0.56, -0.06, -0.32], [s * 0.66, -0.3, -0.18]], 0.045), P.rubber);
      A(p, cable([[s * 0.3, 0.18, -0.2], [s * 0.5, -0.02, -0.26], [s * 0.6, -0.28, -0.12]], 0.035), P.rubber);
    }
  }

  /* ============================== 胴体（細く前後に深い） ============================== */
  function buildCore(c) {
    // --- 内部フレーム（側面プロファイル）。腰まわりは暗部を大きく見せる ---
    const spine = [
      [-0.46, -0.3],
      [0.5, -0.3],
      [0.64, 0.5],
      [0.6, 1.5],
      [0.32, 2.14],
      [-0.3, 2.36],
      [-0.56, 1.7],
      [-0.6, 0.5],
    ];
    A(c, plateX(spine, 0.92, 0.05), P.frame, 0, 0, 0);
    for (let i = 0; i < 6; i++) A(c, box(1.0, 0.07, 0.98 - i * 0.03, 0.016), P.bare, 0, -0.08 + i * 0.36, 0.04);
    A(c, cyl(0.14, 0.14, 1.6, 10), P.bare, 0, 0.9, -0.44);
    // 腰まわり（暗い接続部）
    A(c, taperBox(0.94, 0.78, 0.52, 0.92, 0.04), P.frame, 0, -0.16, 0.0);

    // --- 胸部主装甲：厚みの異なる板を Y 方向に積層する ---
    // 「胴が樽型」という指摘（CP7 以来 Next やることリストの筆頭に残り続けた）の
    // 正体は、胸全体を 1 枚の連続シルエットとして 1.1m 押し出していたこと。
    // 面取りされた縁だけが唯一の分割線で、板同士の間に本当の負の空間（暗い隙間）
    // が無かった。ここでは 3 段の独立した装甲板に割り、段の間には装甲を置かず、
    // 内部フレームよりさらに奥へ引っ込めた CAVITY のブリッジ板だけを通す。
    // 板ごとに前後の厚みと前方張り出し量も変え（下段は薄く控えめ→中段が最厚・
    // 最前方へ張り出す→上段は再び薄く後退する）、「中央コアだけ前に出て上下は
    // 薄い」という AC4 の胸プロファイルに寄せる。上から見たときも各段が独立した
    // 六角形／八角形の板になるため、樽のような単一の連続曲面にはならない。
    const bandAz = 0.3, bandAd = 0.24; // 下段（腹部）：薄く控えめ
    const bandAf = bandAz + bandAd / 2;
    const bandA = [
      [-0.5, -0.28], [0.5, -0.28], [0.6, 0.0], [0.68, 0.26], [-0.68, 0.26], [-0.6, 0.0],
    ];
    armorPlate(c, 'z', bandA, bandAd, M(P.main), 0, 0.28, bandAz, { bev: 0.035, grow: 1.06 });
    A(c, plateZ([[-0.36, -0.18], [0.36, -0.18], [0.44, 0.1], [0.5, 0.22], [-0.5, 0.22], [-0.44, 0.1]], 0.1, 0.02),
      P.sec, 0, 0.28, bandAf + 0.035);
    ventSlats(c, 0, 0.3, bandAf - 0.02, 0.32, 0.28, 0.08, 4);
    A(c, cylZ(0.045, 0.045, 0.26, 8), P.bare, 0.2, 0.3, bandAf + 0.02);
    A(c, cylZ(0.045, 0.045, 0.26, 8), P.bare, -0.2, 0.3, bandAf + 0.02);

    const bandBz = 0.48, bandBd = 0.36; // 中段（胸部コア）：最も厚く最も前へ張り出す
    const bandBf = bandBz + bandBd / 2;
    const bandB = [
      [-0.68, -0.42], [0.68, -0.42], [0.84, -0.06], [0.88, 0.28], [0.5, 0.42], [-0.5, 0.42], [-0.88, 0.28], [-0.84, -0.06],
    ];
    armorPlate(c, 'z', bandB, bandBd, M(P.main), 0, 1.08, bandBz, { bev: 0.045, grow: 1.05 });
    A(c, plateZ([[-0.44, -0.28], [0.44, -0.28], [0.54, 0.08], [0.32, 0.28], [-0.32, 0.28], [-0.54, 0.08]], 0.12, 0.024),
      P.sec, 0, 1.08, bandBf + 0.04);

    const bandCz = 0.34, bandCd = 0.18; // 上段（襟下）：薄く、中段より奥へ後退する
    const bandCf = bandCz + bandCd / 2;
    const bandC = [
      [-0.46, -0.24], [0.46, -0.24], [0.4, 0.0], [0.3, 0.24], [-0.3, 0.24], [-0.4, 0.0],
    ];
    armorPlate(c, 'z', bandC, bandCd, M(P.main), 0, 1.82, bandCz, { bev: 0.03, grow: 1.06 });
    A(c, plateZ([[-0.26, -0.18], [0.26, -0.18], [0.22, 0.1], [0.14, 0.18], [-0.14, 0.18], [-0.22, 0.1]], 0.08, 0.018),
      P.sec, 0, 1.82, bandCf + 0.03);

    // --- 板の間の暗い隙間（負の空間）。装甲を一切置かず、内部フレームより
    //     さらに奥へ引っ込めた CAVITY のブリッジ板だけを通す。上下の板の前面より
    //     確実に後退させることで、逆光・シルエットでも段差の影が読める。 ---
    A(c, box(1.5, 0.1, 0.22, 0.012), CAVITY, 0, 0.61, 0.24);
    A(c, box(1.02, 0.1, 0.2, 0.012), CAVITY, 0, 1.54, 0.24);

    strip(c, 0.5, 0.045, 0.09, P.dark, 0, 0.02, bandAf);
    strip(c, 1.0, 0.05, 0.1, P.dark, 0, 1.02, bandBf - 0.03);
    strip(c, 0.7, 0.045, 0.09, P.dark, 0, 1.9, bandCf - 0.02);
    // 斜めのパネル分割線
    for (const s of [-1, 1]) {
      strip(c, 0.045, 0.6, 0.1, P.dark, s * 0.4, 1.1, bandBf, 0, 0, s * 0.34);
      strip(c, 0.045, 0.3, 0.1, P.dark, s * 0.24, 0.3, bandAf, 0, 0, s * -0.38);
    }

    // --- コアジェネレータ発光 ---
    const hex = [];
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * TAU + Math.PI / 6;
      hex.push([Math.cos(a) * 0.15, Math.sin(a) * 0.18]);
    }
    A(c, plateZ(sc(hex, 1.6), 0.09, 0.014), P.dark, 0, 1.44, 0.72);
    A(c, plateZ(sc(hex, 1.28), 0.07, 0.011), P.frame, 0, 1.44, 0.77);
    addLight(An(c, plateZ(hex, 0.045, 0.009), E(P.glow, 4.2), 0, 1.44, 0.8), P.glow, 4.2, 2.6, 0);

    for (const s of [-1, 1]) {
      // --- 胸側面の大型インテーク ---
      const ig = G(c, s * 0.72, 1.24, 0.2);
      ig.rotation.y = s * -0.56;
      A(ig, plateZ([[-0.26, -0.5], [0.26, -0.44], [0.3, 0.36], [0.16, 0.5], [-0.28, 0.44]], 0.3, 0.035), P.main, 0, 0, 0.08);
      ventSlats(ig, 0, 0, 0.24, 0.34, 0.72, 0.11, 6);
      A(ig, box(0.44, 0.08, 0.26, 0.018), P.sec, 0, 0.44, 0.1);
      A(ig, box(0.44, 0.08, 0.26, 0.018), P.sec, 0, -0.44, 0.1);
      const fp = G(ig, 0, 0.4, 0.2);
      An(fp, plateZ([[-0.2, -0.14], [0.2, -0.14], [0.17, 0.14], [-0.17, 0.14]], 0.055, 0.013), M(P.sec), 0, -0.14, 0.04);
      anim.intakeFlaps.push({ node: fp });

      // --- 肩へ張り出す薄いウィング装甲（上から見て多角形になる決め手）。
      // 胸バンドの側縁を超えて肩方向へ真横に張り出す、前後に薄い一枚板。
      // plateY（XZ 断面を Y 方向に押し出し）を使うため、上から見た輪郭が
      // そのままこの多角形になる＝「樽の丸い肩」を作らない。 ---
      const wing = [
        [0, -0.26], [s * 0.58, -0.32], [s * 0.96, -0.02], [s * 0.56, 0.28], [0, 0.26],
      ];
      A(c, plateY(wing, 0.16, 0.03), P.main, s * 0.5, 1.52, 0.3);
      // 軽量コアは表面のトリム板を落として内部フレームを見せる
      if (ST.core !== 'lgt') A(c, plateY(sc(wing, 0.78, 0.8), 0.09, 0.02), P.trim, s * 0.5, 1.52, 0.32);
      A(c, plateY(sc(wing, 0.5, 0.5), 0.2, 0.018), P.dark, s * 0.5, 1.52, 0.28);

      // --- 肩ヨーク（暗いフレームが露出して肩と胴を分ける） ---
      A(c, plateX([[-0.32, -0.34], [0.36, -0.4], [0.44, 0.12], [0.1, 0.38], [-0.38, 0.28]], 0.56, 0.04), P.frame, s * 0.92, 1.9, -0.02);
      A(c, cyl(0.27, 0.27, 0.72, 12), P.frame, s * 1.14, 1.98, -0.02, 0, 0, Math.PI / 2);
      A(c, cyl(0.19, 0.23, 0.1, 10), P.bare, s * 1.48, 1.98, -0.02, 0, 0, Math.PI / 2);
      A(c, cylZ(0.045, 0.045, 0.46, 8), P.bare, s * 1.06, 2.2, -0.02);
      A(c, cable([[s * 0.6, 2.06, -0.34], [s * 0.9, 1.96, -0.36], [s * 1.1, 1.86, -0.24]], 0.04), P.rubber);

      // --- 襟（頭を挟む小さな板） ---
      A(c, plateX([[-0.2, 0], [0.32, -0.12], [0.4, 0.2], [0.0, 0.36], [-0.26, 0.26]], 0.3, 0.03), P.main, s * 0.42, 2.1, 0.14);
      // --- 脇の暗部 ---
      A(c, box(0.26, 0.56, 0.76, 0.03), P.frame, s * 0.74, 1.6, -0.1);
      bolts(c, [[s * 0.42, 2.02, 0.4], [s * 0.28, 0.14, 0.6], [s * 0.58, 1.8, 0.38]], 0.026, 0.04);
    }

    /* ---------- 胴の変種 ---------- */
    if (ST.core === 'hvy') {
      // ANVIL: 中段と上段の間にもう 1 段の増加装甲を挟み、段数を 3 → 4 にする。
      // CP19 で確立した「薄い板の積層」を壊さず、段を増やす方向で厚みを出す。
      const bandD = [
        [-0.72, -0.3], [0.72, -0.3], [0.86, 0.02], [0.6, 0.34], [-0.6, 0.34], [-0.86, 0.02],
      ];
      armorPlate(c, 'z', bandD, 0.26, M(P.sec), 0, 1.44, 0.5, { bev: 0.04, grow: 1.04 });
      A(c, box(1.24, 0.09, 0.2, 0.012), CAVITY, 0, 1.24, 0.26);
      strip(c, 0.86, 0.045, 0.09, P.dark, 0, 1.32, 0.62);
      for (const s of [-1, 1]) {
        // 肩へ張り出すウィングをもう一枚重ねて上から見た輪郭を広げる
        const wing2 = [[0, -0.3], [s * 0.7, -0.38], [s * 1.18, -0.02], [s * 0.66, 0.34], [0, 0.3]];
        A(c, plateY(wing2, 0.18, 0.035), P.main, s * 0.5, 1.7, 0.3);
        A(c, plateY(sc(wing2, 0.5, 0.5), 0.2, 0.018), P.dark, s * 0.5, 1.7, 0.28);
        // 脇を塞ぐ増加装甲（標準は暗部が開いている＝隙間が見える）
        A(c, box(0.28, 0.62, 0.58, 0.035), P.main, s * 0.98, 1.5, -0.06);
      }
    } else if (ST.core === 'lgt') {
      // SYLPH: 装甲を落とし、露出した配管と骨組みを見せる。
      for (const s of [-1, 1]) {
        A(c, cylZ(0.05, 0.05, 1.0, 8), P.bare, s * 0.54, 0.9, 0.24);
        A(c, cable([[s * 0.4, 1.52, 0.16], [s * 0.58, 1.0, 0.3], [s * 0.44, 0.36, 0.2]], 0.035), P.rubber);
        A(c, box(0.1, 0.5, 0.1, 0.014), P.frame, s * 0.66, 1.2, -0.3);
      }
    }

    // --- 面のディテール ---
    greeblePanel(c, 0, 1.08, bandBf, 0.9, 0.7, 0.05, 7, 11);
    greeblePanel(c, 0, 1.62, -0.4, 0.9, 0.5, 0.05, 6, 23, [0, Math.PI, 0]);
    for (const s of [-1, 1]) greeblePanel(c, s * 0.8, 1.15, 0.1, 0.7, 0.8, 0.05, 5, 31 + s, [0, (s * Math.PI) / 2, 0]);
    panelGrid(c, 0, 1.08, bandBf - 0.02, 1.1, 0.7, 3, 2);
    panelGrid(c, 0, 0.28, bandAf - 0.02, 0.9, 0.5, 2, 2);
    for (const s of [-1, 1]) {
      placard(c, s * 0.44, 0.95, bandBz, 0.22, 0.14);
      boltRow(c, [s * 0.58, 1.42, bandBf - 0.04], [s * 0.42, 0.4, bandAf - 0.02], 6, 0.024, 0.04);
      deepVent(c, s * 0.42, 1.86, bandCf - 0.02, 0.26, 0.18, 2, [0.3, s * 0.5, 0], false, 0.09);
    }

    // --- 背面：前面と同じ思想で 2 段に割り、段間に CAVITY の隙間を通す ---
    const backLoZ = -0.42, backLoD = 0.22;
    const backLoF = backLoZ - backLoD / 2; // 背面は -Z が外側＝最も負の値が「表」
    const backLo = [
      [-0.5, -0.5], [0.5, -0.5], [0.62, -0.1], [0.66, 0.38], [-0.66, 0.38], [-0.62, -0.1],
    ];
    A(c, plateZ(backLo, backLoD, 0.035), P.sec, 0, 0.58, backLoZ);
    const backHiZ = -0.36, backHiD = 0.16;
    const backHiF = backHiZ - backHiD / 2;
    const backHi = [
      [-0.5, -0.34], [0.5, -0.34], [0.44, 0.0], [0.34, 0.32], [-0.34, 0.32], [-0.44, 0.0],
    ];
    A(c, plateZ(backHi, backHiD, 0.03), P.sec, 0, 1.62, backHiZ);
    A(c, box(1.3, 0.1, 0.16, 0.012), CAVITY, 0, 1.22, -0.28); // 段間の暗い隙間
    A(c, box(1.16, 0.26, 0.18, 0.028), P.dark, 0, 1.94, backHiF - 0.02);
    ventFins(c, 0, 0.3, backLoF + 0.02, 0.76, 0.32, 0.09, 8, [0, Math.PI, 0]);
    strip(c, 0.9, 0.045, 0.08, P.dark, 0, 0.9, backLoF);
    panelGrid(c, 0, 1.62, backHiF, 1.0, 0.6, 3, 2, [0, Math.PI, 0]);
    panelGrid(c, 0, 0.58, backLoF, 1.1, 0.7, 3, 3, [0, Math.PI, 0]);
    for (const s of [-1, 1]) {
      deepVent(c, s * 0.34, 1.7, backHiF - 0.02, 0.3, 0.36, 4, [0, Math.PI, 0]);
      boltRow(c, [s * 0.6, 1.86, backHiF], [s * 0.5, 0.7, backLoF], 5, 0.024, 0.04, P.bare, 'z');
      ribs(c, s * 0.62, 0.86, backLoF + 0.06, 0.28, 0.6, 4, [0, s * -1.5, 0]);
    }
    placard(c, 0.0, 0.7, backLoF, 0.24, 0.15, [0, Math.PI, 0]);

    // --- 首（頭が肩より上に出るよう少し伸ばす） ---
    A(c, cyl(0.22, 0.26, 0.34, 10), P.frame, 0, 2.36, -0.04);
    A(c, cyl(0.28, 0.28, 0.06, 12), P.bare, 0, 2.48, -0.04);
    for (const s of [-1, 1]) {
      A(c, cylZ(0.038, 0.038, 0.28, 8), P.bare, s * 0.17, 2.4, -0.15, 0.6, 0, 0);
      A(c, cable([[s * 0.22, 2.22, -0.26], [s * 0.18, 2.44, -0.3], [s * 0.07, 2.56, -0.16]], 0.03), P.rubber);
    }

    if (boss) {
      A(c, plateZ([[0, 0], [0.2, 0.42], [0.07, 1.2], [-0.07, 1.2], [-0.2, 0.42]], 0.15, 0.022), P.trim, 0, 1.45, bandBf + 0.14);
      for (const s of [-1, 1])
        A(c, plateX([[0, 0], [0.18, 0.14], [0.12, 0.82], [-0.09, 0.7], [-0.16, 0.12]], 0.14, 0.022), P.trim, s * 0.76, 1.6, 0.2, 0, 0, s * -0.55);
    }
  }

  /* ============================== 頭部 ============================== */
  function buildHead(h) {
    A(h, cyl(0.18, 0.22, 0.2, 10), P.frame, 0, -0.06, -0.04);
    // 頭蓋（側面：前方が鋭く尖る）。暗いフレームは本体より必ず細くする
    const skull = [
      [-0.4, 0.02],
      [0.28, -0.03],
      [0.46, 0.16],
      [0.4, 0.36],
      [0.06, 0.48],
      [-0.34, 0.44],
      [-0.46, 0.22],
    ];
    A(h, plateX(skull, 0.6, 0.04), P.main, 0, 0.1, 0);
    A(h, plateX(sc(skull, 0.9, 0.84, 0.05, 0.03), 0.42, 0.03), P.frame, 0, 0.1, 0);
    // 上面装甲（前傾）
    A(h, plateX([[-0.36, 0.0], [0.34, -0.08], [0.4, 0.1], [-0.32, 0.16]], 0.54, 0.03), P.sec, 0, 0.52, 0);
    A(h, taperBox(0.48, 0.32, 0.08, 0.5, 0.025), P.main, 0, 0.58, -0.06);
    // センサー：NEXT は「顔」を持たない。中央を横断する幅広バイザーは置かず、
    // 非対称のセンサークラスタ（主センサー1 + 副ピンホール1）だけを片側寄りに埋め込む。
    A(h, plateX([[-0.1, -0.1], [0.24, -0.14], [0.28, 0.14], [-0.08, 0.18]], 0.34, 0.02), P.glass, 0.14, 0.24, 0);
    if (boss) {
      // 主センサー（右寄り・鋭く大きい）＋ 副センサー（左・小さく高い）＝ 非対称
      const mainEye = An(h, plateZ([[-0.1, -0.05], [0.13, -0.07], [0.16, 0.06], [-0.07, 0.08]], 0.05, 0.011), E(P.eye, 6.5), 0.16, 0.22, 0.47);
      mainEye.rotation.set(0, -0.16, -0.08);
      anim.eye.push(addLight(mainEye, P.eye, 6.5, 1.1, 0));
      A(h, plateZ([[-0.14, -0.09], [0.18, -0.11], [0.2, 0.1], [-0.11, 0.12]], 0.025, 0.008), P.frame, 0.16, 0.22, 0.445);
      // 副センサーはブルーム閾値未満に抑える：明るくすると主センサーと同じ大きさの
      // 光暈にほどけて「対の目」に見えてしまう（チェイスカメラ実写で確認済み）。
      const subEye = An(h, plateZ([[-0.045, -0.028], [0.045, -0.034], [0.05, 0.03], [-0.04, 0.034]], 0.03, 0.007), E(P.eye, 1.1), -0.24, 0.34, 0.42);
      A(h, box(0.05, 0.05, 0.02, 0.008), P.frame, -0.24, 0.34, 0.405);
    } else {
      // 主センサー（右寄りの細いスリット）＋ 副センサー（左のピンホール）＝ 非対称
      const mainEye = An(h, plateZ([[-0.09, -0.026], [0.16, -0.034], [0.18, 0.028], [-0.07, 0.036]], 0.03, 0.007), E(P.eye, 6.0), 0.14, 0.22, 0.465);
      mainEye.rotation.y = -0.12;
      anim.eye.push(addLight(mainEye, P.eye, 6.0, 1.6, 0));
      A(h, plateZ([[-0.13, -0.045], [0.2, -0.055], [0.22, 0.045], [-0.11, 0.055]], 0.018, 0.006), P.frame, 0.14, 0.22, 0.44);
      // 副センサーはブルーム閾値未満に抑える：明るくすると主センサーと同じ大きさの
      // 光暈にほどけて「対の目」に見えてしまう（チェイスカメラ実写で確認済み）。
      const subEye = An(h, sph(0.024, 8), E(P.eye, 1.1), -0.22, 0.3, 0.43);
      subEye.scale.set(1, 0.75, 0.45);
      A(h, cylZ(0.036, 0.04, 0.025, 8), P.frame, -0.22, 0.3, 0.415);
    }
    // 頬
    for (const s of [-1, 1]) {
      A(h, plateX([[-0.28, -0.02], [0.32, -0.06], [0.38, 0.14], [0.02, 0.26], [-0.3, 0.18]], 0.07, 0.018), P.main, s * 0.29, 0.13, 0);
      A(h, cylZ(0.045, 0.055, 0.09, 8), P.bare, s * 0.28, 0.32, 0.2);
      strip(h, 0.05, 0.18, 0.12, P.dark, s * 0.33, 0.08, 0.14);
    }
    // 顎ダクト
    A(h, taperBox(0.34, 0.44, 0.12, 0.44, 0.025), P.dark, 0, -0.02, 0.1);
    ventFins(h, 0, -0.03, 0.32, 0.26, 0.09, 0.07, 5);
    // 後頭部フィン（軽量頭部は放熱フィンを間引いて薄い後頭部にする）
    for (let i = 0; i < (ST.head === 'lgt' ? 2 : 4); i++) A(h, box(0.3 - i * 0.03, 0.04, 0.13, 0.008), P.bare, 0, 0.16 + i * 0.085, -0.4);
    A(h, box(0.24, 0.26, 0.1, 0.025), P.frame, 0, 0.28, -0.45);
    // アンテナ
    const ant = G(h, -0.19, 0.5, -0.16);
    ant.rotation.set(-0.36, 0, 0.16);
    A(ant, box(0.09, 0.12, 0.1, 0.018), P.dark, 0, 0.02, 0);
    A(ant, cyl(0.011, 0.028, 0.8, 6), P.bare, 0, 0.45, 0);
    A(ant, box(0.018, 0.15, 0.05, 0.005), P.sec, 0, 0.3, 0.02);
    addLight(An(ant, sph(0.026, 8), E(P.glow, 4.5), 0, 0.87, 0), P.glow, 4.5, 1.0, 0.5);
    A(h, plateX([[0, 0], [0.055, 0.06], [0.035, 0.4], [-0.045, 0.28]], 0.045, 0.01), P.sec, 0.23, 0.5, -0.14, 0, 0, -0.2);
    if (boss) {
      const horn = [[0, 0], [0.13, 0.08], [0.05, 0.62], [-0.09, 0.46]];
      for (const s of [-1, 1]) A(h, plateX(horn, 0.06, 0.018), P.trim, s * 0.25, 0.46, -0.02, 0, 0, s * 0.38);
    }

    /* ---------- 頭部の変種 ---------- */
    if (ST.head === 'hvy') {
      // BULWARK: センサーの上に張り出す庇と、両脇を塞ぐ耳当て。
      // 「小さく肩に埋まる」標準頭部に対し、装甲塊として輪郭を太らせる。
      A(h, plateX([[-0.44, 0.0], [0.52, -0.12], [0.6, 0.13], [-0.4, 0.25]], 0.66, 0.04), P.main, 0, 0.44, 0.06);
      A(h, plateX([[-0.36, 0.0], [0.44, -0.08], [0.5, 0.08], [-0.32, 0.16]], 0.44, 0.026), P.trim, 0, 0.52, 0.06);
      for (const s of [-1, 1]) {
        A(h, box(0.13, 0.36, 0.44, 0.03), P.main, s * 0.37, 0.16, -0.02);
        A(h, box(0.07, 0.14, 0.18, 0.018), P.dark, s * 0.45, 0.3, 0.12);
        A(h, cylZ(0.03, 0.03, 0.3, 8), P.bare, s * 0.34, -0.04, 0.14);
      }
      A(h, box(0.46, 0.1, 0.14, 0.02), P.dark, 0, -0.06, 0.32); // 顎の増加装甲
    } else if (ST.head === 'lgt') {
      // SCOPE: 装甲を削った代わりに右側面へ長い測距スコープを増設する。
      // 「軽い」ことを面積ではなく突起のシルエットで伝える。
      const sg = G(h, 0.3, 0.36, 0.06);
      sg.rotation.set(0, -0.12, 0);
      A(sg, cylZ(0.062, 0.075, 0.78, 10), P.bare, 0, 0, 0.3);
      A(sg, box(0.1, 0.12, 0.22, 0.016), P.frame, 0, 0, 0.06);
      A(sg, torus(0.085, 0.018, 12), P.dark, 0, 0, 0.66);
      addLight(An(sg, cylZ(0.045, 0.045, 0.02, 10), E(P.glow, 3.0), 0, 0, 0.69), P.glow, 3.0, 1.2, 0.35);
    }
  }

  /* ============================== 肩ユニット（クサビ形） ============================== */
  function buildShoulder(sh, s) {
    A(sh, cyl(0.24, 0.24, 0.34, 12), P.frame, s * -0.1, 0, 0, 0, 0, Math.PI / 2);
    A(sh, box(0.26, 0.44, 0.54, 0.035), P.frame, s * 0.06, -0.06, -0.04);

    // 側面プロファイル：前縁が斜めに切り落とされ、上面と底面が長い直線で走る楔。
    // 高さを抑えて「長い刃」に近づけ、丸いパウルドロン／シールドに見えないようにする。
    // 前上部に鋭い凹角ノッチを一つ切り込み、五角形が「丸バッジ」に見えるのを崩す。
    const mainPts = boss
      ? [
          [0.98, -0.2],
          [0.46, -0.44],
          [-1.56, -0.3],
          [-1.62, 0.2],
          [-0.5, 0.42],
          [-0.62, 0.14], // 凹角ノッチ（対称の丸みを崩す）
          [-0.16, 0.3],
        ]
      : [
          [0.94, -0.18],
          [0.44, -0.42],
          [-1.46, -0.28],
          [-1.52, 0.18],
          [-0.46, 0.38],
          [-0.58, 0.12],
          [-0.14, 0.26],
        ];
    armorPlate(sh, 'x', mainPts, 0.9, M(P.main), s * 0.46, 0.12, -0.24, { sign: s, bev: 0.055 });
    // 縁取りは輪郭の縮小コピー（＝バッジ／盾に見える）にしない。
    // 代わりに斜めに走る 1 本の広いパネルラインだけを後方寄りに切る。
    A(sh, plateX([[0.2, -0.34], [0.5, -0.06], [-0.7, 0.3], [-0.94, 0.02]], 0.1, 0.024), P.trim, s * 1.0, 0.1, -0.24);
    seam(sh, 'z', 0.05, 1.8, P.frame, s * 0.965, 0.02, -0.62, [0, Math.PI / 2, 0]);
    seam(sh, 'x', 0.86, 0.05, P.frame, s * 0.46, 0.32, -0.68, [Math.PI / 2, 0, 0]);
    A(sh, plateX(sc(mainPts, 0.5, 0.42, -0.36), 0.14, 0.026), P.dark, s * 1.12, 0.1, -0.24);
    A(sh, plateX(sc(mainPts, 0.88, 0.76), 0.2, 0.028), P.frame, s * -0.06, 0.1, -0.24);
    // 前縁の傾斜板（幅を絞って対称バッジに見えないようにする。片側だけに寄せる）
    A(sh, plateX([[0.82, -0.14], [0.42, -0.36], [0.1, -0.26], [0.34, 0.02]], 0.5, 0.026), P.sec, s * 0.72, 0.12, -0.24);
    // 後端
    A(sh, taperBox(0.86, 0.56, 0.22, 0.26, 0.028), P.dark, s * 0.46, 0.1, -1.48);
    strip(sh, 0.05, 0.42, 1.4, P.dark, s * 0.9, 0.08, -0.44);
    // 面の分割と密度
    panelGrid(sh, s * 0.965, 0.08, -0.5, 1.7, 0.6, 4, 2, [0, (s * Math.PI) / 2, 0]);
    deepVent(sh, s * 0.94, 0.06, 0.06, 0.34, 0.4, 3, [0, (s * Math.PI) / 2, 0]);
    placard(sh, s * 0.92, -0.16, -0.9, 0.22, 0.14, [0, (s * Math.PI) / 2, 0]);
    ribs(sh, s * 0.46, -0.3, -1.0, 0.6, 0.3, 3, [-Math.PI / 2, 0, 0]);
    panelGrid(sh, s * 0.46, 0.44, -0.7, 0.7, 1.0, 2, 3, [-Math.PI / 2, 0, 0]);

    // ミサイルハッチ（後端ヒンジ）
    const hinge = G(sh, s * 0.46, 0.46, -1.18);
    const lid = An(
      hinge,
      plateY([[-0.37, -0.72], [0.37, -0.72], [0.43, 0.5], [0.3, 0.68], [-0.3, 0.68], [-0.43, 0.5]], 0.1, 0.025),
      M(P.main), 0, 0.02, 0.76,
    );
    An(hinge, box(0.66, 0.04, 1.16, 0.011), P.sec, 0, 0.08, 0.76);
    An(hinge, box(0.17, 0.045, 0.22, 0.009), P.accent, 0, 0.088, 1.16);
    lid.name = 'missileHatch';
    // 発射管
    const tubes = G(sh, s * 0.46, 0.24, -0.48);
    A(tubes, box(0.78, 0.2, 1.26, 0.018), P.frame, 0, -0.04, 0);
    // 発射管の本数は一斉射数と揃える（SPLIT 4 / 標準 6 / HAMMERHEAD 9）。
    // 見た目と実際の挙動が食い違わないようにするための対応付け。
    const nTube = boss ? 8 : Math.max(2, Math.round(SH.tubes));
    const cols = nTube > 6 ? 3 : 2; // 7 本以上は 3 列に組み替える
    const rows = Math.ceil(nTube / cols);
    const pitchX = cols === 3 ? 0.3 : 0.36;
    const pitchZ = cols === 3 ? 0.42 : 0.37;
    const rTube = cols === 3 ? 0.14 : 0.13;
    for (let i = 0; i < nTube; i++) {
      const gx = ((i % cols) - (cols - 1) / 2) * pitchX;
      const gz = (Math.floor(i / cols) - (rows - 1) / 2) * pitchZ;
      A(tubes, cyl(rTube, rTube, 0.18, 8), P.dark, gx, 0.06, gz);
      An(tubes, cyl(rTube * 0.7, rTube * 0.7, 0.03, 8), E(P.glow, 2.2), gx, 0.14, gz);
    }
    if (ST.shoulder === 'large') {
      // 大型は箱そのものが大きくなるので側面に増加装甲を足す
      A(sh, box(0.98, 0.44, 1.5, 0.03), P.main, s * 0.46, 0.02, -0.5);
      A(sh, box(0.2, 0.5, 1.3, 0.024), P.dark, s * 1.02, 0.02, -0.5);
    }
    const mz = new THREE.Object3D();
    mz.position.set(s * 0.46, 0.52, -0.48);
    mz.rotation.x = -72 * DEG;
    sh.add(mz);

    ventSlats(sh, s * 1.0, 0.02, -0.66, 0.5, 0.26, 0.08, 5, [0, (s * Math.PI) / 2, 0]);
    addLight(An(sh, sph(0.042, 8), E(P.lamp, 3.2), s * 0.96, 0.26, 0.22), P.lamp, 3.4, 1.2, s * 0.5);
    bolts(sh, [[s * 0.98, -0.12, 0.1], [s * 0.98, -0.12, -0.36], [s * 0.98, 0.28, -1.0]], 0.026, 0.045, P.bare, 'x');
    A(sh, box(0.3, 0.16, 0.38, 0.018), P.dark, s * 0.7, -0.32, -0.8);
    A(sh, cylZ(0.05, 0.05, 0.44, 8), P.bare, s * 0.7, -0.34, -0.48);
    A(sh, cable([[s * 0.12, -0.2, -0.16], [s * 0.36, -0.32, -0.5], [s * 0.6, -0.3, -0.8]], 0.04), P.rubber);
    greeblePanel(sh, s * 0.9, 0.12, -0.5, 1.5, 0.5, 0.05, 7, 151 + s, [0, (s * Math.PI) / 2, 0]);
    greeblePanel(sh, s * 0.46, 0.5, -0.4, 0.6, 0.9, 0.05, 5, 173 + s, [Math.PI / 2, 0, 0]);

    if (boss) {
      // 非対称：右肩だけに重いミサイルポッド束（武装塊）、左肩は代わりに長大な単一ブレードフィン。
      // 「プレイヤーの赤い帽子」に見えないよう、左右の肩シルエットそのものを変える。
      if (s > 0) {
        for (let k = 0; k < 3; k++) {
          const pod = G(sh, s * (0.92 + k * 0.11), 0.62 + k * 0.38, -0.16 - k * 0.62);
          pod.rotation.z = s * -0.18 * (k + 1);
          A(pod, taperBox(0.46, 0.32, 0.9, 0.62, 0.035), P.sec, 0, 0, 0);
          A(pod, box(0.4, 0.3, 0.64, 0.025), P.dark, 0, 0, 0.36);
          for (let i = 0; i < 3; i++) A(pod, cylZ(0.075, 0.075, 0.5, 8), P.frame, (i - 1) * 0.13, 0.05, 0.5);
          for (let i = 0; i < 3; i++) An(pod, cylZ(0.055, 0.055, 0.025, 8), E(P.glow, 2.6), (i - 1) * 0.13, 0.05, 0.76);
          A(pod, box(0.5, 0.1, 0.3, 0.018), P.trim, 0, 0.24, -0.1);
          bolts(pod, [[0.17, 0.15, 0.2], [-0.17, 0.15, 0.2]], 0.026, 0.04);
        }
        A(sh, plateX([[0, 0], [0.18, 0.16], [0.05, 1.1], [-0.16, 0.86], [-0.14, 0.08]], 0.14, 0.025), P.trim, s * 1.28, 0.32, -0.42, 0, 0, s * 0.52);
      } else {
        // 左肩：単一の長大ブレードフィン（右の重武装ポッドと質量が釣り合わない非対称シルエット）
        const finPts = [[0, -0.2], [0.5, -0.1], [0.42, 1.7], [0.14, 2.15], [-0.16, 1.6], [-0.2, 0.1]];
        const fin = G(sh, s * 0.98, 0.5, -0.5);
        fin.rotation.set(0.08, 0, s * 0.1);
        A(fin, plateX(finPts, 0.16, 0.035), P.trim, 0, 0, 0);
        A(fin, plateX(sc(finPts, 0.68, 0.82, 0, 0.1), 0.09, 0.02), P.sec, s * 0.09, 0, 0);
        A(fin, box(0.2, 0.34, 0.4, 0.03), P.frame, 0, 0.1, 0);
        bolts(fin, [[s * 0.1, 0.3, 0.06], [s * 0.1, 0.9, 0.06]], 0.026, 0.04, P.bare, 'x');
      }
    }
    return { hinge, lid, muzzle: mz };
  }

  /* ============================== 腕 ============================== */
  function buildArm(arm, s) {
    const ua = D.upperArm;
    const fa = D.foreArm;

    /* ---------- 肩関節 ----------
     * 大径の軸受は明色の metalBare にすると、白飛びした空を映り込んで
     * 遠景シルエットが「丸い目」に見えてしまう（背後からのチェイスカメラで実測）。
     * 露出したジョイントは frame（近黒）に落とし、小さな軸端キャップだけ bare を残す。 */
    A(arm, sph(0.34, 12), P.frame, 0, 0, 0);
    A(arm, cyl(0.32, 0.32, 0.56, 12), P.frame, 0, 0, 0, 0, 0, Math.PI / 2);
    A(arm, cyl(0.21, 0.25, 0.11, 10), P.bare, s * 0.31, 0.02, 0, 0, 0, Math.PI / 2);
    A(arm, box(0.44, 0.46, 0.62, 0.035), P.frame, s * -0.06, -0.1, -0.04);

    /* ---------- パルドロン：肩を覆う 3 層の楔（腕を胴から独立させる主役） ----------
     * 批評で「もっと長く薄いブレードに」と指摘された箇所。旧形状は最大張り出しが
     * 0.8 で全長 1.64 の「ずんぐりした盾」寄りだったため、最大張り出しを 0.58
     * （約 3 割減）に絞り、全長を 2.1（約 3 割増）まで伸ばして先端を鋭く尖らせた。 */
    // 正面断面：外側への張り出しを絞り、下端を鋭く長く伸ばす
    const paulF = [
      [s * -0.3, 0.6],
      [s * 0.28, 0.64],
      [s * 0.58, -0.16],
      [s * 0.4, -1.2],
      [s * 0.02, -1.46],
      [s * -0.2, -1.14],
      [s * -0.38, -0.2],
    ];
    armorPlate(arm, 'z', paulF, 0.92, M(P.main), 0, -0.16, -0.02, { bev: 0.06, grow: 1.05 });
    // 軽量腕はトリム層を省いて薄いブレードだけにする
    if (ST.arms !== 'lgt') A(arm, plateZ(sc(paulF, 0.74, 0.78), 1.02, 0.035), P.trim, 0, -0.16, -0.02);
    A(arm, plateZ(sc(paulF, 0.5, 0.56), 1.1, 0.028), P.dark, 0, -0.16, -0.02);

    /* ---------- 腕の変種 ---------- */
    if (ST.arms === 'hvy') {
      // BASTION: パルドロンの外側にもう一枚、角ばった増加装甲を重ねる。
      // 反動制御の重腕＝肩から前腕まで塊で覆われて見えるようにする。
      const over = [
        [s * -0.24, 0.66], [s * 0.34, 0.7], [s * 0.72, -0.2], [s * 0.5, -1.24], [s * 0.06, -1.5], [s * -0.16, -1.1],
      ];
      A(arm, plateZ(over, 0.5, 0.05), P.main, 0, -0.16, s * 0.0 - 0.44);
      A(arm, plateX([[0.6, 0.2], [0.34, -0.9], [-0.58, -0.74], [-0.7, 0.3], [0.1, 0.62]], 0.16, 0.04), P.main, s * 0.82, -0.16, 0);
      A(arm, box(0.2, 0.34, 0.4, 0.03), P.dark, s * 0.86, -0.7, 0.06);
      boltRow(arm, [s * 0.9, 0.26, 0.2], [s * 0.9, -0.86, 0.14], 4, 0.028, 0.045, P.bare, 'x');
    } else if (ST.arms === 'lgt') {
      // QUILL: 装甲を落とした代わりに、露出したアクチュエータと配線を見せる。
      A(arm, cylZ(0.06, 0.06, 0.9, 8), P.bare, s * 0.5, -0.5, 0.1);
      A(arm, cable([[s * 0.34, 0.1, -0.2], [s * 0.5, -0.5, -0.24], [s * 0.4, -1.0, -0.12]], 0.032), P.rubber);
      A(arm, box(0.1, 0.3, 0.12, 0.016), P.frame, s * 0.56, -0.16, -0.26);
    }
    // 側面の外皮：前が尖り後方に長い（正面のブレードと同じ比率で伸ばす）
    const paulS = [
      [0.66, 0.14],
      [0.3, -0.86],
      [-0.62, -0.7],
      [-0.72, 0.28],
      [0.12, 0.6],
    ];
    A(arm, plateX(paulS, 0.2, 0.045), P.main, s * 0.68, -0.16, 0);
    A(arm, plateX(sc(paulS, 0.74, 0.74), 0.1, 0.026), P.trim, s * 0.79, -0.16, 0);
    seam(arm, 'z', 0.05, 1.5, P.frame, s * 0.79, -0.14, -0.05, [0, Math.PI / 2, 0]);
    boltRow(arm, [s * 0.78, 0.32, 0.26], [s * 0.78, -0.94, 0.2], 5, 0.026, 0.042, P.bare, 'x');
    deepVent(arm, s * 0.4, -0.9, 0.44, 0.4, 0.24, 3, [0, s * 0.5, 0], false, 0.11);
    placard(arm, s * 0.72, -0.74, -0.1, 0.18, 0.12, [0, s * 1.5, 0]);
    ribs(arm, s * 0.16, -0.54, -0.44, 0.44, 0.4, 3, [0, Math.PI, 0]);
    // 部隊識別マーキング（パルドロン上部、無地な装甲面に「軍用機」らしさを足す）
    unitMark(arm, s * 0.72, 0.14, -0.08, 0.3, 0.17, [0, s * 1.5, 0]);
    // 先端の擦り傷（先鋭化したブレード先端は最も接触・摩耗しやすい部位）
    scuff(arm, s * 0.1, -1.2, -0.05, 0.3, 0.06, [0, 0, s * 0.15]);
    scuff(arm, s * -0.12, -0.75, -0.02, 0.22, 0.05, [0, 0, s * -0.2]);

    /* ---------- 上腕：太い装甲ブロック（腕が胴に呑まれないよう質量を底上げ） ---------- */
    A(arm, taperBox(0.56, 0.64, ua * 0.86, 0.62, 0.035), P.frame, 0, -ua * 0.52, -0.02);
    A(arm, cyl(0.17, 0.17, ua * 0.9, 10), P.bare, 0, -ua * 0.52, -0.16);
    const uaSide = sc(
      [
        [0.28, 0.5],
        [0.34, -0.24],
        [0.16, -0.68],
        [-0.28, -0.66],
        [-0.36, 0.1],
        [-0.24, 0.52],
      ],
      1.26,
      1.16,
    );
    armorPlate(arm, 'x', uaSide, 0.2, M(P.main), s * 0.34, -ua * 0.52, 0, { sign: s, bev: 0.04 });
    A(arm, plateX(sc(uaSide, 0.72, 0.74), 0.1, 0.024), P.trim, s * 0.45, -ua * 0.52, 0);
    A(arm, plateZ([[-0.24, 0.52], [0.24, 0.52], [0.28, -0.2], [0.18, -0.68], [-0.18, -0.68], [-0.28, -0.2]], 0.18, 0.028),
      P.sec, 0, -ua * 0.52, 0.28);
    A(arm, plateX(sc(uaSide, 0.8, 0.82), 0.12, 0.026), P.dark, s * -0.32, -ua * 0.52, 0);
    A(arm, cylZ(0.05, 0.05, ua * 0.8, 8), P.bare, s * -0.2, -ua * 0.5, -0.2, Math.PI / 2, 0, 0);
    hoseRun(arm, [[s * 0.12, -0.4, -0.26], [s * 0.2, -0.9, -0.3], [s * 0.1, -1.34, -0.22]], 0.034, 1);
    bolts(arm, [[s * 0.44, -0.4, 0.06], [s * 0.44, -1.02, 0.06]], 0.026, 0.042, P.bare, 'x');
    panelGrid(arm, 0, -ua * 0.52, 0.4, 0.4, 0.9, 1, 3);

    /* ---------- 肘 ---------- */
    const elbow = G(arm, 0, -ua, 0, 'elbow');
    A(elbow, cyl(0.28, 0.28, 0.5, 12), P.frame, 0, 0, 0, 0, 0, Math.PI / 2);
    A(elbow, cyl(0.19, 0.22, 0.1, 10), P.bare, s * 0.27, 0, 0, 0, 0, Math.PI / 2);
    A(elbow, cyl(0.19, 0.22, 0.1, 10), P.bare, s * -0.27, 0, 0, 0, 0, Math.PI / 2);
    // 肘当て（後方に尖る）
    A(elbow, plateX([[0.1, 0.24], [0.22, -0.26], [-0.4, -0.42], [-0.62, 0.04], [-0.2, 0.34]], 0.5, 0.04), P.dark, 0, -0.06, -0.06);

    /* ---------- 前腕：肘側が最も太く、手首へ真っ直ぐすぼまる重い箱 ---------- */
    A(elbow, taperBox(0.62, 0.76, fa * 0.86, 0.74, 0.04), P.frame, 0, -fa * 0.48, -0.02);
    const faFront = sc(
      [
        [-0.42, 0.68],
        [0.42, 0.68],
        [0.5, 0.02],
        [0.24, -0.9],
        [-0.24, -0.9],
        [-0.5, 0.02],
      ],
      1.22,
      1.1,
    );
    armorPlate(elbow, 'z', sc(faFront, 1, fa / 1.7), 0.6, M(P.main), 0, -fa * 0.46, 0.14, { bev: 0.055 });
    A(elbow, plateZ(sc(faFront, 0.7, (0.72 * fa) / 1.7), 0.26, 0.03), P.trim, 0, -fa * 0.46, 0.44);
    panelGrid(elbow, 0, -fa * 0.46, 0.56, 0.56, 1.2, 2, 3);
    seam(elbow, 'x', 0.86, 0.05, P.frame, 0, -fa * 0.24, 0.46);
    seam(elbow, 'x', 0.72, 0.045, P.frame, 0, -fa * 0.76, 0.42);
    deepVent(elbow, 0, -fa * 0.62, 0.5, 0.36, 0.3, 3);
    placard(elbow, 0, -fa * 0.16, 0.5, 0.2, 0.13);
    boltRow(elbow, [s * 0.3, -0.3, 0.44], [s * 0.3, -fa + 0.2, 0.38], 4, 0.026, 0.04);
    boltRow(elbow, [s * -0.3, -0.3, 0.44], [s * -0.3, -fa + 0.2, 0.38], 4, 0.026, 0.04);

    /* 外側の大型シールド：前へ張り出す角のある板 */
    const shield = sc(
      [
        [0.62, 0.62],
        [0.7, -0.1],
        [0.2, -1.02],
        [-0.42, -1.0],
        [-0.6, -0.06],
        [-0.4, 0.66],
      ],
      1.16,
      1.1,
    );
    armorPlate(elbow, 'x', sc(shield, 1, fa / 1.7), 0.26, M(P.main), s * 0.44, -fa * 0.46, 0.06, { sign: s, bev: 0.05 });
    A(elbow, plateX(sc(shield, 0.72, (0.74 * fa) / 1.7), 0.14, 0.03), P.trim, s * 0.58, -fa * 0.46, 0.06);
    seam(elbow, 'z', 0.05, 1.5, P.frame, s * 0.585, -fa * 0.46, 0.0, [0, Math.PI / 2, 0]);
    A(elbow, plateX(sc(shield, 0.82, (0.84 * fa) / 1.7), 0.14, 0.028), P.dark, s * -0.4, -fa * 0.46, 0.06);
    greeblePanel(elbow, s * 0.6, -fa * 0.46, 0.06, 1.7, 0.7, 0.05, 6, 221 + s, [0, (s * Math.PI) / 2, 0]);
    deepVent(elbow, s * 0.5, -fa * 0.28, -0.24, 0.36, 0.34, 3, [0, (s * Math.PI) / 2, 0]);
    bolts(elbow, [[s * 0.6, -0.3, 0.5], [s * 0.6, -1.2, 0.3], [s * 0.6, -0.7, -0.4]], 0.028, 0.045, P.bare, 'x');

    /* 上面のデッキ（弾倉／冷却ブロック） */
    A(elbow, box(0.42, 0.24, 0.9, 0.03), P.sec, s * -0.06, -fa * 0.3, -0.34);
    A(elbow, box(0.34, 0.1, 0.7, 0.018), P.dark, s * -0.06, -fa * 0.3 + 0.16, -0.34);
    ribs(elbow, 0, -fa * 0.72, -0.42, 0.4, 0.5, 4, [0, Math.PI, 0]);
    hoseRun(elbow, [[s * -0.3, -0.22, -0.3], [s * -0.36, -0.9, -0.38], [s * -0.24, -1.5, -0.26]], 0.042, 2);

    /* ---------- 手首・手 ---------- */
    const wrist = G(elbow, 0, -fa, 0, 'wrist');
    A(wrist, cyl(0.21, 0.21, 0.22, 10), P.bare, 0, 0.04, 0);
    A(wrist, box(0.38, 0.32, 0.46, 0.028), P.dark, 0, -0.18, 0.02);
    A(wrist, box(0.3, 0.14, 0.36, 0.02), P.sec, 0, -0.02, 0.04);
    for (let i = 0; i < 3; i++) A(wrist, box(0.075, 0.26, 0.1, 0.012), P.frame, (i - 1) * 0.11, -0.36, 0.2, 0.35, 0, 0);
    A(wrist, box(0.1, 0.22, 0.13, 0.012), P.frame, s * 0.15, -0.32, -0.12, -0.3, 0, 0);
    return { elbow, wrist };
  }

  /* ============================== ライフル（AC らしい大型ライフル） ============================== */
  function buildRifle(parent) {
    const g = G(parent, 0, -0.3, 0.16, 'rifle');
    // レシーバー
    A(g, box(0.38, 0.44, 1.7, 0.035), P.dark, 0, 0, 0.3);
    A(g, box(0.32, 0.34, 1.9, 0.03), P.frame, 0, 0.06, 0.4);
    A(g, plateX([[-0.82, -0.16], [1.02, -0.2], [1.14, 0.16], [-0.7, 0.24]], 0.44, 0.035), P.main, 0, 0.12, 0.4);
    A(g, plateX([[-0.6, -0.26], [0.8, -0.3], [0.88, -0.06], [-0.54, -0.02]], 0.46, 0.03), P.sec, 0, 0.12, 0.4);
    A(g, plateX([[-0.5, 0.18], [0.6, 0.14], [0.7, 0.3], [-0.44, 0.34]], 0.36, 0.025), P.dark, 0, 0.12, 0.4);
    greeblePanel(g, 0.24, 0.1, 0.4, 0.5, 1.4, 0.05, 6, 41, [0, Math.PI / 2, 0]);
    greeblePanel(g, -0.24, 0.1, 0.4, 0.5, 1.4, 0.05, 6, 77, [0, Math.PI / 2, 0]);
    // 上部レール
    for (let i = 0; i < 9; i++) A(g, box(0.16, 0.05, 0.05, 0.007), P.bare, 0, 0.32, -0.3 + i * 0.15);
    // スコープ／センサー
    A(g, box(0.18, 0.18, 0.6, 0.02), P.frame, 0, 0.44, 0.34);
    A(g, cylZ(0.085, 0.085, 0.56, 10), P.bare, 0, 0.46, 0.36);
    A(g, torus(0.1, 0.02, 12), P.dark, 0, 0.46, 0.62);
    An(g, cylZ(0.06, 0.06, 0.02, 10), E(P.glow, 3.0), 0, 0.46, 0.65);
    // 大型マガジン + サイドカニスター
    A(g, taperBox(0.3, 0.24, 0.66, 0.44, 0.03), P.dark, 0, -0.5, 0.1);
    A(g, box(0.24, 0.1, 0.38, 0.02), P.bare, 0, -0.82, 0.1);
    for (const s of [-1, 1]) {
      A(g, cylZ(0.1, 0.1, 0.72, 10), P.sec, s * 0.26, -0.16, 0.26);
      A(g, torus(0.11, 0.022, 10), P.dark, s * 0.26, -0.16, 0.58);
      A(g, cylZ(0.035, 0.035, 0.5, 8), P.bare, s * 0.3, 0.02, 0.6);
    }
    // グリップ
    A(g, box(0.16, 0.4, 0.2, 0.02), P.rubber, 0, -0.32, -0.34, -0.25, 0, 0);
    A(g, box(0.14, 0.34, 0.18, 0.02), P.rubber, 0, -0.3, 0.74, 0.2, 0, 0);
    // 銃身（長く太く）
    A(g, cylZ(0.12, 0.15, 1.9, 12), P.bare, 0, 0.05, 1.85);
    A(g, box(0.26, 0.28, 1.2, 0.02), P.dark, 0, 0.05, 1.6);
    A(g, plateX([[-0.6, -0.12], [0.8, -0.1], [0.86, 0.12], [-0.56, 0.14]], 0.3, 0.02), P.sec, 0, 0.22, 1.7);
    for (let i = 0; i < 6; i++) A(g, box(0.3, 0.05, 0.1, 0.008), P.bare, 0, 0.2, 1.2 + i * 0.18);
    for (let i = 0; i < 4; i++) A(g, torus(0.17, 0.024, 12), P.dark, 0, 0.05, 1.5 + i * 0.36);
    // マズルブレーキ
    A(g, cylZ(0.19, 0.19, 0.42, 12), P.frame, 0, 0.05, 2.86);
    for (let i = 0; i < 3; i++) A(g, torus(0.2, 0.026, 12), P.bare, 0, 0.05, 2.72 + i * 0.14);
    A(g, box(0.06, 0.36, 0.28, 0.012), P.dark, 0, 0.05, 2.86);
    A(g, box(0.36, 0.06, 0.28, 0.012), P.dark, 0, 0.05, 2.86);

    /* ---------- 右腕武器の変種 ---------- */
    if (ST.rifle === 'mg') {
      // HORNET: ドラムマガジンと給弾ベルト。銃身は短く、代わりに横に張り出す。
      const dm = G(g, 0.26, -0.34, 0.24);
      dm.rotation.set(0, 0, Math.PI / 2);
      A(dm, cyl(0.34, 0.34, 0.3, 14), P.dark, 0, 0, 0);
      A(dm, cyl(0.28, 0.28, 0.34, 14), P.frame, 0, 0, 0);
      A(dm, torus(0.33, 0.03, 14), P.bare, 0, 0, 0, Math.PI / 2, 0, 0);
      A(g, cable([[0.26, -0.34, 0.42], [0.16, -0.2, 0.9], [0.04, -0.12, 1.2]], 0.05), P.rubber);
      // 銃身を覆う放熱ジャケット（短く太い＝連射武器の輪郭）
      for (let i = 0; i < 5; i++) A(g, torus(0.2, 0.03, 12), P.bare, 0, 0.05, 1.6 + i * 0.16);
      A(g, box(0.34, 0.1, 0.5, 0.014), P.dark, 0, 0.28, 1.5);
    } else if (ST.rifle === 'cannon') {
      // SLEDGE: 太い砲身、駐退復座シリンダ 2 本、突き出したマズルブレーキ。
      A(g, cylZ(0.26, 0.3, 2.2, 14), P.bare, 0, 0.05, 2.0);
      A(g, cylZ(0.34, 0.34, 0.5, 14), P.frame, 0, 0.05, 1.1);
      for (const s of [-1, 1]) {
        A(g, cylZ(0.11, 0.11, 1.5, 10), P.sec, s * 0.34, 0.3, 1.5);
        A(g, torus(0.12, 0.026, 10), P.dark, s * 0.34, 0.3, 2.24);
        A(g, box(0.12, 0.16, 0.4, 0.016), P.frame, s * 0.34, 0.3, 0.78);
      }
      // 大型マズルブレーキ（横に張り出す 2 枚の排気板）
      A(g, cylZ(0.34, 0.34, 0.62, 14), P.frame, 0, 0.05, 3.1);
      for (const s of [-1, 1]) A(g, box(0.1, 0.5, 0.44, 0.014), P.dark, s * 0.24, 0.05, 3.1);
      for (let i = 0; i < 3; i++) A(g, torus(0.36, 0.03, 14), P.bare, 0, 0.05, 2.94 + i * 0.16);
      A(g, box(0.5, 0.5, 0.7, 0.03), P.dark, 0, -0.28, -0.5); // 後端のカウンタウェイト
    }
    // 後部・排熱
    A(g, taperBox(0.34, 0.24, 0.36, 0.5, 0.03), P.frame, 0, 0.02, -0.7);
    ventFins(g, 0, 0.22, -0.56, 0.28, 0.18, 0.08, 5, [0, Math.PI, 0]);
    A(g, cylZ(0.05, 0.05, 0.44, 8), P.bare, 0.18, -0.12, 0.5);
    A(g, cylZ(0.05, 0.05, 0.44, 8), P.bare, -0.18, -0.12, 0.5);
    bolts(g, [[0.16, 0.2, -0.14], [-0.16, 0.2, -0.14], [0.15, -0.14, 0.8], [-0.15, -0.14, 0.8]], 0.026, 0.04);
    const mz = new THREE.Object3D();
    // 銃口は実際の砲身長に合わせる（マズルフラッシュと曳光弾の発生点になるため）
    mz.position.set(0, 0.05, ST.rifle === 'cannon' ? 3.46 : ST.rifle === 'mg' ? 2.6 : 3.08);
    g.add(mz);
    return { group: g, muzzle: mz };
  }

  /* ============================== レーザーブレード ============================== */
  function buildBlade(parent) {
    const g = G(parent, 0, -0.28, 0.08, 'blade');
    A(g, box(0.32, 0.34, 0.9, 0.03), P.dark, 0, 0, 0.2);
    A(g, plateX([[-0.4, -0.16], [0.5, -0.2], [0.56, 0.14], [-0.34, 0.2]], 0.38, 0.028), P.main, 0, 0.06, 0.24);
    A(g, box(0.38, 0.12, 0.68, 0.018), P.sec, 0, 0.19, 0.24);
    A(g, cylZ(0.12, 0.12, 0.34, 12), P.frame, 0, 0, 0.6);
    addLight(An(g, cylZ(0.085, 0.085, 0.05, 12), E(P.glow, 3.6), 0, 0, 0.78), P.glow, 3.6, 100, 0);
    for (const s of [-1, 1]) {
      A(g, plateX([[0, -0.055], [0.6, -0.02], [0.72, 0.055], [0.58, 0.095], [0, 0.095]], 0.085, 0.018), P.bare, s * 0.13, 0.02, 0.48, 0, 0, s * 0.06);
      A(g, box(0.065, 0.12, 0.18, 0.012), P.frame, s * 0.14, 0.02, 0.6);
    }
    // プラズマ刃：根元が太く先端が細い、長い刃
    const blade = An(g, plateZ([[-0.14, -0.04], [0.14, -0.04], [0.1, 1.4], [0, 1.75], [-0.1, 1.4]], 0.05, 0.009), E(P.glowHot, 5.5), 0, 0.02, 0.88);
    blade.scale.set(1, 0.1, 1);
    anim.blade = blade;
    An(g, plateZ([[-0.17, -0.05], [0.17, -0.05], [0.12, 0.16], [-0.12, 0.16]], 0.02, 0.006), E(P.glow, 2.2), 0, 0.02, 0.9);
    ventFins(g, 0, -0.19, 0.1, 0.24, 0.1, 0.07, 4, [Math.PI / 2, 0, 0]);
    bolts(g, [[0.14, 0.15, -0.04], [-0.14, 0.15, -0.04]], 0.024, 0.035);

    /* ---------- 左腕ブレードの変種 ----------
     * 刃そのもの（blade）は anim が長さを制御するので、ここでは
     * エミッタ側の造形と刃のプロファイルを変える。 */
    if (ST.blade === 'great') {
      // CLEAVER: 大型の放熱エミッタと張り出したガード。刃も幅広く長い。
      blade.geometry = plateZ([[-0.2, -0.05], [0.2, -0.05], [0.15, 1.9], [0, 2.5], [-0.15, 1.9]], 0.07, 0.011);
      A(g, cylZ(0.19, 0.19, 0.46, 12), P.frame, 0, 0, 0.58);
      A(g, torus(0.22, 0.035, 14), P.dark, 0, 0, 0.8);
      for (const s of [-1, 1]) {
        A(g, plateX([[0, -0.09], [0.5, -0.04], [0.62, 0.1], [0, 0.14]], 0.11, 0.02), P.main, s * 0.22, 0.02, 0.46, 0, 0, s * 0.12);
        A(g, cylZ(0.06, 0.06, 0.5, 8), P.bare, s * 0.22, -0.16, 0.3);
      }
      ventFins(g, 0, 0.24, 0.2, 0.3, 0.14, 0.08, 4, [Math.PI / 2, 0, 0]);
      A(g, box(0.4, 0.4, 0.5, 0.03), P.dark, 0, -0.06, -0.24); // 大型コンデンサ
    } else if (ST.blade === 'short') {
      // PARER: 小型エミッタ。刃は短く、細い。
      blade.geometry = plateZ([[-0.1, -0.03], [0.1, -0.03], [0.07, 0.95], [0, 1.2], [-0.07, 0.95]], 0.04, 0.008);
      A(g, cylZ(0.09, 0.09, 0.2, 10), P.bare, 0, 0, 0.66);
    }

    const mz = new THREE.Object3D();
    mz.position.set(0, 0.02, ST.blade === 'great' ? 1.2 : ST.blade === 'short' ? 0.86 : 0.98);
    g.add(mz);
    return { group: g, muzzle: mz, blade };
  }

  /* ============================== 脚（逆関節） ============================== */
  /**
   * AC の逆関節脚：
   *   股 → 太腿は「後ろへ張り出す尻装甲」を持ちつつ下端を前へ振り、
   *   膝は機体前方へ大きく突き出し、脛はそこから後ろへ強く傾いて下り、
   *   足首の下で爪が横に開く。純黒のシルエットだけで逆関節と分かること。
   * 輪郭ポリゴンは全て「長い直線 + 硬い角」だけで構成する（曲線＝面取り、円弧は使わない）。
   */
  function buildLeg(leg, s) {
    const th = D.thigh;
    const sn = D.shin;
    // ボスは脚のクラス自体を変える：プレイヤーより一回り太い重脚（脚厚のみ増加、輪郭形状は同じ）
    const lb = boss ? 1.2 : 1.0;

    /* ---------- 股関節 ---------- */
    A(leg, sph(0.32, 12), P.frame, 0, 0, 0);
    A(leg, cyl(0.28, 0.28, 0.5, 12), P.frame, 0, 0, 0, 0, 0, Math.PI / 2);
    A(leg, cyl(0.2, 0.24, 0.11, 10), P.bare, s * 0.3, 0, 0, 0, 0, Math.PI / 2);
    A(leg, box(0.62, 0.5, 0.66, 0.035), P.frame, 0, -0.24, -0.04);

    /* ---------- 太腿：内部フレーム ---------- */
    A(leg, taperBox(0.56, 0.72, th * 0.9, 0.66, 0.04), P.frame, 0, -th * 0.5, -0.04);
    A(leg, cyl(0.19, 0.19, th * 0.84, 10), P.bare, 0, -th * 0.5, -0.22);
    for (let i = 0; i < 5; i++) A(leg, box(0.7, 0.055, 0.68, 0.012), P.bare, 0, -0.42 - i * 0.6, -0.04);

    /* ---------- 太腿：外側プロファイル（後ろのハンチが張り出す楔） ---------- */
    const thighSide = [
      [0.42, 1.5],
      [0.86, -0.3],
      [0.24, -1.66],
      [-0.4, -1.6],
      [-0.78, -0.3],
      [-1.12, 0.9],
      [-0.5, 1.52],
    ];
    armorPlate(leg, 'x', thighSide, 0.3 * lb, M(P.main), s * 0.46, -th * 0.5, 0, { sign: s, bev: 0.055 });
    A(leg, plateX([[0.3, 1.14], [0.62, -0.3], [0.12, -1.34], [-0.34, -1.3], [-0.8, 0.66], [-0.36, 1.18]], 0.14, 0.028),
      P.trim, s * 0.62, -th * 0.5, 0);
    seam(leg, 'z', 0.05, 1.7, P.frame, s * 0.585, -th * 0.5 + 0.1, -0.06, [0, Math.PI / 2, 0]);
    // 内側は暗いまま（脚の間に黒い谷を作る）
    A(leg, plateX(sc(thighSide, 0.86, 0.9), 0.18, 0.035), P.dark, s * -0.4, -th * 0.5, 0);

    /* ---------- 太腿：前面装甲（下へ真っ直ぐ広がる） ---------- */
    const thighFront = [
      [-0.24, 1.46],
      [0.24, 1.46],
      [0.6, -0.3], // 長い直線で一気に広がる
      [0.46, -1.6],
      [-0.46, -1.6],
      [-0.6, -0.3],
    ];
    /* ---------- 脚の変種（太腿まわり） ---------- */
    if (ST.legs === 'hvy') {
      // GARRISON: 太腿の外側に垂れる装甲スカートと、股間を塞ぐ前垂れ。
      // 逆関節の Z 字は保ったまま、面積で「重脚」を語る。
      const skirt = [[0.5, 0.4], [0.78, -0.5], [0.5, -1.5], [-0.34, -1.44], [-0.62, -0.4], [-0.42, 0.42]];
      A(leg, plateX(skirt, 0.2, 0.045), P.main, s * 0.74, -th * 0.52 - 0.5, 0);
      A(leg, plateX(sc(skirt, 0.6, 0.62), 0.1, 0.026), P.dark, s * 0.84, -th * 0.52 - 0.5, 0);
      A(leg, box(0.5, 0.9, 0.24, 0.035), P.main, s * 0.16, -0.66, 0.5);
      boltRow(leg, [s * 0.86, -th * 0.5 + 0.3, 0.24], [s * 0.86, -th * 0.5 - 1.2, 0.18], 5, 0.03, 0.048, P.bare, 'x');
    } else if (ST.legs === 'lgt') {
      // SPRINTER: 装甲を落として、露出した油圧シリンダと細い骨組みを見せる。
      A(leg, cylZ(0.07, 0.07, 1.5, 8), P.bare, s * 0.5, -th * 0.55, -0.34);
      A(leg, cable([[s * 0.32, -0.3, -0.34], [s * 0.5, -th * 0.6, -0.4], [s * 0.36, -th * 0.95, -0.24]], 0.038), P.rubber);
      A(leg, box(0.1, 1.2, 0.1, 0.014), P.frame, s * 0.6, -th * 0.55, 0.18);
    }

    armorPlate(leg, 'z', thighFront, 0.4 * lb, M(P.main), 0, -th * 0.5, 0.3 * lb, { bev: 0.06 });
    A(leg, plateZ([[-0.2, 1.0], [0.2, 1.0], [0.36, -0.2], [0.26, -1.18], [-0.26, -1.18], [-0.36, -0.2]], 0.18, 0.028),
      P.trim, 0, -th * 0.5, 0.52);
    panelGrid(leg, 0, -th * 0.5, 0.62, 0.56, 2.1, 2, 4);
    seam(leg, 'y', 2.6, 0.045, P.frame, 0.3, -th * 0.5, 0.5, [0, 0, 0.05]);
    seam(leg, 'y', 2.6, 0.045, P.frame, -0.3, -th * 0.5, 0.5, [0, 0, -0.05]);
    boltRow(leg, [0.3, -0.6, 0.56], [0.3, -2.5, 0.5], 5, 0.025, 0.04);
    boltRow(leg, [-0.3, -0.6, 0.56], [-0.3, -2.5, 0.5], 5, 0.025, 0.04);
    placard(leg, s * 0.17, -th * 0.26, 0.62, 0.2, 0.13);

    /* ---------- 太腿：尻装甲（後方へ跳ね上がる。逆関節の要） ---------- */
    const haunch = [
      [0.24, 0.72],
      [-0.24, 0.9],
      [-1.28, 0.46],
      [-1.2, -0.54],
      [-0.2, -0.7],
      [0.28, -0.2],
    ];
    A(leg, plateX(haunch, 0.86, 0.06), P.main, 0, -th * 0.26, -0.16);
    A(leg, plateX(sc(haunch, 0.8, 0.78), 0.98, 0.04), P.dark, 0, -th * 0.26, -0.16);
    A(leg, plateX([[-0.16, 0.5], [-0.86, 0.18], [-0.8, -0.36], [-0.14, -0.4]], 0.62, 0.03), P.sec, 0, -th * 0.26, -0.16);
    deepVent(leg, 0, -th * 0.26, -0.92, 0.5, 0.44, 4, [0, Math.PI, 0]);
    ribs(leg, s * 0.36, -th * 0.62, -0.5, 0.3, 0.9, 5, [0, s * 1.5, 0]);
    hoseRun(leg, [[s * 0.16, -0.3, -0.44], [s * 0.3, -1.4, -0.62], [s * 0.16, -2.66, -0.4]], 0.05, 2);
    hoseRun(leg, [[s * 0.02, -0.34, -0.5], [s * 0.16, -1.4, -0.68], [s * 0.02, -2.66, -0.46]], 0.036, 2);
    A(leg, plateZ([[-0.3, 0.6], [0.3, 0.6], [0.26, -1.5], [-0.26, -1.5]], 0.22, 0.03), P.dark, 0, -th * 0.56, -0.52);
    greeblePanel(leg, s * 0.6, -th * 0.55, -0.1, 1.9, 0.7, 0.05, 6, 83 + s, [0, (s * Math.PI) / 2, 0]);

    /* ---------- 膝：前方へ大きく突き出すカウル（太腿側に付く） ---------- */
    const kc = G(leg, 0, -th + 0.1, 0.06);
    const kneeCowl = [
      [-0.46, 0.56],
      [0.3, 0.64],
      [1.28, 0.04],
      [0.6, -0.7],
      [-0.4, -0.6],
    ];
    armorPlate(kc, 'x', kneeCowl, 0.9, M(P.main), 0, 0, 0, { bev: 0.06, grow: 1.05 });
    A(kc, plateX([[-0.3, 0.4], [0.2, 0.46], [0.72, 0.04], [0.4, -0.46], [-0.26, -0.42]], 1.0, 0.035), P.trim, 0, 0, 0);
    A(kc, plateX([[-0.14, 0.3], [0.5, 0.02], [0.24, -0.34], [-0.12, -0.3]], 1.06, 0.028), P.dark, 0, 0, 0);
    for (const t of [-1, 1]) {
      A(kc, plateX([[-0.4, 0.46], [0.24, 0.5], [0.82, 0.04], [0.46, -0.54], [-0.34, -0.5]], 0.13, 0.03), P.sec, t * 0.5, 0, 0);
      strip(kc, 0.05, 0.3, 0.5, P.dark, t * 0.56, 0.12, 0.34);
      bolts(kc, [[t * 0.55, 0.3, 0.1], [t * 0.55, -0.34, 0.1], [t * 0.55, 0.0, 0.6]], 0.026, 0.04, P.bare, 'x');
    }
    deepVent(kc, 0, 0.28, 0.66, 0.44, 0.24, 3, [0.5, 0, 0], false, 0.12);
    placard(kc, 0, -0.36, 0.52, 0.22, 0.14, [-0.5, 0, 0]);
    // 膝カウルは最も接触・擦過しやすい先端部：塗装剥げの擦り傷を数本入れる
    scuff(kc, s * 0.22, 0.1, 0.64, 0.34, 0.05, [-0.5, 0, s * 0.3]);
    scuff(kc, s * -0.14, -0.18, 0.6, 0.24, 0.045, [-0.5, 0, s * -0.2]);
    A(kc, cyl(0.3, 0.3, 0.96, 14), P.frame, 0, -0.16, -0.34, 0, 0, Math.PI / 2);
    if (boss) A(kc, plateX([[0, 0], [0.7, 0.16], [0.44, 0.5], [-0.1, 0.32]], 0.18, 0.022), P.trim, 0, 0.4, 0.2);

    /* ---------- 膝関節 ---------- */
    const knee = G(leg, 0, -th, 0, 'knee');
    A(knee, cyl(0.3, 0.3, 0.56, 14), P.frame, 0, 0, 0, 0, 0, Math.PI / 2);
    A(knee, cyl(0.21, 0.25, 0.11, 12), P.bare, s * 0.31, 0, 0, 0, 0, Math.PI / 2);
    A(knee, cyl(0.21, 0.25, 0.11, 12), P.bare, s * -0.31, 0, 0, 0, 0, Math.PI / 2);
    ribs(knee, 0, -0.02, -0.34, 0.42, 0.44, 3, [0, Math.PI, 0]);

    /* ---------- 脛：内部フレーム ---------- */
    A(knee, taperBox(0.76, 0.48, sn * 0.9, 0.66, 0.04), P.frame, 0, -sn * 0.48, -0.04);
    A(knee, cyl(0.17, 0.17, sn * 0.74, 10), P.bare, 0, -sn * 0.5, -0.24);
    for (let i = 0; i < 5; i++) A(knee, box(0.66 - i * 0.05, 0.055, 0.64, 0.012), P.bare, 0, -0.5 - i * 0.62, -0.04);

    /* ---------- 脛：前面装甲（膝下が最大幅、足首へ一直線にすぼまる） ---------- */
    // 膝直下が極端に広く、足首で極端に細い（AC 逆関節の砂時計シルエット）
    const shinFront = [
      [-0.6, 1.34],
      [0.6, 1.34],
      [0.78, 0.86],
      [0.72, 0.24], // 段差（硬い肩）
      [0.24, -1.5], // ここまで一直線
      [-0.24, -1.5],
      [-0.72, 0.24],
      [-0.78, 0.86],
    ];
    armorPlate(knee, 'z', shinFront, 0.52 * lb, M(P.main), 0, -sn * 0.44, 0.3 * lb, { bev: 0.065 });
    armorPlate(knee, 'z', [[-0.44, 0.98], [0.44, 0.98], [0.5, 0.16], [0.18, -1.06], [-0.18, -1.06], [-0.5, 0.16]], 0.24,
      M(P.trim), 0, -sn * 0.42, 0.56, { bev: 0.03, grow: 1.05 });
    panelGrid(knee, 0, -sn * 0.44, 0.68, 0.8, 2.2, 2, 5);
    strip(knee, 0.5, 0.07, 0.14, P.accent, 0, -sn * 0.1, 0.66);
    seam(knee, 'y', 2.6, 0.05, P.frame, 0.44, -sn * 0.46, 0.58, [0, 0, 0.1]);
    seam(knee, 'y', 2.6, 0.05, P.frame, -0.44, -sn * 0.46, 0.58, [0, 0, -0.1]);
    boltRow(knee, [0.44, -0.5, 0.6], [0.28, -2.6, 0.48], 6, 0.026, 0.042);
    boltRow(knee, [-0.44, -0.5, 0.6], [-0.28, -2.6, 0.48], 6, 0.026, 0.042);
    deepVent(knee, 0, -sn * 0.76, 0.52, 0.44, 0.42, 4);
    deepVent(knee, 0, -sn * 0.28, 0.66, 0.34, 0.2, 2);
    placard(knee, s * 0.24, -sn * 0.62, 0.66, 0.22, 0.14);
    greeblePanel(knee, 0, -sn * 0.5, 0.66, 0.7, 2.0, 0.05, 7, 101 + s);

    /* ---------- 脛：外側装甲（前縁が長い直線でレイクする） ---------- */
    const shinSide = [
      [0.56, 1.32],
      [0.78, 0.34],
      [0.24, -1.5],
      [-0.24, -1.54],
      [-0.72, 0.14],
      [-0.42, 1.34],
    ];
    armorPlate(knee, 'x', shinSide, 0.28 * lb, M(P.main), s * 0.5, -sn * 0.44, 0.02, { sign: s, bev: 0.055 });
    A(knee, plateX([[0.44, 0.98], [0.6, 0.2], [0.14, -1.12], [-0.2, -1.16], [-0.54, 0.1], [-0.3, 1.0]], 0.13, 0.028),
      P.trim, s * 0.65, -sn * 0.44, 0.02);
    seam(knee, 'z', 0.05, 1.9, P.frame, s * 0.655, -sn * 0.44, -0.04, [0, Math.PI / 2, 0]);
    A(knee, plateX(sc(shinSide, 0.86, 0.9), 0.2, 0.035), P.dark, s * -0.46, -sn * 0.44, 0.02);
    greeblePanel(knee, s * 0.66, -sn * 0.5, 0.02, 2.0, 0.8, 0.05, 6, 131 + s, [0, (s * Math.PI) / 2, 0]);
    bolts(knee, [[s * 0.67, -0.4, 0.5], [s * 0.67, -1.6, 0.3], [s * 0.6, -2.7, 0.0]], 0.028, 0.045, P.bare, 'x');

    /* ---------- 脛：ふくらはぎブロック + 大型スラスター ---------- */
    const calf = [
      [-0.3, 1.24],
      [0.28, 1.28],
      [0.26, -1.3],
      [-0.24, -1.34],
      [-0.66, 0.26],
    ];
    A(knee, plateX(calf, 0.84, 0.05), P.dark, 0, -sn * 0.44, -0.52);
    A(knee, plateX([[-0.2, 1.0], [0.2, 1.04], [0.18, -1.02], [-0.16, -1.06], [-0.46, 0.2]], 0.96, 0.035), P.frame, 0, -sn * 0.44, -0.52);
    const calfPod = G(knee, 0, -sn * 0.2, -0.9);
    calfPod.rotation.x = -0.14;
    A(calfPod, taperBox(0.6, 0.46, 0.76, 0.5, 0.04), P.sec, 0, 0, 0);
    A(calfPod, box(0.5, 0.14, 0.4, 0.02), P.dark, 0, 0.36, 0.02);
    for (const t of [-1, 1]) {
      A(calfPod, nozzle(0.1, 0.17, 0.24, 14), P.scorch, t * 0.16, -0.1, -0.28);
      addLight(An(calfPod, cylZ(0.125, 0.125, 0.02, 14), E(P.glow, 3.0), t * 0.16, -0.1, -0.35), P.glow, 3.0, 100, 0, 'side');
      addThruster(calfPod, t * 0.16, -0.1, -0.42, 0.17, 'side');
    }
    deepVent(knee, 0, -sn * 0.62, -0.78, 0.46, 0.5, 4, [0, Math.PI, 0]);
    ribs(knee, 0, -sn * 0.88, -0.62, 0.4, 0.44, 3, [0, Math.PI, 0]);
    hoseRun(knee, [[s * 0.2, -0.3, -0.58], [s * 0.34, -1.6, -0.72], [s * 0.18, -2.9, -0.44]], 0.05, 2);
    hoseRun(knee, [[s * 0.04, -0.34, -0.62], [s * 0.18, -1.6, -0.78], [s * 0.03, -2.9, -0.5]], 0.036, 2);

    /* ---------- 油圧ピストン（太腿後方 → 脛上部） ---------- */
    for (let i = 0; i < 2; i++) {
      const off = i === 0 ? 0.22 : -0.22;
      const baseNode = G(leg, s * (0.3 + i * 0.06), -th * 0.66, -0.52 + off * 0.2);
      An(baseNode, cylZ(0.07, 0.07, 0.6, 8), P.frame, 0, 0, 0.3);
      const rod = An(baseNode, cylZ(0.036, 0.036, 1.0, 8), P.bare, 0, 0, 0.5);
      const target = G(knee, s * (0.3 + i * 0.06), -sn * 0.26 - off * 0.5, -0.46);
      anim.pistons.push({ base: baseNode, rod, target });
    }

    /* ---------- 足首 ---------- */
    const ankle = G(knee, 0, -sn, 0, 'ankle');
    A(ankle, cyl(0.24, 0.24, 0.44, 12), P.frame, 0, 0.04, 0, 0, 0, Math.PI / 2);
    A(ankle, cyl(0.16, 0.19, 0.09, 10), P.bare, s * 0.25, 0.04, 0, 0, 0, Math.PI / 2);
    A(ankle, taperBox(0.54, 0.44, 0.34, 0.5, 0.03), P.frame, 0, -0.14, -0.02);
    ribs(ankle, 0, -0.1, -0.3, 0.34, 0.3, 3, [0, Math.PI, 0]);

    /* ---------- ブーツ：低く長い楔。爪が横に開く ---------- */
    const bootSide = [
      [-0.74, -0.32],
      [-0.28, -0.72],
      [0.6, -0.74],
      [0.98, -0.36],
      [0.4, 0.26],
      [-0.54, 0.18],
    ];
    armorPlate(ankle, 'x', bootSide, 0.9, M(P.main), 0, 0, 0.06, { bev: 0.055, grow: 1.05 });
    A(ankle, plateX([[-0.56, -0.28], [-0.2, -0.6], [0.46, -0.62], [0.76, -0.3], [0.28, 0.12], [-0.42, 0.06]], 1.04, 0.04),
      P.trim, 0, 0, 0.06);
    A(ankle, plateX(sc(bootSide, 0.88, 0.9, 0, -0.02), 1.1, 0.035), P.dark, 0, 0, 0.06);
    // 甲の稜線（中央に高い峰）
    A(ankle, plateX([[-0.46, 0.06], [0.34, 0.12], [0.64, -0.2], [0.4, -0.4], [-0.4, -0.34]], 0.34, 0.035), P.sec, 0, 0.22, 0.06);
    seam(ankle, 'z', 0.05, 1.5, P.frame, 0, -0.46, 0.06, [0, Math.PI / 2, 0]);
    deepVent(ankle, 0, -0.16, 0.9, 0.36, 0.22, 3, [0.2, 0, 0], false, 0.1);
    // 左右のフレア装甲
    for (const t of [-1, 1]) {
      A(ankle, plateX([[-0.62, -0.3], [-0.22, -0.66], [0.42, -0.68], [0.7, -0.34], [0.26, 0.14], [-0.46, 0.08]], 0.16, 0.04),
        P.main, t * 0.55, 0, 0.06);
      A(ankle, plateX([[-0.48, -0.28], [0.3, -0.58], [0.54, -0.34], [0.18, 0.02], [-0.4, -0.02]], 0.1, 0.026), P.sec, t * 0.65, 0, 0.06);
      strip(ankle, 0.05, 0.36, 0.46, P.dark, t * 0.64, -0.26, 0.24);
      boltRow(ankle, [t * 0.64, -0.54, 0.44], [t * 0.64, -0.16, -0.4], 4, 0.024, 0.038, P.bare, 'x');
      greeblePanel(ankle, t * 0.66, -0.24, 0.06, 1.5, 0.5, 0.04, 4, 311 + t, [0, (t * Math.PI) / 2, 0]);
    }
    /* 前方の爪 3 本（横に開く） */
    for (let i = -1; i <= 1; i++) {
      const toe = [[-0.23, -0.44], [0.23, -0.44], [0.17, 0.4], [0, 0.62], [-0.17, 0.4]];
      const tg = G(ankle, i * 0.42, -0.58, 1.06);
      tg.rotation.set(0.06, i * -0.34, i * 0.08);
      A(tg, plateY(toe, 0.34, 0.05), P.main, 0, 0.02, 0);
      A(tg, plateY(sc(toe, 0.62, 0.72), 0.16, 0.022), P.sec, 0, 0.18, 0.03);
      A(tg, plateY(sc(toe, 0.8, 0.86), 0.11, 0.018), P.rubber, 0, -0.16, 0);
      A(tg, box(0.09, 0.14, 0.3, 0.012), P.frame, 0, 0.06, -0.28);
      A(tg, cylZ(0.026, 0.026, 0.08, 6), P.bare, 0, 0.12, 0.28);
    }
    /* 後方のかかと爪 2 本 */
    for (const t of [-1, 1]) {
      const hg = G(ankle, t * 0.3, -0.5, -0.88);
      hg.rotation.set(-0.1, t * 0.2, 0);
      A(hg, plateY([[-0.2, -0.5], [0.2, -0.5], [0.15, 0.3], [0, 0.44], [-0.15, 0.3]], 0.3, 0.04), P.main, 0, 0, 0);
      A(hg, plateY([[-0.14, -0.42], [0.14, -0.42], [0.1, 0.24], [-0.1, 0.24]], 0.1, 0.016), P.rubber, 0, -0.14, 0);
      A(hg, box(0.22, 0.1, 0.24, 0.016), P.dark, 0, 0.1, 0.3);
    }
    A(ankle, plateX([[-0.5, -0.5], [0.06, -0.62], [0.1, -0.28], [-0.36, -0.2]], 0.66, 0.04), P.main, 0, 0, -0.86);
    A(ankle, box(0.44, 0.08, 0.3, 0.016), P.rubber, 0, -0.68, -0.9);
    hoseRun(ankle, [[s * 0.18, 0.1, -0.3], [s * 0.28, -0.2, -0.44], [s * 0.16, -0.46, -0.6]], 0.032, 1);

    return { knee, ankle };
  }


  /* ============================== ブースターパック ============================== */
  function buildBooster(bp) {
    const hull = [
      [0.24, -0.98],
      [-0.42, -1.2],
      [-1.28, -0.76],
      [-1.36, 0.54],
      [-0.86, 1.32],
      [0.16, 1.46],
      [0.32, 0.4],
    ];
    A(bp, plateX(hull, 1.86, 0.07), P.main, 0, 0, 0);
    A(bp, plateX(sc(hull, 0.94, 0.86, -0.06), 2.06, 0.05), P.sec, 0, 0, 0);
    A(bp, plateX(sc(hull, 0.78, 0.68), 2.2, 0.04), P.dark, 0, 0, 0);
    for (let i = 0; i < 5; i++) A(bp, box(1.66 - i * 0.07, 0.06, 0.4, 0.012), P.bare, 0, 1.46, -0.16 - i * 0.24, -0.32, 0, 0);
    A(bp, box(1.8, 0.18, 0.46, 0.028), P.dark, 0, 1.38, 0.1);
    for (const s of [-1, 1]) {
      A(bp, plateX([[-1.06, -0.48], [0.02, -0.68], [0.18, 0.58], [-0.66, 0.98], [-1.16, 0.48]], 0.15, 0.035), P.sec, s * 1.02, 0.1, 0);
      ventSlats(bp, s * 1.1, 0.48, -0.58, 0.48, 0.46, 0.1, 5, [0, (s * Math.PI) / 2, 0]);
      bolts(bp, [[s * 1.08, 1.1, -0.28], [s * 1.08, -0.58, -0.28], [s * 1.08, 0.18, 0.18]], 0.032, 0.05, P.bare, 'x');
      A(bp, cylZ(0.062, 0.062, 1.15, 8), P.bare, s * 0.92, -0.72, -0.38);
      A(bp, cable([[s * 0.46, 1.26, 0.28], [s * 0.76, 0.86, -0.18], [s * 0.86, 0.18, -0.48]], 0.055), P.rubber);
      A(bp, box(0.28, 0.28, 0.46, 0.025), P.frame, s * 0.86, -0.86, -0.48);
      greeblePanel(bp, s * 1.06, 0.1, -0.1, 1.9, 1.6, 0.06, 9, 191 + s, [0, (s * Math.PI) / 2, 0]);
    }
    greeblePanel(bp, 0, 1.3, 0.3, 1.4, 0.8, 0.05, 6, 211, [Math.PI / 2, 0, 0]);

    /* ---------- ブースタの変種 ----------
     * 追走カメラは構造上ほぼ常に機体の背面を映すので、ここの差がいちばん目に入る。
     * ノズルを増やすと推進炎の本数も増える（addThruster ぶんだけ VFX が付く）。 */
    if (ST.booster === 'ob') {
      /* LONGRUN: 巡航用の増設ノズル。
       *
       * 【重要】**左右対称に 2 基置いてはいけない。**
       * 一度そう作って撮ったところ、背面に同径の光る円が左右に並び、
       * CP9〜CP12 で繰り返し潰した「顔／2 つのヘッドライト」に完全に回帰した。
       * 主ノズルを左右非対称にした CP10 の対策が、上段の対称ペアで無効化される。
       * → 増設は主機と同じ左側へ縦に積み、右側は光らない角形の排気ルーバーにする。
       * これで背面は「左に縦に並ぶ炎 + 右は暗い板」で、対にならない。 */
      const on = G(bp, -0.62, 1.0, -1.02);
      on.rotation.set(-0.12, 0.03, 0);
      A(on, cyl(0.26, 0.3, 0.78, 12), P.frame, 0, 0, 0, Math.PI / 2, 0, 0);
      A(on, nozzle(0.16, 0.28, 0.54, 14), P.scorch, 0, 0, -0.62);
      A(on, torus(0.29, 0.036, 14), P.dark, 0, 0, -0.88);
      addLight(An(on, cylZ(0.15, 0.15, 0.025, 14), E(P.glow, 2.0), 0, 0, -0.86), P.glow, 2.0, 100, 0, 'main');
      addThruster(on, 0, 0, -0.94, 0.26, 'main');
      A(on, box(0.54, 0.18, 0.5, 0.025), P.sec, 0, 0.32, 0.12);
      sootStreaks(on, 0, 0, -0.9, 0.34, 0.6, 5, 409);
      // 右側は発光させない角形の排熱ルーバー（左の縦列と役割も輪郭も変える）
      A(bp, box(0.62, 0.92, 0.34, 0.03), P.dark, 0.68, 0.96, -1.0);
      ventSlats(bp, 0.68, 0.96, -1.18, 0.5, 0.78, 0.11, 5);
      A(bp, box(1.5, 0.2, 0.6, 0.03), P.dark, 0, 1.34, -0.56);
    } else if (ST.booster === 'qb') {
      // KICKER: 瞬発力用の小型ノズルを side として四隅に散らす。
      // 大きな主機を足すのではなく「小さいのが多数」で QB 特化を語る。
      for (const s of [-1, 1]) {
        for (const y of [0.92, -0.62]) {
          const qn = G(bp, s * 1.0, y, -0.86);
          qn.rotation.set(0, s * 0.22, 0);
          A(qn, cyl(0.16, 0.19, 0.28, 10), P.frame, 0, 0, 0, Math.PI / 2, 0, 0);
          A(qn, nozzle(0.1, 0.17, 0.3, 12), P.scorch, 0, 0, -0.3);
          addLight(An(qn, cylZ(0.09, 0.09, 0.02, 12), E(P.glow, 2.0), 0, 0, -0.44), P.glow, 2.0, 100, 0, 'side');
          addThruster(qn, 0, 0, -0.5, 0.16, 'side');
        }
        A(bp, box(0.22, 1.7, 0.3, 0.022), P.dark, s * 1.02, 0.15, -0.8);
      }
    }
    /* メインノズル ―― 「左＝主機（大径・円形ベル）／右＝補助（小径・角形フレーム）」に
     * 役割そのものを分けた非対称ペア。
     * 背後から見て「対称な丸い光 2 つ＝顔」に誤読された真因は 3 つ重なっていた：
     *  1) 発光ディスクが boost の真偽値駆動でアイドル時もほぼ全開だったこと
     *     （→ update() で state.thrusterMain の連続値駆動に変え、基準強度も大幅に落とした）。
     *  2) ベル内側に明色 metalBare（metalness 1.0 / roughness 0.28）を使っていたため、
     *     背後から見える大きな凹面が空を鏡のように映し込み、発光ディスクよりも
     *     目立つ白い円としてブルームに拾われていたこと（実写クロップで確認・想定外だった）。
     *     → 内側を暗く煤けた SCORCH 金属に変更。
     *  3) 口径・傾き・部分シュラウドだけを変える試作を 2 回試したが、ズームして見比べると
     *     依然「よく似た大きさの丸が 2 つ並ぶ」ゲシュタルトが勝ってしまい不合格だった
     *     （1 回目は内部に放射状の梁を渡し、「×」「＊」の瞳孔に見えて逆に悪化もした）。
     *     → 微差の調整をやめ、右を明確に小さい「角形フレームの補助ノズル」に作り替えて
     *       役割・輪郭・高さのすべてを非対称にした。「対」に見える要素をなくすのが狙い。
     */
    {
      // ---- 左：主機（大径・円形ベル） ----
      const mn = G(bp, -0.6, 0.1, -1.18);
      mn.rotation.set(-0.04, 0.03, 0);
      A(mn, cyl(0.42, 0.48, 0.48, 16), P.frame, 0, 0, 0, Math.PI / 2, 0, 0);
      A(mn, nozzle(0.27, 0.44, 0.6, 20), P.scorch, 0, 0, -0.54);
      A(mn, torus(0.45, 0.048, 18), P.dark, 0, 0, -0.84);
      A(mn, torus(0.53, 0.09, 14), P.scorch, 0, 0, -0.87); // 排気の焼け跡（濃）
      // 発光ディスクはボア半径よりだいぶ小さくし、周囲に暗いスコーチ地を広く残す
      // （＝「縁まで光る円盤」をやめ、奥に小さく灯る種火に見せる）。
      const glowL = An(mn, cylZ(0.24, 0.24, 0.03, 18), E(P.glow, 2.0), 0, 0, -0.82);
      addLight(glowL, P.glow, 2.0, 100, 0, 'main');
      addThruster(mn, 0, 0, -0.9, 0.42, 'main');
      for (let i = 0; i < 4; i++) {
        const a = (i / 4) * TAU + Math.PI / 4;
        const pv = G(mn, Math.cos(a) * 0.48, Math.sin(a) * 0.48, -0.7);
        pv.rotation.z = a - Math.PI / 2;
        An(pv, plateZ([[-0.19, 0], [0.19, 0], [0.13, 0.28], [-0.13, 0.28]], 0.045, 0.01), M(P.sec), 0, 0.13, 0);
        anim.flaps.push({ node: pv, axis: 'x', base: 0, open: -0.55 });
      }
      A(mn, box(0.28, 0.14, 0.36, 0.018), P.dark, 0, 0.52, -0.18);
      // 排気の煤汚れを放射状に飛び散らせる（「ノズル周りの排気煤汚れが無い」への対応）
      sootStreaks(mn, 0, 0, -0.88, 0.5, 0.86, 7, 401);
    }
    {
      // ---- 右：補助ノズル（小径・角形フレーム）。左の主機と対にならないよう
      // サイズ・高さ・輪郭のすべてを変える（角形ハッチに収めた小さな丸ベル）。
      // フレームは内側の丸ベルよりひとまわり大きく張り出させ、四隅がはっきり見えるように
      // する（丸のシルエットに収まってしまうと結局「小さな丸」にしか見えないため）。
      const rk = 0.42;
      const mn = G(bp, 0.8, -0.22, -1.04);
      mn.rotation.set(0.16, -0.12, 0.09);
      A(mn, box(0.92, 0.92, 0.4, 0.05), P.frame, 0, 0, 0.06); // 角形フレーム（丸胴と対にならない）
      bolts(mn, [[0.38, 0.38, 0.28], [-0.38, 0.38, 0.28], [0.38, -0.38, 0.28], [-0.38, -0.38, 0.28]], 0.03, 0.045, P.bare, 'z');
      A(mn, cyl(0.42 * rk, 0.48 * rk, 0.3, 14), P.frame, 0, 0, -0.06, Math.PI / 2, 0, 0);
      A(mn, nozzle(0.27 * rk, 0.44 * rk, 0.6 * rk, 16), P.scorch, 0, 0, -0.34);
      A(mn, torus(0.45 * rk, 0.05, 14), P.dark, 0, 0, -0.6);
      A(mn, torus(0.52 * rk, 0.045, 12), P.scorch, 0, 0, -0.63); // 排気の焼け跡（薄）
      const glowR = An(mn, cylZ(0.13, 0.13, 0.025, 14), E(P.glow, 2.0), 0, 0, -0.58);
      addLight(glowR, P.glow, 2.0, 100, 0, 'main');
      addThruster(mn, 0, 0, -0.66, 0.42 * rk, 'main');
      for (let i = 0; i < 3; i++) {
        const a = (i / 3) * TAU + 0.4;
        const pv = G(mn, Math.cos(a) * 0.48 * rk, Math.sin(a) * 0.48 * rk, -0.5);
        pv.rotation.z = a - Math.PI / 2;
        An(pv, plateZ([[-0.16, 0], [0.16, 0], [0.11, 0.22], [-0.11, 0.22]], 0.036, 0.009), M(P.sec), 0, 0.1, 0);
        anim.flaps.push({ node: pv, axis: 'x', base: 0, open: -0.55 });
      }
      sootStreaks(mn, 0, 0, -0.64, 0.3, 0.5, 5, 407);
    }
    // バーニア×4
    for (const v of [[-0.98, 1.12, -0.52], [0.98, 1.12, -0.52], [-1.02, -0.7, -0.46], [1.02, -0.7, -0.46]]) {
      const vn = G(bp, v[0], v[1], v[2]);
      vn.rotation.set(v[1] > 0 ? -0.26 : 0.26, v[0] > 0 ? 0.24 : -0.24, 0);
      A(vn, taperBox(0.4, 0.32, 0.4, 0.34, 0.028), P.dark, 0, 0, 0);
      A(vn, cyl(0.18, 0.2, 0.15, 12), P.frame, 0, 0, -0.19, Math.PI / 2, 0, 0);
      A(vn, nozzle(0.1, 0.17, 0.22, 14), P.scorch, 0, 0, -0.28);
      addLight(An(vn, cylZ(0.14, 0.14, 0.02, 14), E(P.glow, 3.6), 0, 0, -0.4), P.glow, 3.6, 100, 0, 'vernier');
      addThruster(vn, 0, 0, -0.44, 0.17, 'vernier');
      for (const s2 of [-1, 1]) {
        const pv = G(vn, s2 * 0.2, 0, -0.22);
        An(pv, plateZ([[-0.055, -0.17], [0.055, -0.17], [0.045, 0.17], [-0.045, 0.17]], 0.035, 0.008), M(P.sec), s2 * 0.055, 0, 0);
        anim.flaps.push({ node: pv, axis: 'z', base: 0, open: s2 * 0.7 });
      }
    }
    // --- 後方スタビライザー翼（NEXT らしいシルエットの決め手） ---
    for (const s of [-1, 1]) {
      const wg = G(bp, s * 0.92, 0.98, -0.55);
      // 板は +Z 方向に伸びるので、後方外向き（約 126°）へ振り、さらに上へ跳ね上げる
      wg.rotation.set(0.34, s * 2.2, s * 0.22);
      const wing = boss
        ? [[-0.24, -0.3], [1.9, -0.62], [2.34, -0.18], [1.88, 0.26], [0.12, 0.42]]
        : [[-0.24, -0.28], [1.72, -0.56], [2.1, -0.16], [1.68, 0.24], [0.12, 0.38]];
      armorPlate(wg, 'x', wing, 0.2, M(P.main), 0, 0, 0, { sign: s, bev: 0.045, grow: 1.07 });
      A(wg, plateX([[0.1, -0.36], [1.4, -0.42], [1.66, -0.12], [1.3, 0.1], [0.2, 0.2]], 0.11, 0.025), P.trim, s * 0.13, 0, 0);
      A(wg, plateX([[-0.2, -0.2], [0.62, -0.38], [0.7, 0.2], [0.0, 0.32]], 0.3, 0.03), P.dark, 0, 0, 0);
      seam(wg, 'z', 0.045, 1.6, P.frame, s * 0.13, -0.08, 0.7, [0, Math.PI / 2, 0]);
      greeblePanel(wg, s * 0.13, -0.02, 0.7, 1.5, 0.34, 0.05, 6, 251 + s, [0, (s * Math.PI) / 2, 0]);
      bolts(wg, [[s * 0.12, 0.08, 0.2], [s * 0.12, -0.18, 1.2]], 0.026, 0.045, P.bare, 'x');
      // 翼端のサイドスラスター
      const wt = G(wg, 0, -0.14, 1.92);
      A(wt, taperBox(0.26, 0.2, 0.3, 0.3, 0.025), P.dark, 0, 0, 0);
      A(wt, nozzle(0.07, 0.12, 0.18, 12), P.scorch, 0, 0, -0.2);
      addLight(An(wt, cylZ(0.09, 0.09, 0.02, 12), E(P.glow, 3.0), 0, 0, -0.25), P.glow, 3.0, 100, 0, 'side');
      addThruster(wt, 0, 0, -0.3, 0.12, 'side');
      // ヒンジ部
      A(bp, cyl(0.16, 0.16, 0.3, 10), P.frame, s * 0.98, 0.66, -0.5, 0, 0, Math.PI / 2);
    }

    A(bp, box(0.64, 0.84, 0.36, 0.035), P.dark, 0, 0.52, -1.12);
    addLight(An(bp, box(0.26, 0.32, 0.05, 0.012), E(P.glow, 2.6), 0, 0.52, -1.32), P.glow, 2.6, 3.0, 0.2);
    A(bp, torus(0.24, 0.036, 14), P.bare, 0, 0.52, -1.3);
    A(bp, box(0.46, 0.46, 0.56, 0.035), P.frame, 0, 0.38, 0.42);
    for (const s of [-1, 1]) A(bp, cylZ(0.08, 0.08, 0.66, 8), P.bare, s * 0.4, 0.18, 0.38);

    if (boss) {
      for (const s of [-1, 1])
        A(bp, plateX([[0, 0], [0.48, 0.1], [0.86, 1.26], [0.18, 1.06], [-0.18, 0.28]], 0.13, 0.025), P.trim, s * 1.16, 0.38, -0.38, 0, 0, s * 0.3);
      // 背中に大きく突き出す単一の背びれ（500m でもシルエットだけでボスと分かる決め手）。
      // 左右非対称に片側へ寄せて置き、プレイヤー機との「同じ機体の色違い」感を断つ。
      const spine = G(bp, -0.3, 1.1, -0.3);
      spine.rotation.set(-0.22, 0, 0.05);
      const finPts = [[-0.3, 0], [0.34, -0.1], [0.5, 1.2], [0.36, 2.6], [0.06, 3.0], [-0.22, 2.5], [-0.3, 0.9]];
      A(spine, plateX(finPts, 0.22, 0.05), P.trim, 0, 0, 0);
      A(spine, plateX(sc(finPts, 0.66, 0.86, 0, 0.2), 0.13, 0.03), P.dark, -0.05, 0, 0);
      A(spine, box(0.3, 0.5, 0.5, 0.04), P.frame, 0, 0.2, 0);
      boltRow(spine, [-0.06, 0.6, 0.05], [-0.06, 2.6, 0.02], 5, 0.03, 0.045, P.bare, 'x');
      addLight(An(spine, box(0.08, 0.5, 0.03, 0.01), E(P.glow, 2.4), 0.16, 1.6, 0.03), P.glow, 2.4, 2.2, 0.1);
    }
  }

  /* ============================== 組み立て ============================== */
  buildPelvis(hipRoot);
  buildCore(core);

  // 頭は「小さく、肩の間に埋める」。NEXT は顔ではなくセンサークラスタで判別する。
  const head = G(core, 0, 2.42, -0.08, 'head');
  head.scale.setScalar((boss ? 0.8 : 0.84) * SH.head);
  buildHead(head);

  // 肩ユニットは腕より高く内側に載せ、腕のパルドロンが外側の体積を独占できるようにする
  const shoulderL = G(core, -1.32, D.shoulderY + 0.72, -0.14, 'shoulderL');
  const shoulderR = G(core, 1.32, D.shoulderY + 0.72, -0.14, 'shoulderR');
  shoulderL.rotation.z = 0.14;
  shoulderR.rotation.z = -0.14;
  const shL = buildShoulder(shoulderL, -1);
  const shR = buildShoulder(shoulderR, 1);
  anim.hatchL = shL.hinge;
  anim.hatchR = shR.hinge;

  const armL = G(core, -D.shoulderX, D.shoulderY, 0, 'armL');
  const armR = G(core, D.shoulderX, D.shoulderY, 0, 'armR');
  // ライフル側は「重量を支えている」姿勢：肩を前に出し、肘を折って銃を胸の高さで抱える
  armR.rotation.set(-0.34, -0.1, -0.05);
  armL.rotation.set(-0.1, 0.08, 0.04);
  const aL = buildArm(armL, -1);
  const aR = buildArm(armR, 1);
  aR.elbow.rotation.set(0.5, 0.12, 0.06);
  aL.elbow.rotation.set(0.22, -0.08, -0.03);
  const rifle = buildRifle(aR.wrist);
  const bladeUnit = buildBlade(aL.wrist);

  // アセンブルによる部位の大きさ。いずれも bakeRoot なので、ベイク後も
  // マージ済みメッシュごとスケールが効く（bakeStatic は各 root から identity で歩く）。
  // 一様スケールしか使わないので、回転する子（肘・膝）がせん断することは無い。
  armL.scale.setScalar(SH.arm);
  armR.scale.setScalar(SH.arm);
  rifle.group.scale.setScalar(SH.rifle);
  bladeUnit.group.scale.setScalar(SH.blade);
  shoulderL.scale.setScalar(SH.shoulder);
  shoulderR.scale.setScalar(SH.shoulder);

  const legL = G(hipRoot, -D.hipX, -0.3, 0, 'legL');
  const legR = G(hipRoot, D.hipX, -0.3, 0, 'legR');
  const lL = buildLeg(legL, -1);
  const lR = buildLeg(legR, 1);

  const boosterPack = G(core, 0, 1.55, -1.22, 'boosterPack');
  buildBooster(boosterPack);
  boosterPack.scale.setScalar(SH.booster);

  if (boss) root.scale.setScalar(13.0 / 11.5);

  /* ============================== ポーズ ============================== */
  const legs = [
    { g: legL, knee: lL.knee, ankle: lL.ankle, s: -1, phase: 0 },
    { g: legR, knee: lR.knee, ankle: lR.ankle, s: 1, phase: Math.PI },
  ];
  const L1 = D.thigh;
  const L2 = D.shin;
  const HIP_OFF = -0.3;

  const pose = {
    air: 0,
    walk: 0,
    hipPitch: [REST_HIP, REST_HIP],
    knee: [REST_KNEE, REST_KNEE],
    ankle: [-(REST_HIP + REST_KNEE), -(REST_HIP + REST_KNEE)],
    lastT: 0,
  };
  const legHeight = (h, k) => L1 * Math.cos(h) + L2 * Math.cos(h + k);
  const ankleZof = (h, k) => -L1 * Math.sin(h) - L2 * Math.sin(h + k);

  function setLegPose(t, airborne, moveVec) {
    const dt = clamp(t - pose.lastT, 0, 0.1) || 0.016;
    pose.lastT = t;

    const mx = moveVec ? moveVec.x || 0 : 0;
    const mz = moveVec ? moveVec.z || 0 : 0;
    const sp = Math.hypot(mx, mz);
    pose.walk = damp(pose.walk, clamp(sp / 9, 0, 1), 6, dt);
    pose.air = damp(pose.air, airborne ? 1 : 0, 7, dt);

    const w = pose.walk;
    const cadence = 3.0 + w * 3.2;
    const dirSign = mz < -0.05 ? -1 : 1;
    const strafe = sp > 0.01 ? clamp(mx / Math.max(sp, 0.001), -1, 1) : 0;

    for (let i = 0; i < 2; i++) {
      const lg = legs[i];
      const p = t * cadence + lg.phase;
      const sn = Math.sin(p) * dirSign;
      const cs = Math.cos(p);
      const swing = clamp(Math.sin(p + 0.9), 0, 1);

      const idleShift = Math.sin(t * 0.72 + (i ? 1.9 : 0)) * 0.03;
      const idleBreath = Math.sin(t * 1.3) * 0.01;
      // 逆関節：股は常に前振り（膝が前に出る）、膝は常に大きく折れる
      let hip = REST_HIP + idleShift + idleBreath + w * -0.34 * sn;
      let kn = REST_KNEE - idleShift * 0.6 + w * (0.5 * swing + 0.1 * clamp(-cs, 0, 1));
      let ak = -(hip + kn) + w * (0.24 * clamp(cs, 0, 1) - 0.12 * swing);
      let spl = 0.03 * lg.s + strafe * 0.12 * w;
      let yw = -strafe * 0.2 * w;

      const a = pose.air;
      hip = lerp(hip, -0.86 - 0.1 * Math.sin(t * 1.4 + i), a);
      kn = lerp(kn, 1.42 + 0.08 * Math.sin(t * 1.4 + i + 1), a);
      ak = lerp(ak, -0.5, a);
      spl = lerp(spl, lg.s * 0.21, a);
      yw = lerp(yw, lg.s * -0.11, a);

      pose.hipPitch[i] = hip;
      pose.knee[i] = kn;
      pose.ankle[i] = ak;
      lg.g.rotation.set(hip, yw, spl);
      lg.knee.rotation.x = kn;
      lg.ankle.rotation.x = ak;
    }

    const h0 = legHeight(pose.hipPitch[0], pose.knee[0]);
    const h1 = legHeight(pose.hipPitch[1], pose.knee[1]);
    const grounded = D.ankleY + Math.max(h0, h1) - HIP_OFF;
    hipRoot.position.y = lerp(grounded + HIP_OFF, HIP_Y, pose.air);

    const supportZ = h0 > h1 ? ankleZof(pose.hipPitch[0], pose.knee[0]) : ankleZof(pose.hipPitch[1], pose.knee[1]);
    hipRoot.position.z = lerp(-supportZ * 0.5, 0, pose.air);

    hipRoot.rotation.z = damp(hipRoot.rotation.z, (h0 - h1) * 0.16 + Math.sin(t * 0.72) * 0.012 * (1 - w), 10, dt);
    hipRoot.rotation.x = damp(hipRoot.rotation.x, w * 0.06 * dirSign + pose.air * -0.16, 8, dt);
  }
  setLegPose(0, false, null);

  /* ============================== 更新 ============================== */
  const st8 = { t: 0, boost: 0, missiles: 0, blade: 0, thrMain: 0.06, thrSide: 0.05, thrVern: 0.02 };
  const _v1 = new THREE.Vector3();
  const _v2 = new THREE.Vector3();
  const eyeSet = new Set();

  function update(dt, st) {
    const d = clamp(dt || 0, 0, 0.1);
    st8.t += d;
    const t = st8.t;
    st = st || {};
    const num = (v) => clamp(typeof v === 'number' ? v : v ? 1 : 0, 0, 1);
    st8.boost = damp(st8.boost, num(st.boost), 9, d);
    st8.missiles = damp(st8.missiles, num(st.missilesOpen), 7, d);
    st8.blade = damp(st8.blade, num(st.bladeOut), 14, d);

    // 連続値の推進出力（thrusterMain/Side/Vernier）。damp な boost フラグではなく
    // これを直接ノズル内部の発光に使う。実測レンジ：接地アイドル 0.06 / 空中アイドル 0.22 /
    // ブースト 0.62 / オーバーブースト 1.0 前後。undefined のときは直前値を保持する。
    const numT = (v, fallback) => (typeof v === 'number' && isFinite(v) ? v : fallback);
    st8.thrMain = damp(st8.thrMain, clamp(numT(st.thrusterMain, st8.thrMain), 0, 1.5), 20, d);
    st8.thrSide = damp(st8.thrSide, clamp(numT(st.thrusterSide, st8.thrSide), 0, 1.5), 20, d);
    st8.thrVern = damp(st8.thrVern, clamp(numT(st.thrusterVernier, st8.thrVern), 0, 1.5), 20, d);

    for (const l of lights) {
      let k;
      if (eyeSet.has(l.node)) k = 1 + 0.32 * Math.sin(t * 2.6) + 0.15 * Math.sin(t * 7.3) + st8.boost * 0.35;
      else if (l.thrKind) {
        // ノズル内部のエンバー：アイドルは仄暗く、ブースト〜オーバーブーストではっきり焼ける。
        // 「顔」誤読の真因だった boost 真偽値駆動をやめ、実際の推力連続値で駆動する。
        const v = l.thrKind === 'main' ? st8.thrMain : l.thrKind === 'side' ? st8.thrSide : st8.thrVern;
        k = 0.08 + 0.55 * v + 0.02 * Math.sin(t * 9.0 + l.phase * 6.0);
      } else if (l.period > 50) k = 0.75 + 0.25 * st8.boost + 0.06 * Math.sin(t * 3.1);
      else {
        const ph = (t / l.period + l.phase) % 1;
        k = 0.4 + 0.6 * Math.pow(Math.max(0, Math.sin(ph * TAU)), 2);
      }
      l.material.color.copy(l.color).multiplyScalar(l.baseIntensity * k);
    }

    for (const f of anim.flaps) {
      const v = f.base + (f.open - f.base) * st8.boost;
      if (f.axis === 'x') f.node.rotation.x = v;
      else f.node.rotation.z = v;
    }
    for (const f of anim.intakeFlaps) f.node.rotation.x = -0.95 * st8.boost;
    if (anim.hatchL) anim.hatchL.rotation.x = -0.82 * st8.missiles;
    if (anim.hatchR) anim.hatchR.rotation.x = -0.82 * st8.missiles;
    if (anim.blade) {
      anim.blade.scale.set(1 + st8.blade * 0.2, 0.1 + 0.9 * st8.blade, 1);
      anim.blade.visible = st8.blade > 0.02;
    }

    const idle = 1 - st8.boost * 0.7;
    core.rotation.z = Math.sin(t * 0.62) * 0.012 * idle;
    core.rotation.x = Math.sin(t * 0.47 + 1.2) * 0.014 * idle + st8.boost * 0.1;
    head.rotation.y = Math.sin(t * 0.33) * 0.05 * idle;
    head.rotation.x = Math.sin(t * 0.51 + 2) * 0.02 * idle;
    boosterPack.rotation.x = -st8.boost * 0.05;

    if (anim.pistons.length) {
      root.updateMatrixWorld(true);
      for (const p of anim.pistons) {
        p.target.getWorldPosition(_v1);
        p.base.getWorldPosition(_v2);
        p.base.lookAt(_v1);
        const dist = _v1.distanceTo(_v2) / (root.scale.x || 1);
        p.rod.position.z = dist * 0.5;
        p.rod.scale.z = clamp(dist / 1.0, 0.3, 1.6);
      }
    }
  }
  for (const e of anim.eye) eyeSet.add(e);

  /* ============================== 仕上げ ============================== */
  const rawPrims = primCount;
  const bakeRoots = new Set([
    root, hipRoot, core, head, shoulderL, shoulderR, armL, armR, legL, legR, boosterPack,
    aL.elbow, aR.elbow, aL.wrist, aR.wrist, lL.knee, lR.knee, lL.ankle, lR.ankle,
    rifle.group, bladeUnit.group, shL.hinge, shR.hinge,
  ]);
  root.traverse((o) => {
    if (o.userData.keep) bakeRoots.add(o);
  });
  const batches = bakeStatic(bakeRoots);
  let meshes = 0;
  let tris = 0;
  root.traverse((o) => {
    if (!o.isMesh) return;
    meshes++;
    const pos = o.geometry.getAttribute('position');
    if (pos) tris += (o.geometry.index ? o.geometry.index.count : pos.count) / 3;
    if (!o.userData.noMerge) o.castShadow = true;
  });
  update(0, {});

  return {
    root,
    parts: {
      core, head, shoulderL, shoulderR, armL, armR, hipRoot, legL, legR, boosterPack,
      elbowL: aL.elbow, elbowR: aR.elbow, wristL: aL.wrist, wristR: aR.wrist,
      kneeL: lL.knee, kneeR: lR.knee, ankleL: lL.ankle, ankleR: lR.ankle,
      rifle: rifle.group, bladeUnit: bladeUnit.group,
    },
    // dir はノード自身のローカル空間。ノードの +Z が噴射方向を向くよう配置済み。
    thrusters,
    muzzles: { rifle: rifle.muzzle, blade: bladeUnit.muzzle, missileL: shL.muzzle, missileR: shR.muzzle },
    lights,
    setLegPose,
    update,
    stats: { primitives: rawPrims, meshes, batches, triangles: Math.round(tris) },
    dispose() {
      root.traverse((o) => {
        if (o.isMesh && o.name.endsWith('_batch')) o.geometry.dispose();
      });
    },
  };
}

export default buildNextMech;
