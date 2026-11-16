/**
 * Signature Specials ("Sync Moves", Pak's rulings 2026-11-14 + Move Lab purchase approved 2026-11-17;
 * ~/HolobotsVault/QA/2026-11-14-sync-moves/SYNC_MOVES_PLAN.md). The ONE server table of the 13 moves, their ids and per-bot numbers,
 * plus the stored field and the two purchase / equip transactions (callables unlockSyncMove / equipSyncMove).
 *
 * Rulings:
 * - Each Holobot has one Signature Special. Equipped, it replaces SPECIAL I (the 50-SYNC tier); SPECIAL II stays the finisher.
 * - Bought in the Move Lab SPECIAL slot once that slot is rank >= 1, for 750 Sync Points.
 * - Only real players' Holobots carry it, including their PvP ghosts. Never town, Arena, Guild Court, wild or expedition CPUs;
 *   rival scaling never copies it.
 *
 * Storage: users/{uid}.holobots[i].syncMove = { unlocked: string[], equipped: 'standard' | <moveId> }. A fight reads it from the
 * stored profile at issue time (equippedSignatureFor), never from a request.
 *
 * Numbers: copied from the Lite practice test bed (candidate mobile/src/lite/features/ringduel/sigMoves.ts SIG_ROWS, build 64,
 * cb85886); ids from the Lite Move Lab (features/movelab/signatureMove.ts signatureMoveId: the name in kebab case). A table row is
 * an issue-time input: signatureMoveBlock turns it into the absolute per-fighter block entry from the fighter's own kit (its Special
 * reach) and the issued rules (the standard Special I wind-up / cost), exactly as Lite's sigMoveFor does.
 *
 * Pure module: no firebase imports, safe to import from tests.
 */
import { MoveRank } from "./moveProgression";
import { liveMoveRanksOf } from "./liveMoveRanks";
import { toHolobotKey } from "./mintingEconomy";

export const SYNC_MOVE_SCHEMA = "sync-move-1";
/** Pak 2026-11-14 ruling 2 (750 confirmed 2026-11-17; "75" was a typo). */
export const SIGNATURE_MOVE_SP_COST = 750;
/** The Move Lab SPECIAL slot rank the purchase needs (the row appears at rank 1). */
export const SIGNATURE_MIN_SPECIAL_RANK = 1;
export const SYNC_MOVE_STANDARD = "standard";

/** Trait codes (Lite sim/rules.ts SigTrait; the core runs one shared rule per trait). */
export const SIG_TRAIT = Object.freeze({ RUSH: 1, DOUBLE: 2, ARMOR: 3, CRUSH: 4, SLIP: 5 } as const);
export type SigTraitName = keyof typeof SIG_TRAIT;

/** The block entry's keys in hash order (Lite sim/rules.ts SIG_MOVE_KEYS; a parity test pins them once the sim is copied). */
export const SIGNATURE_BLOCK_KEYS = ["trait", "telegraphTicks", "reachMm", "lungeMm", "damagePm", "costPm", "recoveryTicks", "traitValue", "traitTicks"] as const;
export type SignatureBlockKey = (typeof SIGNATURE_BLOCK_KEYS)[number];
/** One fighter's entry in the issued per-fighter move block. */
export type SignatureMoveBlock = { [K in SignatureBlockKey]: number };

/**
 * One move. Deltas are against the standard Special I on the same rules: wind-up ticks vs rules.telegraphTicks, cost per mille vs
 * rules.costSpecialPm, reach mm vs the fighter's reachSpecialMm. Absolute: step-in mm, damage share per mille (replaces
 * specialHalfEffectPm), recovery ticks, trait number, trait ticks. `liteClip`: false = no clip in Lite duels yet (JUSAN, Unity-only).
 */
export type SignatureMoveRow = {
  bot: string; moveId: string; name: string; trait: SigTraitName;
  telDelta: number; costDelta: number; reachDelta: number;
  lungeMm: number; damagePm: number; recoveryTicks: number; traitValue: number; traitTicks: number;
  liteClip: boolean;
};

const row = (bot: string, name: string, trait: SigTraitName, telDelta: number, costDelta: number, reachDelta: number,
  lungeMm: number, damagePm: number, recoveryTicks: number, traitValue: number, traitTicks: number, liteClip = true): SignatureMoveRow =>
  Object.freeze({ bot, moveId: name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""), name, trait,
    telDelta, costDelta, reachDelta, lungeMm, damagePm, recoveryTicks, traitValue, traitTicks, liteClip });

/** The 13 moves, Lite SIG_ROWS order. */
//                                    bot       name              trait     tel cost reach   lunge dmg  rec  tVal  tTicks
export const SIGNATURE_MOVES: readonly SignatureMoveRow[] = Object.freeze([
  row("ace", "COMET CROSS", "DOUBLE", 0, 0, 0, 900, 360, 20, 500, 8),
  row("shadow", "PHANTOM PASS", "RUSH", 2, 20, 0, 2200, 480, 20, 12, 0),
  row("jusan", "INTERCEPT EDGE", "SLIP", 0, 0, -1400, 900, 520, 20, 12, 6, false),
  row("wolf", "LUNAR RUSH", "RUSH", 1, 20, 0, 2000, 520, 20, 12, 0),
  row("era", "TIME SLIP", "SLIP", 0, 0, -800, 900, 560, 20, 12, 7),
  row("tora", "STALK POUNCE", "RUSH", 3, 20, 0, 1900, 520, 20, 12, 0),
  row("ken", "BLADE STORM", "CRUSH", 1, 10, 0, 900, 470, 20, 2000, 0),
  row("gama", "ANCHOR LEAP", "ARMOR", 4, 20, 0, 1100, 480, 20, 1, 0),
  row("kuma", "BEARWALL SLAM", "ARMOR", 5, 20, 0, 700, 490, 20, 1, 0),
  row("hare", "MOON HOP", "SLIP", 0, 0, -1600, 1000, 440, 20, 12, 8),
  row("kurai", "VOID CUT", "RUSH", 2, 20, 0, 2100, 490, 21, 12, 0),
  row("tsuin", "MIRROR SPIN", "DOUBLE", 0, 0, 0, 900, 380, 20, 450, 9),
  row("wake", "RIPTIDE WAVE", "CRUSH", 1, 10, 0, 900, 500, 20, 2400, 0),
]);

export const SIGNATURE_MOVE_IDS: readonly string[] = Object.freeze(SIGNATURE_MOVES.map((r) => r.moveId));

/** The row for a Holobot key ('ace') or name ('ACE'), or null. */
export function signatureMoveForBot(bot: unknown): SignatureMoveRow | null {
  if (typeof bot !== "string") return null;
  const key = toHolobotKey(bot);
  return SIGNATURE_MOVES.find((r) => r.bot === key) ?? null;
}

/** The row for a move id, or null. */
export function signatureMoveById(moveId: unknown): SignatureMoveRow | null {
  return typeof moveId === "string" ? SIGNATURE_MOVES.find((r) => r.moveId === moveId) ?? null : null;
}

/**
 * The issued block entry for one fighter (Lite sigMoves.ts sigMoveFor, same arithmetic): `kit` = the fighter def as issued (its
 * reachSpecialMm), `rules` = the issued global numbers (telegraphTicks, costSpecialPm). Keys in SIGNATURE_BLOCK_KEYS order.
 */
export function signatureMoveBlock(r: SignatureMoveRow, kit: { reachSpecialMm: number }, rules: { telegraphTicks: number; costSpecialPm: number }): SignatureMoveBlock {
  return {
    trait: SIG_TRAIT[r.trait],
    telegraphTicks: Math.max(1, rules.telegraphTicks + r.telDelta),
    reachMm: Math.max(500, kit.reachSpecialMm + r.reachDelta),
    lungeMm: r.lungeMm,
    damagePm: r.damagePm,
    costPm: Math.max(0, rules.costSpecialPm + r.costDelta),
    recoveryTicks: r.recoveryTicks,
    traitValue: r.traitValue,
    traitTicks: r.traitTicks,
  };
}

// ---------------------------------------------------------------- the stored field

export type SyncMoveState = { unlocked: string[]; equipped: string };

/**
 * Defensive read of a stored holobot's syncMove: unlocked keeps only known move ids (deduplicated, table order); equipped is
 * 'standard' unless it names an unlocked move. Junk reads as nothing bought.
 */
export function readSyncMove(raw: unknown): SyncMoveState {
  const r = (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) as { unlocked?: unknown; equipped?: unknown };
  const have = new Set(Array.isArray(r.unlocked) ? r.unlocked.filter((v): v is string => typeof v === "string") : []);
  const unlocked = SIGNATURE_MOVE_IDS.filter((id) => have.has(id));
  const equipped = typeof r.equipped === "string" && unlocked.includes(r.equipped) ? r.equipped : SYNC_MOVE_STANDARD;
  return { unlocked, equipped };
}

type RawHolobot = Record<string, unknown> & { name?: unknown; syncMove?: unknown };
const holobotsOf = (userData: Record<string, unknown>): RawHolobot[] =>
  Array.isArray(userData?.holobots) ? (userData.holobots as RawHolobot[]) : [];
const keyOf = (h: RawHolobot): string => (h && typeof h === "object" && typeof h.name === "string" ? toHolobotKey(h.name) : "");

/**
 * The Signature move a stored Holobot record fights with, or null (standard Special I). Only the bot's OWN move counts, and only
 * once it is unlocked and equipped; anything else (another bot's id, junk, nothing bought) is null.
 */
export function equippedSignatureOf(holobot: unknown): SignatureMoveRow | null {
  if (!holobot || typeof holobot !== "object") return null;
  const h = holobot as RawHolobot;
  const own = signatureMoveForBot(keyOf(h));
  if (!own) return null;
  const s = readSyncMove(h.syncMove);
  return s.equipped === own.moveId ? own : null;
}

/** The equipped Signature move of holobotId ('ace') in a stored profile, or null. Read at fight issue time. */
export function equippedSignatureFor(profile: Record<string, unknown> | null | undefined, holobotId: string): SignatureMoveRow | null {
  const record = holobotsOf(profile ?? {}).find((h) => keyOf(h) === holobotId);
  return equippedSignatureOf(record);
}

// ---------------------------------------------------------------- unlockSyncMove / equipSyncMove

export type SyncMoveErrorCode = "invalid_request" | "not_owned" | "wrong_move" | "special_rank_required" | "not_enough_sp" | "not_unlocked";
export class SyncMoveError extends Error {
  constructor(readonly code: SyncMoveErrorCode, message: string, readonly detail?: Record<string, unknown>) {
    super(message);
    this.name = "SyncMoveError";
  }
}

const HOLOBOT_ID = /^[a-z][a-z0-9_-]{0,39}$/;
const MOVE_ID = /^[a-z0-9-]{1,40}$/;

function readStrictRequest(raw: unknown, fields: readonly string[]): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new SyncMoveError("invalid_request", "A holobotId is required.");
  const r = raw as Record<string, unknown>;
  for (const k of Object.keys(r)) if (k !== "schemaVersion" && !fields.includes(k)) throw new SyncMoveError("invalid_request", `Unknown field ${k}.`);
  if (r.schemaVersion !== undefined && r.schemaVersion !== SYNC_MOVE_SCHEMA) throw new SyncMoveError("invalid_request", "Unknown schemaVersion.");
  if (typeof r.holobotId !== "string" || !HOLOBOT_ID.test(r.holobotId)) throw new SyncMoveError("invalid_request", "A holobotId is required.");
  return r;
}

export type UnlockSyncMoveRequest = { holobotId: string; moveId: string };
export type EquipSyncMoveRequest = { holobotId: string; equipped: string };

export function validateUnlockSyncMoveRequest(raw: unknown): UnlockSyncMoveRequest {
  const r = readStrictRequest(raw, ["holobotId", "moveId"]);
  if (typeof r.moveId !== "string" || !MOVE_ID.test(r.moveId)) throw new SyncMoveError("invalid_request", "A moveId is required.");
  return { holobotId: r.holobotId as string, moveId: r.moveId };
}

export function validateEquipSyncMoveRequest(raw: unknown): EquipSyncMoveRequest {
  const r = readStrictRequest(raw, ["holobotId", "equipped"]);
  if (typeof r.equipped !== "string" || !(r.equipped === SYNC_MOVE_STANDARD || MOVE_ID.test(r.equipped))) throw new SyncMoveError("invalid_request", "equipped must be 'standard' or a move id.");
  return { holobotId: r.holobotId as string, equipped: r.equipped };
}

export type UnlockSyncMoveReply = {
  schemaVersion: typeof SYNC_MOVE_SCHEMA; holobotId: string; moveId: string;
  /** SP taken by THIS call: 750, or 0 when the move was already unlocked (idempotent repeat). */
  cost: number; alreadyUnlocked: boolean; syncPoints: number; syncMove: SyncMoveState;
};
export type EquipSyncMoveReply = {
  schemaVersion: typeof SYNC_MOVE_SCHEMA; holobotId: string; equipped: string; changed: boolean; syncMove: SyncMoveState;
};

const balanceOf = (userData: Record<string, unknown>) => Math.max(0, Math.floor(Number(userData.syncPoints) || 0));

function ownedIndex(userData: Record<string, unknown>, holobotId: string): number {
  const index = holobotsOf(userData).findIndex((h) => keyOf(h) === holobotId);
  if (index < 0) throw new SyncMoveError("not_owned", "You do not own that Holobot.");
  return index;
}

function ownMove(holobotId: string, moveId: string): SignatureMoveRow {
  const own = signatureMoveForBot(holobotId);
  if (!own || own.moveId !== moveId) {
    throw new SyncMoveError("wrong_move", "That is not this Holobot's Signature move.", { expectedMoveId: own ? own.moveId : null });
  }
  return own;
}

const withSyncMove = (userData: Record<string, unknown>, index: number, s: SyncMoveState): RawHolobot[] => {
  const next = [...holobotsOf(userData)];
  next[index] = { ...next[index], syncMove: { unlocked: [...s.unlocked], equipped: s.equipped } };
  return next;
};

/**
 * unlockSyncMove against the stored user doc (run inside a transaction). Checks in order: owned Holobot, the move is that bot's
 * own Signature, already unlocked (idempotent: no charge, no write), SPECIAL slot rank >= 1 (the rank fights use: stored live
 * moves, else the carried old card rank), balance >= 750. Buying does not equip: SPECIAL I stays as it was until equipSyncMove.
 * Returns `updates` to merge into users/{uid} (null = nothing to write).
 */
export function transactUnlockSyncMove(userData: Record<string, unknown>, req: UnlockSyncMoveRequest): { reply: UnlockSyncMoveReply; updates: Record<string, unknown> | null } {
  const index = ownedIndex(userData, req.holobotId);
  const own = ownMove(req.holobotId, req.moveId);
  const holobot = holobotsOf(userData)[index];
  const current = readSyncMove(holobot.syncMove);
  const balance = balanceOf(userData);
  if (current.unlocked.includes(own.moveId)) {
    return { reply: { schemaVersion: SYNC_MOVE_SCHEMA, holobotId: req.holobotId, moveId: own.moveId, cost: 0, alreadyUnlocked: true, syncPoints: balance, syncMove: current }, updates: null };
  }
  const specialRank: MoveRank = liveMoveRanksOf(holobot).special;
  if (specialRank < SIGNATURE_MIN_SPECIAL_RANK) {
    throw new SyncMoveError("special_rank_required", `Needs SPECIAL rank ${SIGNATURE_MIN_SPECIAL_RANK}.`, { specialRank, requiredRank: SIGNATURE_MIN_SPECIAL_RANK });
  }
  if (balance < SIGNATURE_MOVE_SP_COST) {
    throw new SyncMoveError("not_enough_sp", `Not enough Sync Points (need ${SIGNATURE_MOVE_SP_COST}).`, { cost: SIGNATURE_MOVE_SP_COST, syncPoints: balance });
  }
  const next: SyncMoveState = readSyncMove({ unlocked: [...current.unlocked, own.moveId], equipped: current.equipped });
  const syncPoints = balance - SIGNATURE_MOVE_SP_COST;
  return {
    reply: { schemaVersion: SYNC_MOVE_SCHEMA, holobotId: req.holobotId, moveId: own.moveId, cost: SIGNATURE_MOVE_SP_COST, alreadyUnlocked: false, syncPoints, syncMove: next },
    updates: { holobots: withSyncMove(userData, index, next), syncPoints },
  };
}

/**
 * equipSyncMove against the stored user doc: 'standard' always works for an owned Holobot; a move id must be that bot's own
 * Signature and already unlocked. Re-equipping the current choice writes nothing (changed: false). No SP moves.
 */
export function transactEquipSyncMove(userData: Record<string, unknown>, req: EquipSyncMoveRequest): { reply: EquipSyncMoveReply; updates: Record<string, unknown> | null } {
  const index = ownedIndex(userData, req.holobotId);
  const holobot = holobotsOf(userData)[index];
  const current = readSyncMove(holobot.syncMove);
  if (req.equipped !== SYNC_MOVE_STANDARD) {
    const own = ownMove(req.holobotId, req.equipped);
    if (!current.unlocked.includes(own.moveId)) throw new SyncMoveError("not_unlocked", "Unlock this Signature move first.");
  }
  if (current.equipped === req.equipped) {
    return { reply: { schemaVersion: SYNC_MOVE_SCHEMA, holobotId: req.holobotId, equipped: current.equipped, changed: false, syncMove: current }, updates: null };
  }
  const next: SyncMoveState = { unlocked: current.unlocked, equipped: req.equipped };
  return {
    reply: { schemaVersion: SYNC_MOVE_SCHEMA, holobotId: req.holobotId, equipped: req.equipped, changed: current.equipped !== req.equipped, syncMove: next },
    updates: { holobots: withSyncMove(userData, index, next) },
  };
}

/** HttpsError code for a SyncMoveError (the callables send `rejectionCode` = the SyncMoveError code in details). */
export function syncMoveHttpsCode(code: SyncMoveErrorCode): "invalid-argument" | "failed-precondition" {
  return code === "invalid_request" || code === "wrong_move" ? "invalid-argument" : "failed-precondition";
}
