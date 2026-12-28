import { Firestore } from 'firebase-admin/firestore';
import { ArenaError, readArenaMatchRecord } from '../arena/arenaMatchStore';
import { ARENA_TOURNAMENT_SCHEMA, requireNextTournament, tournamentIndex, tournamentLevel } from './arenaTournament';
import { StoryError, storyFlagsForReply } from './storyFlags';
import { BATTLE_PROGRESSION_SCHEMA } from '../lib/battleProgression';
import { firstRead } from '../lib/txFirstRead';
import { applyCupPrize, CUP_PRIZE_SCHEMA, CupId, cupPrizeView, readCupPrizeLedger } from '../lib/cupRewards';

/** Consumes only an authenticated account's host-issued, tournament-tagged win.
 * No outcome/level/win count is accepted from the request. Existing practice-sim
 * receipts retain their documented client-observed-combat trust boundary.
 */
/**
 * First win of a cup: the one-time prize (lib/cupRewards.ts) is paid in the transaction that advances tournamentsWon, and
 * the receipt goes to the server-only cupPrizes/{uid}, so it is once per cup even if the flags are ever reset. Replies are
 * unchanged unless the request carries `prizeSchema` (`cupPrize` is opt-in: Unity's bracket reader rejects unknown keys).
 */
export async function transactTournamentResult(db: Firestore, uid: string, raw: unknown, nowMs: number = Date.now()) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new StoryError('invalid_request');
  const c = raw as Record<string, unknown>;
  if (c.schemaVersion !== ARENA_TOURNAMENT_SCHEMA || typeof c.matchId !== 'string'
    || !/^am_[a-f0-9]{32}$/.test(c.matchId)
    || Object.keys(c).some(k => !['schemaVersion','tournamentId','matchId','prizeSchema','progressionSchema'].includes(k))
    || (c.prizeSchema !== undefined && c.prizeSchema !== CUP_PRIZE_SCHEMA)
    || (c.progressionSchema !== undefined && c.progressionSchema !== BATTLE_PROGRESSION_SCHEMA)) throw new StoryError('invalid_request');
  tournamentIndex(c.tournamentId);
  const matchId = c.matchId;
  return db.runTransaction(async tx => {
    const userRef = db.doc(`users/${uid}`), matchRef = db.doc(`arenaMatches/${uid}/matches/${matchId}`), ledgerRef = db.doc(`cupPrizes/${uid}`);
    const read = await firstRead(tx, [userRef, matchRef, ledgerRef]);   // C4.1 lock order: one first read
    const snap = await read(userRef);
    if (!snap.exists) throw new StoryError('unavailable');
    const flags = requireNextTournament(snap.data()!.storyFlags,c.tournamentId);
    const matchSnap = await read(matchRef);
    if (!matchSnap.exists) throw new StoryError('unknown_match');
    let m;
    try { m = readArenaMatchRecord(matchSnap.data(),matchId); }
    catch (e) { if (e instanceof ArenaError) throw new StoryError('unavailable'); throw e; }
    if (m.tournament?.tournamentId !== c.tournamentId) throw new StoryError('invalid_match');
    if (m.entrant.level < tournamentLevel(c.tournamentId)) throw new StoryError('rank_too_low');
    if (m.state !== 'settled' || m.settlementReceipt?.outcome !== 'win') throw new StoryError('win_required');
    const tournamentsWon = flags.tournamentsWon + 1;
    // TODO: a later HoloZones story lane owns holoZonesArcBuilt. Preserve it here.
    const storyFlags = {...flags,tournamentsWon,arenaArcBuilt:tournamentsWon >= 3};
    const cupId = c.tournamentId as CupId;
    const ledgerSnap = await read(ledgerRef);
    const ledger = readCupPrizeLedger(ledgerSnap.exists ? ledgerSnap.data() : undefined);
    if (!ledger) throw new StoryError('unavailable');
    const paid = ledger.prizes[cupId];
    const fresh = paid ? null : applyCupPrize(snap.data()!,cupId,m.entrant.holobotId,matchId,nowMs,m.rewards79 === true);
    if (!paid && !fresh) throw new StoryError('unavailable');
    tx.update(userRef,{storyFlags,...(fresh?.userUpdates ?? {})});
    if (fresh) tx.set(ledgerRef,{schemaVersion:ledger.schemaVersion,prizes:{...ledger.prizes,[cupId]:fresh.receipt}});
    // phone-parity C19: the reply reports holoZonesArcBuilt as the zone gate sees it; tx.update above persists the stored flags.
    return {schemaVersion:ARENA_TOURNAMENT_SCHEMA,tournamentId:c.tournamentId,matchId,storyFlags:storyFlagsForReply(storyFlags),
      ...(c.prizeSchema === CUP_PRIZE_SCHEMA ? {cupPrize:cupPrizeView(paid ?? fresh!.receipt,!!paid)} : {}),
      ...(c.progressionSchema === BATTLE_PROGRESSION_SCHEMA ? {progression:m.progression ?? []} : {})};
  });
}
