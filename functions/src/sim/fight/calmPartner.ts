/**
 * The calm partner of the first duel (duel-rules-10, an issue whose cpu names `calm: 1`): one slow strike at a time, a long pause after each,
 * and only when the player has done something since the last one. No string, no SPECIAL, no guard, no fake. He never strikes a rocked or a
 * badly hurt player, so he never knocks anybody out. No dice and nothing but the view: the same inputs give the same partner. The class is the
 * phone app's practice partner (lite/features/ringduel/calmPartner.ts), line for line; a change goes into the phone, the city and here at
 * once (scripts/test-calm-partner.mjs plays the shared cases).
 */
import type { FightBrainDriver, FightView } from './brain';
import { axis } from './brain';
import { Action, Guard, idleInput, Press, type FightInput } from './contracts';
import { dist, div } from './math';

/** First strike, pause between two, the share of his health under which the player is left alone, how close he stands. */
export const CALM = Object.freeze({ fromTick: 75, pauseTicks: 120, sparePm: 400, standMm: 2300 });
export class CalmPartner implements FightBrainDriver {
  readonly brain = null;
  private struckAt = -1000; private acted = false; private at: [number, number] | null = null;
  begin(): void { this.struckAt = -1000; this.acted = false; this.at = null; }
  decide(v: FightView): FightInput {
    const inp = idleInput(), t = v.tick + 1, me = v.core.F[v.side], self = v.self, he = v.opponent(0), d = v.distanceMm;
    const dx = he.xMm - self.xMm, dz = he.zMm - self.zMm, len = Math.max(1, dist(dx, dz));
    const walk = (way: 1 | -1) => { inp.moveX = axis(way * div(dx * 80, len)); inp.moveZ = axis(way * div(dz * 80, len)); };
    // "done something": any action or guard of his own, or steps
    if (this.at === null) this.at = [he.xMm, he.zMm];
    const own = he.action !== Action.Idle && he.action !== Action.Stun && he.action !== Action.Launched && he.action !== Action.Knockdown && he.action !== Action.GetUp;
    if (own || he.guard !== Guard.Down || (he.action === Action.Idle && dist(he.xMm - this.at[0], he.zMm - this.at[1]) > 400)) this.acted = true;
    const free = me.action === Action.Idle && me.guard === Guard.Down;
    if (!free || self.rockedUntil! > t) return inp;
    const spare = he.rockedUntil! > t || he.hp * 1000 <= he.maxHp * CALM.sparePm || he.action === Action.Knockdown || he.action === Action.GetUp || he.action === Action.Launched;
    const due = this.acted && !spare && t >= CALM.fromTick && t - this.struckAt >= CALM.pauseTicks;
    const reach = v.selfDef.reachHeavyMm + (v.core.pace?.lungeHeavyMm ?? 0) - 200;
    // too close for a slow strike: a hop back when one is due, else he makes room
    if (d <= v.rules.closeRangeMm) { if (due && self.staminaPm >= 300) { inp.press = Press.Step; inp.stepX = axis(-div(dx * 127, len)); inp.stepZ = axis(-div(dz * 127, len)); } else walk(-1); }
    else if (due && d <= reach) { inp.press = Press.Heavy; this.struckAt = t; this.acted = false; this.at = [he.xMm, he.zMm]; }
    else if (d > (due ? reach : CALM.standMm)) walk(1);
    return inp;
  }
}
