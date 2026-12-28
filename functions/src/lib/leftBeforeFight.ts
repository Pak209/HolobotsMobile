import { isRules10Id } from '../sim/fight/rules10';
import { rules10Enabled } from './rules10Issue';

/**
 * no-loss-before-fight (Pak 2026-11-11): leaving a live (input-log) duel during its 3-2-1 countdown, before the fight clock has stepped
 * a single tick, cancels the fight with NO loss. The phone says so with one extra field on the call it already sends to leave
 * (rival / Guild Court `forfeit`, Arena `cancel`): `leftBeforeFight: true`, sent only when its runtime stepped zero ticks.
 *
 * The host cannot see the phone's clock, so the claim is bounded here: it is honoured only within LEFT_BEFORE_FIGHT_WINDOW_MS of the
 * fight's issue (the rival battle's / court run's issuedAtMs; the Arena match's startedAtMs, which is when its fight is handed to
 * the stage). Later than that the same call is the ordinary forfeit loss. A request without the field is exactly today's forfeit.
 * A timed-out fight stays a loss whatever is sent (the expiry sweeps run first and the closure helpers refuse an expired fight).
 */

/** The request field (rival / court `forfeit`, Arena `cancel`). Only the literal `true` is accepted; any other value is invalid_request. */
export const LEFT_BEFORE_FIGHT_FIELD = 'leftBeforeFight' as const;
/** How long after the fight's issue a "left before FIGHT" claim is honoured. Producer pick (60 s: the versus card, the first-duel
 * control hints and the ~3 s countdown with margin); Pak may tune. */
export const LEFT_BEFORE_FIGHT_WINDOW_MS = 60_000;
/** The closure name a cancelled fight is stored and answered with (rival settlement.closedBy, court run closedBy). The Arena stores
 * its refund receipt (outcome 'cancelled_before_start') with `leftBeforeFight: true` instead. */
export const LEFT_BEFORE_FIGHT_CLOSED_BY = 'left_before_fight' as const;

/** The field as sent: true, absent (false), or malformed (null: the caller answers invalid_request). */
export function readLeftBeforeFight(raw: unknown): boolean | null {
  const v = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>)[LEFT_BEFORE_FIGHT_FIELD] : undefined;
  if (v === undefined) return false;
  return v === true ? true : null;
}

/** Is a claim made at `nowMs` inside the window that opened at `fightIssuedAtMs`? (A missing or future issue time never is.) */
export function leftBeforeFightInWindow(fightIssuedAtMs: unknown, nowMs: number): boolean {
  return typeof fightIssuedAtMs === 'number' && Number.isFinite(fightIssuedAtMs) && Number.isFinite(nowMs)
    && nowMs >= fightIssuedAtMs && nowMs - fightIssuedAtMs <= LEFT_BEFORE_FIGHT_WINDOW_MS;
}

// ---- duel-rules-10: free until FIGHT! appears

/**
 * A duel-rules-10 fight is left for free only until FIGHT! appears. The app says so once, on the host the fight belongs to
 * (`{ operation: 'fight_started', <the fight's id> }`); from then on leaving is a loss. The mark can be lost on the way and an app can be
 * closed in the countdown; ruleLeave says what holds then, counted from the issue (Arena: the start).
 * The mark is optional: a fight without one settles like any other. Older rules versions take no mark and keep their window.
 */
export const FIGHT_STARTED_OPERATION = 'fight_started' as const;
export const FREE_LEAVE_MS = 15_000;
export const LATE_FREE_LEAVES_PER_DAY = 3;
/** What a stored fight keeps of the mark: the host's clock at the first one. Never in a reply. */
export type FightMark = { fightStartedAtMs?: number };

/** Does this open fight take its first mark? (An older rules version never does; a second mark changes nothing.) */
export function takesFightMark(fight: { rulesId: unknown } & FightMark): boolean {
  return isRules10Id(fight.rulesId) && fight.fightStartedAtMs === undefined;
}
/** The answer to a mark: does the fight carry one, was this one new, and how the fight was closed if it is closed. */
export function fightMarkReply(fight: FightMark, isNew: boolean, closedBy?: string): { started: boolean; alreadyProcessed: boolean; closedBy?: string } {
  return { started: isNew || fight.fightStartedAtMs !== undefined, alreadyProcessed: !isNew, ...(closedBy ? { closedBy } : {}) };
}

/** The free leaves of an account's duel-rules-10 fights by UTC day: how many of each kind of fight, and how many of all came late. Server only,
 * at freeLeavesPath, deleted with the account. */
export type FreeLeaveKind = 'rival' | 'arena' | 'court' | 'wild' | 'cup';
type FreeLeaveDay = Partial<Record<FreeLeaveKind | 'late', number>>;
/**
 * What the host drew for a fight: its seed, and for a rival the draws behind the opponent. A live fight that was left for free is not over:
 * the draw is kept here and the next live fight of that kind gets it, until one counts, whatever rules either was asked under. Only while
 * duel-rules-10 is on (keepsLeftFights); without it every fight is drawn anew.
 */
export type FightDraw = { seed: string; draws?: number[] };
export function keepsLeftFights(): boolean { return rules10Enabled(); }
type KeptFights = Partial<Record<FreeLeaveKind, FightDraw>>;
export type FreeLeaves = { schemaVersion: 'free-leaves-1'; days: Record<string, FreeLeaveDay>; kept?: KeptFights };
export const freeLeavesPath = (uid: string): string => `rivalBattles/${uid}/ledger/freeLeaves`;
const FREE_LEAVE_DAYS = 30;
const dayOf = (nowMs: number) => new Date(nowMs).toISOString().slice(0, 10);

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
function readFreeLeaves(raw: unknown): Record<string, FreeLeaveDay> {
  const days: Record<string, FreeLeaveDay> = {}, stored = isObj(raw) && isObj(raw.days) ? raw.days : {};
  for (const [day, row] of Object.entries(stored)) if (/^\d{4}-\d{2}-\d{2}$/.test(day) && isObj(row) && Object.values(row).every((n) => Number.isSafeInteger(n))) days[day] = row;
  return days;
}
function readKeptFights(raw: unknown): KeptFights {
  const kept: KeptFights = {}, stored = isObj(raw) && isObj(raw.kept) ? raw.kept : {};
  for (const kind of ['rival', 'arena', 'court', 'wild'] as const) {
    const d = stored[kind];
    if (isObj(d) && typeof d.seed === 'string' && /^[0-9a-f]{64}$/.test(d.seed)
      && (d.draws === undefined || (Array.isArray(d.draws) && d.draws.length > 0 && d.draws.every((x) => typeof x === 'number' && x >= 0 && x < 1)))) kept[kind] = d as FightDraw;
  }
  return kept;
}
const withKept = (kept: KeptFights) => (Object.keys(kept).length ? { kept } : {});
/** The kept fight of this kind, and what the caller writes once it has issued it. Nothing kept (or unreadable) = {}: the host draws anew. */
export function takeKeptFight(raw: unknown, kind: FreeLeaveKind): { kept?: FightDraw; rest?: FreeLeaves } {
  const { [kind]: kept, ...others } = readKeptFights(raw);
  return kept ? { kept, rest: { schemaVersion: 'free-leaves-1', days: readFreeLeaves(raw), ...withKept(others) } } : {};
}
/** Keeps a fight that never started (an Arena match given back before its start) without counting a leave. */
export function keepFight(raw: unknown, kind: FreeLeaveKind, draw: FightDraw): FreeLeaves {
  return { schemaVersion: 'free-leaves-1', days: readFreeLeaves(raw), ...withKept({ ...readKeptFights(raw), [kind]: draw }) };
}
export function freeLeavesAfter(raw: unknown, kind: FreeLeaveKind, nowMs: number, late = false, draw?: FightDraw): FreeLeaves {
  const days = readFreeLeaves(raw), day = dayOf(nowMs), row = days[day] ?? {};
  days[day] = { ...row, [kind]: (row[kind] ?? 0) + 1, ...(late ? { late: (row.late ?? 0) + 1 } : {}) };
  return { schemaVersion: 'free-leaves-1', days: Object.fromEntries(Object.entries(days).sort(([a], [b]) => (a < b ? -1 : 1)).slice(-FREE_LEAVE_DAYS)), ...withKept({ ...readKeptFights(raw), ...(draw ? { [kind]: draw } : {}) }) };
}

export type LeaveRuling = { free: boolean; record?: { path: string; data: FreeLeaves } };
/**
 * May this open fight be left without a loss now? For a leave that claims to come before the fight, and for an open fight that a new one
 * replaces. The caller has checked that the fight has not expired. `read` reads a document in the caller's transaction, before its writes;
 * `record` is what the caller writes with a free leave. `sinceMs` = the issue (Arena: the start); `draw` is kept for the next fight.
 */
export async function ruleLeave(read: (path: string) => Promise<unknown>, uid: string, kind: FreeLeaveKind, fight: { rulesId: unknown; sinceMs: unknown; draw?: FightDraw } & FightMark,
  nowMs: number): Promise<LeaveRuling> {
  if (!isRules10Id(fight.rulesId)) {
    const free = leftBeforeFightInWindow(fight.sinceMs, nowMs), path = freeLeavesPath(uid);
    return free && fight.draw && keepsLeftFights() ? { free, record: { path, data: keepFight(await read(path), kind, fight.draw) } } : { free };
  }
  if (fight.fightStartedAtMs !== undefined || typeof fight.sinceMs !== 'number' || !(nowMs >= fight.sinceMs)) return { free: false };
  const path = freeLeavesPath(uid), raw = await read(path), late = nowMs - fight.sinceMs > FREE_LEAVE_MS;
  if (late && (readFreeLeaves(raw)[dayOf(nowMs)]?.late ?? 0) >= LATE_FREE_LEAVES_PER_DAY) return { free: false };
  return { free: true, record: { path, data: freeLeavesAfter(raw, kind, nowMs, late, fight.draw) } };
}
