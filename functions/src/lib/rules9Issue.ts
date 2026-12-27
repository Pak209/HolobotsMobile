/**
 * duel-rules-9 issue plumbing (Pokkén pace slice S5 + the Signature move block, Pak 2026-11-17: ONE new rules id).
 * duel-rules-9 = duel-rules-8 + the `pace` block (Lite test bed PACE_DEFAULTS, plus its S3 `phase` block) + a per-fighter `move`
 * block (Signature Specials; the Lite test bed carries it as `tempo.sig = { moves: [...] }`, one entry per rules.fighters index).
 * It is NOT the shelved cpu-SYNC "duel-rules-9" of 2026-11-13 (dropped by Pak); nothing of that patch is used here.
 *
 * What is here now (the server plumbing):
 *  - the ask: every live host accepts `fightRules: 'duel-rules-9'` next to -6/-7/-8 (rulesAskFlags), and a rules-9 ask implies the
 *    rules-8/-7/-6 asks, so the issue falls back 9 -> 8 -> 7 -> 6 by the host's flags exactly as the older asks do;
 *  - the per-fighter move block (issuedSignatureBlocks): side 0 = the player's Holobots, read from the stored profile at issue time;
 *    side 1 = null for every CPU (town rivals, Arena, Guild Court, wild, expedition, rival scaling), except a PvP ghost of a real
 *    player, which carries its owner's block;
 *  - the rules-9 fight length (rules9HpScaleLights, the Lite practice PRACTICE_PACE_LIGHTS_PM table).
 *
 * The sim: the Lite rules-9 sim, frozen 2026-11-17, is copied byte for byte into src/sim/fight (rules.ts, core.ts, contracts.ts,
 * inputLog.ts, brain.ts, paceBrain.ts, ...; the server-only names and the issue-shape check live in src/sim/fight/rules9.ts). The
 * host replays a rules-9 fight with the rules-9 CPU brain (paceBrain.cpuBrainFor). Pinned: the rules-9 brain fingerprint
 * (scripts/test-rules-brain-guard.mjs, same value as the phone) and the four Lite goldens (scripts/test-rules9-goldens.mjs).
 * A rules-9 issue always carries pace + phase + jump (sim defaults) and, when a fighter has an equipped Signature, the sig block.
 *
 * Pure module: no firebase imports.
 */
import { RULES_SCHEMA_10, RULES_SCHEMA_6, RULES_SCHEMA_7, RULES_SCHEMA_8 } from "../sim/fight/rules";
import { RANKS } from "../sim/fight/profiles";
import { SignatureMoveBlock, signatureMoveBlock, signatureMoveById, SignatureMoveRow } from "./signatureMoves";

/** The new rules id (the sim's RULES_SCHEMA_9 once copied; a parity test pins them equal then). */
export const RULES_SCHEMA_9_ID = "duel-rules-9";

/** True since the frozen Lite rules-9 sim was copied (2026-11-17). False would issue a rules-9 ask as rules-8, byte for byte. */
export const RULES_9_SIM_READY = true;

/** Every live-duel rules ask a host accepts (`fightRules`), oldest first. */
export const LIVE_FIGHT_RULES_ASKS: readonly string[] = Object.freeze([RULES_SCHEMA_6, RULES_SCHEMA_7, RULES_SCHEMA_8, RULES_SCHEMA_9_ID, RULES_SCHEMA_10]);

export function isLiveFightRulesAsk(v: unknown): v is string {
  return typeof v === "string" && LIVE_FIGHT_RULES_ASKS.includes(v);
}

/** What an ask opts into. Each newer ask implies the older ones (a rules-9 client also runs the rules-8 / -7 / -6 cores).
 * A duel-rules-10 ask is a duel-rules-9 ask here; whether it is answered with duel-rules-10 is lib/rules10Issue.rules10Granted. */
export type RulesAskFlags = { rules9: boolean; rules8: boolean; rules7: boolean; rules6: boolean };
export function rulesAskFlags(v: unknown): RulesAskFlags {
  const rules9 = v === RULES_SCHEMA_9_ID || v === RULES_SCHEMA_10, rules8 = rules9 || v === RULES_SCHEMA_8, rules7 = rules8 || v === RULES_SCHEMA_7;
  return { rules9, rules8, rules7, rules6: rules7 || v === RULES_SCHEMA_6 };
}
/** The ask as a number (wild duel host shape): 10 / 9 / 8 / 7 / 6, or null for no ask. */
export type RulesAskLevel = 10 | 9 | 8 | 7 | 6;
export function rulesAskLevel(v: unknown): RulesAskLevel | null {
  if (v === RULES_SCHEMA_10) return 10;
  const f = rulesAskFlags(v);
  return f.rules9 ? 9 : f.rules8 ? 8 : f.rules7 ? 7 : f.rules6 ? 6 : null;
}
export function rulesAskForLevel(level: RulesAskLevel | null | undefined): RulesAskFlags {
  return rulesAskFlags(level === 10 ? RULES_SCHEMA_10 : level === 9 ? RULES_SCHEMA_9_ID : level === 8 ? RULES_SCHEMA_8 : level === 7 ? RULES_SCHEMA_7 : level === 6 ? RULES_SCHEMA_6 : undefined);
}

/**
 * Rules-9 fight length (Lite practice.ts PRACTICE_PACE_LIGHTS_PM, practice-sim tuning 2026-11-13): the issued hpScaleLights x this
 * per mille, by CPU rank (Rookie .. Legendary). Faster movement means more whiffs and each knockdown adds ~1.5 s.
 */
export const RULES9_PACE_LIGHTS_PM: readonly number[] = Object.freeze([750, 750, 850, 850, 900, 1000]);
export function rules9HpScaleLights(lights: number, rank: string): number {
  const i = (RANKS as readonly string[]).findIndex((r) => r.toLowerCase() === String(rank).toLowerCase());
  const pm = i < 0 ? 1000 : RULES9_PACE_LIGHTS_PM[i];
  return lights > 0 ? Math.max(1, Math.round((lights * pm) / 1000)) : lights;
}

/** The fighter fields the move block reads. */
type IssuedFighter = { side: number; reachSpecialMm: number };
/** A combatant as the issue sees it: `signatureMove` = its equipped Signature (hosts set it from the stored profile). */
type SignatureCarrier = { holobotId: string; signatureMove?: SignatureMoveRow | null };

/**
 * The per-fighter move block for an issue: one entry per rules.fighters index (player combatants first, then opponents, as
 * buildFightReplayIssue orders them). Side 0: each player Holobot's equipped Signature (only its OWN move). Side 1: null, unless
 * `ghostOwners` (a PvP ghost of a real player), when each ghost Holobot carries its owner's equipped move. Returns null when no
 * fighter has a move (the issue then carries no move block at all).
 */
export function issuedSignatureBlocks(input: {
  rules: { telegraphTicks: number; costSpecialPm: number }; fighters: readonly IssuedFighter[];
  player: readonly SignatureCarrier[]; opponent: readonly SignatureCarrier[]; ghostOwners?: boolean;
}): (SignatureMoveBlock | null)[] | null {
  const carriers = [...input.player, ...input.opponent];
  if (carriers.length !== input.fighters.length) return null;
  const moves = input.fighters.map((f, i) => {
    const c = carriers[i];
    if (f.side === 1 && input.ghostOwners !== true) return null;
    const row = c.signatureMove ?? null;
    // only the fighter's own Signature (a stored or forwarded id for another bot never reaches the rules)
    if (!row || row.bot !== c.holobotId || signatureMoveById(row.moveId) !== row) return null;
    return signatureMoveBlock(row, f, input.rules);
  });
  return moves.some((m) => m !== null) ? moves : null;
}
