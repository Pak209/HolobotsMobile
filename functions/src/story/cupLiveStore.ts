/**
 * cup-live-1, the store behind tournamentBracketHost. An entry is live only when its paid match carries the pins (arenaMatchStore `cupLive`).
 * Every other cup goes the old way; so does a live entry that an app without live bouts starts first (the first start owns match.bracket).
 * arenaBrackets/{uid}/live/{matchId} = the state; .../bouts/{battleId} = the fight block and, once settled, the receipt.
 * The match is closed only by the bracket's own two helpers: one pay, today's quote, the prize after it.
 */
import { logUnreadableFight, unreadableFight } from '../lib/unreadableFight';
import { randomBytes } from 'node:crypto';
import { DocumentReference, Firestore } from 'firebase-admin/firestore';
import { ArenaError, cancelArenaBracketRecord, readArenaMatchRecord, settleArenaBracketRecord } from '../arena/arenaMatchStore';
import { recordAccountRepair, RepairChange } from '../lib/accountRepairAudit';
import { ActivityError, arenaOpen } from '../lib/arenaActivity';
import { ARENA_TIERS } from '../lib/arenaEconomy';
import { CUP_PRIZE_SCHEMA, CupId, cupPrizeView, readCupPrizeLedger } from '../lib/cupRewards';
import { duelFighterFromCombatant } from '../lib/duelResolver';
import { HealthError } from '../lib/rivalHealth';
import { FIGHT_STARTED_OPERATION, LeaveRuling, ruleLeave } from '../lib/leftBeforeFight';
import { playerCombatant, RivalError } from '../lib/rivalLadder';
import { rivalScalingEnabled } from '../lib/rivalScaling';
import { duelLessonsOf, duelLessonUpdates } from '../lib/rules10Issue';
import { firstRead } from '../lib/txFirstRead';
import { FIGHT_PLAUSIBILITY_COLLECTION } from '../rival/rivalBattleStore';
import { FIGHT_ATTRS_FLAG, FIGHT_CHASE_FLAG, FIGHT_RECEIPT_FIELD, FIGHT_REPLAY_FLAG, FightReplayIssueWire } from '../shared/fightReplayContract';
import { FightReplayError, FightReplayVerdict, verifyFightReplay } from '../sim/fight/replay';
import { ARENA_BRACKET_SCHEMA, createArenaBracket } from './arenaBracket';
import { gatheringRoster } from './arenaGathering';
import { ARENA_TOURNAMENT_SCHEMA, tournamentAdmission } from './arenaTournament';
import { createCupLive, CUP_LIVE_PLAYER_ID, CUP_LIVE_RANK_TIER, CUP_LIVE_SCHEMA, CupBoutResult, cupBoutResult, cupBoutSeed, cupLiveClose, CupLiveCommand, cupLiveEnabled, CupLiveError, cupLiveOrder,
  CupLiveOpenBout, CupLiveState, cupLiveView, expireCupLive, giveBackBout, giveUpCup, leaveCupBout, markCupBout, nextCupBout, openCupBout, readCupLive, settleCupBout, validateCupLiveCommand } from './cupLive';
import { cupBoutDuel } from './cupLiveIssue';
import { readStoryFlags, StoryError, storyFlagsForReply } from './storyFlags';
import { bracketEntrants } from './tournamentBracketStore';
import { transactTournamentResult } from './tournamentResultStore';

type Data = Record<string, any>;
/** Test seams only; the callable passes none. */
export type CupLiveOptions = { cupLive?: boolean; fightReplay?: boolean; fightChase?: boolean; fightAttrs?: boolean };

/** The replay runs once, outside the transaction, as in the Arena. Undefined = this is not the open bout. */
type Pre = { duel: FightReplayIssueWire; verdict?: FightReplayVerdict; mismatch?: Record<string, unknown> };
async function preVerify(liveRef: DocumentReference, c: CupLiveCommand): Promise<Pre | undefined> {
  if (c.operation !== 'settle') return undefined;
  const state = (await liveRef.get()).data();
  if (state?.open?.battleId !== c.battleId) return undefined;
  const duel = (await liveRef.collection('bouts').doc(c.battleId).get()).data()?.duel as FightReplayIssueWire | undefined;
  if (!duel) throw new CupLiveError('unavailable');
  try { return { duel, verdict: verifyFightReplay(duel, c.inputLog, { battleId: c.battleId }) }; } catch (e) {
    if (!(e instanceof FightReplayError)) throw e;
    if (e.code === 'invalid_issue') throw new CupLiveError('unavailable');
    // A log that cannot be read is no result: nothing is written and the bout stays open.
    if (e.code === 'invalid_log') throw new CupLiveError('invalid_request', undefined, { ...e.detail, reason: 'invalid_log' });
    return { duel, mismatch: e.detail };
  }
}

function citizens(uid: string, m: Data) {
  const tier = ARENA_TIERS.findIndex(t => t.id === m.tierId);
  return gatheringRoster(uid).map(r => ({ entrantId: r.citizenId, pilotName: r.pilotName, holobotId: r.holobotId,
    fighter: duelFighterFromCombatant({ ...playerCombatant(r.holobotId, { name: r.holobotId.toUpperCase(), level: m.opponent.level }), tier }) }));
}

function closeMatch(profile: Data, m: Data, s: CupLiveState, nowMs: number): { updates: Data; match: Data; repairs: readonly RepairChange[] } {
  const end = cupLiveClose(s)!;
  if (end.helper === 'cancel') return { ...cancelArenaBracketRecord(profile, m, end.playerHealth, nowMs, end.healthSinceMs), repairs: [] };
  const rival = s.citizens.find(x => x.entrantId === end.opponentId)!;
  return settleArenaBracketRecord(profile, m, { ...rival.fighter, level: m.opponent.level, name: rival.holobotId.toUpperCase() }, end.playerHealth, end.opponentHealth, end.won, nowMs);
}

/** An open bout whose fight cannot be read any more (lib/unreadableFight) is given back, as one left before FIGHT!; the cup goes on. */
async function releaseUnreadableBout(db: Firestore, liveRef: DocumentReference, nowMs: number): Promise<void> {
  const pre = (await liveRef.get()).data(), battleId = pre?.open?.battleId;
  if (typeof battleId !== 'string' || !battleId || !(nowMs <= pre!.expiresAtMs)) return;
  const duel = (await liveRef.collection('bouts').doc(battleId).get()).data()?.duel;
  if (!unreadableFight(duel)) return;
  const done = await db.runTransaction(async tx => {
    const s = readCupLive((await tx.get(liveRef)).data());
    if (s.open?.battleId !== battleId) return false;
    tx.set(liveRef, giveBackBout(s));
    return true;
  });
  if (done) logUnreadableFight('cup', battleId, duel);
}

export async function transactCupLive(db: Firestore, uid: string, raw: unknown, nowMs = Date.now(), options: CupLiveOptions = {}) {
  const c = validateCupLiveCommand(raw);
  if (!Number.isSafeInteger(nowMs) || nowMs < 0) throw new CupLiveError('invalid_request');
  // Made once, outside the retries. No request carries a seed or an id.
  const seed = randomBytes(4).readUInt32BE(0), fightSeed = randomBytes(32).toString('hex'), newBattleId = `cb_${randomBytes(16).toString('hex')}`;
  const userRef = db.doc(`users/${uid}`), leaseRef = db.doc(`arenaMatches/${uid}`), matchRef = db.doc(`arenaMatches/${uid}/matches/${c.matchId}`);
  const liveRef = db.doc(`arenaBrackets/${uid}/live/${c.matchId}`), bracketRef = db.doc(`arenaBrackets/${uid}/brackets/${c.matchId}`), boutRef = (id: string) => liveRef.collection('bouts').doc(id);
  try {
    await releaseUnreadableBout(db, liveRef, nowMs);
    const pre = await preVerify(liveRef, c);
    const out = await db.runTransaction(async tx => {
      const read = await firstRead(tx, [userRef, matchRef, leaseRef, liveRef]);
      const user = await read(userRef), matchSnap = await read(matchRef), lease = (await read(leaseRef)).data(), live = await read(liveRef);
      if (!user.exists) throw new CupLiveError('unavailable');
      if (!matchSnap.exists) throw new CupLiveError('not_admitted');
      const profile = user.data()!, m = readArenaMatchRecord(matchSnap.data(), c.matchId);
      if (!m.tournament || !m.cupLive) throw new CupLiveError('not_admitted');
      const holds = arenaOpen(lease) && lease?.matchId === m.matchId;
      const answer = (s: CupLiveState, match: Data, alreadyProcessed: boolean, extra: Data = {}) => ({ state: s, refuse: undefined as CupLiveError | undefined,
        reply: { schemaVersion: CUP_LIVE_SCHEMA, matchId: m.matchId, alreadyProcessed, cup: cupLiveView(s, nowMs), ...extra,
          ...(cupLiveClose(s) ? { settlement: match.settlementReceipt?.settlement ?? null } : {}),
          ...(cupLiveClose(s) && 'progression' in c && c.progression ? { progression: match.progression ?? [] } : {}) } as Data });

      if (!live.exists) {
        if (c.operation !== 'start' || m.state !== 'issued' || m.bracket || !holds) throw new CupLiveError('not_admitted');
        // Switched off since the payment: the app starts the automatic cup with the same entry, or cancels it for a refund.
        if (!(options.cupLive ?? cupLiveEnabled())) throw new CupLiveError('live_unavailable');
        if (!readStoryFlags(profile.storyFlags).arenaGatheringSeen) throw new CupLiveError('not_admitted');
        tournamentAdmission(profile.storyFlags, m.tournament.tournamentId, m.entrant.level);
        if (nowMs > m.expiresAtMs) throw new CupLiveError('match_expired');
        const field = citizens(uid, m), { holobotId, level, maxHealth, currentHealth } = m.entrant;
        const s = createCupLive({ matchId: m.matchId, tournamentId: m.tournament.tournamentId, seed, fightSeed, nowMs, expiresAtMs: m.expiresAtMs,
          player: { holobotId, level, maxHealth, currentHealth }, citizens: field, order: cupLiveOrder(seed, uid, m.matchId, [CUP_LIVE_PLAYER_ID, ...field.map(x => x.entrantId)]) });
        const bound = { ...m, state: 'active', startedAtMs: nowMs, bracket: { schemaVersion: ARENA_BRACKET_SCHEMA, matchId: m.matchId, boundAtMs: nowMs, live: true } };
        readArenaMatchRecord(bound, m.matchId);
        tx.set(matchRef, bound); tx.create(liveRef, s); tx.set(leaseRef, { ...lease, cup: { tournamentId: s.tournamentId, started: true } });
        // Code from before live cups knows only this record: with it an open cup can be ended there too (its sweep, its own calls).
        tx.set(bracketRef, { schemaVersion: ARENA_BRACKET_SCHEMA, bracket: createArenaBracket(m.matchId, s.tournamentId, seed, bracketEntrants(uid, m, seed)), cancelled: false });
        return answer(s, bound, false);
      }

      const stored = readCupLive(live.data()), wasOver = cupLiveClose(stored) !== null;
      if (stored.matchId !== m.matchId || stored.tournamentId !== m.tournament.tournamentId || m.bracket?.live !== true) throw new CupLiveError('unavailable');
      const counted = c.operation === 'settle' && stored.rows.some(r => r.battleId === c.battleId && r.how === 'live');
      const ruleOf = async (open: CupLiveOpenBout) => ruleLeave(async path => (await read(db.doc(path))).data(), uid, 'cup',
        { rulesId: ((await read(boutRef(open.battleId))).data()?.duel as FightReplayIssueWire | undefined)?.rulesId, sinceMs: open.issuedAtMs, fightStartedAtMs: open.fightStartedAtMs }, nowMs);
      // A bout that ran out although FIGHT! never appeared (the app was closed in the countdown) is a late free leave, not a lost cup.
      let ruling: LeaveRuling = { free: false }, held = stored;
      if (stored.open && nowMs > stored.open.expiresAtMs && nowMs <= stored.expiresAtMs && c.operation !== 'give_up' && !(c.operation === 'leave' && !c.leftBeforeFight)) {
        ruling = await ruleOf(stored.open);
        if (ruling.free) held = giveBackBout(stored);
      }
      const s = expireCupLive(held, nowMs), ranOut = s !== held;
      const openDoc = counted ? (await read(boutRef((c as { battleId: string }).battleId))).data() : c.operation === 'bout' && s.open ? (await read(boutRef(s.open.battleId))).data() : undefined;
      let next = s, already = true, extra: Data = {}, refuse: CupLiveError | undefined;
      const updates: Data = {};
      if (counted) extra = { [FIGHT_RECEIPT_FIELD]: openDoc?.receipt ?? null };
      else if (ranOut && (c.operation === 'bout' || c.operation === 'settle' || c.operation === 'leave' || c.operation === FIGHT_STARTED_OPERATION)) refuse = new CupLiveError(s.endedBy === 'bout_expired' ? 'bout_expired' : 'match_expired');
      else if (c.operation === 'bout') {
        const bout = nextCupBout(s);
        let duel: FightReplayIssueWire | null = null;
        if (bout) {
          if (options.fightReplay ?? process.env[FIGHT_REPLAY_FLAG] === '1') {
            const them = s.citizens.find(x => x.entrantId === bout.opponentId)!;
            duel = cupBoutDuel({ battleId: newBattleId, seed: cupBoutSeed(s, bout.round), rankTier: CUP_LIVE_RANK_TIER[s.tournamentId],
              entrant: m.entrant as Parameters<typeof cupBoutDuel>[0]['entrant'], pins: m.cupLive, playerHealth: s.player.currentHealth,
              opponentId: them.holobotId, opponentLevel: m.opponent.level, opponentHealth: them.currentHealth,
              flags: { chase: options.fightChase ?? process.env[FIGHT_CHASE_FLAG] === '1', attrs: options.fightAttrs ?? process.env[FIGHT_ATTRS_FLAG] === '1',
                rivalScale: rivalScalingEnabled(), lessonBits: duelLessonsOf(profile) } });
          }
          if (!duel) throw new CupLiveError('live_unavailable');
        }
        const o = openCupBout(s, { battleId: newBattleId, requestId: c.requestId, expectedRound: c.expectedRound, rulesHash: duel?.rulesHash ?? s.open?.rulesHash ?? '0'.repeat(64) }, nowMs);
        const { battleId, round, opponentId, issuedAtMs, expiresAtMs } = o.state.open!;
        const block = duel ?? openDoc?.duel;
        next = o.state; already = !o.opened;
        extra = { battleId, round, opponentId, issuedAtMs, expiresAtMs, ...(o.serveDuel && block ? { duel: block } : { duelWithheld: true }) };
        if (o.opened) tx.create(boutRef(battleId), { schemaVersion: CUP_LIVE_SCHEMA, matchId: m.matchId, round, duel });
      } else if (c.operation === 'settle') {
        if (s.open?.battleId !== c.battleId) throw new CupLiveError(wasOver ? 'cup_over' : 'unknown_bout');
        if (!pre || pre.duel.rulesHash !== s.open.rulesHash) throw new CupLiveError('unavailable'); // opened after the first read: send the log again
        const verdict = pre.verdict, result: CupBoutResult = verdict ? cupBoutResult(s, verdict.receipt) : { kind: 'mismatch' };
        const r = settleCupBout(s, c.battleId, result, nowMs);
        next = r.state; already = r.alreadyProcessed;
        if (verdict) {
          extra = { [FIGHT_RECEIPT_FIELD]: verdict.receipt };
          Object.assign(updates, duelLessonUpdates(profile, verdict.lessonBits));
          tx.set(boutRef(c.battleId), { schemaVersion: CUP_LIVE_SCHEMA, matchId: m.matchId, round: s.open.round, duel: pre.duel, receipt: verdict.receipt });
          const { winner, inputsHash, rulesId, endTick } = verdict.receipt;
          if (winner === 'player' && verdict.plausibility.flagged) tx.set(db.doc(`${FIGHT_PLAUSIBILITY_COLLECTION}/${uid}_${c.battleId}`),
            { uid, matchId: m.matchId, battleId: c.battleId, source: 'cup', flaggedAtMs: nowMs, ...verdict.plausibility, inputsHash, rulesId, endTick, reviewed: false });
        } else refuse = new CupLiveError('replay_mismatch', undefined, pre.mismatch);
      } else if (c.operation === 'leave') {
        const open = s.open?.battleId === c.battleId ? s.open : undefined;
        if (open && c.leftBeforeFight) ruling = await ruleOf(open);
        const r = leaveCupBout(s, c.battleId, ruling.free, nowMs);
        next = r.state; already = r.alreadyProcessed; extra = { free: r.free };
      } else if (c.operation === FIGHT_STARTED_OPERATION) {
        const r = markCupBout(s, c.battleId, nowMs);
        if (r.state !== stored) tx.set(liveRef, r.state);
        if (ruling.record) tx.set(db.doc(ruling.record.path), ruling.record.data);
        return { state: r.state, refuse, reply: { schemaVersion: CUP_LIVE_SCHEMA, matchId: m.matchId, battleId: c.battleId, ...r.reply } as Data };
      } else if (c.operation === 'give_up') { const r = giveUpCup(s, nowMs); next = r.state; already = r.alreadyProcessed; }

      if (c.operation === 'resume') already = !ranOut;
      let match: Data = m;
      if (cupLiveClose(next) && !wasOver) {
        if (m.state !== 'active' || !holds) throw new CupLiveError('unavailable');
        const closed = closeMatch(profile, m, next, nowMs);
        match = closed.match; Object.assign(updates, closed.updates);
        tx.set(matchRef, match); tx.set(leaseRef, { ...lease, open: false, closedAtMs: nowMs }); tx.delete(bracketRef);
        recordAccountRepair(db, tx, uid, 'tournamentBracketHost.cupLive', closed.repairs, nowMs);
      }
      if (Object.keys(updates).length) tx.update(userRef, updates);
      if (next !== stored) tx.set(liveRef, next);
      if (ruling.record) tx.set(db.doc(ruling.record.path), ruling.record.data);
      return { ...answer(next, match, already, extra), refuse };
    });
    if (out.refuse) throw out.refuse; // only after the close is stored
    if (out.state.phase !== 'won' || c.operation === FIGHT_STARTED_OPERATION) return out.reply;
    return { ...out.reply, ...await prize(db, uid, out.state, 'prize' in c && c.prize, nowMs) };
  } catch (e) {
    if (e instanceof ArenaError) throw new StoryError(e.code);
    if (e instanceof ActivityError || e instanceof HealthError || e instanceof RivalError || e instanceof RangeError) throw new CupLiveError('unavailable');
    throw e;
  }
}

/** After a won final, a second transaction as in the automatic cup. A lost answer is made good by any later call on this cup. */
async function prize(db: Firestore, uid: string, s: CupLiveState, asked: boolean, nowMs: number): Promise<Data> {
  try {
    const done = await transactTournamentResult(db, uid, { schemaVersion: ARENA_TOURNAMENT_SCHEMA, tournamentId: s.tournamentId, matchId: s.matchId, ...(asked ? { prizeSchema: CUP_PRIZE_SCHEMA } : {}) }, nowMs);
    return { storyFlags: done.storyFlags, ...('cupPrize' in done ? { cupPrize: done.cupPrize } : {}) };
  } catch (e) {
    if (!(e instanceof StoryError) || e.code !== 'already_won') throw e;
    const storyFlags = storyFlagsForReply(readStoryFlags((await db.doc(`users/${uid}`).get()).data()?.storyFlags));
    if (!asked) return { storyFlags };
    const paid = readCupPrizeLedger((await db.doc(`cupPrizes/${uid}`).get()).data())?.prizes[s.tournamentId as CupId];
    return { storyFlags, cupPrize: paid && paid.matchId === s.matchId ? cupPrizeView(paid, true) : null };
  }
}
