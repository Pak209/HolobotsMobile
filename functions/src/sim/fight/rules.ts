import { asciiBytes, div, hex, Int32Writer, readU32LE, sha256 } from './math';

/**
 * duel-rules-3: the issued, immutable rules snapshot (HolobotsUnity `Schemas/duel-rules-3.json`, `Sim/Fight/FightRules.cs`).
 * Every number the core uses is here; none is a client constant. Canonical hash order = GLOBAL_KEYS then per fighter
 * FIGHTER_KEYS (the C# arrays, same order). Defaults = the C# field initialisers (brief picks + producer D1-D5).
 */
export const SIM_VERSION = 'duel-sim-3';
export const RULES_SCHEMA = 'duel-rules-3';
/** duel-rules-4 (HolobotsUnity duel-rules-4-1, DECISIONS #72.65): duel-rules-3 + the fight-chase-1 `chase` block. Same core. */
export const RULES_SCHEMA_4 = 'duel-rules-4';
/** duel-rules-5 (HolobotsUnity lane speed-special-p2-1, DECISIONS #72.77/#72.78; Contract-Change approved): duel-rules-4 + the
 * `attrs` block + per-fighter `speed` / `special`; simVersion duel-sim-4 (the state hash prefix). */
export const RULES_SCHEMA_5 = 'duel-rules-5';
export const SIM_VERSION_4 = 'duel-sim-4';
/** duel-rules-6 (server-rulings-1, Pak 2026-11-09 ruling 2 "length and snap"): duel-rules-5 + the `tempo` block (a separate light
 * wind-up, chained lights capped at it, Guard / Step cancel a non-punishable recovery); simVersion duel-sim-5 (the state hash
 * prefix). Issued ONLY to a client that asks for it at issue (`fightRules: 'duel-rules-6'`); tempo null = duel-rules-3/-4/-5 exactly. */
export const RULES_SCHEMA_6 = 'duel-rules-6';
export const SIM_VERSION_5 = 'duel-sim-5';
/** duel-rules-7 (guard-hold-1, Pak 2026-11-11 "Guard costs stamina to hold"; GUARD_HOLD_DRAIN_SPEC.md, mirrored from the server build):
 * duel-rules-6 + the `guard` block (a held guard drains stamina; an exhausted guard drops and stays down until stamina recovers);
 * simVersion duel-sim-6 (the state hash prefix). Issued ONLY on the ask `fightRules: 'duel-rules-7'`; guard null = duel-rules-6
 * exactly. Internally the block rides on the tempo object (`tempo.guard`), so every path that threads `tempo` carries it. */
export const RULES_SCHEMA_7 = 'duel-rules-7';
export const SIM_VERSION_6 = 'duel-sim-6';
/** duel-rules-8 (stamina-wind-1, Pak 2026-11-12 "winded", chosen over a plain refill bump): duel-rules-7 + the `stamina` block. A
 * fighter whose stamina reaches 0 (any spend, the guard hold drain or a block drain) is winded: it regenerates at least
 * windRegenPmPerSec (the 12-tick regen delay and the no-regen-while-chased rule unchanged) until stamina >= windExitPm.
 * simVersion duel-sim-7 (the state hash prefix). Issued ONLY on the ask `fightRules: 'duel-rules-8'` on a live duel-rules-7 issue;
 * stamina null = duel-rules-7 exactly. The block rides on the tempo object (`tempo.stamina`) like the guard block. */
export const RULES_SCHEMA_8 = 'duel-rules-8';
export const SIM_VERSION_7 = 'duel-sim-7';
/** duel-rules-9 TEST BED (pokken-pace S1+S2, owner 2026-11-13; POKKEN_PACE_RULES9_PLAN.md): duel-rules-8 + the `pace` block (strafe /
 * backpedal floors, acceleration, a ground dash, faster swipe dodges, bigger step-ins, the homing dash, launch / knockdown / get-up,
 * wall stun). simVersion duel-sim-8 (the state hash prefix). OFFLINE PRACTICE ONLY: no host issues it and the phone never asks for it,
 * so it is deliberately NOT named RULES_SCHEMA_9 (the brain guard pins every askable RULES_SCHEMA_n; rules-9 gets its frozen
 * fingerprint in S5, when the numbers stop moving and the server issues it). pace null = duel-rules-8 exactly. The block rides on
 * the tempo object (`tempo.pace`, needs `tempo.stamina`) like the guard / stamina blocks. */
export const RULES_SCHEMA_9_TESTBED = 'duel-rules-9';
export const SIM_VERSION_8 = 'duel-sim-8';
/** duel-rules-10 ("read, breathe, knock out"): duel-rules-9 + the `ko` block (shock and ROCKED, the finish and the flash knockout, the
 * stamina tank, the fresh parry, the slip) with one row of six numbers per fighter. simVersion duel-sim-9 (the state hash prefix).
 * The block rides on the tempo object (`tempo.ko`, needs `tempo.pace`) like the others; ko null = duel-rules-9 exactly. */
export const RULES_SCHEMA_10 = 'duel-rules-10';
export const SIM_VERSION_9 = 'duel-sim-9';
export const TICK_HZ = 30;
export const MAX_ROSTER_PER_SIDE = 3;

export const RULE_DEFAULTS = {
  maxTicks: 5400, ringRadiusMm: 6000, minGapMm: 1000, closeRangeMm: 1300, edgeBandMm: 1500, exchangeGapTicks: 30, exchangeMinPresses: 2,
  regenOutPmPerSec: 200, regenEdgePmPerSec: 80, regenExchangePmPerSec: 15, regenClosePmPerSec: 10, regenBreakPmPerSec: 200, breakRegenDelayTicks: 9,
  regenDelayTicks: 12, guardRegenPm: 500,
  costLightPm: 80, costHeavyPm: 180, costSpecialPm: 200, costFeintPm: 30, costStepPm: 60, costBurstPm: 100, costShovePm: 80, multBlockedPm: 1150,
  multWhiffPm: 1800, multEvadedPm: 2500, railTicks: 180, railMultPm: 1500,
  breakLinePm: 300, breakMinTicks: 30, breakMaxTicks: 75, gassedTelegraphTicks: 3, emptyTelegraphTicks: 6, gassedDamagePm: 700, emptyDamagePm: 500,
  gassedDrainPm: 1500,
  telegraphTicks: 15, chainTelegraphTicks: 9, chainGapTicks: 9, chainMax: 4, chainDecayTicks: 2, chainCostPm: 1200, recoveryLightTicks: 8,
  recoveryHeavyTicks: 14, recoverySpecialTicks: 20, whiffHeavyExtraTicks: 11, whiffLightExtraTicks: 8, blockedRecoveryMinTicks: 18,
  feintWindowTicks: 10, feintRecoveryTicks: 5, facingCosPm: 707, lungeLightMm: 150, lungeHeavyMm: 300, lungeSpecialMm: 500, bufferTicks: 6,
  closeKitReachMm: 1500, closeKitLungeMm: 1800, closeKitDamagePm: 1300,
  guardRaiseTicks: 3, guardLowerTicks: 2, guardMovePm: 600, chipPm: 300, chipSpecialPm: 500, drainLightPm: 40, drainHeavyPm: 100, drainSpecialPm: 160,
  guardBreakStaggerTicks: 15, heavyPushbackMm: 300, pushbackTicks: 6,
  perfectGuardTicks: 5, perfectRecoveryExtraTicks: 9, counterWindowTicks: 18, counterPm: 1500,
  hardHitHpPm: 120, hitStunLightMaxTicks: 12, hitStunHeavyMaxTicks: 24, knockbackMm: 1000, knockbackTicks: 9,
  scaleLightPm: 1000, scaleHeavyPm: 1550, scaleSpecialPm: 2000, specialHalfEffectPm: 500, specialFullEffectPm: 1000, specialHalfSync: 50,
  specialFullSync: 100, syncLight: 10, syncHeavy: 14, syncBlockedPm: 500, maxSync: 100,
  shoveTicks: 8, shovePushMm: 800, shovePushTicks: 8, swapLockoutTicks: 90, swapShieldTicks: 23,
  // duel-sim-3 r3 (fight-tune-2; DECISIONS #72.25-#72.29): fight HP scale, Shove = heavy in CLOSE, quick escape, ShoulderCharge
  hpScaleLights: 19, shoveOnHeavyInClose: 1, costEscapePm: 100, escapeTurnTicks: 8, escapeNoGuardTicks: 12, escapeRunTicks: 24, escapeTurnBackTicks: 6,
  chargeWindowTicks: 6, chargeTelegraphTicks: 10, chargeRecoveryTicks: 7, costChargeDashPm: 100, chargeDashMm: 2500, chargeReachMm: 1500, scaleChargePm: 1200, chargePushMm: 600,
  chargePushTicks: 6,
};
export type RuleKey = keyof typeof RULE_DEFAULTS;
/** FightRules.GlobalKeys, camelCased, in hash order. */
export const GLOBAL_KEYS = Object.keys(RULE_DEFAULTS) as RuleKey[];

export const FIGHTER_DEFAULTS = {
  side: 0, maxHp: 1000, hp: 1000, attack: 100, defense: 50, startStaminaPm: 1000, startSync: 0, startXMm: 0, startZMm: 0, radiusMm: 300,
  primaryReachMm: 1500, reachLightMm: 1500, reachHeavyMm: 4000, reachSpecialMm: 4000, runMmPerSec: 3000, strafeMmPerSec: 600, backMmPerSec: 600,
  backstepMm: 600, backstepTicks: 22, sidestepMm: 600, sidestepTicks: 22, forwardJumpMm: 900, forwardJumpTicks: 31, hitLightTicks: 14, hitHeavyTicks: 29,
};
export type FighterKey = keyof typeof FIGHTER_DEFAULTS;
/** FightFighterDef.Keys, camelCased, in hash order. */
export const FIGHTER_KEYS = Object.keys(FIGHTER_DEFAULTS) as FighterKey[];

/** FightChaseRules field initialisers (fight-chase-1 #72.65), in FightChaseRules.Keys (= hash) order. */
export const CHASE_DEFAULTS = {
  chaserSpeedPm: 1100, chaseDrainPmPerSec: 30, retreatCostPm: 60, retreatCooldownTicks: 45, chaseLapseTicks: 15,
  caughtStaggerTicks: 15, caughtGapMm: 1300, caughtPullMm: 3000, caughtPullTicks: 9, ringStop: 1,
};
export type ChaseKey = keyof typeof CHASE_DEFAULTS;
/** FightChaseRules.Keys, camelCased, in hash order. */
export const CHASE_KEYS = Object.keys(CHASE_DEFAULTS) as ChaseKey[];
/** The issued chase block (duel-rules-4); null everywhere = duel-rules-3 = today's core. */
export type FightChaseRules = { [K in ChaseKey]: number };
export function defaultChaseRules(): FightChaseRules { return { ...CHASE_DEFAULTS }; }

/** FightAttrRules field initialisers (duel-rules-5 `attrs`, Pak's approved v3 numbers #72.78), in FightAttrRules.Keys (= hash) order. */
export const ATTR_DEFAULTS = {
  moveEdgePm: 600, moveMinPm: 940, moveMaxPm: 1060, chaseParity: 1, evadeBasePm: 0, evadeEdgePm: 1000, evadeMaxPm: 100, evadeWide: 1, evadeSpecials: 0,
  initiativeMinEdgePm: 47, tempoMaxTicks: 2, tempoFullEdgePm: 150, syncEdgePm: 2000, syncMinPm: 750, syncMaxPm: 1400, specialDmgEdgePm: 2000, specialDmgMaxPm: 1300,
  specialOpenPm: 5000, finisherTempoCutTicks: 6,
  retreatChainMax: 3,
};
export type AttrKey = keyof typeof ATTR_DEFAULTS;
/** FightAttrRules.Keys, camelCased, in hash order. */
export const ATTR_KEYS = Object.keys(ATTR_DEFAULTS) as AttrKey[];
/** The issued attrs block (duel-rules-5); null everywhere = duel-rules-3/-4 exactly. */
export type FightAttrRules = { [K in AttrKey]: number };
export function defaultAttrRules(): FightAttrRules { return { ...ATTR_DEFAULTS }; }

/** FightTempoRules field initialisers (duel-rules-6 `tempo`), in FightTempoRules.Keys (= hash) order.
 * lightTelegraphTicks: the opener light's wind-up (duel-rules-5 lights use telegraphTicks, shared with heavy / special); a chained
 * light's wind-up is min(the chain formula, lightTelegraphTicks). cancelGuard / cancelStep (0/1): a held guard / a Step press
 * ends the fighter's own Recovery. cancelPunishable (0/1): 0 = only a recovery that is NOT punishable (after a hit / guard break)
 * can be cancelled, so a whiffed or blocked strike stays committed and punishable (the counter game). */
export const TEMPO_DEFAULTS = { lightTelegraphTicks: 6, cancelGuard: 1, cancelStep: 1, cancelPunishable: 0 };
export type TempoKey = keyof typeof TEMPO_DEFAULTS;
export const TEMPO_KEYS = Object.keys(TEMPO_DEFAULTS) as TempoKey[];
/** FightGuardRules (duel-rules-7 `guard`), in hash order. holdDrainPm: stamina per-mille drained per tick while the guard is raised
 * (8 = a full bar in 125 ticks, 4.17 s); reraiseMinPm: after an exhaustion drop the guard cannot be raised until stamina >= this. */
export const GUARD_DEFAULTS = { holdDrainPm: 8, reraiseMinPm: 200 };
export type GuardKey = keyof typeof GUARD_DEFAULTS;
export const GUARD_KEYS = Object.keys(GUARD_DEFAULTS) as GuardKey[];
export type FightGuardRules = { [K in GuardKey]: number };
export function defaultGuardRules(): FightGuardRules { return { ...GUARD_DEFAULTS }; }
/** FightStaminaRules (duel-rules-8 `stamina`), in hash order. windRegenPmPerSec: the regen floor (per-mille per second) while winded
 * (240 = 0 -> 200 in 0.83 s after the regen delay); windExitPm: winded ends once stamina >= this. */
export const STAMINA_DEFAULTS = { windRegenPmPerSec: 240, windExitPm: 300 };
export type StaminaKey = keyof typeof STAMINA_DEFAULTS;
export const STAMINA_KEYS = Object.keys(STAMINA_DEFAULTS) as StaminaKey[];
export type FightStaminaRules = { [K in StaminaKey]: number };
export function defaultStaminaRules(): FightStaminaRules { return { ...STAMINA_DEFAULTS }; }
/**
 * FightPaceRules (duel-rules-9 test bed `pace`), in hash order. Distances mm, times ticks (30 Hz), rates per mille.
 *  Movement: strafe / backpedal speed is at least strafeFloorPm / backFloorPm of run speed; a walk starts at accelStartPm of its speed
 *  and reaches full speed after accelTicks ticks; released, it coasts down to a stop over stopTicks ticks; a turn of more than 90
 *  degrees (stick . last direction < 0) drops back to accelStartPm.
 *  Ground dash (DASH + stick, press code 9 with a direction): dashMm over dashTicks + dashRecoveryTicks, costDashPm; from dash tick
 *  dashCancelTick a LIGHT / HEAVY / GUARD / DASH cancels it. Swipe dodges (Step): sidestep dodgeSideMm / dodgeSideTicks, backstep
 *  dodgeBackMm / dodgeBackTicks. Step-ins: lunges lungeLightMm / lungeHeavyMm / lungeSpecialMm, a chained light lungeChainMm.
 *  Homing dash (DASH with the stick neutral, code 9 with 0,0): homingMmPerTick for at most homingMaxTicks, turning toward the rival by
 *  at most homingTrackMm sideways per tick; inside chargeReachMm it becomes the Charge (contact next tick). A whiff (ran out) or a
 *  blocked homing Charge recovers homingPunishTicks, punishable. costHomingPm; refused while winded. homingDodgeEvade (0/1): a homing
 *  Charge that meets a dodge in its moving ticks (side / back step or ground dash) is evaded (the plan's "a good sidestep beats it").
 *  The track is sideways movement relative to the dash's launch line, so a dodge faster than homingTrackMm per tick also gets clear.
 *  hitCancelDash (0/1): a DASH cancels the fighter's own recovery after a HIT (whiffed / blocked recoveries stay committed).
 *  Launch (counter heavy, full Special, homing counter): launchTicks airborne, launchMm travel, at most launchFollowMax follow-up hits
 *  at launchFollowPm damage; then knockdown knockdownTicks (cannot be hit); then get-up getupTicks (invulnerable getupInvulnTicks),
 *  or with the stick held when it would get up, a roll rollMm / rollTicks (invulnerable getupInvulnTicks). A pushed fighter that
 *  meets the ring wall is stunned at least wallStunTicks (a launched one then falls into the knockdown).
 */
export const PACE_DEFAULTS = {
  strafeFloorPm: 550, backFloorPm: 450, accelStartPm: 500, accelTicks: 3, stopTicks: 2,
  dashMm: 1400, dashTicks: 10, dashRecoveryTicks: 4, costDashPm: 60, dashCancelTick: 6,
  dodgeSideMm: 800, dodgeSideTicks: 12, dodgeBackMm: 900, dodgeBackTicks: 12,
  lungeLightMm: 400, lungeHeavyMm: 700, lungeSpecialMm: 900, lungeChainMm: 250,
  homingMmPerTick: 200, homingMaxTicks: 22, homingTrackMm: 50, homingPunishTicks: 16, costHomingPm: 120, homingDodgeEvade: 1,
  hitCancelDash: 1,
  launchTicks: 20, launchMm: 1800, launchFollowMax: 1, launchFollowPm: 500,
  knockdownTicks: 18, getupTicks: 10, getupInvulnTicks: 6, rollMm: 800, rollTicks: 12, wallStunTicks: 8,
};
export type PaceKey = keyof typeof PACE_DEFAULTS;
export const PACE_KEYS = Object.keys(PACE_DEFAULTS) as PaceKey[];
export type FightPaceRules = { [K in PaceKey]: number };
export function defaultPaceRules(): FightPaceRules { return { ...PACE_DEFAULTS }; }

/**
 * duel-rules-9 test bed S3 (Pak 2026-11-15, "real phases"; POKKEN_PACE_RULES9_PLAN.md): the `phase` block (tempo.phase, needs pace;
 * optional on the document: absent = the S1+S2 test bed exactly as before). Fights start in the FIELD phase (free movement, homing
 * dash, run x fieldRunPm); landed hits fill one shared phase meter (a light-class hit meterLight, a heavy meterHeavy, a Special or any
 * launching hit meterSpecial, a homing hit meterHoming); at meterTarget the fight shifts to the DUEL phase (the close game: no homing,
 * a neutral DASH is a forward dash at the rival) and the meter empties; the next fill shifts back to FIELD. A FIELD phase with no
 * landed hit for fieldStallTicks shifts to DUEL on its own (anti-stall). Transitions happen at the end of a tick (deterministic).
 */
export const PHASE_DEFAULTS = { meterTarget: 12, meterLight: 1, meterHeavy: 3, meterSpecial: 5, meterHoming: 3, fieldStallTicks: 240, fieldRunPm: 1150,
  /** launches / Specials per phase that count meterSpecial; after that one counts meterHeavy (so launches alone cannot flip the phase) */
  meterSpecialPerPhase: 1 };
export type PhaseKey = keyof typeof PHASE_DEFAULTS;
export const PHASE_KEYS = Object.keys(PHASE_DEFAULTS) as PhaseKey[];
export type FightPhaseRules = { [K in PhaseKey]: number };
export function defaultPhaseRules(): FightPhaseRules { return { ...PHASE_DEFAULTS }; }
export function validatePhaseRules(p: FightPhaseRules): void {
  for (const k of PHASE_KEYS) if (!Number.isSafeInteger(p[k]) || p[k] < 0) fail('invalid_phase_' + k);
  if (p.meterTarget < 1 || p.meterTarget > 1000 || p.fieldStallTicks < 1 || p.fieldStallTicks > 100000 || p.fieldRunPm < 500 || p.fieldRunPm > 2000
    || p.meterLight > 1000 || p.meterHeavy > 1000 || p.meterSpecial > 1000 || p.meterHoming > 1000 || p.meterSpecialPerPhase > 1000) fail('invalid_phase_rules');
}
export function phaseFromJson(o: unknown): FightPhaseRules {
  if (!isObj(o)) return fail('invalid_phase');
  exact(o, PHASE_KEYS);
  const p = {} as FightPhaseRules; for (const k of PHASE_KEYS) p[k] = int32(o[k], k);
  validatePhaseRules(p); return p;
}
/**
 * S4 jumps (Pak 2026-11-17; POKKEN_PACE_RULES9_PLAN.md): the `jump` block (tempo.jump, needs pace; optional on the document: absent =
 * the rules-9 test bed exactly as before). Real height in the sim, mm, integer:
 *  - JUMP (press 10, swipe up; stepX/stepZ = the drift, 0,0 = straight up): costJumpPm, refused while winded. jumpSquatTicks on the
 *    ground (hittable as normal), then jumpTicks in the air: height = 4 x jumpPeakMm x k x (jumpTicks - k) / jumpTicks^2 after k air
 *    ticks (the peak at jumpTicks / 2), drifting jumpDriftMm along the drift over the air time; then jumpLandTicks of landing on the
 *    ground (punishable). No guard in the air.
 *  - AIR DASH (DASH in the air; once per jump): costAirDashPm, airDashMm over airDashTicks (the stick's way, 0,0 = at the rival), the
 *    height held, then the fall resumes.
 *  - DIVE STRIKE (HEAVY in the air at jumpH >= diveMinHeightMm): a Heavy that comes down from that height to the floor over
 *    diveTicks, stepping in diveLungeMm, contact on landing, diveDamagePm of the heavy's damage; heavy recovery after it. A dive
 *    that lands as a counter does not launch (a counter heavy on the ground does).
 *  - Height: a light-class strike (light, charge, homing charge) misses a target above lightMissAboveMm, a heavy one above
 *    heavyMissAboveMm (a Special always reaches: the anti-air); bodies pass over each other above passOverMm. A strike that lands on
 *    a fighter in the air knocks it out of the air (airHitLaunch 1: it is launched as by a counter heavy). heavyMissAboveMm is 600
 *    like the light's: the jump is above it 7 ticks after the press (squat 3 + 4 air ticks), so a heavy's 15-tick wind-up can be
 *    jumped on a human reaction; any higher and only a sub-5-tick reaction could.
 */
export const JUMP_DEFAULTS = {
  jumpSquatTicks: 3, jumpTicks: 24, jumpPeakMm: 1150, jumpDriftMm: 1200, jumpLandTicks: 4, costJumpPm: 40,
  airDashMm: 1500, airDashTicks: 8, costAirDashPm: 60,
  diveTicks: 8, diveLungeMm: 900, diveMinHeightMm: 300, diveDamagePm: 1000,
  lightMissAboveMm: 600, heavyMissAboveMm: 600, passOverMm: 700, airHitLaunch: 1,
};
export type JumpKey = keyof typeof JUMP_DEFAULTS;
export const JUMP_KEYS = Object.keys(JUMP_DEFAULTS) as JumpKey[];
export type FightJumpRules = { [K in JumpKey]: number };
export function defaultJumpRules(): FightJumpRules { return { ...JUMP_DEFAULTS }; }
export function validateJumpRules(j: FightJumpRules): void {
  for (const k of JUMP_KEYS) if (!Number.isSafeInteger(j[k]) || j[k] < 0) fail('invalid_jump_' + k);
  if (j.jumpTicks < 2 || j.jumpTicks > 120 || j.jumpSquatTicks > 30 || j.jumpLandTicks > 30 || j.jumpPeakMm < 1 || j.jumpPeakMm > 5000 || j.jumpDriftMm > 6000
    || j.airDashTicks < 1 || j.airDashTicks > 60 || j.airDashMm > 6000 || j.diveTicks < 1 || j.diveTicks > 60 || j.diveLungeMm > 6000 || j.diveDamagePm > 3000
    || j.costJumpPm > 1000 || j.costAirDashPm > 1000 || j.airHitLaunch > 1 || j.lightMissAboveMm > 5000 || j.heavyMissAboveMm > 5000 || j.passOverMm > 5000
    || j.diveMinHeightMm > 5000) fail('invalid_jump_rules');
}
export function jumpFromJson(o: unknown): FightJumpRules {
  if (!isObj(o)) return fail('invalid_jump');
  exact(o, JUMP_KEYS);
  const j = {} as FightJumpRules; for (const k of JUMP_KEYS) j[k] = int32(o[k], k);
  validateJumpRules(j); return j;
}
/** The jump height after k air ticks (mm, integer; 0 at k <= 0 and k >= jumpTicks, jumpPeakMm at jumpTicks / 2). */
export function jumpHeightMm(j: FightJumpRules, k: number): number {
  const T = j.jumpTicks;
  if (k <= 0 || k >= T) return 0;
  return Math.trunc((4 * j.jumpPeakMm * k * (T - k)) / (T * T));
}
/**
 * Signature Specials (Sync Moves first slice, Pak 2026-11-14; SYNC_MOVES_PLAN.md): a per-fighter `move` block on the duel-rules-9
 * test bed (rides on tempo.sig, needs tempo.pace). When a fighter has one, its SPECIAL I (the 50-SYNC tier) is that move; SPECIAL II
 * stays the finisher. Same press, same input log. sig null = the rules-9 test bed exactly as before (nothing earlier can carry it).
 * One shared rule per trait (core.ts), per-bot numbers:
 *  - RUSH (1): long step-in from outside heavy range; whiff / block adds traitValue recovery ticks.
 *  - DOUBLE (2): a second contact traitTicks after a landed first hit, at traitValue per mille of the first hit's damage.
 *  - ARMOR (3): the first traitValue light-class hits during the wind-up do not interrupt it (the damage still lands); a heavy does.
 *  - CRUSH (4): a block drains traitValue per mille of the normal Special drain (a low guard breaks).
 *  - SLIP (5): the first traitTicks of the wind-up evade strikes; a whiff / block adds traitValue recovery ticks.
 * damagePm replaces specialHalfEffectPm (the Special I damage share) for the move.
 */
export const SigTrait = { Rush: 1, Double: 2, Armor: 3, Crush: 4, Slip: 5 } as const;
export const SIG_MOVE_KEYS = ['trait', 'telegraphTicks', 'reachMm', 'lungeMm', 'damagePm', 'costPm', 'recoveryTicks', 'traitValue', 'traitTicks'] as const;
export type SigMoveKey = typeof SIG_MOVE_KEYS[number];
export type FightSigMove = { [K in SigMoveKey]: number };
/** One entry per rules.fighters index (null = that fighter has no Signature Special). */
export type FightSigRules = { moves: (FightSigMove | null)[] };
/**
 * FightKoRules (duel-rules-10 `ko`), in hash order. All integers; the numbers a server may tune without a new core:
 *  Timed defence: a PARRY (the PERFECT guard) needs the guard fully down for parryFreshTicks before the press; a dodge begun fewer than
 *  slipTicks before contact, after the wind-up began and slipGapTicks after the last dodge, SLIPS the strike.
 *  Clean hits: x exposeGassedPm on a target under the break line, x exposeWindedPm on a winded or empty one, x rockedDamagePm for a
 *  light-class hit on a rocked one (each softened by the target's row takePm).
 *  Shock: a clean hit adds its share of the target's health (per mille) x shockLightPm / shockHeavyPm. The chin is chinPm at full health
 *  and chinHpFloorPm of that at none, less chinRockLossPm for every earlier rock. Shock at the chin = ROCKED: rockStunTicks of stun and
 *  rockedTicks more, rockedLightExtendTicks longer per light-class hit (rockedMaxExtendTicks in all), walking at rockedMovePm. Shock
 *  drains shockDecayPerSec after shockDecayDelayTicks without a hit. flashWinded (0/1): a counter HEAVY on a winded fighter knocks out.
 *  Tank: every stamina spend takes tankPm of itself off the most stamina a fighter can hold, a miss surcharge missTankPm, never under
 *  tankFloorPm. ROCKED run out gives rebootPm of the tank back, a parry or slip out of it rebootEscapePm. A retreat stops the runner's
 *  regen for at most chaseNoRegenTicks. From overheatStartTicks every chin melts by overheatPmPerSec.
 */
export const KO_DEFAULTS = {
  parryFreshTicks: 15, slipTicks: 6, slipGapTicks: 30,
  exposeGassedPm: 1250, exposeWindedPm: 1500, rockedDamagePm: 1250,
  shockLightPm: 500, shockHeavyPm: 1000, chinPm: 180, chinHpFloorPm: 500, chinRockLossPm: 200, shockDecayPerSec: 80, shockDecayDelayTicks: 30,
  rockStunTicks: 6, rockedTicks: 60, rockedLightExtendTicks: 8, rockedMaxExtendTicks: 24, rockedMovePm: 700, flashWinded: 1,
  tankPm: 40, missTankPm: 150, tankFloorPm: 600, rebootPm: 700, rebootEscapePm: 1000, chaseNoRegenTicks: 90,
  overheatStartTicks: 2700, overheatPmPerSec: 34,
};
export type KoKey = keyof typeof KO_DEFAULTS;
export const KO_KEYS = Object.keys(KO_DEFAULTS) as KoKey[];
/** One row per rules.fighters index: the shock it can take / deals, how much of the tired and rocked extra damage it takes, how fast its
 * tank shrinks (per mille), 1 = never flash-knocked-out, its health (scaled once at the start). The core knows no style, rank or level. */
export const KO_ROW_DEFAULTS = { chinPm: 1000, powerPm: 1000, takePm: 1000, tankLossPm: 1000, flashProof: 0, hpPm: 1000 };
export type KoRowKey = keyof typeof KO_ROW_DEFAULTS;
export const KO_ROW_KEYS = Object.keys(KO_ROW_DEFAULTS) as KoRowKey[];
export type FightKoRow = { [K in KoRowKey]: number };
export type FightKoRules = { [K in KoKey]: number } & { rows: FightKoRow[] };
export function neutralKoRow(): FightKoRow { return { ...KO_ROW_DEFAULTS }; }
export function defaultKoRules(rows: readonly FightKoRow[]): FightKoRules { return { ...KO_DEFAULTS, rows: rows.map(r => ({ ...r })) }; }
export function cloneKoRules(k: FightKoRules): FightKoRules { return { ...k, rows: k.rows.map(r => ({ ...r })) }; }
export function validateKoRules(k: FightKoRules, fighters: number): void {
  for (const key of KO_KEYS) if (!Number.isSafeInteger(k[key]) || k[key] < 0) fail('invalid_ko_' + key);
  if (k.parryFreshTicks > 300 || k.slipTicks > 60 || k.slipGapTicks > 300 || k.exposeGassedPm < 1000 || k.exposeGassedPm > 5000 || k.exposeWindedPm < 1000
    || k.exposeWindedPm > 5000 || k.rockedDamagePm < 1000 || k.rockedDamagePm > 5000 || k.shockLightPm > 5000 || k.shockHeavyPm > 5000 || k.chinPm < 1 || k.chinPm > 10000
    || k.chinHpFloorPm > 1000 || k.chinRockLossPm > 1000 || k.shockDecayPerSec > 10000 || k.shockDecayDelayTicks > 300 || k.rockStunTicks < 1 || k.rockStunTicks > 60
    || k.rockedTicks < 1 || k.rockedTicks > 300 || k.rockedLightExtendTicks > 60 || k.rockedMaxExtendTicks > 300 || k.rockedMovePm > 1000 || k.flashWinded > 1
    || k.tankPm > 1000 || k.missTankPm > 1000 || k.tankFloorPm < 1 || k.tankFloorPm > 1000 || k.rebootPm > 1000 || k.rebootEscapePm > 1000 || k.chaseNoRegenTicks > 100000
    || k.overheatStartTicks > 100000 || k.overheatPmPerSec > 1000) fail('invalid_ko_rules');
  if (!Array.isArray(k.rows) || k.rows.length !== fighters) fail('invalid_ko_rows');
  for (const r of k.rows) {
    for (const key of KO_ROW_KEYS) if (!Number.isSafeInteger(r[key]) || r[key] < 0) fail('invalid_ko_row_' + key);
    if (r.chinPm < 1 || r.chinPm > 10000 || r.powerPm > 10000 || r.takePm > 1000 || r.tankLossPm > 10000 || r.flashProof > 1 || r.hpPm < 1 || r.hpPm > 10000) fail('invalid_ko_rows');
  }
}
export function koFromJson(o: unknown, fighters: number): FightKoRules {
  if (!isObj(o)) return fail('invalid_ko');
  exact(o, [...KO_KEYS, 'rows']);
  if (!Array.isArray(o.rows)) return fail('invalid_ko_rows');
  const rows = (o.rows as unknown[]).map(m => {
    if (!isObj(m)) return fail('invalid_ko_rows');
    exact(m, KO_ROW_KEYS);
    const r = {} as FightKoRow; for (const k of KO_ROW_KEYS) r[k] = int32(m[k], k); return r;
  });
  const ko = { rows } as FightKoRules; for (const k of KO_KEYS) ko[k] = int32(o[k], k);
  validateKoRules(ko, fighters); return ko;
}
/** The issued tempo block; `guard` set = duel-rules-7, `stamina` (needs guard) set = duel-rules-8, `pace` (needs stamina) set =
 * duel-rules-9 (none is a TEMPO_KEYS field: each is hashed and serialized as its own block); `sig` (needs pace) = Signature Specials;
 * `ko` (needs pace) set = duel-rules-10. */
export type FightTempoRules = FightTempoKeys & { guard?: FightGuardRules; stamina?: FightStaminaRules; pace?: FightPaceRules; sig?: FightSigRules; phase?: FightPhaseRules; jump?: FightJumpRules; ko?: FightKoRules };

export function validateSigRules(g: FightSigRules, fighters: number): void {
  if (!g || !Array.isArray(g.moves) || g.moves.length !== fighters) fail('invalid_sig');
  for (const m of g.moves) {
    if (m === null) continue;
    for (const k of SIG_MOVE_KEYS) if (!Number.isSafeInteger(m[k]) || m[k] < 0) fail('invalid_sig_' + k);
    if (m.trait < 1 || m.trait > 5 || m.telegraphTicks < 1 || m.telegraphTicks > 60 || m.reachMm > 8000 || m.lungeMm > 3000 || m.damagePm > 2000
      || m.costPm > 1000 || m.recoveryTicks < 1 || m.recoveryTicks > 90 || m.traitValue > 5000 || m.traitTicks > 60) fail('invalid_sig_rules');
  }
}
export function sigFromJson(o: unknown, fighters: number): FightSigRules {
  if (!isObj(o)) return fail('invalid_sig');
  exact(o, ['moves']);
  if (!Array.isArray(o.moves)) return fail('invalid_sig');
  const moves = (o.moves as unknown[]).map(m => {
    if (m === null) return null;
    if (!isObj(m)) return fail('invalid_sig');
    exact(m, SIG_MOVE_KEYS);
    const r = {} as FightSigMove; for (const k of SIG_MOVE_KEYS) r[k] = int32(m[k], k); return r;
  });
  const g = { moves }; validateSigRules(g, fighters); return g;
}
/** The tempo keys alone (Lite only, for readers that list the tempo numbers; the object may still carry `guard` at run time). */
export type FightTempoKeys = { [K in TempoKey]: number };
export function defaultTempoRules(): FightTempoRules { return { ...TEMPO_DEFAULTS }; }

/** duel-rules-5 only: the issued battle SPEED / SPECIAL (progression speed / intelligence). Serialized and hashed only in a
 * duel-rules-5 snapshot; duel-rules-3/-4 neither read nor write them (absent = 0 there, as C#'s default). */
export type FightFighterDef = { id: string } & { [K in FighterKey]: number } & { speed?: number; special?: number };
export type FightRulesValues = { [K in RuleKey]: number };
export type FightRules = FightRulesValues & { fighters: FightFighterDef[] };
/** The duel-rules-3 JSON document (the issued snapshot). */
export type DuelRules3Doc = {
  schemaVersion: typeof RULES_SCHEMA; simVersion: typeof SIM_VERSION; tickHz: typeof TICK_HZ;
  rules: FightRulesValues; fighters: FightFighterDef[];
};

/** The duel-rules-4 JSON document: duel-rules-3 + `chase`. */
export type DuelRules4Doc = Omit<DuelRules3Doc, 'schemaVersion'> & { schemaVersion: typeof RULES_SCHEMA_4; chase: FightChaseRules };
/** The duel-rules-5 JSON document: duel-rules-4 (simVersion duel-sim-4) + `attrs`, every fighter + `speed` / `special`. */
export type DuelRules5Doc = Omit<DuelRules4Doc, 'schemaVersion' | 'simVersion' | 'fighters'> & {
  schemaVersion: typeof RULES_SCHEMA_5; simVersion: typeof SIM_VERSION_4; fighters: (FightFighterDef & { speed: number; special: number })[]; attrs: FightAttrRules;
};

/** The duel-rules-6 JSON document: duel-rules-5 with simVersion duel-sim-5 + `tempo` after `attrs`. */
export type DuelRules6Doc = Omit<DuelRules5Doc, 'schemaVersion' | 'simVersion'> & { schemaVersion: typeof RULES_SCHEMA_6; simVersion: typeof SIM_VERSION_5; tempo: FightTempoRules };
/** The duel-rules-7 JSON document: duel-rules-6 with simVersion duel-sim-6 + `guard` after `tempo`. */
export type DuelRules7Doc = Omit<DuelRules6Doc, 'schemaVersion' | 'simVersion'> & { schemaVersion: typeof RULES_SCHEMA_7; simVersion: typeof SIM_VERSION_6; guard: FightGuardRules };
/** The duel-rules-8 JSON document: duel-rules-7 with simVersion duel-sim-7 + `stamina` after `guard`. */
export type DuelRules8Doc = Omit<DuelRules7Doc, 'schemaVersion' | 'simVersion'> & { schemaVersion: typeof RULES_SCHEMA_8; simVersion: typeof SIM_VERSION_7; stamina: FightStaminaRules };
/** The duel-rules-9 (test bed) JSON document: duel-rules-8 with simVersion duel-sim-8 + `pace` after `stamina`. */
export type DuelRules9Doc = Omit<DuelRules8Doc, 'schemaVersion' | 'simVersion'> & { schemaVersion: typeof RULES_SCHEMA_9_TESTBED; simVersion: typeof SIM_VERSION_8; pace: FightPaceRules };
/** The duel-rules-10 JSON document: duel-rules-9 with simVersion duel-sim-9 + `ko` after `jump`. */
export type DuelRules10Doc = Omit<DuelRules9Doc, 'schemaVersion' | 'simVersion'> & { schemaVersion: typeof RULES_SCHEMA_10; simVersion: typeof SIM_VERSION_9; ko: FightKoRules };

export class FightRulesError extends RangeError {}
const fail = (code: string): never => { throw new FightRulesError(code); };

export function newFighter(id = 'a', side = 0): FightFighterDef {
  return { id, ...FIGHTER_DEFAULTS, side };
}
export function defaultRulesValues(): FightRulesValues {
  return { ...RULE_DEFAULTS };
}
export function cloneRules(r: FightRules): FightRules {
  return { ...r, fighters: r.fighters.map(f => ({ ...f })) };
}

/** FightKitDefaults rows (fallback per-bot kit + movement; the host issues them). Stats stay placeholders. */
const C = 1500, M = 4000, L = 8000;
//              id        light heavy special primary run   strafe back  bsMm bsT fjMm fjT hitL hitH
const KIT_ROWS: [string, number, number, number, number, number, number, number, number, number, number, number, number, number][] = [
  ['ace', C, M, L, M, 3200, 600, 600, 750, 17, 900, 31, 14, 29],
  ['wolf', M, M, M, C, 3000, 617, 610, 676, 22, 1242, 31, 13, 27],
  ['gama', M, M, M, C, 2000, 654, 654, 508, 22, 817, 31, 14, 29],
  ['hare', C, M, M, C, 3200, 735, 735, 479, 22, 784, 31, 14, 32],
  ['ken', M, M, M, C, 2600, 417, 417, 718, 22, 900, 31, 17, 35],
  ['kuma', C, M, M, C, 1600, 518, 518, 655, 25, 1092, 31, 23, 47],
  ['kurai', M, M, M, M, 2400, 745, 745, 649, 22, 900, 31, 15, 31],
  ['era', M, M, M, M, 2200, 314, 314, 358, 22, 732, 31, 14, 29],
  ['shadow', M, M, M, C, 3000, 696, 696, 670, 25, 773, 31, 15, 31],
  ['tora', M, M, M, C, 1600, 477, 477, 599, 22, 1078, 31, 23, 41],
  ['tsuin', M, M, M, C, 2600, 651, 651, 616, 22, 900, 31, 11, 26],
  ['wake', C, M, M, M, 2400, 894, 894, 520, 22, 975, 31, 20, 44],
  ['jusan', M, M, M, C, 2400, 625, 625, 750, 22, 900, 31, 24, 36],
];
export const KIT_IDS: readonly string[] = KIT_ROWS.map(r => r[0]);

/**
 * beast-fighter-1 (Pak 2026-11-11, BEAST_FIGHTER_SPEC.md): Error Beast fighters. The kit row belongs to a beast ARCHETYPE; the
 * beast's own id (the issued holobotId, e.g. 'cacheback') picks the body and name and maps to its archetype. A new beast is one
 * BEAST_ARCHETYPES entry (plus a new archetype row only if no existing one fits). Same columns as KIT_ROWS. KIT_IDS stays the
 * Holobot list: beasts are never player fighters and never practice rivals. Numbers are placeholders (Pak tunes).
 */
//                  archetype         light heavy special primary run  strafe back bsMm bsT fjMm fjT hitL hitH
const BEAST_KIT_ROWS: [string, number, number, number, number, number, number, number, number, number, number, number, number, number][] = [
  ['beast_bruiser', C, 4500, 6000, M, 1700, 420, 400, 450, 28, 1500, 36, 11, 22],
];
export const BEAST_ARCHETYPE_IDS: readonly string[] = BEAST_KIT_ROWS.map(r => r[0]);
/** Beast id -> archetype id. */
export const BEAST_ARCHETYPES: Readonly<Record<string, string>> = Object.freeze({ cacheback: 'beast_bruiser' });
export const BEAST_IDS: readonly string[] = Object.keys(BEAST_ARCHETYPES);
export const isBeastId = (id: unknown): boolean => typeof id === 'string' && Object.prototype.hasOwnProperty.call(BEAST_ARCHETYPES, id);
/** The archetype of a beast id, or null (a Holobot id, an archetype id itself, or an unknown id). */
export const beastArchetype = (id: unknown): string | null => isBeastId(id) ? BEAST_ARCHETYPES[id as string] : null;
/** Every id kitFighter accepts: the Holobots, then the beasts. */
export const FIGHT_KIT_IDS: readonly string[] = [...KIT_IDS, ...BEAST_IDS];

/** FightKitDefaults.Fighter: the bot's kit row, else a beast id's archetype row (unknown bot = unknown_bot). Def id = botId. */
export function kitFighter(botId: string): FightFighterDef {
  const arch = beastArchetype(botId);
  const r = KIT_ROWS.find(x => x[0] === botId) ?? (arch ? BEAST_KIT_ROWS.find(x => x[0] === arch) : undefined);
  if (!r) throw new FightRulesError('unknown_bot');
  return {
    ...newFighter(botId, 0), reachLightMm: r[1], reachHeavyMm: r[2], reachSpecialMm: r[3], primaryReachMm: r[4],
    runMmPerSec: r[5], strafeMmPerSec: r[6], backMmPerSec: r[7], backstepMm: r[8], backstepTicks: r[9], sidestepMm: r[8], sidestepTicks: r[9],
    forwardJumpMm: r[10], forwardJumpTicks: r[11], hitLightTicks: r[12], hitHeavyTicks: r[13],
  };
}

/** FightRules.Default: two kit fighters, side 0 at x = -gap/2. */
export function defaultRules(side0 = 'ace', side1 = 'wolf', startGapMm = 7000): FightRules {
  const a = kitFighter(side0), b = kitFighter(side1);
  b.side = 1;
  a.startXMm = -Math.trunc(startGapMm / 2); b.startXMm = startGapMm - Math.trunc(startGapMm / 2);
  return { ...defaultRulesValues(), fighters: [a, b] };
}

/** FightRules.Squad: up to 3 per side; every member starts at its side's spot. */
export function squadRules(side0: string[], side1: string[], startGapMm = 7000): FightRules {
  const fighters: FightFighterDef[] = [];
  for (const id of side0) { const f = kitFighter(id); f.side = 0; f.startXMm = -Math.trunc(startGapMm / 2); fighters.push(f); }
  for (const id of side1) { const f = kitFighter(id); f.side = 1; f.startXMm = startGapMm - Math.trunc(startGapMm / 2); fighters.push(f); }
  return { ...defaultRulesValues(), fighters };
}

/** Indices into rules.fighters of side `side`'s roster, in roster order. */
export function rosterOf(r: FightRules, side: number): number[] {
  const out: number[] = [];
  r.fighters.forEach((f, i) => { if (f.side === side) out.push(i); });
  return out;
}

const ID = /^[a-z0-9_-]{1,64}(?![\s\S])/;

export function validateFighter(f: FightFighterDef): void {
  if (typeof f.id !== 'string' || f.id.length < 1 || f.id.length > 64 || !ID.test(f.id)) fail('invalid_id');
  if (f.side < 0 || f.side > 1) fail('invalid_side');
  if (f.maxHp < 1 || f.hp < 0 || f.hp > f.maxHp || f.attack < 0 || f.defense < 0 || f.startStaminaPm > 1000 || f.radiusMm < 1) fail('invalid_fighter_stats');
  const speed = f.speed ?? 0, special = f.special ?? 0;
  if (!Number.isSafeInteger(speed) || !Number.isSafeInteger(special) || speed < 0 || special < 0 || speed > 100000 || special > 100000) fail('invalid_fighter_attrs');
  if (f.backstepTicks < 1 || f.sidestepTicks < 1 || f.forwardJumpTicks < 1 || f.hitLightTicks < 1 || f.hitHeavyTicks < 1) fail('invalid_fighter_ticks');
  if (Math.abs(f.startXMm) > 12000 || Math.abs(f.startZMm) > 12000) fail('invalid_fighter_start');
}

/** FightRules.Validate (same checks, same order, same codes). */
export function validateRules(r: FightRules): void {
  for (const k of GLOBAL_KEYS) if (!Number.isSafeInteger(r[k]) || r[k] < 0) fail('invalid_' + k);
  if (r.maxTicks < 1 || r.maxTicks > 7200 || r.telegraphTicks < 1 || r.chainTelegraphTicks < 1 || r.breakLinePm > 1000 || r.chainMax < 1) fail('invalid_rules');
  if (r.shoveOnHeavyInClose > 1 || r.chargeTelegraphTicks < 1 || r.escapeTurnTicks + r.escapeRunTicks + r.escapeTurnBackTicks < 1 || r.hpScaleLights > 1000) fail('invalid_rules');
  if (!Array.isArray(r.fighters) || r.fighters.length < 2 || r.fighters.length > 2 * MAX_ROSTER_PER_SIDE) fail('invalid_fighters');
  for (const f of r.fighters) validateFighter(f);
  for (let i = 0; i < r.fighters.length; i++) for (let j = i + 1; j < r.fighters.length; j++) if (r.fighters[i].id === r.fighters[j].id) fail('duplicate_fighter');
  for (let s = 0; s < 2; s++) { const n = rosterOf(r, s).length; if (n < 1 || n > MAX_ROSTER_PER_SIDE) fail('invalid_roster'); }
}

function exact(o: Record<string, unknown>, keys: readonly string[]): void {
  if (Object.keys(o).length !== keys.length) fail('invalid_fields');
  for (const k of keys) if (!Object.prototype.hasOwnProperty.call(o, k)) fail('missing_' + k);
}
function int32(v: unknown, k: string): number {
  if (typeof v !== 'number' || !Number.isInteger(v)) fail('invalid_' + k);
  const n = v as number;
  if (n < -2147483648 || n > 2147483647) fail('invalid_' + k);
  return n;
}
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function fighterFromJson(o: unknown): FightFighterDef {
  if (!isObj(o)) return fail('invalid_fighter');
  exact(o, ['id', ...FIGHTER_KEYS]);
  if (typeof o.id !== 'string') fail('invalid_id');
  const f = { id: o.id as string } as FightFighterDef;
  for (const k of FIGHTER_KEYS) f[k] = int32(o[k], k);
  return f;
}

/** FightRules.FromJson: strict (every key, integers only, nothing extra), then Validate. Admission shape, not authorization. */
export function rulesFromJson(o: unknown): FightRules {
  if (!isObj(o)) return fail('invalid_rules');
  exact(o, ['schemaVersion', 'simVersion', 'tickHz', 'rules', 'fighters']);
  if (o.schemaVersion !== RULES_SCHEMA || o.simVersion !== SIM_VERSION) fail('invalid_version');
  if (int32(o.tickHz, 'tickHz') !== TICK_HZ) fail('invalid_tickHz');
  const g = o.rules;
  if (!isObj(g)) return fail('invalid_rules');
  exact(g, GLOBAL_KEYS);
  const values = {} as FightRulesValues;
  for (const k of GLOBAL_KEYS) values[k] = int32(g[k], k);
  const fs = o.fighters;
  if (!Array.isArray(fs) || fs.length < 2 || fs.length > 2 * MAX_ROSTER_PER_SIDE) fail('invalid_fighters');
  const r: FightRules = { ...values, fighters: (fs as unknown[]).map(fighterFromJson) };
  validateRules(r);
  return r;
}

/** FightChaseRules.Validate (same checks, same order, same codes). */
export function validateChaseRules(c: FightChaseRules): void {
  for (const k of CHASE_KEYS) if (!Number.isSafeInteger(c[k]) || c[k] < 0) fail('invalid_chase_' + k);
  if (c.ringStop > 1 || c.chaserSpeedPm < 1000 || c.chaserSpeedPm > 2000 || c.caughtPullTicks < 1) fail('invalid_chase_rules');
}

/** FightChaseRules.FromJson: strict (every key, integers only, nothing extra), then validateChaseRules. */
export function chaseFromJson(o: unknown): FightChaseRules {
  if (!isObj(o)) return fail('invalid_chase');
  exact(o, CHASE_KEYS);
  const c = {} as FightChaseRules;
  for (const k of CHASE_KEYS) c[k] = int32(o[k], k);
  validateChaseRules(c);
  return c;
}

/** FightRules.FromJsonAny(o, out chase): duel-rules-3 (chase null, today's core) or duel-rules-4 (the same document + a strict chase block). */
function rulesDoc34FromJson(o: unknown): { rules: FightRules; chase: FightChaseRules | null } {
  if (isObj(o) && o.schemaVersion === RULES_SCHEMA_4) {
    exact(o, ['schemaVersion', 'simVersion', 'tickHz', 'rules', 'fighters', 'chase']);
    const { chase, ...rest } = o;
    const rules = rulesFromJson({ ...rest, schemaVersion: RULES_SCHEMA });
    return { rules, chase: chaseFromJson(chase) };
  }
  return { rules: rulesFromJson(o), chase: null };
}

/** FightRules.FromJsonAny(o, out chase, out attrs): duel-rules-3 (chase + attrs null), duel-rules-4 (attrs null) or duel-rules-5
 * (duel-rules-4 with simVersion duel-sim-4 + a strict attrs block + per-fighter speed / special). Same checks, order and codes as C#. */
export function rulesDocFromJson(o: unknown): { rules: FightRules; chase: FightChaseRules | null; attrs: FightAttrRules | null; tempo: FightTempoRules | null } {
  // duel-rules-10: the duel-rules-9 document (simVersion duel-sim-9) + a strict ko block, carried as tempo.ko
  if (isObj(o) && o.schemaVersion === RULES_SCHEMA_10) {
    if (!Object.prototype.hasOwnProperty.call(o, 'ko')) fail('missing_ko');
    if (o.simVersion !== SIM_VERSION_9) fail('invalid_version');
    const { ko, ...rest } = o;
    const nine = rulesDocFromJson({ ...rest, schemaVersion: RULES_SCHEMA_9_TESTBED, simVersion: SIM_VERSION_8 });
    if (!nine.tempo || !nine.tempo.pace) return fail('invalid_pace');
    return { ...nine, tempo: { ...nine.tempo, ko: koFromJson(ko, nine.rules.fighters.length) } };
  }
  // duel-rules-9 (test bed): the duel-rules-8 document (simVersion duel-sim-8) + a strict pace block, carried as tempo.pace
  if (isObj(o) && o.schemaVersion === RULES_SCHEMA_9_TESTBED) {
    // the Signature Specials block is optional on the test bed: absent = the rules-9 document exactly as before
    const hasSig = Object.prototype.hasOwnProperty.call(o, 'sig'), hasPhase = Object.prototype.hasOwnProperty.call(o, 'phase'), hasJump = Object.prototype.hasOwnProperty.call(o, 'jump');
    exact(o, ['schemaVersion', 'simVersion', 'tickHz', 'rules', 'fighters', 'chase', 'attrs', 'tempo', 'guard', 'stamina', 'pace', ...(hasSig ? ['sig'] : []), ...(hasPhase ? ['phase'] : []), ...(hasJump ? ['jump'] : [])]);
    if (o.simVersion !== SIM_VERSION_8) fail('invalid_version');
    const { pace, sig, phase, jump, ...rest } = o;
    const eight = rulesDocFromJson({ ...rest, schemaVersion: RULES_SCHEMA_8, simVersion: SIM_VERSION_7 });
    if (!eight.tempo || !eight.tempo.stamina) return fail('invalid_stamina');
    return { ...eight, tempo: { ...eight.tempo, pace: paceFromJson(pace), ...(hasSig ? { sig: sigFromJson(sig, eight.rules.fighters.length) } : {}),
      ...(hasPhase ? { phase: phaseFromJson(phase) } : {}), ...(hasJump ? { jump: jumpFromJson(jump) } : {}) } };
  }
  // duel-rules-8: the duel-rules-7 document (simVersion duel-sim-7) + a strict stamina block, carried as tempo.stamina
  if (isObj(o) && o.schemaVersion === RULES_SCHEMA_8) {
    exact(o, ['schemaVersion', 'simVersion', 'tickHz', 'rules', 'fighters', 'chase', 'attrs', 'tempo', 'guard', 'stamina']);
    if (o.simVersion !== SIM_VERSION_7) fail('invalid_version');
    const { stamina, ...rest } = o;
    const seven = rulesDocFromJson({ ...rest, schemaVersion: RULES_SCHEMA_7, simVersion: SIM_VERSION_6 });
    if (!seven.tempo || !seven.tempo.guard) return fail('invalid_guard');
    return { ...seven, tempo: { ...seven.tempo, stamina: staminaFromJson(stamina) } };
  }
  // duel-rules-7: the duel-rules-6 document (simVersion duel-sim-6) + a strict guard block, carried as tempo.guard
  if (isObj(o) && o.schemaVersion === RULES_SCHEMA_7) {
    exact(o, ['schemaVersion', 'simVersion', 'tickHz', 'rules', 'fighters', 'chase', 'attrs', 'tempo', 'guard']);
    if (o.simVersion !== SIM_VERSION_6) fail('invalid_version');
    const { guard, ...rest } = o;
    const six = rulesDocFromJson({ ...rest, schemaVersion: RULES_SCHEMA_6, simVersion: SIM_VERSION_5 });
    if (!six.tempo) return fail('invalid_tempo');
    return { ...six, tempo: { ...six.tempo, guard: guardFromJson(guard) } };
  }
  // duel-rules-6: the duel-rules-5 document (simVersion duel-sim-5) + a strict tempo block
  if (isObj(o) && o.schemaVersion === RULES_SCHEMA_6) {
    exact(o, ['schemaVersion', 'simVersion', 'tickHz', 'rules', 'fighters', 'chase', 'attrs', 'tempo']);
    if (o.simVersion !== SIM_VERSION_5) fail('invalid_version');
    const { tempo, ...rest } = o;
    const five = rulesDoc5FromJson({ ...rest, schemaVersion: RULES_SCHEMA_5, simVersion: SIM_VERSION_4 });
    if (!five.attrs) fail('invalid_attrs');
    return { ...five, tempo: tempoFromJson(tempo) };
  }
  return { ...rulesDoc5FromJson(o), tempo: null };
}

/** FightTempoRules.Validate (same checks, same order, same codes). */
export function validateTempoRules(t: FightTempoRules): void {
  for (const k of TEMPO_KEYS) if (!Number.isSafeInteger(t[k]) || t[k] < 0) fail('invalid_tempo_' + k);
  if (t.lightTelegraphTicks < 1 || t.lightTelegraphTicks > 60 || t.cancelGuard > 1 || t.cancelStep > 1 || t.cancelPunishable > 1) fail('invalid_tempo_rules');
}

/** FightTempoRules.FromJson: strict (every key, integers only, nothing extra), then validateTempoRules. */
export function tempoFromJson(o: unknown): FightTempoRules {
  if (!isObj(o)) return fail('invalid_tempo');
  exact(o, TEMPO_KEYS);
  const t = {} as FightTempoRules;
  for (const k of TEMPO_KEYS) t[k] = int32(o[k], k);
  validateTempoRules(t);
  return t;
}

function rulesDoc5FromJson(o: unknown): { rules: FightRules; chase: FightChaseRules | null; attrs: FightAttrRules | null } {
  if (isObj(o) && o.schemaVersion === RULES_SCHEMA_5) {
    exact(o, ['schemaVersion', 'simVersion', 'tickHz', 'rules', 'fighters', 'chase', 'attrs']);
    if (o.simVersion !== SIM_VERSION_4) fail('invalid_version');
    const fs = o.fighters;
    if (!Array.isArray(fs) || fs.length < 2 || fs.length > 2 * MAX_ROSTER_PER_SIDE) return fail('invalid_fighters');
    const speeds: number[] = [], specials: number[] = [], fs4: unknown[] = [];
    for (const f of fs as unknown[]) {
      if (!isObj(f)) return fail('invalid_fighter');
      if (!Object.prototype.hasOwnProperty.call(f, 'speed')) fail('missing_speed');
      if (!Object.prototype.hasOwnProperty.call(f, 'special')) fail('missing_special');
      speeds.push(int32(f.speed, 'speed')); specials.push(int32(f.special, 'special'));
      const { speed: _s, special: _p, ...c } = f; fs4.push(c);
    }
    const { attrs, ...rest } = o;
    const four = rulesDoc34FromJson({ ...rest, schemaVersion: RULES_SCHEMA_4, simVersion: SIM_VERSION, fighters: fs4 });
    if (!four.chase) fail('invalid_chase');
    four.rules.fighters.forEach((f, i) => { f.speed = speeds[i]; f.special = specials[i]; });
    validateRules(four.rules);
    return { rules: four.rules, chase: four.chase, attrs: attrsFromJson(attrs) };
  }
  return { ...rulesDoc34FromJson(o), attrs: null };
}

/** FightAttrRules.Validate (same checks, same order, same codes). */
export function validateAttrRules(a: FightAttrRules): void {
  for (const k of ATTR_KEYS) if (!Number.isSafeInteger(a[k]) || a[k] < 0) fail('invalid_attrs_' + k);
  if (a.moveMinPm > 1000 || a.moveMaxPm < 1000 || a.moveMaxPm > 2000 || a.moveEdgePm > 2000 || a.evadeMaxPm > 1000 || a.evadeBasePm > 1000 || a.evadeEdgePm > 5000
    || a.syncMinPm > 1000 || a.syncMaxPm < 1000 || a.syncMaxPm > 3000 || a.syncEdgePm > 10000 || a.specialDmgMaxPm < 1000 || a.specialDmgMaxPm > 2000 || a.specialDmgEdgePm > 10000
    || a.specialOpenPm < 1000 || a.specialOpenPm > 5000 || a.finisherTempoCutTicks > 10
    || a.chaseParity > 1 || a.evadeWide > 1 || a.evadeSpecials > 1 || a.tempoMaxTicks > 10 || a.initiativeMinEdgePm > 1000 || a.retreatChainMax > 100) fail('invalid_attrs_rules');
}

/** FightAttrRules.FromJson: strict (every key, integers only, nothing extra), then validateAttrRules. */
export function attrsFromJson(o: unknown): FightAttrRules {
  if (!isObj(o)) return fail('invalid_attrs');
  exact(o, ATTR_KEYS);
  const a = {} as FightAttrRules;
  for (const k of ATTR_KEYS) a[k] = int32(o[k], k);
  validateAttrRules(a);
  return a;
}

// ---------------------------------------------------------------- duel-rules-5 curves (FightAttrRules; C# long math, truncating)

const clampL = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
/** The pair-relative edge of `own` over `opp`, per-mille (truncating; 0 when both are 0). */
export function attrEdge(own: number, opp: number): number { return own + opp <= 0 ? 0 : div((own - opp) * 1000, own + opp); }
export function moveMul(a: FightAttrRules, e: number): number { return clampL(1000 + div(a.moveEdgePm * e, 1000), a.moveMinPm, a.moveMaxPm); }
export function evadeChance(a: FightAttrRules, e: number): number { return clampL(a.evadeBasePm + div(a.evadeEdgePm * e, 1000), 0, a.evadeMaxPm); }
export function tempoTicks(a: FightAttrRules, e: number): number {
  // #72.80: the faster wind-up needs the same clear speed gap as the trade win (FightAttrRules.TempoTicks)
  return e <= 0 || a.tempoFullEdgePm <= 0 || (a.initiativeMinEdgePm > 0 && e < a.initiativeMinEdgePm) ? 0 : clampL(div(a.tempoMaxTicks * e, a.tempoFullEdgePm), 0, a.tempoMaxTicks);
}
export function syncMul(a: FightAttrRules, e: number): number { return clampL(1000 + div(a.syncEdgePm * e, 1000), a.syncMinPm, a.syncMaxPm); }
export function specialDmgMul(a: FightAttrRules, e: number): number {
  return clampL(1000 + div(a.specialDmgEdgePm * e, 1000), 2000 - a.specialDmgMaxPm, a.specialDmgMaxPm);
}

/** The evade stream's seed word: LE u32 of the first 4 bytes of SHA-256(ASCII "duel-sim-4/evade" || 32 seed bytes). */
export function evadeWord(seed: Uint8Array): number {
  const tag = asciiBytes('duel-sim-4/evade'), buf = new Uint8Array(tag.length + seed.length);
  buf.set(tag, 0); buf.set(seed, tag.length);
  return readU32LE(sha256(buf), 0);
}

/** murmur3 fmix32 over (word, attacker side, attacker's roll index) -> 0..999 by multiply-shift (uint32 via Math.imul + >>> 0;
 * x * 1000 < 2^42 is exact in a double, so the floor of / 2^32 is C#'s (ulong) x * 1000 >> 32). */
export function rollPm(word: number, side: number, index: number): number {
  let x = ((word >>> 0) ^ Math.imul(side + 1, 0x85ebca6b) ^ Math.imul(index, 0x9e3779b1)) >>> 0;
  x = (x ^ (x >>> 16)) >>> 0; x = Math.imul(x, 0x85ebca6b) >>> 0; x = (x ^ (x >>> 13)) >>> 0; x = Math.imul(x, 0xc2b2ae35) >>> 0; x = (x ^ (x >>> 16)) >>> 0;
  return Math.floor((x * 1000) / 4294967296);
}

/** FightRules.ToJson (key order = hash order; JSON key order is not significant to the hash). */
export function rulesToJson(r: FightRules): DuelRules3Doc {
  const rules = {} as FightRulesValues;
  for (const k of GLOBAL_KEYS) rules[k] = r[k];
  const fighters = r.fighters.map(f => { const o = { id: f.id } as FightFighterDef; for (const k of FIGHTER_KEYS) o[k] = f[k]; return o; });
  return { schemaVersion: RULES_SCHEMA, simVersion: SIM_VERSION, tickHz: TICK_HZ, rules, fighters };
}

/** FightRules.ToJson(chase): duel-rules-4 when chase is set (keys after `fighters`, as Newtonsoft writes them), else duel-rules-3. */
export function rulesDocToJson(r: FightRules, chase: FightChaseRules | null): DuelRules3Doc | DuelRules4Doc {
  const doc = rulesToJson(r);
  if (!chase) return doc;
  const c = {} as FightChaseRules;
  for (const k of CHASE_KEYS) c[k] = chase[k];
  return { ...doc, schemaVersion: RULES_SCHEMA_4, chase: c };
}

/** FightRules.ToJson(chase, attrs): duel-rules-5 when attrs is set (needs chase): the duel-rules-4 document with simVersion
 * duel-sim-4, `attrs` after `chase`, every fighter + speed / special (the C# key order); attrs null = rulesDocToJson(r, chase). */
export function rulesDocToJson5(r: FightRules, chase: FightChaseRules | null, attrs: FightAttrRules | null): DuelRules3Doc | DuelRules4Doc | DuelRules5Doc {
  if (!attrs) return rulesDocToJson(r, chase);
  if (!chase) return fail('invalid_attrs_without_chase');
  const four = rulesDocToJson(r, chase) as DuelRules4Doc;
  const a = {} as FightAttrRules;
  for (const k of ATTR_KEYS) a[k] = attrs[k];
  const fighters = four.fighters.map((f, i) => ({ ...f, speed: r.fighters[i].speed ?? 0, special: r.fighters[i].special ?? 0 }));
  return { ...four, schemaVersion: RULES_SCHEMA_5, simVersion: SIM_VERSION_4, attrs: a, fighters };
}

/** "duel-rules-3" ASCII, every global int32 LE, fighter count, then per fighter: id length + ASCII id + every FIGHTER_KEYS int32. */
export function rulesCanonicalBytes(r: FightRules): Uint8Array {
  const w = new Int32Writer(512).ascii(RULES_SCHEMA);
  for (const k of GLOBAL_KEYS) w.int(r[k]);
  w.int(r.fighters.length);
  for (const f of r.fighters) {
    const id = asciiBytes(f.id);
    w.int(id.length).bytes(id);
    for (const k of FIGHTER_KEYS) w.int(f[k]);
  }
  return w.done();
}
/** duel-rules-4 (chase set): "duel-rules-4" ASCII, every global int32 LE, every CHASE_KEYS int32 LE, then the fighter count
 * and the fighters exactly as duel-rules-3. Chase null = rulesCanonicalBytes (duel-rules-3, byte for byte). */
export function rulesCanonicalBytes4(r: FightRules, chase: FightChaseRules | null): Uint8Array {
  if (!chase) return rulesCanonicalBytes(r);
  const w = new Int32Writer(512).ascii(RULES_SCHEMA_4);
  for (const k of GLOBAL_KEYS) w.int(r[k]);
  for (const k of CHASE_KEYS) w.int(chase[k]);
  w.int(r.fighters.length);
  for (const f of r.fighters) {
    const id = asciiBytes(f.id);
    w.int(id.length).bytes(id);
    for (const k of FIGHTER_KEYS) w.int(f[k]);
  }
  return w.done();
}
/** duel-rules-5 (attrs set; needs chase): "duel-rules-5" ASCII, every global int32 LE, every CHASE_KEYS, every ATTR_KEYS, the
 * fighter count, then per fighter the duel-rules-3 bytes + speed + special (int32 LE). Attrs null = rulesCanonicalBytes4. */
export function rulesCanonicalBytes5(r: FightRules, chase: FightChaseRules | null, attrs: FightAttrRules | null): Uint8Array {
  if (!attrs) return rulesCanonicalBytes4(r, chase);
  if (!chase) return fail('invalid_attrs_without_chase');
  const w = new Int32Writer(640).ascii(RULES_SCHEMA_5);
  for (const k of GLOBAL_KEYS) w.int(r[k]);
  for (const k of CHASE_KEYS) w.int(chase[k]);
  for (const k of ATTR_KEYS) w.int(attrs[k]);
  w.int(r.fighters.length);
  for (const f of r.fighters) {
    const id = asciiBytes(f.id);
    w.int(id.length).bytes(id);
    for (const k of FIGHTER_KEYS) w.int(f[k]);
    w.int(f.speed ?? 0).int(f.special ?? 0);
  }
  return w.done();
}
/** FightGuardRules.Validate (duel-rules-7). */
export function validateGuardRules(g: FightGuardRules): void {
  for (const k of GUARD_KEYS) if (!Number.isSafeInteger(g[k]) || g[k] < 0) fail('invalid_guard_' + k);
  if (g.holdDrainPm > 1000 || g.reraiseMinPm > 1000) fail('invalid_guard_rules');
}

/** FightGuardRules.FromJson: strict (every key, integers only, nothing extra), then validateGuardRules. */
export function guardFromJson(o: unknown): FightGuardRules {
  if (!isObj(o)) return fail('invalid_guard');
  exact(o, GUARD_KEYS);
  const g = {} as FightGuardRules;
  for (const k of GUARD_KEYS) g[k] = int32(o[k], k);
  validateGuardRules(g);
  return g;
}

/** FightStaminaRules.Validate (duel-rules-8). */
export function validateStaminaRules(t: FightStaminaRules): void {
  for (const k of STAMINA_KEYS) if (!Number.isSafeInteger(t[k]) || t[k] < 0) fail('invalid_stamina_' + k);
  if (t.windRegenPmPerSec > 1000 || t.windExitPm > 1000) fail('invalid_stamina_rules');
}

/** FightStaminaRules.FromJson: strict (every key, integers only, nothing extra), then validateStaminaRules. */
export function staminaFromJson(o: unknown): FightStaminaRules {
  if (!isObj(o)) return fail('invalid_stamina');
  exact(o, STAMINA_KEYS);
  const t = {} as FightStaminaRules;
  for (const k of STAMINA_KEYS) t[k] = int32(o[k], k);
  validateStaminaRules(t);
  return t;
}

/** FightPaceRules.Validate (duel-rules-9 test bed). */
export function validatePaceRules(p: FightPaceRules): void {
  for (const k of PACE_KEYS) if (!Number.isSafeInteger(p[k]) || p[k] < 0) fail('invalid_pace_' + k);
  if (p.strafeFloorPm > 1000 || p.backFloorPm > 1000 || p.accelStartPm > 1000 || p.accelTicks < 1 || p.stopTicks < 1 || p.dashTicks < 1 || p.dodgeSideTicks < 1
    || p.dodgeBackTicks < 1 || p.homingMaxTicks < 1 || p.homingMaxTicks > 120 || p.hitCancelDash > 1 || p.homingDodgeEvade > 1 || p.homingTrackMm > p.homingMmPerTick || p.launchTicks < 1 || p.rollTicks < 1 || p.launchFollowPm > 1000
    || p.getupInvulnTicks > p.getupTicks || p.dashMm > 6000 || p.homingMmPerTick > 1000 || p.launchMm > 6000 || p.rollMm > 6000) fail('invalid_pace_rules');
}

/** FightPaceRules.FromJson: strict (every key, integers only, nothing extra), then validatePaceRules. */
export function paceFromJson(o: unknown): FightPaceRules {
  if (!isObj(o)) return fail('invalid_pace');
  exact(o, PACE_KEYS);
  const p = {} as FightPaceRules;
  for (const k of PACE_KEYS) p[k] = int32(o[k], k);
  validatePaceRules(p);
  return p;
}

/** duel-rules-6 (tempo set; needs chase + attrs): "duel-rules-6" ASCII, every global int32 LE, every CHASE_KEYS, ATTR_KEYS and
 * TEMPO_KEYS, the fighter count, then per fighter exactly as duel-rules-5. Tempo null = rulesCanonicalBytes5. */
export function rulesCanonicalBytes6(r: FightRules, chase: FightChaseRules | null, attrs: FightAttrRules | null, tempo: FightTempoRules | null): Uint8Array {
  if (!tempo) return rulesCanonicalBytes5(r, chase, attrs);
  if (!chase || !attrs) return fail('invalid_tempo_without_attrs');
  // duel-rules-7 (tempo.guard set): "duel-rules-7" and the GUARD_KEYS after the tempo keys; otherwise duel-rules-6, byte for byte
  // duel-rules-8 (tempo.stamina set, needs guard): "duel-rules-8" and the STAMINA_KEYS after the guard keys
  if (tempo.stamina && !tempo.guard) return fail('invalid_stamina_without_guard');
  // duel-rules-9 test bed (tempo.pace set, needs stamina): "duel-rules-9" and the PACE_KEYS after the stamina keys
  if (tempo.pace && !tempo.stamina) return fail('invalid_pace_without_stamina');
  if (tempo.ko && !tempo.pace) return fail('invalid_ko_without_pace');
  const w = new Int32Writer(720).ascii(tempo.ko ? RULES_SCHEMA_10 : tempo.pace ? RULES_SCHEMA_9_TESTBED : tempo.stamina ? RULES_SCHEMA_8 : tempo.guard ? RULES_SCHEMA_7 : RULES_SCHEMA_6);
  for (const k of GLOBAL_KEYS) w.int(r[k]);
  for (const k of CHASE_KEYS) w.int(chase[k]);
  for (const k of ATTR_KEYS) w.int(attrs[k]);
  for (const k of TEMPO_KEYS) w.int(tempo[k]);
  if (tempo.guard) for (const k of GUARD_KEYS) w.int(tempo.guard[k]);
  if (tempo.stamina) for (const k of STAMINA_KEYS) w.int(tempo.stamina[k]);
  if (tempo.pace) for (const k of PACE_KEYS) w.int(tempo.pace[k]);
  // Signature Specials (needs pace): "sig", then per fighter a present flag and its SIG_MOVE_KEYS (absent = the bytes as before)
  if (tempo.sig) { if (!tempo.pace) return fail('invalid_sig_without_pace'); w.ascii('sig').int(tempo.sig.moves.length); for (const m of tempo.sig.moves) { w.int(m ? 1 : 0); if (m) for (const k of SIG_MOVE_KEYS) w.int(m[k]); } }
  // S3 phases (needs pace): "phase" + PHASE_KEYS after the sig block (absent = the bytes as before)
  if (tempo.phase) { if (!tempo.pace) return fail('invalid_phase_without_pace'); w.ascii('phase'); for (const k of PHASE_KEYS) w.int(tempo.phase[k]); }
  // S4 jumps (needs pace): "jump" + JUMP_KEYS after the phase block (absent = the bytes as before)
  if (tempo.jump) { if (!tempo.pace) return fail('invalid_jump_without_pace'); w.ascii('jump'); for (const k of JUMP_KEYS) w.int(tempo.jump[k]); }
  // duel-rules-10 (needs pace): "ko" + KO_KEYS + one row of KO_ROW_KEYS per fighter after the jump block (absent = the bytes as before)
  if (tempo.ko) { w.ascii('ko'); for (const k of KO_KEYS) w.int(tempo.ko[k]); for (const row of tempo.ko.rows) for (const k of KO_ROW_KEYS) w.int(row[k]); }
  w.int(r.fighters.length);
  for (const f of r.fighters) {
    const id = asciiBytes(f.id);
    w.int(id.length).bytes(id);
    for (const k of FIGHTER_KEYS) w.int(f[k]);
    w.int(f.speed ?? 0).int(f.special ?? 0);
  }
  return w.done();
}

/** FightRules.ToJson(chase, attrs, tempo): duel-rules-6 when tempo is set (needs chase + attrs): the duel-rules-5 document with
 * simVersion duel-sim-5 and `tempo` after `attrs`; tempo null = rulesDocToJson5. */
export function rulesDocToJson6(r: FightRules, chase: FightChaseRules | null, attrs: FightAttrRules | null, tempo: FightTempoRules | null): DuelRules3Doc | DuelRules4Doc | DuelRules5Doc | DuelRules6Doc | DuelRules7Doc | DuelRules8Doc | DuelRules9Doc | DuelRules10Doc {
  if (!tempo) return rulesDocToJson5(r, chase, attrs);
  if (!chase || !attrs) return fail('invalid_tempo_without_attrs');
  const five = rulesDocToJson5(r, chase, attrs) as DuelRules5Doc;
  const t = {} as FightTempoRules;
  for (const k of TEMPO_KEYS) t[k] = tempo[k];
  if (tempo.stamina && !tempo.guard) return fail('invalid_stamina_without_guard');
  if (tempo.pace && !tempo.stamina) return fail('invalid_pace_without_stamina');
  if (tempo.ko && !tempo.pace) return fail('invalid_ko_without_pace');
  if (tempo.guard) {
    // duel-rules-7: `guard` after `tempo`, simVersion duel-sim-6
    const g = {} as FightGuardRules;
    for (const k of GUARD_KEYS) g[k] = tempo.guard[k];
    if (tempo.stamina) {
      // duel-rules-8: `stamina` after `guard`, simVersion duel-sim-7
      const st = {} as FightStaminaRules;
      for (const k of STAMINA_KEYS) st[k] = tempo.stamina[k];
      if (tempo.pace) {
        // duel-rules-9 test bed: `pace` after `stamina`, simVersion duel-sim-8
        const pc = {} as FightPaceRules;
        for (const k of PACE_KEYS) pc[k] = tempo.pace[k];
        const sg = tempo.sig ? { moves: tempo.sig.moves.map(m => (m ? Object.fromEntries(SIG_MOVE_KEYS.map(k => [k, m[k]])) as FightSigMove : null)) } : null;
        const ph = tempo.phase ? Object.fromEntries(PHASE_KEYS.map(k => [k, tempo.phase![k]])) : null;
        const jp = tempo.jump ? Object.fromEntries(JUMP_KEYS.map(k => [k, tempo.jump![k]])) : null;
        const nine = { ...five, schemaVersion: RULES_SCHEMA_9_TESTBED, simVersion: SIM_VERSION_8, tempo: t, guard: g, stamina: st, pace: pc, ...(sg ? { sig: sg } : {}), ...(ph ? { phase: ph } : {}), ...(jp ? { jump: jp } : {}) } as DuelRules9Doc;
        if (!tempo.ko) return nine;
        // duel-rules-10: `ko` after `jump`, simVersion duel-sim-9
        const ko = {} as FightKoRules;
        for (const k of KO_KEYS) ko[k] = tempo.ko[k];
        ko.rows = tempo.ko.rows.map(row => { const r = {} as FightKoRow; for (const k of KO_ROW_KEYS) r[k] = row[k]; return r; });
        return { ...nine, schemaVersion: RULES_SCHEMA_10, simVersion: SIM_VERSION_9, ko };
      }
      return { ...five, schemaVersion: RULES_SCHEMA_8, simVersion: SIM_VERSION_7, tempo: t, guard: g, stamina: st };
    }
    return { ...five, schemaVersion: RULES_SCHEMA_7, simVersion: SIM_VERSION_6, tempo: t, guard: g };
  }
  return { ...five, schemaVersion: RULES_SCHEMA_6, simVersion: SIM_VERSION_5, tempo: t };
}

export function rulesHashBytes(r: FightRules): Uint8Array { return sha256(rulesCanonicalBytes(r)); }
/** The issued snapshot's hash: duel-rules-6's when `tempo` is set (needs chase + attrs), duel-rules-5's when `attrs` is set (needs
 * chase), duel-rules-4's when only `chase` is set, else duel-rules-3's (the one-argument form). */
export function rulesHash(r: FightRules, chase: FightChaseRules | null = null, attrs: FightAttrRules | null = null, tempo: FightTempoRules | null = null): string {
  return hex(sha256(rulesCanonicalBytes6(r, chase, attrs, tempo)));
}
