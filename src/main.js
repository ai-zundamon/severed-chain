/**
 * ブートストラップとメインループ。
 * 各サブシステムを組み立て、イベントを VFX / 音 / HUD に配線する。
 *
 * 【再出撃の構造】(ASSEMBLE_SPEC 7.3)
 * サブシステムを 2 層に分けている。
 *
 *   永続層 … Engine / MaterialLibrary / 環境 / arena / world / VFX / CombatSystem /
 *            HUD / audio / input / ChaseCamera。**再出撃で作り直さない。**
 *            特に Engine と arena は必須要件。CP15 の実測どおり作り直すと
 *            シェーダ再コンパイルで品質段階が落ち、復帰に 10〜15 秒かかるため、
 *            再出撃のたびに AO とスーパーサンプリングが落ちた画でプレイすることになる。
 *            VFX と CombatSystem はプールなので、作り直すと解放済みメッシュが
 *            シーンに取り残される。reset() で中身だけ空にする。
 *
 *   セッション層 … 機体モデル / PlayerMech / PlayerLoadout / Targeting /
 *            敵 / ボス / Mission。**出撃のたびに作り直す。**
 *            AI や撃破シーケンスの状態を手で巻き戻すより、作り直す方が確実。
 *            ジオメトリとテクスチャは各モデル側でキャッシュされているので、
 *            作り直しても増えない。唯一 bakeStatic() がマージして作る
 *            ジオメトリだけがビルド毎の新規なので、それだけを dispose する
 *            （目印は userData.bakedGeometry）。
 */

import * as THREE from 'three';
import { Engine } from './core/engine.js';
import { Input } from './core/input.js';
import { AudioEngine } from './core/audio.js';
import { clamp, clamp01, makeRng } from './core/util.js';

import { MaterialLibrary, buildEnvironment } from './fx/materials.js';
import { VFX } from './fx/vfx.js';
import { buildArena } from './game/arena.js';
import { buildNextMech } from './game/mechModel.js';
import { CollisionWorld } from './game/physics.js';
import { PlayerMech } from './game/mech.js';
import { ChaseCamera } from './game/chaseCamera.js';
import { CombatSystem, Targeting } from './game/weapons.js';
import { PlayerLoadout } from './game/loadout.js';
import { EnemyManager, MT } from './game/enemies.js';
import { BossNext } from './game/boss.js';
import { HUD } from './game/hud.js';
import { Mission, MISSION } from './game/mission.js';
import { SLOTS, DEFAULT_ASSEMBLY, REPRESENTATIVE_ASSEMBLIES } from './game/parts.js';
import { deriveStats, validate, loadAssembly, saveAssembly } from './game/assembly.js';
import { createAssembleUI } from './game/assembleUI.js';

const PLAYER_PLUME = 0x9fe8ff;
const BOSS_PLUME = 0xff3560;

const _tmp = new THREE.Vector3();
const _dir = new THREE.Vector3();

/** 構成の同一性判定用のキー */
function assemblyKey(a) {
  return SLOTS.map((s) => a[s]).join('|');
}

/**
 * モデルツリーをシーンから外し、**このビルドで新規に作られたジオメトリだけ**を破棄する。
 *
 * 共有キャッシュに載っているジオメトリとマテリアルは絶対に dispose しない。
 * それらは MaterialLibrary と各モデルのモジュールキャッシュが持っており、
 * 次の出撃でも使う。ここで消すと 2 周目のモデルが壊れる。
 */
function disposeModelTree(root) {
  if (!root) return;
  root.removeFromParent();
  root.traverse((o) => {
    if (o.isMesh && o.geometry && o.userData.bakedGeometry) o.geometry.dispose();
  });
}

export async function boot() {
  const canvas = document.getElementById('game');
  const hudCanvas = document.getElementById('hud');
  const engine = new Engine(canvas, { quality: 'high' });
  const scene = engine.scene;

  // ---- 環境とマテリアル ----
  const materials = new MaterialLibrary(engine.renderer);
  const environment = buildEnvironment(engine.renderer, scene);

  // ---- ステージ ----
  const arena = buildArena({ materials });
  scene.add(arena.root);
  const world = new CollisionWorld(arena.colliders, {
    groundY: arena.ground.y,
    arenaRadius: arena.ground.radius,
  });

  // ---- 永続サブシステム（再出撃で作り直さない）----
  const vfx = new VFX(scene, materials);
  const combat = new CombatSystem({ scene, world, vfx, engine });
  const chase = new ChaseCamera(engine.camera, world);
  const hud = new HUD(hudCanvas, engine.camera);
  const audio = new AudioEngine();
  const input = new Input(canvas);

  const eventScratch = [];
  const state = {
    running: false,
    paused: false,
    started: false,
    frame: 0,
    fps: 0,
    lastResult: null,
    /** 'assemble' | 'briefing' | 'mission' | 'result' */
    screen: 'assemble',
    sorties: 0,
  };

  // ---- 構成 ----
  // 撮影・検証用に URL で代表構成を強制できる: ?asm=heaviest
  // （`?ao=0` `?ss=` `?mblur=0` `?clouds=0` と同じ流儀。造形の比較には必須）
  const _q = new URLSearchParams(location.search);
  const asmQuery = _q.get('asm');
  let assembly = (asmQuery && REPRESENTATIVE_ASSEMBLIES[asmQuery])
    ? { ...REPRESENTATIVE_ASSEMBLIES[asmQuery] }
    : loadAssembly();
  // 個別スロットの上書き: ?part=booster:BST_QB,armR:WR_CANNON
  // 代表構成に無い組み合わせの造形を撮って確認するためのレバー。
  const partQuery = _q.get('part');
  if (partQuery) {
    for (const pair of partQuery.split(',')) {
      const [slot, id] = pair.split(':');
      if (SLOTS.includes(slot) && id) assembly[slot] = id;
    }
  }

  /**
   * セッション（出撃 1 回ぶんの状態）。
   * S.pristine は「作った直後でまだ 1 度も動かしていない」印。
   * ブート直後の 1 回目の出撃だけは作り直しを省ける。
   */
  let S = null;

  function buildSession(asm) {
    const stats = deriveStats(asm);

    // 機体モデルは構成が確定したここで初めて構築する（プレビューを持たないため）
    const playerModel = buildNextMech({ materials, variant: 'player', assembly: asm });
    scene.add(playerModel.root);

    const mech = new PlayerMech({ model: playerModel, world, tuning: stats.tuning });
    mech.position.copy(arena.spawns.player);
    mech.faction = 'player';
    mech.hitRadius = 5.2;
    // 撃破演出（CP20）で自機が装甲片を撒くのに使う。vfx は mech より後に生成されるため
    // コンストラクタ注入ができず、ここで明示的に注入する。
    // 以前は mech.js が window.__GAME__ を直接読んでいたが、レンダラ/ゲーム層の
    // 相互参照を増やさないよう配線に置き換えた。
    mech.vfx = vfx;

    const bossModel = buildNextMech({ materials, variant: 'boss' });
    scene.add(bossModel.root);

    const targeting = new Targeting(engine.camera, world, stats.fcs);
    const loadout = new PlayerLoadout({
      mech,
      model: playerModel,
      combat,
      vfx,
      engine,
      specs: stats.weapons,
      recoilScale: stats.recoilScale,
    });
    const enemies = new EnemyManager({ scene, materials, world, spawns: arena.spawns });
    const boss = new BossNext({
      model: bossModel,
      world,
      position: arena.spawns.boss,
      vfx,
      engine,
    });
    const mission = new Mission({ enemies, boss, mech, hud });

    chase.yaw = Math.atan2(-mech.position.x, -mech.position.z);
    chase.pitch = 0;

    return {
      assembly: asm,
      key: assemblyKey(asm),
      stats,
      playerModel, mech, bossModel, boss,
      targeting, loadout, enemies, mission,
      /** 当たり判定・ロック対象になる全エンティティ */
      entities: [mech, ...enemies.enemies, boss],
      pristine: true,
    };
  }

  /** セッションが持っていたシーン上のものを全て外す。永続層には触らない。 */
  function teardownSession() {
    if (!S) return;
    disposeModelTree(S.playerModel.root);
    disposeModelTree(S.bossModel.root);
    for (const e of S.enemies.enemies) disposeModelTree(e.root);
    S = null;
  }

  /**
   * HUD の一時状態を巻き戻す。
   * hud.js は本仕様で変更しない方針なので、フィールドをここから直接戻している
   * （いずれも減衰するだけの表示用の値で、外部から書ける前提の作りになっている）。
   */
  /* ---------------- アセンブル画面の 3D プレビュー ----------------
   *
   * 当初は「プレビュー無し・確定時のみ構築」で作ったが、実際に組んだ機体の
   * 見え方を確認できないと選ぶ意味が薄いのでプレビューを持たせた。
   *
   * 【方針】専用のシーンやレンダラは作らない。本編と同じシーン・同じ
   * ポストプロセス（フォグ / ブルーム / AO / グレード）を通して描く。
   * 別環境で確認して実機と違ったという失敗を CP5 と CP15 の 2 回やっているので、
   * プレビュー専用の描画経路は作らない。
   *
   * 機体はアリーナ上空の何も無い場所に置き、カメラをその周りで回す。
   */
  const PREVIEW_AT = new THREE.Vector3(0, 260, 0);
  const PREVIEW_LOOK = new THREE.Vector3(0, 266, 0);
  let previewModel = null;
  let previewKey = null;
  let previewYaw = 0.6;
  let previewDrag = null;

  function buildPreview() {
    const key = assemblyKey(assembly);
    if (previewModel && previewKey === key) return;
    disposePreview();
    previewModel = buildNextMech({ materials, variant: 'player', assembly });
    previewModel.root.position.copy(PREVIEW_AT);
    previewModel.setLegPose(0, false, null);
    scene.add(previewModel.root);
    previewKey = key;
  }

  function disposePreview() {
    if (!previewModel) return;
    disposeModelTree(previewModel.root);
    previewModel = null;
    previewKey = null;
  }

  /** アイドル状態の推進炎。ブースタの違いはノズルの数と位置に出るので必ず出す。 */
  const PREVIEW_STATE = {
    thrusterMain: 0.14, thrusterSide: 0.08, thrusterVernier: 0.05,
    boost: false, overBoost: false, speedRatio: 0, speed: 0,
  };

  function updatePreview(dt) {
    if (!previewModel) return;
    previewYaw += dt * 0.22;
    previewModel.root.rotation.y = previewYaw;
    previewModel.update(dt, PREVIEW_STATE);
    driveThrusters(previewModel, PREVIEW_STATE, PLAYER_PLUME);

    // カメラは機体の周りをゆっくり回る。UI が左半分を占めるので、
    // 視線を少し左へ振って機体を画面右寄りに置く。
    // 距離 17.5・縦 FOV 62° だと視野の縦幅が約 21 m。全高 11.8 m の機体が
    // 画面の半分強を占める。ここを大きく変えるときは、重量級（最大 10.4 m 奥行き）が
    // 画角からはみ出さないかを実機で確認すること。
    const cam = engine.camera;
    const a = engine.elapsed * 0.12;
    cam.position.set(
      PREVIEW_AT.x + Math.sin(a) * 18.5,
      PREVIEW_AT.y + 7.6,
      PREVIEW_AT.z + Math.cos(a) * 18.5,
    );
    cam.lookAt(PREVIEW_LOOK);
    // 左半分は UI パネルが占めるので、視線を振って機体を右側へ逃がす。
    // 0.26 だと重量級の砲身が STATUS 列に被って数値が読めなかった。
    cam.rotateY(0.44);
    environment.updateShadow(PREVIEW_AT);
    engine.grade.speed = 0;
    engine.grade.overBoost = 0;
    vfx.update(dt, cam, engine.elapsed);
  }

  function resetTransients() {
    hud.warning = null;
    hud.warningTimer = 0;
    hud.damageDirs.length = 0;
    hud.hitMarker = 0;
    hud.killMarker = 0;
    hud.apGhost = 1;
    hud.enGhost = 1;
    hud.bossGhost = 1;
    hud.lockFlash = 0;
    hud.wasLocked = false;
    engine.grade.damage = 0;
    pendingResult = null;
  }

  S = buildSession(assembly);

  // ---------- イベント配線 ----------

  function handleMechEvents() {
    const mech = S.mech;
    for (const ev of mech.events) {
      switch (ev.type) {
        case 'quickBoost':
          vfx.quickBoostFlare(ev.data.position, ev.data.direction, PLAYER_PLUME);
          audio.quickBoost(null);
          engine.addShake(0.30);
          break;
        case 'overBoostStart':
          audio.overBoost(null);
          engine.addShake(0.5);
          hud.showWarning('OVER BOOST', 1.0);
          break;
        case 'land':
          audio.land(mech.position, ev.data.impact);
          engine.addShake(ev.data.impact * 0.4);
          vfx.landingImpact(mech.position, 0.5 + ev.data.impact * 3);
          break;
        case 'enDepleted':
          audio.enDepleted();
          hud.showWarning('ENERGY DEPLETED', 1.6);
          break;
        case 'damaged':
          audio.hitTaken(null);
          engine.grade.damage = Math.min(1, engine.grade.damage + clamp01(ev.data.amount / 900));
          engine.addShake(clamp01(ev.data.amount / 700) * 0.4);
          if (ev.data.sourcePosition) hud.addDamageDirection(ev.data.sourcePosition, mech.position, chase.yaw);
          break;
        case 'destroyed':
          vfx.explosion(mech.position, 2.4, 0xffc070);
          audio.explosion(mech.position, 1.6);
          engine.addShake(1.2);
          break;
      }
    }
    mech.events.length = 0;
  }

  function handleLoadoutEvents() {
    const { loadout, mech } = S;
    for (const ev of loadout.events) {
      switch (ev.type) {
        case 'rifleShot':
          audio.rifle(ev.data.position);
          break;
        case 'missileLaunch':
          audio.missileLaunch(mech.position);
          break;
        case 'bladeSwing':
          audio.blade(mech.position);
          break;
        case 'bladeHit':
          hud.hitMarker = 1;
          break;
      }
    }
    loadout.events.length = 0;
  }

  function handleEnemyEvents() {
    const { enemies, boss, mission } = S;
    eventScratch.length = 0;
    enemies.drainEvents(eventScratch);
    for (const ev of boss.pendingEvents) eventScratch.push(ev);
    boss.pendingEvents.length = 0;

    for (const ev of eventScratch) {
      switch (ev.type) {
        case 'hit':
          hud.hitMarker = 1;
          audio.impactMetal(ev.position);
          break;
        case 'destroyed':
          vfx.explosion(ev.position, 1.7, 0xffb060);
          audio.explosion(ev.position, 1.1);
          hud.killMarker = 1;
          mission.kills++;
          break;
        case 'bossActivated':
          audio.alarm();
          break;
        case 'bossPhase2':
          hud.showWarning('TARGET OUTPUT RISING', 2.4);
          audio.alarm();
          break;
        case 'bossObStart':
          audio.overBoost(ev.position);
          break;
        case 'bossQuickBoost':
          audio.quickBoost(ev.position);
          break;
      }
    }
  }

  /**
   * 勝利オーバーレイを出すまでの猶予。
   *
   * CP18 でボスの撃破演出（連鎖爆発 → 錐もみ落下 → 大爆発、約 3〜5 秒）を入れたが、
   * victory イベントは `boss.alive` が false になった瞬間に飛ぶため、全画面の
   * MISSION COMPLETE が演出を丸ごと覆い隠していた。見せ場を潰さないよう猶予を置く。
   * 敗北側は自機が動かなくなるだけで見せ場が無いので即時のまま。
   */
  const VICTORY_RESULT_DELAY = 4.2;
  /** 自機の撃破演出（CP20）を見せるための猶予。勝利側より少し短い。 */
  const DEFEAT_RESULT_DELAY = 3.6;
  let pendingResult = null; // { timer, title, sub, fanfare }

  function handleMissionEvents() {
    const mission = S.mission;
    for (const ev of mission.events) {
      if (ev.type === 'victory') {
        // ファンファーレもオーバーレイと同時に鳴らす（撃破の轟音と食い合わせない）
        pendingResult = {
          timer: VICTORY_RESULT_DELAY,
          title: 'MISSION COMPLETE',
          sub: 'ALL HOSTILES ELIMINATED',
          fanfare: () => audio.victory(),
        };
      } else if (ev.type === 'defeat') {
        pendingResult = {
          timer: DEFEAT_RESULT_DELAY,
          title: 'MISSION FAILED',
          sub: ev.reason || 'AP DEPLETED',
          fanfare: () => audio.defeat(),
        };
      } else if (ev.type === 'bossIncoming') {
        engine.addShake(0.6);
      }
    }
    mission.events.length = 0;
  }

  // ---------- 推進炎 ----------

  function driveThrusters(model, mechState, palette) {
    if (!model.thrusters) return;
    for (const t of model.thrusters) {
      let intensity;
      if (t.kind === 'main') intensity = mechState.thrusterMain;
      else if (t.kind === 'side') intensity = mechState.thrusterSide;
      else intensity = mechState.thrusterVernier;
      if (intensity <= 0.01) continue;
      vfx.thruster(t.node, t.dir, intensity, t.radius || 1, palette);
    }
  }

  // ---------- 結果表示 ----------

  const resultEl = document.getElementById('result');
  const resultTitle = document.getElementById('result-title');
  const resultSub = document.getElementById('result-sub');
  const resultStats = document.getElementById('result-stats');

  function showResult(title, sub) {
    const { mission, mech } = S;
    state.lastResult = title;
    state.screen = 'result';
    resultTitle.textContent = title;
    resultTitle.classList.toggle('fail', title !== 'MISSION COMPLETE');
    resultSub.textContent = sub;
    resultStats.innerHTML = [
      `TIME&nbsp;&nbsp;${(MISSION.timeLimit - mission.timeRemaining).toFixed(1)}s`,
      `KILLS&nbsp;&nbsp;${mission.kills} / ${mission.totalTargets + 1}`,
      `AP&nbsp;&nbsp;${Math.max(0, Math.ceil(mech.ap))} / ${Math.round(mech.T.apMax)}`,
    ].join('<br>');
    resultEl.classList.add('visible');
    if (document.pointerLockElement) document.exitPointerLock();
  }

  // ---------- メインループ ----------

  let last = performance.now();
  let fpsAccum = 0;
  let fpsFrames = 0;

  function frame(now) {
    requestAnimationFrame(frame);
    const rawDt = (now - last) / 1000;
    last = now;
    const dt = clamp(rawDt, 0.0005, 0.05); // スパイクで物理が壊れないよう上限を切る

    fpsAccum += rawDt;
    fpsFrames++;
    if (fpsAccum >= 0.5) {
      state.fps = fpsFrames / fpsAccum;
      fpsAccum = 0;
      fpsFrames = 0;
    }

    if (state.screen === 'assemble') updatePreview(dt);
    else if (!state.paused) step(dt);

    // 撃破演出の猶予を消化してから結果オーバーレイを出す。
    // step() の外に置いているのは、勝利後も mission.phase が 'victory' で
    // step 内のミッション更新が早期 return するため。
    if (pendingResult) {
      pendingResult.timer -= dt;
      if (pendingResult.timer <= 0) {
        const p = pendingResult;
        pendingResult = null;
        p.fanfare();
        showResult(p.title, p.sub);
      }
    }

    engine.render(dt);

    // HUD はミッション中だけ。アセンブル画面では DOM の UI が被さる。
    if (state.screen !== 'assemble') {
      hud.draw(dt, {
        mech: S.mech,
        loadout: S.loadout.status,
        target: S.targeting.target,
        lockProgress: S.targeting.lockProgress,
        entities: S.entities,
        playerPosition: S.mech.position,
        cameraYaw: chase.yaw,
        objectiveText: S.mission.objectiveText,
        timeRemaining: S.mission.timeRemaining,
        boss: S.boss,
      });
    }

    state.frame++;
    if (state.frame === 3) window.__READY__ = true;
  }

  function step(dt) {
    const { mech, boss, enemies, mission, loadout, targeting, entities, playerModel, bossModel } = S;
    S.pristine = false;
    const cmd = input.sample(dt);
    if (!state.started) {
      // 開始前はコマンドを無視して待機ポーズのみ回す
      cmd.moveX = cmd.moveZ = 0;
      cmd.fireRifle = cmd.boost = cmd.ascend = false;
      cmd.quickBoost = cmd.missiles = cmd.blade = cmd.overBoost = false;
    }

    mission.update(dt);
    const missionActive = mission.phase === 'assault' || mission.phase === 'boss';

    const target = targeting.update(dt, mech.position, entities, cmd.cycleTarget);

    mech.update(dt, cmd, chase.yaw, missionActive ? target : null);
    if (missionActive && mech.alive) loadout.update(dt, cmd, target, entities);

    enemies.update(dt, mech, combat);
    boss.update(dt, mech, combat);
    combat.update(dt, entities);

    chase.update(dt, mech, cmd, missionActive ? target : null);
    arena.update(dt, engine.elapsed);
    environment.updateShadow(mech.position);

    driveThrusters(playerModel, mech.state, PLAYER_PLUME);
    if (boss.active && boss.alive) driveThrusters(bossModel, boss.state, BOSS_PLUME);
    if (playerModel.update) playerModel.update(dt, mech.state);

    // --- 機体と世界の相互作用（質量感はほぼこれで決まる） ---
    // 接地間際は噴射が地面を叩いて砂塵が広がる
    // 閾値 0.25：接地して待機しているだけの微弱な噴射では砂塵を出さない
    // （毎フレーム微粒子を撒くと絵的にも性能的にも損しかしない）
    const agl = mech.position.y - mech.T.radius - arena.ground.y;
    if (agl < 15 && mech.state.thrusterMain > 0.25) {
      vfx.downwash(mech.position, clamp01(mech.state.thrusterMain * (1 - agl / 15)) * 1.4, arena.ground.y);
    }
    // QB / OB の残像。root のワールド行列を確定させてから渡す
    const ghost = Math.max(mech.qbPulse, mech.obRamp);
    if (ghost > 0.05) {
      playerModel.root.updateWorldMatrix(true, false);
      vfx.afterimage(playerModel.root, ghost * 1.6);
    }

    vfx.update(dt, engine.camera, engine.elapsed);

    handleMechEvents();
    handleLoadoutEvents();
    handleEnemyEvents();
    handleMissionEvents();

    // ポストエフェクトへ速度と OB を渡す
    engine.grade.speed = mech.state.speedRatio;
    engine.grade.overBoost = mech.obRamp;

    audio.setListener(engine.camera.position, chase.yaw);
    audio.boostLoop(mech.state.boost || mech.state.overBoost ? mech.state.speedRatio + 0.3 : 0, mech.state.overBoost);
  }

  // ---------- 開始 / UI ----------

  const startEl = document.getElementById('start');
  const assembleEl = document.getElementById('assemble');
  const assembleBody = document.getElementById('assemble-body');
  const assembleWarn = document.getElementById('assemble-warn');
  const sortieBtn = document.getElementById('assemble-sortie');
  const assembleResetBtn = document.getElementById('assemble-reset');
  const retryBtn = document.getElementById('result-retry');
  const reassembleBtn = document.getElementById('result-reassemble');

  /**
   * アセンブル画面の描画。段 5 で assembleUI.js が上書きする（`game.setAssembleRenderer`）。
   * 段 2 の時点では構成と出撃可否だけを出す仮 UI。
   */
  let renderAssemble = null;

  function refreshAssemble() {
    const v = validate(assembly);
    sortieBtn.disabled = !v.ok;
    assembleWarn.textContent = v.errors
      .map((e) => (e.amount ? `${e.message} +${e.amount}` : e.message))
      .join('   ');
    // 構成が実際に変わったときだけ機体を組み直す。
    // UI は候補にマウスを乗せただけでも再描画を要求してくる（ステータスの差分表示）ので、
    // ここでキーを見ないと 1 ホバーごとに機体を作り直すことになる。
    if (state.screen === 'assemble') buildPreview();

    if (renderAssemble) {
      renderAssemble({ assembly, stats: deriveStats(assembly), validation: v });
    } else {
      const s = deriveStats(assembly);
      assembleBody.innerHTML =
        SLOTS.map((slot) => `${slot.toUpperCase()}&nbsp;&nbsp;${assembly[slot]}`).join('<br>') +
        `<br><br>WEIGHT&nbsp;&nbsp;${s.totals.chassisWeight} / ${s.totals.loadTotal}` +
        `<br>EN LOAD&nbsp;&nbsp;${s.totals.enLoad} / ${s.totals.output}` +
        `<br>AP&nbsp;&nbsp;${Math.round(s.tuning.apMax)}`;
    }
  }

  function showAssemble() {
    state.screen = 'assemble';
    state.started = false;
    resultEl.classList.remove('visible');
    startEl.classList.remove('visible');
    assembleEl.classList.add('visible');
    if (document.pointerLockElement) document.exitPointerLock();
    input.setOverride(null);
    // 最後に描かれた HUD が残るので消す（アセンブル中は描き直さない）
    hudCanvas.getContext('2d').clearRect(0, 0, hudCanvas.width, hudCanvas.height);
    // プレビュー中は動的品質を止める。UI 操作でフレームが飛んで大きな dt が
    // 1 回入るだけで fps < 50 と判定されて 1 段落ち、復帰に 3 秒かかるため
    // （アセンブル画面に入るたびに画質が落ちることになる）。
    engine.adaptiveQuality = false;
    vfx.reset();
    buildPreview();
    refreshAssemble();
  }

  /**
   * 構成を確定して出撃準備に入る。**機体モデルはここで初めて構築する**
   * （アセンブル画面に 3D プレビューを持たないため。ASSEMBLE_SPEC 8.3）。
   *
   * 同一構成の RETRY でもワールドは作り直す。作り直さないのは永続層だけ。
   */
  function sortie() {
    const v = validate(assembly);
    if (!v.ok) return false;
    saveAssembly(assembly);

    // プレビュー機はここで捨てる。ミッション用の機体は下で別に構築する
    // （プレビューを流用すると、ミッション中にプレビューの回転が残るなどの
    //   状態の持ち越しが起きるため、所有を分けたままにする）。
    disposePreview();
    vfx.reset();
    engine.adaptiveQuality = engine.adaptiveQualityDefault;

    if (!S || !S.pristine || S.key !== assemblyKey(assembly)) {
      teardownSession();
      vfx.reset();
      combat.reset();
      resetTransients();
      S = buildSession(assembly);
    }

    state.sorties++;
    state.started = false;
    state.screen = 'briefing';
    assembleEl.classList.remove('visible');
    resultEl.classList.remove('visible');
    startEl.classList.add('visible');
    return true;
  }

  function startGame() {
    if (state.started) return;
    // アセンブル画面から直接呼ばれた場合（ヘッドレス検証の __DIRECTOR__.start()）は
    // ブリーフィングを飛ばして出撃する。
    if (state.screen === 'assemble' && !sortie()) return;
    state.started = true;
    state.screen = 'mission';
    startEl.classList.remove('visible');
    audio.init();
    audio.resume();
    input.requestPointerLock();
  }

  startEl.addEventListener('click', startGame);
  sortieBtn.addEventListener('click', () => sortie());
  function resetAssembly() {
    assembly = { ...DEFAULT_ASSEMBLY };
    refreshAssemble();
  }
  assembleResetBtn.addEventListener('click', resetAssembly);
  retryBtn.addEventListener('click', () => {
    if (S) S.pristine = false; // 同一構成でも作り直す
    sortie();
  });
  reassembleBtn.addEventListener('click', () => {
    if (S) S.pristine = false;
    showAssemble();
  });

  window.addEventListener('keydown', (e) => {
    if (e.code === 'KeyP') state.paused = !state.paused;
    if (e.code === 'Enter' || e.code === 'Space') {
      if (state.screen === 'assemble') sortie();
      else if (state.screen === 'briefing') startGame();
    }
  });
  canvas.addEventListener('click', () => {
    if (state.started && !S.mission.isOver) input.requestPointerLock();
  });

  // プレビューをドラッグで回す（自動回転より速く見たい向きに合わせられる）
  assembleEl.addEventListener('pointerdown', (e) => {
    if (e.target.closest('.asm-col') || e.target.closest('button')) return;
    previewDrag = { x: e.clientX, yaw: previewYaw };
  });
  window.addEventListener('pointerup', () => { previewDrag = null; });
  window.addEventListener('pointermove', (e) => {
    if (!previewDrag) return;
    previewYaw = previewDrag.yaw + (e.clientX - previewDrag.x) * 0.012;
  });

  requestAnimationFrame(frame);

  // ---------- 外部（自動検証 / 撮影）用 API ----------

  // セッション層は出撃のたびに作り直されるため、getter で現在のものを返す。
  // window.__GAME__.mech を掴んだままの検証ツールが古い機体を見ないようにする。
  const game = {
    engine,
    scene,
    combat,
    hud,
    chase,
    input,
    vfx,
    arena,
    materials,
    state,
    get session() { return S; },
    get mech() { return S.mech; },
    get boss() { return S.boss; },
    get enemies() { return S.enemies; },
    get mission() { return S.mission; },
    get entities() { return S.entities; },
    get loadout() { return S.loadout; },
    get targeting() { return S.targeting; },
    get playerModel() { return S.playerModel; },
    get bossModel() { return S.bossModel; },
    get assembly() { return assembly; },
    /** アセンブル画面のプレビュー機（検証用） */
    get preview() { return previewModel; },
    get previewKey() { return previewKey; },
    get stats() { return S.stats; },
    /** 構成を差し替える（アセンブル UI とヘッドレス検証の両方から使う） */
    setAssembly(next) {
      assembly = { ...assembly, ...next };
      if (state.screen === 'assemble') refreshAssemble();
      return validate(assembly);
    },
    /** assembleUI.js が本 UI を差し込むためのフック */
    setAssembleRenderer(fn) {
      renderAssemble = fn;
      if (state.screen === 'assemble') refreshAssemble();
    },
    resetAssembly,
    showAssemble,
    sortie,
    start: startGame,
    /** 入力を注入して n フレームぶん進める（ヘッドレス検証用） */
    setInput(obj) {
      input.setOverride(obj);
    },
    /**
     * カメラと機体を撮影用の構図へ移動する。
     * ポーズは {input, frames} を返せる。実際に入力を流し込んで数十フレーム回すので、
     * 曳光弾・マズルフラッシュ・推進炎が「戦闘中の絵」として写る。
     */
    pose(name) {
      state.started = true;
      state.screen = 'mission';
      // アセンブル画面から直接撮りに来た場合、プレビュー機が上空に残るので捨てる
      disposePreview();
      engine.adaptiveQuality = engine.adaptiveQualityDefault;
      startEl.classList.remove('visible');
      assembleEl.classList.remove('visible');
      resultEl.classList.remove('visible');
      const p = POSES[name];
      if (!p) return false;
      input.setOverride(null);
      const opts = p(game) || {};
      if (opts.input) input.setOverride(opts.input);
      const frames = opts.frames ?? 8;
      for (let i = 0; i < frames; i++) step(1 / 60);
      return true;
    },
  };

  /** 撮影用の決め構図 */
  const POSES = {
    hero(g) {
      // アリーナ中心を背景に、やや見上げる英雄的な構図
      g.mech.position.copy(g.arena.spawns.player).add(new THREE.Vector3(0, 46, 0));
      g.mech.velocity.set(0, 0, 0);
      g.chase.yaw = Math.atan2(-g.mech.position.x, -g.mech.position.z);
      g.mech.yaw = g.chase.yaw;
      g.chase.pitch = -0.16; // 下から煽る
      g.mission.phase = 'assault';
      g.mission.briefingTimer = 0;
    },
    boost(g) {
      g.mech.position.set(0, 62, -260);
      g.mech.velocity.set(0, 0, 150);
      g.mech.boosting = true;
      g.mech.state.speedRatio = 0.62;
      g.mech.qbPulse = 0.9;
      g.chase.yaw = 0;
      g.chase.pitch = 0.05;
      g.mission.phase = 'assault';
      g.mission.briefingTimer = 0;
      // 入力を注入し続けないと mech.update() が boosting を毎フレーム cmd.boost から
      // 再導出して false に戻す。以前はこれが無く、加速中のつもりで惰性滑空
      // （thrusterMain 0.22）の画を撮っていた。40 フレームで qbPulse も抜け、
      // 純粋な「持続ブースト」の絵になる。
      return { input: { moveZ: 1, boost: true }, frames: 40 };
    },
    combat(g) {
      // 開けた場所にいる MT を選び、機体が構造物に埋もれない構図を作る
      const mt = g.enemies.enemies
        .filter((e) => e.alive && e instanceof MT)
        .sort((a, b) => Math.hypot(a.position.x, a.position.z) - Math.hypot(b.position.x, b.position.z))[0];
      if (mt) {
        const away = new THREE.Vector3(mt.position.x, 0, mt.position.z).normalize();
        g.mech.position.copy(mt.position).addScaledVector(away, 165);
        g.mech.position.y = mt.position.y + 58;
        g.targeting.target = mt;
        g.targeting.lockProgress = 1;
        g.chase.yaw = Math.atan2(mt.position.x - g.mech.position.x, mt.position.z - g.mech.position.z);
        g.chase.pitch = 0.13;
        g.mech.yaw = g.chase.yaw;
      }
      g.mech.velocity.set(0, 0, 0).addScaledVector(
        new THREE.Vector3(Math.sin(g.chase.yaw), 0, Math.cos(g.chase.yaw)),
        88,
      );
      g.mech.boosting = true;
      g.mech.state.speedRatio = 0.4;
      g.mission.phase = 'assault';
      g.mission.briefingTimer = 0;
      // 実際に撃たせる：曳光弾とマズルフラッシュが画に入る
      return { input: { moveZ: 1, boost: true, fireRifle: true }, frames: 34 };
    },
    boss(g) {
      g.mission.phase = 'boss';
      g.mission.briefingTimer = 0;
      g.boss.activate();
      // ボスをアリーナ上空の開けた位置に置き、自機をその正面へ。必ず画角に入れる。
      g.boss.position.set(120, 165, 240);
      g.boss.velocity.set(-40, 0, -20);
      g.mech.position.set(120, 150, 100);
      g.mech.velocity.set(0, 0, 70);
      g.chase.yaw = Math.atan2(
        g.boss.position.x - g.mech.position.x,
        g.boss.position.z - g.mech.position.z,
      );
      g.mech.yaw = g.chase.yaw;
      g.chase.pitch = -0.02;
      g.targeting.target = g.boss;
      g.targeting.lockProgress = 1;
      return { input: { moveZ: 1, boost: true, fireRifle: true, missiles: true }, frames: 40 };
    },
    skyline(g) {
      g.mech.position.set(-120, 210, -520);
      g.mech.velocity.set(60, 0, 90);
      g.chase.yaw = 0.6;
      g.chase.pitch = -0.05;
      g.mission.phase = 'assault';
      g.mission.briefingTimer = 0;
    },
    /**
     * ボス撃破演出の診断用。ボスを画角の中央に据えたまま致命傷を与え、
     * 崩壊シーケンスが始まった状態で撮影に入る。
     *
     * 撃破演出は時間軸を持つので **必ず連写で撮ること**:
     *   node tools/capture.js --out captures/x --poses bossDeath --burst 10 --stride 4
     * `boss` ポーズと違い自機を撃たせない（爆発と曳光弾が混ざると段階が読めない）。
     */
    bossDeath(g) {
      g.mission.phase = 'boss';
      g.mission.briefingTimer = 0;
      g.boss.activate();
      // 開けた空中に置き、自機はやや後方・下から見上げる位置に。
      // カメラは自機を追うチェイスカメラなので、ボスを大きく写すには
      // 自機自身をボスに寄せるしかない。130m だとボスが小指の先ほどにしか
      // 写らず演出が読めなかったため 48m まで詰めている。
      g.boss.position.set(120, 176, 260);
      g.boss.velocity.set(0, 0, 0);
      g.mech.position.set(120, 158, 212);
      g.mech.velocity.set(0, 0, 0);
      g.chase.yaw = Math.atan2(
        g.boss.position.x - g.mech.position.x,
        g.boss.position.z - g.mech.position.z,
      );
      g.mech.yaw = g.chase.yaw;
      g.chase.pitch = -0.12;
      g.targeting.target = g.boss;
      g.targeting.lockProgress = 1;
      // 数フレーム回して姿勢を落ち着かせてから致命傷を与える
      for (let i = 0; i < 6; i++) g.mech.update(1 / 60, {}, g.chase.yaw, g.boss);
      g.boss.damage(999999, g.boss.position);
      return { input: {}, frames: 2 };
    },
    /**
     * 空の診断用。カメラを最大まで上に向け（PITCH_MIN = -0.62）、高高度に置いて
     * 地平を画面下端へ追いやり、天頂寄りの空を大きく画角に入れる。
     *
     * 注意: これは «空のレイヤが存在するか» を確かめるための診断であって、
     * 合格基準ではない。実際のゲームはほぼ水平（pitch ≈ -0.16〜0.05）でしか
     * 空を見ないため、空の出来は最終的に hero / skyline で判定すること。
     */
    sky(g) {
      g.mech.position.set(0, 420, -300);
      g.mech.velocity.set(0, 0, 20);
      g.chase.yaw = 0.35; // 太陽から少し外し、順光側と逆光側の両方を画角に入れる
      g.chase.pitch = -0.62;
      g.mission.phase = 'assault';
      g.mission.briefingTimer = 0;
    },
    /** 同上・太陽を正面に入れて逆光（雲の縁の焼け）を見るための構図 */
    skySun(g) {
      g.mech.position.set(0, 420, -300);
      g.mech.velocity.set(0, 0, 20);
      // 太陽方向は materials.js の buildEnvironment() 内のローカル定数
      // sunDir = (0.545, 0.455, 0.705)。engine には公開されていないため
      // atan2(x, z) をここに書き下ろしている。materials.js 側を変えたら要追従。
      g.chase.yaw = Math.atan2(0.545, 0.705);
      g.chase.pitch = -0.62;
      g.mission.phase = 'assault';
      g.mission.briefingTimer = 0;
    },
  };

  return game;
}

boot()
  .then((game) => {
    window.__GAME__ = game;
    window.__DIRECTOR__ = {
      pose: (n) => game.pose(n),
      setInput: (o) => game.setInput(o),
      start: () => game.start(),
      state: () => ({
        ap: game.mech.ap,
        en: game.mech.en,
        speed: game.mech.state.speed,
        phase: game.mission.phase,
        remaining: game.enemies.remaining,
        bossHp: game.boss.hp,
        fps: game.state.fps,
      }),
    };
    const ui = createAssembleUI({ container: document.getElementById('assemble-body'), game });
    game.setAssembleRenderer(ui.render);
    document.getElementById('loading').classList.remove('visible');
    game.showAssemble();
  })
  .catch((err) => {
    console.error(err);
    const el = document.getElementById('loading');
    el.innerHTML = `<div style="color:#ff6a7a;font:13px monospace;white-space:pre-wrap;max-width:70ch">BOOT FAILED\n\n${err.stack || err.message}</div>`;
  });
