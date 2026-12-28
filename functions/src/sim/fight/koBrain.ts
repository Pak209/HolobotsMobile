/**
 * duel-rules-10 CPU: the rules-9 brain (paceBrain.ts PaceCoreBrain) decides first, untouched and on the same per-side stream; this layer
 * then edits its input, drawing from that stream after it, as the rules-9 layer does over the rules-8 brain. First match wins:
 *  1. it is rocked: no strikes; it backs away with the guard down, and rolls once per wind-up it perceives: slip it (a side step four
 *     ticks before contact), else hold the guard until two ticks after contact;
 *  2. the rival is rocked: for breathTicks from the rock it starts no HEAVY and no SPECIAL. As perceived (and still so): one roll per
 *     rock; if it goes, it walks to HEAVY reach, steps out of CLOSE and, after the breath, throws the SPECIAL if lit and in reach, else
 *     the HEAVY;
 *  3. the teaching beat (a lesson fight): from tick KO_LESSON_FROM one plain HEAVY every KO_LESSON_GAP ticks until the rival opened a
 *     counter window in this fight, never at a rocked one (the lesson would be the knockout);
 *  4. the rival is winded (as perceived): one roll per spell; if it goes, it throws a HEAVY when free and in reach;
 *  5. out of reach of its LIGHT and on its way in, with breath: a ground dash at the rival instead of the walk (closeBps, each tick).
 * "Perceives" is the issued reaction lag. The rates are issued data (the issue's cpu.ko: basis points, the breath in ticks), so a server may change them
 * without a new brain. Integer only (dist / div), like every brain here.
 */
import { axis, FightBrain, FightBrainDriver, FightCoreBrain, FightView } from './brain';
import { Action, FightFighterView, FightInput, FightProfile, FightRng, FightSkill, Guard, Press } from './contracts';
import { dist, div } from './math';
import { PaceCoreBrain } from './paceBrain';

/** The issued rates (basis points): finish a rocked rival; when rocked, guard / slip a wind-up; step in on a winded rival. Ticks:
 * the breath before the finish. closeBps: dash in instead of walking. */
export const KO_LAYER_KEYS = ['finishBps', 'guardBps', 'slipBps', 'pressBps', 'breathTicks', 'closeBps'] as const;
export type FightKoLayer = { [K in typeof KO_LAYER_KEYS[number]]: number };
/** What a duel-rules-10 issue says about its CPU besides profile and rank. */
export type FightKoCpu = { ko: FightKoLayer; lesson: number };
export function koCpuFromIssue(cpu: { ko?: unknown; lesson?: unknown }): FightKoCpu {
  const layer = cpu.ko as FightKoLayer;
  const ok = !!layer && typeof layer === 'object' && Object.keys(layer).length === KO_LAYER_KEYS.length
    && KO_LAYER_KEYS.every(k => Number.isSafeInteger(layer[k]) && layer[k] >= 0 && layer[k] <= 10000);
  if (!ok || (cpu.lesson !== 0 && cpu.lesson !== 1)) throw new RangeError('invalid_ko_cpu');
  return { ko: { ...layer }, lesson: cpu.lesson };
}

export const KO_LESSON_FROM = 75, KO_LESSON_GAP = 120;
/** Below this stamina the CPU starts no HEAVY of its own accord (per mille). */
const HEAVY_MIN_STA = 300;
/** Below this stamina it walks in and does not dash (per mille). */
const CLOSE_MIN_STA = 400;

/** The rules-9 brain weighs stamina against a full 1000: it is shown the share of the fighter's own tank. */
function tankShare(v: FightFighterView): FightFighterView {
  return v.staMax !== undefined && v.staMax < 1000 ? { ...v, staminaPm: Math.min(1000, div(v.staminaPm * 1000, v.staMax)) } : v;
}
class TankView extends FightView {
  get self(): FightFighterView { return tankShare(super.self); }
  opponent(lag: number): FightFighterView { return tankShare(super.opponent(lag)); }
}

export class KoCoreBrain implements FightBrainDriver {
  private readonly inner = new PaceCoreBrain();
  private lag = 0;
  private seenRock = -1; private finish = false;
  private seenWindUp = -1; private slipAt = -1; private guardUntil = -1;
  private seenWinded = false; private press = false;
  private taught = false; private fedAt = -1000;
  constructor(private readonly cpu: FightKoCpu) {}
  get brain(): FightBrain | null { return this.inner.brain; }

  begin(side: number, profile: FightProfile | null, skill: FightSkill | null): void {
    this.inner.begin(side, profile, skill);
    this.lag = skill?.reactionTicks ?? 0;
    this.seenRock = -1; this.finish = false; this.seenWindUp = -1; this.slipAt = -1; this.guardUntil = -1; this.seenWinded = false; this.press = false;
    this.taught = false; this.fedAt = -1000;
  }

  decide(v: FightView, rng: FightRng): FightInput {
    const core = v.core;
    if (!core.ko || !core.pace) throw new RangeError('ko_brain_without_ko');
    const inp = this.inner.decide(new TankView(core, v.side), rng);
    const rolls = (bps: number) => rng.below(10000) < bps;
    const t = v.tick + 1, d = v.distanceMm, me = core.F[v.side], self = v.self, seen = v.opponent(this.lag), now = v.opponent(0), L = this.cpu.ko;
    const dx = now.xMm - self.xMm, dz = now.zMm - self.zMm, len = Math.max(1, dist(dx, dz)), ux = div(dx * 127, len), uz = div(dz * 127, len);
    const free = me.action === Action.Idle && me.guard === Guard.Down;
    const reach = v.selfDef.reachHeavyMm + core.pace.lungeHeavyMm - 200;
    const walk = (way: 1 | -1) => { inp.moveX = axis(way * ux); inp.moveZ = axis(way * uz); };
    const clear = () => { inp.guard = false; inp.press = Press.None; inp.stepX = 0; inp.stepZ = 0; inp.specialTier = 0; };

    // 1. rocked: stay alive
    if (self.rockedUntil! > t) {
      const strikes = inp.press === Press.Light || inp.press === Press.Heavy || inp.press === Press.Special || inp.press === Press.Shove || inp.press === Press.Feint || inp.press === Press.Dash || inp.press === Press.Jump;
      if (strikes) clear(); else inp.guard = false;
      walk(-1);
      if (seen.action === Action.Telegraph && seen.telegraphStartTick !== this.seenWindUp) {
        this.seenWindUp = seen.telegraphStartTick; this.slipAt = -1; this.guardUntil = -1;
        if (rolls(L.slipBps)) this.slipAt = seen.contactTick - 4;
        else if (rolls(L.guardBps)) this.guardUntil = seen.contactTick + 2;
      }
      if (this.guardUntil >= 0) { if (t <= this.guardUntil) inp.guard = !core.guardLocked(v.side); else this.guardUntil = -1; }
      if (this.slipAt >= 0 && t >= this.slipAt) { inp.press = Press.Step; inp.stepX = axis(-uz); inp.stepZ = axis(ux); inp.specialTier = 0; this.slipAt = -1; }
      return inp;
    }
    this.slipAt = -1; this.guardUntil = -1;

    // 2. the rival is rocked: a breath first (no HEAVY, no SPECIAL), then go for the finish, or not
    const breath = now.rockedUntil! > t && t < now.rockStart! + L.breathTicks;
    const wait = () => { if (breath && (inp.press === Press.Heavy || inp.press === Press.Special)) { inp.press = Press.None; inp.specialTier = 0; } return inp; };
    if (seen.rockedUntil! > seen.tick && now.rockedUntil! > t) {
      if (seen.rockStart !== this.seenRock) { this.seenRock = seen.rockStart!; this.finish = rolls(L.finishBps); }
      if (this.finish) {
        clear();
        if (d > reach) walk(1);
        else if (free) {
          if (d <= v.rules.closeRangeMm) walk(-1);
          else if (self.sync >= v.rules.specialHalfSync && d <= v.selfDef.reachSpecialMm) { inp.press = Press.Special; inp.specialTier = self.sync >= v.rules.specialFullSync ? 2 : 1; }
          else inp.press = Press.Heavy;
        }
        return wait();
      }
    }

    // 3. the teaching beat: one slow strike to guard against, again and again, never feinted and never followed up
    if (this.cpu.lesson === 1 && !this.taught) {
      if (now.counterWindowUntil > t) this.taught = true;
      else if (now.rockedUntil! <= t && t >= KO_LESSON_FROM && t - this.fedAt >= KO_LESSON_GAP && free && self.staminaPm >= HEAVY_MIN_STA) {
        clear();
        if (d > reach) walk(1);
        else if (d <= v.rules.closeRangeMm) walk(-1);
        else { inp.press = Press.Heavy; this.fedAt = t; }
        return inp;
      }
    }

    // 4. the rival is winded: step in with a HEAVY
    if (seen.winded && !this.seenWinded) this.press = rolls(L.pressBps);
    this.seenWinded = seen.winded === true;
    if (seen.winded && this.press && free && !inp.guard && inp.press === Press.None && self.staminaPm >= HEAVY_MIN_STA && d > v.rules.closeRangeMm && d <= reach) inp.press = Press.Heavy;

    // 5. out of reach and on its way in: a dash instead of the walk
    const near = v.selfDef.reachLightMm + (v.selfDef.reachLightMm <= v.rules.closeKitReachMm ? v.rules.closeKitLungeMm : core.pace.lungeLightMm);
    if (L.closeBps > 0 && free && !inp.guard && inp.press === Press.None && d > near && !self.winded && self.staminaPm >= CLOSE_MIN_STA && inp.moveX * ux + inp.moveZ * uz > 64 * 127
      && now.action !== Action.Knockdown && rolls(L.closeBps)) { inp.press = Press.Dash; inp.stepX = axis(ux); inp.stepZ = axis(uz); if (inp.stepX === 0 && inp.stepZ === 0) inp.stepX = 1; }
    return wait();
  }
}

/** The CPU driver for an issued fight: the rules-10 layer when the core runs the ko block, the rules-9 brain on the pace block, else the
 * rules-8 brain. */
export function cpuBrainForIssue(tempo: { pace?: unknown; ko?: unknown } | null, cpu: { ko?: unknown; lesson?: unknown }): FightBrainDriver & { brain: FightBrain | null } {
  return tempo?.ko ? new KoCoreBrain(koCpuFromIssue(cpu)) : tempo?.pace ? new PaceCoreBrain() : new FightCoreBrain();
}
