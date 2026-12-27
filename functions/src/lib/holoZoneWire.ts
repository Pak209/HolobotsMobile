/**
 * holoZoneHost wire versions (DECISIONS #54 plan §P1 item 2). Every rule in lib/holoZoneRuns.ts produces the v1 reply
 * (holozone-run-1, deployed 2026-10-06 — byte-identical, JSON key order included, for a client that did not ask for
 * v2: the shipped Unity build). A request carrying `schemaVersion: "holozone-run-2"` gets the v1 reply plus:
 *   issue  → `population` (lib/holoZonePopulation.ts for the issued run's zone and tier; null when the table has no row)
 *   status → `population` (the open run's, or null when there is no open run / no row)
 *   settle → the v1 reply under the v2 version plus the DECISIONS #58 grants (holosGranted, blueprintFragmentsGranted)
 *            and, only on a run with a boss defeat, bossRepairKitsGranted (0 / 1) and bossRepairKitWithheld ("daily_cap")
 * Rulings are identical in both versions; `population` is presentation data (what Unity places), never a ruling.
 * One OPTIONAL key reaches both versions: `settlement.payoutWithheld` ("daily_cap"), present only on a plain run settled at
 * the daily pay limit (lib/legacyPayoutCap.ts), absent on every other settle. The v1 shape is otherwise unchanged; v1
 * clients read the settlement's named fields and ignore unknown keys.
 *
 * Pure module: no firebase imports, safe to import from tests (functions/scripts/test-holozone-population.mjs).
 */
import { holoZonePopulation, HoloZonePopulation } from "./holoZonePopulation";
import { HOLOZONE_SCHEMA_V1, HOLOZONE_SCHEMA_V2, HoloZoneIssueReply, HoloZoneSettleReply, HoloZoneStatusReply, HoloZoneWireVersion } from "./holoZoneRuns";

export { HOLOZONE_SCHEMA_V1, HOLOZONE_SCHEMA_V2 };
export type { HoloZoneWireVersion };

/** The fields holozone-run-2 adds; a v1 reply never carries them. */
export const HOLOZONE_V2_REPLY_FIELDS = ["population"] as const;

export type HoloZoneStatusReplyV2 = Omit<HoloZoneStatusReply, "schemaVersion"> & { schemaVersion: typeof HOLOZONE_SCHEMA_V2; population: HoloZonePopulation | null };
export type HoloZoneIssueReplyV2 = Omit<HoloZoneIssueReply, "schemaVersion"> & { schemaVersion: typeof HOLOZONE_SCHEMA_V2; population: HoloZonePopulation | null };
export type HoloZoneSettleReplyV2 = Omit<HoloZoneSettleReply, "schemaVersion"> & { schemaVersion: typeof HOLOZONE_SCHEMA_V2 };

/** status: v1 unchanged; v2 adds the open run's population (null when none is open or the table has no row). */
export function holoZoneStatusReplyForVersion(reply: HoloZoneStatusReply, version: HoloZoneWireVersion): HoloZoneStatusReply | HoloZoneStatusReplyV2 {
  if (version !== HOLOZONE_SCHEMA_V2) return reply;
  return { ...reply, schemaVersion: HOLOZONE_SCHEMA_V2, population: reply.run ? holoZonePopulation(reply.run.zoneId, reply.run.tier) : null };
}

/** issue: v1 unchanged; v2 adds the issued run's population. */
export function holoZoneIssueReplyForVersion(reply: HoloZoneIssueReply, version: HoloZoneWireVersion): HoloZoneIssueReply | HoloZoneIssueReplyV2 {
  if (version !== HOLOZONE_SCHEMA_V2) return reply;
  return { ...reply, schemaVersion: HOLOZONE_SCHEMA_V2, population: holoZonePopulation(reply.zoneId, reply.tier) };
}

/** The settle fields holozone-run-2 adds (DECISIONS #58 grants); a v1 settle reply never carries them. */
export const HOLOZONE_V2_SETTLE_FIELDS = ["holosGranted", "blueprintFragmentsGranted", "winBonus", "firstWinOfDay", "bossRepairKitsGranted", "bossRepairKitWithheld"] as const;
/** settle: v1 is the deployed shape (the #58 grant fields, the early-progression-1 fields and the boss kit fields stripped; the grants still happen); v2
 * carries them. The nested, optional `settlement.payoutWithheld` is not stripped (see the header). */
export function holoZoneSettleReplyForVersion(reply: HoloZoneSettleReply, version: HoloZoneWireVersion): Omit<HoloZoneSettleReply, (typeof HOLOZONE_V2_SETTLE_FIELDS)[number]> | HoloZoneSettleReplyV2 {
  if (version !== HOLOZONE_SCHEMA_V2) {
    const { holosGranted: _h, blueprintFragmentsGranted: _f, winBonus: _w, firstWinOfDay: _d, bossRepairKitsGranted: _k, bossRepairKitWithheld: _c, ...v1 } = reply;
    return v1;
  }
  return { ...reply, schemaVersion: HOLOZONE_SCHEMA_V2 };
}
