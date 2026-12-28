import {
  Action, ChaseEnd, checkInput, Deny, EVENT_NAMES, EventKind, FightAction, FightEventKind, FightFighterView, FightGuard, FightInput, FightLoco, FightMove,
  FightOutcome, FightPress, FightRng, FightState, Guard, JumpStage, Loco, Move, MOVE_NAMES, NO_PICK, Outcome, OUTCOME_NAMES, Press, SigEvent, State, PHASE_DUEL, PHASE_FIELD,
  KoBlowKind, KoBy, RockEndHow,
} from './contracts';
import { clamp, dist, div, hex, Int32Writer, isqrt, mulDiv, rngSeedWord, seedBytes, sha256 } from './math';
import {
  ATTR_KEYS, attrEdge, CHASE_KEYS, cloneRules, evadeChance, evadeWord, FightAttrRules, FightChaseRules, FightFighterDef, FightRules, moveMul, rollPm, rosterOf,
  rulesCanonicalBytes5, rulesCanonicalBytes6, rulesHashBytes, SIM_VERSION_4, SIM_VERSION_5, SIM_VERSION_6, SIM_VERSION_7, SIM_VERSION_8, GUARD_KEYS, FightPaceRules, PACE_KEYS, validatePaceRules, STAMINA_KEYS, validateGuardRules, validateStaminaRules, specialDmgMul, syncMul, tempoTicks, validateAttrRules, validateChaseRules, validateRules,
  FightTempoRules, TEMPO_KEYS, validateTempoRules, FightSigMove, FightSigRules, SigTrait, validateSigRules, FightPhaseRules, PHASE_KEYS, validatePhaseRules,
  FightJumpRules, JUMP_KEYS, validateJumpRules, jumpHeightMm, cloneKoRules, FightKoRow, FightKoRules, KO_KEYS, KO_ROW_KEYS, neutralKoRow, SIM_VERSION_9, validateKoRules,
} from './rules';
import { FightWitness } from './witness';

/**
 * duel-sim-3 fight core, a line-for-line port of HolobotsUnity `Sim/Fight/FightCore.cs` (fight-core-1 + fight-tune-1 r2 + fight-tune-2 r3
 * + fight-chase-1 #72.65 behind a duel-rules-4 chase block: `chase` null = today's core byte for byte; + duel-rules-5 SPEED / SPECIAL
 * #72.77/#72.78 behind the attrs block, which needs the chase block: `attrs` null = the duel-rules-3/-4 core byte for byte).
 * Tick order (identical): 0 timers + pending forced Backstep, 1 inputs side 0 then side 1, 2 telegraph starts -> exchange clock,
 * 3 movement, 4+5 contacts (one frozen state, simultaneous contacts both land), 6 regen, 7 forced breaks, 7b KO forced swap,
 * 8 pair state + break exits + witness, 9 KO/timeout, 10 state hash. Integer only; see math.ts for the division rule.
 * Host authority (hard rule 1): the host re-runs this on the issued rules + seed + the client's duel-inputs-2 log and settles
 * what IT computed.
 */

export type FightEvent = { tick: number; side: number; kind: FightEventKind; move: FightMove; outcome: FightOutcome; counter: boolean; value: number };

/** C# FightEvent.ToString (the frozen vectors' event text). */
export function eventText(e: FightEvent): string {
  return e.tick + ' s' + e.side + ' ' + EVENT_NAMES[e.kind] + (e.move !== Move.None ? ' ' + MOVE_NAMES[e.move] : '')
    + (e.kind === EventKind.Contact ? ' ' + OUTCOME_NAMES[e.outcome] + (e.counter ? ' COUNTER' : '') : '') + ' ' + e.value;
}

/** Mutable per-fighter state; every field below `def` is hashed (WriteFighter order). */
export class FightFighter {
  x = 0; z = 0; hp = 0; sta = 0; sync = 0; regenAcc = 0; regenBlockedUntil = 0;
  action: FightAction = Action.Idle; actionUntil = 0;
  atkMove: FightMove = Move.None; atkStart = -1; atkContact = -1; atkFacingX = 0; atkFacingZ = 0; atkCost = 0; atkTier = 0; atkCounter = false;
  punishableUntil = 0;
  guard: FightGuard = Guard.Down; guardInput = false; guardEdgeTick = -1; guardRaiseStart = -1; guardLowerUntil = 0;
  counterWindowUntil = 0; chainCount = 0; lastReadyTick = -1000;
  bufPress: FightPress = Press.None; bufStepX = 0; bufStepZ = 0; bufTier = 0; bufExpiry = -1;
  moveX = 0; moveZ = 0; moveAcc = 0;
  stepKind: FightLoco = Loco.Still; stepDirX = 0; stepDirZ = 0; stepTotal = 0; stepTicks = 0; stepElapsed = 0; stepForced = false;
  pushDirX = 0; pushDirZ = 0; pushTotal = 0; pushTicks = 0; pushElapsed = 0;
  inBreak = false; breakForced = false; backstepPending = false; breakStart = -1; breakUntil = -1;
  lastSelfMoveTick = -1000;
  ko = false; loco: FightLoco = Loco.Still; state: FightState = State.OutOfRange;
  shieldUntil = 0;
  /** r3: tick the current/last quick escape started (-1 never). */
  escStart = -1;
  /** duel-sim-4 (rules-5 only, hashed then): milli-SYNC carry; evade-roll index (as attacker); retreats since its last strike. */
  syncAcc = 0; evadeRolls = 0; retreatChain = 0;
  /** duel-rules-7 (guard-hold-1; hashed only then): the guard dropped from exhaustion and cannot rise until stamina >= reraiseMinPm. */
  guardLocked = false;
  /** duel-rules-8 (stamina-wind-1; hashed only then): stamina hit 0; regen is at least windRegenPmPerSec until stamina >= windExitPm. */
  winded = false;
  /** duel-rules-9 test bed (pace block; hashed only then, FIGHTER_PACE_FIELDS order). paceSpeedPm: the walk ramp (0 = standing,
   * else per mille of the walk speed); paceDirX/Z: the stick it last walked with; paceStart: the tick the current dash / homing /
   * launch / knockdown / get-up started; paceHoming: its Charge came out of a homing dash; paceJuggle: follow-up hits taken in the
   * current launch; paceWall: in a wall stun out of a launch (the knockdown follows); paceInvulnUntil: get-up / roll invulnerability. */
  paceSpeedPm = 0; paceDirX = 0; paceDirZ = 0; paceStart = -1; paceHoming = false; paceJuggle = 0; paceWall = false; paceInvulnUntil = 0;
  /** Signature Specials (sig block; hashed only then, FIGHTER_SIG_FIELDS order). sigActive: the current strike is the signature;
   * sigArmorLeft: ARMOR hits it can still absorb in this wind-up; sigSecondAt / sigSecondDmg: a DOUBLE second hit due (-1 none). */
  sigActive = false; sigArmorLeft = 0; sigSecondAt = -1; sigSecondDmg = 0;
  /** S4 jumps (jump block; hashed only then, FIGHTER_JUMP_FIELDS order). jumpStage: JumpStage; jumpClock: air ticks so far (held
   * during an air dash); jumpH: the body's height above the floor (mm); jumpDirX/Z: the drift (length 1024, or 0,0 straight up);
   * jumpAirDash: this jump's air dash is used; jumpDive: the current strike is a dive; jumpH0: the height the dive started from. */
  jumpStage = 0; jumpClock = 0; jumpH = 0; jumpDirX = 0; jumpDirZ = 0; jumpAirDash = false; jumpDive = false; jumpH0 = 0;
  /** duel-rules-10 (ko block; hashed only then, KO_FIGHTER_FIELDS order). shock / shockAt / shockAcc: the shock taken, its last tick, the
   * drain carry; rockedUntil (0 = not rocked) / rockStart / rocks: ROCKED; chinMulPm: the chin left after earlier rocks; staMax /
   * staMaxAcc: the stamina tank and its carry; guardDownSince (-1 = the guard is not down) / parryFresh: whether the last guard press may
   * PARRY; stepStart / slipFresh: the last dodge and whether it may SLIP. */
  shock = 0; shockAt = -1000; shockAcc = 0; rockedUntil = 0; rockStart = -1; rocks = 0; chinMulPm = 1000; staMax = 1000; staMaxAcc = 0;
  guardDownSince = 0; parryFresh = true; stepStart = -1000; slipFresh = false;
  /** duel-rules-10: this member's row (tempo.ko.rows[its rules index]); hashed with the block. */
  row: FightKoRow = neutralKoRow();
  /** Signature Specials: this member's move (rules.tempo.sig.moves[its rules index]); identity, not hashed (a function of the rules). */
  sig: FightSigMove | null = null;
  /** r3: the FIGHT max HP (issued maxHp x the pair HP scale; = def.maxHp when hpScaleLights is 0). Not hashed (a function of the rules). */
  maxHp: number;
  // identity (not hashed)
  constructor(readonly def: FightFighterDef, readonly rosterIndex: number) { this.maxHp = def.maxHp; }
  // per-tick transients (not hashed)
  staStart = 0; hardHitThisTick = false;
}

/** fight-chase-1 per-side chase state (C# FightChaseSide; hashed only with the chase rules on, CHASE_SIDE_FIELDS order). */
export class FightChaseSide {
  tagged = false; retreatStart = -1; retreatReadyAt = 0; chasedAt = -1; drainAcc = 0; escapedThisRetreat = false;
  caught = 0; retreats = 0; ringStops = 0; ringStopTick = -1;
  /** transient (not hashed): no forced Backstep after a caught hit */
  caughtThisTick = false;
}
export const CHASE_SIDE_FIELDS = ['tagged', 'retreatStart', 'retreatReadyAt', 'chasedAt', 'drainAcc', 'escapedThisRetreat', 'caught', 'retreats', 'ringStops', 'ringStopTick'] as const;

type Contact = { side: number; move: FightMove; outcome: FightOutcome; counter: boolean; hard: boolean; speedEvade: boolean; damage: number; drain: number;
  /** duel-rules-9 test bed only: the strike came out of a homing dash / is a follow-up on a launched target / launches. */
  homing?: boolean; juggle?: boolean; launch?: boolean;
  /** Signature Specials only: the strike is the fighter's signature (its trait applies). */
  sig?: boolean;
  /** duel-rules-10 only: the tick the wind-up began / a timed dodge slipped it / the hit rocked / the target was winded when it was resolved. */
  atkStart?: number; slip?: boolean; rock?: boolean; windedAtHit?: boolean };

const B = (b: boolean) => (b ? 1 : 0);

export const HISTORY_TICKS = 32;

export class FightCore {
  readonly rules: FightRules;
  readonly F: FightFighter[] = [];
  readonly roster: FightFighter[][] = [[], []];
  readonly active = [0, 0];
  readonly swapLockedUntil = [-1, -1];
  readonly switches = [0, 0];
  readonly forcedSwaps = [0, 0];
  readonly targetPick = [0, 0];
  readonly rng: FightRng[] = [];
  readonly witness = new FightWitness();
  readonly events: FightEvent[] = [];
  /** fight-chase-1: the issued duel-rules-4 chase block, or null = today's core exactly (events and state hash). */
  readonly chase: FightChaseRules | null;
  /** fight-chase-1: per-side chase state (null when `chase` is null). */
  readonly chaseState: FightChaseSide[] | null;
  /** duel-rules-5 (#72.77/#72.78): the SPEED / SPECIAL rules, or null = the duel-rules-3/-4 core exactly (events, state hash). */
  readonly attrs: FightAttrRules | null;
  private readonly evadeWordV: number = 0;
  /** duel-rules-6 (server-rulings-1): the light wind-up / recovery-cancel rules, or null = the duel-rules-3/-4/-5 core exactly. */
  readonly tempo: FightTempoRules | null;
  /** duel-rules-9 test bed: the pace block (tempo.pace), or null = the duel-rules-8 core exactly (events, state hash). */
  readonly pace: FightPaceRules | null;
  /** Signature Specials: the sig block (tempo.sig), or null = the rules-9 test bed core exactly (events, state hash). */
  readonly sig: FightSigRules | null;
  /** S3 phases: the phase block (tempo.phase), or null = no phases (the S1+S2 test bed exactly as before; events, state hash). */
  readonly phaseRules: FightPhaseRules | null;
  /** S4 jumps: the jump block (tempo.jump), or null = no jumps (the rules-9 test bed exactly as before; events, state hash). */
  readonly jump: FightJumpRules | null;
  /** duel-rules-10: the ko block (tempo.ko), or null = the duel-rules-9 core exactly (events, state hash). */
  readonly ko: FightKoRules | null;
  /** duel-rules-10 (hashed in 'fight-ko-1'): what knocked a Holobot out (KoBy). */
  koBy: number = KoBy.None;
  /** S3 (hashed in 'fight-phase-1' when the phase block is on): the current phase (PHASE_FIELD / PHASE_DUEL), the shared phase meter,
   * and the tick of the last landed hit or phase start (the FIELD anti-stall clock). */
  phase: number = PHASE_FIELD; phaseMeter = 0; phaseHitTick = 0;
  /** S3: launches / Specials already counted at meterSpecial in this phase (hashed with the phase state). */
  phaseSpecials = 0;
  /** duel-rules-5 witness counters (not hashed; pure functions of the hashed stream): per side. */
  readonly speedEvades = [0, 0]; readonly stuffed = [0, 0]; readonly tempoTicksSaved = [0, 0]; readonly syncMilliGained = [0, 0];
  tick = -1;
  exchangeActive = false;
  exchangeStartTick = -1;
  lastTelegraphTick = -1;
  lastContactTick = -1;
  exchangePresses = 0;
  railFired = false;
  pairState: FightState = State.OutOfRange;
  distanceMm = 0;
  rangeRMm = 0;
  /** -1 running, 0/1 winner side, 2 draw. */
  winner = -1;
  ended = false;
  endReason = 'running';
  private readonly rulesHashB: Uint8Array;
  private readonly seed: Uint8Array;
  private readonly history: FightFighterView[][] = [new Array(HISTORY_TICKS), new Array(HISTORY_TICKS)];
  private historyCount = 0;
  private telegraphStarts: { side: number; inReach: boolean }[] = [];
  /** Emit events? (the witness and hashes do not depend on it; replay skips the strings for speed only when asked). */
  recordEvents = true;

  constructor(rules: FightRules, seedHex: string, chase: FightChaseRules | null = null, attrs: FightAttrRules | null = null, tempo: FightTempoRules | null = null) {
    if (attrs && !chase) throw new RangeError('invalid_attrs_without_chase');
    if (tempo && !attrs) throw new RangeError('invalid_tempo_without_attrs');
    if (tempo) {
      validateTempoRules(tempo); if (tempo.guard) validateGuardRules(tempo.guard);
      if (tempo.stamina) { if (!tempo.guard) throw new RangeError('invalid_stamina_without_guard'); validateStaminaRules(tempo.stamina); }
      if (tempo.pace) { if (!tempo.stamina) throw new RangeError('invalid_pace_without_stamina'); validatePaceRules(tempo.pace); }
      if (tempo.sig) { if (!tempo.pace) throw new RangeError('invalid_sig_without_pace'); validateSigRules(tempo.sig, rules.fighters.length); }
      if (tempo.phase) { if (!tempo.pace) throw new RangeError('invalid_phase_without_pace'); validatePhaseRules(tempo.phase); }
      if (tempo.jump) { if (!tempo.pace) throw new RangeError('invalid_jump_without_pace'); validateJumpRules(tempo.jump); }
      if (tempo.ko) { if (!tempo.pace) throw new RangeError('invalid_ko_without_pace'); validateKoRules(tempo.ko, rules.fighters.length); }
      this.tempo = { ...tempo, ...(tempo.guard ? { guard: { ...tempo.guard } } : {}), ...(tempo.stamina ? { stamina: { ...tempo.stamina } } : {}), ...(tempo.pace ? { pace: { ...tempo.pace } } : {}),
        ...(tempo.sig ? { sig: { moves: tempo.sig.moves.map(m => (m ? { ...m } : null)) } } : {}), ...(tempo.phase ? { phase: { ...tempo.phase } } : {}), ...(tempo.jump ? { jump: { ...tempo.jump } } : {}),
        ...(tempo.ko ? { ko: cloneKoRules(tempo.ko) } : {}) };
    } else this.tempo = null;
    this.pace = this.tempo?.pace ?? null;
    this.sig = this.tempo?.sig ?? null;
    this.phaseRules = this.tempo?.phase ?? null;
    this.jump = this.tempo?.jump ?? null;
    this.ko = this.tempo?.ko ?? null;
    if (attrs) { validateAttrRules(attrs); this.attrs = { ...attrs }; } else this.attrs = null;
    validateRules(rules);
    if (chase) { validateChaseRules(chase); this.chase = { ...chase }; this.chaseState = [new FightChaseSide(), new FightChaseSide()]; }
    else { this.chase = null; this.chaseState = null; }
    this.rules = cloneRules(rules);
    // duel-rules-5: the state carries the issued rules-5 hash (fighters' speed / special + chase + attrs); else today's bytes
    this.rulesHashB = this.tempo ? sha256(rulesCanonicalBytes6(this.rules, this.chase, this.attrs, this.tempo))
      : this.attrs ? sha256(rulesCanonicalBytes5(this.rules, this.chase, this.attrs)) : rulesHashBytes(this.rules);
    this.seed = seedBytes(seedHex);
    if (this.attrs) this.evadeWordV = evadeWord(this.seed);
    const meanLightsMilli = this.rules.hpScaleLights > 0 ? meanLightsToKoMilli(this.rules) : 0;
    for (let s = 0; s < 2; s++) {
      const idx = rosterOf(this.rules, s);
      for (let i = 0; i < idx.length; i++) {
        const d = this.rules.fighters[idx[i]];
        const f = new FightFighter(d, i);
        if (this.sig) f.sig = this.sig.moves[idx[i]];
        let maxHp = d.maxHp, hp = d.hp;
        if (meanLightsMilli > 0) {
          maxHp = Math.max(1, Math.min(1000000000, div(d.maxHp * this.rules.hpScaleLights * 1000, meanLightsMilli)));
          hp = d.hp === d.maxHp ? maxHp : d.hp === 0 ? 0 : Math.max(1, div(d.hp * maxHp, d.maxHp));
        }
        if (this.ko) {
          // duel-rules-10: the row's health, scaled once: the most and what is left by the same factor, so a hurt fighter keeps its share
          f.row = this.ko.rows[idx[i]];
          if (f.row.hpPm !== 1000) { maxHp = Math.max(1, mulDiv(maxHp, f.row.hpPm, 1000)); hp = hp === 0 ? 0 : Math.max(1, mulDiv(hp, f.row.hpPm, 1000)); }
        }
        f.maxHp = maxHp;
        f.x = d.startXMm; f.z = d.startZMm; f.hp = hp; f.sta = d.startStaminaPm; f.sync = Math.min(d.startSync, this.rules.maxSync);
        if (f.hp === 0) { f.ko = true; f.action = Action.Ko; }
        this.roster[s].push(f);
      }
      const first = this.roster[s].findIndex(m => !m.ko);
      if (first < 0) throw new RangeError('invalid_roster');
      this.active[s] = first; this.F[s] = this.roster[s][first];
      this.rng[s] = new FightRng(rngSeedWord(this.seed, s));
    }
    this.targetPick[0] = this.active[1]; this.targetPick[1] = this.active[0];
    this.rangeRMm = Math.max(this.F[0].def.primaryReachMm, this.F[1].def.primaryReachMm);
    this.updatePair(-1, false);
    this.pushHistory();
  }

  // ================================================================ observation

  snapshot(side: number, lag: number): FightFighterView {
    if (lag < 0) lag = 0;
    if (lag > HISTORY_TICKS - 1) lag = HISTORY_TICKS - 1;
    if (lag > this.historyCount - 1) lag = this.historyCount - 1;
    const idx = (((this.historyCount - 1 - lag) % HISTORY_TICKS) + HISTORY_TICKS) % HISTORY_TICKS;
    return this.history[side][idx];
  }
  activeDef(side: number): FightFighterDef { return this.F[side].def; }
  memberView(side: number, index: number): FightFighterView { return this.makeView(this.roster[side][index]); }

  private pushHistory(): void {
    const idx = this.historyCount % HISTORY_TICKS;
    for (let s = 0; s < 2; s++) this.history[s][idx] = this.makeView(this.F[s]);
    this.historyCount++;
  }
  private makeView(f: FightFighter): FightFighterView {
    const tel = f.action === Action.Telegraph;
    return {
      tick: this.tick, xMm: f.x, zMm: f.z, hp: f.hp, maxHp: f.maxHp, staminaPm: f.sta, sync: f.sync, state: f.state, action: f.action,
      guard: f.guard, move: f.action === Action.Telegraph || f.action === Action.Recovery ? f.atkMove : Move.None,
      telegraphStartTick: tel ? f.atkStart : -1, contactTick: tel ? f.atkContact : -1, actionUntilTick: f.actionUntil,
      counterWindowUntil: f.counterWindowUntil, chainCount: f.chainCount, gassed: f.sta < this.rules.breakLinePm, loco: f.loco,
      rosterIndex: f.rosterIndex, shieldUntil: f.shieldUntil, punishableUntil: f.punishableUntil, breakUntil: f.inBreak ? f.breakUntil : -1,
      ...(this.pace ? { paceStart: f.paceStart, invulnUntil: f.paceInvulnUntil, juggles: f.paceJuggle } : {}),
      ...(this.sig ? { sig: f.sigActive } : {}),
      ...(this.jump ? { jumpStage: f.jumpStage, heightMm: f.jumpH, airDashUsed: f.jumpAirDash } : {}),
      ...(this.ko ? { rockedUntil: f.rockedUntil, rockStart: f.rockStart, shock: f.shock, chin: this.koChin(f, this.ko), staMax: f.staMax, winded: f.winded } : {}),
    };
  }

  // ================================================================ tick

  step(in0: FightInput, in1: FightInput): void {
    if (this.ended) throw new RangeError('fight_ended');
    const t = ++this.tick;
    const R = this.rules;
    const railAtStart = this.exchangeActive && t - this.exchangeStartTick >= R.railTicks;
    const pairAtStart = this.pairState;
    this.telegraphStarts = [];
    for (let s = 0; s < 2; s++) { this.F[s].staStart = this.F[s].sta; this.F[s].hardHitThisTick = false; }

    // 0. timers + the pending forced Backstep (D2)
    for (let s = 0; s < 2; s++) {
      const f = this.F[s]; if (f.ko) continue;
      if (this.ko) this.koTimers(s, f, t, this.ko);   // duel-rules-10: ROCKED runs out, shock drains
      if (this.pace) this.paceTimers(s, f, t, this.pace);   // duel-rules-9 test bed: homing / launch / knockdown / get-up timers
      if (this.jump) this.jumpTimers(s, f, t, this.jump);   // S4: the squat ends (take-off), the landing ends (free)
      if ((f.action === Action.Recovery || f.action === Action.Step || f.action === Action.Stun || f.action === Action.Shove || f.action === Action.FeintRecovery
        || f.action === Action.Escape) && t >= f.actionUntil) {
        if (f.action === Action.Recovery) f.atkMove = Move.None;
        if (f.action === Action.Step || f.action === Action.Escape) { f.stepKind = Loco.Still; f.stepForced = false; }
        f.action = Action.Idle;
      }
      if (f.guard === Guard.Raising && t - f.guardRaiseStart >= R.guardRaiseTicks) f.guard = Guard.Up;
      if (f.guard === Guard.Lowering && t >= f.guardLowerUntil) f.guard = Guard.Down;
      if (f.bufExpiry >= 0 && f.bufExpiry < t) clearBuffer(f);
      if (f.backstepPending && f.action === Action.Idle) {
        f.backstepPending = false;
        if (f.guard === Guard.Down && !f.guardInput) this.startStep(s, 0, 0, true, railAtStart);
      }
      // duel-rules-7: an exhausted guard unlocks once stamina is back to reraiseMinPm
      if (f.guardLocked && this.tempo?.guard && f.sta >= this.tempo.guard.reraiseMinPm) f.guardLocked = false;
    }

    // 1. inputs
    this.applyInput(0, in0, railAtStart, pairAtStart);
    this.applyInput(1, in1, railAtStart, pairAtStart);
    // 1b. duel-rules-9 test bed: a homing dash inside the charge reach becomes the Charge (contact next tick)
    if (this.pace) for (let s = 0; s < 2; s++) this.homingContact(s, t);

    // 2. telegraph starts -> exchange clock
    for (const { side, inReach } of this.telegraphStarts) {
      if (!inReach) continue;
      if (this.exchangeActive) { this.lastTelegraphTick = t; this.exchangePresses++; }
      else {
        this.exchangeActive = true; this.exchangeStartTick = t; this.lastTelegraphTick = t; this.lastContactTick = -1; this.exchangePresses = 1; this.railFired = false;
        this.emit(side, EventKind.ExchangeStart, Move.None, 0);
      }
    }

    // 3. movement
    this.move(t);
    // 4 + 5. contacts
    this.contacts(t);
    // 6a. duel-rules-7: a raised guard drains stamina (no regen while it is up); at 0 it drops and locks
    if (this.tempo?.guard && this.tempo.guard.holdDrainPm > 0) for (let s = 0; s < 2; s++) this.guardDrain(s, t, this.tempo.guard.holdDrainPm);
    // 6. regen
    for (let s = 0; s < 2; s++) this.regen(s, t);
    // 6b. duel-rules-8: winded ends once stamina is back to windExitPm
    if (this.tempo?.stamina) for (let s = 0; s < 2; s++) { const f = this.F[s]; if (f.winded && f.sta >= this.tempo.stamina.windExitPm) f.winded = false; }
    // 6c. duel-rules-10: how long the guard has been fully down (a PARRY needs a fresh press)
    if (this.ko) for (let s = 0; s < 2; s++) { const f = this.F[s]; if (f.guard !== Guard.Down) f.guardDownSince = -1; else if (f.guardDownSince < 0) f.guardDownSince = t; }
    // 7. forced breaks
    for (let s = 0; s < 2; s++) {
      const f = this.F[s]; if (f.ko) continue;
      const crossed = this.exchangeActive && f.staStart >= R.breakLinePm && f.sta < R.breakLinePm;
      if (crossed || f.hardHitThisTick) this.enterBreak(s, true);
      if (this.chaseState && this.chaseState[s].caughtThisTick) { f.backstepPending = false; this.chaseState[s].caughtThisTick = false; }   // #72.65 (3)
    }
    // 7b. a KO forces the bench swap to the next standing member (wrapping), regardless of the lockout
    for (let s = 0; s < 2; s++) {
      if (!this.F[s].ko) continue;
      this.emit(s, EventKind.Ko, Move.None, this.active[s]);
      const next = this.nextStanding(s);
      if (next >= 0) this.switchTo(s, next, true);
    }
    // 7c. S3 phases: a full meter (or the FIELD anti-stall) shifts the phase at the end of the tick
    if (this.phaseRules) this.phaseTick(t, this.phaseRules);
    // 8. pair state, break exits, witness
    this.updatePair(t, true);
    if (this.chase) this.chaseTags(t);
    // 9. KO / timeout
    const ko0 = this.F[0].ko, ko1 = this.F[1].ko;
    if (ko0 || ko1) { this.ended = true; this.endReason = 'ko'; this.winner = ko0 && ko1 ? 2 : ko0 ? 1 : 0; }
    else if (t >= R.maxTicks - 1) {
      this.ended = true; this.endReason = 'timeout';
      const a = this.sideHpPm(0), b = this.sideHpPm(1);
      this.winner = a === b ? 2 : a > b ? 0 : 1;
      this.emit(0, EventKind.Timeout, Move.None, this.winner);
    }
    this.pushHistory();
  }

  // ================================================================ bench swap + lock-on

  private sideHpPm(s: number): number { let sum = 0; for (const m of this.roster[s]) sum += div(m.hp * 1000, m.maxHp); return sum; }

  private nextStanding(s: number): number {
    const n = this.roster[s].length;
    for (let k = 1; k <= n; k++) { const i = (this.active[s] + k) % n; if (!this.roster[s][i].ko && this.roster[s][i].hp > 0) return i; }
    return -1;
  }

  private switchRefusal(s: number, to: number): number {
    if (to < 0 || to >= this.roster[s].length) return Deny.NoSuchSlot;
    if (to === this.active[s]) return Deny.SameSlot;
    if (this.roster[s][to].ko || this.roster[s][to].hp === 0) return Deny.KnockedOut;
    if (this.ko && this.tick < this.F[s].rockedUntil) return Deny.RockedSwap;   // duel-rules-10: a swap is no way out of ROCKED
    if (this.ko && this.F[s].action === Action.Recovery && this.tick < this.F[s].punishableUntil) return Deny.OpenSwap;   // nor while one's own recovery is open
    if (this.tick < this.swapLockedUntil[s]) return Deny.Lockout;
    return 0;
  }

  private switchTo(s: number, to: number, forced: boolean): void {
    const outgoing = this.F[s], incoming = this.roster[s][to];
    if (this.chase) this.endTag(s, ChaseEnd.Benched);
    incoming.x = outgoing.x; incoming.z = outgoing.z;
    bench(outgoing); bench(incoming);
    incoming.shieldUntil = this.tick + this.rules.swapShieldTicks; incoming.state = this.pairState;
    this.active[s] = to; this.F[s] = incoming; this.swapLockedUntil[s] = this.tick + this.rules.swapLockoutTicks;
    if (forced) this.forcedSwaps[s]++; else this.switches[s]++;
    this.targetPick[1 - s] = to;
    this.rangeRMm = Math.max(this.F[0].def.primaryReachMm, this.F[1].def.primaryReachMm);
    this.emit(s, forced ? EventKind.ForcedSwap : EventKind.Swap, Move.None, to);
    this.witness.swapped(s, forced);
  }

  // ================================================================ 1. inputs

  private free(f: FightFighter): boolean { return f.action === Action.Idle && f.guard === Guard.Down && !f.ko; }

  private applyInput(s: number, inp: FightInput, rail: boolean, pairAtStart: FightState): void {
    checkInput(inp);
    // duel-rules-9 test bed: Dash (9) / Jump (10) exist only with the pace block; every earlier core refuses them as it always did
    if (!this.pace && inp.press > Press.DoubleTap) throw new RangeError('fight_input_press');
    const f = this.F[s], R = this.rules, t = this.tick;
    if (f.ko) return;
    if (inp.target !== NO_PICK) {
      const to = inp.target;
      if (to >= this.roster[1 - s].length) this.deny(s, Deny.NoSuchSlot);
      else if (to !== this.active[1 - s]) this.deny(s, Deny.TargetNotFielded);
      else { this.targetPick[s] = to; this.emit(s, EventKind.TargetLock, Move.None, to); }
    }
    if (inp.deploy !== NO_PICK) {
      const refusal = this.switchRefusal(s, inp.deploy);
      if (refusal !== 0) this.deny(s, refusal);
      else {
        this.switchTo(s, inp.deploy, false);
        const g = this.F[s]; g.guardInput = inp.guard; g.moveX = clamp127(inp.moveX); g.moveZ = clamp127(inp.moveZ);
        return;
      }
    }
    const edgeDown = inp.guard && !f.guardInput, edgeUp = !inp.guard && f.guardInput;
    f.guardInput = inp.guard;
    f.moveX = clamp127(inp.moveX); f.moveZ = clamp127(inp.moveZ);
    let press: FightPress = inp.press;
    // duel-rules-10: a rocked fighter cannot strike, shove, feint, jump or homing-dash; the press is refused out loud
    if (this.ko && t < f.rockedUntil && (press === Press.Light || press === Press.Heavy || press === Press.Special || press === Press.Shove || press === Press.Feint || press === Press.Jump
      || (press === Press.Dash && inp.stepX === 0 && inp.stepZ === 0))) { this.deny(s, Deny.Rocked); press = Press.None; }
    // S4 jumps: in the air, DASH is the air dash and HEAVY the dive strike (before the CLOSE shove rule); a jump is refused while winded
    let airDone = false;
    if (this.jump && f.action === Action.Jump && (f.jumpStage === JumpStage.Air || f.jumpStage === JumpStage.AirDash) && !inp.guard) {
      if (press === Press.Dash) { airDone = true; press = Press.None; if (f.jumpStage === JumpStage.Air && !f.jumpAirDash) this.startAirDash(s, inp.stepX, inp.stepZ, rail); else this.deny(s, Deny.Busy); }
      else if (press === Press.Heavy) { airDone = true; press = Press.None; if (f.jumpH >= this.jump.diveMinHeightMm) this.startDive(s, rail); else this.deny(s, Deny.Busy); }
    }
    // r3 (#72.26 P5): the heavy press inside CLOSE is the shove (the pair state at the start of the tick decides)
    // (duel-rules-10: not at a ROCKED rival, where it would turn the finish into a push)
    if (press === Press.Heavy && R.shoveOnHeavyInClose !== 0 && pairAtStart === State.CloseRange && !(this.ko && t < this.F[1 - s].rockedUntil)) press = Press.Shove;
    // r3 quick escape: after the no-guard window a guard press ends the escape early
    const turnPress = this.chase !== null && (press === Press.Light || press === Press.Heavy || press === Press.Special || press === Press.Step || press === Press.Shove);
    if (f.action === Action.Escape && (edgeDown || turnPress) && t - f.escStart >= R.escapeNoGuardTicks) {
      f.action = Action.Idle; f.actionUntil = t; f.stepKind = Loco.Still; f.stepElapsed = 0; f.stepTicks = 0; f.stepTotal = 0; f.stepDirX = 0; f.stepDirZ = 0;
    }

    if (f.action === Action.Telegraph && f.atkMove !== Move.Charge && !f.jumpDive && (edgeDown || press === Press.Feint)) {
      if (t - f.atkStart <= R.feintWindowTicks) { this.feint(s, rail); if (edgeDown) this.guardEdge(f, t); this.raiseGuardIfHeld(f, t); return; }
      if (press === Press.Feint) { this.deny(s, Deny.FeintWindow); press = Press.None; }
    } else if (press === Press.Feint) { this.deny(s, Deny.FeintWindow); press = Press.None; }

    if (edgeDown) { this.guardEdge(f, t); clearBuffer(f); press = Press.None; }
    if (edgeUp && (f.guard === Guard.Raising || f.guard === Guard.Up)) {
      f.guard = Guard.Lowering; f.guardLowerUntil = t + R.guardLowerTicks; this.emit(s, EventKind.GuardLower, Move.None, 0);
    }

    let executed = false;
    if (press === Press.Disengage) {
      if (!this.chase) { if (!f.inBreak) this.enterBreak(s, false); executed = true; }
      else if (!f.inBreak) {
        // #72.65 (2): a retreat costs stamina and has a cooldown
        const cs = this.chaseState![s];
        if (t < cs.retreatReadyAt || this.chainBlocked(f)) this.deny(s, Deny.RetreatCooldown);
        else { this.spend(f, this.rail(this.chase.retreatCostPm, rail)); this.enterBreak(s, false); this.startTag(s, t); executed = true; }
      } else executed = true;
    } else if (press === Press.Dash || press === Press.Jump) {
      // duel-rules-9 test bed only (refused above otherwise). Jump: a rule only with the jump block (else accepted, ignored).
      if (press === Press.Jump && this.jump) {
        if (inp.guard) this.deny(s, Deny.Guarding);
        else if (f.winded) this.deny(s, Deny.Winded);
        else if (this.dashCancellable(f, t, true)) { this.endPaceAction(s, f, t, press); executed = this.startJump(s, inp.stepX, inp.stepZ, rail); }
        else if (this.free(f)) executed = this.startJump(s, inp.stepX, inp.stepZ, rail);
        else if (f.action === Action.Telegraph || f.action === Action.Recovery || f.action === Action.Step || f.action === Action.Stun
          || f.action === Action.Shove || f.action === Action.FeintRecovery || f.action === Action.GetUp || f.guard === Guard.Lowering
          || (f.action === Action.Jump && f.jumpStage === JumpStage.Land)) {
          f.bufPress = press; f.bufStepX = inp.stepX; f.bufStepZ = inp.stepZ; f.bufTier = 0; f.bufExpiry = t + R.bufferTicks;
          this.emit(s, EventKind.Buffered, Move.None, 0);
        }
      } else if (press === Press.Dash) {
        if (inp.guard) this.deny(s, Deny.Guarding);
        else if (this.dashCancellable(f, t)) { this.endPaceAction(s, f, t, press); executed = this.startDash(s, inp.stepX, inp.stepZ, rail); }
        else if (this.free(f)) executed = this.startDash(s, inp.stepX, inp.stepZ, rail);
        else if (f.action === Action.Telegraph || f.action === Action.Recovery || f.action === Action.Step || f.action === Action.Stun
          || f.action === Action.Shove || f.action === Action.FeintRecovery || f.action === Action.GetUp || f.guard === Guard.Lowering
          || (f.action === Action.Jump && f.jumpStage === JumpStage.Land)) {
          f.bufPress = press; f.bufStepX = inp.stepX; f.bufStepZ = inp.stepZ; f.bufTier = 0; f.bufExpiry = t + R.bufferTicks;
          this.emit(s, EventKind.Buffered, Move.None, 0);
        }
      }
    } else if (press === Press.Shove) {
      if (this.pace && !inp.guard && this.dashCancellable(f, t, true)) this.endPaceAction(s, f, t, press);   // rules-9: a dash cancels into it
      if (pairAtStart !== State.CloseRange) this.deny(s, Deny.NotClose);
      else if (!this.free(f) || inp.guard) this.deny(s, Deny.Busy);
      else { this.shove(s, rail); executed = true; }
    } else if (press === Press.DoubleTap && !this.away(s, inp.stepX, inp.stepZ)) {
      // a double-tap that is not away from the rival has no rule (accepted, ignored)
    } else if (press === Press.DoubleTap && f.action === Action.Idle) {
      executed = this.execute(s, press, inp.stepX, inp.stepZ, 0, rail);
    } else if (press === Press.Light && !inp.guard && this.chargeReady(s, t)) {
      executed = this.startStrike(s, Move.Charge, 0, rail);
    } else if (press === Press.Light || press === Press.Heavy || press === Press.Special || press === Press.Step || press === Press.DoubleTap) {
      if (inp.guard && press !== Press.DoubleTap) this.deny(s, Deny.Guarding);
      else if (press === Press.Step && this.tempo && this.tempo.cancelStep !== 0 && f.guard === Guard.Down && this.cancellable(f, t)) {
        // duel-rules-6: a Step press ends the fighter's own cancellable recovery and steps at once
        this.cancelRecovery(f, t); executed = this.execute(s, press, inp.stepX, inp.stepZ, inp.specialTier, rail);
      } else if (this.pace && (press === Press.Light || press === Press.Heavy) && this.dashCancellable(f, t, true)) {
        // duel-rules-9 test bed: from dash tick dashCancelTick a LIGHT / HEAVY cancels the ground dash
        this.endPaceAction(s, f, t, press); executed = this.execute(s, press, inp.stepX, inp.stepZ, inp.specialTier, rail);
      } else if (this.free(f)) executed = this.execute(s, press, inp.stepX, inp.stepZ, inp.specialTier, rail);
      else if ((press === Press.Step || press === Press.DoubleTap) && f.action === Action.Step && f.stepForced) { executed = this.execute(s, press, inp.stepX, inp.stepZ, 0, rail); }
      else if (f.action === Action.Telegraph || f.action === Action.Recovery || f.action === Action.Step || f.action === Action.Stun
        || f.action === Action.Shove || f.action === Action.FeintRecovery || f.action === Action.Escape || f.guard === Guard.Lowering
        || (this.pace !== null && f.action === Action.GetUp) || (this.jump !== null && f.action === Action.Jump)) {
        f.bufPress = press; f.bufStepX = inp.stepX; f.bufStepZ = inp.stepZ; f.bufTier = inp.specialTier; f.bufExpiry = t + R.bufferTicks;
        this.emit(s, EventKind.Buffered, moveOf(press), 0);
      }
    }

    this.raiseGuardIfHeld(f, t);

    // duel-rules-9 test bed: a LIGHT / HEAVY / DASH waiting in the buffer comes out on the first tick it may cancel the dash (or, a DASH,
    // a recovery after a hit)
    const paceCancel = this.pace !== null && !executed && !airDone && press === Press.None && f.bufExpiry >= t && !inp.guard && !this.free(f)
      && (f.bufPress === Press.Dash ? this.dashCancellable(f, t) : (f.bufPress === Press.Light || f.bufPress === Press.Heavy || (this.jump !== null && f.bufPress === Press.Jump)) && this.dashCancellable(f, t, true));
    if (paceCancel) {
      const p = f.bufPress, sx = f.bufStepX, sz = f.bufStepZ, tier = f.bufTier;
      this.endPaceAction(s, f, t, p); clearBuffer(f);
      executed = this.execute(s, p, sx, sz, tier, rail);
    }
    if (!executed && !airDone && press === Press.None && f.bufExpiry >= t && this.free(f) && !inp.guard) {
      const p = f.bufPress, sx = f.bufStepX, sz = f.bufStepZ, tier = f.bufTier;
      clearBuffer(f);
      this.execute(s, p, sx, sz, tier, rail);
    }
  }

  /** The guard press edge. duel-rules-10: it may PARRY only after the guard was fully down for parryFreshTicks and the last press was as long
   * ago (only a press that raises the guard counts). */
  private guardEdge(f: FightFighter, t: number): void {
    if (this.ko) {
      const rest = this.ko.parryFreshTicks;
      f.parryFresh = f.guardDownSince >= 0 && t - f.guardDownSince >= rest && (f.guardEdgeTick < 0 || t - f.guardEdgeTick >= rest);
    }
    f.guardEdgeTick = t;
  }

  private raiseGuardIfHeld(f: FightFighter, t: number): void {
    if (!f.guardInput) return;
    if (f.guardLocked) return;   // duel-rules-7: an exhausted guard stays down (no raise, no recovery cancel) until it unlocks
    if (this.pace && this.dashCancellable(f, t, true)) this.endPaceAction(this.F.indexOf(f), f, t, Press.None);   // rules-9: GUARD cancels a dash
    if (f.action === Action.Step && f.stepForced) { f.action = Action.Idle; f.stepKind = Loco.Still; f.stepForced = false; }
    // duel-rules-6: a held guard ends the fighter's own cancellable recovery
    if (this.tempo && this.tempo.cancelGuard !== 0 && this.cancellable(f, t)) this.cancelRecovery(f, t);
    if ((f.guard === Guard.Down || f.guard === Guard.Lowering) && (f.action === Action.Idle || f.action === Action.FeintRecovery)) {
      f.guard = Guard.Raising; f.guardRaiseStart = t; clearBuffer(f);
      this.emit(this.F.indexOf(f), EventKind.GuardRaise, Move.None, 0);
    }
  }

  /** duel-rules-6: the fighter is in its own Recovery and (cancelPunishable 0) that recovery is not punishable. */
  private cancellable(f: FightFighter, t: number): boolean {
    return f.action === Action.Recovery && !f.ko && (this.tempo!.cancelPunishable !== 0 || t >= f.punishableUntil);
  }
  private cancelRecovery(f: FightFighter, t: number): void {
    f.action = Action.Idle; f.actionUntil = t; f.atkMove = Move.None; f.lastReadyTick = t; clearBuffer(f);
  }

  private execute(s: number, p: FightPress, sx: number, sz: number, tier: number, rail: boolean): boolean {
    if (p === Press.Step) { this.startStep(s, sx, sz, false, rail); return true; }
    if (p === Press.Dash) return this.pace ? this.startDash(s, sx, sz, rail) : false;   // duel-rules-9 test bed only
    if (p === Press.Jump) return this.jump && !this.F[s].winded ? this.startJump(s, sx, sz, rail) : false;   // S4 jump block only
    if (p === Press.DoubleTap) return this.startEscape(s, sx, sz, rail);
    return this.startStrike(s, moveOf(p), tier, rail);
  }

  private rail(cost: number, rail: boolean): number { return rail ? mulDiv(cost, this.rules.railMultPm, 1000) : cost; }

  /** `miss`: the surcharge of a strike that was blocked, missed or evaded (duel-rules-10: it shrinks the tank faster). */
  private spend(f: FightFighter, amount: number, miss = false): void {
    if (amount <= 0) return;
    if (this.ko) {
      f.staMaxAcc += mulDiv(amount * (miss ? this.ko.missTankPm : this.ko.tankPm), f.row.tankLossPm, 1000);
      f.staMax = Math.max(this.ko.tankFloorPm, f.staMax - div(f.staMaxAcc, 1000)); f.staMaxAcc %= 1000;
    }
    f.sta = Math.max(0, f.sta - amount); f.regenBlockedUntil = this.tick + this.rules.regenDelayTicks; f.regenAcc = 0;
    if (f.sta === 0 && this.tempo?.stamina) f.winded = true;   // duel-rules-8: any spend (strike, step, block drain, chase drain) to 0
  }

  private startStrike(s: number, move: FightMove, tier: number, rail: boolean): boolean {
    const f = this.F[s], o = this.F[1 - s], R = this.rules, t = this.tick;
    let syncNeed = 0;
    let dashTopUp = 0;
    if (move === Move.Charge) {
      const stepPaid = f.stepKind === Loco.ForwardJump ? R.costBurstPm : R.costStepPm;
      dashTopUp = Math.max(0, this.rail(R.costChargeDashPm, rail) - this.rail(stepPaid, rail));
      f.stepKind = Loco.Still; f.stepDirX = 0; f.stepDirZ = 0; f.stepTotal = 0; f.stepTicks = 0; f.stepElapsed = 0; f.stepForced = false;
      clearBuffer(f);
    }
    if (move === Move.Special) {
      tier = tier === 2 ? 2 : 1;
      syncNeed = tier === 2 ? R.specialFullSync : R.specialHalfSync;
      if (f.sync < syncNeed) { this.deny(s, Deny.Sync); return false; }
    }
    // Signature Specials: with a sig move, SPECIAL I (tier 1) is that move (its wind-up, cost, reach, step-in, damage, recovery, trait)
    const sg = this.sig && move === Move.Special && tier === 1 ? f.sig : null;
    const inChain = f.chainCount >= 1 && f.chainCount < R.chainMax && t <= f.lastReadyTick + R.chainGapTicks;
    const shortTel = move === Move.Light && inChain;
    f.chainCount = inChain ? f.chainCount + 1 : 1;
    let tel = move === Move.Charge ? R.chargeTelegraphTicks : shortTel ? R.chainTelegraphTicks + R.chainDecayTicks * (f.chainCount - 2) : sg ? sg.telegraphTicks : R.telegraphTicks;
    // duel-rules-6: the light has its own wind-up and a chained light is never slower than it
    if (this.tempo && move === Move.Light) tel = shortTel ? Math.min(tel, this.tempo.lightTelegraphTicks) : this.tempo.lightTelegraphTicks;
    if (this.attrs && move !== Move.Charge && !shortTel) { const cut = Math.min(tel - 1, tempoTicks(this.attrs, this.speedEdge(s))); tel -= cut; this.tempoTicksSaved[s] += cut; }
    if (this.attrs && move === Move.Special && tier === 2) tel = Math.max(1, tel - this.attrs.finisherTempoCutTicks);
    tel += f.sta === 0 ? R.emptyTelegraphTicks : f.sta < R.breakLinePm ? R.gassedTelegraphTicks : 0;
    if (f.jumpDive && this.jump) tel = this.jump.diveTicks;   // S4: the dive comes down over exactly diveTicks
    if (this.ko && f.jumpDive && t < o.rockedUntil) tel = Math.max(tel, R.telegraphTicks);   // duel-rules-10: at a ROCKED rival it is the finish, so it can be seen like a HEAVY
    let baseCost = move === Move.Light || move === Move.Charge ? R.costLightPm : move === Move.Heavy ? R.costHeavyPm : sg ? sg.costPm : R.costSpecialPm;
    if (shortTel) for (let k = 1; k < f.chainCount; k++) baseCost = mulDiv(baseCost, R.chainCostPm, 1000);
    const cost = this.rail(baseCost, rail);
    this.spend(f, cost + dashTopUp);
    f.sync -= syncNeed;
    const [ux, uz] = unit(o.x - f.x, o.z - f.z, s);
    f.paceHoming = false;   // duel-rules-9 test bed: only homingContact sets it (never read without the pace block)
    if (this.sig) { f.sigActive = sg !== null; f.sigArmorLeft = sg && sg.trait === SigTrait.Armor ? sg.traitValue : 0; }
    f.retreatChain = 0; f.action = Action.Telegraph; f.atkMove = move; f.atkStart = t; f.atkContact = t + tel; f.atkFacingX = ux; f.atkFacingZ = uz;
    f.atkCost = cost; f.atkTier = move === Move.Special ? tier : 0; f.atkCounter = t < f.counterWindowUntil; f.actionUntil = f.atkContact;
    const d = dist(o.x - f.x, o.z - f.z);
    this.telegraphStarts.push({ side: s, inReach: d <= this.reach(s, move) + this.lunge(f, move) });
    this.emit(s, EventKind.Telegraph, move, f.atkContact);
    if (sg) this.emit(s, EventKind.Signature, move, SigEvent.Start);
    this.witness.count(s, EventKind.Telegraph);
    if (move === Move.Charge) this.witness.charged(s);
    return true;
  }

  private feint(s: number, rail: boolean): void {
    const f = this.F[s], o = this.F[1 - s], R = this.rules, t = this.tick;
    const refund = f.atkCost, feintCost = this.rail(R.costFeintPm, rail);
    f.sta = Math.min(1000, f.sta + refund); this.spend(f, feintCost);
    if (f.atkMove === Move.Special) f.sync = Math.min(R.maxSync, f.sync + (f.atkTier === 2 ? R.specialFullSync : R.specialHalfSync));
    if (this.sig) { f.sigActive = false; f.sigArmorLeft = 0; }
    const move = f.atkMove, start = f.atkStart;
    f.action = Action.FeintRecovery; f.actionUntil = t + R.feintRecoveryTicks; f.atkMove = Move.None; f.atkStart = -1; f.atkContact = -1;
    f.chainCount = 0;
    this.emit(s, EventKind.Feint, move, 0); this.witness.count(s, EventKind.Feint);
    const bait = o.guardEdgeTick >= start && (o.guard === Guard.Raising || o.guard === Guard.Up) ? 1
      : o.action === Action.Telegraph && o.atkStart >= start ? 2 : 0;
    if (bait !== 0) { this.emit(s, EventKind.FeintBait, move, bait); this.witness.count(s, EventKind.FeintBait); }
  }

  private startStep(s: number, sx: number, sz: number, forced: boolean, rail: boolean): void {
    const f = this.F[s], o = this.F[1 - s], R = this.rules, d = f.def;
    if (!forced) this.dodgeStart(f);
    const [ux, uz] = unit(o.x - f.x, o.z - f.z, s);
    let kind: FightLoco, dx: number, dz: number, total: number, ticks: number, cost: number;
    const fwd = sx * ux + sz * uz, cross = ux * sz - uz * sx, lat = cross < 0 ? -cross : cross;
    if ((sx === 0 && sz === 0) || -fwd > lat) { kind = Loco.Backstep; dx = -ux; dz = -uz; total = d.backstepMm; ticks = d.backstepTicks; cost = R.costStepPm; }
    else if (fwd > lat) { kind = Loco.ForwardJump; dx = ux; dz = uz; total = d.forwardJumpMm; ticks = d.forwardJumpTicks; cost = R.costBurstPm; }
    else if (cross > 0) { kind = Loco.SidestepL; dx = -uz; dz = ux; total = d.sidestepMm; ticks = d.sidestepTicks; cost = R.costStepPm; }
    else { kind = Loco.SidestepR; dx = uz; dz = -ux; total = d.sidestepMm; ticks = d.sidestepTicks; cost = R.costStepPm; }
    // duel-rules-9 test bed: the faster swipe dodges (the forward burst is unchanged)
    if (this.pace && kind === Loco.Backstep) { total = this.pace.dodgeBackMm; ticks = this.pace.dodgeBackTicks; }
    else if (this.pace && (kind === Loco.SidestepL || kind === Loco.SidestepR)) { total = this.pace.dodgeSideMm; ticks = this.pace.dodgeSideTicks; }
    if (!forced) this.spend(f, this.rail(cost, rail));
    f.action = Action.Step; f.actionUntil = this.tick + ticks; f.stepKind = kind; f.stepDirX = dx; f.stepDirZ = dz; f.stepTotal = total; f.stepTicks = ticks;
    f.stepElapsed = 0; f.stepForced = forced; f.chainCount = 0;
    this.emit(s, EventKind.Step, Move.None, kind); this.witness.count(s, EventKind.Step);
  }

  /** duel-rules-10: a step or ground dash the fighter chose begins; it may SLIP a strike only slipGapTicks after the last one. */
  private dodgeStart(f: FightFighter): void {
    if (!this.ko) return;
    f.slipFresh = this.tick - f.stepStart >= this.ko.slipGapTicks; f.stepStart = this.tick;
  }

  /** r3 quick escape (FightCore.StartEscape): from EDGE or the fighter's own BREAK; burst cost, guard given up, voluntary
   * BREAK, TurnAway (0 travel) -> Run straight away -> TurnBack; a strike landing inside escapeNoGuardTicks is a counter. */
  private startEscape(s: number, sx: number, sz: number, rail: boolean): boolean {
    const f = this.F[s], o = this.F[1 - s], R = this.rules, d = f.def, t = this.tick;
    if (!this.away(s, sx, sz)) return false;
    if (this.pairState !== State.EdgeOfRange && !f.inBreak) { this.deny(s, Deny.NotEdgeOrBreak); return false; }
    // #72.65 (2): a new retreat waits for the cooldown; the one escape out of a Disengage retreat continues that retreat
    const cs = this.chaseState ? this.chaseState[s] : null;
    const continues = cs !== null && cs.tagged && !cs.escapedThisRetreat;
    if (cs && !continues && (t < cs.retreatReadyAt || this.chainBlocked(f))) { this.deny(s, Deny.RetreatCooldown); return false; }
    this.spend(f, this.rail(R.costEscapePm, rail));
    if (f.guard !== Guard.Down) { f.guard = Guard.Down; this.emit(s, EventKind.GuardLower, Move.None, 0); }
    const [ux, uz] = unit(o.x - f.x, o.z - f.z, s);
    f.action = Action.Escape; f.escStart = t; f.actionUntil = t + R.escapeTurnTicks + R.escapeRunTicks + R.escapeTurnBackTicks;
    f.stepKind = Loco.EscapeRun; f.stepDirX = -ux; f.stepDirZ = -uz; f.stepTicks = R.escapeRunTicks; f.stepElapsed = 0; f.stepForced = false;
    const runMm = this.attrs ? mulDiv(d.runMmPerSec, moveMul(this.attrs, this.speedEdge(s)), 1000) : d.runMmPerSec;
    f.stepTotal = div(runMm * R.escapeRunTicks, 30);
    f.chainCount = 0; clearBuffer(f);
    f.punishableUntil = Math.max(f.punishableUntil, t + R.escapeNoGuardTicks);
    if (!f.inBreak) this.enterBreak(s, false);
    this.emit(s, EventKind.Escape, Move.None, f.stepTotal); this.witness.count(s, EventKind.Escape);
    if (cs) { if (!continues) this.startTag(s, t); cs.escapedThisRetreat = true; }
    return true;
  }

  private shove(s: number, rail: boolean): void {
    const f = this.F[s], o = this.F[1 - s], R = this.rules;
    this.spend(f, this.rail(R.costShovePm, rail));
    f.action = Action.Shove; f.actionUntil = this.tick + R.shoveTicks; f.chainCount = 0;
    const [ux, uz] = unit(o.x - f.x, o.z - f.z, s);
    push(o, ux, uz, R.shovePushMm, R.shovePushTicks);
    this.emit(s, EventKind.Shove, Move.None, 0); this.witness.count(s, EventKind.Shove);
  }

  private enterBreak(s: number, forced: boolean): void {
    const f = this.F[s];
    const was = f.inBreak;
    f.inBreak = true; f.breakStart = this.tick; f.breakForced = forced;
    f.breakUntil = this.tick + this.breakLength(f.sta);
    if (forced) f.backstepPending = true;
    if (!was) { this.emit(s, EventKind.BreakStart, Move.None, forced ? 1 : 0); this.witness.breakStarted(s, forced); }
  }

  private breakLength(sta: number): number {
    const R = this.rules, line = Math.max(1, R.breakLinePm), below = Math.max(0, line - Math.min(sta, line));
    return R.breakMinTicks + div((R.breakMaxTicks - R.breakMinTicks) * below, line);
  }

  private closeKit(f: FightFighter): boolean { return f.def.reachLightMm <= this.rules.closeKitReachMm; }
  /** r3: a double-tap direction is away from the rival when its backward component beats its lateral one (FightCore.Away). */
  private away(s: number, sx: number, sz: number): boolean {
    const f = this.F[s], o = this.F[1 - s];
    const [ux, uz] = unit(o.x - f.x, o.z - f.z, s);
    const fwd = sx * ux + sz * uz, cross = ux * sz - uz * sx, lat = cross < 0 ? -cross : cross;
    return (sx !== 0 || sz !== 0) && -fwd > lat;
  }
  /** r3 ShoulderCharge window (FightCore.ChargeReady). */
  private chargeReady(s: number, t: number): boolean {
    const f = this.F[s], o = this.F[1 - s], R = this.rules;
    if (f.action !== Action.Step || f.stepForced) return false;
    if (f.stepKind !== Loco.SidestepL && f.stepKind !== Loco.SidestepR && f.stepKind !== Loco.ForwardJump) return false;
    if (t - (f.actionUntil - f.stepTicks) > R.chargeWindowTicks) return false;
    if (this.pairState !== State.EdgeOfRange && this.pairState !== State.OutOfRange) return false;
    return dist(o.x - f.x, o.z - f.z) - R.minGapMm <= R.chargeDashMm;
  }
  private deny(s: number, reason: number): void { this.emit(s, EventKind.Denied, Move.None, reason); }
  private reach(s: number, m: FightMove): number {
    const f = this.F[s]; if (f.sigActive && m === Move.Special && f.sig) return f.sig.reachMm;
    const d = f.def; return m === Move.Light ? d.reachLightMm : m === Move.Heavy ? d.reachHeavyMm : m === Move.Charge ? this.rules.chargeReachMm : d.reachSpecialMm;
  }
  private lunge(f: FightFighter, m: FightMove): number {
    if (f.sigActive && m === Move.Special && f.sig) return f.sig.lungeMm;
    if (f.jumpDive && this.jump) return this.jump.diveLungeMm;
    const P = this.pace;
    if (P) {
      // duel-rules-9 test bed step-ins: 400 / 700 / 900, a chained light 250 (never more than the close-kit lunge), a homing Charge 0
      if (m === Move.Light) { const base = this.closeKit(f) ? this.rules.closeKitLungeMm : P.lungeLightMm; return f.chainCount >= 2 ? Math.min(base, P.lungeChainMm) : base; }
      return m === Move.Heavy ? P.lungeHeavyMm : m === Move.Special ? P.lungeSpecialMm : f.paceHoming ? 0 : this.rules.chargeDashMm;
    }
    return m === Move.Light ? (this.closeKit(f) ? this.rules.closeKitLungeMm : this.rules.lungeLightMm) : m === Move.Heavy ? this.rules.lungeHeavyMm
      : m === Move.Charge ? this.rules.chargeDashMm : this.rules.lungeSpecialMm;
  }

  // ================================================================ 3. movement

  private move(t: number): void {
    const R = this.rules;
    const x0 = this.F[0].x, z0 = this.F[0].z, x1 = this.F[1].x, z1 = this.F[1].z;
    const d0 = dist(x1 - x0, z1 - z0);
    const dx = [0, 0], dz = [0, 0];
    const P = this.pace, pushed = [false, false];
    for (let s = 0; s < 2; s++) {
      const f = this.F[s], def = f.def; f.loco = Loco.Still;
      if (f.ko) continue;
      const ox = s === 0 ? x1 : x0, oz = s === 0 ? z1 : z0;
      const [ux, uz] = unit(ox - f.x, oz - f.z, s);
      if (P && f.action !== Action.Idle) f.paceSpeedPm = 0;   // duel-rules-9: any action ends the walk ramp
      if (P && f.action === Action.Homing) {
        // duel-rules-9 test bed homing dash: along its launch line (stepDir, length 1024) at homingMmPerTick, sliding toward the
        // rival's side of that line by at most homingTrackMm per tick (integer: a dot product, a clamp and an isqrt; no trig)
        const sp = P.homingMmPerTick, hx = f.stepDirX, hz = f.stepDirZ;
        const lat = clamp(div((ox - f.x) * -hz + (oz - f.z) * hx, 1024), -P.homingTrackMm, P.homingTrackMm);
        const fwd = isqrt(sp * sp - lat * lat);
        dx[s] += div(hx * fwd - hz * lat, 1024); dz[s] += div(hz * fwd + hx * lat, 1024);
        f.stepElapsed++; f.lastSelfMoveTick = t; f.loco = Loco.HomingDash;
      } else if (P && f.action === Action.GetUp && f.stepKind === Loco.Roll && f.stepElapsed < f.stepTicks) {
        const k = f.stepElapsed;
        dx[s] += profile(f.stepDirX, f.stepTotal, k + 1, f.stepTicks) - profile(f.stepDirX, f.stepTotal, k, f.stepTicks);
        dz[s] += profile(f.stepDirZ, f.stepTotal, k + 1, f.stepTicks) - profile(f.stepDirZ, f.stepTotal, k, f.stepTicks);
        f.stepElapsed++; f.lastSelfMoveTick = t; f.loco = Loco.Roll;
      } else if (P && f.action === Action.Launched) {
        f.loco = Loco.Launched;
      } else if (this.jump && f.action === Action.Jump) {
        const J = this.jump;
        if (f.jumpStage === JumpStage.Air) {
          // the arc: height after jumpClock air ticks, drifting jumpDriftMm over the air time; landed at jumpTicks
          const k = f.jumpClock;
          dx[s] += profile(f.jumpDirX, J.jumpDriftMm, k + 1, J.jumpTicks) - profile(f.jumpDirX, J.jumpDriftMm, k, J.jumpTicks);
          dz[s] += profile(f.jumpDirZ, J.jumpDriftMm, k + 1, J.jumpTicks) - profile(f.jumpDirZ, J.jumpDriftMm, k, J.jumpTicks);
          f.jumpClock = k + 1; f.jumpH = jumpHeightMm(J, f.jumpClock); f.lastSelfMoveTick = t; f.loco = Loco.Airborne;
          if (f.jumpClock >= J.jumpTicks) {
            f.jumpStage = JumpStage.Land; f.jumpH = 0; f.actionUntil = t + 1 + J.jumpLandTicks; f.punishableUntil = f.actionUntil; f.loco = Loco.JumpLand;
            this.emit(s, EventKind.Jump, Move.None, 2);
          }
        } else if (f.jumpStage === JumpStage.AirDash) {
          // the air dash: airDashMm over airDashTicks along stepDir, the height held; then the fall resumes
          const k = f.stepElapsed;
          dx[s] += profile(f.stepDirX, f.stepTotal, k + 1, f.stepTicks) - profile(f.stepDirX, f.stepTotal, k, f.stepTicks);
          dz[s] += profile(f.stepDirZ, f.stepTotal, k + 1, f.stepTicks) - profile(f.stepDirZ, f.stepTotal, k, f.stepTicks);
          f.stepElapsed = k + 1; f.lastSelfMoveTick = t; f.loco = Loco.AirDash;
          if (f.stepElapsed >= f.stepTicks) { f.jumpStage = JumpStage.Air; f.stepKind = Loco.Still; f.stepElapsed = 0; f.stepTicks = 0; f.stepTotal = 0; f.stepDirX = 0; f.stepDirZ = 0; }
        } else f.loco = f.jumpStage === JumpStage.Squat ? Loco.JumpSquat : Loco.JumpLand;
      } else if (this.jump && f.action === Action.Telegraph && f.jumpDive) {
        // the dive strike: down from jumpH0 to the floor on the contact tick, stepping in diveLungeMm along its facing (any distance)
        const tel = Math.max(1, f.atkContact - f.atkStart), k = t - f.atkStart;
        if (k < tel) {
          const lunge = this.jump.diveLungeMm;
          dx[s] += profile(f.atkFacingX, lunge, k + 1, tel) - profile(f.atkFacingX, lunge, k, tel);
          dz[s] += profile(f.atkFacingZ, lunge, k + 1, tel) - profile(f.atkFacingZ, lunge, k, tel);
          f.jumpH = div(f.jumpH0 * (tel - k - 1), tel);
        } else f.jumpH = 0;
        f.lastSelfMoveTick = t; f.loco = Loco.Dive;
      } else if (f.action === Action.Step && f.stepElapsed < f.stepTicks) {
        const k = f.stepElapsed;
        dx[s] += profile(f.stepDirX, f.stepTotal, k + 1, f.stepTicks) - profile(f.stepDirX, f.stepTotal, k, f.stepTicks);
        dz[s] += profile(f.stepDirZ, f.stepTotal, k + 1, f.stepTicks) - profile(f.stepDirZ, f.stepTotal, k, f.stepTicks);
        f.stepElapsed++; f.lastSelfMoveTick = t; f.loco = f.stepKind;
      } else if (f.action === Action.Escape) {
        const k = t - f.escStart;
        if (k < R.escapeTurnTicks) f.loco = Loco.TurnAway;
        else if (f.stepElapsed < f.stepTicks) {
          const e = f.stepElapsed;
          dx[s] += profile(f.stepDirX, f.stepTotal, e + 1, f.stepTicks) - profile(f.stepDirX, f.stepTotal, e, f.stepTicks);
          dz[s] += profile(f.stepDirZ, f.stepTotal, e + 1, f.stepTicks) - profile(f.stepDirZ, f.stepTotal, e, f.stepTicks);
          f.stepElapsed++; f.lastSelfMoveTick = t; f.loco = Loco.EscapeRun;
        } else f.loco = Loco.TurnBack;
      } else if (f.action === Action.Telegraph) {
        const tel = f.atkContact - f.atkStart, k = t - f.atkStart;
        if (k < tel && d0 > R.closeRangeMm) {
          const lunge = this.lunge(f, f.atkMove);
          dx[s] += profile(f.atkFacingX, lunge, k + 1, tel) - profile(f.atkFacingX, lunge, k, tel);
          dz[s] += profile(f.atkFacingZ, lunge, k + 1, tel) - profile(f.atkFacingZ, lunge, k, tel);
          f.loco = Loco.Lunge;
        }
      } else if (f.action === Action.Idle) {
        let mx = f.moveX, mz = f.moveZ;
        if (mx === 0 && mz === 0 && f.inBreak && !f.breakForced) { mx = div(-ux * 127, 1024); mz = div(-uz * 127, 1024); }
        // duel-rules-9 test bed: a released stick coasts down to a stop over stopTicks along the last walk direction
        let coast = false;
        if (P && mx === 0 && mz === 0 && f.paceSpeedPm > 0) {
          f.paceSpeedPm = Math.max(0, f.paceSpeedPm - div(1000 + P.stopTicks - 1, P.stopTicks));
          if (f.paceSpeedPm > 0) { mx = f.paceDirX; mz = f.paceDirZ; coast = true; }
        }
        if (mx !== 0 || mz !== 0) {
          const fwd = mx * ux + mz * uz, cross = ux * mz - uz * mx, lat = cross < 0 ? -cross : cross;
          let speed: number, loco: FightLoco;
          if (fwd > lat) { speed = def.runMmPerSec; loco = Loco.Forward; }
          else if (-fwd > lat) { speed = def.backMmPerSec; loco = Loco.Backpedal; }
          else { speed = def.strafeMmPerSec; loco = cross > 0 ? Loco.StrafeL : Loco.StrafeR; }
          // duel-rules-9 test bed: strafe / backpedal floors as a share of run speed
          if (P && loco === Loco.Backpedal) speed = Math.max(speed, mulDiv(def.runMmPerSec, P.backFloorPm, 1000));
          else if (P && loco !== Loco.Forward) speed = Math.max(speed, mulDiv(def.runMmPerSec, P.strafeFloorPm, 1000));
          // S3: the FIELD phase moves faster (every walk direction)
          if (this.phaseRules && this.phase === PHASE_FIELD) speed = mulDiv(speed, this.phaseRules.fieldRunPm, 1000);
          if (this.attrs) {
            let mm = moveMul(this.attrs, this.speedEdge(s));
            if (this.attrs.chaseParity !== 0 && this.chase && loco === Loco.Forward && this.chaseState![1 - s].tagged && mm < 1000) mm = 1000;
            speed = mulDiv(speed, mm, 1000);
          }
          if (f.guard !== Guard.Down) speed = mulDiv(speed, R.guardMovePm, 1000);
          if (this.ko && t < f.rockedUntil) speed = mulDiv(speed, this.ko.rockedMovePm, 1000);   // duel-rules-10
          if (this.chase && loco === Loco.Forward && this.chaseState![1 - s].tagged) {
            // #72.65 (2): the chaser's slight edge, paid for (a spend: its regen waits like after any spend)
            speed = mulDiv(speed, this.chase.chaserSpeedPm, 1000);
            const cs = this.chaseState![s]; cs.drainAcc += this.chase.chaseDrainPmPerSec;
            const drain = div(cs.drainAcc, 30); cs.drainAcc %= 30;
            if (drain > 0) this.spend(f, drain);
          }
          if (P) {
            // duel-rules-9 test bed acceleration: start at accelStartPm, full after accelTicks; a turn past 90 degrees starts over
            if (!coast) {
              const turned = f.paceSpeedPm > 0 && mx * f.paceDirX + mz * f.paceDirZ < 0;
              f.paceSpeedPm = f.paceSpeedPm === 0 || turned ? (P.accelTicks <= 1 ? 1000 : P.accelStartPm)
                : Math.min(1000, f.paceSpeedPm + div(1000 - P.accelStartPm + P.accelTicks - 2, P.accelTicks - 1));
              f.paceDirX = mx; f.paceDirZ = mz;
            }
            speed = mulDiv(speed, f.paceSpeedPm, 1000);
          }
          const len = dist(mx, mz), mag = Math.min(127, len);
          const acc = f.moveAcc + speed * mag;
          const stepMm = div(acc, 127 * 30); f.moveAcc = acc % (127 * 30);
          if (stepMm > 0) {
            dx[s] += div(mx * stepMm, len); dz[s] += div(mz * stepMm, len);
            f.lastSelfMoveTick = t; f.loco = loco;
          }
        } else { f.moveAcc = 0; if (P) f.paceSpeedPm = 0; }
      }
      if (f.pushTicks > 0 && f.pushElapsed < f.pushTicks) {
        pushed[s] = true;
        const k = f.pushElapsed;
        dx[s] += profile(f.pushDirX, f.pushTotal, k + 1, f.pushTicks) - profile(f.pushDirX, f.pushTotal, k, f.pushTicks);
        dz[s] += profile(f.pushDirZ, f.pushTotal, k + 1, f.pushTicks) - profile(f.pushDirZ, f.pushTotal, k, f.pushTicks);
        f.pushElapsed++;
        if (f.pushElapsed >= f.pushTicks) { f.pushTicks = 0; f.pushElapsed = 0; f.pushTotal = 0; f.pushDirX = 0; f.pushDirZ = 0; }
        if (f.loco === Loco.Still) f.loco = Loco.Pushed;
      }
    }
    for (let s = 0; s < 2; s++) {
      if (this.chase && this.chase.ringStop !== 0 && this.chaseState![s].tagged && this.ringStop(s, dx[s], dz[s])) continue;
      this.F[s].x += dx[s]; this.F[s].z += dz[s];
      if (P && pushed[s]) this.wallStun(s, t, P);   // duel-rules-9 test bed: a pushed fighter meeting the ring wall
      this.clampRing(s);
    }
    this.separate();
    for (let s = 0; s < 2; s++) this.clampRing(s);
  }

  /** fight-chase-1 #72.65 (6) (FightCore.RingStop): a tagged runner whose move would leave the ring stops where its path meets
   * it (the largest k/1024 of the move that stays inside, integer bisection; no slide) and its escape run ends. */
  private ringStop(s: number, dx: number, dz: number): boolean {
    const f = this.F[s], radius = this.rules.ringRadiusMm - f.def.radiusMm;
    if (dist(f.x + dx, f.z + dz) <= radius) return false;
    let lo = 0, hi = 1024;
    if (dist(f.x, f.z) > radius) lo = hi = 0;
    while (lo < hi) {
      const mid = div(lo + hi + 1, 2);
      if (dist(f.x + div(dx * mid, 1024), f.z + div(dz * mid, 1024)) <= radius) lo = mid; else hi = mid - 1;
    }
    f.x += div(dx * lo, 1024); f.z += div(dz * lo, 1024); this.clampRing(s);
    f.moveAcc = 0;
    if (f.action === Action.Escape) f.stepElapsed = f.stepTicks;
    if (f.action === Action.Step) f.stepElapsed = f.stepTicks;
    const cs = this.chaseState![s];
    if (cs.ringStopTick < cs.retreatStart) this.emit(s, EventKind.RingStop, Move.None, this.rules.ringRadiusMm);   // once per retreat
    cs.ringStopTick = this.tick; cs.ringStops++;
    return true;
  }

  private clampRing(s: number): void {
    const f = this.F[s], radius = this.rules.ringRadiusMm - f.def.radiusMm;
    const len = dist(f.x, f.z);
    if (len > radius) { f.x = div(f.x * radius, len); f.z = div(f.z * radius, len); }
  }

  private separate(): void {
    const a = this.F[0], b = this.F[1], gap = this.rules.minGapMm;
    // S4 jumps: a body above passOverMm passes over the other (no push); they separate again once both are below it
    if (this.jump && (a.jumpH > this.jump.passOverMm || b.jumpH > this.jump.passOverMm)) return;
    const vx = b.x - a.x, vz = b.z - a.z, d = dist(vx, vz);
    if (d >= gap) return;
    const overlap = gap - d, ha = div(overlap, 2), hb = overlap - ha;
    if (d === 0) { a.x -= ha; b.x += hb; return; }
    a.x -= div(vx * ha, d); a.z -= div(vz * ha, d);
    b.x += div(vx * hb, d); b.z += div(vz * hb, d);
  }

  // ================================================================ 4 + 5. contacts

  private contacts(t: number): void {
    const R = this.rules;
    if (this.sig) for (let s = 0; s < 2; s++) this.sigSecond(s, t);
    const list: Contact[] = [];
    for (let s = 0; s < 2; s++) {
      const f = this.F[s];
      if (f.ko || f.action !== Action.Telegraph || f.atkContact !== t) continue;
      list.push(this.resolve(s, t));
    }
    if (list.length === 0) return;
    if (this.attrs && this.attrs.initiativeMinEdgePm > 0 && list.length === 2 && lands(list[0]) && lands(list[1])) {
      const e0 = this.speedEdge(0);
      if (Math.abs(e0) >= this.attrs.initiativeMinEdgePm) {
        const slow = e0 > 0 ? 1 : 0, at = list[0].side === slow ? 0 : 1;
        this.stuffed[slow]++; this.emit(slow, EventKind.Stuffed, list[at].move, 0); list.splice(at, 1);
      }
    }
    if (list.length === 2) this.witness.count(0, EventKind.Contact, true);
    for (const c of list) {
      const f = this.F[c.side], m = c.move;
      let rec = m === Move.Light ? R.recoveryLightTicks : m === Move.Heavy ? R.recoveryHeavyTicks : m === Move.Charge ? R.chargeRecoveryTicks : R.recoverySpecialTicks;
      const whiff = c.outcome === Outcome.Whiffed || c.outcome === Outcome.Evaded, blocked = c.outcome === Outcome.Blocked || c.outcome === Outcome.Perfect;
      if (whiff) rec += lightClass(m) ? R.whiffLightExtraTicks : R.whiffHeavyExtraTicks;
      if (c.outcome === Outcome.Perfect) rec += R.perfectRecoveryExtraTicks;
      if (blocked) rec = Math.max(rec, R.blockedRecoveryMinTicks);
      if (this.pace && c.homing && (whiff || blocked)) rec = this.pace.homingPunishTicks;   // duel-rules-9: a whiffed / blocked homing dash
      if (c.sig && f.sig) {
        // Signature Specials: the move's own recovery; RUSH / SLIP pay traitValue more on a whiff or block
        rec = f.sig.recoveryTicks + (whiff ? R.whiffHeavyExtraTicks : 0);
        if (blocked) rec = Math.max(rec, R.blockedRecoveryMinTicks);
        if ((whiff || blocked) && (f.sig.trait === SigTrait.Rush || f.sig.trait === SigTrait.Slip)) rec += f.sig.traitValue;
        f.sigActive = false; f.sigArmorLeft = 0;
      }
      f.action = Action.Recovery; f.actionUntil = t + 1 + rec; f.lastReadyTick = f.actionUntil;
      f.atkStart = -1; f.atkContact = -1;
      if (f.jumpDive) { f.jumpDive = false; f.jumpStage = JumpStage.None; f.jumpH = 0; f.jumpH0 = 0; f.jumpClock = 0; }   // S4: the dive has landed
      if (whiff || blocked) f.punishableUntil = f.actionUntil;
      const mult = c.outcome === Outcome.Whiffed ? R.multWhiffPm : c.outcome === Outcome.Evaded ? R.multEvadedPm
        : c.outcome === Outcome.Blocked || c.outcome === Outcome.Perfect || c.outcome === Outcome.GuardBreak ? R.multBlockedPm : 1000;
      if (mult > 1000) this.spend(f, mulDiv(f.atkCost, mult - 1000, 1000), true);
      f.atkCost = 0;
    }
    for (const c of list) {
      const f = this.F[c.side], o = this.F[1 - c.side], od = o.def;
      const gain = lightClass(c.move) ? R.syncLight : c.move === Move.Heavy ? R.syncHeavy : 0;
      switch (c.outcome) {
        case Outcome.Hit:
        case Outcome.GuardBreak: {
          o.hp = Math.max(0, o.hp - c.damage);
          this.addSync(f, c.side, gain, 1000);
          if (this.ko && !c.juggle) this.koHit(c, f, o, t, this.ko);
          // S3: a landed hit fills the shared phase meter (a Special or a launch, a homing hit, a heavy, a light / charge)
          if (this.phaseRules) {
            const PR = this.phaseRules;
            const big = c.launch || c.move === Move.Special;
            if (big && this.phaseSpecials < PR.meterSpecialPerPhase) { this.phaseMeter += PR.meterSpecial; this.phaseSpecials++; }
            else this.phaseMeter += big ? PR.meterHeavy : c.homing ? PR.meterHoming : c.move === Move.Heavy ? PR.meterHeavy : PR.meterLight;
            this.phaseHitTick = t;
          }
          // Signature Specials: DOUBLE queues its second contact; ARMOR takes a light-class hit in its wind-up without breaking
          if (c.sig && f.sig && f.sig.trait === SigTrait.Double && o.hp > 0) { f.sigSecondAt = t + f.sig.traitTicks; f.sigSecondDmg = Math.max(1, mulDiv(c.damage, f.sig.traitValue, 1000)); }
          if (this.sig && o.sigActive && o.sigArmorLeft > 0 && o.action === Action.Telegraph && lightClass(c.move) && !c.juggle && !c.rock && o.hp > 0) {
            o.sigArmorLeft--; this.emit(1 - c.side, EventKind.Signature, Move.Special, SigEvent.Armor);
            break;
          }
          // duel-rules-9 test bed: a follow-up on a launched target only deals its (reduced) damage; the launch carries on
          if (c.juggle) { o.paceJuggle++; break; }
          // S4 jumps: a landed strike ends the target's jump (in the air it is knocked out of it: c.launch from resolve)
          if (this.jump && (o.action === Action.Jump || o.jumpDive)) { if (o.jumpStage === JumpStage.Air || o.jumpStage === JumpStage.AirDash || o.jumpStage === JumpStage.Dive) this.emit(1 - c.side, EventKind.Jump, Move.None, 3); clearJump(o); }
          if (c.outcome === Outcome.GuardBreak) { this.spend(o, c.drain); o.guard = Guard.Down; }
          // duel-rules-10: a LIGHT that counts as a hard hit pushes and breaks like one, but stuns like a LIGHT
          let stun = c.hard && !(this.ko && lightClass(c.move)) ? Math.min(od.hitHeavyTicks, R.hitStunHeavyMaxTicks) : Math.min(od.hitLightTicks, R.hitStunLightMaxTicks);
          // duel-rules-10: a guard that breaks while ROCKED staggers only as long as the rock did, or the next HEAVY finds him still in it
          if (c.outcome === Outcome.GuardBreak) stun = this.ko && t < o.rockedUntil ? this.ko.rockStunTicks : Math.max(stun, R.guardBreakStaggerTicks);
          if (c.rock) stun = this.ko!.rockStunTicks;
          interrupt(o);
          const caught = this.chase !== null && this.chaseState![1 - c.side].tagged && o.hp > 0;   // chase-caught-rule-1: any hit the runner survives catches it (a KO hit never does), as C#
          if (caught) stun = Math.max(stun, this.chase!.caughtStaggerTicks);
          o.action = Action.Stun; o.actionUntil = t + 1 + stun;
          if (o.guard !== Guard.Down) o.guard = Guard.Down;
          if (caught) {
            // #72.65 (3): the caught runner is pulled back toward the hitter (replaces the knockback / charge push)
            const ch = this.chase!;
            const dd = dist(o.x - f.x, o.z - f.z), pull = Math.max(0, Math.min(ch.caughtPullMm, dd - ch.caughtGapMm));
            const [px, pz] = unit(f.x - o.x, f.z - o.z, 1 - c.side);
            push(o, px, pz, pull, ch.caughtPullTicks);
            if (c.hard) { o.hardHitThisTick = true; this.emit(1 - c.side, EventKind.HardHit, c.move, c.damage); this.witness.count(c.side, EventKind.HardHit); }
            const cs = this.chaseState![1 - c.side]; cs.caught++; cs.caughtThisTick = true;
            this.emit(1 - c.side, EventKind.Caught, c.move, pull);
            this.endTag(1 - c.side, ChaseEnd.Caught);
          } else if (c.launch && this.pace && o.hp > 0) {
            // duel-rules-9 test bed: launched (counter heavy, full Special, homing counter): airborne launchTicks, carried launchMm
            const P = this.pace, [ux, uz] = unit(o.x - f.x, o.z - f.z, c.side);
            o.action = Action.Launched; o.actionUntil = t + 1 + P.launchTicks; o.paceStart = t + 1; o.paceJuggle = 0; o.paceWall = false;
            push(o, ux, uz, P.launchMm, P.launchTicks);
            this.emit(1 - c.side, EventKind.HardHit, c.move, c.damage); this.witness.count(c.side, EventKind.HardHit);
            this.emit(1 - c.side, EventKind.Launch, c.move, P.launchTicks);
          } else if (c.hard) {
            const [ux, uz] = unit(o.x - f.x, o.z - f.z, c.side);
            push(o, ux, uz, R.knockbackMm, R.knockbackTicks);
            o.hardHitThisTick = true;
            this.emit(1 - c.side, EventKind.HardHit, c.move, c.damage); this.witness.count(c.side, EventKind.HardHit);
          } else if (c.move === Move.Charge) { const [ux, uz] = unit(o.x - f.x, o.z - f.z, c.side); push(o, ux, uz, R.chargePushMm, R.chargePushTicks); }
          break;
        }
        case Outcome.Blocked:
          if (c.sig && f.sig && f.sig.trait === SigTrait.Double && o.hp > 0) { f.sigSecondAt = t + f.sig.traitTicks; f.sigSecondDmg = Math.max(1, mulDiv(c.damage, f.sig.traitValue, 1000)); }
          o.hp = Math.max(0, o.hp - c.damage);
          this.spend(o, c.drain);
          this.addSync(f, c.side, gain, R.syncBlockedPm);
          if (c.move === Move.Charge) { const [ux, uz] = unit(o.x - f.x, o.z - f.z, c.side); push(o, ux, uz, R.chargePushMm, R.chargePushTicks); }
          else if (c.move !== Move.Light) { const [ux, uz] = unit(o.x - f.x, o.z - f.z, c.side); push(o, ux, uz, R.heavyPushbackMm, R.pushbackTicks); }
          break;
        case Outcome.Perfect:
          o.counterWindowUntil = t + 1 + R.counterWindowTicks;
          if (this.ko) this.koRelease(1 - c.side, o, this.ko, RockEndHow.Parry);
          break;
      }
      // duel-rules-10: a slip opens the same counter window as a PARRY and also ends ROCKED
      if (this.ko && c.slip) { o.counterWindowUntil = t + 1 + R.counterWindowTicks; this.emit(1 - c.side, EventKind.Slip, c.move, 0); this.koRelease(1 - c.side, o, this.ko, RockEndHow.Slip); }
      if (o.hp === 0 && !o.ko) { o.ko = true; interrupt(o); o.action = Action.Ko; o.guard = Guard.Down; if (this.jump) clearJump(o); }
      if (this.exchangeActive && (c.outcome === Outcome.Hit || c.outcome === Outcome.Blocked || c.outcome === Outcome.Perfect || c.outcome === Outcome.GuardBreak)) this.lastContactTick = t;
      this.emit(c.side, EventKind.Contact, c.move, c.speedEvade ? -1 : c.damage, c.outcome, c.counter);   // rules-5: a SPEED evade reads value -1
      this.witness.contact(c.side, c.outcome, c.counter);
    }
  }

  private resolve(s: number, t: number): Contact {
    const R = this.rules, f = this.F[s], o = this.F[1 - s], m = f.atkMove;
    const c: Contact = { side: s, move: m, outcome: Outcome.Hit, counter: false, hard: false, speedEvade: false, damage: 0, drain: 0 };
    const vx = o.x - f.x, vz = o.z - f.z, d = dist(vx, vz);
    const inReach = d <= this.reach(s, m);
    const dot = f.atkFacingX * vx + f.atkFacingZ * vz;
    const facing = d === 0 || dot * 1000 >= R.facingCosPm * 1024 * d;
    if (!o.ko && t < o.shieldUntil) { c.outcome = Outcome.Shielded; return c; }
    if (this.sig) {
      c.sig = f.sigActive;
      // Signature Specials: SLIP evades every strike in the first traitTicks of its wind-up
      if (!o.ko && o.sigActive && o.sig && o.sig.trait === SigTrait.Slip && o.action === Action.Telegraph && t - o.atkStart < o.sig.traitTicks) {
        this.emit(1 - s, EventKind.Signature, Move.Special, SigEvent.Slip); c.outcome = Outcome.Evaded; return c;
      }
    }
    const P = this.pace;
    if (P) {
      c.homing = f.paceHoming;
      // duel-rules-9 test bed: a knocked-down or get-up-invulnerable fighter cannot be hit (the strike whiffs, punishable)
      if (!o.ko && (o.action === Action.Knockdown || t < o.paceInvulnUntil)) { c.outcome = Outcome.Whiffed; return c; }
      // a homing Charge meeting a dodge in its moving ticks (side / back step or ground dash, not forced) is evaded: the sidestep beats it
      if (c.homing && P.homingDodgeEvade !== 0 && !o.ko && o.action === Action.Step && !o.stepForced && o.stepElapsed < o.stepTicks
        && (o.stepKind === Loco.SidestepL || o.stepKind === Loco.SidestepR || o.stepKind === Loco.Backstep || o.stepKind === Loco.Dash)) { c.outcome = Outcome.Evaded; return c; }
    }
    const K = this.ko;
    if (K) {
      c.atkStart = f.atkStart;
      // duel-rules-10 SLIP: a fresh dodge begun after the wind-up and less than slipTicks before contact, from a strike that meets him where
      // he is or would have met him where he stood without the way dodged so far
      if (o.action === Action.Step && !o.stepForced && o.slipFresh && t - o.stepStart < K.slipTicks && o.stepStart >= f.atkStart
        && (o.stepKind === Loco.SidestepL || o.stepKind === Loco.SidestepR || o.stepKind === Loco.Backstep || o.stepKind === Loco.Dash)
        && ((inReach && facing) || this.met(f, m, vx - profile(o.stepDirX, o.stepTotal, o.stepElapsed, o.stepTicks), vz - profile(o.stepDirZ, o.stepTotal, o.stepElapsed, o.stepTicks)))) {
        c.outcome = Outcome.Evaded; c.slip = true; return c;
      }
    }
    if (o.ko || !inReach || !facing) { c.outcome = o.lastSelfMoveTick >= f.atkStart ? Outcome.Evaded : Outcome.Whiffed; return c; }
    // S4 jumps: a light-class strike misses a body above lightMissAboveMm, a heavy one above heavyMissAboveMm (it went over / under)
    const J = this.jump;
    if (J && !o.ko && ((lightClass(m) && o.jumpH > J.lightMissAboveMm) || (m === Move.Heavy && o.jumpH > J.heavyMissAboveMm))) { c.outcome = Outcome.Evaded; return c; }
    const airborne = J !== null && (o.jumpStage === JumpStage.Air || o.jumpStage === JumpStage.AirDash || o.jumpStage === JumpStage.Dive);
    if (P && o.action === Action.Launched) {
      // duel-rules-9 test bed juggle: at most launchFollowMax follow-ups per launch, each at launchFollowPm damage; more whiff
      if (o.paceJuggle >= P.launchFollowMax) { c.outcome = Outcome.Whiffed; return c; }
      c.juggle = true; c.outcome = Outcome.Hit;
      c.damage = mulDiv(this.damage(s, m, false, 1000, d), P.launchFollowPm, 1000);
      return c;
    }
    const guarding = o.guard === Guard.Raising || o.guard === Guard.Up;
    if (guarding && o.guardEdgeTick >= 0 && t - o.guardEdgeTick <= R.perfectGuardTicks && (!K || o.parryFresh)) { c.outcome = Outcome.Perfect; return c; }
    c.counter = f.atkCounter || (o.action === Action.Telegraph && o.atkContact > t) || t < o.punishableUntil;
    if (o.guard === Guard.Up || (K !== null && o.guard === Guard.Raising)) {   // duel-rules-10: a late or stale press still blocks
      let drain = lightClass(m) ? R.drainLightPm : m === Move.Heavy ? R.drainHeavyPm : R.drainSpecialPm;
      if (o.sta < R.breakLinePm) drain = mulDiv(drain, R.gassedDrainPm, 1000);
      if (c.sig && f.sig && f.sig.trait === SigTrait.Crush) drain = mulDiv(drain, f.sig.traitValue, 1000);   // CRUSH: the big block drain
      c.drain = drain;
      if (o.sta === 0 || drain > o.sta) { c.outcome = Outcome.GuardBreak; c.damage = this.damage(s, m, c.counter, 1000, d); c.hard = true; return c; }
      c.outcome = Outcome.Blocked; c.counter = false;
      c.damage = this.damage(s, m, false, m === Move.Special ? R.chipSpecialPm : R.chipPm, d);
      return c;
    }
    if (this.attrs && this.evadeRoll(s, m, c.counter)) { c.outcome = Outcome.Evaded; c.speedEvade = true; this.speedEvades[1 - s]++; return c; }
    c.outcome = Outcome.Hit;
    c.damage = this.damage(s, m, c.counter, 1000, d);
    if (this.attrs && m === Move.Special && !guarding) c.damage = mulDiv(c.damage, this.attrs.specialOpenPm, 1000);
    if (K) { c.windedAtHit = o.winded || o.sta === 0; c.damage = this.koExpose(c.damage, m, o, t, K); }
    c.hard = c.damage * 1000 >= R.hardHitHpPm * o.maxHp || (c.counter && !lightClass(m));
    // duel-rules-9 test bed launch triggers: a counter heavy, a full (tier 2) Special, a homing dash that lands as a counter
    // (S4: a dive that lands as a counter does not launch: it already came over the top of the wind-up it punishes)
    if (P) c.launch = (c.counter && m === Move.Heavy && !f.jumpDive) || (m === Move.Special && f.atkTier === 2) || (c.homing === true && c.counter);
    // S4 jumps: a strike that lands on a body in the air knocks it out of the air
    if (airborne && J!.airHitLaunch !== 0) { c.launch = true; c.hard = true; }
    return c;
  }

  /** duel-rules-10: the strike of f reaches a body at (vx, vz) from him and is thrown its way (the reach and facing test of resolve). */
  private met(f: FightFighter, m: FightMove, vx: number, vz: number): boolean {
    const d = dist(vx, vz);
    return d <= this.reach(this.F.indexOf(f), m) && (d === 0 || (f.atkFacingX * vx + f.atkFacingZ * vz) * 1000 >= this.rules.facingCosPm * 1024 * d);
  }

  private damage(s: number, m: FightMove, counter: boolean, chipPm: number, d: number): number {
    const R = this.rules, f = this.F[s], df = f.def, od = this.F[1 - s].def;
    const scale = m === Move.Light ? R.scaleLightPm : m === Move.Heavy ? R.scaleHeavyPm : m === Move.Charge ? R.scaleChargePm : R.scaleSpecialPm;
    let dmg = mulDiv(df.attack, scale, 1000);
    dmg = mulDiv(dmg, 100, 100 + od.defense);
    if (m === Move.Special) dmg = mulDiv(dmg, f.atkTier === 2 ? R.specialFullEffectPm : f.sigActive && f.sig ? f.sig.damagePm : R.specialHalfEffectPm, 1000);
    if (m === Move.Heavy && f.jumpDive && this.jump && this.jump.diveDamagePm !== 1000) dmg = mulDiv(dmg, this.jump.diveDamagePm, 1000);   // S4: the dive
    if (m === Move.Special && this.attrs) dmg = mulDiv(dmg, specialDmgMul(this.attrs, this.specialEdge(s)), 1000);
    if (counter) dmg = mulDiv(dmg, R.counterPm, 1000);
    if (m === Move.Light && this.closeKit(f) && d <= R.closeKitReachMm && R.closeKitDamagePm !== 1000) dmg = mulDiv(dmg, R.closeKitDamagePm, 1000);
    if (f.sta === 0) dmg = mulDiv(dmg, R.emptyDamagePm, 1000);
    else if (f.sta < R.breakLinePm) dmg = mulDiv(dmg, R.gassedDamagePm, 1000);
    if (chipPm !== 1000) dmg = mulDiv(dmg, chipPm, 1000);
    return dmg;
  }

  /** S3 phases: a full meter shifts the phase (FIELD <-> DUEL) and empties it; a FIELD phase with no landed hit for fieldStallTicks
   * shifts to DUEL (anti-stall). Once per tick, after the contacts and KOs. */
  private phaseTick(t: number, PR: FightPhaseRules): void {
    if (this.F[0].ko || this.F[1].ko) return;
    const full = this.phaseMeter >= PR.meterTarget, stall = !full && this.phase === PHASE_FIELD && t - this.phaseHitTick >= PR.fieldStallTicks;
    if (!full && !stall) return;
    this.phase = this.phase === PHASE_FIELD ? PHASE_DUEL : PHASE_FIELD; this.phaseMeter = 0; this.phaseHitTick = t; this.phaseSpecials = 0;
    this.emit(0, EventKind.PhaseShift, Move.None, this.phase + (stall ? 2 : 0));
  }

  /** Signature Specials DOUBLE: the queued second contact (sigSecondAt) lands for sigSecondDmg unless the target is gone (KO,
   * shielded, knocked down / invulnerable, launched) or out of the move's reach; a raised guard blocks it (Special chip + drain). */
  private sigSecond(s: number, t: number): void {
    const f = this.F[s], o = this.F[1 - s], R = this.rules;
    if (f.sigSecondAt !== t) return;
    const dmg = f.sigSecondDmg; f.sigSecondAt = -1; f.sigSecondDmg = 0;
    if (f.ko || o.ko || !f.sig || t < o.shieldUntil || o.action === Action.Knockdown || o.action === Action.Launched || t < o.paceInvulnUntil) return;
    if (dist(o.x - f.x, o.z - f.z) > f.sig.reachMm) return;
    this.emit(s, EventKind.Signature, Move.Special, SigEvent.Second);
    if (o.guard === Guard.Up || (this.ko && o.guard === Guard.Raising)) {
      const chip = mulDiv(dmg, R.chipSpecialPm, 1000);
      o.hp = Math.max(0, o.hp - chip); this.spend(o, mulDiv(R.drainSpecialPm, 500, 1000));
      this.emit(s, EventKind.Contact, Move.Special, chip, Outcome.Blocked, false);
    } else {
      o.hp = Math.max(0, o.hp - dmg);
      if (o.action === Action.Stun) o.actionUntil = Math.max(o.actionUntil, t + 1 + Math.min(o.def.hitLightTicks, R.hitStunLightMaxTicks));
      this.emit(s, EventKind.Contact, Move.Special, dmg, Outcome.Hit, false);
    }
    if (o.hp === 0 && !o.ko) { o.ko = true; interrupt(o); o.action = Action.Ko; o.guard = Guard.Down; }
  }

  // ================================================================ duel-rules-9 test bed (pace block)

  /** Phase 0 timers of the pace actions (before the shared timers): homing ran out (punishable recovery), launch -> knockdown,
   * wall stun out of a launch -> knockdown, knockdown -> get-up (or a roll with the stick held), get-up -> free. */
  private paceTimers(s: number, f: FightFighter, t: number, P: FightPaceRules): void {
    if (f.action === Action.Homing && t >= f.actionUntil) {
      f.action = Action.Recovery; f.actionUntil = t + P.homingPunishTicks; f.lastReadyTick = f.actionUntil; f.punishableUntil = f.actionUntil;
      f.stepKind = Loco.Still; f.stepElapsed = 0; f.stepTicks = 0; f.stepTotal = 0;
      this.emit(s, EventKind.Contact, Move.Charge, 0, Outcome.Whiffed);
    } else if ((f.action === Action.Launched || (f.action === Action.Stun && f.paceWall)) && t >= f.actionUntil) {
      f.action = Action.Knockdown; f.actionUntil = t + P.knockdownTicks; f.paceStart = t; f.paceWall = false; f.paceJuggle = 0;
      this.emit(s, EventKind.Knockdown, Move.None, P.knockdownTicks);
    } else if (f.action === Action.Knockdown && t >= f.actionUntil) {
      const roll = f.moveX !== 0 || f.moveZ !== 0;
      f.action = Action.GetUp; f.paceStart = t; f.paceInvulnUntil = t + P.getupInvulnTicks; f.stepElapsed = 0; f.stepForced = false;
      if (roll) {
        const [rx, rz] = unit(f.moveX, f.moveZ, s);
        f.stepKind = Loco.Roll; f.stepDirX = rx; f.stepDirZ = rz; f.stepTotal = P.rollMm; f.stepTicks = P.rollTicks; f.actionUntil = t + P.rollTicks;
      } else { f.stepKind = Loco.Still; f.stepDirX = 0; f.stepDirZ = 0; f.stepTotal = 0; f.stepTicks = 0; f.actionUntil = t + P.getupTicks; }
      if (this.ko) f.paceInvulnUntil = f.actionUntil;   // duel-rules-10: no strike lands before he can guard or dodge again
      this.emit(s, EventKind.GetUp, Move.None, roll ? 1 : 0);
    } else if (f.action === Action.GetUp && t >= f.actionUntil) {
      f.action = Action.Idle; f.stepKind = Loco.Still; f.stepElapsed = 0; f.stepTicks = 0; f.stepTotal = 0; f.stepDirX = 0; f.stepDirZ = 0;
    }
  }

  /** A ground dash past dashCancelTick (or, dashOnly false, the fighter's own recovery after a hit when hitCancelDash is on). */
  private dashCancellable(f: FightFighter, t: number, dashOnly = false): boolean {
    const P = this.pace;
    if (!P || f.ko) return false;
    if (f.action === Action.Step && f.stepKind === Loco.Dash && t - f.paceStart >= P.dashCancelTick) return true;
    return !dashOnly && P.hitCancelDash !== 0 && f.action === Action.Recovery && t >= f.punishableUntil;
  }
  private endPaceAction(s: number, f: FightFighter, t: number, into: number): void {
    if (f.action === Action.Recovery) this.cancelRecovery(f, t);
    else { f.action = Action.Idle; f.actionUntil = t; f.stepKind = Loco.Still; f.stepElapsed = 0; f.stepTicks = 0; f.stepTotal = 0; f.stepDirX = 0; f.stepDirZ = 0; }
    this.emit(s, EventKind.DashCancel, Move.None, into);
  }

  /** DASH (press 9): a direction = the ground dash that way (world axes); 0,0 = the homing dash. */
  private startDash(s: number, sx: number, sz: number, rail: boolean): boolean {
    const f = this.F[s], P = this.pace!, t = this.tick;
    // S3: no homing in the DUEL phase: a neutral DASH is a forward dash straight at the rival (the close game)
    // duel-rules-10: nor at a staggered rival
    if (sx === 0 && sz === 0 && ((this.phaseRules && this.phase === PHASE_DUEL) || (this.ko && this.F[1 - s].action === Action.Stun))) { const o = this.F[1 - s]; sx = o.x - f.x; sz = o.z - f.z; if (sx === 0 && sz === 0) sx = s === 0 ? 1 : -1; }
    else if (sx === 0 && sz === 0) return this.startHoming(s, rail);
    const [dx, dz] = unit(sx, sz, s);
    this.spend(f, this.rail(P.costDashPm, rail));
    this.dodgeStart(f);
    f.action = Action.Step; f.actionUntil = t + P.dashTicks + P.dashRecoveryTicks; f.stepKind = Loco.Dash; f.stepDirX = dx; f.stepDirZ = dz;
    f.stepTotal = P.dashMm; f.stepTicks = P.dashTicks; f.stepElapsed = 0; f.stepForced = false; f.chainCount = 0; f.paceStart = t;
    clearBuffer(f);
    this.emit(s, EventKind.Dash, Move.None, 1);
    return true;
  }
  private startHoming(s: number, rail: boolean): boolean {
    const f = this.F[s], o = this.F[1 - s], P = this.pace!, t = this.tick;
    if (f.winded) { this.deny(s, Deny.Winded); return false; }
    this.spend(f, this.rail(P.costHomingPm, rail));
    const [ux, uz] = unit(o.x - f.x, o.z - f.z, s);
    f.action = Action.Homing; f.actionUntil = t + P.homingMaxTicks; f.paceStart = t; f.chainCount = 0;
    f.stepKind = Loco.HomingDash; f.stepDirX = ux; f.stepDirZ = uz; f.stepTicks = P.homingMaxTicks; f.stepTotal = P.homingMmPerTick * P.homingMaxTicks;
    f.stepElapsed = 0; f.stepForced = false;
    clearBuffer(f);
    this.emit(s, EventKind.Homing, Move.Charge, P.homingMaxTicks);
    return true;
  }
  /** Phase 1b: a homing dash within chargeReachMm turns into the Charge, contact next tick (the shared contact rules resolve it). */
  private homingContact(s: number, t: number): void {
    const f = this.F[s], o = this.F[1 - s];
    if (f.ko || f.action !== Action.Homing) return;
    if (this.ko && t - f.paceStart < this.tempo!.lightTelegraphTicks - 1) return;   // duel-rules-10: never sooner than a LIGHT lands
    if (dist(o.x - f.x, o.z - f.z) > this.rules.chargeReachMm) return;
    const [ux, uz] = unit(o.x - f.x, o.z - f.z, s);
    f.stepKind = Loco.Still; f.stepElapsed = 0; f.stepTicks = 0; f.stepTotal = 0;
    f.retreatChain = 0; f.chainCount = 1; f.action = Action.Telegraph; f.atkMove = Move.Charge; f.atkStart = t; f.atkContact = t + 1;
    f.atkFacingX = ux; f.atkFacingZ = uz; f.atkCost = 0; f.atkTier = 0; f.atkCounter = t < f.counterWindowUntil; f.actionUntil = f.atkContact;
    f.paceHoming = true;
    this.telegraphStarts.push({ side: s, inReach: true });
    this.emit(s, EventKind.Telegraph, Move.Charge, f.atkContact);
    this.witness.count(s, EventKind.Telegraph); this.witness.charged(s);
  }
  /** A pushed fighter whose move this tick would leave the ring hits the wall: the push ends and it is stunned at least
   * wallStunTicks (a launched fighter then falls into the knockdown). Once per push. */
  private wallStun(s: number, t: number, P: FightPaceRules): void {
    const f = this.F[s], radius = this.rules.ringRadiusMm - f.def.radiusMm;
    if (f.ko || dist(f.x, f.z) <= radius || !(f.action === Action.Stun || f.action === Action.Launched)) return;
    f.pushTicks = 0; f.pushElapsed = 0; f.pushTotal = 0; f.pushDirX = 0; f.pushDirZ = 0;
    if (f.action === Action.Launched) { f.action = Action.Stun; f.actionUntil = t + 1 + P.wallStunTicks; f.paceWall = true; }
    else f.actionUntil = Math.max(f.actionUntil, t + 1 + P.wallStunTicks);
    this.emit(s, EventKind.WallStun, Move.None, P.wallStunTicks);
  }

  // ================================================================ S4 jumps (jump block)

  /** Phase 0 timers of a jump: the squat ends (take-off: the air ticks start next tick), the landing ends (free). */
  private jumpTimers(s: number, f: FightFighter, t: number, J: FightJumpRules): void {
    if (f.action !== Action.Jump) return;
    if (f.jumpStage === JumpStage.Squat && t >= f.actionUntil) {
      f.jumpStage = JumpStage.Air; f.jumpClock = 0; f.jumpH = 0; f.actionUntil = t + J.jumpTicks;
      this.emit(s, EventKind.Jump, Move.None, 1);
    } else if (f.jumpStage === JumpStage.Land && t >= f.actionUntil) {
      f.action = Action.Idle; clearJump(f);
    }
  }
  /** JUMP (press 10): the drift along stepX/stepZ (world axes; 0,0 = straight up). The squat first (jumpSquatTicks), then the air. */
  private startJump(s: number, sx: number, sz: number, rail: boolean): boolean {
    const f = this.F[s], J = this.jump!, t = this.tick;
    this.spend(f, this.rail(J.costJumpPm, rail));
    const [dx, dz] = sx === 0 && sz === 0 ? [0, 0] : unit(sx, sz, s);
    f.action = Action.Jump; f.jumpStage = J.jumpSquatTicks > 0 ? JumpStage.Squat : JumpStage.Air; f.jumpClock = 0; f.jumpH = 0; f.jumpDirX = dx; f.jumpDirZ = dz;
    f.jumpAirDash = false; f.jumpDive = false; f.jumpH0 = 0; f.actionUntil = t + (J.jumpSquatTicks > 0 ? J.jumpSquatTicks : J.jumpTicks);
    f.stepKind = Loco.Still; f.stepElapsed = 0; f.stepTicks = 0; f.stepTotal = 0; f.stepDirX = 0; f.stepDirZ = 0; f.stepForced = false;
    f.chainCount = 0; f.paceStart = t; f.retreatChain = 0;
    clearBuffer(f);
    this.emit(s, EventKind.Jump, Move.None, 0);
    if (J.jumpSquatTicks === 0) this.emit(s, EventKind.Jump, Move.None, 1);
    return true;
  }
  /** DASH in the air (once per jump): airDashMm over airDashTicks along stepX/stepZ (0,0 = at the rival), the height held. */
  private startAirDash(s: number, sx: number, sz: number, rail: boolean): void {
    const f = this.F[s], o = this.F[1 - s], J = this.jump!;
    this.spend(f, this.rail(J.costAirDashPm, rail));
    const [dx, dz] = sx === 0 && sz === 0 ? unit(o.x - f.x, o.z - f.z, s) : unit(sx, sz, s);
    f.jumpStage = JumpStage.AirDash; f.jumpAirDash = true;
    f.stepKind = Loco.AirDash; f.stepDirX = dx; f.stepDirZ = dz; f.stepTotal = J.airDashMm; f.stepTicks = J.airDashTicks; f.stepElapsed = 0; f.stepForced = false;
    this.emit(s, EventKind.AirDash, Move.None, J.airDashMm);
  }
  /** HEAVY in the air: the dive strike (a Heavy, its wind-up the way down over diveTicks; startStrike reads jumpDive). */
  private startDive(s: number, rail: boolean): void {
    const f = this.F[s];
    const h = f.jumpH;
    f.jumpDive = true; f.jumpH0 = h;
    f.stepKind = Loco.Still; f.stepElapsed = 0; f.stepTicks = 0; f.stepTotal = 0; f.stepDirX = 0; f.stepDirZ = 0;
    f.action = Action.Idle;   // startStrike takes it from here (Telegraph)
    this.startStrike(s, Move.Heavy, 0, rail);
    f.jumpStage = JumpStage.Dive;
    this.emit(s, EventKind.Dive, Move.Heavy, h);
  }

  // ================================================================ duel-rules-10 (ko block)

  /** The shock a fighter can take before it is ROCKED: chinPm x its row x (chinHpFloorPm .. 1000 by the health left) x what earlier rocks
   * left of it; after overheatStartTicks every chin melts. */
  koChin(o: FightFighter, K: FightKoRules): number {
    const hpPm = K.chinHpFloorPm + div((1000 - K.chinHpFloorPm) * o.hp, o.maxHp);
    let chin = mulDiv(mulDiv(mulDiv(K.chinPm, o.row.chinPm, 1000), hpPm, 1000), o.chinMulPm, 1000);
    if (this.tick > K.overheatStartTicks) chin = mulDiv(chin, Math.max(0, 1000 - div((this.tick - K.overheatStartTicks) * K.overheatPmPerSec, 30)), 1000);
    return Math.max(1, chin);
  }
  /** A clean hit on a tired or rocked target hurts more (as far as its row lets it). */
  private koExpose(dmg: number, m: FightMove, o: FightFighter, t: number, K: FightKoRules): number {
    const soft = (pm: number) => 1000 + mulDiv(pm - 1000, o.row.takePm, 1000);
    if (o.winded || o.sta === 0) dmg = mulDiv(dmg, soft(K.exposeWindedPm), 1000);
    else if (o.sta < this.rules.breakLinePm) dmg = mulDiv(dmg, soft(K.exposeGassedPm), 1000);
    if (t < o.rockedUntil && lightClass(m)) dmg = mulDiv(dmg, soft(K.rockedDamagePm), 1000);
    return dmg;
  }
  private koTimers(s: number, f: FightFighter, t: number, K: FightKoRules): void {
    if (f.rockedUntil > 0 && t >= f.rockedUntil) this.koRelease(s, f, K, RockEndHow.Time);
    if (f.rockedUntil === 0 && f.shock > 0 && t - f.shockAt >= K.shockDecayDelayTicks) {
      f.shockAcc += K.shockDecayPerSec;
      f.shock = Math.max(0, f.shock - div(f.shockAcc, 30)); f.shockAcc %= 30;
    }
  }
  /** ROCKED ends: the shock is gone and the fighter has its breath back (all of its tank after a PARRY or a SLIP). */
  private koRelease(s: number, f: FightFighter, K: FightKoRules, how: number): void {
    if (f.rockedUntil === 0 || f.ko) return;
    f.rockedUntil = 0; f.shock = 0; f.shockAcc = 0;
    const to = mulDiv(f.staMax, how === RockEndHow.Time ? K.rebootPm : K.rebootEscapePm, 1000);
    if (f.sta < to) { f.sta = to; f.winded = false; f.guardLocked = false; }
    this.emit(s, EventKind.RockEnd, Move.None, how);
  }
  /** After a clean hit (its damage already taken): the finish on a rocked target, the flash on a winded one, else shock and maybe ROCKED. */
  private koHit(c: Contact, f: FightFighter, o: FightFighter, t: number, K: FightKoRules): void {
    if (o.hp === 0) { if (this.koBy === KoBy.None) this.koBy = KoBy.Damage; return; }
    const light = lightClass(c.move);
    if (t < o.rockedUntil) {
      // only a wind-up that began after the rock finishes (the rocked fighter always had the whole of it in front of him), and only a clean
      // hit: a guard that breaks took it, he is staggered
      if (!light && c.outcome === Outcome.Hit && c.atkStart! > o.rockStart) { o.hp = 0; this.koBy = KoBy.Finish; this.emit(c.side, EventKind.KoBlow, c.move, KoBlowKind.Finish); }
      else if (light) o.rockedUntil = Math.min(o.rockedUntil + K.rockedLightExtendTicks, o.rockStart + 1 + K.rockStunTicks + K.rockedTicks + K.rockedMaxExtendTicks);
      return;
    }
    if (K.flashWinded !== 0 && o.row.flashProof === 0 && c.counter && !light && c.windedAtHit) {
      o.hp = 0; this.koBy = KoBy.Flash; this.emit(c.side, EventKind.KoBlow, c.move, KoBlowKind.Flash); return;
    }
    const share = div(c.damage * 1000, o.maxHp);
    o.shock += mulDiv(mulDiv(share, light ? K.shockLightPm : K.shockHeavyPm, 1000), f.row.powerPm, 1000); o.shockAt = t; o.shockAcc = 0;
    if (o.shock < this.koChin(o, K)) return;
    o.rockStart = t; o.rockedUntil = t + 1 + K.rockStunTicks + K.rockedTicks; o.rocks++;
    o.chinMulPm = mulDiv(o.chinMulPm, 1000 - K.chinRockLossPm, 1000);
    c.rock = true; c.launch = false; c.hard = true;   // a rocking hit staggers, it never launches
    this.emit(1 - c.side, EventKind.Rocked, c.move, o.rocks);
  }

  // ================================================================ 6a. guard drain (duel-rules-7)

  private guardDrain(s: number, t: number, drain: number): void {
    const f = this.F[s];
    if (f.ko || !(f.guard === Guard.Raising || f.guard === Guard.Up)) return;
    f.sta = Math.max(0, f.sta - drain); f.regenBlockedUntil = t + this.rules.regenDelayTicks; f.regenAcc = 0;
    if (f.sta === 0 && this.tempo?.stamina) f.winded = true;   // duel-rules-8
    if (f.sta === 0) { f.guard = Guard.Down; f.guardLocked = true; this.emit(s, EventKind.GuardLower, Move.None, 1); }
  }
  /** duel-rules-7: side s's active fighter's guard is locked down by exhaustion (always false without the guard block). */
  guardLocked(s: number): boolean { return this.F[s].guardLocked; }
  /** duel-rules-8: side s's active fighter is winded (always false without the stamina block). */
  winded(s: number): boolean { return this.F[s].winded; }

  // ================================================================ 6. regen

  private regen(s: number, t: number): void {
    const R = this.rules, f = this.F[s];
    const most = this.ko ? f.staMax : 1000;   // duel-rules-10: regen stops at the tank
    if (f.ko || t < f.regenBlockedUntil || f.sta >= most) return;
    // #72.65 (1): no regen while retreating / chased (duel-rules-10: for at most chaseNoRegenTicks)
    if (this.chaseState && this.chaseState[s].tagged && (!this.ko || t - this.chaseState[s].retreatStart < this.ko.chaseNoRegenTicks)) return;
    let rate: number;
    if (f.inBreak) rate = t - f.breakStart < R.breakRegenDelayTicks ? 0 : R.regenBreakPmPerSec;
    else switch (f.state) {
      case State.OutOfRange: rate = R.regenOutPmPerSec; break;
      case State.EdgeOfRange: rate = R.regenEdgePmPerSec; break;
      case State.Exchange: rate = R.regenExchangePmPerSec; break;
      case State.CloseRange: rate = R.regenClosePmPerSec; break;
      default: rate = R.regenBreakPmPerSec; break;
    }
    // duel-rules-8: a winded fighter regenerates at least windRegenPmPerSec (the regen delay and the chased rule above still apply)
    if (f.winded && this.tempo?.stamina) rate = Math.max(rate, this.tempo.stamina.windRegenPmPerSec);
    if (rate === 0) return;
    const mult = f.guard === Guard.Raising || f.guard === Guard.Up ? R.guardRegenPm : 1000;
    const acc = f.regenAcc + rate * mult;
    const gain = div(acc, 30000); f.regenAcc = acc % 30000;
    f.sta = Math.min(most, f.sta + gain);
  }

  // ================================================================ 8. pair state

  private updatePair(t: number, count: boolean): void {
    const R = this.rules;
    this.distanceMm = dist(this.F[1].x - this.F[0].x, this.F[1].z - this.F[0].z);
    if (count && this.exchangeActive && t - Math.max(this.lastTelegraphTick, this.lastContactTick) >= R.exchangeGapTicks) {
      this.exchangeActive = false; const len = t - this.exchangeStartTick;
      if (this.exchangePresses >= R.exchangeMinPresses) { this.emit(0, EventKind.ExchangeEnd, Move.None, len); this.witness.exchangeEnded(len); }
      else { this.emit(0, EventKind.ProbeEnd, Move.None, len); this.witness.probeEnded(len); }
    }
    if (count && this.exchangeActive && !this.railFired && t - this.exchangeStartTick >= R.railTicks) {
      this.railFired = true; this.emit(0, EventKind.Rail, Move.None, t - this.exchangeStartTick); this.witness.railFired();
    }
    this.pairState = this.distanceMm <= R.closeRangeMm ? State.CloseRange : this.exchangeActive ? State.Exchange
      : this.distanceMm <= this.rangeRMm + R.edgeBandMm ? State.EdgeOfRange : State.OutOfRange;
    for (let s = 0; s < 2; s++) {
      const f = this.F[s];
      if (count && f.inBreak && !f.ko) {
        const age = t - f.breakStart;
        if (t >= f.breakUntil || (age >= R.breakMinTicks && this.distanceMm > this.rangeRMm + R.edgeBandMm)) {
          f.inBreak = false; f.breakForced = false;
          this.emit(s, EventKind.BreakEnd, Move.None, age); this.witness.breakEnded(s, age);
        }
      }
      f.state = f.inBreak ? State.Break : this.pairState;
      if (count) this.witness.sample(f.state, f.sta, R.breakLinePm, s, t);
    }
  }

  // ================================================================ fight-chase-1 tags (#72.65)

  /** True while `side`'s fielded bot is a tagged runner (always false with the chase rules off). */
  tagged(side: number): boolean { return this.chaseState !== null && this.chaseState[side].tagged; }

  private startTag(s: number, t: number): void {
    const cs = this.chaseState![s];
    cs.tagged = true; cs.retreatStart = t; cs.chasedAt = t; cs.escapedThisRetreat = false; cs.retreats++; this.F[s].retreatChain++;
    cs.retreatReadyAt = t + this.chase!.retreatCooldownTicks;
    this.emit(s, EventKind.Retreat, Move.None, cs.retreatReadyAt);
  }

  private endTag(s: number, reason: number): void {
    const cs = this.chaseState![s];
    if (!cs.tagged) return;
    cs.tagged = false; cs.escapedThisRetreat = false;
    this.emit(s, EventKind.ChaseEnd, Move.None, reason);
  }

  /** After the pair update (FightCore.ChaseTags): the opponent advancing keeps a tag alive; turning to fight, CLOSE, a KO, or
   * (retreat motion over) no advance for chaseLapseTicks ends it. The start tick never ends it. */
  private chaseTags(t: number): void {
    for (let s = 0; s < 2; s++) {
      const cs = this.chaseState![s]; if (!cs.tagged) continue;
      const f = this.F[s], o = this.F[1 - s];
      if (o.loco === Loco.Forward || o.loco === Loco.ForwardJump || o.loco === Loco.Lunge) cs.chasedAt = t;
      if (f.ko) { this.endTag(s, ChaseEnd.Ko); continue; }
      if (t === cs.retreatStart) continue;
      const turned = f.action === Action.Telegraph || f.action === Action.Shove || f.guard === Guard.Raising || f.guard === Guard.Up
        || f.loco === Loco.Forward || f.loco === Loco.ForwardJump;
      if (turned) { this.endTag(s, ChaseEnd.Turned); continue; }
      if (this.distanceMm <= this.rules.closeRangeMm) { this.endTag(s, ChaseEnd.Closed); continue; }
      const moving = f.action === Action.Escape || (f.inBreak && !f.breakForced);
      if (!moving && t - cs.chasedAt >= this.chase!.chaseLapseTicks) this.endTag(s, ChaseEnd.Lapsed);
    }
  }

  // ================================================================ duel-rules-5 attributes (#72.77 / #72.78)

  /** Side s's SPEED edge over the fielded opponent, -1000..1000 per-mille (0 when both are 0). */
  speedEdge(s: number): number { return attrEdge(this.F[s].def.speed ?? 0, this.F[1 - s].def.speed ?? 0); }
  specialEdge(s: number): number { return attrEdge(this.F[s].def.special ?? 0, this.F[1 - s].def.special ?? 0); }
  private chainBlocked(f: FightFighter): boolean { return this.attrs !== null && this.attrs.retreatChainMax > 0 && f.retreatChain >= this.attrs.retreatChainMax; }

  private addSync(f: FightFighter, s: number, gain: number, pm: number): void {
    const R = this.rules;
    if (!this.attrs) { f.sync = Math.min(R.maxSync, f.sync + mulDiv(gain, pm, 1000)); return; }
    const milli = div(gain * pm * syncMul(this.attrs, this.specialEdge(s)), 1000) + f.syncAcc;
    this.syncMilliGained[s] += milli - f.syncAcc;
    f.sync = Math.min(R.maxSync, f.sync + div(milli, 1000)); f.syncAcc = milli % 1000;
  }

  /** Seeded, stateless evade roll: hash(seed word, attacker side, attacker's roll index). Only eligible strikes consume an index. */
  private evadeRoll(s: number, m: FightMove, counter: boolean): boolean {
    const f = this.F[s], o = this.F[1 - s], A = this.attrs!;
    if (counter || (m === Move.Special && A.evadeSpecials === 0)) return false;
    const free = o.action === Action.Idle || (o.action === Action.Step && !o.stepForced);
    const wide = A.evadeWide !== 0 && (o.action === Action.Recovery || o.action === Action.FeintRecovery || o.action === Action.Shove);
    if (!free && !wide) return false;
    const chance = evadeChance(A, this.speedEdge(1 - s));
    if (chance <= 0) return false;
    const roll = rollPm(this.evadeWordV, s, f.evadeRolls++);
    return roll < chance;
  }

  private emit(side: number, kind: FightEventKind, move: FightMove, value: number, outcome: FightOutcome = Outcome.Hit, counter = false): void {
    if (this.recordEvents) this.events.push({ tick: this.tick, side, kind, move, value, outcome, counter });
  }

  // ================================================================ 10. hash

  /**
   * Canonical state bytes (FightCore.StateBytes): ASCII "duel-sim-3", rules hash (32 B), seed (32 B), then int32 LE: tick,
   * exchange active, exchange start, last in-reach telegraph, last contact, exchange presses, rail fired, pair state, distance,
   * R, winner, ended; per side: active, swap lockout, switches, forced swaps, target pick, rng state, rng draws; then every
   * roster member in rules array order (STATE_FIGHTER_FIELDS).
   */
  stateBytes(): Uint8Array {
    const w = new Int32Writer(1024).ascii(this.ko ? SIM_VERSION_9 : this.pace ? SIM_VERSION_8 : this.tempo?.stamina ? SIM_VERSION_7 : this.tempo?.guard ? SIM_VERSION_6 : this.tempo ? SIM_VERSION_5 : this.attrs ? SIM_VERSION_4 : 'duel-sim-3').bytes(this.rulesHashB).bytes(this.seed);
    w.int(this.tick).int(B(this.exchangeActive)).int(this.exchangeStartTick).int(this.lastTelegraphTick).int(this.lastContactTick)
      .int(this.exchangePresses).int(B(this.railFired)).int(this.pairState).int(this.distanceMm).int(this.rangeRMm).int(this.winner).int(B(this.ended));
    for (let s = 0; s < 2; s++) {
      w.int(this.active[s]).int(this.swapLockedUntil[s]).int(this.switches[s]).int(this.forcedSwaps[s]).int(this.targetPick[s])
        .int(this.rng[s].state).int(this.rng[s].draws);
    }
    const cursor = [0, 0];
    for (const d of this.rules.fighters) {
      const m = this.roster[d.side][cursor[d.side]++]; writeFighter(w, m);
      if (this.attrs) w.int(m.syncAcc).int(m.evadeRolls).int(m.retreatChain);
    }
    // fight-chase-1: only with the chase rules on (off = today's bytes exactly): 'fight-chase-1', the rules, then side 0, side 1
    if (this.chase) {
      w.ascii('fight-chase-1');
      for (const k of CHASE_KEYS) w.int(this.chase[k]);
      for (const cs of this.chaseState!) writeChaseSide(w, cs);
    }
    // duel-rules-5: 'fight-attrs-1' + the attrs block after the chase tail (off = the duel-rules-3/-4 bytes exactly)
    if (this.attrs) { w.ascii('fight-attrs-1'); for (const k of ATTR_KEYS) w.int(this.attrs[k]); }
    // duel-rules-6: 'fight-tempo-1' + the tempo block after the attrs tail (off = the duel-rules-3/-4/-5 bytes exactly)
    if (this.tempo) { w.ascii('fight-tempo-1'); for (const k of TEMPO_KEYS) w.int(this.tempo[k]); }
    // duel-rules-7: 'fight-guard-1' + the guard block + every roster member's guardLocked in rules array order (off = rules-6 bytes)
    if (this.tempo?.guard) {
      w.ascii('fight-guard-1'); for (const k of GUARD_KEYS) w.int(this.tempo.guard[k]);
      const cur = [0, 0];
      for (const d of this.rules.fighters) w.int(B(this.roster[d.side][cur[d.side]++].guardLocked));
    }
    // duel-rules-8: 'fight-stamina-1' + the stamina block + every roster member's winded in rules array order (off = rules-7 bytes)
    if (this.tempo?.stamina) {
      w.ascii('fight-stamina-1'); for (const k of STAMINA_KEYS) w.int(this.tempo.stamina[k]);
      const cur = [0, 0];
      for (const d of this.rules.fighters) w.int(B(this.roster[d.side][cur[d.side]++].winded));
    }
    // duel-rules-9 test bed: 'fight-pace-1' + the pace block + every roster member's FIGHTER_PACE_FIELDS in rules array order (off = rules-8 bytes)
    if (this.pace) {
      w.ascii('fight-pace-1'); for (const k of PACE_KEYS) w.int(this.pace[k]);
      const cur = [0, 0];
      for (const d of this.rules.fighters) {
        const m = this.roster[d.side][cur[d.side]++];
        w.int(m.paceSpeedPm).int(m.paceDirX).int(m.paceDirZ).int(m.paceStart).int(B(m.paceHoming)).int(m.paceJuggle).int(B(m.paceWall)).int(m.paceInvulnUntil);
      }
    }
    // Signature Specials: 'fight-sig-1' + every roster member's FIGHTER_SIG_FIELDS in rules array order (off = the rules-9 bytes)
    if (this.sig) {
      w.ascii('fight-sig-1');
      const cur = [0, 0];
      for (const d of this.rules.fighters) { const m = this.roster[d.side][cur[d.side]++]; w.int(B(m.sigActive)).int(m.sigArmorLeft).int(m.sigSecondAt).int(m.sigSecondDmg); }
    }
    // S3 phases: 'fight-phase-1' + the phase block + phase, meter, anti-stall clock (off = the bytes as before)
    if (this.phaseRules) { w.ascii('fight-phase-1'); for (const k of PHASE_KEYS) w.int(this.phaseRules[k]); w.int(this.phase).int(this.phaseMeter).int(this.phaseHitTick).int(this.phaseSpecials); }
    // S4 jumps: 'fight-jump-1' + the jump block + every roster member's FIGHTER_JUMP_FIELDS in rules array order (height included; off
    // = the bytes as before)
    if (this.jump) {
      w.ascii('fight-jump-1'); for (const k of JUMP_KEYS) w.int(this.jump[k]);
      const cur = [0, 0];
      for (const d of this.rules.fighters) {
        const m = this.roster[d.side][cur[d.side]++];
        w.int(m.jumpStage).int(m.jumpClock).int(m.jumpH).int(m.jumpDirX).int(m.jumpDirZ).int(B(m.jumpAirDash)).int(B(m.jumpDive)).int(m.jumpH0);
      }
    }
    // duel-rules-10: 'fight-ko-1' + the ko block + koBy, then every roster member's row and KO_FIGHTER_FIELDS in rules array order (off =
    // the rules-9 bytes)
    if (this.ko) {
      w.ascii('fight-ko-1'); for (const k of KO_KEYS) w.int(this.ko[k]);
      w.int(this.koBy);
      const cur = [0, 0];
      for (const d of this.rules.fighters) {
        const m = this.roster[d.side][cur[d.side]++];
        for (const k of KO_ROW_KEYS) w.int(m.row[k]);
        w.int(m.shock).int(m.shockAt).int(m.shockAcc).int(m.rockedUntil).int(m.rockStart).int(m.rocks).int(m.chinMulPm).int(m.staMax).int(m.staMaxAcc)
          .int(m.guardDownSince).int(B(m.parryFresh)).int(m.stepStart).int(B(m.slipFresh));
      }
    }
    return w.done();
  }
  stateHash(): string { return hex(sha256(this.stateBytes())); }
}

/** WriteFighter field order (names for the diff tool; each is one int32). */
export const STATE_FIGHTER_FIELDS = [
  'x', 'z', 'hp', 'sta', 'sync', 'regenAcc', 'regenBlockedUntil', 'action', 'actionUntil',
  'atkMove', 'atkStart', 'atkContact', 'atkFacingX', 'atkFacingZ', 'atkCost', 'atkTier', 'atkCounter', 'punishableUntil',
  'guard', 'guardInput', 'guardEdgeTick', 'guardRaiseStart', 'guardLowerUntil', 'counterWindowUntil', 'chainCount', 'lastReadyTick',
  'bufPress', 'bufStepX', 'bufStepZ', 'bufTier', 'bufExpiry', 'moveX', 'moveZ', 'moveAcc',
  'stepKind', 'stepDirX', 'stepDirZ', 'stepTotal', 'stepTicks', 'stepElapsed', 'stepForced',
  'pushDirX', 'pushDirZ', 'pushTotal', 'pushTicks', 'pushElapsed',
  'inBreak', 'breakForced', 'backstepPending', 'breakStart', 'breakUntil', 'lastSelfMoveTick', 'ko', 'loco', 'state', 'shieldUntil',
  'escStart',
] as const;
export const STATE_HEADER_FIELDS = ['tick', 'exchangeActive', 'exchangeStartTick', 'lastTelegraphTick', 'lastContactTick', 'exchangePresses',
  'railFired', 'pairState', 'distanceMm', 'rangeRMm', 'winner', 'ended'] as const;
export const STATE_SIDE_FIELDS = ['active', 'swapLockedUntil', 'switches', 'forcedSwaps', 'targetPick', 'rngState', 'rngDraws'] as const;
/** Signature Specials: the per-member int32s of the 'fight-sig-1' tail. */
export const FIGHTER_SIG_FIELDS = ['sigActive', 'sigArmorLeft', 'sigSecondAt', 'sigSecondDmg'] as const;
/** S4 jumps: the per-member int32s of the 'fight-jump-1' tail. */
export const FIGHTER_JUMP_FIELDS = ['jumpStage', 'jumpClock', 'jumpH', 'jumpDirX', 'jumpDirZ', 'jumpAirDash', 'jumpDive', 'jumpH0'] as const;
/** duel-rules-10: the per-member int32s of the 'fight-ko-1' tail (after the member's KO_ROW_KEYS). */
export const KO_FIGHTER_FIELDS = ['shock', 'shockAt', 'shockAcc', 'rockedUntil', 'rockStart', 'rocks', 'chinMulPm', 'staMax', 'staMaxAcc', 'guardDownSince',
  'parryFresh', 'stepStart', 'slipFresh'] as const;
/** duel-sim-8 (rules-9 test bed): the per-member int32s of the 'fight-pace-1' tail. */
export const FIGHTER_PACE_FIELDS = ['paceSpeedPm', 'paceDirX', 'paceDirZ', 'paceStart', 'paceHoming', 'paceJuggle', 'paceWall', 'paceInvulnUntil'] as const;
/** duel-sim-4 (rules-5): the three extra int32s written after each member's STATE_FIGHTER_FIELDS. */
export const STATE_FIGHTER_FIELDS_4 = ['syncAcc', 'evadeRolls', 'retreatChain'] as const;

function writeFighter(w: Int32Writer, f: FightFighter): void {
  w.int(f.x).int(f.z).int(f.hp).int(f.sta).int(f.sync).int(f.regenAcc).int(f.regenBlockedUntil).int(f.action).int(f.actionUntil)
    .int(f.atkMove).int(f.atkStart).int(f.atkContact).int(f.atkFacingX).int(f.atkFacingZ).int(f.atkCost).int(f.atkTier).int(B(f.atkCounter)).int(f.punishableUntil)
    .int(f.guard).int(B(f.guardInput)).int(f.guardEdgeTick).int(f.guardRaiseStart).int(f.guardLowerUntil).int(f.counterWindowUntil).int(f.chainCount).int(f.lastReadyTick)
    .int(f.bufPress).int(f.bufStepX).int(f.bufStepZ).int(f.bufTier).int(f.bufExpiry).int(f.moveX).int(f.moveZ).int(f.moveAcc)
    .int(f.stepKind).int(f.stepDirX).int(f.stepDirZ).int(f.stepTotal).int(f.stepTicks).int(f.stepElapsed).int(B(f.stepForced))
    .int(f.pushDirX).int(f.pushDirZ).int(f.pushTotal).int(f.pushTicks).int(f.pushElapsed)
    .int(B(f.inBreak)).int(B(f.breakForced)).int(B(f.backstepPending)).int(f.breakStart).int(f.breakUntil).int(f.lastSelfMoveTick).int(B(f.ko)).int(f.loco).int(f.state).int(f.shieldUntil)
    .int(f.escStart);
}

function writeChaseSide(w: Int32Writer, cs: FightChaseSide): void {
  w.int(B(cs.tagged)).int(cs.retreatStart).int(cs.retreatReadyAt).int(cs.chasedAt).int(cs.drainAcc).int(B(cs.escapedThisRetreat))
    .int(cs.caught).int(cs.retreats).int(cs.ringStops).int(cs.ringStopTick);
}

function clamp127(v: number): number { return v < -127 ? -127 : v > 127 ? 127 : v; }

function clearBuffer(f: FightFighter): void { f.bufPress = Press.None; f.bufStepX = 0; f.bufStepZ = 0; f.bufTier = 0; f.bufExpiry = -1; }

function moveOf(p: FightPress): FightMove {
  return p === Press.Light ? Move.Light : p === Press.Heavy ? Move.Heavy : p === Press.Special ? Move.Special : Move.None;
}
function lightClass(m: FightMove): boolean { return m === Move.Light || m === Move.Charge; }
function lands(c: Contact): boolean { return c.outcome === Outcome.Hit || c.outcome === Outcome.GuardBreak; }

/** r3 HP scale (FightCore.MeanLightsToKoMilli): the roster-average count (x1000) of clean lights to KO each member at its issued
 * HP, hit by the opposing side's mean attack (light scale, own defense; at least 1 per hit). Rules-array order, truncating. */
export function meanLightsToKoMilli(r: FightRules): number {
  const atkSum = [0, 0], n = [0, 0];
  for (const d of r.fighters) { atkSum[d.side] += d.attack; n[d.side]++; }
  let sum = 0, count = 0;
  for (const d of r.fighters) {
    const oppAtk = div(atkSum[1 - d.side], Math.max(1, n[1 - d.side]));
    let dmg = mulDiv(mulDiv(oppAtk, r.scaleLightPm, 1000), 100, 100 + d.defense);
    if (dmg < 1) dmg = 1;
    sum += div(d.maxHp * 1000, dmg); count++;
  }
  return Math.max(1, div(sum, Math.max(1, count)));
}

/** r3 FightCore.TownHp: a fight HP back in issued (town) units for the settle; 0 stays 0, standing >= 1, full stays full. */
export function townHp(m: FightFighter): number {
  if (m.hp <= 0) return 0;
  if (m.hp >= m.maxHp) return m.def.maxHp;
  return Math.max(1, div(m.hp * m.def.maxHp, m.maxHp));
}

/** Unit vector (length 1024, truncated); a zero delta faces side 0 to +X and side 1 to -X. */
function unit(dx: number, dz: number, side: number): [number, number] {
  const len = dist(dx, dz);
  if (len === 0) return [side === 0 ? 1024 : -1024, 0];
  return [div(dx * 1024, len), div(dz * 1024, len)];
}

function profile(dir: number, total: number, k: number, ticks: number): number { return div(dir * total * k, ticks * 1024); }

function push(f: FightFighter, ux: number, uz: number, total: number, ticks: number): void {
  f.pushDirX = ux; f.pushDirZ = uz; f.pushTotal = total; f.pushTicks = ticks; f.pushElapsed = 0;
}

function interrupt(o: FightFighter): void {
  o.atkMove = Move.None; o.atkStart = -1; o.atkContact = -1; o.atkCost = 0; o.atkTier = 0; o.atkCounter = false;
  o.stepKind = Loco.Still; o.stepElapsed = 0; o.stepTicks = 0; o.stepTotal = 0; o.stepDirX = 0; o.stepDirZ = 0; o.stepForced = false;
  o.chainCount = 0; clearBuffer(o);
  o.paceHoming = false;   // duel-rules-9 test bed field (hashed and read only with the pace block)
  o.sigActive = false; o.sigArmorLeft = 0;   // Signature Specials fields (hashed and read only with the sig block)
}

/** Clears everything but identity, position, HP, stamina, SYNC and KO. */
function bench(f: FightFighter): void {
  if (!f.ko) f.action = Action.Idle;
  f.actionUntil = 0; f.regenAcc = 0; f.regenBlockedUntil = 0;
  f.atkMove = Move.None; f.atkStart = -1; f.atkContact = -1; f.atkFacingX = 0; f.atkFacingZ = 0; f.atkCost = 0; f.atkTier = 0; f.atkCounter = false;
  f.punishableUntil = 0; f.guard = Guard.Down; f.guardInput = false; f.guardEdgeTick = -1; f.guardRaiseStart = -1; f.guardLowerUntil = 0;
  f.counterWindowUntil = 0; f.chainCount = 0; f.lastReadyTick = -1000; clearBuffer(f); f.moveX = 0; f.moveZ = 0; f.moveAcc = 0;
  f.stepKind = Loco.Still; f.stepDirX = 0; f.stepDirZ = 0; f.stepTotal = 0; f.stepTicks = 0; f.stepElapsed = 0; f.stepForced = false;
  f.pushDirX = 0; f.pushDirZ = 0; f.pushTotal = 0; f.pushTicks = 0; f.pushElapsed = 0;
  f.inBreak = false; f.breakForced = false; f.backstepPending = false; f.breakStart = -1; f.breakUntil = -1; f.lastSelfMoveTick = -1000; f.loco = Loco.Still; f.shieldUntil = 0; f.escStart = -1;
  // duel-rules-9 test bed fields (hashed and read only with the pace block)
  f.paceSpeedPm = 0; f.paceDirX = 0; f.paceDirZ = 0; f.paceStart = -1; f.paceHoming = false; f.paceJuggle = 0; f.paceWall = false; f.paceInvulnUntil = 0;
  f.sigActive = false; f.sigArmorLeft = 0; f.sigSecondAt = -1; f.sigSecondDmg = 0;
  clearJump(f);   // S4 jump fields (hashed and read only with the jump block)
  // duel-rules-10 (hashed and read only with the ko block): a benched Holobot keeps its tank, its rock count and its chin loss
  f.shock = 0; f.shockAt = -1000; f.shockAcc = 0; f.rockedUntil = 0; f.guardDownSince = 0; f.parryFresh = true; f.stepStart = -1000; f.slipFresh = false;
}
/** S4 jumps: the fighter is on the floor and in no jump. */
function clearJump(f: FightFighter): void {
  f.jumpStage = JumpStage.None; f.jumpClock = 0; f.jumpH = 0; f.jumpDirX = 0; f.jumpDirZ = 0; f.jumpAirDash = false; f.jumpDive = false; f.jumpH0 = 0;
}
