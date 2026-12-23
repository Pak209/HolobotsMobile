/**
 * P33 option A: paid settles per account per UTC day on the legacy rival settle and the plain HoloZone run settle.
 * Replay-checked (input-log), resolver and async PvP settles are never counted and never capped.
 * At or over a cap the settle still SUCCEEDS (closes the battle / run, writes HP, frees the slot, starts the cooldown) and
 * pays 0, recorded as payoutWithheld 'daily_cap'. The counters live at rivalBattles/{uid}/ledger/legacyPayouts and
 * holoZoneRuns/{uid}/ledger/legacyPayouts (server-only paths); the day is checked on read (no schedule).
 * HOLOCITY_LEGACY_PAY_CAP=0 turns the caps off; anything else or unset = on. Pure module.
 */
export const LEGACY_PAYOUTS_SCHEMA = 'legacy-payouts-1';
export const LEGACY_PAY_CAP_FLAG = 'HOLOCITY_LEGACY_PAY_CAP';
export const LEGACY_PAYOUT_CAPS = { rivalWins: 60, rivalLosses: 30, zoneRuns: 30, zoneKits: 10 } as const;
export type LegacyPaidKind = keyof typeof LEGACY_PAYOUT_CAPS;
export type LegacyPaid = Record<LegacyPaidKind, number>;
/** Why a settle closed with nothing paid. 'daily_cap': the daily pay limit (this module); 'implausible' is reserved
 * for future use. */
export type PayoutWithheld = 'daily_cap' | 'implausible';

export function legacyPayCapEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env[LEGACY_PAY_CAP_FLAG] !== '0';
}

const utcDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
const ZERO: LegacyPaid = { rivalWins: 0, rivalLosses: 0, zoneRuns: 0, zoneKits: 0 };

/** Today's counts and whether the stored doc needs rewriting. Missing doc = 0. A doc whose `day` is a string other than today
 * = 0 (checked before the schema, so a bad doc lasts one UTC day at most). A malformed doc or field read today reads as AT
 * the cap (pays 0, never refuses) and sets `malformed`, so the settle rewrites a well-formed doc for today in the same
 * transaction. */
export function readLegacyPaidState(raw: unknown, nowMs: number): { paid: LegacyPaid; malformed: boolean } {
  if (raw === undefined) return { paid: { ...ZERO }, malformed: false };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { paid: { ...LEGACY_PAYOUT_CAPS }, malformed: true };
  const d = raw as Record<string, unknown>;
  if (typeof d.day === 'string' && d.day !== utcDay(nowMs)) return { paid: { ...ZERO }, malformed: false };
  if (d.schemaVersion !== LEGACY_PAYOUTS_SCHEMA || typeof d.day !== 'string') return { paid: { ...LEGACY_PAYOUT_CAPS }, malformed: true };
  let malformed = false;
  const n = (k: LegacyPaidKind): number => {
    const v = d[k];
    if (v === undefined) return 0;
    if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0) return v;
    malformed = true;
    return LEGACY_PAYOUT_CAPS[k];
  };
  const paid = { rivalWins: n('rivalWins'), rivalLosses: n('rivalLosses'), zoneRuns: n('zoneRuns'), zoneKits: n('zoneKits') };
  return { paid, malformed };
}

/** Today's counts (readLegacyPaidState without the rewrite flag). */
export function readLegacyPaid(raw: unknown, nowMs: number): LegacyPaid {
  return readLegacyPaidState(raw, nowMs).paid;
}

export function atLegacyCap(paid: LegacyPaid, kind: LegacyPaidKind): boolean {
  return paid[kind] >= LEGACY_PAYOUT_CAPS[kind];
}

export function legacyPaidBump(paid: LegacyPaid, kind: LegacyPaidKind): LegacyPaid {
  const out: LegacyPaid = { ...paid };
  out[kind] = paid[kind] + 1;
  return out;
}

export function legacyPaidDoc(paid: LegacyPaid, nowMs: number): Record<string, unknown> {
  return { schemaVersion: LEGACY_PAYOUTS_SCHEMA, day: utcDay(nowMs), ...paid };
}

export function legacyPaidPath(root: 'rivalBattles' | 'holoZoneRuns', uid: string): string {
  return `${root}/${uid}/ledger/legacyPayouts`;
}
