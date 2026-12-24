import { HOLOBOT_RANK_TIERS } from '../lib/progression';
import { readStoryFlags, STORY_CUPS, StoryError } from './storyFlags';
import { readPilotRank } from '../account/pilotRank';

export const ARENA_TOURNAMENT_SCHEMA = 'arena-tournament-1';
/** Stored ids. `rare` is the Elite Cup: the id stays, because tournament records, prize receipts and shipped clients all carry it. */
const SHIPPED_TOURNAMENTS = ['starter','champion','rare'] as const;
const ALL_TOURNAMENTS = [...SHIPPED_TOURNAMENTS,'legends'] as const;
export type TournamentId = typeof ALL_TOURNAMENTS[number];
/** The cups that can be entered, in order. Legends joins when STORY_CUPS.legendsLive is on. */
export const liveTournaments = (): readonly TournamentId[] => STORY_CUPS.legendsLive ? ALL_TOURNAMENTS : SHIPPED_TOURNAMENTS;
/** The Holobot rank whose start level gates each cup. Legends (level 31, Pak 2026-11-09) is the next rank up from the Elite Cup's. */
const CUP_RANK: Record<TournamentId,string> = {starter:'Starter',champion:'Champion',rare:'Rare',legends:'Elite'};
export type TournamentAdmission = {schemaVersion:typeof ARENA_TOURNAMENT_SCHEMA;tournamentId:TournamentId;requiredLevel:number;pilotRankAtAdmission:number};
export function tournamentIndex(id: unknown): number {
  const index = liveTournaments().indexOf(id as TournamentId);
  if (index < 0) throw new StoryError('invalid_request');
  return index;
}
export function tournamentLevel(id: unknown): number {
  const index = tournamentIndex(id);
  return HOLOBOT_RANK_TIERS.find(t => t.rank === CUP_RANK[liveTournaments()[index]])!.startLevel;
}
/**
 * Starter Cup opponents have the entrant's own level (C7.25 / P34, 2026-12-24; C3.25 / P21 had it at the entrant's level + 2). It only
 * lowers the admission tier's fixed level (rookie 12): a LV 2 entrant meets LV 2 citizens, LV 12 and up still meet LV 12.
 * Every other cup keeps the tier's fixed level. Pinned on the match at issue, so admissions made before this keep theirs.
 */
export const STARTER_CUP_OPPONENT_LEVEL_MARGIN = 0;
/**
 * C3.25 (P21): the Starter Cup admits on the rookie tier only (both clients send rookie). A match pays its tier's rewards and the
 * cap holds on every tier, so a Starter Cup sent on a higher tier would pay that tier at the capped difficulty. Every other cup
 * keeps the tier the client sends.
 */
export const STARTER_CUP_TIER_ID = 'rookie';
export function cupTierAllowed(id: unknown, tierId: unknown): boolean {
  return id !== 'starter' || tierId === STARTER_CUP_TIER_ID;
}
export function cupOpponentLevel(id: TournamentId, fixedLevel: number, entrantLevel: number): number {
  if (id !== 'starter') return fixedLevel;
  return Math.max(1, Math.min(fixedLevel, entrantLevel + STARTER_CUP_OPPONENT_LEVEL_MARGIN));
}
export function requireNextTournament(rawFlags: unknown, id: unknown) {
  const flags = readStoryFlags(rawFlags), index = tournamentIndex(id);
  if (index < flags.tournamentsWon) throw new StoryError('already_won');
  if (index > flags.tournamentsWon) throw new StoryError('tournament_locked');
  return flags;
}
/**
 * A cup entry at arenaMatchHost issue: the bracket fields the 8 gathering citizens, so tournamentBracketHost start refuses a
 * pilot who hasn't attended the gathering. Refusing here, with start's own code, happens before anything is charged.
 * tournamentAdmission itself stays the eligibility rule the unlock notification reads.
 */
export function cupEntryAdmission(rawFlags: unknown, id: unknown, level: unknown, rawPilotRank?: unknown): TournamentAdmission {
  if (!readStoryFlags(rawFlags).arenaGatheringSeen) throw new StoryError('not_admitted');
  return tournamentAdmission(rawFlags, id, level, rawPilotRank);
}
export function tournamentAdmission(rawFlags: unknown, id: unknown, level: unknown, rawPilotRank?: unknown): TournamentAdmission {
  requireNextTournament(rawFlags,id);
  const requiredLevel = tournamentLevel(id);
  if (typeof level !== 'number' || !Number.isSafeInteger(level) || level < 1) throw new StoryError('unavailable');
  if (level < requiredLevel) throw new StoryError('rank_too_low');
  return {schemaVersion:ARENA_TOURNAMENT_SCHEMA,tournamentId:id as TournamentId,requiredLevel,pilotRankAtAdmission:readPilotRank(rawPilotRank)};
}
