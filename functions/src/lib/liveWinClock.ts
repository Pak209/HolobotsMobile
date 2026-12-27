/**
 * How long a verified live win still has to wait before it may settle (0 = now): never sooner than the host's own floor, and never
 * sooner than its logged fight could have been played (30 ticks a second, 3 s of slack; holozone/expedition.ts has the same rule).
 * The refusal is too_fast with this wait as retryAfterMs: nothing is written and the same log settles later. A loss never waits.
 *
 * Pure module: safe to import from tests.
 */
import { TICK_HZ } from "../sim/fight/rules";

const SLACK_MS = 3000;

export function liveWinWaitMs(endTick: number, sinceMs: number, floorMs: number): number {
  const played = Number.isFinite(endTick) ? Math.ceil((endTick * 1000) / TICK_HZ) - SLACK_MS : 0;
  return Math.max(0, Math.max(floorMs, played) - sinceMs);
}
