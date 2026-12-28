/**
 * cup-live-1: the player's own cup bouts as live duels. Types and pure rules only. Called by story/cupLiveStore.ts, behind
 * tournamentBracketHost (no callable of its own). SWITCHED OFF: without HOLOCITY_CUP_LIVE no entry can be paid for it.
 *
 * It sits on the live duel that exists: the fight is issued by rival/fightReplayIssue (story/cupLiveIssue.ts here), checked by
 * sim/fight/replay.verifyFightReplay, and the cup is closed by arenaMatchStore's settleArenaBracketRecord or
 * cancelArenaBracketRecord. This file only decides what happens to the cup between those calls.
 *
 * Rules kept from the automatic cup (story/arenaBracket.ts): nine entrants, the last two of the draw play in, HP carries between
 * rounds, bouts of two citizens are resolved by the host with the resolver, one pay at the end of the cup.
 * New: the host never plays the player's bout, it waits for a verified fight; between two bouts a part of the health comes back
 * (CUP_LIVE_REST); every bout is a duel-rules-10 fight against a rival of the cup's rank (CUP_LIVE_RANK_TIER); a bout may be
 * left until FIGHT! (lib/leftBeforeFight) and is then the same fight again, after FIGHT! leaving loses the cup.
 *
 * Nothing here pays, charges or reads a price.
 * Pure module: no firebase import, no clock, no randomness (ids, seeds and the time are passed in).
 */
import { createHash } from 'node:crypto';
import { DuelFighterStats, DuelReceipt, resolveDuel } from '../lib/duelResolver';
import { FIGHT_STARTED_OPERATION, FightMark, fightMarkReply, LEFT_BEFORE_FIGHT_CLOSED_BY, LEFT_BEFORE_FIGHT_FIELD, readLeftBeforeFight } from '../lib/leftBeforeFight';
import { liveWinWaitMs } from '../lib/liveWinClock';
import { ledgerHealthAfterFight } from '../lib/partStats';
import { BATTLE_PROGRESSION_SCHEMA } from '../lib/battleProgression';
import { CUP_PRIZE_SCHEMA } from '../lib/cupRewards';
import { RIVAL_BATTLE_TTL_MS } from '../lib/rivalLadder';
import { rules10Enabled } from '../lib/rules10Issue';
import { FIGHT_LOG_FIELD, FIGHT_REPLAY_FLAG, FightReceiptWire } from '../shared/fightReplayContract';
import { TournamentId, tournamentIndex } from './arenaTournament';

export const CUP_LIVE_SCHEMA = 'cup-live-1';
/** Host env flag, default off. ON only for exactly "1", and only together with the live duel (HOLOCITY_FIGHT_REPLAY) and duel-rules-10
 * (HOLOCITY_RULES_10). It decides over new entries and starts; a cup that has begun is fought to its end. */
export const CUP_LIVE_FLAG = 'HOLOCITY_CUP_LIVE';
export function cupLiveEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env[CUP_LIVE_FLAG] === '1' && env[FIGHT_REPLAY_FLAG] === '1' && rules10Enabled(env);
}

/** The rival's rank in each cup, as the rival tier that picks it (rival/fightReplayIssue.fightRankForTier): Starter, Champion, Rare, Elite. */
export const CUP_LIVE_RANK_TIER: Readonly<Record<TournamentId, number>> = Object.freeze({ starter: 2, champion: 4, rare: 6, legends: 8 });
/** The part of their full health that comes back between two bouts, never above what they entered the cup with: the player, and every citizen still in. */
export const CUP_LIVE_REST: Readonly<{ player: number; rival: number }> = Object.freeze({ player: 0.5, rival: 0.25 });

/** One bout, from the host's issue to its last accepted settle: as long as a rival fight waits for its result, so a phone that is offline
 * after a fight can still send it. After FIGHT! it is lost then; before, it comes again (cupLiveStore). */
export const CUP_LIVE_BOUT_TTL_MS = RIVAL_BATTLE_TTL_MS;
/** The whole paid entry, from the payment: a day, so a player who leaves can come back in the evening. The automatic cup has 30 min. The
 * entry holds the account's Arena lease as long; giving the cup up frees it at any time. */
export const CUP_LIVE_ENTRY_TTL_MS = 24 * 60 * 60_000;
/** No new bout when less than this is left of the entry: a full 180 s fight, its countdown and its send must still fit. */
export const CUP_LIVE_MIN_LEFT_MS = 4 * 60_000;
/** The fight block (with its seed) is served again to the same request only this long after its issue. Later it stays hidden, so a
 * player who is losing cannot restart the app and fight the same bout again from the start. Short, because a duel-rules-10 fight
 * can be over in seconds; an app whose answer came later leaves the bout before FIGHT! and opens it again. */
export const CUP_LIVE_DUEL_RESEND_MS = 12_000;
/** How many of the last free leaves the cup remembers, to answer a repeat and to refuse a late copy of their request. */
const CUP_LIVE_LEAVES_KEPT = 20;
/** The fight core's tick rate (rules tickHz, fixed 30). */
export const CUP_LIVE_TICK_HZ = 30;

export const CUP_LIVE_PLAYER_ID = 'player';
/** Entrants left after round 0..4 (round 1 is the play-in). */
export const CUP_LIVE_SURVIVORS: readonly number[] = Object.freeze([9, 8, 4, 2, 1]);

export type CupLivePhase = 'ready' | 'bout_open' | 'won' | 'lost' | 'forfeited' | 'expired';
export type CupLiveEnd = 'final_won' | 'bout_lost' | 'bout_left' | 'replay_mismatch' | 'bout_expired' | 'gave_up' | 'entry_expired';
export type CupLiveErrorCode = 'invalid_request' | 'unavailable' | 'match_expired' | 'cup_over' | 'bout_open' | 'no_bout_open' | 'unknown_bout'
  | 'bout_expired' | 'too_fast' | 'entry_ending' | 'request_conflict' | 'not_admitted' | 'live_unavailable' | 'replay_mismatch';
export class CupLiveError extends Error {
  constructor(readonly code: CupLiveErrorCode, readonly retryAfterMs?: number, readonly detail?: Record<string, unknown>) { super(code); this.name = 'CupLiveError'; }
}

/** The player's Holobot on the HP ledger's own scale (the match's entrant), not the fight's scale. `entryHealth` = as it entered the cup;
 * `healthSinceMs` = when its last bout ended (null: none yet), from where the hours count for natural healing once the cup is closed. */
export type CupLivePlayer = { holobotId: string; level: number; maxHealth: number; currentHealth: number; entryHealth: number; healthSinceMs: number | null };
/** One citizen. `fighter` is the resolver fighter pinned at start; `currentHealth` is on that fighter's scale. */
export type CupLiveCitizen = { entrantId: string; pilotName: string; holobotId: string; fighter: DuelFighterStats; currentHealth: number };
/** One bout that is over. `how`: resolver = two citizens, played by the host; live = the player's verified fight; forfeit = the
 * player's bout, lost without a verified fight. Health = after the bout. `receipt`: resolver rows only, so the hall can show the bout. */
export type CupLiveRow = { rowId: string; round: number; leftId: string; rightId: string; winnerId: string; how: 'resolver' | 'live' | 'forfeit';
  leftHealth: number; rightHealth: number; battleId: string | null; receipt?: DuelReceipt };
/** The player's bout being fought. The fight block itself (rules, seed) is stored beside the state, never inside it. */
export type CupLiveOpenBout = { battleId: string; requestId: string; round: number; opponentId: string; rulesHash: string;
  issuedAtMs: number; expiresAtMs: number; playerHealth: number; opponentHealth: number } & FightMark;
/** Server only, never in a reply (cupLiveView leaves them out): `seed` decides the citizens' bouts of later rounds, `fightSeed` the player's fights. */
export type CupLiveState = {
  schemaVersion: typeof CUP_LIVE_SCHEMA; matchId: string; tournamentId: TournamentId; seed: number; fightSeed: string;
  startedAtMs: number; expiresAtMs: number; phase: CupLivePhase; endedBy: CupLiveEnd | null; endedAtMs: number | null;
  /** Rounds that are over, 0..4. */
  round: number; player: CupLivePlayer; citizens: CupLiveCitizen[]; remaining: string[]; rows: CupLiveRow[];
  open: CupLiveOpenBout | null; freeLeaves: { battleId: string; requestId: string }[];
};

const MATCH_ID = /^am_[a-f0-9]{32}$/;
/** cb = cup bout. */
export const CUP_BOUT_ID = /^cb_[a-f0-9]{32}$/;
const REQUEST_ID = /^[A-Za-z0-9_-]{8,80}$/;
const HASH = /^[a-f0-9]{64}$/;
const whole = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
const object = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const over = (s: CupLiveState) => s.phase !== 'ready' && s.phase !== 'bout_open';

// ---- Messages (the request side) ----

export type CupLiveCommand =
  | { operation: 'start'; matchId: string }
  | { operation: 'resume'; matchId: string; prize: boolean; progression: boolean }
  | { operation: 'bout'; matchId: string; requestId: string; expectedRound: number }
  | { operation: 'settle'; matchId: string; battleId: string; inputLog: unknown; prize: boolean; progression: boolean }
  | { operation: 'leave'; matchId: string; battleId: string; leftBeforeFight: boolean }
  | { operation: typeof FIGHT_STARTED_OPERATION; matchId: string; battleId: string }
  | { operation: 'give_up'; matchId: string };

/** Strict: an unknown operation, a missing or malformed field, or any extra key is invalid_request before any read. */
export function validateCupLiveCommand(raw: unknown): CupLiveCommand {
  const bad = () => new CupLiveError('invalid_request');
  if (!object(raw) || raw.schemaVersion !== CUP_LIVE_SCHEMA) throw bad();
  const fields: Record<string, readonly string[]> = {
    start: [], resume: ['prizeSchema', 'progressionSchema'], bout: ['requestId', 'expectedRound'],
    settle: ['battleId', FIGHT_LOG_FIELD, 'prizeSchema', 'progressionSchema'], leave: ['battleId', LEFT_BEFORE_FIGHT_FIELD], [FIGHT_STARTED_OPERATION]: ['battleId'], give_up: [],
  };
  const op = raw.operation, matchId = raw.matchId;
  if (typeof op !== 'string' || !Object.hasOwn(fields, op) || typeof matchId !== 'string' || !MATCH_ID.test(matchId)) throw bad();
  if (Object.keys(raw).some(k => !['schemaVersion', 'operation', 'matchId', ...fields[op]].includes(k))) throw bad();
  if (raw.prizeSchema !== undefined && raw.prizeSchema !== CUP_PRIZE_SCHEMA) throw bad();
  if (raw.progressionSchema !== undefined && raw.progressionSchema !== BATTLE_PROGRESSION_SCHEMA) throw bad();
  const asks = { prize: raw.prizeSchema !== undefined, progression: raw.progressionSchema !== undefined };
  if (op === 'start') return { operation: 'start', matchId };
  if (op === 'give_up') return { operation: 'give_up', matchId };
  if (op === 'resume') return { operation: 'resume', matchId, ...asks };
  if (op === 'bout') {
    if (typeof raw.requestId !== 'string' || !REQUEST_ID.test(raw.requestId) || !whole(raw.expectedRound) || raw.expectedRound > 3) throw bad();
    return { operation: 'bout', matchId, requestId: raw.requestId, expectedRound: raw.expectedRound };
  }
  if (typeof raw.battleId !== 'string' || !CUP_BOUT_ID.test(raw.battleId)) throw bad();
  if (op === 'settle') {
    const inputLog = raw[FIGHT_LOG_FIELD];
    if (typeof inputLog !== 'string' && !object(inputLog)) throw bad();
    return { operation: 'settle', matchId, battleId: raw.battleId, inputLog, ...asks };
  }
  if (op === FIGHT_STARTED_OPERATION) return { operation: op, matchId, battleId: raw.battleId };
  const leftBeforeFight = readLeftBeforeFight(raw);
  if (leftBeforeFight === null) throw bad();
  return { operation: 'leave', matchId, battleId: raw.battleId, leftBeforeFight };
}

// ---- The draw ----

/** The draw order of the nine ids: the automatic cup's recipe (tournamentBracketStore entrants) under this schema's name. */
export function cupLiveOrder(seed: number, uid: string, matchId: string, ids: readonly string[]): string[] {
  const key = (id: string) => createHash('sha256').update(JSON.stringify([CUP_LIVE_SCHEMA, seed, uid, matchId, id])).digest('hex');
  return ids.map(id => ({ id, key: key(id) })).sort((a, b) => a.key.localeCompare(b.key) || a.id.localeCompare(b.id)).map(r => r.id);
}

type Pair = { index: number; leftId: string; rightId: string };
/** The next round's byes and pairs. With nine left only the last two of the draw play; after that everybody does. */
function drawOf(remaining: readonly string[]): { byes: string[]; pairs: Pair[] } {
  const first = remaining.length === 9 ? 7 : 0, pairs: Pair[] = [];
  for (let i = first; i + 1 < remaining.length; i += 2) pairs.push({ index: Math.floor(i / 2), leftId: remaining[i], rightId: remaining[i + 1] });
  return { byes: remaining.slice(0, first), pairs };
}
const rowIdOf = (round: number, p: Pair) => `round_${round}_match_${p.index}`;
const holds = (p: Pair, id: string) => p.leftId === id || p.rightId === id;
function citizenOf(s: CupLiveState, id: string): CupLiveCitizen {
  const c = s.citizens.find(x => x.entrantId === id);
  if (!c) throw new CupLiveError('unavailable');
  return c;
}

/** Two citizens: the host plays it with the resolver, at the HP each one carries. */
function citizenRow(s: CupLiveState, round: number, p: Pair): CupLiveRow {
  const l = citizenOf(s, p.leftId), r = citizenOf(s, p.rightId);
  const seed = createHash('sha256').update(JSON.stringify([CUP_LIVE_SCHEMA, s.seed, round, p.index])).digest().readUInt32BE(0);
  const receipt = resolveDuel({ seed, player: [{ ...l.fighter, currentHealth: l.currentHealth }], opponent: [{ ...r.fighter, currentHealth: r.currentHealth }] });
  return { rowId: rowIdOf(round, p), round, leftId: p.leftId, rightId: p.rightId, winnerId: receipt.winner === 'player' ? p.leftId : p.rightId, how: 'resolver',
    leftHealth: receipt.playerFinal[0].currentHealth, rightHealth: receipt.opponentFinal[0].currentHealth, battleId: null, receipt };
}

function carry(s: CupLiveState, id: string, health: number): void {
  if (id === CUP_LIVE_PLAYER_ID) s.player.currentHealth = health; else citizenOf(s, id).currentHealth = health;
}

/** Closes one whole round: the player's row (when they fight in it) and every bout of two citizens, together. */
function closeRound(s: CupLiveState, mine: CupLiveRow | null): CupLiveState {
  const next = structuredClone(s), round = s.round + 1, draw = drawOf(s.remaining);
  next.remaining = [...draw.byes];
  for (const p of draw.pairs) {
    const own = holds(p, CUP_LIVE_PLAYER_ID);
    if (own && !mine) throw new CupLiveError('unavailable');
    const row = own ? mine! : citizenRow(s, round, p);
    carry(next, row.leftId, row.leftHealth); carry(next, row.rightId, row.rightHealth);
    next.rows.push(row); next.remaining.push(row.winnerId);
  }
  next.round = round;
  return next;
}

/** The rest between two bouts (CUP_LIVE_REST): the player and every citizen still in. The rows keep the health of the bout. */
function rest(s: CupLiveState): void {
  const after = (hp: number, max: number, entry: number, share: number) => Math.max(hp, Math.min(entry, hp + Math.floor(max * share)));
  s.player.currentHealth = after(s.player.currentHealth, s.player.maxHealth, s.player.entryHealth, CUP_LIVE_REST.player);
  for (const c of s.citizens) if (s.remaining.includes(c.entrantId)) c.currentHealth = after(c.currentHealth, c.fighter.maxHealth, c.fighter.currentHealth ?? c.fighter.maxHealth, CUP_LIVE_REST.rival);
}

// ---- Start ----

export type CupLiveStart = { matchId: string; tournamentId: TournamentId; seed: number; fightSeed: string; nowMs: number; expiresAtMs: number;
  player: Omit<CupLivePlayer, 'entryHealth' | 'healthSinceMs'>; citizens: readonly Omit<CupLiveCitizen, 'currentHealth'>[]; order: readonly string[] };
/** The bound live cup. When the player has a bye in the play-in, the play-in is resolved here, so the player's first step is a fight. */
export function createCupLive(i: CupLiveStart): CupLiveState {
  try { tournamentIndex(i.tournamentId); } catch { throw new CupLiveError('unavailable'); }
  const ids = [CUP_LIVE_PLAYER_ID, ...i.citizens.map(c => c.entrantId)], p = i.player;
  if (!MATCH_ID.test(i.matchId) || !whole(i.seed) || i.seed > 0xffffffff || !HASH.test(i.fightSeed) || !whole(i.nowMs) || !whole(i.expiresAtMs) || i.expiresAtMs <= i.nowMs
    || i.citizens.length !== 8 || new Set(ids).size !== 9 || i.order.length !== 9 || new Set(i.order).size !== 9 || i.order.some(id => !ids.includes(id))
    || !p.holobotId || !whole(p.level) || p.level < 1 || !finite(p.maxHealth) || p.maxHealth <= 0
    || !finite(p.currentHealth) || p.currentHealth <= 0 || p.currentHealth > p.maxHealth) throw new CupLiveError('unavailable');
  const citizens: CupLiveCitizen[] = [];
  for (const c of i.citizens) {
    const currentHealth = c.fighter.currentHealth ?? c.fighter.maxHealth;
    if (!c.entrantId || !c.pilotName || c.holobotId !== c.fighter.holobotId || !(currentHealth > 0)) throw new CupLiveError('unavailable');
    // The shared resolver checks every number of the fighter (as createArenaBracket does); the result is not used.
    try { resolveDuel({ seed: i.seed, player: [c.fighter], opponent: [c.fighter] }); } catch { throw new CupLiveError('unavailable'); }
    citizens.push({ ...structuredClone(c), currentHealth });
  }
  const s: CupLiveState = { schemaVersion: CUP_LIVE_SCHEMA, matchId: i.matchId, tournamentId: i.tournamentId, seed: i.seed, fightSeed: i.fightSeed, startedAtMs: i.nowMs,
    expiresAtMs: i.expiresAtMs, phase: 'ready', endedBy: null, endedAtMs: null, round: 0, player: { ...p, entryHealth: p.currentHealth, healthSinceMs: null }, citizens, remaining: [...i.order], rows: [],
    open: null, freeLeaves: [] };
  if (drawOf(s.remaining).pairs.some(x => holds(x, CUP_LIVE_PLAYER_ID))) return s;
  const next = closeRound(s, null);
  rest(next);
  return next;
}

// ---- The player's bout ----

export type CupLiveNextBout = { round: number; rowId: string; opponentId: string };
/** The bout the player fights next, or null when a bout is open or the cup is over. */
export function nextCupBout(s: CupLiveState): CupLiveNextBout | null {
  return s.phase === 'ready' ? ownPair(s) : null;
}
function ownPair(s: CupLiveState): CupLiveNextBout {
  const p = drawOf(s.remaining).pairs.find(x => holds(x, CUP_LIVE_PLAYER_ID));
  if (!p) throw new CupLiveError('unavailable');
  return { round: s.round + 1, rowId: rowIdOf(s.round + 1, p), opponentId: p.leftId === CUP_LIVE_PLAYER_ID ? p.rightId : p.leftId };
}

/** The seed of the player's fight in this round. Fixed for the cup, so a bout that was left for free comes again as the same fight. */
export function cupBoutSeed(s: Pick<CupLiveState, 'fightSeed'>, round: number): string {
  return createHash('sha256').update(JSON.stringify([CUP_LIVE_SCHEMA, s.fightSeed, round])).digest('hex');
}

/** May the fight block of the open bout still be sent to this request? (CUP_LIVE_DUEL_RESEND_MS, and never after FIGHT!.) */
export function mayServeDuel(open: CupLiveOpenBout, requestId: string, nowMs: number): boolean {
  return open.requestId === requestId && open.fightStartedAtMs === undefined && nowMs >= open.issuedAtMs && nowMs - open.issuedAtMs <= CUP_LIVE_DUEL_RESEND_MS;
}

/**
 * Opens the player's next bout. The caller has built the fight block first and passes its rulesHash. The same request while its
 * bout is open changes nothing (`opened` false); `serveDuel` says whether the block may be in the reply.
 */
export function openCupBout(s: CupLiveState, c: { battleId: string; requestId: string; expectedRound: number; rulesHash: string }, nowMs: number):
  { state: CupLiveState; opened: boolean; serveDuel: boolean } {
  if (!CUP_BOUT_ID.test(c.battleId) || !REQUEST_ID.test(c.requestId) || !HASH.test(c.rulesHash) || !whole(nowMs)) throw new CupLiveError('invalid_request');
  if (over(s)) throw new CupLiveError('cup_over');
  if (s.open) {
    if (s.open.requestId !== c.requestId) throw new CupLiveError('bout_open');
    return { state: s, opened: false, serveDuel: mayServeDuel(s.open, c.requestId, nowMs) };
  }
  if (nowMs > s.expiresAtMs) throw new CupLiveError('match_expired');
  if (c.expectedRound !== s.round) throw new CupLiveError('invalid_request');
  // A late copy of the request whose bout was left for free must not open another one.
  if (s.freeLeaves.some(f => f.requestId === c.requestId || f.battleId === c.battleId)) throw new CupLiveError('request_conflict');
  if (s.expiresAtMs - nowMs < CUP_LIVE_MIN_LEFT_MS) throw new CupLiveError('entry_ending');
  const bout = ownPair(s), state = structuredClone(s);
  state.phase = 'bout_open';
  state.open = { battleId: c.battleId, requestId: c.requestId, round: bout.round, opponentId: bout.opponentId, rulesHash: c.rulesHash, issuedAtMs: nowMs,
    expiresAtMs: Math.min(nowMs + CUP_LIVE_BOUT_TTL_MS, s.expiresAtMs), playerHealth: s.player.currentHealth, opponentHealth: citizenOf(s, bout.opponentId).currentHealth };
  return { state, opened: true, serveDuel: true };
}

/** What the host's replay said about the sent log. `mismatch`: the replay did not reproduce it. */
export type CupBoutResult = { kind: 'mismatch' } | { kind: 'verified'; won: boolean; playerHealth: number; opponentHealth: number; tickCount: number };

/**
 * The host's own receipt (verifyFightReplay) as a cup result. A draw is a loss: a knockout cup needs one winner, and the Arena
 * live duel counts a draw the same way. HP goes back to the ledger's / the resolver's scale and never rises. The winner of a lost
 * bout keeps at least 1 HP: after a double knockout both are at 0, and settleArenaBracketRecord refuses a loss to a rival at 0.
 */
export function cupBoutResult(s: CupLiveState, receipt: Pick<FightReceiptWire, 'battleId' | 'rulesHash' | 'winner' | 'tickCount' | 'playerFinal' | 'opponentFinal'>): CupBoutResult {
  const open = s.open;
  if (!open) throw new CupLiveError('no_bout_open');
  const mine = receipt.playerFinal[0], theirs = receipt.opponentFinal[0], rival = citizenOf(s, open.opponentId);
  if (receipt.battleId !== open.battleId || receipt.rulesHash !== open.rulesHash || receipt.playerFinal.length !== 1 || receipt.opponentFinal.length !== 1
    || mine.holobotId !== s.player.holobotId || theirs.holobotId !== rival.holobotId) throw new CupLiveError('unavailable');
  const won = receipt.winner === 'player';
  const playerHealth = Math.min(open.playerHealth, ledgerHealthAfterFight(mine.currentHealth, mine.maxHealth, { currentHealth: open.playerHealth, maxHealth: s.player.maxHealth }));
  const left = Math.min(open.opponentHealth, ledgerHealthAfterFight(theirs.currentHealth, theirs.maxHealth, { currentHealth: open.opponentHealth, maxHealth: rival.fighter.maxHealth }));
  if (won && !(playerHealth > 0)) throw new CupLiveError('unavailable');
  return { kind: 'verified', won, playerHealth, opponentHealth: won ? left : Math.max(1, left), tickCount: receipt.tickCount };
}

/** The least time between issue and an accepted win, by the clock of every live duel (lib/liveWinClock): the fight's own length. */
export function cupBoutMinWinMs(tickCount: number): number {
  return liveWinWaitMs(tickCount - 1, 0, 0);
}

/** One settle. A battle id that is already a row answers the stored state (`alreadyProcessed`); nothing is counted twice. */
export function settleCupBout(s: CupLiveState, battleId: string, result: CupBoutResult, nowMs: number): { state: CupLiveState; alreadyProcessed: boolean } {
  if (s.rows.some(r => r.battleId === battleId)) return { state: s, alreadyProcessed: true };
  if (over(s)) throw new CupLiveError('cup_over');
  const open = s.open;
  if (!open || open.battleId !== battleId) throw new CupLiveError('unknown_bout');
  if (nowMs > open.expiresAtMs) throw new CupLiveError('bout_expired'); // the caller then commits expireCupLive
  if (result.kind === 'mismatch') return { state: loseOpenBout(s, 'replay_mismatch', nowMs), alreadyProcessed: false };
  if (result.won) {
    const wait = cupBoutMinWinMs(result.tickCount) - (nowMs - open.issuedAtMs);
    if (wait > 0) throw new CupLiveError('too_fast', wait);
  }
  const p = drawOf(s.remaining).pairs.find(x => holds(x, CUP_LIVE_PLAYER_ID))!, left = p.leftId === CUP_LIVE_PLAYER_ID;
  const row: CupLiveRow = { rowId: rowIdOf(open.round, p), round: open.round, leftId: p.leftId, rightId: p.rightId,
    winnerId: result.won ? CUP_LIVE_PLAYER_ID : open.opponentId, how: 'live', leftHealth: left ? result.playerHealth : result.opponentHealth,
    rightHealth: left ? result.opponentHealth : result.playerHealth, battleId };
  const state = closeRound(s, row);
  state.open = null; state.phase = 'ready'; state.player.healthSinceMs = nowMs;
  if (!result.won) end(state, 'lost', 'bout_lost', nowMs);
  else if (state.remaining.length === 1) end(state, 'won', 'final_won', nowMs);
  else rest(state);
  return { state, alreadyProcessed: false };
}

// ---- Leaving, giving up, running out of time ----

function end(s: CupLiveState, phase: CupLivePhase, endedBy: CupLiveEnd, nowMs: number): void {
  s.phase = phase; s.endedBy = endedBy; s.endedAtMs = nowMs; s.open = null;
}
/** The open bout is lost without a verified fight: HP stays as issued, and the cup is over (the live duel's forfeit rule). */
function loseOpenBout(s: CupLiveState, endedBy: CupLiveEnd, nowMs: number): CupLiveState {
  const state = structuredClone(s), open = s.open!;
  const p = drawOf(s.remaining).pairs.find(x => holds(x, CUP_LIVE_PLAYER_ID))!, left = p.leftId === CUP_LIVE_PLAYER_ID;
  state.rows.push({ rowId: rowIdOf(open.round, p), round: open.round, leftId: p.leftId, rightId: p.rightId, winnerId: open.opponentId, how: 'forfeit',
    leftHealth: left ? open.playerHealth : open.opponentHealth, rightHealth: left ? open.opponentHealth : open.playerHealth, battleId: open.battleId });
  state.player.healthSinceMs = open.issuedAtMs; // nobody saw it end
  end(state, nowMs > s.expiresAtMs ? 'expired' : 'forfeited', endedBy, nowMs);
  return state;
}

/** FIGHT! has appeared (lib/leftBeforeFight): the first mark of the open bout is stored, every other one answers what is known. */
export function markCupBout(s: CupLiveState, battleId: string, nowMs: number): { state: CupLiveState; reply: ReturnType<typeof fightMarkReply> } {
  if (s.freeLeaves.some(f => f.battleId === battleId)) return { state: s, reply: fightMarkReply({}, false, LEFT_BEFORE_FIGHT_CLOSED_BY) };
  const row = s.rows.find(r => r.battleId === battleId);
  if (row) return { state: s, reply: fightMarkReply({}, false, row.how === 'live' ? 'settled' : s.endedBy ?? undefined) };
  const open = s.open;
  if (!open || open.battleId !== battleId) throw new CupLiveError('unknown_bout');
  if (open.fightStartedAtMs !== undefined) return { state: s, reply: fightMarkReply(open, false) };
  if (nowMs > open.expiresAtMs) throw new CupLiveError('bout_expired');
  const state = structuredClone(s);
  state.open!.fightStartedAtMs = nowMs;
  return { state, reply: fightMarkReply({}, true) };
}

/** The open bout is given back: it was not fought, and the next open brings the same fight (cupBoutSeed) under a new id. */
export function giveBackBout(s: CupLiveState): CupLiveState {
  if (!s.open) throw new CupLiveError('no_bout_open');
  const state = structuredClone(s);
  state.freeLeaves = [...state.freeLeaves, { battleId: s.open.battleId, requestId: s.open.requestId }].slice(-CUP_LIVE_LEAVES_KEPT);
  state.open = null; state.phase = 'ready';
  return state;
}

/** Leaving the open bout. `free` is the caller's ruling (lib/leftBeforeFight.ruleLeave): the bout is given back. Any other leave loses the bout and ends the cup. */
export function leaveCupBout(s: CupLiveState, battleId: string, free: boolean, nowMs: number): { state: CupLiveState; free: boolean; alreadyProcessed: boolean } {
  if (s.freeLeaves.some(f => f.battleId === battleId)) return { state: s, free: true, alreadyProcessed: true };
  if (s.rows.some(r => r.battleId === battleId)) return { state: s, free: false, alreadyProcessed: true };
  if (over(s)) throw new CupLiveError('cup_over');
  const open = s.open;
  if (!open || open.battleId !== battleId) throw new CupLiveError('unknown_bout');
  if (free && nowMs <= open.expiresAtMs) return { state: giveBackBout(s), free: true, alreadyProcessed: false };
  return { state: loseOpenBout(s, nowMs > open.expiresAtMs ? 'bout_expired' : 'bout_left', nowMs), free: false, alreadyProcessed: false };
}

/** The player ends the cup themself. No refund: the entry was used at start. */
export function giveUpCup(s: CupLiveState, nowMs: number): { state: CupLiveState; alreadyProcessed: boolean } {
  if (over(s)) return { state: s, alreadyProcessed: true };
  if (s.open) return { state: loseOpenBout(s, 'gave_up', nowMs), alreadyProcessed: false };
  const state = structuredClone(s);
  end(state, nowMs > s.expiresAtMs ? 'expired' : 'forfeited', 'gave_up', nowMs);
  return { state, alreadyProcessed: false };
}

/** Run before every request and by the sweep: an open bout past its time, or an entry past its time, closes the cup. Unchanged
 * (the same object) when nothing ran out. */
export function expireCupLive(s: CupLiveState, nowMs: number): CupLiveState {
  if (over(s)) return s;
  if (s.open) return nowMs > s.open.expiresAtMs ? loseOpenBout(s, 'bout_expired', nowMs) : s;
  if (nowMs <= s.expiresAtMs) return s;
  const state = structuredClone(s);
  end(state, 'expired', 'entry_expired', nowMs);
  return state;
}

// ---- What the store does at the end, and what the app sees ----

/** Which existing helper of arenaMatchStore closes the paid match. settle = settleArenaBracketRecord (win or loss, today's quote,
 * paid once); cancel = cancelArenaBracketRecord (forfeit, nothing paid, no refund). Null while the cup runs. */
export type CupLiveClose = { helper: 'settle'; won: boolean; playerHealth: number; opponentId: string; opponentHealth: number } | { helper: 'cancel'; playerHealth: number; healthSinceMs: number | null };
export function cupLiveClose(s: CupLiveState): CupLiveClose | null {
  if (!over(s)) return null;
  if (s.phase !== 'won' && s.phase !== 'lost') return { helper: 'cancel', playerHealth: s.player.currentHealth, healthSinceMs: s.player.healthSinceMs };
  const last = [...s.rows].reverse().find(r => r.how === 'live');
  if (!last) throw new CupLiveError('unavailable');
  const left = last.leftId === CUP_LIVE_PLAYER_ID;
  return { helper: 'settle', won: s.phase === 'won', playerHealth: left ? last.leftHealth : last.rightHealth,
    opponentId: left ? last.rightId : last.leftId, opponentHealth: left ? last.rightHealth : last.leftHealth };
}

export type CupLiveView = {
  schemaVersion: typeof CUP_LIVE_SCHEMA; matchId: string; tournamentId: TournamentId; phase: CupLivePhase; endedBy: CupLiveEnd | null;
  serverNowMs: number; expiresAtMs: number; round: number;
  entrants: { entrantId: string; pilotName: string; holobotId: string; level: number; isPlayer: boolean; currentHealth: number; maxHealth: number }[];
  remaining: string[]; rows: CupLiveRow[]; next: CupLiveNextBout | null;
  open: { battleId: string; round: number; opponentId: string; issuedAtMs: number; expiresAtMs: number; started: boolean } | null;
};
/** The reply's `cup` block. Both seeds, the request id and the rules hash stay on the host. The receipts of the others' bouts
 * travel for the round that has just closed only, to keep the reply small. */
export function cupLiveView(s: CupLiveState, nowMs: number): CupLiveView {
  const o = s.open;
  return { schemaVersion: CUP_LIVE_SCHEMA, matchId: s.matchId, tournamentId: s.tournamentId, phase: s.phase, endedBy: s.endedBy, serverNowMs: nowMs,
    expiresAtMs: s.expiresAtMs, round: s.round,
    entrants: [{ entrantId: CUP_LIVE_PLAYER_ID, pilotName: 'You', holobotId: s.player.holobotId, level: s.player.level, isPlayer: true, currentHealth: s.player.currentHealth, maxHealth: s.player.maxHealth },
      ...s.citizens.map(c => ({ entrantId: c.entrantId, pilotName: c.pilotName, holobotId: c.holobotId, level: c.fighter.level, isPlayer: false, currentHealth: c.currentHealth, maxHealth: c.fighter.maxHealth }))],
    remaining: [...s.remaining], rows: s.rows.map(({ receipt, ...r }) => (receipt && r.round === s.round ? { ...r, receipt } : r)), next: nextCupBout(s),
    open: o ? { battleId: o.battleId, round: o.round, opponentId: o.opponentId, issuedAtMs: o.issuedAtMs, expiresAtMs: o.expiresAtMs, started: o.fightStartedAtMs !== undefined } : null };
}

/** The stored document, checked for shape and for the links between its fields. Anything else is `unavailable` (fail closed). It does
 * not replay the citizens' bouts as readArenaBracket does; the document is server-only. */
export function readCupLive(raw: unknown): CupLiveState {
  const bad = () => new CupLiveError('unavailable');
  if (!object(raw) || raw.schemaVersion !== CUP_LIVE_SCHEMA) throw bad();
  const s = raw as unknown as CupLiveState;
  const phases: readonly string[] = ['ready', 'bout_open', 'won', 'lost', 'forfeited', 'expired'];
  if (typeof s.matchId !== 'string' || !MATCH_ID.test(s.matchId) || !whole(s.seed) || typeof s.fightSeed !== 'string' || !HASH.test(s.fightSeed) || !phases.includes(s.phase) || !whole(s.round) || s.round > 4
    || !whole(s.startedAtMs) || !whole(s.expiresAtMs) || !object(s.player) || !finite(s.player.maxHealth) || !finite(s.player.currentHealth)
    || s.player.currentHealth < 0 || !finite(s.player.entryHealth) || s.player.currentHealth > s.player.entryHealth || s.player.entryHealth > s.player.maxHealth || (s.player.healthSinceMs !== null && !whole(s.player.healthSinceMs)) || !Array.isArray(s.citizens) || s.citizens.length !== 8
    || !Array.isArray(s.remaining) || s.remaining.length !== CUP_LIVE_SURVIVORS[s.round] || !Array.isArray(s.rows) || !Array.isArray(s.freeLeaves)) throw bad();
  try { tournamentIndex(s.tournamentId); } catch { throw bad(); }
  const ids = new Set([CUP_LIVE_PLAYER_ID, ...s.citizens.map(c => c?.entrantId)]);
  if (ids.size !== 9 || new Set(s.remaining).size !== s.remaining.length || s.remaining.some(id => !ids.has(id))
    || s.citizens.some(c => !finite(c.currentHealth) || c.currentHealth < 0 || !object(c.fighter) || c.currentHealth > c.fighter.maxHealth)) throw bad();
  if ((s.phase === 'bout_open') !== object(s.open) || over(s) !== (s.endedBy !== null) || over(s) !== whole(s.endedAtMs)) throw bad();
  if (!over(s) && !s.remaining.includes(CUP_LIVE_PLAYER_ID)) throw bad();
  if (s.phase === 'won' && (s.remaining.length !== 1 || s.remaining[0] !== CUP_LIVE_PLAYER_ID)) throw bad();
  if (s.open && (!CUP_BOUT_ID.test(s.open.battleId) || s.open.round !== s.round + 1 || !whole(s.open.issuedAtMs) || !whole(s.open.expiresAtMs)
    || (s.open.fightStartedAtMs !== undefined && !whole(s.open.fightStartedAtMs)) || s.open.expiresAtMs > s.expiresAtMs || ownPair(s).opponentId !== s.open.opponentId)) throw bad();
  return structuredClone(s);
}
