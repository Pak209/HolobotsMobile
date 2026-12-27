import { Firestore, Transaction } from 'firebase-admin/firestore';
import { ArenaError, readArenaMatchRecord } from '../arena/arenaMatchStore';
import { playerWonABout, readArenaBracket } from '../story/arenaBracket';
import { CUP_LIVE_PLAYER_ID, CupLiveError, readCupLive } from '../story/cupLive';
import { StoryError } from '../story/storyFlags';
import { claimIntroStep, INTRO_QUEST_STEPS, IntroQuestError, introStatusReply, readIntroQuestState, readRivalWinsForQuest, validateIntroCommand } from '../lib/introQuests';

/**
 * DECISIONS #46 intro quests. Chain state lives at introQuests/{uid}: top-level, server-only (rules
 * deny every client read/write), so a client can neither forge progress nor delete the doc to replay
 * rewards. The uid always comes from authentication.
 */

/**
 * Whether the pilot has captured `holobotId`, from server-only sources only:
 * 1. the wild session roster (wildEncounterSessions/{uid}.entries: availability "owned", source "capture"), or
 * 2. a captured receipt for that Holobot (covers a capture of a Holobot already owned from another source,
 *    which leaves the roster entry's source unchanged). Bounded: limit(1).
 * The client-writable users/{uid}.holobots array is never trusted.
 */
async function hasCaptured(db: Firestore, tx: Transaction, uid: string, holobotId: string): Promise<boolean> {
  const session = await tx.get(db.doc(`wildEncounterSessions/${uid}`));
  const entries = session.exists ? session.data()?.entries : undefined;
  if (Array.isArray(entries) && entries.some(e => e && e.holobotId === holobotId && e.availability === 'owned' && e.source === 'capture')) return true;
  if (!session.exists) return false;
  const receipts = await tx.get(db.collection(`wildEncounterSessions/${uid}/receipts`)
    .where('reply.captureResult.holobotId', '==', holobotId)
    .where('reply.captureResult.captured', '==', true)
    .limit(1));
  return !receipts.empty;
}

/** Recent matches checked for a win since the step became current: more closes than this before a claim is not expected. */
export const INTRO_ARENA_MATCH_LIMIT = 100;

/** C7.25 / P34: whether the pilot won at least one bout in this cup, from its server-only bracket (arenaBrackets/{uid}/brackets), recomputed before it is trusted. */
async function wonACupBout(db: Firestore, tx: Transaction, uid: string, matchId: string, live: boolean): Promise<boolean> {
  if (live) { // cup-live-1: only a bout the host replayed counts
    const saved = await tx.get(db.doc(`arenaBrackets/${uid}/live/${matchId}`));
    try { return saved.exists && readCupLive(saved.data()).rows.some(r => r.how === 'live' && r.winnerId === CUP_LIVE_PLAYER_ID); }
    catch (e) { if (e instanceof CupLiveError) return false; throw e; }
  }
  const snap = await tx.get(db.doc(`arenaBrackets/${uid}/brackets/${matchId}`));
  if (!snap.exists) return false;
  try {
    const bracket = readArenaBracket(snap.data()!.bracket);
    return bracket.matchId === matchId && playerWonABout(bracket);
  } catch (e) {
    if (e instanceof StoryError) return false;
    throw e;
  }
}

/**
 * Whether the pilot has an Arena win closed after `sinceMs`, from the server-only arenaMatches/{uid}/matches
 * records (rules deny every depth; both the CPU and bracket settle paths write them). Single-field range + order, so
 * no composite index. A record that fails the Arena host's validator never counts, and does not block a later win.
 * ANY Arena win counts for now (Pak, 2026-11-08), including a legacy CPU settle whose outcome the client reports.
 * C7.25 / P34 (2026-12-24): one bout won in a cup also counts, however that cup ended. A cup is dated by its close like every other
 * match, so an open cup counts once it is over. Bracket docs are read only when no plain win was found.
 * Tighten this to server-resolved wins (match.duel resolver or the host bracket) once plan-and-send is live.
 */
async function hasArenaWinSince(db: Firestore, tx: Transaction, uid: string, sinceMs: number): Promise<boolean> {
  const snap = await tx.get(db.collection(`arenaMatches/${uid}/matches`).where('closedAtMs', '>', sinceMs).orderBy('closedAtMs', 'desc').limit(INTRO_ARENA_MATCH_LIMIT));
  const cups: { matchId: string; live: boolean }[] = [];
  for (const doc of snap.docs) {
    try {
      const m = readArenaMatchRecord(doc.data(), doc.id);
      if (m.state === 'settled' && m.settlementReceipt.outcome === 'win') return true;
      if (m.tournament && m.bracket) cups.push({ matchId: m.matchId, live: m.bracket.live === true });
    } catch (e) {
      if (!(e instanceof ArenaError)) throw e;
    }
  }
  for (const cup of cups) if (await wonACupBout(db, tx, uid, cup.matchId, cup.live)) return true;
  return false;
}

export async function transactIntroQuest(db: Firestore, uid: string, raw: unknown, nowMs: number = Date.now()) {
  const command = validateIntroCommand(raw);
  const userRef = db.doc(`users/${uid}`);
  const questRef = db.doc(`introQuests/${uid}`);
  return db.runTransaction(async tx => {
    const user = await tx.get(userRef);
    if (!user.exists) throw new IntroQuestError('unavailable');
    const profile = user.data()!;
    const questDoc = await tx.get(questRef);
    const { state } = readIntroQuestState(questDoc.exists ? questDoc.data() : undefined, nowMs, readRivalWinsForQuest(profile));
    if (command.operation === 'status') return introStatusReply(state, profile);
    // Gather verification facts before any write (Firestore transactions read first).
    const step = INTRO_QUEST_STEPS.find(s => s.stepId === command.stepId)!;
    const isCurrent = step.stepId === INTRO_QUEST_STEPS[state.currentIndex]?.stepId && !state.claims[step.stepId];
    const capturedHolobot = step.kind === 'capture' && isCurrent ? await hasCaptured(db, tx, uid, step.holobotId) : false;
    const arenaWonSinceStepStart = step.kind === 'arena' && isCurrent ? await hasArenaWinSince(db, tx, uid, state.stepStartedAtMs) : false;
    const r = claimIntroStep(state, profile, command, nowMs, { captured: id => id === step.holobotId && capturedHolobot, arenaWonSinceStepStart });
    if (Object.keys(r.userUpdates).length) tx.update(userRef, r.userUpdates);
    if (r.state) tx.set(questRef, r.state);
    return r.reply;
  });
}
