/**
 * DRAFT, INERT: Error Beast populations for future zones that are not live yet. Empty today.
 *
 * PROMOTED (Pak 2026-11-28: HoloZones open for every pilot, Tide Hollow comes in now): the two rows this file held,
 * `tide_hollow` tier 1 and `sky_reach` tier 2 (the PRODUCER DEFAULTS of the chair / producer lane, 2026-10-11, recorded
 * by PR #67), moved verbatim to HOLOZONE_POPULATION_TABLE (lib/holoZonePopulation.ts) together with their
 * HOLOZONE_ZONE_TIERS entries (lib/holoZoneRuns.ts). Pak has not tuned those numbers yet. The mirror
 * Documentation/DRAFTS/2026-10-10-future-zone-populations.json keeps them as the provenance record, and
 * functions/scripts/test-holozone-population-drafts.mjs pins that the live rows are exactly those drafts.
 *
 * Inert by construction, for any row added here later:
 *   - a draft zone is not in HOLOZONE_ZONE_TIERS, so an issue for it is `unknown_zone`;
 *   - a draft zone is not in HOLOZONE_POPULATION_TABLE, so no reply carries its row;
 *   - no runtime module imports this file: only the tests do.
 *
 * Same types as the live table; `draftZonePopulation` derives the holozone-run-2 `population` through the live builder
 * (`populationFromRow`), so a draft has exactly the shape the zone would serve once live. Producer ceiling rule (the
 * Neon Forest rule, 3 + 22 = 25): spawnCount + the sum of timer maxRespawns == MAX_PERFORMANCE_EVENTS (25), so a roster
 * never promises more kills than the settle credits. Beast ids are the four Unity BeastSnapshot ids (`scrapling`,
 * `nullstalker`, `cacheback`, `wyrm`). `boss: null` = no boss is named for the zone yet.
 *
 * How a zone goes live (never by importing this module): a scoped change adds the zone's HOLOZONE_ZONE_TIERS entry AND
 * its HOLOZONE_POPULATION_TABLE row together (the row moved from here, with Pak's tuning), with proof: the coverage
 * test, pinned v1 / v2 replies, and the zone's playable scene.
 *
 * Pure module: no firebase imports.
 */
import { HoloZonePopulation, HoloZonePopulationRow, populationFromRow } from "./holoZonePopulation";

/** Zone → tier → roster for zones not yet live. Inert: see the header. */
export const HOLOZONE_POPULATION_DRAFTS: Readonly<Record<string, Readonly<Record<number, HoloZonePopulationRow>>>> = Object.freeze({});

/** The draft population for a zone at a tier (the holozone-run-2 shape), a fresh copy each call, or null when no draft row. */
export function draftZonePopulation(zoneId: string, tier: number): HoloZonePopulation | null {
  if (!Object.prototype.hasOwnProperty.call(HOLOZONE_POPULATION_DRAFTS, zoneId)) return null;
  const rows = HOLOZONE_POPULATION_DRAFTS[zoneId];
  if (!Object.prototype.hasOwnProperty.call(rows, tier)) return null;
  return populationFromRow(zoneId, tier, rows[tier]);
}
