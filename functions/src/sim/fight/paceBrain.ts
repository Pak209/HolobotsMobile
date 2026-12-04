/**
 * duel-rules-9 TEST BED CPU (pokken-pace S1+S2, owner 2026-11-13; POKKEN_PACE_RULES9_PLAN.md). Lite offline practice only.
 *
 * The rules-8 brain (brain.ts FightBrain / FightCoreBrain) is untouched and still decides everything it knows (spacing, guard,
 * strings, punishes, SYNC spend, stamina economy): this driver feeds it the rules-9 numbers (dodge distance, step-ins) and a view
 * that names the new actions in its own words (a homing dash reads as a burst, launched / knocked down / getting up as staggered),
 * then layers the pace verbs on top of its decision, drawing from the same per-side rng AFTER it (so the stream stays a pure
 * function of the issue, as the local replay needs):
 *  - homing dash when the rival is in a punishable recovery, or more than 3 m away with stamina >= 300 (never winded);
 *  - a sidestep against a homing dash it can perceive within its reaction lag (once per dash, chance by rank), timed for when the
 *    dash it SEES is about half a dodge from contact (a late perceiver dodges late or not at all); else sometimes a guard;
 *  - circling with ground-dash bursts at mid range, and the forward burst-in becomes a forward dash;
 *  - one follow-up on a launched rival; no strikes into a knocked-down or get-up-invulnerable rival;
 *  - knocked down: roll (stick held) or a plain get-up, chosen once per knockdown by rank;
 *  - after its own HIT, sometimes a dash-cancel back out (rank).
 * Per-bot personality (PACE_PERSONALITY): HARE and ACE dash the most, KUMA and GAMA the least. Not issued yet: S5 must move these
 * tables into the issue (or pin them) before a server replays rules-9 fights.
 * S4 jumps (only with the jump block; without it nothing below is rolled, so the stream is the S1-S3 test bed's exactly):
 *  - jumps straight up over a homing dash it perceives coming (once per dash, chance by rank x jump personality), before the
 *    sidestep / guard roll;
 *  - jumps at the rival over a slow HEAVY it perceives winding up, timed so the heavy's contact meets it near the top of the jump
 *    (once per heavy, chance by rank x personality);
 *  - in the air: a dive strike when the rival is within dive reach on the way down (once per jump, by rank), else sometimes an air
 *    dash at the rival from the top of the jump;
 *  - no light-class strikes into a rival it sees above the light miss height.
 * Per-bot jump personality (PACE_JUMP_PERSONALITY): HARE, ACE and ERA jump the most, KUMA and GAMA the least. The perception is the
 * same lagged view as every other pace verb (the issued reaction ticks): no extra knowledge, no extra SYNC.
 */
import { Act, AiKit, AiObs, AiPress, AiRules, AiView, axis, ECON_REACTION_TICKS, FightBrain, FightBrainDriver, FightCoreBrain, FightView, kitOf, mapView, Phase, rankIndex } from './brain';
import { Action, FightFighterView, FightInput, FightProfile, FightRng, FightSkill, Guard, idleInput, JumpStage, Move, PHASE_DUEL, Press } from './contracts';
import { dist, div } from './math';
import { brainFromIssued, skillFromIssued } from './profiles';
import { FightFighterDef, FightPaceRules, FightRules, FightSigMove } from './rules';

/** Per-bot pace personality: dash = ground-dash bursts (relative, bps), homing = homing-dash appetite (bps). */
export const PACE_PERSONALITY: Readonly<Record<string, { dash: number; homing: number }>> = Object.freeze({
  hare: { dash: 9500, homing: 7500 }, ace: { dash: 9000, homing: 7000 }, kurai: { dash: 7500, homing: 6000 }, wolf: { dash: 7000, homing: 6500 },
  tsuin: { dash: 6500, homing: 5500 }, tora: { dash: 6000, homing: 7000 }, jusan: { dash: 6000, homing: 6000 }, era: { dash: 6000, homing: 4000 },
  shadow: { dash: 5500, homing: 5000 }, ken: { dash: 5000, homing: 5000 }, wake: { dash: 3500, homing: 4000 }, kuma: { dash: 2500, homing: 3000 },
  gama: { dash: 2500, homing: 2500 }, beast_bruiser: { dash: 2000, homing: 3000 },
});
const DEFAULT_PERSONALITY = { dash: 5000, homing: 5000 };
/** S4: per-bot jump appetite (bps, relative: 7000 = the rank table as is). */
export const PACE_JUMP_PERSONALITY: Readonly<Record<string, number>> = Object.freeze({
  hare: 9500, ace: 9000, era: 8500, kurai: 6500, tsuin: 6500, wolf: 6000, tora: 5500, shadow: 5500, ken: 5000, jusan: 4500, wake: 4000,
  kuma: 2000, gama: 2000, beast_bruiser: 1500,
});
const DEFAULT_JUMP = 5000;
/** S4, by rank (Rookie .. Legendary): jump over a perceived homing dash; jump over a perceived slow heavy; dive when in reach. */
export const PACE_JUMP_HOMING_BPS: readonly number[] = [800, 1600, 2600, 3200, 2800, 3200];
export const PACE_JUMP_HEAVY_BPS: readonly number[] = [400, 800, 1300, 1800, 1500, 1800];   // bench 2026-11-16: 4200 at the top cost an aggressive player 25-30 points
export const PACE_DIVE_BPS: readonly number[] = [3000, 4000, 5000, 5500, 4000, 4500];
export const PACE_AIRDASH_BPS: readonly number[] = [1000, 1500, 2000, 2500, 3000, 3500];
/** By rank (Rookie .. Legendary). */
export const PACE_SIDESTEP_HOMING_BPS: readonly number[] = [1500, 3000, 4500, 6000, 7500, 8500];
/** When the sidestep roll fails: the chance it holds GUARD against the homing dash instead (a block leaves the homer punishable). */
export const PACE_HOMING_GUARD_BPS: readonly number[] = [1500, 2500, 4000, 5500, 7000, 8000];   // build 62: softened homing vs CPU
export const PACE_ROLL_BPS: readonly number[] = [2000, 3500, 5000, 6500, 8000, 9000];
export const PACE_JUGGLE_BPS: readonly number[] = [3000, 4500, 6000, 7500, 8500, 9500];
export const PACE_HOMING_PUNISH_BPS: readonly number[] = [1000, 2000, 3000, 4500, 6000, 7500];
export const PACE_HIT_CANCEL_BPS: readonly number[] = [0, 0, 1000, 2000, 3000, 4000];
export const PACE_RANK_PM: readonly number[] = [600, 750, 900, 1000, 1100, 1200];
/** Homing appetite needs this much stamina (x100 brain units: 300 per mille) and this much distance when not punishing. */
export const PACE_HOMING_MIN_STA = 30000, PACE_HOMING_FAR_MM = 3000;

const THINK_EVERY = 3;
const roll = (rng: FightRng, bps: number) => bps > 0 && (bps >= 10000 || rng.below(10000) < bps);

/** The rules-9 view for the rules-8 brain: the new actions in its words. */
export function mapPaceView(v: FightFighterView): AiView {
  const a = mapView(v);
  if (v.action === Action.Homing || v.action === Action.Jump) a.act = Act.Burst;   // S4: a jump reads as a burst (moving, no strike)
  else if (v.action === Action.Launched || v.action === Action.Knockdown || v.action === Action.GetUp) a.act = Act.Stagger;
  return a;
}

/** The kit with the rules-9 step-ins (what the brain's reach estimates use). */
export function paceKitOf(d: FightFighterDef, r: FightRules, P: FightPaceRules, sig: FightSigMove | null = null): AiKit {
  const k = kitOf(d, r);
  k.lightLungeMm = d.reachLightMm <= r.closeKitReachMm ? r.closeKitLungeMm : P.lungeLightMm;
  k.heavyLungeMm = Math.max(0, d.reachHeavyMm - d.reachLightMm) + P.lungeHeavyMm;
  // Signature Specials: an equipped move's reach and step-in are what its SPECIAL I reaches (null = the standard Special, as before)
  k.specialLungeMm = sig ? Math.max(0, sig.reachMm - d.reachLightMm) + sig.lungeMm : Math.max(0, d.reachSpecialMm - d.reachLightMm) + P.lungeSpecialMm;
  return k;
}

export class PaceCoreBrain implements FightBrainDriver {
  private inner: FightBrain | null = null;
  private aiRules!: AiRules;
  private side = 0;
  private profile: FightProfile | null = null;
  private skill: FightSkill | null = null;
  private rank = 2;
  private lag = 6;
  private pers = DEFAULT_PERSONALITY;
  private seenHoming = -1; private homingGuardUntil = -1; private seenRecovery = -1; private seenLaunch = -1; private knockdownAt = -1; private rollPick = false; private seenHit = -1;
  private circleDir = 1;
  private jumpPers = DEFAULT_JUMP; private seenHeavy = -1; private airPlan = -1; private seenHomingJump = -1;
  /** Pace verbs pressed (practiceSim reads them). */
  readonly stats = { dashes: 0, homings: 0, sidesteps: 0, juggles: 0, rolls: 0, jumps: 0, dives: 0, airDashes: 0 };
  get brain(): FightBrain | null { return this.inner; }

  begin(side: number, profile: FightProfile | null, skill: FightSkill | null): void {
    this.side = side; this.profile = profile; this.skill = skill; this.inner = null;
  }

  private init(v: FightView): void {
    const R = v.rules, me = v.selfDef, P = v.core.pace!;
    this.aiRules = {
      lightCost: R.costLightPm * 100, heavyCost: R.costHeavyPm * 100, specialCost: R.costSpecialPm * 100, feintCost: R.costFeintPm * 100,
      stepCost: R.costStepPm * 100, burstCost: R.costBurstPm * 100, shoveCost: R.costShovePm * 100,
      openerTelegraphTicks: R.telegraphTicks, chainTelegraphTicks: R.chainTelegraphTicks, feintWindowTicks: R.feintWindowTicks,
      guardRaiseTicks: R.guardRaiseTicks, perfectGuardTicks: R.perfectGuardTicks, breakLine: R.breakLinePm * 100,
      closeRangeMm: R.closeRangeMm, edgeBandMm: R.edgeBandMm, minGapMm: R.minGapMm, stepMm: P.dodgeBackMm, burstMm: me.forwardJumpMm,
      escapeCost: R.costEscapePm * 100, chargeCost: (R.costLightPm + R.costChargeDashPm) * 100, chargeMaxStartMm: R.minGapMm + R.chargeDashMm,
      shoveOnHeavyInClose: R.shoveOnHeavyInClose !== 0, specialHalfSync: R.specialHalfSync, specialFullSync: R.specialFullSync,
      regenOut: R.regenOutPmPerSec * 100, regenEdge: R.regenEdgePmPerSec * 100, regenExchange: R.regenExchangePmPerSec * 100, regenClose: R.regenClosePmPerSec * 100,
    };
    const T = v.core.tempo;
    if (T) { this.aiRules.openerTelegraphTicks = T.lightTelegraphTicks; this.aiRules.chainTelegraphTicks = Math.min(R.chainTelegraphTicks, T.lightTelegraphTicks); }
    if (!this.profile || !this.skill) throw new RangeError('brain_unissued');
    this.inner = new FightBrain(brainFromIssued(this.profile), skillFromIssued(this.skill), this.aiRules);
    this.rank = rankIndex(this.skill.rank);
    // the pace layer perceives with the issued reaction (practice ranks: 20 .. 3 ticks), as the rules-8 brain's rank lag would
    this.lag = Math.max(1, Math.min(31, this.skill.reactionTicks || ECON_REACTION_TICKS[this.rank]));
    this.pers = PACE_PERSONALITY[this.profile.id] ?? DEFAULT_PERSONALITY;
    this.jumpPers = PACE_JUMP_PERSONALITY[this.profile.id] ?? DEFAULT_JUMP;
  }

  decide(v: FightView, rng: FightRng): FightInput {
    if (!v.core.pace) throw new RangeError('pace_brain_without_pace');
    if (!this.inner) this.init(v);
    const P = v.core.pace, core = v.core, side = this.side;
    const self = v.self, opp = v.opponent(0);
    const t = v.tick + 1, d = v.distanceMm, Rr = v.rangeRMm, ar = this.aiRules;
    const phase = v.exchangeActive ? (d <= ar.closeRangeMm ? Phase.Close : Phase.Exchange)
      : d <= ar.closeRangeMm ? Phase.Close : d > Rr + ar.edgeBandMm ? Phase.Out : Phase.Edge;
    const obs: AiObs = {
      tick: t, side, self: mapPaceView(self), opponent: mapPaceView(opp), selfKit: paceKitOf(v.selfDef, v.rules, P, core.F[side].sig), opponentKit: paceKitOf(v.opponentDef, v.rules, P, core.F[1 - side].sig),
      selfTagged: core.tagged(side), syncSpend: core.attrs !== null,
      econ: core.tempo?.stamina ? { winded: core.winded(side), windRegen: core.tempo.stamina.windRegenPmPerSec * 100, windExit: core.tempo.stamina.windExitPm * 100 } : undefined,
      phase, exchangeTicks: v.exchangeActive ? t - v.exchangeStartTick : 0, pairReachMm: Rr, ringRadiusMm: v.rules.ringRadiusMm,
    };
    const it = this.inner!.think(obs, rng);
    const inp = idleInput();
    inp.moveX = axis(it.moveX); inp.moveZ = axis(it.moveZ); inp.guard = it.guard && !core.guardLocked(side);
    switch (it.press) {
      case AiPress.Strike: inp.press = Press.Light; break;
      case AiPress.Heavy: inp.press = Press.Heavy; break;
      case AiPress.Finisher: inp.press = Press.Special; inp.specialTier = self.sync >= v.rules.specialFullSync ? 2 : 1; break;
      case AiPress.Feint: inp.press = Press.Feint; break;
      case AiPress.Step: inp.press = Press.Step; inp.stepX = axis(it.stepX); inp.stepZ = axis(it.stepZ); break;
      case AiPress.Shove: inp.press = Press.Shove; break;
      case AiPress.Disengage: inp.press = Press.Disengage; break;
      case AiPress.Escape: inp.press = Press.DoubleTap; inp.stepX = axis(it.stepX); inp.stepZ = axis(it.stepZ); break;
    }
    this.layer(v, rng, inp, P, t, d);
    return inp;
  }

  /** The pace verbs on top of the rules-8 decision (draws only after it). */
  private layer(v: FightView, rng: FightRng, inp: FightInput, P: FightPaceRules, t: number, d: number): void {
    const core = v.core, side = this.side, me = core.F[side], self = v.self;
    const o = v.opponent(Math.max(0, this.lag - 1));   // perceived rival
    const ox = o.xMm - self.xMm, oz = o.zMm - self.zMm, od = Math.max(1, dist(ox, oz));
    const ux = div(ox * 127, od), uz = div(oz * 127, od);
    const think = t % THINK_EVERY === 0;
    const free = self.action === Action.Idle && self.guard === Guard.Down;
    const strike = inp.press === Press.Light || inp.press === Press.Heavy || inp.press === Press.Special;
    const sta = self.staminaPm;
    const J = core.jump;
    // S4: in the air the pace layer decides alone (the dive or the air dash; nothing else has a rule up there)
    if (J && (self.action === Action.Jump || me.jumpDive)) { this.air(v, rng, inp, J, o, od, ux, uz, t); return; }
    // S4: no light-class strike into a rival it sees above the light miss height (it would go under)
    if (J && inp.press === Press.Light && (o.heightMm ?? 0) > J.lightMissAboveMm) inp.press = Press.None;

    // knocked down: roll (stick held at the get-up) or a plain get-up, chosen once per knockdown
    if (self.action === Action.Knockdown) {
      if (this.knockdownAt !== self.actionUntilTick) { this.knockdownAt = self.actionUntilTick; this.rollPick = roll(rng, PACE_ROLL_BPS[this.rank]); if (this.rollPick) this.stats.rolls++; }
      inp.press = Press.None; inp.guard = false;
      if (this.rollPick) { inp.moveX = axis(-uz * this.circleDir - div(ux, 2)); inp.moveZ = axis(ux * this.circleDir - div(uz, 2)); }
      else { inp.moveX = 0; inp.moveZ = 0; }
      return;
    }
    // no strikes into a body that cannot be hit (knocked down / get-up invulnerable, as perceived)
    const untouchable = o.action === Action.Knockdown || (o.action === Action.GetUp && (o.invulnUntil ?? 0) > t);
    if (untouchable && strike) inp.press = Press.None;

    // S4: a homing dash it perceives coming in: jump straight up over it, timed to be above the light miss height at contact
    if (J && free && o.action === Action.Homing && (o.paceStart ?? -1) !== this.seenHomingJump && (o.paceStart ?? -1) !== this.seenHoming && !core.winded(side) && sta >= J.costJumpPm + 100
      && od <= v.rules.chargeReachMm + P.homingMmPerTick * (J.jumpSquatTicks + jumpRiseTicks(J, J.lightMissAboveMm) + 2)) {
      this.seenHomingJump = o.paceStart ?? -1;   // one jump roll per dash; the sidestep / guard roll below keeps its own chance
      if (roll(rng, div(PACE_JUMP_HOMING_BPS[this.rank] * this.jumpPers, 7000))) { this.seenHoming = o.paceStart ?? -1; this.jump(inp, 0, 0); return; }
    }
    // S4: a slow HEAVY it perceives winding up at it: jump at the rival so the contact meets it near the top of the jump
    if (J && free && o.action === Action.Telegraph && o.move === Move.Heavy && o.telegraphStartTick !== this.seenHeavy && !core.winded(side) && sta >= J.costJumpPm + 100) {
      const toContact = o.contactTick - t, lo = J.jumpSquatTicks + jumpRiseTicks(J, J.heavyMissAboveMm), hi = J.jumpSquatTicks + J.jumpTicks - jumpRiseTicks(J, J.heavyMissAboveMm);
      const reach = v.opponentDef.reachHeavyMm + P.lungeHeavyMm;
      if (toContact >= lo && toContact <= hi && od <= reach + 400) {
        this.seenHeavy = o.telegraphStartTick;
        if (roll(rng, div(PACE_JUMP_HEAVY_BPS[this.rank] * this.jumpPers, 7000))) { this.jump(inp, ux, uz); return; }
      }
    }
    // a homing dash it can see coming: once the dash it perceives is about half a dodge from contact, sidestep it (else maybe guard)
    if (o.action === Action.Homing && (o.paceStart ?? -1) !== this.seenHoming && od <= v.rules.chargeReachMm + P.homingMmPerTick * Math.max(1, div(P.dodgeSideTicks, 2))) {
      this.seenHoming = o.paceStart ?? -1;
      if (free && roll(rng, PACE_SIDESTEP_HOMING_BPS[this.rank])) {
        inp.press = Press.Step; inp.stepX = axis(-uz * this.circleDir); inp.stepZ = axis(ux * this.circleDir); inp.guard = false;
        this.stats.sidesteps++; return;
      }
      if (roll(rng, PACE_HOMING_GUARD_BPS[this.rank])) this.homingGuardUntil = t + 12;
    }
    if (t <= this.homingGuardUntil && (o.action === Action.Homing || o.action === Action.Telegraph) && !core.guardLocked(side)) { inp.guard = true; inp.press = Press.None; return; }
    // one follow-up on a launched rival
    if (o.action === Action.Launched && (o.paceStart ?? -1) !== this.seenLaunch && (o.juggles ?? 0) === 0 && free) {
      const reach = v.selfDef.reachLightMm + paceKitOf(v.selfDef, v.rules, P).lightLungeMm;
      if (d <= reach) {
        this.seenLaunch = o.paceStart ?? -1;
        if (roll(rng, PACE_JUGGLE_BPS[this.rank])) { inp.press = Press.Light; inp.guard = false; this.stats.juggles++; return; }
      }
    }
    // after its own hit: sometimes a dash-cancel back out of the recovery
    if (self.action === Action.Recovery && self.punishableUntil <= t && core.F[side].atkMove !== 0 && me.actionUntil !== this.seenHit && P.hitCancelDash !== 0) {
      this.seenHit = me.actionUntil;
      if (sta >= P.costDashPm + 250 && roll(rng, PACE_HIT_CANCEL_BPS[this.rank])) {
        inp.press = Press.Dash; inp.stepX = axis(-ux - uz * this.circleDir); inp.stepZ = axis(-uz + ux * this.circleDir); inp.guard = false;
        this.stats.dashes++; return;
      }
    }
    if (!free || inp.guard || core.winded(side)) return;
    // S3 phases: the DUEL phase is the close game (no homing, no circling dash bursts; the rules-8 decision above stands)
    if (core.phaseRules && core.phase === PHASE_DUEL) return;
    const pm = PACE_RANK_PM[this.rank];
    // homing dash: punish a recovery it perceives, or close a long gap
    const punishable = o.action === Action.Recovery && o.punishableUntil > t;
    if (!strike && sta * 100 >= PACE_HOMING_MIN_STA && sta >= P.costHomingPm + 150) {
      if (punishable && o.actionUntilTick !== this.seenRecovery && d <= P.homingMmPerTick * P.homingMaxTicks + v.rules.chargeReachMm) {
        this.seenRecovery = o.actionUntilTick;
        if (roll(rng, div(PACE_HOMING_PUNISH_BPS[this.rank] * this.pers.homing, 7000))) { this.homing(inp); return; }
      } else if (think && d > PACE_HOMING_FAR_MM && !punishable && roll(rng, div(div(this.pers.homing * 4, 100) * pm, 1000))) { this.homing(inp); return; }
    }
    // the forward burst-in becomes a forward ground dash; mid-range circling with dash bursts
    if (inp.press === Press.Step && inp.stepX * ux + inp.stepZ * uz > 0 && sta >= P.costDashPm + 200 && roll(rng, this.pers.dash)) {
      inp.press = Press.Dash; this.stats.dashes++; return;
    }
    if (think && inp.press === Press.None && d >= 2500 && d <= 6500 && sta >= 400) {
      if (roll(rng, 120)) this.circleDir = -this.circleDir;
      if (roll(rng, div(div(this.pers.dash * 6, 100) * pm, 1000))) {
        const fwd = d > 4500 ? 60 : d < 3200 ? -60 : 0;
        inp.press = Press.Dash; inp.stepX = axis(-uz * this.circleDir + div(ux * fwd, 127)); inp.stepZ = axis(ux * this.circleDir + div(uz * fwd, 127));
        if (inp.stepX === 0 && inp.stepZ === 0) inp.stepX = 1;
        this.stats.dashes++;
      }
    }
  }

  /** S4: in the air. The dive when the perceived rival is within dive reach on the way down (once per jump, by rank); else, near the
   * top, sometimes the air dash at it. */
  private air(v: FightView, rng: FightRng, inp: FightInput, J: NonNullable<FightView['core']['jump']>, o: FightFighterView, od: number, ux: number, uz: number, t: number): void {
    const me = v.core.F[this.side];
    inp.press = Press.None; inp.guard = false; inp.moveX = 0; inp.moveZ = 0; inp.stepX = 0; inp.stepZ = 0; inp.specialTier = 0;
    if (me.action !== Action.Jump || me.jumpStage !== JumpStage.Air) return;
    if (this.airPlan === me.paceStart) return;   // decided for this jump
    const falling = me.jumpClock >= div(J.jumpTicks, 2), reach = v.selfDef.reachHeavyMm + J.diveLungeMm;
    if (falling && me.jumpH >= J.diveMinHeightMm && od <= reach && (o.heightMm ?? 0) <= J.passOverMm) {
      this.airPlan = me.paceStart;
      if (roll(rng, PACE_DIVE_BPS[this.rank]) && me.sta >= v.rules.costHeavyPm) { inp.press = Press.Heavy; this.stats.dives++; }
      return;
    }
    if (!me.jumpAirDash && me.jumpClock === div(J.jumpTicks, 2) && od > reach + 600 && me.sta >= J.costAirDashPm + 100) {
      if (roll(rng, div(PACE_AIRDASH_BPS[this.rank] * this.jumpPers, 7000))) { inp.press = Press.Dash; inp.stepX = axis(ux); inp.stepZ = axis(uz); if (inp.stepX === 0 && inp.stepZ === 0) inp.stepX = 1; this.stats.airDashes++; }
    }
    void t;
  }

  private jump(inp: FightInput, x: number, z: number): void {
    inp.press = Press.Jump; inp.stepX = axis(x); inp.stepZ = axis(z); inp.guard = false; inp.moveX = 0; inp.moveZ = 0; this.stats.jumps++;
  }

  private homing(inp: FightInput): void {
    inp.press = Press.Dash; inp.stepX = 0; inp.stepZ = 0; inp.guard = false; this.stats.homings++;
  }
}

/** S4: air ticks until a jump is above heightMm (rising). */
function jumpRiseTicks(J: { jumpTicks: number; jumpPeakMm: number }, heightMm: number): number {
  for (let k = 1; k < J.jumpTicks; k++) if (div(4 * J.jumpPeakMm * k * (J.jumpTicks - k), J.jumpTicks * J.jumpTicks) > heightMm) return k;
  return J.jumpTicks;
}

/** The CPU driver for an issued core: the rules-9 test-bed brain when it runs the pace block, else the shipped rules-8 brain. */
export function cpuBrainFor(pace: boolean): FightBrainDriver & { brain: FightBrain | null } {
  return pace ? new PaceCoreBrain() : new FightCoreBrain();
}
