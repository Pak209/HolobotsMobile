import { logUnreadableFight, unreadableFight } from '../lib/unreadableFight';
import { pvpGiveBack } from '../lib/pvpDaily';
import { dailyWinsDoc, dailyWinsPath, rewards79Enabled, winsToday } from '../lib/rewards79';
import { battlefieldIssueMovement } from '../lib/battlefieldMovement';
import { battleIqEnabled, cpuStartSync, fightLearningAfterSettle, manualReadinessStart, momentumAfterForfeit, readinessStartEnabled } from '../lib/readinessFight';
import { fightRankForTier } from './fightReplayIssue';
// Dormant internal verification seam; no current callable or issuance routes here.
export { verifyRivalInputLog } from './rivalInputVerification';
import { DUEL_RECEIPT_SCHEMA, DUEL_MAX_ROUNDS, duelFighterFromCombatant, resolveDuel, validateDuelIntents, DuelReceipt } from '../lib/duelResolver';
import { bindGatheringRival, gatheringRivalRequest } from '../story/gatheringRival';
import { pilotRankAfterWin, PilotRankError } from '../account/pilotRank';
import { ActivityError, cupRefusal, expeditionOpen, leaseHolder } from '../lib/arenaActivity';
import {withRankHealingReward} from "../lib/rankHealingReward";
import { allyAfterZellVictory, bindZellLineup, meetZell, readZellStory, storyRequest, StoryRivalRecord, ZELL_STORY_SCHEMA, zellStoryView } from '../lib/zellStory';
import {fightReadySquad,issueVitals,requireLivingVitals,settleVitals,RIVAL_HEALTH_SCHEMA,HealthError,Vitals} from "../lib/rivalHealth";
import {commitVitals,effectiveVitals} from "../lib/autoHeal";
import { capAtIssue, cappedReceiptHeals, closedRunCeilings, closeRunWrites, DuelRunRecord, rivalSettleHp, rowHealDeltas, sweepDuelRun } from '../duels/duelRunLease';
import { onboardingAfterEvent, onboardingMentorActive } from '../lib/onboarding';
import { applyOnboardingMentor, isOnboardingMentorBattle } from './onboardingMentor';
import { randomBytes, randomInt } from 'node:crypto';
import { FIGHT_ATTRS_FLAG, FIGHT_CHASE_FLAG, FIGHT_INPUTS_CAPABILITY_FIELD, FIGHT_INPUTS_SCHEMA, FIGHT_LOG_FIELD, FIGHT_RECEIPT_FIELD, FIGHT_REPLAY_FLAG, FightReceiptWire, FightReplayIssueWire } from '../shared/fightReplayContract';
import { FightReplayError, FightReplayVerdict, verifyFightReplay } from '../sim/fight/replay';
import { buildFightReplayIssue, inputLogCombatant, withSignatureMove } from './fightReplayIssue';
import { liveMoveRanksFor } from '../lib/liveMoveRanks';
import { FIGHT_LOG_OMITTED_FIELD, ReplayValidation, replayDryRunLine, validateReplay } from '../sim/fight/validateReplay';
import { FieldValue, Firestore, Timestamp, Transaction } from 'firebase-admin/firestore';
import { firstRead, TxRead } from '../lib/txFirstRead';
import { atLegacyCap, LegacyPaid, legacyPaidBump, legacyPaidDoc, legacyPaidPath, legacyPayCapEnabled, PayoutWithheld, readLegacyPaidState } from '../lib/legacyPayoutCap';
import { readTravelSquad } from '../acquisition/captureOwnership';
import { applyPartBoosts, equippedPartBoosts, ledgerHealthAfterFight } from '../lib/partStats';
import { closeRivalBattleNoPay, RIVAL_SCHEMA_V3, RivalLiveSettle } from '../lib/rivalLadder';
import { FIRST_WIN_COLLECTION, firstWinAvailable, firstWinRecord, livePerformanceFromReceipt } from '../lib/liveWinRewards';
import { isLiveFightRulesAsk, rulesAskFlags } from '../lib/rules9Issue';
import { CALM_FIRST_DUEL_ASK, duelLessonUpdates, liveWinFloorMs, rules10Enabled, rules10Granted, rules10Input, rules10Refusal } from '../lib/rules10Issue';
import { RULES_SCHEMA_10 } from '../sim/fight/rules';
import { equippedSignatureFor, type SignatureMoveRow } from '../lib/signatureMoves';
import { FIGHT_STARTED_OPERATION, fightMarkReply, freeLeavesPath, keepsLeftFights, LEFT_BEFORE_FIGHT_CLOSED_BY, readLeftBeforeFight, ruleLeave, takeKeptFight, takesFightMark, type LeaveRuling } from '../lib/leftBeforeFight';
import { FightPlausibility } from '../sim/fight/plausibility';
import { TICK_HZ } from '../sim/fight/rules';
import { isRules10Id } from '../sim/fight/rules10';
import { rivalScalingEnabled } from '../lib/rivalScaling';
import { liveWinWaitMs } from '../lib/liveWinClock';
import { RIVAL_MIN_WIN_MS, issueRivalBattle, rivalLineupScaleFor, rivalReplyForVersion, openBattlesAfterIssue, openBattlesAfterSettle, readOpenBattles, RIVAL_BATTLE_CLEANUP_FIELD, RIVAL_OPEN_BATTLES_FIELD, RIVAL_BATTLE_ID, rivalBattleCleanupAtMs, RivalBattleRecord, readRivalLastSettled, requireRivalOffCooldown, rivalLastSettledAfterSettle, RIVAL_LAST_SETTLED_FIELD, RivalError, rivalStatus, settleRivalBattle, validateRivalCommand, PVP_ASYNC_SOURCE, IssueReply } from '../lib/rivalLadder';

/** pvp-daily-1: binds an issue to another player's frozen squad inside the issue transaction (reads first, then writes). Answers the seed of the fight this
 * opponent still has (pvpDaily.pvpGiveBack), if any. */
export type RivalIssueBinding = {
  bind: (tx: Transaction, r: { battle: RivalBattleRecord; reply: IssueReply; userUpdates: Record<string, unknown> }) => Promise<string | undefined>;
  /** Replay groundwork (item 8, HOLOCITY_PVP_REPLAY): 'dry_run' or 'gate' issues input-log to a duelInputs-capable client even
   * with the global replay flag off; only 'dry_run' marks the battle so its settle logs instead of refusing. */
  replay?: PvpReplayMode;
  /** Signature Specials: after bind, the ghost owner's equipped Signature per opponent holobotId (a real player's PvP ghost carries
   * its owner's move block on a duel-rules-9 issue). Absent / empty = no ghost moves (a seeded opponent). */
  ghostSignatures?: () => Readonly<Record<string, SignatureMoveRow>>;
};
export type PvpReplayMode = 'dry_run' | 'gate';
/** HOLOCITY_PVP_REPLAY: unset = pvp follows the rival flags exactly; 'dry_run' / 'gate' as above. */
export function pvpReplayMode(raw: string | undefined = process.env.HOLOCITY_PVP_REPLAY): PvpReplayMode | undefined {
  return raw === 'dry_run' || raw === 'gate' ? raw : undefined;
}

/**
 * DECISIONS #43 rival host. users/{uid} holds buddyUnits / rivalWins / rivalRewardDay
 * (rules: server-only). Issued battles live at rivalBattles/{uid}/battles/{battleId},
 * outside client-writable user subcollections (default-denied by the catch-all rule).
 * The uid always comes from authentication, so a foreign battleId never resolves.
 * Replies: rival-battle-2 when the request asks for it, else the deployed rival-battle-1 shape (#44).
 * Each battle also carries `expireAt` (Timestamp) for TTL cleanup; see RIVAL_BATTLE_TTL_GRACE_MS.
 * The parent doc rivalBattles/{uid} is the open-battle ledger (≤ RIVAL_MAX_OPEN_BATTLES entries), so the
 * cap is a point read, not a query.
 * rival-battle-3 (DECISIONS #53): issue snapshots the travel squad into the record and serves
 * playerCombatants; settle{fielded} awards Holobot XP in the same transaction (users/{uid}.holobots).
 * #53 amendment 1: a rival-battle-3 issue fields WOLF's battle stats at level 1 + 4t (lineupScale on the
 * record); rival-battle-1 / -2 issues keep the #43 baseline x statScale.
 */

/** active-lead-ko-1: the squad minus KO'd squad mates (the lead always stays; lib/rivalHealth.ts fightReadySquad). An unreadable
 * ledger keeps the whole squad so requireLivingVitals reports it as before. */
function fieldableSquad(profile: Record<string, unknown>, nowMs: number): string[] {
  const ids = squadIdsOf(profile);
  try { return fightReadySquad(profile, ids, nowMs); } catch { return ids; }
}
/** The travel squad ids for the player-side additions; [] when unreadable so v1/v2 rulings never depend on it. */
function squadIdsOf(profile: Record<string, unknown>): string[] {
  try {
    return readTravelSquad(profile).holobotIds;
  } catch {
    return [];
  }
}
/** Arena owns the shared health/activity lease until its host closes it, even past its deadline. */
function requireArenaClosed(raw: unknown): void {
  let open: boolean;
  try {
    open = leaseHolder(raw, undefined) !== null;
  } catch (error) {
    if (error instanceof ActivityError) throw new RivalError('unavailable');
    throw error;
  }
  if (open) throw new RivalError('activity_conflict', undefined, cupRefusal(raw));
}
/** The single account-parent lease read (Arena match OR duel-healing run), inside the issue transaction. */
async function requireLeaseFree(read: TxRead, db: Firestore, uid: string): Promise<void> {
  if(expeditionOpen((await read(db.doc(`holoZoneRuns/${uid}`))).data()))throw new RivalError('activity_conflict');
  const arena = (await read(db.doc(`arenaMatches/${uid}`))).data(), duel = (await read(db.doc(`duelHealingRuns/${uid}`))).data();
  let holder: 'arena' | 'duel' | null;
  try {
    holder = leaseHolder(arena, duel);
  } catch (error) {
    if (error instanceof ActivityError) throw new RivalError('unavailable');
    throw error;
  }
  if (holder === 'arena') throw new RivalError('activity_conflict', undefined, cupRefusal(arena));
  if (holder === 'duel') throw new RivalError('too_many_open');
}
/** fight-host-1: the settle-time replay, run OUTSIDE the transaction (CPU work never repeats on a transaction retry). */
// server-rulings-1: `mismatch` (a replay_mismatch to close the battle with) arrives without a verdict; `dryRun` is main's pvp dry run.
type FightPre = { verdict?: FightReplayVerdict; issue: FightReplayIssueWire; dryRun?: ReplayValidation; mismatch?: RivalError };
async function preVerifyFightReplay(db: Firestore, uid: string, request: Record<string, unknown>): Promise<FightPre | undefined> {
  // Only a settle that carries a log pays the extra read; an input-log battle settled without one refuses in the transaction.
  // Replay groundwork: a pvp dry-run settle (input-log record marked replayGate dry_run) may carry no log (over the client cap).
  const dryRunHint = request?.operation === 'settle' && request[FIGHT_LOG_OMITTED_FIELD] === 'too_large';
  if (request?.operation !== 'settle' || (request[FIGHT_LOG_FIELD] === undefined && !dryRunHint) || typeof request.battleId !== 'string' || !RIVAL_BATTLE_ID.test(request.battleId)) return undefined;
  const ref = db.doc(`rivalBattles/${uid}/battles/${request.battleId}`);
  const pre = (await ref.get()).data() as RivalBattleRecord | undefined;
  if (!pre || pre.settlement || pre.duel?.mode !== 'input-log') return undefined;
  const issue = pre.duel as FightReplayIssueWire;
  if (pre.replayGate === 'dry_run' && pre.source === PVP_ASYNC_SOURCE) {
    // DRY RUN (item 8): the same replay, classified and LOGGED; a non-match never refuses (the settle trusts the claim, capped).
    const dryRun = validateReplay(issue, request[FIGHT_LOG_FIELD], { battleId: request.battleId });
    const claimed = typeof request.didWin === 'boolean' ? request.didWin : null;
    const line = JSON.stringify(replayDryRunLine(request.battleId, dryRun, claimed));
    if (dryRun.verdict === 'match') console.info(line); else console.warn(line);
    return { issue, dryRun, ...(dryRun.verdict === 'match' ? { verdict: dryRun.replay } : {}) };
  }
  if (request[FIGHT_LOG_FIELD] === undefined) return undefined;
  try {
    const verdict = verifyFightReplay(issue, request[FIGHT_LOG_FIELD], { battleId: request.battleId });
    console.info(JSON.stringify({ event: 'fight_replay_verified', battleId: request.battleId, ticks: verdict.ticks, replayMs: Math.round(verdict.replayMs * 10) / 10, winner: verdict.receipt.winner }));
    return { verdict, issue };
  } catch (e) {
    if (!(e instanceof FightReplayError)) throw e;
    if (e.code === 'invalid_issue') throw new RivalError('unavailable');
    // design-1 zero-tolerance: the result is not accepted; a telemetry line + a bounded record on the battle (repro handle).
    const rejection = { code: e.code, ...e.detail, atMs: Date.now() };
    console.warn(JSON.stringify({ event: 'fight_replay_rejected', battleId: request.battleId, ...rejection }));
    try { await ref.update({ fightReplayRejections: FieldValue.increment(1), lastFightReplayRejection: rejection }); } catch { /* telemetry is best effort */ }
    if (e.code === 'invalid_log') throw new RivalError('invalid_request', undefined, { reason: 'invalid_log', ...e.detail });
    // server-rulings-1 ruling 3: a replay_mismatch CLOSES the battle (a no-pay loss) in the transaction, then is reported
    return { mismatch: new RivalError('replay_mismatch', undefined, e.detail), issue };
  }
}

export async function transactRivalBattle(db: Firestore, uid: string, raw: unknown, nowMs: number = Date.now(), random: () => number = () => randomInt(0, 0x100000000) / 0x100000000, options: { zellEnabled?: boolean; allowLegacySettlement?: boolean; issueLegacy?: boolean; fightReplay?: boolean; fightChase?: boolean; fightAttrs?: boolean; readinessStart?: boolean; battleIq?: boolean; pvp?: RivalIssueBinding; fightSeed?: () => string } = {}) {
  // One-release server flag. Requests cannot select or downgrade a stored mode. A resolver battle also needs the client's
  // per-request opt-in (`duelSchema`, as on arenaMatchHost): a build that doesn't ask keeps the legacy path whatever the env says.
  // server-rulings-1 ruling 3: the explicit forfeit of an open input-log battle (its own small transaction, below)
  if ((raw as Record<string, unknown> | null)?.operation === 'forfeit') return transactRivalForfeit(db, uid, raw, nowMs, options.battleIq ?? battleIqEnabled());
  // duel-rules-10: FIGHT! has appeared (lib/leftBeforeFight); also for the daily PvP battles, which live here
  if ((raw as Record<string, unknown> | null)?.operation === FIGHT_STARTED_OPERATION) return transactRivalFightStarted(db, uid, raw, nowMs);
  const resolverAsked = (raw as Record<string, unknown> | null)?.duelSchema;
  if ((raw as Record<string, unknown> | null)?.operation === 'issue' && resolverAsked !== undefined && resolverAsked !== DUEL_RECEIPT_SCHEMA) throw new RivalError('invalid_request');
  const legacyMode = (options.issueLegacy ?? process.env.HOLOCITY_RIVAL_ISSUE_RESOLVER !== '1') || resolverAsked !== DUEL_RECEIPT_SCHEMA;
  // fight-host-1: "replay verification ON" (HOLOCITY_FIGHT_REPLAY=1, default off) issues input-log to clients that declare
  // duel-inputs-2 on a rival-battle-3 issue. The capability only opts INTO the verified mode; it cannot pick legacy/resolver.
  const fightReplay = options.fightReplay ?? process.env[FIGHT_REPLAY_FLAG] === '1';
  // duel-rules-4-1: HOLOCITY_FIGHT_CHASE=1 (default off) makes those input-log issues duel-rules-4 (the #72.65 chase rules)
  const fightChase = options.fightChase ?? process.env[FIGHT_CHASE_FLAG] === '1';
  // duel-rules-5: HOLOCITY_FIGHT_ATTRS=1 (default off) + the chase flag makes them duel-rules-5 (SPEED / SPECIAL, #72.77/#72.78)
  const fightAttrs = options.fightAttrs ?? process.env[FIGHT_ATTRS_FLAG] === '1';
  const applyReadinessStart = options.readinessStart ?? readinessStartEnabled();
  const applyBattleIq = options.battleIq ?? battleIqEnabled();
  const capability = (raw as Record<string, unknown> | null)?.[FIGHT_INPUTS_CAPABILITY_FIELD];
  if (capability !== undefined && capability !== FIGHT_INPUTS_SCHEMA) throw new RivalError('invalid_request');
  // server-rulings-1 ruling 2: a client that runs the duel-rules-6 core asks for it at issue (`fightRules`); without the ask the
  // input-log issue is exactly today's (duel-rules-3/-4/-5 by the flags). It only opts INTO duel-rules-6, and only on top of -5.
  const rulesSent = (raw as Record<string, unknown> | null)?.[FIGHT_RULES_CAPABILITY_FIELD];
  // the first duel as a live one: everything a duel-rules-10 ask is, and live or not at all (never for a daily PvP opponent)
  const calmAsked = rulesSent === CALM_FIRST_DUEL_ASK && rules10Enabled() && !options.pvp && capability !== undefined;
  const rulesAsked = calmAsked ? RULES_SCHEMA_10 : rulesSent;
  // guard-hold-1: 'duel-rules-7' = the duel-rules-6 ask + the guard block (a rules-7 client runs the rules-6 core too)
  // stamina-wind-1: 'duel-rules-8' = the duel-rules-7 ask + the stamina block
  // duel-rules-9 (lib/rules9Issue): 'duel-rules-9' = the duel-rules-8 ask + the pace and move blocks (issued as rules-8 until the
  // rules-9 sim is copied: the fallback)
  // duel-rules-10 (lib/rules10Issue): 'duel-rules-10' = the duel-rules-9 ask + the ko block while HOLOCITY_RULES_10 is on; off = refused below (rules10Refusal)
  if (rulesAsked !== undefined && !isLiveFightRulesAsk(rulesAsked)) throw new RivalError('invalid_request');
  const { rules9: rules9Asked, rules8: rules8Asked, rules7: rules7Asked, rules6: rules6Asked } = rulesAskFlags(rulesAsked);
  const allowLegacySettlement = options.allowLegacySettlement ?? process.env.HOLOCITY_RIVAL_ALLOW_LEGACY_DIDWIN !== '0';
  const request = raw as Record<string, unknown>;
  // Read the routing envelope before loading the pinned mode. Resolver mode ignores
  // client outcome/damage/HP/fielded claims; legacy validation happens in its branch.
  const command = validateRivalCommand(request?.operation === 'settle'
    ? {...request,didWin:false,fielded:undefined,health:undefined,healthSchema:undefined} : raw);
  const citizenId = gatheringRivalRequest(raw);
  const story = citizenId === undefined ? storyRequest(raw) : {requested:false,issueZell:false};
  const zellEnabled = options.zellEnabled === true;
  if (story.issueZell && !zellEnabled) throw new RivalError('unavailable');
  const pvpReplay = options.pvp?.replay;
  const inputLogIssue = (fightReplay || pvpReplay !== undefined) && capability === FIGHT_INPUTS_SCHEMA && command.operation === 'issue' && command.schemaVersion === 'rival-battle-3';
  // rival-live-only (Pak 2026-11-11): a live-only client (duel-inputs-2 AND the duel-rules-6 ask, with NO duelSchema fallback opt-in)
  // treats any non-live reply as a failure, so an issue this host cannot make input-log is refused before anything is written: no
  // battle, no open-ledger slot, no vitals snapshot (otherwise the orphan blocks the retry with too_many_open for up to the 2 h TTL).
  // Requests that send duelSchema, or duelInputs alone (Unity's FightFlow, the pvp-daily request), keep today's fallback unchanged.
  // A duel-rules-10 ask gets that duel or this refusal, whatever stands beside it (rules10Refusal).
  const tenAsked = command.operation === 'issue' && rulesAsked === RULES_SCHEMA_10;
  const tenRefused = tenAsked ? rules10Refusal(rulesAsked, { live: inputLogIssue, chase: fightChase, attrs: fightAttrs }) : null;
  if (tenRefused) throw new RivalError('live_unavailable', undefined, { reason: tenRefused });
  const liveOnly = command.operation === 'issue' && capability === FIGHT_INPUTS_SCHEMA && rules6Asked && (resolverAsked === undefined || tenAsked);
  if (liveOnly && !inputLogIssue) throw new RivalError('live_unavailable', undefined, { reason: 'replay_off' });
  const healthEnabled=!legacyMode || inputLogIssue || (raw as {healthSchema?:unknown})?.healthSchema===RIVAL_HEALTH_SCHEMA;
  const userRef = db.doc(`users/${uid}`);
  // Pin the battle id and draws outside the transaction so retries rule identically.
  const battleId = command.operation === 'settle' ? command.battleId : `rb_${randomBytes(12).toString('hex')}`;
  const newDraws = Array.from({ length: 8 }, random);
  // Separate from the legacy public presentation seed; never reveal future CPU draws at issue.
  const resolverSeed = randomBytes(4).readUInt32LE(0);
  // input-log seed: pinned outside the transaction like the draws (disclosed at issue: the client predicts the CPU locally).
  // (tests may pin it through options.fightSeed, like `random`; the deployed callable never passes it)
  const fightSeed = options.fightSeed ? options.fightSeed() : randomBytes(32).toString('hex');
  // forfeit-is-loss (Pak 2026-11-11): a live battle left unplayed past its TTL is recorded as a loss on this touch, first.
  await sweepExpiredLiveBattles(db, uid, nowMs, applyBattleIq);
  // duel-run-lease-1: a lapsed duel-healing run is closed first (R2); an issue also supersedes an open unbound one (R3).
  await sweepDuelRun(db, uid, nowMs, { supersedeUnbound: command.operation === 'issue' });
  const fightPre = await preVerifyFightReplay(db, uid, request);
  const ledgerRef = db.doc(`rivalBattles/${uid}`);
  const battleRef = db.doc(`rivalBattles/${uid}/battles/${battleId}`);
  const runRef = db.doc(`duelHealingRuns/${uid}`);
  // P33 A: today's paid legacy rival settles (read in a settle's first read with the other fixed-path docs; parallel settles serialise on it)
  const legacyPaidRef = db.doc(legacyPaidPath('rivalBattles', uid));
  // A fight that was left for free is kept there and comes again (lib/leftBeforeFight.takeKeptFight)
  const leavesRef = inputLogIssue && keepsLeftFights() ? db.doc(freeLeavesPath(uid)) : undefined;
  // P33 A: one log line per first-time legacy settle the daily limit ruled on, written after the commit (set by the last attempt)
  let payLimitLine: { kind: 'rival_win' | 'rival_loss'; counted: boolean; capped: boolean } | undefined;
  // One log line per committed settle that reached a new tier, same rules. paid false: the stored prize note was unreadable or already
  // at that tier or past it.
  let tierPrizeLine: { tier: number; paid: boolean } | undefined;
  const out = await db.runTransaction(async tx => {
    payLimitLine = undefined;
    tierPrizeLine = undefined;
    // A settle reads the duel-healing run in the SAME first read as users/{uid}. duelHealingHost's settle reads and
    // writes both docs; a run read made later, while this transaction already held users/{uid}, could wait on that commit while the
    // commit waited on this transaction (a lock deadlock; on the emulator the timed-out read is re-sent on its closed transaction).
    // C4.1 lock order: every doc this request reads by a fixed path in that same first read (issue: the lease docs and the
    // open-battle ledger; settle: the run, the battle, the ledger, the story, first-win, Arena and zone docs).
    const storyRef = db.doc(`storyProgress/${uid}`);
    const leaseRefs = [db.doc(`holoZoneRuns/${uid}`), db.doc(`arenaMatches/${uid}`)];
    const read = await firstRead(tx, command.operation === 'settle'
      ? [userRef, runRef, battleRef, ledgerRef, storyRef, db.doc(`${FIRST_WIN_COLLECTION}/${uid}`), legacyPaidRef, ...leaseRefs]
      : command.operation === 'issue' ? [userRef, ...(story.requested ? [storyRef] : []), ...leaseRefs, runRef, ledgerRef, ...(leavesRef ? [leavesRef] : [])] : [userRef, ...(story.requested ? [storyRef] : [])]);
    const settleReads = command.operation === 'settle' ? [await read(userRef), await read(runRef)] : undefined;
    const user = settleReads ? settleReads[0] : await read(userRef);
    if (!user.exists) throw new RivalError('unavailable');
    const profile = user.data()!;
    // All story reads happen before any Firestore write. Ordinary requests do not touch this path.
    let storyState = story.requested ? readZellStory((await read(storyRef)).data()) : undefined;
    const withStory = (reply: object) => story.requested ? { ...reply, story: zellStoryView(storyState!, zellEnabled) } : reply;
    if (command.operation === 'status') {
      const r = rivalStatus(profile, nowMs);
      if (Object.keys(r.userUpdates).length) tx.update(userRef, withRankHealingReward(profile,r.userUpdates));
      return withStory(rivalReplyForVersion(r.reply, command.schemaVersion));
    }
    if (command.operation === 'issue') {
      // Read the same parent the Arena issue creates, so either transaction retries on a race.
      // This applies to legacy wire versions and flag-off issues too: they still open activity.
      await requireLeaseFree(read, db, uid);
      const ledgerData = (await read(ledgerRef)).data();
      const open = readOpenBattles(ledgerData, nowMs);
      const lastSettled = readRivalLastSettled(ledgerData);
      // a daily PvP opponent keeps his own fight (pvpDaily.pvpGiveBack); the street's is not for him
      const again = leavesRef && !(options.pvp && rules10Granted(rulesAsked)) ? takeKeptFight((await read(leavesRef)).data(), 'rival') : {};
      const draws = again.kept?.draws ?? newDraws;
      let i = 0;
      // #53 amendment 1: rival-battle-3 opponents = WOLF at level 1 + 4t; v1 / v2 keep the #43 baseline (byte-identical replies).
      // kaz-wolf-lead-1: Kaz's ordinary ladder issue (not pvp, not a gathering citizen, not Zell) leads with WOLF; same draws, same seed
      const kazLead = !options.pvp && citizenId === undefined && !story.issueZell;
      const r = issueRivalBattle(profile, nowMs, battleId, () => draws[i++ % draws.length], healthEnabled ? fieldableSquad(profile, nowMs) : squadIdsOf(profile), rivalLineupScaleFor(command.schemaVersion), { kazLead });
      // DECISIONS #72.3 (onboarding D1): Kaz's ordinary issue at host onboarding step <= 3 fields one tier-0 WOLF.
      // pvp-daily-1: an async PvP issue binds the frozen opponent squad (and spends the day's attempt) in THIS transaction.
      const mentor = !options.pvp && citizenId === undefined && !story.issueZell && onboardingMentorActive(profile);
      const pvpKept = options.pvp ? await options.pvp.bind(tx, r) : undefined;
      if (mentor) applyOnboardingMentor(r, rivalLineupScaleFor(command.schemaVersion));
      // A lost issue reply leaves a battle the client has no id for: name it, so the client can close it (`forfeit`) instead of waiting out the TTL.
      if (healthEnabled && Object.keys(open).length) throw new RivalError('too_many_open', undefined, { openBattleIds: Object.keys(open) });
      if ((!legacyMode || inputLogIssue) && r.reply.playerCombatants.length === 0) throw new RivalError('squad_required');
      if(healthEnabled){if(Object.keys(open).length)throw new RivalError("too_many_open");try{requireLivingVitals(profile,r.reply.playerCombatants.map(p=>p.holobotId),nowMs);const vitals=issueVitals(profile,r.reply.playerCombatants,nowMs);r.userUpdates.holobotVitals=commitVitals(profile.holobotVitals,vitals,nowMs);(r.battle as typeof r.battle & {healthSchema:string;issuedVitals:Vitals}).healthSchema=RIVAL_HEALTH_SCHEMA;(r.battle as typeof r.battle & {issuedVitals:Vitals}).issuedVitals=Object.fromEntries(r.reply.playerCombatants.map(p=>[p.holobotId,vitals[p.holobotId]]));for(const p of r.reply.playerCombatants)(p as typeof p & {currentHealth:number}).currentHealth=vitals[p.holobotId].currentHealth;}catch(e){if(e instanceof HealthError)throw e.message==='holobot_ko'?new RivalError('holobot_ko',undefined,e.detail):new RivalError(e.message==='invalid_request'?'invalid_request':'unavailable');throw e;}}
      if (story.issueZell) {
        bindZellLineup(r);
        const nextStory = meetZell(storyState!, nowMs);
        if (nextStory !== storyState) tx.set(storyRef, nextStory);
        storyState = nextStory;
      }
      if (citizenId !== undefined) bindGatheringRival(uid,profile,citizenId,r);
      const starts = applyReadinessStart && inputLogIssue && !mentor && !story.issueZell
        ? r.reply.playerCombatants.map(c => manualReadinessStart(profile, c.holobotId, nowMs)) : undefined;
      // server-rulings-1 ruling 1: equipped parts count in an input-log fight exactly as in the resolver (applyPartBoosts on the
      // pinned player combatant; the ledger stays on the Holobot's own scale and the settle writes HP back as a fraction of max)
      // a duel-rules-6 issue happens only on the ask AND with both rules-5 flags (buildFightReplayIssue's own rule)
      const issueTempo = rules6Asked && fightChase && fightAttrs;
      const ghostMap = options.pvp && r.battle.source === PVP_ASYNC_SOURCE ? options.pvp.ghostSignatures?.() : undefined;
      const pvpGhostMoves = ghostMap && Object.keys(ghostMap).length > 0 ? ghostMap : undefined;
      const fightIssue = inputLogIssue ? buildFightReplayIssue({battleId, seed:(keepsLeftFights() ? pvpKept : undefined) ?? again.kept?.seed ?? fightSeed, tier:r.battle.tier, mentor,
        player:r.reply.playerCombatants.map(c => inputLogCombatant(c, equippedPartBoosts(profile, c.holobotId), issueTempo, liveMoveRanksFor(profile, c.holobotId), equippedSignatureFor(profile, c.holobotId))),
        // Signature Specials: a CPU opponent never carries a move; a real player's PvP ghost carries its owner's (pvp bind)
        opponent:pvpGhostMoves ? r.reply.encounter.opponentSquad.map(c => withSignatureMove(c, pvpGhostMoves[c.holobotId])) : r.reply.encounter.opponentSquad,
        ...(pvpGhostMoves ? { ghostSignatures: true } : {}),
        chase:fightChase, attrs:fightAttrs, tempo:issueTempo, live:true, guardHold:rules7Asked, staminaWind:rules8Asked, paceRules:rules9Asked,
        ...(rules10Granted(rulesAsked) ? { ...rules10Input(profile), playerOpponent: r.battle.source === PVP_ASYNC_SOURCE, ...(calmAsked && mentor ? { calm: true } : {}) } : {}),
        // rival-scaling-1: CPU rivals scale to the player (flag); a PvP challenger is a real player's Holobot and is never scaled
        ...(rivalScalingEnabled() && !options.pvp && r.battle.source !== PVP_ASYNC_SOURCE ? { rivalScale: {} } : {}),
        ...(starts ? { playerStartSync: Object.fromEntries(starts.map(row => [row.holobotId, row.startSync])),
          cpuStartSync: cpuStartSync(fightRankForTier(r.battle.tier)), readinessStart: starts } : {})}) : null;
      // rival-live-only: a lineup the fight core cannot express would drop to resolver/legacy; a live-only client gets the refusal
      // instead (thrown inside the transaction, so every buffered write above is discarded).
      if (tenAsked && fightIssue && !isRules10Id(fightIssue.rulesId)) throw new RivalError('live_unavailable', undefined, { reason: 'replay_off' });
      if (liveOnly && !fightIssue) throw new RivalError('live_unavailable', undefined, { reason: 'lineup_unsupported' });
      if (fightIssue) { r.battle.duel = fightIssue; if (pvpReplay === 'dry_run' && r.battle.source === PVP_ASYNC_SOURCE) r.battle.replayGate = 'dry_run'; }
      else if (legacyMode) r.battle.duel = {mode:'legacy'};
      else {
        const input = {seed:resolverSeed,player:r.reply.playerCombatants.map(c=>duelFighterFromCombatant({...applyPartBoosts(c,equippedPartBoosts(profile,c.holobotId)),tier:r.battle.tier})),
          opponent:r.reply.encounter.opponentSquad.map(c=>duelFighterFromCombatant({...c,tier:mentor ? 0 : r.battle.tier}))};
        try { resolveDuel({...input,playerIntents:['defend']}); } catch { throw new RivalError('unavailable'); }
        r.battle.duel = {mode:'resolver',schemaVersion:DUEL_RECEIPT_SCHEMA,input};
      }
      // DECISIONS #58 am. 1 (3): the SAME rival (pilotId, after the story binding) is refused within RIVAL_COOLDOWN_MS of its last settle.
      requireRivalOffCooldown(lastSettled, r.battle.lineup.opponentPilot.pilotId, nowMs);
      const nextOpen = openBattlesAfterIssue(open, r.battle);
      if (fightIssue && leavesRef) {
        r.battle.fightDraws = draws;
        if (again.rest && pvpKept === undefined) tx.set(leavesRef, again.rest);
      }
      if (Object.keys(r.userUpdates).length) tx.update(userRef, withRankHealingReward(profile,r.userUpdates));
      tx.set(ledgerRef, { [RIVAL_OPEN_BATTLES_FIELD]: nextOpen, [RIVAL_LAST_SETTLED_FIELD]: lastSettled });
      // expireAt drives the Firestore TTL policy (functions/README.md); settle never changes it.
      tx.create(battleRef, { ...r.battle, [RIVAL_BATTLE_CLEANUP_FIELD]: Timestamp.fromMillis(rivalBattleCleanupAtMs(r.battle)) });
      // Gathering Unity keeps its existing player presentation payload. Omit only
      // the optional wire snapshot, after vitals and resolver fighters are pinned.
      const issueReply = rivalReplyForVersion(r.reply, command.schemaVersion);
      if (command.schemaVersion === 'rival-battle-3') issueReply.battlefieldMovement = battlefieldIssueMovement(r.reply);
      // citizen-realtime-1 (Pak 2026-11-30, citizen duels open for phone accounts): a REAL-TIME (legacy) citizen issue keeps the
      // player snapshot. Its duel block is {mode:'legacy'} and carries no player, so playerCombatants (each fighter's commandRules
      // and issued currentHealth) is the only place the client reads who fights, on which rules, and the HP its settle rows stay
      // under. Resolver and input-log citizen replies still omit it: their duel block carries the player (desktop / Lite unchanged).
      if (citizenId !== undefined && r.battle.duel.mode !== 'legacy') delete (issueReply as {playerCombatants?: unknown}).playerCombatants;
      return withStory({...issueReply,duel:r.battle.duel.mode === 'resolver'
        ? {mode:'resolver',schemaVersion:DUEL_RECEIPT_SCHEMA,maxRounds:DUEL_MAX_ROUNDS,
          player:r.battle.duel.input.player,opponent:r.battle.duel.input.opponent}
        : r.battle.duel.mode === 'input-log' ? {...r.battle.duel} : {mode:'legacy'}});
    }
    const battle = await read(battleRef);
    const ledger = await read(ledgerRef);
    // duel-run-lease-1: the ONE read of the duel-healing run for every settle branch (rivalSettleHp decides its HP rule),
    // taken with users/{uid} in this transaction's first read (see the read above).
    const duelRun = settleReads![1].data();
    const runHp = rivalSettleHp(duelRun, command.battleId);
    const issued = battle.exists ? battle.data() as StoryRivalRecord : undefined;
    const isStoryBattle = issued?.storySchema === ZELL_STORY_SCHEMA && issued.storyRivalId === 'zell';
    if (isStoryBattle && !storyState) storyState = readZellStory((await read(storyRef)).data());
    const record = battle.exists ? battle.data() as RivalBattleRecord : undefined;
    const withReceipt = (reply: object, receipt?: DuelReceipt, fight?: FightReceiptWire) => fight ? {...reply,[FIGHT_RECEIPT_FIELD]:fight} : receipt ? {...reply,duelReceipt:receipt} : reply;
    // Replays need no new intents/legacy flag/log and never recompute combat or write a grant.
    if (record?.settlement) {
      // forfeit-is-loss: a live battle closed by its expiry answers a late settle exactly as before (battle_expired), now saying it
      // was recorded as a loss (closedBy 'expired').
      if (record.settlement.closedBy === 'expired') throw new RivalError('battle_expired', undefined, { closedBy: 'expired' });
      const replay = settleRivalBattle(profile,record,command.battleId,record.settlement.didWin,nowMs);
      return withStory(withReceipt(rivalReplyForVersion(replay.reply,command.schemaVersion),record.duelReceipt,record.fightReceipt));
    }
    if (!record) throw new RivalError('unknown_battle');
    let receipt: DuelReceipt | undefined;
    let fightReceipt: FightReceiptWire | undefined;
    // duel-run-lease-1 R1, legacy health rows only: the heal each client row does not already carry (rowHealDeltas)
    let legacyRowDeltas: Record<string, number> | undefined;
    let settleCommand = command;
    let liveSettle: RivalLiveSettle | undefined;
    // P33 A: set only on a legacy rival settle while the cap is on; payoutWithheld when today's count is at the cap
    let legacyPaid: LegacyPaid | undefined;
    let legacyPaidMalformed = false;
    let payoutWithheld: PayoutWithheld | undefined;
    // Replay groundwork (item 8): a pvp dry-run battle whose replay did not match settles from the client's claimed outcome
    // (closed alpha trusts the client within the rival caps: too_fast, anti-farm, Holos only); the verdict was logged above.
    const dryRunMiss = record?.duel?.mode === 'input-log' && record.replayGate === 'dry_run' && record.source === PVP_ASYNC_SOURCE
      && fightPre?.dryRun !== undefined && fightPre.dryRun.verdict !== 'match' ? fightPre.dryRun : undefined;
    if (dryRunMiss) {
      settleCommand = { ...command, didWin: request.didWin === true, fielded: [] };
    } else if (record.duel?.mode === 'input-log') {
      // The replay ran before the transaction against this same immutable issue block; a concurrent first settle, or a
      // record that changed in between, is never settled from a stale verdict.
      if (!fightPre || (!fightPre.verdict && !fightPre.mismatch)) throw new RivalError('invalid_request', undefined, { reason: 'input_log_required' });
      if (fightPre.issue.rulesHash !== record.duel.rulesHash || fightPre.issue.seed !== record.duel.seed) throw new RivalError('unavailable');
      if (fightPre.mismatch) {
        // an expired battle is already closed for the ledger: report the mismatch as before, write nothing
        if (!Number.isFinite(record.expiresAtMs) || nowMs > record.expiresAtMs) throw fightPre.mismatch;
        // server-rulings-1 ruling 3: the log failed replay: close the battle as a no-pay loss (slot freed), commit, then report
        // replay_mismatch with its detail exactly as before. forfeit-is-loss (Pak 2026-11-11): counted as the forfeit's loss
        // (per-rival cooldown started, win streak broken; still no pay and HP as issued).
        const closed = closeRivalBattleNoPay(profile, record, command.battleId, nowMs, 'replay_mismatch');
        const loss = forfeitLossWrites(profile, record, ledger.data(), command.battleId, nowMs, applyBattleIq);
        // duel-run-lease-1 R1: the bound run closes with the battle (HP as issued plus the paid bench heals).
        const runClose = runHp === 'r1' ? closeRunWrites(duelRun as DuelRunRecord, profile, nowMs, 'battle_closed') : undefined;
        const lossUser = { ...closed.userUpdates, ...loss.userUpdates, ...(runClose?.holobotVitals ? { holobotVitals: runClose.holobotVitals } : {}) };
        if (Object.keys(lossUser).length) tx.update(userRef, lossUser);
        tx.update(battleRef, closed.battleUpdates);
        tx.set(ledgerRef, loss.ledger);
        if (runClose) tx.set(runRef, runClose.record);
        return { [THROW_AFTER_COMMIT]: fightPre.mismatch };
      }
      if (!fightPre.verdict) throw new RivalError('invalid_request', undefined, { reason: 'input_log_required' });
      fightReceipt = fightPre.verdict.receipt;
      // the resolver's too_fast rule, with retryAfterMs: a verified WIN sooner than RIVAL_MIN_WIN_MS after issue changes nothing
      // and can be resent once the wait is over (a loss is never too fast). duel-rules-10 has no shortest win; its log still has to have
      // been playable in the time since the issue.
      const sinceIssue = nowMs - record.issuedAtMs;
      const winWaitMs = liveWinWaitMs(fightReceipt.endTick, Number.isFinite(sinceIssue) ? sinceIssue : 0, liveWinFloorMs(fightReceipt.rulesId, RIVAL_MIN_WIN_MS));
      if (fightReceipt.winner === 'player' && Number.isFinite(record.expiresAtMs) && nowMs <= record.expiresAtMs && winWaitMs > 0)
        throw new RivalError('too_fast', winWaitMs);
      settleCommand = {...command,didWin:fightReceipt.winner === 'player',fielded:fightPre.verdict.fieldedHolobotIds};
      // early-progression-1: the verified receipt's win counts (capped multiplier) and, for a win, today's first-live-win ledger.
      const firstWin = fightReceipt.winner === 'player' && record.source !== PVP_ASYNC_SOURCE
        && firstWinAvailable((await read(db.doc(`${FIRST_WIN_COLLECTION}/${uid}`))).data(), nowMs);
      // A first duel against the calm partner pays what the warm-up it stands for pays: no live bonus, and the day's first live win is still to come.
      if (record.duel.cpu.calm === 1) liveSettle = { asWarmUp: true, performance: { perfectDefenses: 0, combosCompleted: 0 }, firstWin: false, minWinMs: liveWinFloorMs(fightReceipt.rulesId, RIVAL_MIN_WIN_MS) };
      else liveSettle = { performance: livePerformanceFromReceipt(fightReceipt), firstWin, minWinMs: liveWinFloorMs(fightReceipt.rulesId, RIVAL_MIN_WIN_MS) };
    } else if (record.duel?.mode === 'resolver') {
      let intents;
      try { intents = validateDuelIntents(request.playerIntents); } catch { throw new RivalError('invalid_request'); }
      if (record.duel.schemaVersion !== DUEL_RECEIPT_SCHEMA) throw new RivalError('unavailable');
      // Refused BEFORE resolving and for every outcome (arenaMatchStore's rule): a fast SEND changes nothing and can be resent
      // once after retryAfterMs, so it is never a 0-pay loss and never tells the client how the plan would have gone.
      const sinceIssue = nowMs - record.issuedAtMs;
      if (Number.isFinite(record.expiresAtMs) && nowMs <= record.expiresAtMs && !(sinceIssue >= RIVAL_MIN_WIN_MS)) throw new RivalError('too_fast', Number.isFinite(sinceIssue) ? RIVAL_MIN_WIN_MS - sinceIssue : RIVAL_MIN_WIN_MS);
      try { receipt = resolveDuel({...record.duel.input,playerIntents:intents}); } catch { throw new RivalError('unavailable'); }
      settleCommand = {...command,didWin:receipt.winner === 'player',
        fielded:[...new Set(receipt.rounds.filter(round=>round.side==='player').map(round => round.attacker))]};
    } else {
      if (record.duel !== undefined && record.duel.mode !== 'legacy') throw new RivalError('unavailable');
      if (!allowLegacySettlement) throw new RivalError('legacy_settlement_disabled');
      const legacy = validateRivalCommand(raw);
      if (legacy.operation !== 'settle') throw new RivalError('invalid_request');
      settleCommand = legacy;
      // P33 A: the legacy rival settle pays at most LEGACY_PAYOUT_CAPS a UTC day; at the cap it settles and pays 0 (never refuses).
      // Async PvP is never counted (already one a day).
      if (legacyPayCapEnabled() && record.source !== PVP_ASYNC_SOURCE) {
        ({ paid: legacyPaid, malformed: legacyPaidMalformed } = readLegacyPaidState((await read(legacyPaidRef)).data(), nowMs));
        if (atLegacyCap(legacyPaid, legacy.didWin ? 'rivalWins' : 'rivalLosses')) payoutWithheld = 'daily_cap';
      }
    }
    const winsBefore = rewards79Enabled() && settleCommand.didWin && !record.settlement && record.source !== PVP_ASYNC_SOURCE ? winsToday((await read(db.doc(dailyWinsPath(uid)))).data(), nowMs) : undefined;
    const r = settleRivalBattle(profile,record,command.battleId,settleCommand.didWin,nowMs,settleCommand.fielded,
      receipt || fightReceipt ? [] : squadIdsOf(profile), liveSettle, payoutWithheld, winsBefore);
    // Apply to the authoritative ruling, once in the same transaction as its receipt.
    // All rival versions (including gathering/Zell) count; losses and replays never do.
    // pvp-daily-1: an async PvP settle pays Holos only (rivalLadder.PVP_ASYNC_SOURCE): no pilotRank, no fight learning.
    const holosOnly = record.source === PVP_ASYNC_SOURCE;
    if (r.battleUpdates?.settlement?.didWin && !holosOnly && !payoutWithheld) {
      try { r.userUpdates.pilotRank = pilotRankAfterWin(profile.pilotRank); }
      catch (e) { if (e instanceof PilotRankError) throw new RivalError('unavailable'); throw e; }
    }
    if (applyBattleIq && r.battleUpdates && !holosOnly && !payoutWithheld) {
      const fielded = settleCommand.fielded ?? [];
      const opponentLevel = Math.max(1, ...record.lineup.opponentSquad.map(bot => bot.level));
      Object.assign(r.userUpdates, fightLearningAfterSettle(profile, fielded, !!r.battleUpdates.settlement?.didWin, opponentLevel));
    }
    // A delayed pre-Arena battle must not settle rewards/HP into the current Arena activity.
    requireArenaClosed((await read(db.doc(`arenaMatches/${uid}`))).data());
    if(expeditionOpen((await read(db.doc(`holoZoneRuns/${uid}`))).data()))throw new RivalError('activity_conflict');
    if (r.battleUpdates && fightPre?.dryRun && record.replayGate === 'dry_run') {
      const d = fightPre.dryRun;
      r.battleUpdates.replayDryRun = { verdict: d.verdict, reason: d.reason ?? null, bytes: d.bytes, claimedWin: typeof request.didWin === 'boolean' ? request.didWin : null, atMs: nowMs };
    }
    if (r.battleUpdates && fightReceipt) {
      r.battleUpdates.fightReceipt = fightReceipt;
      // HP is the replay's, never the client's. A duel-healing run bound to THIS battle owns the duel's HP (#57: bench heals
      // are outside duel-sim-3 and settle with that run), exactly as for the legacy health rows.
      // duel-run-lease-1: unless that run is still open (R1, below) or was closed by the lease (rows capped at issue).
      if(runHp!=='skip'){
        const b = battle.data()!;
        // server-rulings-1 ruling 1: the fight's HP goes back as the same FRACTION of max on the ledger's own scale (the cups' rule,
        // ledgerHealthAfterFight): the fight max may carry part HP and, on duel-rules-5, the #72.80 fight-row HP delta, so the raw
        // fight number is not ledger HP. A bot that never fought is not written (its ledger row stays as issued).
        const rows = fightReceipt.playerFinal.filter(f => f.fielded).map(f => ({holobotId:f.holobotId,currentHealth:ledgerHealthAfterFight(f.currentHealth,f.maxHealth,b.issuedVitals[f.holobotId])}));
        const applied = runHp==='unbound' ? rows : capAtIssue(rows,b.issuedVitals);
        // C4.3: after the lease closed the run ('capped'), a healed bot with a replay row keeps its paid heal (cappedReceiptHeals).
        try { const settled = settleVitals(profile,b.issuedVitals,applied,nowMs);
          r.userUpdates.holobotVitals = commitVitals(profile.holobotVitals,runHp==='capped' ? cappedReceiptHeals(duelRun,settled,applied) : settled,nowMs); }
        catch { throw new RivalError('unavailable'); }
      }
      Object.assign(r.userUpdates, duelLessonUpdates(profile, fightPre?.verdict?.lessonBits));
      // server-rulings-1 ruling 4: a verified WIN carries its plausibility read; a flagged one is also listed for admins. Never
      // refuses, never withholds: the settle above is unchanged either way.
      if (fightReceipt.winner === 'player' && fightPre?.verdict) {
        const p: FightPlausibility = fightPre.verdict.plausibility;
        (r.battleUpdates as Record<string, unknown>).fightPlausibility = p;
        // duel-rules-10: the time between issue and settle in which no fight ran: seconds as a rule, longer for a log
        // that waited for a network. A record; it refuses nothing.
        if (isRules10Id(fightReceipt.rulesId)) (r.battleUpdates as Record<string, unknown>).fightIdleMs = Math.max(0, nowMs - record.issuedAtMs - Math.round(fightReceipt.tickCount * 1000 / TICK_HZ));
        if (p.flagged) tx.set(db.doc(`${FIGHT_PLAUSIBILITY_COLLECTION}/${uid}_${command.battleId}`), { uid, battleId: command.battleId, flaggedAtMs: nowMs,
          ...p, inputsHash: fightReceipt.inputsHash, rulesId: fightReceipt.rulesId, endTick: fightReceipt.endTick, reviewed: false });
      }
    } else if (r.battleUpdates && receipt) {
      r.battleUpdates.duelReceipt = receipt;
      // A duel-healing run bound to THIS battle owns the duel's HP (#57), as in the two other settle branches (duel-run-lease-1 as above).
      if(runHp!=='skip'){
        const b = battle.data()!;
        // Part HP is a fight-time layer: the receipt's HP goes back to the ledger's scale.
        const rows = receipt.playerFinal.map(f => ({holobotId:f.holobotId,currentHealth:ledgerHealthAfterFight(f.currentHealth,f.maxHealth,b.issuedVitals[f.holobotId])}));
        const applied = runHp==='unbound' ? rows : capAtIssue(rows,b.issuedVitals);
        // C4.3: after the lease closed the run ('capped'), a healed bot with a receipt row keeps its paid heal (cappedReceiptHeals).
        try { const settled = settleVitals(profile,b.issuedVitals,applied,nowMs);
          r.userUpdates.holobotVitals = commitVitals(profile.holobotVitals,runHp==='capped' ? cappedReceiptHeals(duelRun,settled,applied) : settled,nowMs); }
        catch { throw new RivalError('unavailable'); }
      }
    } else if(r.battleUpdates&&settleCommand.health!==undefined){const b=battle.data()!;if(b.healthSchema!==RIVAL_HEALTH_SCHEMA)throw new RivalError("invalid_request");
      // duel-healing-host-fix-1 (DECISIONS #57): a duel-healing run bound to THIS battle owns the duel's HP (bench heals settle
      // with the duel; its settle writes the ledger). The client rows are not applied here, so a healed bench bot presented
      // above its rival issue neither refuses the settle (invalid_request) nor undoes the heal. duel-run-lease-1: an open bound
      // run (R1) or one the lease closed applies the rows capped at issue (the heal was written at the lease's close / is added
      // back below). A client row is the PRESENTED HP and already carries its bot's heal, so R1 adds back only what the cap cut.
      // Heal-end fix: after the lease closed the run ('capped'), a healed bot's row is capped at what that close wrote, not the issue.
      if(runHp!=='skip'){const cap=runHp==='capped'?closedRunCeilings(b.issuedVitals,duelRun) as Vitals:b.issuedVitals;
        const rows=runHp==='unbound'?settleCommand.health:capAtIssue(settleCommand.health,cap);if(runHp==='r1')legacyRowDeltas=rowHealDeltas(duelRun as DuelRunRecord,settleCommand.health,rows);
        try{r.userUpdates.holobotVitals=commitVitals(profile.holobotVitals,settleVitals(profile,cap,rows,nowMs),nowMs);}catch(e){if(e instanceof HealthError)throw new RivalError(e.message==='invalid_request'?'invalid_request':'unavailable');throw e;}}}
    // DECISIONS #72.3 (onboarding D1): a LOSS in a mentor-issued battle costs no HP. The squad's ledger rows go back to
    // their issue-time values (undoing a duel-healing run that settled first); the per-rival cooldown is not started below.
    const mentorLoss = !!r.battleUpdates && !r.battleUpdates.settlement?.didWin && isOnboardingMentorBattle(issued);
    if (mentorLoss) {
      const issuedVitals = (battle.data() as {issuedVitals?: Vitals}).issuedVitals;
      if (issuedVitals && Object.keys(issuedVitals).length) {
        const ledgerNow = (profile.holobotVitals ?? {}) as Vitals;
        r.userUpdates.holobotVitals = commitVitals(ledgerNow,{...ledgerNow, ...Object.fromEntries(Object.entries(issuedVitals).map(([id,v]) => [id,{...v}]))},nowMs);
      } else delete r.userUpdates.holobotVitals;
    }
    // duel-run-lease-1 R1: the battle closes, so its open, well-formed run closes with it in this transaction: the paid bench heals
    // go on top of the ledger this settle writes (after the mentor-loss restore), capped at max and at each healed bot's last heal
    // end (heal-end fix). The run's own settle then replays. Legacy health rows already carry their heals (legacyRowDeltas); a mentor
    // loss restored the issued rows, so it gets every heal on top of them, with no heal-end cap.
    const runClose = runHp === 'r1' && r.battleUpdates ? closeRunWrites(duelRun as DuelRunRecord, profile, nowMs, 'battle_closed',
      r.userUpdates.holobotVitals === undefined ? undefined : effectiveVitals(r.userUpdates.holobotVitals, nowMs), mentorLoss ? undefined : legacyRowDeltas, !mentorLoss) : undefined;
    if (runClose?.holobotVitals) r.userUpdates.holobotVitals = runClose.holobotVitals;
    // Brief C2 beat 3: the first rival settle (any outcome) completes the mentor-duel beat.
    if (r.battleUpdates) Object.assign(r.userUpdates, onboardingAfterEvent(profile, 'rival_settle', nowMs));
    // P33 A: a capped Zell win still makes Zell an ally on purpose (story only, no pay).
    if (r.battleUpdates?.settlement?.didWin && isStoryBattle) {
      const nextStory = allyAfterZellVictory(storyState!, { ...issued!, ...r.battleUpdates }, nowMs);
      if (nextStory !== storyState) tx.set(storyRef, nextStory);
      storyState = nextStory;
    }
    if (Object.keys(r.userUpdates).length) tx.update(userRef, withRankHealingReward(profile,r.userUpdates));
    if (r.battleUpdates) {
      tx.update(battleRef, r.battleUpdates);
      // P33 A: a PAID first-time legacy rival settle spends one of today's slots (a loss inside the 20 s window pays 0 and spends none)
      const paidSettle = r.battleUpdates.settlement;
      if (paidSettle && paidSettle.tierAfter > paidSettle.tierBefore) tierPrizeLine = { tier: paidSettle.tierAfter, paid: !!paidSettle.tierPrize };
      // A malformed counter doc read today is rewritten well-formed (paid or not), so it reads as 0 from the next UTC day.
      const spent = !!legacyPaid && !payoutWithheld && !!paidSettle && (paidSettle.holosGranted ?? 0) > 0;
      if (legacyPaid && (spent || legacyPaidMalformed))
        tx.set(legacyPaidRef, legacyPaidDoc(spent ? legacyPaidBump(legacyPaid, paidSettle!.didWin ? 'rivalWins' : 'rivalLosses') : legacyPaid, nowMs));
      if (legacyPaid && paidSettle) payLimitLine = { kind: paidSettle.didWin ? 'rival_win' : 'rival_loss', counted: spent, capped: !!payoutWithheld };
      // early-progression-1: this settle spent today's first live win.
      if (winsBefore !== undefined && r.battleUpdates?.settlement && (r.battleUpdates.settlement.holosGranted ?? 0) > 0) tx.set(db.doc(dailyWinsPath(uid)), dailyWinsDoc(winsBefore, nowMs));
      if (r.battleUpdates.settlement?.firstWinOfDay) tx.set(db.doc(`${FIRST_WIN_COLLECTION}/${uid}`), firstWinRecord('rival', command.battleId, nowMs));
      // The cooldown clock starts at the first-time settle; a replay (returned above) never moves it.
      const pilotId = (battle.data() as RivalBattleRecord).lineup.opponentPilot.pilotId;
      tx.set(ledgerRef, { [RIVAL_OPEN_BATTLES_FIELD]: openBattlesAfterSettle(readOpenBattles(ledger.data(), nowMs), command.battleId), [RIVAL_LAST_SETTLED_FIELD]: mentorLoss ? readRivalLastSettled(ledger.data()) : rivalLastSettledAfterSettle(readRivalLastSettled(ledger.data()), pilotId, nowMs) });
      if (runClose) tx.set(runRef, runClose.record);
    }
    return withStory(withReceipt(rivalReplyForVersion(r.reply, command.schemaVersion),receipt,fightReceipt));
  });
  // No account, battle, amount or counter value in the line; a logging fault never fails the committed settle.
  if (payLimitLine) try { console.info(JSON.stringify({ event: 'legacy_pay_limit', ...payLimitLine })); } catch { /* logging only */ }
  if (tierPrizeLine) try { console.info(JSON.stringify({ event: 'rival_tier_prize', ...tierPrizeLine })); } catch { /* logging only */ }
  const deferred = (out as Record<string, unknown>)[THROW_AFTER_COMMIT];
  if (deferred instanceof RivalError) throw deferred;
  return out;
}

/** Marks a transaction result whose error is thrown only after the transaction committed its writes. */
const THROW_AFTER_COMMIT = '__throwAfterCommit';
/** server-rulings-1 ruling 4: server-only (catch-all deny) list of flagged wins for admin review, doc id `${uid}_${battleId}`. */
export const FIGHT_PLAUSIBILITY_COLLECTION = 'fightPlausibilityFlags';
/** server-rulings-1 ruling 2: the issue request field a duel-rules-6 client sends (value 'duel-rules-6'). */
export const FIGHT_RULES_CAPABILITY_FIELD = 'fightRules';

/**
 * server-rulings-1 (Pak 2026-11-09, ruling 3): `{operation:'forfeit', schemaVersion:'rival-battle-3', battleId}`. An OPEN
 * input-log battle becomes an immediate no-pay loss (RivalSettlement.closedBy 'forfeit'): no Holos / Buddy Units / XP / rank,
 * no HP write (the ledger keeps its issue-time rows), the open-battle slot is freed. forfeit-is-loss (Pak 2026-11-11): it counts
 * as a loss, so the per-rival cooldown IS started (forfeitLossWrites) and the win streak breaks.
 * Repeating it (or settling afterwards) replays the stored ruling and writes nothing. Other modes: invalid_request.
 * no-loss-before-fight (Pak 2026-11-11): with `leftBeforeFight: true` inside LEFT_BEFORE_FIGHT_WINDOW_MS of the issue, the battle
 * closes with no loss instead (closedBy 'left_before_fight'); a repeat replays that.
 */
async function transactRivalForfeit(db: Firestore, uid: string, raw: unknown, nowMs: number, battleIq: boolean) {
  const c = raw as Record<string, unknown>;
  if (c.schemaVersion !== RIVAL_SCHEMA_V3 || typeof c.battleId !== 'string' || !RIVAL_BATTLE_ID.test(c.battleId)) throw new RivalError('invalid_request');
  const leftBeforeFight = readLeftBeforeFight(c);
  if (leftBeforeFight === null) throw new RivalError('invalid_request');
  const battleId = c.battleId;
  await sweepExpiredLiveBattles(db, uid, nowMs, battleIq);
  await sweepDuelRun(db, uid, nowMs, { supersedeUnbound: false });   // duel-run-lease-1 R2 (lapse only)
  const userRef = db.doc(`users/${uid}`), ledgerRef = db.doc(`rivalBattles/${uid}`), battleRef = db.doc(`rivalBattles/${uid}/battles/${battleId}`);
  const runRef = db.doc(`duelHealingRuns/${uid}`);
  return db.runTransaction(async tx => {
    // The run is read with users/{uid} in the first read, as in the settle (a run settle can commit beside it).
    const [user, runSnap] = await tx.getAll(userRef, runRef);
    if (!user.exists) throw new RivalError('unavailable');
    const profile = user.data()!;
    const battle = await tx.get(battleRef), ledger = await tx.get(ledgerRef);
    const record = battle.exists ? battle.data() as RivalBattleRecord : undefined;
    if (!record) throw new RivalError('unknown_battle');
    if (record.settlement) {
      // forfeit-is-loss: an expired battle (already recorded as a loss by the sweep) answers battle_expired, as it did before.
      if (record.settlement.closedBy === 'expired') throw new RivalError('battle_expired', undefined, { closedBy: 'expired' });
      const replay = settleRivalBattle(profile, record, battleId, record.settlement.didWin, nowMs);
      const reply = rivalReplyForVersion(replay.reply, RIVAL_SCHEMA_V3);
      return record.fightReceipt ? { ...reply, [FIGHT_RECEIPT_FIELD]: record.fightReceipt } : reply;
    }
    if (record.duel?.mode !== 'input-log') throw new RivalError('invalid_request');
    // duel-run-lease-1 R1: an open, well-formed duel-healing run bound to this battle closes with it (HP as issued plus the paid
    // bench heals); read before any write. Any other run is left as it is (no HP write on a forfeit, as before).
    const duelRun = runSnap.data();
    const runClose = rivalSettleHp(duelRun, battleId) === 'r1' ? closeRunWrites(duelRun as DuelRunRecord, profile, nowMs, 'battle_closed') : undefined;
    const runHpWrite = runClose?.holobotVitals ? { holobotVitals: runClose.holobotVitals } : {};
    // duel-rules-10 (ruleLeave): only until FIGHT! appeared.
    const leave: LeaveRuling = leftBeforeFight ? await ruleLeave(async path => (await tx.get(db.doc(path))).data(), uid, 'rival',
      { rulesId: (record.duel as FightReplayIssueWire).rulesId, sinceMs: record.issuedAtMs, fightStartedAtMs: record.fightStartedAtMs,
        ...(givesAttemptBack(record) ? {} : { draw: { seed: (record.duel as FightReplayIssueWire).seed, ...(record.fightDraws ? { draws: record.fightDraws } : {}) } }) }, nowMs) : { free: false };
    const pvpBack = leave.free && givesAttemptBack(record) ? pvpGiveBack((await tx.get(db.doc(`pvpDaily/${uid}`))).data(), attemptOf(record)) : null;
    // no-loss-before-fight (Pak 2026-11-11): left during the countdown, claimed within the window of its issue: the battle closes
    // with nothing paid and NO loss (closedBy 'left_before_fight'): the slot is freed, no per-rival cooldown, no streak reset, HP as
    // issued. Later than the window the same request is the ordinary forfeit loss below. (An expired battle never reaches here.)
    if (leave.free) {
      if (leave.record) tx.set(db.doc(leave.record.path), leave.record.data);
      if (pvpBack) tx.set(db.doc(`pvpDaily/${uid}`), pvpBack);
      const cancelled = closeRivalBattleNoPay(profile, record, battleId, nowMs, LEFT_BEFORE_FIGHT_CLOSED_BY);
      const cancelUser = { ...cancelled.userUpdates, ...runHpWrite };
      if (Object.keys(cancelUser).length) tx.update(userRef, cancelUser);
      tx.update(battleRef, cancelled.battleUpdates);
      tx.set(ledgerRef, { [RIVAL_OPEN_BATTLES_FIELD]: openBattlesAfterSettle(readOpenBattles(ledger.data(), nowMs), battleId), [RIVAL_LAST_SETTLED_FIELD]: readRivalLastSettled(ledger.data()) });
      if (runClose) tx.set(runRef, runClose.record);
      return rivalReplyForVersion(cancelled.reply, RIVAL_SCHEMA_V3);
    }
    const closed = closeRivalBattleNoPay(profile, record, battleId, nowMs, 'forfeit');
    const loss = forfeitLossWrites(profile, record, ledger.data(), battleId, nowMs, battleIq);
    const lossUser = { ...closed.userUpdates, ...loss.userUpdates, ...runHpWrite };
    if (Object.keys(lossUser).length) tx.update(userRef, lossUser);
    tx.update(battleRef, closed.battleUpdates);
    tx.set(ledgerRef, loss.ledger);
    if (runClose) tx.set(runRef, runClose.record);
    return rivalReplyForVersion(closed.reply, RIVAL_SCHEMA_V3);
  });
}

/** `{operation:'fight_started', schemaVersion:'rival-battle-3', battleId}`: FIGHT! has appeared (lib/leftBeforeFight). The first mark of an open
 * duel-rules-10 battle stores the host's time; every other one answers what is stored and writes nothing. */
async function transactRivalFightStarted(db: Firestore, uid: string, raw: unknown, nowMs: number) {
  const c = raw as Record<string, unknown>;
  if (c.schemaVersion !== RIVAL_SCHEMA_V3 || typeof c.battleId !== 'string' || !RIVAL_BATTLE_ID.test(c.battleId)) throw new RivalError('invalid_request');
  const battleId = c.battleId, ref = db.doc(`rivalBattles/${uid}/battles/${battleId}`);
  return db.runTransaction(async tx => {
    const record = (await tx.get(ref)).data() as RivalBattleRecord | undefined;
    if (!record) throw new RivalError('unknown_battle');
    if (record.duel?.mode !== 'input-log') throw new RivalError('invalid_request');
    const answer = (isNew: boolean) => ({ schemaVersion: RIVAL_SCHEMA_V3, battleId, ...fightMarkReply(record, isNew, record.settlement?.closedBy) });
    if (record.settlement) return answer(false);
    if (nowMs > record.expiresAtMs) throw new RivalError('battle_expired');
    if (!takesFightMark({ rulesId: (record.duel as FightReplayIssueWire).rulesId, fightStartedAtMs: record.fightStartedAtMs })) return answer(false);
    tx.update(ref, { fightStartedAtMs: nowMs });
    return answer(true);
  });
}

/**
 * forfeit-is-loss (Pak 2026-11-11: quitting a losing live fight records a loss and starts the normal cooldown). What an OPEN input-log
 * battle closed without a verified result (the explicit forfeit, a settle whose log failed replay, or its expiry unplayed) writes
 * besides its no-pay settlement (didWin false + closedBy, which is already the rival loss record that the mission board and pvp-daily
 * read):
 *  - the open-battle ledger with the slot freed AND the per-rival cooldown started against this battle's pilot at `atMs` (the
 *    closure time; for an expiry the expiry time, so that cooldown has always run out), exactly as a first-time lost settle does
 *    (a mentor-issued battle never starts it, as for its ordinary loss);
 *  - with HOLOCITY_BATTLE_IQ, the LEAD fighter's win streak reset (syncMomentum 0; Pak 2026-11-11: the lead only, the bot that was
 *    fighting), never any battleIq gain. An async PvP battle (Holos only) has no fight learning, as on its ordinary settle.
 * Never paid: no Holos, XP, Buddy Units, rank, IQ or repair kit, and the HP ledger keeps its issue-time rows (no write).
 */
function forfeitLossWrites(profile: Record<string, unknown>, record: RivalBattleRecord, ledgerData: Record<string, unknown> | undefined, battleId: string, nowMs: number, battleIq: boolean, atMs: number = nowMs): { ledger: Record<string, unknown>; userUpdates: Record<string, unknown> } {
  const lastSettled = readRivalLastSettled(ledgerData);
  const pilotId = record.lineup.opponentPilot.pilotId;
  const cooled = isOnboardingMentorBattle(record) ? lastSettled
    : rivalLastSettledAfterSettle(lastSettled, pilotId, Math.max(atMs, lastSettled[pilotId] ?? -Infinity));
  const ledger = { [RIVAL_OPEN_BATTLES_FIELD]: openBattlesAfterSettle(readOpenBattles(ledgerData, nowMs), battleId), [RIVAL_LAST_SETTLED_FIELD]: cooled };
  const lead = record.duel?.mode === 'input-log' ? liveLeadHolobotId(record.duel as FightReplayIssueWire) : undefined;
  const userUpdates = battleIq && record.source !== PVP_ASYNC_SOURCE && lead ? momentumAfterForfeit(profile, [lead]) : {};
  return { ledger, userUpdates };
}

/** The player's lead fighter in an input-log issue: the first player-side fighter issued with HP above 0 (the sim's first fielded
 * slot, replay.ts firstFielded), mapped to its Holobot id. */
export function liveLeadHolobotId(issue: FightReplayIssueWire): string | undefined {
  const fighters = Array.isArray(issue.rules?.fighters) ? issue.rules.fighters : [];
  const first = fighters.find(f => Number(f.side) === 0 && Number(f.hp) > 0);
  return first ? issue.player.roster.find(slot => slot.fighterId === first.id)?.holobotId : undefined;
}

/** Does this fight's free end give a daily PvP attempt back? Only under duel-rules-10; the older rules spend it at the issue. */
function givesAttemptBack(record: RivalBattleRecord): boolean {
  return record.source === PVP_ASYNC_SOURCE && record.duel?.mode === 'input-log' && isRules10Id((record.duel as FightReplayIssueWire).rulesId);
}
const attemptOf = (record: RivalBattleRecord) => ({ battleId: record.battleId, opponentId: record.pvp?.opponentId, day: record.pvp?.day, seed: (record.duel as FightReplayIssueWire).seed });
/** For the daily list: an open duel-rules-10 fight that ran out or cannot be read any more. The sweep below closes it. */
export function holdsNoAttempt(record: RivalBattleRecord | undefined, nowMs: number): boolean {
  return !!record && !record.settlement && givesAttemptBack(record) && (nowMs > record.expiresAtMs || unreadableFight(record.duel));
}
export const closeFightsNobodyCanFinish = (db: Firestore, uid: string, nowMs: number): Promise<void> => sweepExpiredLiveBattles(db, uid, nowMs, battleIqEnabled());

/** Open-ledger entries already past their expiry (raw, tolerant: a malformed ledger is ruled by the caller's own transaction). */
function expiredLedgerIds(ledgerData: Record<string, unknown> | undefined, nowMs: number): string[] {
  const raw = ledgerData?.[RIVAL_OPEN_BATTLES_FIELD];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
  return Object.entries(raw as Record<string, unknown>).filter(([id, at]) => RIVAL_BATTLE_ID.test(id) && typeof at === 'number' && Number.isFinite(at) && nowMs > at).map(([id]) => id);
}

/** Open-ledger entries still in their time, as tolerant. */
function openLedgerIds(ledgerData: Record<string, unknown> | undefined, nowMs: number): string[] {
  try { return Object.keys(readOpenBattles(ledgerData, nowMs)); } catch { return []; }
}

/**
 * forfeit-is-loss (Pak 2026-11-11: timing out is a loss). On every rival touch (status, issue, settle, forfeit) and before the
 * request's own transaction, each LIVE (input-log) battle still listed in the open-battle ledger but past its TTL, unsettled, is
 * closed as the forfeit's loss: settlement didWin false, closedBy 'expired', settledAtMs = its expiry; per-rival cooldown from the
 * expiry (already over); the lead's win streak reset under HOLOCITY_BATTLE_IQ; nothing paid; HP as issued. Counted once: the closure
 * is the battle's settlement and its ledger entry is dropped in the same transaction. The ledger keeps an expired entry until the
 * next rival write, and every rival write runs this first, so no expired live battle is skipped. Legacy and resolver battles are
 * never touched (their expiry stays silent). Costs one ledger read when nothing is open; an open battle is read too, because one this
 * server cannot read any more closes at once without a loss, whatever its age (lib/unreadableFight).
 */
async function sweepExpiredLiveBattles(db: Firestore, uid: string, nowMs: number, battleIq: boolean): Promise<void> {
  const ledgerRef = db.doc(`rivalBattles/${uid}`), userRef = db.doc(`users/${uid}`), runRef = db.doc(`duelHealingRuns/${uid}`);
  const battleOf = (id: string) => db.doc(`rivalBattles/${uid}/battles/${id}`);
  const pre = (await ledgerRef.get()).data();
  const unread = (await Promise.all(openLedgerIds(pre, nowMs).map(async id => ({ id, record: (await battleOf(id).get()).data() as RivalBattleRecord | undefined }))))
    .filter(x => x.record && !x.record.settlement && unreadableFight(x.record.duel)).map(x => x.id);
  if (!unread.length && !expiredLedgerIds(pre, nowMs).length) return;
  const lost = await db.runTransaction(async tx => {
    const ledgerData = (await tx.get(ledgerRef)).data();
    const ids = [...expiredLedgerIds(ledgerData, nowMs), ...openLedgerIds(ledgerData, nowMs).filter(id => unread.includes(id))];
    if (!ids.length) return [];
    const user = await tx.get(userRef);
    if (!user.exists) return [];
    const stale: RivalBattleRecord[] = [];
    for (const id of ids) {
      const record = (await tx.get(battleOf(id))).data() as RivalBattleRecord | undefined;
      if (record && record.battleId === id && !record.settlement && record.duel?.mode === 'input-log' && Number.isFinite(record.expiresAtMs) && (nowMs > record.expiresAtMs || unread.includes(id))) stale.push(record);
    }
    if (!stale.length) return [];
    const dead = stale.filter(r => unreadableFight(r.duel)), duelRun = dead.length ? (await tx.get(runRef)).data() : undefined;
    // A daily PvP fight of duel-rules-10 that ran out although FIGHT! never appeared is a late free leave (ruleLeave), as a cup bout is; that one and one
    // that cannot be read any more give the attempt back.
    const pvpRef = db.doc(`pvpDaily/${uid}`), free = new Set(dead), ours = stale.filter(givesAttemptBack);
    let leaves: LeaveRuling['record'], daily = ours.length ? (await tx.get(pvpRef)).data() : undefined, dailyBack = false;
    for (const r of ours) {
      if (!free.has(r)) {
        const ruling = await ruleLeave(async path => leaves?.data ?? (await tx.get(db.doc(path))).data(), uid, 'rival', { rulesId: (r.duel as FightReplayIssueWire).rulesId, sinceMs: r.issuedAtMs, fightStartedAtMs: r.fightStartedAtMs }, nowMs);
        if (!ruling.free) continue;
        free.add(r); leaves = ruling.record;
      }
      const back = pvpGiveBack(daily, attemptOf(r));
      if (back) { daily = back; dailyBack = true; }
    }
    if (leaves) tx.set(db.doc(leaves.path), leaves.data);
    if (dailyBack) tx.set(pvpRef, daily!);
    let profile = user.data()!, ledger = ledgerData;
    const userUpdates: Record<string, unknown> = {};
    for (const record of stale) {
      if (free.has(record)) {
        // As left before FIGHT!: the slot is free, no loss, no cooldown, HP as issued; its healing run closes with the paid heals.
        const closed = closeRivalBattleNoPay(profile, record, record.battleId, Math.min(nowMs, record.expiresAtMs), LEFT_BEFORE_FIGHT_CLOSED_BY);
        const run = rivalSettleHp(duelRun, record.battleId) === 'r1' ? closeRunWrites(duelRun as DuelRunRecord, profile, nowMs, 'battle_closed') : undefined;
        Object.assign(userUpdates, closed.userUpdates, run?.holobotVitals ? { holobotVitals: run.holobotVitals } : {});
        ledger = { ...ledger, [RIVAL_OPEN_BATTLES_FIELD]: openBattlesAfterSettle(readOpenBattles(ledger, nowMs), record.battleId), [RIVAL_LAST_SETTLED_FIELD]: readRivalLastSettled(ledger) };
        tx.update(battleOf(record.battleId), closed.battleUpdates);
        if (run) tx.set(runRef, run.record);
      } else {
        const closed = closeRivalBattleNoPay(profile, record, record.battleId, record.expiresAtMs, 'expired');
        const loss = forfeitLossWrites(profile, record, ledger, record.battleId, nowMs, battleIq, record.expiresAtMs);
        Object.assign(userUpdates, closed.userUpdates, loss.userUpdates);
        ledger = { ...ledger, ...loss.ledger };
        tx.update(battleOf(record.battleId), closed.battleUpdates);
      }
      profile = { ...profile, ...userUpdates };
    }
    if (Object.keys(userUpdates).length) tx.update(userRef, userUpdates);
    tx.set(ledgerRef, { [RIVAL_OPEN_BATTLES_FIELD]: ledger![RIVAL_OPEN_BATTLES_FIELD], [RIVAL_LAST_SETTLED_FIELD]: ledger![RIVAL_LAST_SETTLED_FIELD] });
    return dead;
  });
  for (const r of lost) logUnreadableFight('rival', r.battleId, r.duel);
}
