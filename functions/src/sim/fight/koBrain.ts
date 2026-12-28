/**
 * duel-rules-10 CPU: the rules-9 brain (paceBrain.ts PaceCoreBrain) decides first, untouched and on the same per-side stream; this layer
 * then edits its input, drawing from that stream after it, as the rules-9 layer does over the rules-8 brain. First match wins:
 *  0. his habits (HabitReader): a strike he has started after the same moves before is expected again, one roll for each expected strike,
 *     habitBps x how often (a third, two thirds, all of it). It then holds no guard early, guards four ticks before the strike lands or steps
 *     aside, and answers with a HEAVY after a PARRY, else with a LIGHT while he is open. Not while either of the two is rocked;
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
import { CalmPartner } from './calmPartner';
import { axis, FightBrain, FightBrainDriver, FightCoreBrain, FightView } from './brain';
import { Action, FightFighterView, FightInput, FightProfile, FightRng, FightSkill, Guard, Loco, Press } from './contracts';
import { dist, div } from './math';
import { PaceCoreBrain } from './paceBrain';

/** The issued rates (basis points): finish a rocked rival; when rocked, guard / slip a wind-up; step in on a winded rival. Ticks:
 * the breath before the finish. closeBps: dash in instead of walking. habitBps: expect what
 * he does again and again. */
export const KO_LAYER_KEYS = ['finishBps', 'guardBps', 'slipBps', 'pressBps', 'breathTicks', 'closeBps', 'habitBps'] as const;
export type FightKoLayer = { [K in typeof KO_LAYER_KEYS[number]]: number };
/** What a duel-rules-10 issue says about its CPU besides profile and rank. */
/** `calm` = the calm partner fights in the CPU's place (calmPartner.ts): named 1, or not there at all. */
export type FightKoCpu = { ko: FightKoLayer; lesson: number; calm?: 1 };
export function koCpuFromIssue(cpu: { ko?: unknown; lesson?: unknown; calm?: unknown }): FightKoCpu {
  const layer = cpu.ko as FightKoLayer;
  const ok = !!layer && typeof layer === 'object' && Object.keys(layer).length === KO_LAYER_KEYS.length
    && KO_LAYER_KEYS.every(k => Number.isSafeInteger(layer[k]) && layer[k] >= 0 && layer[k] <= 10000);
  if (!ok || (cpu.lesson !== 0 && cpu.lesson !== 1) || ('calm' in cpu && cpu.calm !== 1)) throw new RangeError('invalid_ko_cpu');
  return { ko: { ...layer }, lesson: cpu.lesson, ...(cpu.calm === 1 ? { calm: 1 as const } : {}) };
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

/** The moves a habit is made of (the first four are strikes and equal Move). */
const Seen = { None: 0, Light: 1, Heavy: 2, Special: 3, Charge: 4, Dash: 5, Step: 6, Jump: 7, Feint: 8, Back: 9 } as const;
const KINDS = 10;
/** Two moves further apart than HABIT_GAP ticks are no string. A habit counts one less for each HABIT_FADE ticks it is not shown. */
export const HABIT_GAP = 80, HABIT_FADE = 150, HABIT_MAX = 5;
/** About when a homing dash lands after its start (ticks). */
const HOMING_LANDS = 9;
/** About when a dive out of a jump lands after the jump's start (ticks). */
const DIVE_LANDS = 17;
/**
 * What the CPU remembers of its rival: which move he starts after which, and how long after; both after the last move and after the last
 * two. It knows only what it has seen: the lagged view it is given. The same again counts one more, another move at that place halves it.
 */
export class HabitReader {
  private last = 0; private before = 0; private start = -1000; private key = -1; private fromX = 0; private fromZ = 0;
  private readonly count: number[] = new Array(KINDS * KINDS * KINDS).fill(0);
  private readonly gap: number[] = new Array(KINDS * KINDS * KINDS).fill(0);
  private readonly at: number[] = new Array(KINDS * KINDS * KINDS).fill(0);
  private readonly windUp: number[] = new Array(KINDS * KINDS * KINDS).fill(0);
  /** The rival as perceived now, and where the CPU stands; true on the tick a new move of his is first seen or known for
   * what it is. */
  see(o: FightFighterView, meX: number, meZ: number): boolean {
    let kind: number = Seen.None, id = 0, start = o.tick, windUp = 0;
    if (o.action === Action.Telegraph) { kind = o.move; id = start = o.telegraphStartTick; windUp = o.contactTick - start; }
    else if (o.action === Action.Homing) { kind = Seen.Charge; id = o.paceStart ?? 0; windUp = HOMING_LANDS; }
    else if (o.action === Action.Step) { kind = o.loco === Loco.Dash ? Seen.Dash : Seen.Step; id = o.actionUntilTick; }
    else if (o.action === Action.Jump) { kind = Seen.Jump; id = o.paceStart ?? 0; }
    else if (o.action === Action.FeintRecovery) { kind = Seen.Feint; id = o.actionUntilTick; }
    if (kind === Seen.None) { this.key = -1; return false; }
    const key = id * KINDS + (kind === Seen.Step ? Seen.Dash : kind);   // a dash slows down into a step: one move
    if (key === this.key) {
      // some ticks into a dash it shows which way it goes: away is another move than in
      if (this.last === Seen.Dash && o.tick - this.start === 3 && (o.xMm - this.fromX) * (meX - this.fromX) + (o.zMm - this.fromZ) * (meZ - this.fromZ) < 0) { this.last = Seen.Back; return true; }
      return false;
    }
    this.key = key; this.fromX = o.xMm; this.fromZ = o.zMm;
    const gap = start - this.start;
    if (gap > HABIT_GAP) { this.last = 0; this.before = 0; }
    if (this.last !== 0) { this.learn(0, this.last, kind, gap, windUp, start); if (this.before !== 0) this.learn(this.before, this.last, kind, gap, windUp, start); }
    this.before = this.last; this.last = kind; this.start = start;
    return true;
  }
  private learn(before: number, last: number, kind: number, gap: number, windUp: number, t: number): void {
    const row = (before * KINDS + last) * KINDS;
    for (let k = 1; k < KINDS; k++) {
      const i = row + k, n = this.times(i, t);
      if (k === kind) { this.count[i] = Math.min(HABIT_MAX, n + 1); this.gap[i] = gap; this.windUp[i] = windUp; this.at[i] = t; }
      else if (this.count[i] > 0) { this.count[i] = div(n, 2); this.at[i] = t; }
    }
  }
  private times(i: number, t: number): number { return Math.max(0, this.count[i] - div(t - this.at[i], HABIT_FADE)); }
  /** The strike that usually comes after the moves just seen, at once or after one more move: how often he showed it lately and the tick
   * it lands on. null = no habit. */
  next(): { times: number; contact: number } | null {
    const one = this.after(this.before, this.last);
    // out of a jump there is only the dive: the first one already counts as seen once
    if (this.last === Seen.Jump && (one === null || one.kind === Seen.Heavy)) return one === null ? { times: 1, contact: this.start + DIVE_LANDS } : { times: one.times + 1, contact: this.start + this.gap[one.i] + this.windUp[one.i] };
    if (one === null) return null;
    const at = this.start + this.gap[one.i];
    if (one.kind <= Seen.Charge) return { times: one.times, contact: at + this.windUp[one.i] };
    const two = this.after(this.last, one.kind) ?? (one.kind === Seen.Dash ? this.after(this.last, Seen.Back) : null);
    return two === null || two.kind > Seen.Charge ? null : { times: Math.min(one.times, two.times), contact: at + this.gap[two.i] + this.windUp[two.i] };
  }
  /** What comes most after `last`, and after `before` and `last` together: the two agree = the surer count, they differ = the longer memory. */
  private after(before: number, last: number): { i: number; kind: number; times: number } | null {
    const one = this.most(0, last), two = before !== 0 ? this.most(before, last) : null;
    return two === null ? one : one !== null && one.kind === two.kind ? { ...two, times: Math.max(one.times, two.times) } : two;
  }
  private most(before: number, last: number): { i: number; kind: number; times: number } | null {
    const row = (before * KINDS + last) * KINDS;
    let best = 0, times = 0;
    for (let k = 1; k < KINDS; k++) { const n = this.times(row + k, this.start); if (n > times) { times = n; best = k; } }
    return best === 0 ? null : { i: row + best, kind: best, times };
  }
}

export class KoCoreBrain implements FightBrainDriver {
  private readonly inner = new PaceCoreBrain();
  private lag = 0;
  private seenRock = -1; private finish = false;
  private seenWindUp = -1; private slipAt = -1; private guardUntil = -1;
  private seenWinded = false; private press = false;
  private taught = false; private fedAt = -1000;
  private habits = new HabitReader(); private readFrom = -1; private readUntil = -1; private readSlip = false; private readAt = -1000;
  constructor(private readonly cpu: FightKoCpu) {}
  get brain(): FightBrain | null { return this.inner.brain; }

  begin(side: number, profile: FightProfile | null, skill: FightSkill | null): void {
    this.inner.begin(side, profile, skill);
    this.lag = skill?.reactionTicks ?? 0;
    this.seenRock = -1; this.finish = false; this.seenWindUp = -1; this.slipAt = -1; this.guardUntil = -1; this.seenWinded = false; this.press = false;
    this.taught = false; this.fedAt = -1000;
    this.habits = new HabitReader(); this.readFrom = -1; this.readUntil = -1; this.readSlip = false; this.readAt = -1000;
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

    // 0. his habits: the same strike after the same move, seen again and again, is expected the next time (the oftener, the likelier)
    if (L.habitBps > 0 && this.habits.see(seen, self.xMm, self.zMm)) {
      const h = this.habits.next();
      // one decision for one expected strike: a move that only confirms it changes nothing
      if (!h || h.contact - 4 !== this.readFrom) {
        this.readFrom = -1; this.readUntil = -1;
        if (h && rolls(div(L.habitBps * Math.min(3, h.times), 3))) { this.readFrom = h.contact - 4; this.readUntil = h.contact + 5; this.readSlip = rolls(L.slipBps); }
      }
    }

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

    // 2b. the expected strike: guard late (or step aside) for it, and answer it: a HEAVY after a PARRY or a slip, else a LIGHT while he is open
    const near = v.selfDef.reachLightMm + (v.selfDef.reachLightMm <= v.rules.closeKitReachMm ? v.rules.closeKitLungeMm : core.pace.lungeLightMm);
    if (now.rockedUntil! <= t) {
      const open = now.action === Action.Recovery && now.punishableUntil > t;
      if (t < this.readFrom) inp.guard = false;   // a guard held early is no PARRY
      if (t <= this.readUntil && t >= this.readFrom) {
        if (open) this.readUntil = -1;   // it has come
        else if (!this.readSlip) { this.readAt = t; clear(); inp.guard = !core.guardLocked(v.side); return inp; }
        else if (free) { this.readAt = t; this.readUntil = -1; clear(); inp.press = Press.Step; inp.stepX = axis(-uz); inp.stepZ = axis(ux); return inp; }
      }
      if (t - this.readAt <= 20 && me.action !== Action.Stun) {
        const won = self.counterWindowUntil > t, heavy = won && d > v.rules.closeRangeMm && d <= reach;
        if (heavy || (d <= near && (won || (open && now.punishableUntil > t + core.tempo!.lightTelegraphTicks)))) {
          clear();
          if (free) { inp.press = heavy ? Press.Heavy : Press.Light; this.readAt = -1000; }
          return inp;
        }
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
    if (L.closeBps > 0 && free && !inp.guard && inp.press === Press.None && d > near && !self.winded && self.staminaPm >= CLOSE_MIN_STA && inp.moveX * ux + inp.moveZ * uz > 64 * 127
      && now.action !== Action.Knockdown && rolls(L.closeBps)) { inp.press = Press.Dash; inp.stepX = axis(ux); inp.stepZ = axis(uz); if (inp.stepX === 0 && inp.stepZ === 0) inp.stepX = 1; }
    return wait();
  }
}

/** The CPU driver for an issued fight: the rules-10 layer when the core runs the ko block (or the calm partner, when the issue names him), the rules-9 brain on the pace block, else the
 * rules-8 brain. */
export function cpuBrainForIssue(tempo: { pace?: unknown; ko?: unknown } | null, cpu: { ko?: unknown; lesson?: unknown; calm?: unknown }): FightBrainDriver & { brain: FightBrain | null } {
  if (tempo?.ko) {
    const ko = koCpuFromIssue(cpu);
    return ko.calm ? new CalmPartner() : new KoCoreBrain(ko);
  }
  return tempo?.pace ? new PaceCoreBrain() : new FightCoreBrain();
}
