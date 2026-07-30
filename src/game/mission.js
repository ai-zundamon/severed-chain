/**
 * ミッション進行。
 *   briefing → assault（MT 掃討）→ boss（NEXT 撃墜）→ victory / defeat
 */

import { clamp01 } from '../core/util.js';

export const MISSION = {
  timeLimit: 480,
  bossTriggerRemaining: 4, // 残り MT がこの数以下でボス出撃
  name: 'OPERATION: SEVERED CHAIN',
  location: 'ANATOLIA REFINERY COMPLEX — SECTOR 07',
};

export class Mission {
  constructor({ enemies, boss, mech, hud }) {
    this.enemies = enemies;
    this.boss = boss;
    this.mech = mech;
    this.hud = hud;

    this.phase = 'briefing';
    this.time = 0;
    this.timeRemaining = MISSION.timeLimit;
    this.briefingTimer = 4.2;
    this.result = null;
    this.resultTimer = 0;
    this.kills = 0;
    this.totalTargets = enemies.enemies.length;
    this.events = [];
  }

  get objectiveText() {
    switch (this.phase) {
      case 'briefing':
        return MISSION.location;
      case 'assault':
        return `DESTROY HOSTILE FORCES   ${this.enemies.remaining} REMAINING`;
      case 'boss':
        return 'ELIMINATE NEXT "RAVENOUS"';
      case 'victory':
        return 'MISSION COMPLETE';
      case 'defeat':
        return 'MISSION FAILED';
      default:
        return '';
    }
  }

  update(dt) {
    this.time += dt;

    if (this.phase === 'briefing') {
      this.briefingTimer -= dt;
      if (this.briefingTimer <= 0) {
        this.phase = 'assault';
        this.events.push({ type: 'phaseAssault' });
        if (this.hud) this.hud.showWarning('ENGAGE', 1.4);
      }
      return;
    }

    if (this.phase === 'victory' || this.phase === 'defeat') {
      this.resultTimer += dt;
      return;
    }

    this.timeRemaining = Math.max(0, this.timeRemaining - dt);

    if (this.phase === 'assault') {
      if (this.enemies.mtRemaining <= MISSION.bossTriggerRemaining) {
        this.phase = 'boss';
        this.boss.activate();
        this.events.push({ type: 'bossIncoming' });
        if (this.hud) this.hud.showWarning('WARNING — NEXT DETECTED', 3.2);
      }
    } else if (this.phase === 'boss') {
      if (!this.boss.alive) {
        this.phase = 'victory';
        this.result = 'victory';
        this.events.push({ type: 'victory' });
      }
    }

    if (this.mech.ap <= 0) {
      this.phase = 'defeat';
      this.result = 'defeat';
      this.events.push({ type: 'defeat', reason: 'AP DEPLETED' });
    } else if (this.timeRemaining <= 0) {
      this.phase = 'defeat';
      this.result = 'defeat';
      this.events.push({ type: 'defeat', reason: 'TIME OVER' });
    }
  }

  get isOver() {
    return this.phase === 'victory' || this.phase === 'defeat';
  }
}
