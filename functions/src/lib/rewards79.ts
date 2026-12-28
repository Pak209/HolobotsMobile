/**
 * rewards-79: the reward numbers of build 79, all of them, in one place. SWITCHED OFF: only HOLOCITY_REWARDS_79 = "1" turns the set on, and
 * it is one set: fewer blueprints, rank jumps that keep their EXP and cost Holos, calmer EXP, and Holos that have a use belong together.
 * With the switch off every rule reads the number that stands beside it in its own module.
 *
 * What was promised before the switch moved is paid as promised: an open Arena match or cup, a running quest.
 * An app learns that the numbers hold from the `rewards` block of the account and shop replies (rewardsWire).
 *
 * Pure module: no imports, no clock.
 */
export const REWARDS_79_FLAG = "HOLOCITY_REWARDS_79";
export function rewards79Enabled(env: Record<string, string | undefined> = process.env): boolean { return env[REWARDS_79_FLAG] === "1"; }

export const REWARDS_79 = Object.freeze({
  /** Blueprints of an Arena win, on every tier: the first paid win of a UTC day, then each other one. */
  arena: Object.freeze({ firstWinBlueprints: 2, winBlueprints: 1 }),
  /** Blueprints of a cup's one-time prize (its Holos and Buddy Units stay; the Legends Cup, not open yet, keeps its own). */
  cupBlueprints: Object.freeze({ starter: 10, champion: 10, rare: 20 } as Readonly<Record<string, number>>),
  /** Holos for a blueprint jump to that rank, also for a new Holobot made at it. A Rank Skip or a Legendary Blueprint costs none on top. */
  rankPriceHolos: Object.freeze({ Common: 0, Champion: 200, Rare: 800, Elite: 2000, Legendary: 4000 } as Readonly<Record<string, number>>),
  questExp: Object.freeze({ forest_patrol: 50, cave_exploration: 80, factory_raid: 120, desert_expedition: 180, abandoned_fortress: 250 } as Readonly<Record<string, number>>),
  /** EXP Boosters of a ticket pack's Booster drop; 0 = the drop is one Energy Refill. */
  packBoosters: Object.freeze({ common: 0, rare: 0, epic: 1, legendary: 1 } as Readonly<Record<string, number>>),
  /** Wins above this tier are worth this tier's EXP. */
  expTopTier: 3,
  /** Rival, Guild Court and HoloZone wins of a UTC day that pay in full, counted together; later ones pay laterWinHolos. */
  fullPayWinsPerDay: 12,
  laterWinHolos: 25,
  rankSkip: Object.freeze({ priceHolos: 4000, everyDays: 7, fromAccountDay: 8 }),
  wildcardPack: Object.freeze({ amount: 8, weeklyHolos: 300, dailyHolos: 2500 }),
  /** The won duel against the same wild Holobot that always catches it. */
  wildSureWin: 2,
});

export const REWARDS_SCHEMA = "rewards-79";
/** The block an app reads the numbers from; empty while they do not hold. */
export function rewardsWire(): { rewards?: { schemaVersion: string } & typeof REWARDS_79 } {
  return rewards79Enabled() ? { rewards: { schemaVersion: REWARDS_SCHEMA, ...REWARDS_79 } } : {};
}

// ---- the price of a rank
export function rankPriceHolos(tierLabel: string): number { return rewards79Enabled() ? REWARDS_79.rankPriceHolos[tierLabel] ?? 0 : 0; }
export type RankPriceRefusal = { rejectionCode: "app_update_needed" | "price_changed" | "not_enough_holos"; message: string; price: number };
/**
 * May this jump be paid? Holos are only taken from an app that names the price it showed (`expectedHolos`); an older one does not know that
 * a rank costs anything, so it is told and nothing is taken. null = go on.
 */
export function rankPriceRefusal(price: number, expectedHolos: unknown, holos: number): RankPriceRefusal | null {
  if (price <= 0) return null;
  const said = price.toLocaleString("en-US");
  if (expectedHolos === undefined || expectedHolos === null) return { rejectionCode: "app_update_needed", price, message: `This rank now costs ${said} Holos. Update the app to buy it.` };
  if (expectedHolos !== price) return { rejectionCode: "price_changed", price, message: `This rank costs ${said} Holos. Look again and tap once more.` };
  if (!(holos >= price)) return { rejectionCode: "not_enough_holos", price, message: `Not enough Holos. This rank costs ${said}.` };
  return null;
}

// ---- EXP
export function expTier(tier: number): number { return rewards79Enabled() ? Math.min(tier, REWARDS_79.expTopTier) : tier; }

// ---- the wins of a day (rival, Guild Court, HoloZone)
export const DAILY_WINS_SCHEMA = "daily-wins-1";
/** Server only, below the rival ledger, deleted with the account. */
export const dailyWinsPath = (uid: string): string => `rivalBattles/${uid}/ledger/dailyWins`;
const utcDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
/** Paid wins so far today. A record that cannot be read counts as a full day (the small amount, never a refusal) until the day is over. */
export function winsToday(raw: unknown, nowMs: number): number {
  if (raw === undefined) return 0;
  const d = raw as { schemaVersion?: unknown; day?: unknown; wins?: unknown } | null;
  if (typeof d?.day === "string" && d.day !== utcDay(nowMs)) return 0;
  return d?.schemaVersion === DAILY_WINS_SCHEMA && typeof d.wins === "number" && Number.isSafeInteger(d.wins) && d.wins >= 0 ? d.wins : REWARDS_79.fullPayWinsPerDay;
}
export function dailyWinsDoc(winsBefore: number, nowMs: number) { return { schemaVersion: DAILY_WINS_SCHEMA, day: utcDay(nowMs), wins: winsBefore + 1 }; }
/** Holos of a paid win after `winsBefore` others today (undefined = not counted here: the full amount). */
export function winHolos(full: number, winsBefore: number | undefined): number {
  return winsBefore !== undefined && winsBefore >= REWARDS_79.fullPayWinsPerDay ? REWARDS_79.laterWinHolos : full;
}

// ---- the shop
const DAY_MS = 24 * 60 * 60 * 1000;
export const RANK_SKIP_BOUGHT_FIELD = "lastRankSkipAt";
export const DAILY_PACK_BOUGHT_FIELD = "lastDailyWildcardPackAt";
export const DAILY_PACK_ITEM_NAME = "Daily Wildcard Blueprints";
const at = (v: unknown): number => { const n = Number(v || 0); return Number.isFinite(n) ? n : 0; };
/** When the next Rank Skip may be bought (0 = now). `accountSinceMs` = when the account began; unknown = long ago. */
export function rankSkipOpensAt(profile: Record<string, unknown>, nowMs: number, accountSinceMs: number | undefined): { availableAtMs: number; young: boolean } {
  const first = accountSinceMs === undefined ? 0 : accountSinceMs + (REWARDS_79.rankSkip.fromAccountDay - 1) * DAY_MS;
  const last = at(profile[RANK_SKIP_BOUGHT_FIELD]), next = last > 0 ? last + REWARDS_79.rankSkip.everyDays * DAY_MS : 0, opens = Math.max(first, next);
  return { availableAtMs: nowMs >= opens ? 0 : opens, young: first >= next };
}
/** One wildcard pack a UTC day, the weekly or the daily one, whichever is bought first: when the next one may be bought (0 = now). */
export function packDayOpensAt(profile: Record<string, unknown>, nowMs: number): number {
  const today = utcDay(nowMs), bought = [profile.lastWildcardPackAt, profile[DAILY_PACK_BOUGHT_FIELD]].some((v) => at(v) > 0 && utcDay(at(v)) === today);
  return bought ? Date.parse(`${today}T00:00:00.000Z`) + DAY_MS : 0;
}
