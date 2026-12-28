import { Firestore } from 'firebase-admin/firestore';
import { commitVitals, effectiveVitals, VitalsRow } from '../lib/autoHeal';
import { FIGHT_REPLAY_MODE } from '../shared/fightReplayContract';
/**
 * duel-run-lease-1 (owner ruling 1, 2026-12-02): a duel-healing-1 run (duelHealingRuns/{uid}) no longer holds the account's activity
 * lease for good. Besides its own settle (duelHealingHost, unchanged) it closes:
 *  - R1 `battle_closed`: the rival battle it is bound to closes (settle, replay_mismatch, forfeit, left_before_fight), in that
 *    rival transaction (rivalBattleStore);
 *  - R2 `lapsed`: DUEL_RUN_LEASE_MS after its issue (not sliding), by the pre-transaction sweep at every guarded entry;
 *    or, by the run's own settle, when that battle is an input-log one (besideVerifiedFight: the client's HP is not written);
 *  - R3 `superseded`: an activity issue finds it open and UNBOUND (rivalBattleId === null), by the same sweep.
 * Only a well-formed run (wellFormedRun) is ever closed or gets heal deltas; a minimal or malformed record keeps today's
 * fail-closed refusal (duelOpen stays strict inside every transaction). Whoever closes the run writes the squad's HP once:
 * the paid bench heals (healDeltas) on top of the closer's own ledger rows, capped at max and at each healed bot's last heal end
 * (healEnds), except that a legacy client health row already carries its bot's heal (rowHealDeltas); nothing another writer wrote
 * is reversed. `leaseExpiresAtMs`, `leaseSchema` and `closedBy` are host-internal record fields (duelHealingHost wire() strips
 * them); replies, refusal codes and the duel-healing-1 schemaVersion are unchanged.
 */
export const DUEL_RUN_LEASE_MS = 6 * 60_000;
/** The optional issue key a lease-aware client sends (a fail-safe probe: an old host refuses unknown keys, invalid_request). */
export const DUEL_RUN_LEASE_SCHEMA = 'duel-run-lease-1';
export type DuelRunClosedBy = 'battle_closed' | 'lapsed' | 'superseded';
export const DUEL_RUN_CLOSED_BY: readonly DuelRunClosedBy[] = ['battle_closed', 'lapsed', 'superseded'];
type Row = { currentHealth: number; maxHealth: number };
/** The fields every duelHealingHost issue writes (duelHealingHost.ts), as wellFormedRun checks them. */
export type DuelRunRecord = { schemaVersion: 'duel-healing-1'; runId: string; open: true; squad: string[]; vitals: Record<string, unknown>;
  heals: unknown[]; issuedAtMs: number; leaseExpiresAtMs?: unknown; rivalBattleId?: unknown; [field: string]: unknown };

const plainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const validRow = (v: unknown): v is Row => plainObject(v) && finite(v.currentHealth) && finite(v.maxHealth) && v.maxHealth > 0 && v.currentHealth >= 0 && v.currentHealth <= v.maxHealth;
/** A stored ledger row as rivalHealth's storedLedger accepts it (valid HP, optional finite hpUpdatedAt). */
const soundStoredRow = (stored: unknown, id: string): boolean => {
  if (!plainObject(stored)) return false;
  const r = stored[id];
  return validRow(r) && ((r as VitalsRow).hpUpdatedAt === undefined || finite((r as VitalsRow).hpUpdatedAt));
};
/** repairUse's 1e-6 rounding (lib/repairItems.ts), so a delta sum never prints float noise. */
const clean = (n: number) => Math.round(n * 1e6) / 1e6;

/** An open run exactly as duelHealingHost issue writes it. Anything else is never closed or healed here. */
export function wellFormedRun(raw: unknown): raw is DuelRunRecord {
  return plainObject(raw) && raw.schemaVersion === 'duel-healing-1' && raw.open === true && typeof raw.runId === 'string'
    && Array.isArray(raw.squad) && raw.squad.length >= 1 && raw.squad.length <= 3 && raw.squad.every(id => typeof id === 'string')
    && plainObject(raw.vitals) && Array.isArray(raw.heals) && finite(raw.issuedAtMs);
}
/** When the lease ends: the issue's stored leaseExpiresAtMs, else (a run issued before this release) issue + DUEL_RUN_LEASE_MS. */
export function leaseEndMs(run: { issuedAtMs: number; leaseExpiresAtMs?: unknown }): number {
  return finite(run.leaseExpiresAtMs) ? run.leaseExpiresAtMs : run.issuedAtMs + DUEL_RUN_LEASE_MS;
}
/** R2: a well-formed open run past its lease end. A minimal record (no issuedAtMs) never lapses. */
export function runLapsed(raw: unknown, nowMs: number): boolean {
  return wellFormedRun(raw) && nowMs > leaseEndMs(raw);
}
type PaidHeal = { holobotId: string; before: number; after: number };
const paidHeals = (run: { squad: readonly string[]; heals: readonly unknown[] }): PaidHeal[] => run.heals.filter((h): h is PaidHeal =>
  plainObject(h) && typeof h.holobotId === 'string' && run.squad.includes(h.holobotId) && finite(h.before) && finite(h.after) && h.after > h.before);
/** The paid bench heals per squad bot: the sum of after - before over run.heals (before is the observed HP, desktopItemsHost). */
export function healDeltas(run: { squad: readonly string[]; heals: readonly unknown[] }): Record<string, number> {
  const out: Record<string, number> = {};
  for (const h of paidHeals(run)) out[h.holobotId] = clean((out[h.holobotId] ?? 0) + h.after - h.before);
  return out;
}
/**
 * Heal-end fix (2026-12-04, from a reported duel): each healed bot's LAST paid heal's ending HP, the row desktopItemsHost wrote to the run and
 * the HP the client then presents. A bench bot never rises after it, so no close may credit a healed bot above it. Before, a bot
 * KO'd at 0 and patched to 130 was credited its issue row (87, the KO is in no ledger row) + 130 = 200 when its row was missing.
 */
export function healEnds(run: { squad: readonly string[]; heals: readonly unknown[] }): Record<string, number> {
  const out: Record<string, number> = {};
  for (const h of paidHeals(run)) out[h.holobotId] = h.after;
  return out;
}
/** The run bound to this battle was closed by its OWN settle (legacy closed records have no closedBy): its settle wrote the HP. */
export function runOwnsDuelHp(raw: unknown, battleId: string): boolean {
  return plainObject(raw) && raw.rivalBattleId === battleId && raw.open === false && raw.closedBy === undefined;
}
export type RivalSettleHp = 'skip' | 'r1' | 'capped' | 'unbound';
/**
 * The rival close's HP decision for the run doc it read (well-formed gate), in order:
 *  - 'skip': the run's own settle wrote the HP (runOwnsDuelHp), or a record bound to this battle that is open but NOT well-formed
 *    (or any other bound shape): today's rule, no HP write and the record is left as it is;
 *  - 'r1': bound to this battle, open and well-formed: the close writes its rows (capped at issue) plus the heal deltas and closes it;
 *  - 'capped': bound to this battle and already closed by this module (closedBy): the rows capped at issue (the deltas were written
 *    when it closed);
 *  - 'unbound': no run, or one bound to another battle (or none): today's path.
 */
export function rivalSettleHp(raw: unknown, battleId: string): RivalSettleHp {
  if (!plainObject(raw) || raw.rivalBattleId !== battleId) return 'unbound';
  if (runOwnsDuelHp(raw, battleId)) return 'skip';
  if (raw.open === true) return wellFormedRun(raw) ? 'r1' : 'skip';
  if (raw.open === false && DUEL_RUN_CLOSED_BY.includes(raw.closedBy as DuelRunClosedBy)) return 'capped';
  return 'skip';
}
/** The rival rows capped per bot at the battle's issued HP, so a bench bot healed above its issue never refuses settleVitals. */
export function capAtIssue<R extends { holobotId: string; currentHealth: number }>(rows: readonly R[], issued: unknown): R[] {
  const at = plainObject(issued) ? issued : {};
  return rows.map(r => { const s = at[r.holobotId]; return validRow(s) && r.currentHealth > s.currentHealth ? { ...r, currentHealth: s.currentHealth } : r; });
}
/**
 * The heal deltas R1 adds in the rival settle's LEGACY health-rows branch (Unity's town and citizen duels, and the lost settle of their
 * abandon). A client health row is the PRESENTED HP, so it already carries every heal paid on that bot: each healed bot keeps only
 * the part of its delta that capAtIssue cut from its row (sent - applied, at most the delta, never below 0), and a healed bot the
 * client sent NO row for keeps its whole delta (closeRunWrites then stops it at its heal end, healEnds). A Unity build with the
 * heal-end fix also sends a row for every bot healed in the open run, at or above its issued HP too (HolobotHealthObservation.Lowered),
 * so each healed bot lands on its presented row; an older build's rows stay strictly below the issued HP. Receipt and replay rows
 * (resolver, input-log) never carry a bench heal: those branches keep healDeltas whole.
 */
export function rowHealDeltas(run: { squad: readonly string[]; heals: readonly unknown[] }, sent: readonly { holobotId: string; currentHealth: number }[],
  applied: readonly { holobotId: string; currentHealth: number }[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [id, delta] of Object.entries(healDeltas(run))) {
    const row = sent.find(r => r.holobotId === id), cut = applied.find(r => r.holobotId === id);
    const keep = row && cut ? clean(Math.min(delta, Math.max(0, row.currentHealth - cut.currentHealth))) : delta;
    if (keep > 0) out[id] = keep;
  }
  return out;
}
/**
 * The writes that close a well-formed run: the record (open false, closedBy, a duel-healing-1 settlement whose vitals are the final
 * squad rows) and, when anything changes, the ledger to write. `baseVitals` (plain rows of the WHOLE ledger the closer writes anyway,
 * R1 in the rival settle) gets the deltas and is committed as a whole; without it (R1 on forfeit / replay_mismatch /
 * left_before_fight, R2, R3) only the healed bots are written, on the current effective ledger, so no other row is touched. A bot
 * whose ledger row is missing or malformed, or whose maxHealth differs from the run's row, is skipped. Never throws on HP shape.
 * `deltas` defaults to every paid heal (healDeltas); the legacy health-rows settle passes rowHealDeltas instead. A healed bot never
 * ends above its last heal end (healEnds: the closer's row does not carry the damage it took before that heal); only the onboarding
 * mentor loss (issued rows restored, DECISIONS #72.3) passes `atHealEnd` false and keeps issue row + every heal.
 */
export function closeRunWrites(run: DuelRunRecord, profile: Record<string, unknown>, nowMs: number, closedBy: DuelRunClosedBy,
  baseVitals?: Record<string, Row>, deltas: Record<string, number> = healDeltas(run), atHealEnd = true): { record: Record<string, unknown>; holobotVitals?: Record<string, VitalsRow> } {
  const stored = profile.holobotVitals;
  const base: Record<string, unknown> = baseVitals ?? effectiveVitals(stored, nowMs);
  const ends = atHealEnd ? healEnds(run) : {};
  const healed: Record<string, Row> = {};
  for (const [id, delta] of Object.entries(deltas)) {
    const row = base[id], issued = run.vitals[id];
    if (!validRow(row) || !validRow(issued) || row.maxHealth !== issued.maxHealth) continue;
    // on the stored ledger, the stored row itself must be sound (a stamp-less row READS as full, whatever it holds)
    if (!baseVitals && !soundStoredRow(stored, id)) continue;
    healed[id] = { currentHealth: Math.min(row.maxHealth, clean(row.currentHealth + delta), ends[id] ?? Infinity), maxHealth: row.maxHealth };
  }
  let holobotVitals: Record<string, VitalsRow> | undefined;
  if (baseVitals) holobotVitals = commitVitals(stored, { ...baseVitals, ...healed }, nowMs);
  else if (Object.keys(healed).length && plainObject(stored)) holobotVitals = { ...(stored as Record<string, VitalsRow>), ...commitVitals(stored, healed, nowMs) };
  const vitals: Record<string, Row> = {};
  for (const id of run.squad) {
    const row = healed[id] ?? (baseVitals || soundStoredRow(stored, id) ? base[id] : undefined), v = validRow(row) ? row : run.vitals[id];
    if (validRow(v)) vitals[id] = { currentHealth: v.currentHealth, maxHealth: v.maxHealth };
  }
  const settlement = { schemaVersion: 'duel-healing-1', runId: run.runId, vitals, heals: run.heals, settledAtMs: nowMs, alreadyProcessed: false };
  return { record: { ...run, open: false, closedBy, settlement }, ...(holobotVitals ? { holobotVitals } : {}) };
}
/**
 * Heal-end fix: the per-bot ceiling for LEGACY health rows once this module already closed the run ('capped'): the battle's issued
 * row, except that a bot healed in the run may show up to the row the close wrote for it (its settlement row), so a fixed Unity
 * build's row that carries the heal is not cut back to the issue (the ledger already holds the heal; min(ledger, row) applies).
 */
export function closedRunCeilings(issued: unknown, run: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = plainObject(issued) ? { ...issued } : {};
  if (!plainObject(run) || !Array.isArray(run.squad) || !Array.isArray(run.heals) || !plainObject(run.settlement) || !plainObject(run.settlement.vitals)) return out;
  const closed = run.settlement.vitals as Record<string, unknown>;
  for (const id of Object.keys(healEnds(run as { squad: string[]; heals: unknown[] }))) {
    const at = out[id], row = closed[id];
    if (validRow(at) && validRow(row) && row.maxHealth === at.maxHealth && row.currentHealth > at.currentHealth) out[id] = { ...at, currentHealth: row.currentHealth };
  }
  return out;
}
/**
 * C4.3 (lapse heal drop): the 'capped' RECEIPT branches of the rival settle (input-log replay, resolver). The lease close already
 * wrote each paid bench heal on the ledger, but a receipt row never carries a bench heal (heals are outside the sim), so
 * settleVitals' min(ledger, row) put a healed bot that has a row back on its fight row and the paid heal was lost. Each healed bot
 * WITH a row gets what R1 gives it: its settled row + its heal delta, at most its max and its last heal end, never below the
 * settled row (so HP only rises, by at most the paid heal). A bot without a row keeps its settled row (the ledger already holds
 * the close's heal). A run that is not shaped like a duel-healing-1 record, a row of another max, or a bot with no heal: unchanged.
 */
export function cappedReceiptHeals<V extends Row>(run: unknown, settled: Record<string, V>, rows: readonly { holobotId: string }[]): Record<string, V> {
  if (!plainObject(run) || !Array.isArray(run.squad) || !Array.isArray(run.heals) || !plainObject(run.vitals)) return settled;
  const r = run as { squad: string[]; heals: unknown[]; vitals: Record<string, unknown> };
  const deltas = healDeltas(r), ends = healEnds(r), out: Record<string, V> = { ...settled };
  for (const { holobotId: id } of rows) {
    const delta = deltas[id], row = out[id], issued = r.vitals[id];
    if (!delta || !validRow(row) || !validRow(issued) || row.maxHealth !== issued.maxHealth) continue;
    out[id] = { ...row, currentHealth: Math.max(row.currentHealth, Math.min(row.maxHealth, clean(row.currentHealth + delta), ends[id] ?? Infinity)) };
  }
  return out;
}
/** A run issued this soon after a fight closed still belongs to it: its issue was on the way. */
export const FIGHT_JUST_CLOSED_MS = 10_000;
/**
 * Whether the server itself writes the HP of the fight this run stands beside, so that the run's own settle must not (it closes with
 * the paid heals only): the run is bound to an input-log rival battle; or it is bound to none, and a wild duel was still open in its
 * time when the run was issued, or a wild duel or a live Arena match closed after the run's issue or just before it. False for every other
 * run: the presented HP lands. (A live rival battle, daily PvP too, binds the run while it is open; with an Arena match or a cup open there
 * is no run.)
 * Read before the settle's transaction, without locks: those fights' settles hold these docs while they wait for users/{uid}, the mode of
 * a battle never changes, and a wild duel is either still open here or has left its closing time (at most its expiry).
 */
export async function besideVerifiedFight(db: Firestore, uid: string): Promise<{ runId: string; beside: boolean } | null> {
  const run = (await db.doc(`duelHealingRuns/${uid}`).get()).data();
  if (!wellFormedRun(run)) return null;
  const read = async (path: string) => { const v = (await db.doc(path).get()).data(); return plainObject(v) ? v : {}; };
  if (typeof run.rivalBattleId === 'string') {
    const { duel } = await read(`rivalBattles/${uid}/battles/${run.rivalBattleId}`);
    return { runId: run.runId, beside: plainObject(duel) && duel.mode === FIGHT_REPLAY_MODE };
  }
  const [wild, arena] = await Promise.all([read(`wildDuels/${uid}`), read(`arenaMatches/${uid}`)]);
  const near = (at: unknown) => finite(at) && at >= run.issuedAtMs - FIGHT_JUST_CLOSED_MS;
  let beside = near(wild.closedAtMs);
  if (!beside && typeof wild.open === 'string') beside = near((await read(`wildDuels/${uid}/duels/${wild.open}`)).expiresAtMs);
  if (!beside && near(arena.closedAtMs) && typeof arena.matchId === 'string') {
    const m = await read(`arenaMatches/${uid}/matches/${arena.matchId}`);
    beside = plainObject(m.duel) && m.duel.mode === FIGHT_REPLAY_MODE && near(m.expiresAtMs);
  }
  return { runId: run.runId, beside };
}
/** R2 / R3: why the sweep closes this record now, or null (not well-formed, not lapsed, and not a supersedable unbound run). */
export function sweepReason(raw: unknown, nowMs: number, supersedeUnbound: boolean): DuelRunClosedBy | null {
  if (!wellFormedRun(raw)) return null;
  if (nowMs > leaseEndMs(raw)) return 'lapsed';
  if (supersedeUnbound && raw.rivalBattleId === null) return 'superseded';
  return null;
}
/**
 * The pre-transaction sweep every guarded entry runs BEFORE its own transaction (sweepExpiredLiveBattles' pattern): one doc read
 * when there is nothing to do; otherwise one transaction re-reads the run and users/{uid}, re-checks and closes it (R2, or R3 with
 * `supersedeUnbound`). Returns what it did. A missing profile leaves everything as it is (the caller refuses on its own).
 */
export async function sweepDuelRun(db: Firestore, uid: string, nowMs: number, opts: { supersedeUnbound: boolean }): Promise<DuelRunClosedBy | null> {
  const ref = db.doc(`duelHealingRuns/${uid}`), userRef = db.doc(`users/${uid}`);
  if (!sweepReason((await ref.get()).data(), nowMs, opts.supersedeUnbound)) return null;
  return db.runTransaction(async tx => {
    const run = (await tx.get(ref)).data(), why = sweepReason(run, nowMs, opts.supersedeUnbound);
    if (!why) return null;
    const user = await tx.get(userRef);
    if (!user.exists) return null;
    const { record, holobotVitals } = closeRunWrites(run as DuelRunRecord, user.data()!, nowMs, why);
    if (holobotVitals) tx.update(userRef, { holobotVitals });
    tx.set(ref, record);
    return why;
  });
}
