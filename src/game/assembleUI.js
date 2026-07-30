/**
 * アセンブル画面の DOM（ASSEMBLE_SPEC 8 節）。
 *
 * hud.js（戦闘中の 2D キャンバス HUD）とは無関係。リスト・スクロール・ホバーを
 * 持つメニューをキャンバスで書き直す理由が無いので、既存の #start / #result と
 * 同じ DOM オーバーレイの機構に乗せている。
 *
 * 3D プレビューは持たない。機体は SORTIE で構成が確定した時点で初めて構築される。
 */

import { SLOTS, SLOT_LABELS, PARTS_BY_SLOT, PARTS_BY_ID } from './parts.js';
import { deriveStats } from './assembly.js';

/** 右カラムに出す導出ステータス。up=true は「大きいほど良い」 */
const STAT_ROWS = [
  { key: 'apMax', label: 'AP', up: true, digits: 0 },
  { key: 'enMax', label: 'EN CAP', up: true, digits: 0 },
  { key: 'enRegen', label: 'EN REGEN', up: true, digits: 0 },
  { key: 'boostMax', label: 'BOOST', up: true, digits: 1, unit: ' m/s' },
  { key: 'qbSpeed', label: 'QB', up: true, digits: 1, unit: ' m/s' },
  { key: 'obMax', label: 'OB', up: true, digits: 1, unit: ' m/s' },
  { key: 'walkSpeed', label: 'WALK', up: true, digits: 1, unit: ' m/s' },
  { key: 'turnLambda', label: 'TURN', up: true, digits: 2 },
  { key: 'qbCost', label: 'QB COST', up: false, digits: 0 },
];

/** 中カラムに出すパーツ固有の生ステータス */
const RAW_ROWS = [
  { key: 'weight', label: 'WEIGHT' },
  { key: 'enLoad', label: 'EN LOAD' },
  { key: 'ap', label: 'AP' },
  { key: 'loadArm', label: 'ARM LOAD' },
  { key: 'loadTotal', label: 'LOAD' },
  { key: 'capacity', label: 'EN CAP' },
  { key: 'output', label: 'EN OUTPUT' },
  { key: 'lockRange', label: 'LOCK RANGE' },
  { key: 'walk', label: 'WALK', mul: true },
  { key: 'turn', label: 'TURN', mul: true },
  { key: 'recoil', label: 'RECOIL', mul: true },
  { key: 'lockSpeed', label: 'LOCK SPD', mul: true },
  { key: 'thrust', label: 'THRUST', mul: true },
  { key: 'qbThrust', label: 'QB THRUST', mul: true },
  { key: 'obThrust', label: 'OB THRUST', mul: true },
];

const num = (v, d = 0) => (Math.round(v * 10 ** d) / 10 ** d).toFixed(d);

export function createAssembleUI({ container, game }) {
  let slotIndex = 0;
  /** ホバー/フォーカス中の候補パーツ id（プレビュー計算に使う） */
  let previewId = null;

  container.innerHTML = `
    <div class="asm">
      <div class="asm-col asm-slots">
        <div class="asm-head">SLOTS</div>
        <div class="asm-list" id="asm-slot-list"></div>
      </div>
      <div class="asm-col asm-parts">
        <div class="asm-head">PARTS</div>
        <div class="asm-list" id="asm-part-list"></div>
        <div class="asm-raw" id="asm-raw"></div>
      </div>
      <div class="asm-col asm-status">
        <div class="asm-head">STATUS</div>
        <div id="asm-stats"></div>
        <div class="asm-sep"></div>
        <div id="asm-loads"></div>
      </div>
    </div>
    <div class="asm-summary" id="asm-summary"></div>`;

  const slotList = container.querySelector('#asm-slot-list');
  const partList = container.querySelector('#asm-part-list');
  const rawEl = container.querySelector('#asm-raw');
  const statsEl = container.querySelector('#asm-stats');
  const loadsEl = container.querySelector('#asm-loads');
  const summaryEl = container.querySelector('#asm-summary');

  /** 下段の大きな読み取り。細かい表を見なくても構成の性格が分かるようにする。 */
  const SUMMARY = [
    { key: 'apMax', label: 'ARMOR POINT', digits: 0 },
    { key: 'boostMax', label: 'BOOST', digits: 1, unit: 'm/s' },
    { key: 'qbSpeed', label: 'QUICK BOOST', digits: 1, unit: 'm/s' },
    { key: 'enRegen', label: 'EN REGEN', digits: 0, unit: '/s' },
  ];

  function currentSlot() {
    return SLOTS[slotIndex];
  }

  /** 候補を当てはめた構成（プレビュー用）。候補が無ければ現在の構成そのもの。 */
  function previewAssembly(assembly) {
    if (!previewId) return assembly;
    const p = PARTS_BY_ID[previewId];
    if (!p) return assembly;
    return { ...assembly, [p.slot]: previewId };
  }

  /** スロットは「フレーム / 内装 / 武装」で区切ると選ぶときの見通しが良くなる */
  const GROUP_AFTER = { legs: true, fcs: true };

  function renderSlots(assembly) {
    slotList.innerHTML = SLOTS.map((slot, i) => {
      const part = PARTS_BY_ID[assembly[slot]];
      return `<div class="asm-row${i === slotIndex ? ' sel' : ''}${GROUP_AFTER[slot] ? ' gap' : ''}" data-slot="${slot}">
        <span class="asm-k">${SLOT_LABELS[slot]}</span>
        <span class="asm-v">${part ? part.name : '—'}</span>
      </div>`;
    }).join('');
  }

  function renderParts(assembly) {
    const slot = currentSlot();
    const cur = PARTS_BY_ID[assembly[slot]];
    partList.innerHTML = PARTS_BY_SLOT[slot]
      .map((p) => {
        const on = assembly[slot] === p.id;
        // 重量を並べて出すと、いちいちホバーしなくても軽重の当たりが付く
        const d = cur && !on ? p.weight - cur.weight : 0;
        const dCls = d === 0 ? '' : d < 0 ? ' up' : ' down';
        return `<div class="asm-row asm-part${on ? ' on' : ''}" data-id="${p.id}">
          <span class="asm-mark">${on ? '●' : '○'}</span>
          <span class="asm-v">${p.name}</span>
          <span class="asm-w${dCls}">${p.weight}</span>
        </div>`;
      })
      .join('');

    const p = PARTS_BY_ID[previewId] && PARTS_BY_ID[previewId].slot === slot
      ? PARTS_BY_ID[previewId]
      : PARTS_BY_ID[assembly[slot]];
    if (!p) { rawEl.innerHTML = ''; return; }
    const rows = RAW_ROWS.filter((r) => p[r.key] !== undefined)
      .map((r) => `<div class="asm-row"><span class="asm-k">${r.label}</span>
        <span class="asm-v">${r.mul ? '×' + num(p[r.key], 2) : num(p[r.key])}</span></div>`)
      .join('');
    rawEl.innerHTML = `${rows}<div class="asm-desc">${p.desc}</div>`;
  }

  function renderStatus(assembly, stats) {
    const prev = previewAssembly(assembly);
    const pv = prev === assembly ? stats : deriveStats(prev);

    statsEl.innerHTML = STAT_ROWS.map((r) => {
      const now = stats.tuning[r.key];
      const next = pv.tuning[r.key];
      const d = next - now;
      let arrow = '';
      if (Math.abs(d) > Math.max(1e-6, Math.abs(now) * 1e-6)) {
        const good = r.up ? d > 0 : d < 0;
        arrow = `<span class="asm-d ${good ? 'up' : 'down'}">${d > 0 ? '▲' : '▼'}</span>`;
      }
      return `<div class="asm-row"><span class="asm-k">${r.label}</span>
        <span class="asm-v">${num(next, r.digits)}${r.unit || ''}${arrow}</span></div>`;
    }).join('');

    // 積載と EN は「上限に対してどれだけ余っているか」が判断の中心なので、
    // 数値だけでなく占有率を棒で見せる。超過ぶんは赤で伸びる。
    const t = pv.totals;
    const cmpT = stats.totals;
    const bar = (label, v, cap, prev) => {
      const ratio = cap > 0 ? v / cap : 0;
      const fill = Math.min(1, ratio);
      const over = ratio > 1;
      const d = v - prev;
      let arrow = '';
      if (Math.abs(d) > 0.5) arrow = `<span class="asm-d ${d < 0 ? 'up' : 'down'}">${d > 0 ? '▲' : '▼'}</span>`;
      return `<div class="asm-load">
        <div class="asm-row">
          <span class="asm-k">${label}</span>
          <span class="asm-v${over ? ' bad' : ''}">${num(v)} / ${num(cap)}${arrow}</span>
        </div>
        <div class="asm-bar"><i class="${over ? 'over' : ''}" style="width:${(fill * 100).toFixed(1)}%"></i></div>
      </div>`;
    };
    loadsEl.innerHTML =
      bar('WEIGHT', t.chassisWeight, t.loadTotal, cmpT.chassisWeight) +
      bar('ARM LOAD', t.armWeight, t.loadArm, cmpT.armWeight) +
      bar('EN LOAD', t.enLoad, t.output, cmpT.enLoad);
  }

  function renderSummary(assembly, stats) {
    const prev = previewAssembly(assembly);
    const pv = prev === assembly ? stats : deriveStats(prev);
    const total = pv.totals.weight;
    summaryEl.innerHTML =
      SUMMARY.map((s) => {
        const now = stats.tuning[s.key];
        const next = pv.tuning[s.key];
        const d = next - now;
        let cls = '';
        if (Math.abs(d) > Math.max(1e-6, Math.abs(now) * 1e-6)) cls = d > 0 ? ' up' : ' down';
        return `<div class="asm-tile">
          <div class="asm-tile-k">${s.label}</div>
          <div class="asm-tile-v${cls}">${num(next, s.digits)}<em>${s.unit || ''}</em></div>
        </div>`;
      }).join('') +
      `<div class="asm-tile">
        <div class="asm-tile-k">TOTAL WEIGHT</div>
        <div class="asm-tile-v">${num(total)}</div>
      </div>`;
  }

  function render({ assembly, stats }) {
    renderSlots(assembly);
    renderParts(assembly);
    renderStatus(assembly, stats);
    renderSummary(assembly, stats);
  }

  // ---- 入力 ----

  slotList.addEventListener('click', (e) => {
    const row = e.target.closest('[data-slot]');
    if (!row) return;
    slotIndex = SLOTS.indexOf(row.dataset.slot);
    previewId = null;
    game.setAssembly({});
  });

  partList.addEventListener('click', (e) => {
    const row = e.target.closest('[data-id]');
    if (!row) return;
    previewId = null;
    game.setAssembly({ [currentSlot()]: row.dataset.id });
  });

  partList.addEventListener('mouseover', (e) => {
    const row = e.target.closest('[data-id]');
    if (!row || previewId === row.dataset.id) return;
    previewId = row.dataset.id;
    game.setAssembly({});
  });
  partList.addEventListener('mouseleave', () => {
    if (previewId === null) return;
    previewId = null;
    game.setAssembly({});
  });

  function onKey(e) {
    if (game.state.screen !== 'assemble') return;
    const parts = PARTS_BY_SLOT[currentSlot()];
    const cur = parts.findIndex((p) => p.id === game.assembly[currentSlot()]);
    if (e.code === 'ArrowDown') {
      slotIndex = (slotIndex + 1) % SLOTS.length;
    } else if (e.code === 'ArrowUp') {
      slotIndex = (slotIndex + SLOTS.length - 1) % SLOTS.length;
    } else if (e.code === 'ArrowRight') {
      game.setAssembly({ [currentSlot()]: parts[(cur + 1) % parts.length].id });
      return;
    } else if (e.code === 'ArrowLeft') {
      game.setAssembly({ [currentSlot()]: parts[(cur + parts.length - 1) % parts.length].id });
      return;
    } else if (e.code === 'KeyR') {
      game.resetAssembly();
      return;
    } else {
      return;
    }
    e.preventDefault();
    previewId = null;
    game.setAssembly({});
  }
  window.addEventListener('keydown', onKey);

  return { render };
}
