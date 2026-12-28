import { FieldPath, Firestore, QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { ARENA_MATCH_SCHEMA, ArenaError, transactArenaMatch } from './arenaMatchStore';
import { CUP_LIVE_SCHEMA, CupLiveError } from '../story/cupLive';
import { transactCupLive } from '../story/cupLiveStore';
import { transactTournamentBracket } from '../story/tournamentBracketStore';
import { StoryError } from '../story/storyFlags';

/**
 * C4.2 cup lease sweep (Pak 2026-12-08: "Yes, add the sweep"). A cup entry is an Arena admission with a `tournament`; its account
 * lease (the parent doc arenaMatches/{uid}, open: true) holds HP and blocks every other activity until the player closes it.
 * Nothing on the server closed an expired cup (sweepExpiredLiveMatch skips cups), so a player who left one stayed blocked.
 *
 * This module only CALLS the player's own close; it adds no receipt, refund or HP rule of its own:
 *   - an expired cup never started (state 'issued', no bracket): the Arena cancel -> full refund, state 'expired';
 *   - an expired cup with a bound bracket the player is still alive in: the bracket cancel -> forfeit at the bracket's HP,
 *     fee kept, state 'expired', bracket cancelled;
 * - an expired cup fought live (match.bracket.live): the player's own `resume`, which closes what ran out -> forfeit, fee kept; when its
 *     live record cannot be read, the bracket cancel on the bracket record beside it;
 *   - anything else (an old active cup with no bracket, a done or lost bracket, malformed docs): counted, never touched.
 * Both close transactions re-read and re-check everything themselves, so a run racing the player (or another run) closes once.
 * No firebase-functions import here, so the unit tests can load it; the schedule lives in cupLeaseSweepHost.ts.
 */

/** How often the sweep runs. New number (not a Pak ruling): Pak may change it. */
export const CUP_LEASE_SWEEP_SCHEDULE = 'every 15 minutes';
/** How long past the 30 min lease (ARENA_MATCH_TTL_MS, unchanged) a cup stays open before the sweep closes it. New number
 * (not a Pak ruling): Pak may change it. Worst case a stuck cup frees about 30 + 10 + 15 = 55 min after its issue. */
export const CUP_LEASE_SWEEP_GRACE_MS = 10 * 60_000;
/** false = report-only: the run reads and logs the same counts (toRefund / toForfeit) but closes nothing. true = it closes them.
 * The first production deploy (2026-12-14, from a22ba55) was report-only: its one scheduled run before the switch logged
 * scanned 0 with no errors. C4.2 (Pak's P20 answer, 2026-12-14) turned the closes on. The switch is this line plus its one unit pin (test-cup-lease-sweep.mjs), nothing else. */
export const CUP_LEASE_SWEEP_WRITES = true;
export const CUP_LEASE_SWEEP_EVENT = 'arena_cup_lease_sweep';
/** The production bounds of one run: 200 leases a page, at most 10 pages (2000 leases), a 240 s soft budget checked before each
 * account, all inside the host's 300 s timeout. */
export const CUP_LEASE_SWEEP_PAGE_SIZE = 200;
export const CUP_LEASE_SWEEP_MAX_PAGES = 10;
export const CUP_LEASE_SWEEP_BUDGET_MS = 240_000;
export const CUP_LEASE_SWEEP_TIMEOUT_SECONDS = 300;
/** The sweep's own place between runs (server-only; firestore.rules denies every client). `cursor` is the last lease id a run
 * scanned before a cap stopped it: the next run starts after it, goes to the last open lease, then wraps to the first one and stops
 * at the cursor. null = start at the first open lease. Written only by the sweep (report-only too: it is not a player doc), and only
 * when the place changes or the doc is broken (then rewritten), so while one run can cover every open lease this doc is never
 * written. Without it, leases the sweep never closes (an abandoned non-cup lease, an old active cup) would fill every run's cap and
 * hide the cups behind them for good. */
export const CUP_LEASE_SWEEP_STATE_PATH = 'arenaCupLeaseSweep/state';
export const CUP_LEASE_SWEEP_STATE_SCHEMA = 'cup-lease-sweep-state-1';

export type CupLeaseAction = 'refund' | 'forfeit' | null;
type Data = Record<string, any>;
const plain = (x: unknown): x is Data => !!x && typeof x === 'object' && !Array.isArray(x);
const whole = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x >= 0;
const MATCH_ID = /^am_[a-f0-9]{32}$/;

/** Which close the sweep makes for one open account lease, or null (leave it). Pure: the parent lease, its match, and the
 * bracket doc (only read for a bound cup). Expired means past the grace on both copies of the expiry (issue writes them equal). */
export function cupLeaseAction(parent: unknown, match: unknown, bracket: unknown, nowMs: number, graceMs: number = CUP_LEASE_SWEEP_GRACE_MS): CupLeaseAction {
  if (!plain(parent) || parent.open !== true || parent.recordSchemaVersion !== ARENA_MATCH_SCHEMA || typeof parent.matchId !== 'string' || !whole(parent.expiresAtMs)) return null;
  if (!plain(match) || match.matchId !== parent.matchId || match.tournament === undefined || !whole(match.expiresAtMs)) return null;
  if (!whole(nowMs) || !whole(graceMs) || nowMs <= parent.expiresAtMs + graceMs || nowMs <= match.expiresAtMs + graceMs) return null;
  if (match.state === 'issued' && match.bracket === undefined) return 'refund';
  if (match.state === 'active' && plain(match.bracket) && plain(bracket) && bracket.cancelled === false && plain(bracket.bracket)
    && bracket.bracket.playerAlive === true && bracket.bracket.done === false) return 'forfeit';
  return null;
}

export type CupLeaseSweepOptions = { graceMs?: number; pageSize?: number; maxPages?: number; budgetMs?: number; writes?: boolean; clock?: () => number };
/** Counts only (no uid, no match id). to* = closes decided; refunded / forfeited = closes committed by this run. */
export type CupLeaseSweepCounts = {
  event: typeof CUP_LEASE_SWEEP_EVENT; writes: boolean; graceMs: number;
  scanned: number; unexpired: number; expiredNonCup: number; expiredCups: number;
  toRefund: number; toForfeit: number; refunded: number; forfeited: number; alreadyClosed: number;
  skipped: number; refused: number; malformed: number; failed: number; failedCodes: Record<string, number>;
  pages: number; resumed: boolean; wrapped: boolean; stoppedBy: 'end' | 'page_cap' | 'budget' | 'query_error'; queryError?: string; cursorError?: string;
};

/** A plain Firestore document id (the only kind the sweep saves: a lease's snap.id). Anything else, a slash above all, would make
 * startAfter / endAt throw on every run. */
const plainDocId = (x: unknown): x is string => typeof x === 'string' && x.length > 0 && Buffer.byteLength(x, 'utf8') <= 1500
  && !x.includes('/') && x !== '.' && x !== '..' && !/^__.*__$/.test(x);

/** The saved place. from = the cursor, or null (start at the first open lease). repair = the doc exists but is not one this module
 * can use (another schema, no cursor field, a cursor that is not a plain document id): the run treats it as no cursor and rewrites it. */
function savedCursor(state: unknown): { from: string | null; repair: boolean } {
  if (state === undefined) return { from: null, repair: false };
  if (plain(state) && state.schemaVersion === CUP_LEASE_SWEEP_STATE_SCHEMA && (state.cursor === null || plainDocId(state.cursor))) return { from: state.cursor, repair: false };
  return { from: null, repair: true };
}

/**
 * One sweep run. Pages through the open account leases (`open == true`, by document id: the automatic single-field index, no
 * composite index), at most `maxPages` pages of `pageSize`, one account at a time, and stops early at the soft time budget.
 * It starts after the saved cursor and makes at most one full circle: to the last open lease, then (when it started after a
 * cursor) from the first one up to and including the cursor. A run the caps stop saves where it stopped; a run that finishes the
 * circle clears the cursor and reports stoppedBy 'end' (in the wrap: as soon as it scans the cursor lease, with no probe query after
 * it). resumed = started after a saved cursor; wrapped = reached the last lease and turned to the first.
 * Every close uses `nowMs` (the run's start). Logs one count line (no ids, never the cursor) and returns it.
 */
export async function sweepExpiredCupLeases(db: Firestore, nowMs: number = Date.now(), options: CupLeaseSweepOptions = {}): Promise<CupLeaseSweepCounts> {
  const graceMs = options.graceMs ?? CUP_LEASE_SWEEP_GRACE_MS, pageSize = options.pageSize ?? CUP_LEASE_SWEEP_PAGE_SIZE, maxPages = options.maxPages ?? CUP_LEASE_SWEEP_MAX_PAGES;
  const budgetMs = options.budgetMs ?? CUP_LEASE_SWEEP_BUDGET_MS, writes = options.writes ?? CUP_LEASE_SWEEP_WRITES, clock = options.clock ?? Date.now;
  if (![nowMs, graceMs, budgetMs].every(whole) || !Number.isSafeInteger(pageSize) || pageSize < 1 || !Number.isSafeInteger(maxPages) || maxPages < 1) throw new RangeError('sweep options');
  const n: CupLeaseSweepCounts = { event: CUP_LEASE_SWEEP_EVENT, writes, graceMs, scanned: 0, unexpired: 0, expiredNonCup: 0, expiredCups: 0,
    toRefund: 0, toForfeit: 0, refunded: 0, forfeited: 0, alreadyClosed: 0, skipped: 0, refused: 0, malformed: 0, failed: 0, failedCodes: {},
    pages: 0, resumed: false, wrapped: false, stoppedBy: 'end' };
  const startedAt = clock();
  const stateRef = db.doc(CUP_LEASE_SWEEP_STATE_PATH);
  let from: string | null, repair: boolean;
  try { ({ from, repair } = savedCursor((await stateRef.get()).data())); } catch (e) {
    n.stoppedBy = 'query_error'; n.queryError = errorCode(e); console.error(JSON.stringify(n)); return n;
  }
  n.resumed = from !== null;
  let wrap = false, place = from; // place: the last lease id scanned in the current segment (null = the segment's start)
  sweep: for (;;) {
    if (n.pages >= maxPages) { n.stoppedBy = 'page_cap'; break; }
    let page;
    try {
      let q = db.collection('arenaMatches').where('open', '==', true).orderBy(FieldPath.documentId());
      if (place !== null) q = q.startAfter(place);
      if (wrap && from !== null) q = q.endAt(from);
      page = await q.limit(pageSize).get();
    } catch (e) {
      // e.g. FAILED_PRECONDITION (an index exemption on `open`): log it and close nothing. Never deploy an index from here.
      n.stoppedBy = 'query_error'; n.queryError = errorCode(e); break;
    }
    n.pages++;
    for (const snap of page.docs) {
      if (clock() - startedAt > budgetMs) { n.stoppedBy = 'budget'; break sweep; }
      n.scanned++;
      await sweepOne(db, snap, nowMs, graceMs, writes, n);
      place = snap.id;
    }
    // In the wrap the last lease scanned is the cursor: every open lease has been scanned once, so the circle is done.
    if (wrap && place === from) { place = null; break; }
    if (page.docs.length < pageSize) {
      // The end of a segment. After a saved cursor, turn to the first lease and stop at the cursor; otherwise the circle is done.
      if (!wrap && from !== null) { wrap = true; n.wrapped = true; place = null; continue; }
      place = null; break;
    }
  }
  if (place !== from || repair) {
    try { await stateRef.set({ schemaVersion: CUP_LEASE_SWEEP_STATE_SCHEMA, cursor: place, updatedAtMs: nowMs }); } catch (e) { n.cursorError = errorCode(e); }
  }
  if (n.stoppedBy === 'query_error' || n.cursorError !== undefined) console.error(JSON.stringify(n)); else console.info(JSON.stringify(n));
  return n;
}

async function sweepOne(db: Firestore, snap: QueryDocumentSnapshot, nowMs: number, graceMs: number, writes: boolean, n: CupLeaseSweepCounts): Promise<void> {
  const uid = snap.id, parent = snap.data();
  if (!plain(parent) || parent.recordSchemaVersion !== ARENA_MATCH_SCHEMA || typeof parent.matchId !== 'string' || !MATCH_ID.test(parent.matchId) || !whole(parent.expiresAtMs)) { n.malformed++; return; }
  if (nowMs <= parent.expiresAtMs + graceMs) { n.unexpired++; return; }
  try {
    const match = (await db.doc(`arenaMatches/${uid}/matches/${parent.matchId}`).get()).data();
    if (!plain(match) || match.matchId !== parent.matchId) { n.malformed++; return; }
    // Non-cup expired leases keep today's behaviour (the player's own cancel, or the live sweep on the next issue): counted only.
    if (match.tournament === undefined) { n.expiredNonCup++; return; }
    n.expiredCups++;
    if (match.state === 'active' && plain(match.bracket) && match.bracket.live === true) {
      if (!whole(match.expiresAtMs) || nowMs <= match.expiresAtMs + graceMs) { n.skipped++; return; }
      n.toForfeit++;
      if (!writes) return;
      try {
        const r = await transactCupLive(db, uid, { schemaVersion: CUP_LIVE_SCHEMA, operation: 'resume', matchId: parent.matchId }, nowMs);
        if (r.alreadyProcessed === true) n.alreadyClosed++; else n.forfeited++;
      } catch (e) {
        if (!(e instanceof CupLiveError)) throw e;
        await transactTournamentBracket(db, uid, { schemaVersion: 'arena-bracket-1', operation: 'cancel', matchId: parent.matchId }, nowMs, { closeLive: true });
        n.forfeited++;
      }
      return;
    }
    const bracket = plain(match.bracket) ? (await db.doc(`arenaBrackets/${uid}/brackets/${parent.matchId}`).get()).data() : undefined;
    const action = cupLeaseAction(parent, match, bracket, nowMs, graceMs);
    if (action === null) { n.skipped++; return; }
    if (action === 'refund') n.toRefund++; else n.toForfeit++;
    if (!writes) return;
    if (action === 'refund') {
      // The player's own call (arenaMatchHost cancel): refunds an unstarted admission once, on the issued -> expired transition.
      const r = await transactArenaMatch(db, uid, { schemaVersion: ARENA_MATCH_SCHEMA, operation: 'cancel', matchId: parent.matchId }, nowMs);
      if (r.alreadyProcessed === true) n.alreadyClosed++; else n.refunded++;
    } else {
      // The player's own call (tournamentBracketHost cancel, FORFEIT MATCH): forfeit at the bracket's HP, fee kept.
      await transactTournamentBracket(db, uid, { schemaVersion: 'arena-bracket-1', operation: 'cancel', matchId: parent.matchId }, nowMs);
      n.forfeited++;
    }
  } catch (e) {
    // A refusal by the close itself: bracket_done = the bracket was cancelled first (the player, or another run).
    if (e instanceof StoryError && e.code === 'bracket_done') n.alreadyClosed++;
    else if (e instanceof ArenaError || e instanceof StoryError) n.refused++;
    else { n.failed++; const code = errorCode(e); n.failedCodes[code] = (n.failedCodes[code] ?? 0) + 1; }
  }
}

/** A short, id-free label for a log line: the gRPC/Story/Arena code, or the error class. */
function errorCode(e: unknown): string {
  const code = plain(e) ? (e as Data).code : undefined;
  if (typeof code === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(code)) return code;
  if (typeof code === 'number' && Number.isSafeInteger(code)) return `grpc_${code}`;
  return e instanceof Error ? e.name.slice(0, 40) : 'unknown';
}
