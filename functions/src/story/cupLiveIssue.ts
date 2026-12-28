/**
 * cup-live-1: the fight block of the player's own cup bout, built with the live duel's one issue
 * builder (rival/fightReplayIssue.buildFightReplayIssue), as the Arena, Guild Court and wild duels do.
 *
 * Differences from the Arena live duel: both fighters come in with the HP they carry in the cup, not at full HP (the cup's own
 * rule: HP carries between rounds), and it is always a duel-rules-10 fight. The player's parts, live-move ranks and Signature are the ones pinned at the cup's start; the
 * caller passes them, so a change of gear between two bouts changes nothing.
 * Pure module: no firebase import; the seed and the battle id are passed in.
 */
import { getHolobotFightStatDelta } from '../lib/fightBalance';
import { LiveMoveRanks, liveMoveRanksFor, normalizeLiveMoveRanks } from '../lib/liveMoveRanks';
import { equippedPartBoosts, PartBoosts } from '../lib/partStats';
import { playerCombatant } from '../lib/rivalLadder';
import { RULES_SCHEMA_10 } from '../sim/fight/rules';
import { isRules10Id } from '../sim/fight/rules10';
import { equippedSignatureFor, signatureMoveById, SignatureMoveRow } from '../lib/signatureMoves';
import { buildFightReplayIssue, inputLogCombatant } from '../rival/fightReplayIssue';
import type { FightReplayIssueWire } from '../shared/fightReplayContract';
import { gatheringRoster } from './arenaGathering';
import { CUP_LIVE_SCHEMA } from './cupLive';

/** A combatant as buildFightReplayIssue takes it (lib/rivalLadder.playerCombatant's result fits). */
export type CupLiveCombatant = Parameters<typeof buildFightReplayIssue>[0]['player'][number];

/**
 * A fighter that still stands must not enter the fight at 0 HP. buildFightReplayIssue rescales HP to the fight rows and rounds
 * down, so a Holobot at 1 HP whose fight row has less HP than its town row would get 0. This lifts it to the smallest HP that
 * stays 1 or more. The settle caps the result at the HP carried in (cupBoutResult), so nobody is healed by it.
 */
export function standingHealth(c: { holobotId: string; level?: number; maxHealth: number; currentHealth?: number }, fightRows: boolean): number {
  const hp = c.currentHealth ?? c.maxHealth;
  if (hp <= 0) return 0;
  const fightMax = Math.max(1, c.maxHealth + (fightRows ? getHolobotFightStatDelta(c.holobotId, c.level ?? 1).maxHP : 0));
  return Math.min(c.maxHealth, Math.max(hp, Math.ceil(c.maxHealth / fightMax)));
}

/** Null = the live duel cannot play this pair under duel-rules-10, or one of them is at 0 HP: the caller refuses with live_unavailable and changes nothing. */
export function buildCupBoutIssue(i: {
  battleId: string; seed: string;
  /** The rival tier that picks the CPU rank (cupLive CUP_LIVE_RANK_TIER). */
  rankTier: number;
  player: CupLiveCombatant; parts: PartBoosts; moves?: LiveMoveRanks; signature?: SignatureMoveRow | null;
  opponent: CupLiveCombatant; chase: boolean; attrs: boolean;
  /** Scale the citizen to the player (HOLOCITY_RIVAL_SCALING), as every live duel does. */
  rivalScale: boolean;
  /** The account's lessons so far. */
  lessonBits: number;
}): FightReplayIssueWire | null {
  const fightRows = i.chase && i.attrs, tempo = fightRows;
  const mine = inputLogCombatant(i.player, i.parts, tempo, i.moves, i.signature);
  const theirs: CupLiveCombatant = { ...i.opponent, statSource: 'progression' as const };
  const playerHealth = standingHealth(mine, fightRows), opponentHealth = standingHealth(theirs, fightRows);
  if (!(playerHealth > 0) || !(opponentHealth > 0)) return null;
  const issue = buildFightReplayIssue({ battleId: i.battleId, seed: i.seed, tier: i.rankTier, mentor: false,
    player: [{ ...mine, currentHealth: playerHealth }], opponent: [{ ...theirs, currentHealth: opponentHealth }],
    chase: i.chase, attrs: i.attrs, tempo, live: true, guardHold: true, staminaWind: true, paceRules: true, knockout: true, lessonBits: i.lessonBits,
    ...(i.rivalScale ? { rivalScale: {} } : {}) });
  return issue && isRules10Id(issue.rulesId) ? issue : null;
}

/** Pinned on the paid match (arenaMatchStore `cupLive`): the rules asked for and the entrant's gear, for every bout. The Signature by its
 * id: the issue takes only the table's own row object, which a stored copy would not be. */
export type CupLivePins = { schemaVersion: typeof CUP_LIVE_SCHEMA; fightRules: string; parts: PartBoosts; moves: LiveMoveRanks; signature: string | null };
export function cupLivePins(profile: Record<string, unknown>, holobotId: string, fightRules: string): CupLivePins {
  return { schemaVersion: CUP_LIVE_SCHEMA, fightRules, parts: { ...equippedPartBoosts(profile, holobotId) }, moves: { ...liveMoveRanksFor(profile, holobotId) },
    signature: equippedSignatureFor(profile, holobotId)?.moveId ?? null };
}
export function cupLivePinsOk(raw: unknown): raw is CupLivePins {
  const p = raw as CupLivePins, n = (x: unknown) => typeof x === 'number' && Number.isSafeInteger(x) && x >= 0;
  return !!p && typeof p === 'object' && p.schemaVersion === CUP_LIVE_SCHEMA && p.fightRules === RULES_SCHEMA_10 && !!p.moves && typeof p.moves === 'object'
    && !!p.parts && (['attack', 'defense', 'speed', 'special', 'hp'] as const).every(k => n(p.parts[k])) && (p.signature === null || signatureMoveById(p.signature) !== null);
}

export type CupLiveFlags = { chase: boolean; attrs: boolean; rivalScale: boolean; lessonBits: number };
/** One bout of a paid cup: the pinned entrant against a citizen at the match's opponent level, each at the HP given (town scale). */
export function cupBoutDuel(i: { battleId: string; seed: string; rankTier: number; entrant: CupLiveCombatant; pins: CupLivePins; playerHealth: number;
  opponentId: string; opponentLevel: number; opponentHealth?: number; flags: CupLiveFlags }): FightReplayIssueWire | null {
  const them = playerCombatant(i.opponentId, { name: i.opponentId.toUpperCase(), level: i.opponentLevel });
  return buildCupBoutIssue({ battleId: i.battleId, seed: i.seed, rankTier: i.rankTier, player: { ...i.entrant, currentHealth: i.playerHealth }, parts: i.pins.parts,
    moves: normalizeLiveMoveRanks(i.pins.moves), signature: signatureMoveById(i.pins.signature),
    opponent: { ...them, currentHealth: Math.min(them.maxHealth, i.opponentHealth ?? them.maxHealth) },
    chase: i.flags.chase, attrs: i.flags.attrs, rivalScale: i.flags.rivalScale, lessonBits: i.flags.lessonBits });
}
/** Asked before the fee: can the live duel express a bout against each of the eight citizens? */
export function cupLiveLineupOk(uid: string, i: Omit<Parameters<typeof cupBoutDuel>[0], 'battleId' | 'seed' | 'opponentId'>): boolean {
  return [...new Set(gatheringRoster(uid).map(r => r.holobotId))].every(opponentId => cupBoutDuel({ ...i, battleId: `cb_${'0'.repeat(32)}`, seed: '0'.repeat(64), opponentId }) !== null);
}
