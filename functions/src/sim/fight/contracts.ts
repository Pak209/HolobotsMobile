/**
 * duel-sim-3 plug-in surface, ported from HolobotsUnity `Sim/Fight/FightContracts.cs` (fight-core-1, fight-tune-1 r2, fight-tune-2 r3).
 * Enum values ARE the C# byte values (they are hashed and on the wire): append only, never renumber.
 */

/** DoubleTap (8): HolobotsUnity fight-input-2 (#134) — the stick double-tapped, stepX/stepZ = its world direction (never 0,0);
 * the r3 core makes a double-tap AWAY from the rival the quick escape (from EDGE or the fighter's own BREAK). */
/** Dash (9) / Jump (10): duel-rules-9 test bed (pokken-pace S1+S2) ONLY: the core refuses them (fight_input_press) on every earlier
 * rules version, exactly as before they existed. Dash carries a direction (stepX/stepZ): a direction = the ground dash, 0,0 = the
 * homing dash. Jump (S4) carries the drift direction (stepX/stepZ; 0,0 = straight up) and has a rule only with the jump block
 * (tempo.jump); without it a rules-9 core accepts it and ignores it, as before. */
export const Press = { None: 0, Light: 1, Heavy: 2, Special: 3, Feint: 4, Step: 5, Shove: 6, Disengage: 7, DoubleTap: 8, Dash: 9, Jump: 10 } as const;
export type FightPress = (typeof Press)[keyof typeof Press];
export const PRESS_NAMES = ['None', 'Light', 'Heavy', 'Special', 'Feint', 'Step', 'Shove', 'Disengage', 'DoubleTap', 'Dash', 'Jump'] as const;

export const State = { OutOfRange: 0, EdgeOfRange: 1, Exchange: 2, CloseRange: 3, Break: 4 } as const;
export type FightState = (typeof State)[keyof typeof State];

/** Homing 9, Launched 10, Knockdown 11, GetUp 12: duel-rules-9 test bed only (never entered on an earlier rules version). Jump 13: the
 * rules-9 jump block only (the squat, the air time, an air dash and the landing; a dive strike is a Telegraph, see JumpStage). */
export const Action = { Idle: 0, Telegraph: 1, Recovery: 2, Step: 3, Stun: 4, Shove: 5, FeintRecovery: 6, Ko: 7, Escape: 8, Homing: 9, Launched: 10, Knockdown: 11, GetUp: 12, Jump: 13 } as const;
/** S4 jumps (jump block only): the stage of a fighter's jump (FightFighter.jumpStage). Dive = the dive strike's wind-up (action
 * Telegraph, move Heavy) on its way down. */
export const JumpStage = { None: 0, Squat: 1, Air: 2, AirDash: 3, Land: 4, Dive: 5 } as const;
export type FightAction = (typeof Action)[keyof typeof Action];

export const Guard = { Down: 0, Raising: 1, Up: 2, Lowering: 3 } as const;
export type FightGuard = (typeof Guard)[keyof typeof Guard];

export const Move = { None: 0, Light: 1, Heavy: 2, Special: 3, Charge: 4 } as const;
export type FightMove = (typeof Move)[keyof typeof Move];
export const MOVE_NAMES = ['None', 'Light', 'Heavy', 'Special', 'Charge'] as const;

/** Dash 14, HomingDash 15, Launched 16, Roll 17: duel-rules-9 test bed only. JumpSquat 18, Airborne 19, AirDash 20, Dive 21, JumpLand
 * 22: the jump block only. */
export const Loco = { Still: 0, Forward: 1, Backpedal: 2, StrafeL: 3, StrafeR: 4, Backstep: 5, SidestepL: 6, SidestepR: 7, ForwardJump: 8, Lunge: 9, Pushed: 10, TurnAway: 11, EscapeRun: 12, TurnBack: 13,
  Dash: 14, HomingDash: 15, Launched: 16, Roll: 17, JumpSquat: 18, Airborne: 19, AirDash: 20, Dive: 21, JumpLand: 22 } as const;
export type FightLoco = (typeof Loco)[keyof typeof Loco];

export const Outcome = { Hit: 0, Blocked: 1, Perfect: 2, GuardBreak: 3, Whiffed: 4, Evaded: 5, Shielded: 6 } as const;
export type FightOutcome = (typeof Outcome)[keyof typeof Outcome];
export const OUTCOME_NAMES = ['Hit', 'Blocked', 'Perfect', 'GuardBreak', 'Whiffed', 'Evaded', 'Shielded'] as const;

export const EventKind = {
  Telegraph: 0, Feint: 1, FeintBait: 2, Step: 3, Shove: 4, Contact: 5, HardHit: 6, BreakStart: 7, BreakEnd: 8,
  ExchangeStart: 9, ExchangeEnd: 10, Rail: 11, Ko: 12, Denied: 13, Buffered: 14, GuardRaise: 15, GuardLower: 16, Timeout: 17, Swap: 18,
  ForcedSwap: 19, TargetLock: 20, ProbeEnd: 21, Escape: 22,
  // fight-chase-1 (#72.65; only with a duel-rules-4 chase block): see FightCore.cs FightEventKind
  Retreat: 23, Caught: 24, RingStop: 25, ChaseEnd: 26,
  // duel-rules-5 (#72.77; only with an attrs block): Stuffed = a same-tick trade went to the faster side and this side's strike
  // (move) never resolved (SPEED initiative). A SPEED evade is a Contact Evaded with value -1.
  Stuffed: 27,
  // duel-rules-9 test bed (pace block) only: Dash (value = 1 ground dash), Homing (homing dash started), Launch, Knockdown, GetUp
  // (value 1 = a roll), WallStun, DashCancel (value = the press it cancelled into).
  Dash: 28, Homing: 29, Launch: 30, Knockdown: 31, GetUp: 32, WallStun: 33, DashCancel: 34,
  // Signature Specials (rules-9 test bed sig block only): value = SIG_EVENT (0 started, 1 armour absorbed a hit, 2 second hit, 3 slipped)
  Signature: 35,
  // S3 phases (rules-9 test bed phase block only): the fight shifted phase; value = the new phase (PHASE_FIELD / PHASE_DUEL) + 2 when the
  // FIELD anti-stall did it (no landed hit for fieldStallTicks) rather than a full meter
  PhaseShift: 36,
  // S4 jumps (jump block only): Jump (value 0 started = the squat, 1 took off, 2 landed, 3 knocked out of the air), AirDash, Dive
  // (value = the height it dived from, mm)
  Jump: 37, AirDash: 38, Dive: 39,
  // duel-rules-10 (ko block only): Rocked (side = the rocked one, value = its rock count), RockEnd (value = RockEndHow), Slip (side = the
  // one who slipped the strike), KoBlow (side = the striker, value = KoBlowKind)
  Rocked: 40, RockEnd: 41, Slip: 42, KoBlow: 43,
} as const;
/** S3: the fight phases (core.phase). */
export const PHASE_FIELD = 0, PHASE_DUEL = 1;
/** EventKind.Signature values. */
export const SigEvent = { Start: 0, Armor: 1, Second: 2, Slip: 3 } as const;
/** duel-rules-10: EventKind.RockEnd values, EventKind.KoBlow values, and core.koBy (what knocked the first Holobot out; 0 = nobody yet,
 * or a knockout that is none of the three, such as the last health taken through a block). */
export const RockEndHow = { Time: 1, Parry: 2, Slip: 3 } as const;
export const KoBlowKind = { Finish: 1, Flash: 2 } as const;
export const KoBy = { None: 0, Damage: 1, Finish: 2, Flash: 3 } as const;
export type FightEventKind = (typeof EventKind)[keyof typeof EventKind];
export const EVENT_NAMES = ['Telegraph', 'Feint', 'FeintBait', 'Step', 'Shove', 'Contact', 'HardHit', 'BreakStart', 'BreakEnd', 'ExchangeStart',
  'ExchangeEnd', 'Rail', 'Ko', 'Denied', 'Buffered', 'GuardRaise', 'GuardLower', 'Timeout', 'Swap', 'ForcedSwap', 'TargetLock', 'ProbeEnd', 'Escape',
  'Retreat', 'Caught', 'RingStop', 'ChaseEnd', 'Stuffed', 'Dash', 'Homing', 'Launch', 'Knockdown', 'GetUp', 'WallStun', 'DashCancel', 'Signature', 'PhaseShift', 'Jump', 'AirDash', 'Dive', 'Rocked', 'RockEnd', 'Slip', 'KoBlow'] as const;

/** Denied reason codes (FightEvent.value). */
export const Deny = { Guarding: 1, Sync: 2, NotClose: 3, Busy: 4, FeintWindow: 5, Ko: 6, Lockout: 7, SameSlot: 8, KnockedOut: 9, NoSuchSlot: 10, TargetNotFielded: 11,
  NotEdgeOrBreak: 12, RetreatCooldown: 13, /** duel-rules-9 test bed: no homing dash while winded. */ Winded: 14,
  /** duel-rules-10: a strike pressed while rocked / a swap asked while the fielded Holobot is rocked / while it is still open after a
   * strike of its own that was missed, evaded, blocked or parried. */ Rocked: 15, RockedSwap: 16, OpenSwap: 17 } as const;
/** fight-chase-1: why a runner's tag ended (the ChaseEnd event's value; C# FightChaseEnd). */
export const ChaseEnd = { Turned: 1, Caught: 2, Closed: 3, Lapsed: 4, Ko: 5, Benched: 6 } as const;

export const NO_PICK = 255;

/** One side's input for one tick (FightInput). deploy/target default to NO_PICK (255). */
export type FightInput = {
  moveX: number; moveZ: number; guard: boolean; press: FightPress;
  stepX: number; stepZ: number; specialTier: number; deploy: number; target: number;
};

export function idleInput(): FightInput {
  return { moveX: 0, moveZ: 0, guard: false, press: Press.None, stepX: 0, stepZ: 0, specialTier: 0, deploy: NO_PICK, target: NO_PICK };
}

/** FightInput.Check: the core refuses (throws) rather than clamping. */
export function checkInput(i: FightInput): void {
  if (i.moveX === -128 || i.moveZ === -128 || i.stepX === -128 || i.stepZ === -128) throw new RangeError('fight_input_axis');
  // codes 9/10 pass here and are refused by the core unless it runs the duel-rules-9 pace block (the same 'fight_input_press')
  if (i.press > Press.Jump) throw new RangeError('fight_input_press');
  if (i.specialTier > 2) throw new RangeError('fight_input_tier');
}

/** Same-tick press order (higher first): double-tap > step > shove > special > heavy > light > feint > disengage. */
export function pressRank(p: number): number {
  switch (p) {
    case Press.Jump: return 10;   // duel-rules-9 test bed only
    case Press.Dash: return 9;    // duel-rules-9 test bed only
    case Press.DoubleTap: return 8;
    case Press.Step: return 7;
    case Press.Shove: return 6;
    case Press.Special: return 5;
    case Press.Heavy: return 4;
    case Press.Light: return 3;
    case Press.Feint: return 2;
    case Press.Disengage: return 1;
    default: return 0;
  }
}
export function collapse(a: FightPress, b: FightPress): FightPress {
  return pressRank(a) >= pressRank(b) ? a : b;
}

/**
 * Per-side seeded stream: Marsaglia xorshift32 (13, 17, 5). Draws come only from brains; state + draw count are hashed.
 */
export class FightRng {
  state: number;
  draws = 0;
  constructor(seedWord: number) { this.state = (seedWord >>> 0) === 0 ? 0x9e3779b9 : seedWord >>> 0; }
  next(): number {
    let x = this.state;
    x = (x ^ (x << 13)) >>> 0;
    x = (x ^ (x >>> 17)) >>> 0;
    x = (x ^ (x << 5)) >>> 0;
    this.state = x; this.draws++;
    return x;
  }
  /** Uniform in [0, bound) by rejection (no modulo bias); bound 1..2^31. */
  below(bound: number): number {
    if (bound < 1) throw new RangeError('rng_bound');
    const limit = Math.floor(4294967296 / bound) * bound;
    for (let i = 0; i < 64; i++) { const n = this.next(); if (n < limit) return n % bound; }
    throw new RangeError('rng_exhausted');
  }
  chance(pm: number): boolean { return this.below(1000) < pm; }
}

/** The issued CPU personality (duel-sim-3 FightProfile, per-mille). Behaviour only, never stats (rule 1). */
export type FightProfile = {
  id: string;
  aggressionPmPerSec: number; engageMinStaminaPm: number; preferredBand: number; preferredBandOffsetMm: number;
  chainMeanMilli: number; heavyRatioPm: number; feintRatePm: number; guardRatePm: number; counterRatePm: number;
  breakAtStaminaPm: number; circleBiasPm: number; shoveRatePm: number; specialPolicy: number;
  beatSharePm: number; burstInPm: number; lowHpRiskPm: number;
  escapeRatePm: number; chargeSharePm: number;   // r3 (fight-tune-2)
};
export const FIGHT_PROFILE_KEYS = ['id', 'aggressionPmPerSec', 'engageMinStaminaPm', 'preferredBand', 'preferredBandOffsetMm', 'chainMeanMilli',
  'heavyRatioPm', 'feintRatePm', 'guardRatePm', 'counterRatePm', 'breakAtStaminaPm', 'circleBiasPm', 'shoveRatePm', 'specialPolicy',
  'beatSharePm', 'burstInPm', 'lowHpRiskPm', 'escapeRatePm', 'chargeSharePm'] as const;

/** The issued rank skill row (FightSkill). */
export type FightSkill = { rank: string; reactionTicks: number; feintReadPm: number; perfectGuardPm: number };
export const FIGHT_SKILL_KEYS = ['rank', 'reactionTicks', 'feintReadPm', 'perfectGuardPm'] as const;

/** Everything a brain may observe about one fighter (FightFighterView). */
export type FightFighterView = {
  tick: number; xMm: number; zMm: number; hp: number; maxHp: number; staminaPm: number; sync: number;
  state: FightState; action: FightAction; guard: FightGuard; move: FightMove;
  telegraphStartTick: number; contactTick: number; actionUntilTick: number; counterWindowUntil: number; chainCount: number;
  gassed: boolean; loco: FightLoco; rosterIndex: number; shieldUntil: number; punishableUntil: number; breakUntil: number;
  /** duel-rules-9 test bed (absent / unused earlier): the tick the current dash / homing / launch / knockdown / get-up started, the
   * get-up invulnerability end, follow-up hits taken in the current launch. Views are not hashed. */
  paceStart?: number; invulnUntil?: number; juggles?: number;
  /** Signature Specials (sig block only): the current strike is this fighter's Signature Special. */
  sig?: boolean;
  /** S4 jumps (jump block only): the jump stage (JumpStage), the body's height above the floor (mm), the air dash already used. */
  jumpStage?: number; heightMm?: number; airDashUsed?: boolean;
  /** duel-rules-10 (ko block only): rocked until this tick (0 = not rocked), the tick the rock began, the shock taken and the chin it is
   * measured against now, the stamina tank, winded. */
  rockedUntil?: number; rockStart?: number; shock?: number; chin?: number; staMax?: number; winded?: boolean;
};
