import {RepairError} from './repairItems';
/**
 * The ONE activity-guard module (PR #78 merge, rule 1). `healingGuards.ts` re-exports it.
 * An expired open lease still owns HP. ActivityError extends RepairError so healing callers
 * (which map RepairError) and Arena/rival/zone callers (which map ActivityError) both fail closed.
 */
export class ActivityError extends RepairError {
  constructor(code = 'unavailable') { super(code); }
}
function record(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new ActivityError();
  return raw as Record<string, unknown>;
}
/** Absence = no host-recorded arena. Any malformed existing record fails closed. */
export function arenaOpen(raw: unknown): boolean {
  if (raw === undefined) return false;
  const r = record(raw);
  if (r.schemaVersion !== 'arena-healing-1' || typeof r.matchId !== 'string' || !r.matchId || typeof r.open !== 'boolean') throw new ActivityError();
  return r.open;
}
/**
 * What a refusal says when a cup fought live (cup-live-1) holds the lease: it stays open up to a day, so the app offers to go on with it or
 * to give it up. Read from the lease alone (arenaMatchStore writes `cup` at the entry, cupLiveStore `started`); undefined for every other
 * Arena match, whose refusals are unchanged. Never throws: arenaOpen decides.
 */
export type CupRefusal = { reason: 'cup_open'; cup: { matchId: string; tournamentId: string; started: boolean; expiresAtMs: number } };
export function cupRefusal(raw: unknown): CupRefusal | undefined {
  const r = raw as { open?: unknown; matchId?: unknown; expiresAtMs?: unknown; cup?: { tournamentId?: unknown; started?: unknown } } | null | undefined;
  if (r?.open !== true || typeof r.matchId !== 'string' || typeof r.expiresAtMs !== 'number' || typeof r.cup?.tournamentId !== 'string') return undefined;
  return { reason: 'cup_open', cup: { matchId: r.matchId, tournamentId: r.cup.tournamentId, started: r.cup.started === true, expiresAtMs: r.expiresAtMs } };
}
export function duelOpen(raw: unknown): boolean {
  if (raw === undefined) return false;
  const r = record(raw);
  if (r.schemaVersion !== 'duel-healing-1' || typeof r.runId !== 'string' || typeof r.open !== 'boolean') throw new ActivityError();
  return r.open;
}
/** The account-parent lease read shared by rival / zone issue: which activity (if any) holds HP. */
export function leaseHolder(arenaRaw: unknown, duelRaw: unknown): 'arena' | 'duel' | null {
  if (arenaOpen(arenaRaw)) return 'arena';
  if (duelOpen(duelRaw)) return 'duel';
  return null;
}

/** Shared zone parent lease: no timeout silently releases an expedition's HP or carried haul. */
export function expeditionOpen(raw: unknown): boolean {
  if(raw===undefined)return false;
  const parent=record(raw);if(parent.expedition===undefined)return false;
  const e=record(parent.expedition);
  if(typeof e.runId!=='string'||!e.runId||typeof e.open!=='boolean')throw new ActivityError();
  return e.open;
}
