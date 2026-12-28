/**
 * Server-side quest/training claims and sync-stat upgrades.
 *
 * Mirror of the mobile app's pure modules:
 *   - quest/training tables + claim math: `mobile/src/lib/progressionSystems.ts`
 *     and the claim builders in `mobile/src/lib/progressionClaims.ts`
 *   - sync-stat costs/caps/ability unlocks: `mobile/src/lib/syncProgression.ts`
 *
 * `mobile/src/lib/__tests__/progressionServerParity.test.ts` imports this
 * file and fails if the two sides drift.
 *
 * Server-only hardening (deliberate differences from the client path):
 *   - quest SUCCESS IS ROLLED AT CLAIM TIME with server RNG (the legacy
 *     client rolled at start and stored the outcome — trivially forgeable);
 *   - quest rewards come from the definition table, never from the stored
 *     record (inflated stored rewards are ignored);
 *   - the stored holobotPower is clamped before the success roll;
 *   - training stat boosts are clamped to the course's legal range and
 *     restricted to the course's stat(s); training EXP comes from the table.
 *
 * Pure module: no firebase imports, safe to import from tests.
 */

import { REWARDS_79 } from "./rewards79";
import {
  applyAttributeBoost,
  applyHolobotExperience,
  computeLeaderboardScore,
  getHolobotBattleStats,
  getLegacyBattleSpeed,
  getSyncRank,
  normalizeUserHolobot,
  type AttributeBoostRefusal,
  type ServerHolobot,
} from "./progression";
import { MARKETPLACE_PART_CATALOG, type MarketplacePartRarity } from "./economy";

// ---------------------------------------------------------------------------
// Tables (mirrors of QUEST_DEFINITIONS / TRAINING_COURSES economy fields)
// ---------------------------------------------------------------------------

export type QuestId =
  | "forest_patrol"
  | "cave_exploration"
  | "factory_raid"
  | "desert_expedition"
  | "abandoned_fortress";

export type QuestRewardItemKey = "common" | "rare" | "legendary";

export type QuestEconomy = {
  durationMinutes: number;
  energyCost: number;
  id: QuestId;
  recommendedPower: number;
  rewards: { exp: number; itemAmount?: number; itemKey?: QuestRewardItemKey; syncPoints: number };
};

export const QUEST_ECONOMY: QuestEconomy[] = [
  { durationMinutes: 15, energyCost: 10, id: "forest_patrol", recommendedPower: 800, rewards: { exp: 50, syncPoints: 15 } },
  { durationMinutes: 30, energyCost: 15, id: "cave_exploration", recommendedPower: 1500, rewards: { exp: 120, itemAmount: 1, itemKey: "common", syncPoints: 30 } },
  { durationMinutes: 60, energyCost: 20, id: "factory_raid", recommendedPower: 2500, rewards: { exp: 250, itemAmount: 2, itemKey: "rare", syncPoints: 60 } },
  { durationMinutes: 120, energyCost: 25, id: "desert_expedition", recommendedPower: 4000, rewards: { exp: 500, itemAmount: 2, itemKey: "legendary", syncPoints: 100 } },
  { durationMinutes: 240, energyCost: 30, id: "abandoned_fortress", recommendedPower: 6500, rewards: { exp: 1000, itemAmount: 3, itemKey: "legendary", syncPoints: 200 } },
];

/** `rewards79`: the EXP of that set; a run pays the numbers it was started under (progressionTimers QuestTimer.rewards79). */
export function getQuestEconomy(questId: string, rewards79 = false): QuestEconomy | null {
  const quest = QUEST_ECONOMY.find((it) => it.id === questId) ?? null;
  return quest && rewards79 ? { ...quest, rewards: { ...quest.rewards, exp: REWARDS_79.questExp[quest.id] ?? quest.rewards.exp } } : quest;
}

export type TrainingCourseId = "attack" | "defense" | "health" | "speed" | "special" | "balanced";

export type TrainingCourseEconomy = {
  durationMinutes: number;
  energyCost: number;
  expReward: number;
  id: TrainingCourseId;
  maxBoost: number;
  minBoost: number;
  /** The highest boost any earlier rule rolled. A drill the host started before a change is still valid up to this value. */
  startedMaxBoost: number;
  /** boostedAttributes keys this course may touch. */
  statKeys: readonly string[];
};

const SINGLE_STAT_KEYS: Record<Exclude<TrainingCourseId, "balanced">, string> = {
  attack: "attack",
  defense: "defense",
  health: "health",
  special: "special",
  speed: "speed",
};

/**
 * b78 (2026-12-24): a drill rolls +3 to +5 (was +10 to +18). BALANCED always gives +2 on each of
 * the five stats (was +5 to +8). Boosts already earned stay.
 */
export const TRAINING_ECONOMY: TrainingCourseEconomy[] = [
  { durationMinutes: 30, energyCost: 10, expReward: 70, id: "attack", maxBoost: 5, minBoost: 3, startedMaxBoost: 18, statKeys: ["attack"] },
  { durationMinutes: 30, energyCost: 10, expReward: 70, id: "defense", maxBoost: 5, minBoost: 3, startedMaxBoost: 18, statKeys: ["defense"] },
  { durationMinutes: 30, energyCost: 10, expReward: 70, id: "health", maxBoost: 5, minBoost: 3, startedMaxBoost: 18, statKeys: ["health"] },
  { durationMinutes: 30, energyCost: 10, expReward: 70, id: "speed", maxBoost: 5, minBoost: 3, startedMaxBoost: 18, statKeys: ["speed"] },
  { durationMinutes: 30, energyCost: 10, expReward: 70, id: "special", maxBoost: 5, minBoost: 3, startedMaxBoost: 18, statKeys: ["special"] },
  { durationMinutes: 60, energyCost: 20, expReward: 140, id: "balanced", maxBoost: 2, minBoost: 2, startedMaxBoost: 8, statKeys: ["attack", "defense", "health", "special", "speed"] },
];

export function getTrainingCourseEconomy(courseId: string): TrainingCourseEconomy | null {
  return TRAINING_ECONOMY.find((course) => course.id === courseId) ?? null;
}

// ---------------------------------------------------------------------------
// Quest claim
// ---------------------------------------------------------------------------

export const MAX_CLAIMED_HOLOBOT_POWER = 50000;

/** Mirror of progressionSystems.getHolobotPowerScore (mobile; parity-tested): the quest power the client shows at
 * start. hardening-2 (critic S3): startQuestRun computes it HERE from the stored holobot and records it server-side;
 * the claim rolls against that record, never a client-written holobotPower. */
export function getHolobotPowerScore(holobot: { name: string; level?: number; boostedAttributes?: unknown }): number {
  const stats = getHolobotBattleStats(holobot.name, holobot.level, holobot.boostedAttributes);
  // DECISIONS #72.78: the speed narrowing is a fight ruling, not a quest/training rebalance — the power score keeps
  // the pre-#72.78 speed column (getLegacyBattleSpeed) whatever the rules-5 flag, so quest odds and stored holobotPower
  // values are unchanged. Flag off, getLegacyBattleSpeed === stats.speed (same column).
  const speed = getLegacyBattleSpeed(holobot.name, holobot.level, holobot.boostedAttributes);
  return Math.round(stats.maxHP * 4 + stats.attack * 6 + stats.defense * 5 + speed * 4 + stats.intelligence * 5);
}

/** Mirror of the client's start-time chance formula, evaluated at claim time. */
export function getQuestSuccessChance(holobotPower: number, recommendedPower: number): number {
  const power = Math.min(MAX_CLAIMED_HOLOBOT_POWER, Math.max(0, Number(holobotPower) || 0));
  return Math.max(0.45, Math.min(0.95, power / Math.max(1, recommendedPower)));
}

export type StoredQuestRecord = {
  rewards79?: unknown;
  endsAt?: unknown;
  holobotName?: unknown;
  holobotPower?: unknown;
  id?: unknown;
  questId?: unknown;
};

export type QuestClaimResult = {
  rewards: QuestEconomy["rewards"];
  succeeded: boolean;
  updates: Record<string, unknown>;
  /** early-progression-1: the Parts this claim granted (empty on a failed run or a quest without an item reward). */
  partsGranted: QuestRewardPart[];
};

/**
 * early-progression-1: the Part rarity a quest's advertised item key pays. There are no "legendary" Parts in the catalog; a
 * legendary quest reward pays the top tier the catalog has (epic). The phone's quest card shows the same mapping.
 */
export const QUEST_REWARD_PART_RARITY: Readonly<Record<QuestRewardItemKey, MarketplacePartRarity>> = { common: "common", rare: "rare", legendary: "epic" };
export type QuestRewardPart = { name: string; rarity: MarketplacePartRarity; slot: string };

/** 32-bit FNV-1a: a deterministic pick, so a run's Parts are a function of its server run id (replays and tests agree). */
function fnv1a(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h >>> 0;
}

/** `amount` Parts of the key's rarity from the Marketplace part catalog, picked by the run id. */
export function questRewardParts(itemKey: QuestRewardItemKey, amount: number, runId: string): QuestRewardPart[] {
  const rarity = QUEST_REWARD_PART_RARITY[itemKey];
  const pool = MARKETPLACE_PART_CATALOG.filter((offer) => offer.rarity === rarity);
  if (!pool.length) return [];
  const out: QuestRewardPart[] = [];
  for (let i = 0; i < Math.max(0, Math.floor(amount)); i++) {
    const offer = pool[fnv1a(`${runId}:${i}`) % pool.length];
    out.push({ name: offer.name, rarity: offer.rarity, slot: offer.slot });
  }
  return out;
}

function upperName(value: unknown): string {
  return typeof value === "string" ? value.toUpperCase() : "";
}

/**
 * Applies a quest claim. Success is decided by `roll` (caller supplies
 * server RNG); rewards always come from the quest table.
 */
export function applyQuestClaim(
  userData: Record<string, unknown>,
  record: StoredQuestRecord,
  roll: number,
): QuestClaimResult | null {
  const quest = getQuestEconomy(typeof record.questId === "string" ? record.questId : "", record.rewards79 === true);
  if (!quest) {
    return null;
  }

  const succeeded = roll <= getQuestSuccessChance(Number(record.holobotPower || 0), quest.recommendedPower);
  const targetName = upperName(record.holobotName);
  const currentHolobots: unknown[] = Array.isArray(userData.holobots) ? userData.holobots : [];

  const nextHolobots = currentHolobots.map((rawHolobot) => {
    const name = upperName((rawHolobot as { name?: unknown })?.name);
    if (name !== targetName || !succeeded) {
      return rawHolobot;
    }
    return applyHolobotExperience(normalizeUserHolobot(rawHolobot), quest.rewards.exp);
  });

  // early-progression-1 (Pak 2026-11-12 playtest: the Cave quest said "COMMON x1" and no part arrived). The item reward used to
  // add to inventory[itemKey], a counter nothing shows or spends. It now grants real Parts into users/{uid}.parts, the same
  // {name, rarity, slot} rows a Marketplace purchase writes (lib/economy.ts buildPartPurchaseUpdatesRaw), so they appear in the
  // Parts tab and can be equipped. The legacy counter is left as it is (never incremented again).
  const nextInventory = { ...((userData.inventory as Record<string, number>) || {}) };
  const partsGranted = succeeded && quest.rewards.itemKey && quest.rewards.itemAmount
    ? questRewardParts(quest.rewards.itemKey, quest.rewards.itemAmount, typeof record.id === "string" ? record.id : String(record.questId))
    : [];
  const nextParts = partsGranted.length
    ? [...(Array.isArray(userData.parts) ? (userData.parts as unknown[]) : []), ...partsGranted.map((part) => ({ ...part }))]
    : undefined;

  const earnedSyncPoints = succeeded ? quest.rewards.syncPoints : 0;
  const nextSyncPoints = Number(userData.syncPoints || 0) + earnedSyncPoints;
  const nextLifetimeSyncPoints = Number(userData.lifetimeSyncPoints || 0) + earnedSyncPoints;
  const nextSeasonSyncPoints = Number(userData.seasonSyncPoints || 0) + earnedSyncPoints;

  const rawRewardSystem =
    userData.rewardSystem && typeof userData.rewardSystem === "object"
      ? (userData.rewardSystem as Record<string, unknown>)
      : {};
  const activeQuests = Array.isArray(rawRewardSystem.activeQuests) ? rawRewardSystem.activeQuests : [];

  return {
    rewards: quest.rewards,
    succeeded,
    partsGranted,
    updates: {
      holobots: nextHolobots,
      inventory: nextInventory,
      ...(nextParts ? { parts: nextParts } : {}),
      leaderboardScore: computeLeaderboardScore({
        holobots: nextHolobots,
        prestigeCount: Number(userData.prestigeCount || 0),
        seasonSyncPoints: nextSeasonSyncPoints,
        wins: Number(userData.wins || 0),
      }),
      lifetimeSyncPoints: nextLifetimeSyncPoints,
      rewardSystem: {
        ...rawRewardSystem,
        activeQuests: activeQuests.filter(
          (entry) => (entry as { id?: unknown })?.id !== record.id,
        ),
      },
      seasonSyncPoints: nextSeasonSyncPoints,
      syncPoints: nextSyncPoints,
      syncRank: getSyncRank(nextLifetimeSyncPoints),
    },
  };
}

// ---------------------------------------------------------------------------
// Training claim
// ---------------------------------------------------------------------------

export type StoredTrainingRecord = {
  courseId?: unknown;
  endsAt?: unknown;
  expReward?: unknown;
  holobotName?: unknown;
  statBoosts?: unknown;
};

/**
 * Clamps stored training boosts to the course's legal shape: only the
 * course's stat keys survive, each bounded to [0, max] (the course's
 * maxBoost unless the caller passes another bound).
 */
export function clampTrainingBoosts(
  course: TrainingCourseEconomy,
  statBoosts: unknown,
  max: number = course.maxBoost,
): Record<string, number> {
  const raw = (statBoosts && typeof statBoosts === "object" ? statBoosts : {}) as Record<string, unknown>;
  const clamped: Record<string, number> = {};

  for (const key of course.statKeys) {
    const value = Math.floor(Number(raw[key] || 0));
    clamped[key] = Math.min(max, Math.max(0, Number.isFinite(value) ? value : 0));
  }

  return clamped;
}

/**
 * `source` "host": the record is the server-only one startTrainingSession wrote, so a drill that was already running when the
 * numbers changed pays the boost rolled (and shown) at its start. Any other record pays at most today's maxBoost.
 */
export function applyTrainingClaim(
  userData: Record<string, unknown>,
  record: StoredTrainingRecord,
  source: "host" | "legacy" = "legacy",
): { updates: Record<string, unknown> } | null {
  const course = getTrainingCourseEconomy(typeof record.courseId === "string" ? record.courseId : "");
  if (!course) {
    return null;
  }

  const boosts = clampTrainingBoosts(course, record.statBoosts, source === "host" ? course.startedMaxBoost : course.maxBoost);
  const targetName = upperName(record.holobotName);
  const currentHolobots: unknown[] = Array.isArray(userData.holobots) ? userData.holobots : [];

  const nextHolobots = currentHolobots.map((rawHolobot) => {
    const name = upperName((rawHolobot as { name?: unknown })?.name);
    if (name !== targetName) {
      return rawHolobot;
    }

    const normalized = normalizeUserHolobot(rawHolobot);
    const currentBoosts = (normalized.boostedAttributes || {}) as Record<string, number>;
    const nextBoosts = {
      ...currentBoosts,
      attack: Number(currentBoosts.attack || 0) + (boosts.attack || 0),
      defense: Number(currentBoosts.defense || 0) + (boosts.defense || 0),
      health: Number(currentBoosts.health || 0) + (boosts.health || 0),
      special: Number(currentBoosts.special || 0) + (boosts.special || 0),
      speed: Number(currentBoosts.speed || 0) + (boosts.speed || 0),
    };

    return applyHolobotExperience({ ...normalized, boostedAttributes: nextBoosts }, course.expReward);
  });

  const rawRewardSystem =
    userData.rewardSystem && typeof userData.rewardSystem === "object"
      ? (userData.rewardSystem as Record<string, unknown>)
      : {};

  return {
    updates: {
      holobots: nextHolobots,
      rewardSystem: {
        ...rawRewardSystem,
        activeTraining: null,
      },
    },
  };
}

// ---------------------------------------------------------------------------
// Sync-stat upgrades (mirror of syncProgression.ts)
// ---------------------------------------------------------------------------

export const MAX_SYNC_STAT = 50;
export const MAX_TOTAL_SYNC_INVESTMENT = 120;

export type SyncStatKey = "bond" | "focus" | "guard" | "power" | "tempo";

export const SYNC_STAT_KEYS: SyncStatKey[] = ["bond", "focus", "guard", "power", "tempo"];

export function getSyncStatUpgradeCost(currentValue: number): number {
  const safeValue = Math.max(0, Math.floor(currentValue || 0));

  if (safeValue < 10) return 25;
  if (safeValue < 20) return 50;
  if (safeValue < 30) return 100;
  if (safeValue < 40) return 175;
  return 275;
}

export function normalizeSyncStats(syncStats: unknown): Record<SyncStatKey, number> {
  const raw = (syncStats && typeof syncStats === "object" ? syncStats : {}) as Record<string, unknown>;
  const clamp = (value: unknown) =>
    Math.max(0, Math.min(MAX_SYNC_STAT, Math.floor(Number(value) || 0)));

  return {
    bond: clamp(raw.bond),
    focus: clamp(raw.focus),
    guard: clamp(raw.guard),
    power: clamp(raw.power),
    tempo: clamp(raw.tempo),
  };
}

/** Mirror of syncProgression.calculateSyncBattleModifiers (mobile). */
export type SyncBattleModifiers = {
  bondExpRewardMultiplier: number;
  focusIntelligenceMultiplier: number;
  focusSpecialMeterMultiplier: number;
  guardDefenseMultiplier: number;
  powerDamageMultiplier: number;
  tempoSpeedMultiplier: number;
  tempoStaminaMultiplier: number;
};

export function calculateSyncBattleModifiers(syncStats: unknown): SyncBattleModifiers {
  const stats = normalizeSyncStats(syncStats);

  return {
    bondExpRewardMultiplier: 1 + stats.bond * 0.003,
    focusIntelligenceMultiplier: 1 + stats.focus * 0.002,
    focusSpecialMeterMultiplier: 1 + stats.focus * 0.002,
    guardDefenseMultiplier: 1 + stats.guard * 0.0015,
    powerDamageMultiplier: 1 + stats.power * 0.002,
    tempoSpeedMultiplier: 1 + stats.tempo * 0.002,
    tempoStaminaMultiplier: 1 + stats.tempo * 0.002,
  };
}

export type PlayerBattleStats = {
  attack: number;
  defense: number;
  intelligence: number;
  maxHP: number;
  speed: number;
};

function clampPositive(value: number, fallback: number): number {
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

/**
 * DECISIONS #53-2/3: a Holobot's real battle stats — getHolobotBattleStats(name,
 * level, boostedAttributes) with the sync modifiers applied exactly as
 * mobile/src/config/arenaConfig.ts buildPlayerFighter does (power → attack,
 * guard → defense, tempo → speed, focus → intelligence = SPECIAL). Equipped
 * parts are NOT included (the arena adds them as flat boosts afterwards).
 */
export function getPlayerBattleStats(rawHolobot: unknown): PlayerBattleStats {
  const holobot = normalizeUserHolobot(rawHolobot);
  const stats = getHolobotBattleStats(holobot.name, holobot.level || 1, holobot.boostedAttributes);
  const sync = calculateSyncBattleModifiers(holobot.syncStats);

  return {
    attack: clampPositive(Math.floor(stats.attack * sync.powerDamageMultiplier), 50),
    defense: clampPositive(Math.floor(stats.defense * sync.guardDefenseMultiplier), 50),
    intelligence: clampPositive(Math.floor(stats.intelligence * sync.focusIntelligenceMultiplier), 50),
    maxHP: clampPositive(stats.maxHP, 150),
    speed: clampPositive(Math.floor(stats.speed * sync.tempoSpeedMultiplier), 50),
  };
}

type AbilityRequirement = {
  holobot: string;
  id: string;
  primaryRequired: number;
  primaryStat: SyncStatKey;
  secondaryRequired?: number;
  secondaryStat?: SyncStatKey;
};

/** Mirror of SYNC_ABILITIES requirements (client keeps names/descriptions). */
export const SYNC_ABILITY_REQUIREMENTS: AbilityRequirement[] = [
  { holobot: "ACE", id: "ace_combo_ignition", primaryRequired: 10, primaryStat: "power" },
  { holobot: "ACE", id: "ace_rocket_tempo", primaryRequired: 25, primaryStat: "tempo" },
  { holobot: "ACE", id: "ace_knockout_rhythm", primaryRequired: 40, primaryStat: "power", secondaryRequired: 20, secondaryStat: "focus" },
  { holobot: "KUMA", id: "kuma_iron_fur_protocol", primaryRequired: 10, primaryStat: "guard" },
  { holobot: "KUMA", id: "kuma_bearwall_sync", primaryRequired: 25, primaryStat: "guard" },
  { holobot: "KUMA", id: "kuma_guardian_core", primaryRequired: 40, primaryStat: "guard", secondaryRequired: 20, secondaryStat: "bond" },
  { holobot: "SHADOW", id: "shadow_ghost_step", primaryRequired: 10, primaryStat: "tempo" },
  { holobot: "SHADOW", id: "shadow_silent_counter", primaryRequired: 25, primaryStat: "focus" },
  { holobot: "SHADOW", id: "shadow_vanish_protocol", primaryRequired: 40, primaryStat: "tempo", secondaryRequired: 20, secondaryStat: "focus" },
  { holobot: "ERA", id: "era_chrono_read", primaryRequired: 10, primaryStat: "focus" },
  { holobot: "ERA", id: "era_time_slip", primaryRequired: 25, primaryStat: "tempo" },
  { holobot: "ERA", id: "era_rewind_pulse", primaryRequired: 40, primaryStat: "focus", secondaryRequired: 20, secondaryStat: "bond" },
  { holobot: "HARE", id: "hare_guarded_stance", primaryRequired: 10, primaryStat: "guard" },
  { holobot: "HARE", id: "hare_counter_claw", primaryRequired: 25, primaryStat: "guard" },
  { holobot: "HARE", id: "hare_last_hop_reflex", primaryRequired: 40, primaryStat: "guard", secondaryRequired: 20, secondaryStat: "tempo" },
  { holobot: "TORA", id: "tora_predator_mark", primaryRequired: 10, primaryStat: "power" },
  { holobot: "TORA", id: "tora_stalk_pattern", primaryRequired: 25, primaryStat: "tempo" },
  { holobot: "TORA", id: "tora_pounce_protocol", primaryRequired: 40, primaryStat: "power", secondaryRequired: 20, secondaryStat: "tempo" },
  { holobot: "WAKE", id: "wake_flow_state", primaryRequired: 10, primaryStat: "tempo" },
  { holobot: "WAKE", id: "wake_torrent_shift", primaryRequired: 25, primaryStat: "tempo" },
  { holobot: "WAKE", id: "wake_riptide_loop", primaryRequired: 40, primaryStat: "tempo", secondaryRequired: 20, secondaryStat: "bond" },
  { holobot: "GAMA", id: "gama_spring_guard", primaryRequired: 10, primaryStat: "guard" },
  { holobot: "GAMA", id: "gama_heavy_leap", primaryRequired: 25, primaryStat: "power" },
  { holobot: "GAMA", id: "gama_amphibian_anchor", primaryRequired: 40, primaryStat: "guard", secondaryRequired: 20, secondaryStat: "power" },
  { holobot: "KEN", id: "ken_blade_focus", primaryRequired: 10, primaryStat: "focus" },
  { holobot: "KEN", id: "ken_clean_cut", primaryRequired: 25, primaryStat: "power" },
  { holobot: "KEN", id: "ken_blade_storm", primaryRequired: 40, primaryStat: "focus", secondaryRequired: 20, secondaryStat: "tempo" },
  { holobot: "KURAI", id: "kurai_dark_veil", primaryRequired: 10, primaryStat: "guard" },
  { holobot: "KURAI", id: "kurai_pressure_field", primaryRequired: 25, primaryStat: "focus" },
  { holobot: "KURAI", id: "kurai_void_shell", primaryRequired: 40, primaryStat: "guard", secondaryRequired: 20, secondaryStat: "focus" },
  { holobot: "TSUIN", id: "tsuin_twin_strike", primaryRequired: 10, primaryStat: "tempo" },
  { holobot: "TSUIN", id: "tsuin_linked_rhythm", primaryRequired: 25, primaryStat: "tempo" },
  { holobot: "TSUIN", id: "tsuin_mirror_chain", primaryRequired: 40, primaryStat: "tempo", secondaryRequired: 20, secondaryStat: "power" },
  { holobot: "WOLF", id: "wolf_lunar_howl", primaryRequired: 10, primaryStat: "bond" },
  { holobot: "WOLF", id: "wolf_pack_instinct", primaryRequired: 25, primaryStat: "power" },
  { holobot: "WOLF", id: "wolf_alpha_surge", primaryRequired: 40, primaryStat: "bond", secondaryRequired: 20, secondaryStat: "focus" },
];

export function getUnlockedSyncAbilityIds(
  holobotName: string,
  syncStats: Record<SyncStatKey, number>,
): string[] {
  const name = holobotName.trim().toUpperCase();

  return SYNC_ABILITY_REQUIREMENTS.filter((ability) => ability.holobot === name)
    .filter(
      (ability) =>
        syncStats[ability.primaryStat] >= ability.primaryRequired &&
        (!ability.secondaryStat || syncStats[ability.secondaryStat] >= (ability.secondaryRequired || 0)),
    )
    .map((ability) => ability.id);
}

export type SyncUpgradeResult = {
  cost: number;
  updates: Record<string, unknown>;
};

export type SyncUpgradeRefusal = {
  reason: "insufficient-points" | "stat-maxed" | "total-cap" | "unknown-holobot";
};

/**
 * Mirror of syncProgression.upgradeSyncStat, emitting the exact fields the
 * client persists (holobots + syncPoints).
 */
export function buildSyncStatUpgrade(
  userData: Record<string, unknown>,
  holobotName: string,
  stat: SyncStatKey,
): SyncUpgradeResult | SyncUpgradeRefusal {
  const targetName = holobotName.trim().toUpperCase();
  const currentHolobots: unknown[] = Array.isArray(userData.holobots) ? userData.holobots : [];
  const targetIndex = currentHolobots.findIndex(
    (rawHolobot) => upperName((rawHolobot as { name?: unknown })?.name).trim() === targetName,
  );

  if (targetIndex < 0) {
    return { reason: "unknown-holobot" };
  }

  const target = currentHolobots[targetIndex] as Record<string, unknown>;
  const stats = normalizeSyncStats(target.syncStats);
  const totalInvestment = stats.bond + stats.focus + stats.guard + stats.power + stats.tempo;
  const cost = getSyncStatUpgradeCost(stats[stat]);
  const availableSyncPoints = Math.max(0, Math.floor(Number(userData.syncPoints || 0)));

  if (stats[stat] >= MAX_SYNC_STAT) {
    return { reason: "stat-maxed" };
  }
  if (totalInvestment >= MAX_TOTAL_SYNC_INVESTMENT) {
    return { reason: "total-cap" };
  }
  if (availableSyncPoints < cost) {
    return { reason: "insufficient-points" };
  }

  const nextStats = { ...stats, [stat]: stats[stat] + 1 };
  const nextSyncLevel = nextStats.bond + nextStats.focus + nextStats.guard + nextStats.power + nextStats.tempo;

  const nextHolobots = currentHolobots.map((rawHolobot, index) => {
    if (index !== targetIndex) {
      return rawHolobot;
    }

    return {
      ...(rawHolobot as Record<string, unknown>),
      lifetimeSPInvested: Math.max(0, Number((rawHolobot as { lifetimeSPInvested?: unknown }).lifetimeSPInvested || 0)) + cost,
      syncAbilityUnlocks: getUnlockedSyncAbilityIds(targetName, nextStats),
      syncLevel: nextSyncLevel,
      syncStats: nextStats,
    };
  });

  return {
    cost,
    updates: {
      holobots: nextHolobots,
      syncPoints: Math.max(0, Number(userData.syncPoints || 0) - cost),
    },
  };
}

export function isSyncUpgradeRefusal(
  result: SyncUpgradeResult | SyncUpgradeRefusal,
): result is SyncUpgradeRefusal {
  return (result as SyncUpgradeRefusal).reason !== undefined;
}

// ---------------------------------------------------------------------------
// boostHolobotAttribute (DECISIONS #53-2)
// ---------------------------------------------------------------------------

/** users/{uid} field: the last MAX_ATTRIBUTE_BOOST_REQUEST_IDS applied request ids (idempotency ledger). */
export const ATTRIBUTE_BOOST_REQUEST_IDS_FIELD = "attributeBoostRequestIds";
export const MAX_ATTRIBUTE_BOOST_REQUEST_IDS = 20;
export const ATTRIBUTE_BOOST_REQUEST_ID = /^[a-zA-Z0-9_-]{1,128}$/;
/** Accepted on the wire. With the rules-5 flag off "special" is accepted only to be refused with a typed reason
 * (attribute_not_boostable; SPECIAL comes from SYNC); with it on (DECISIONS #72.78) every wire attribute is boostable. */
export const ATTRIBUTE_BOOST_WIRE_ATTRIBUTES = ["attack", "defense", "speed", "health", "special"] as const;
export const MAX_HOLOBOT_NAME_LENGTH = 64;

export type AttributeBoostRequest = {
  attribute: (typeof ATTRIBUTE_BOOST_WIRE_ATTRIBUTES)[number];
  holobotName: string;
  requestId: string;
};

export type AttributeBoostReason = AttributeBoostRefusal | "already_processed";

export type AttributeBoostReply = {
  applied: boolean;
  holobot: ServerHolobot;
  reason?: AttributeBoostReason;
};

/** Null on any malformed request (→ invalid-argument). */
export function validateAttributeBoostRequest(raw: unknown): AttributeBoostRequest | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const data = raw as Record<string, unknown>;
  const holobotName = typeof data.holobotName === "string" ? data.holobotName.trim() : "";
  if (!holobotName || holobotName.length > MAX_HOLOBOT_NAME_LENGTH) return null;
  if (typeof data.attribute !== "string" || !(ATTRIBUTE_BOOST_WIRE_ATTRIBUTES as readonly string[]).includes(data.attribute)) {
    return null;
  }
  if (typeof data.requestId !== "string" || !ATTRIBUTE_BOOST_REQUEST_ID.test(data.requestId)) return null;
  return {
    attribute: data.attribute as AttributeBoostRequest["attribute"],
    holobotName,
    requestId: data.requestId,
  };
}

function readBoostLedger(userData: Record<string, unknown>): string[] {
  const raw = userData[ATTRIBUTE_BOOST_REQUEST_IDS_FIELD];
  return Array.isArray(raw) ? raw.filter((entry): entry is string => typeof entry === "string") : [];
}

/**
 * Raw-document boost. "not_owned" when no holobot of that name is on the
 * account. A request id already in the ledger replays as applied:false /
 * already_processed with the CURRENT holobot and writes nothing; typed
 * refusals (SPECIAL, no points) write nothing either. Only an applied boost
 * returns updates: the holobots array (the boosted entry spread from the
 * stored one) and the ledger with this request id appended (last 20 kept).
 */
export function buildAttributeBoostRaw(
  userData: Record<string, unknown>,
  request: AttributeBoostRequest,
): { reply: AttributeBoostReply; updates: Record<string, unknown> | null } | "not_owned" {
  const holobots: unknown[] = Array.isArray(userData.holobots) ? userData.holobots : [];
  const target = request.holobotName.trim().toUpperCase();
  const index = holobots.findIndex((holobot) => {
    const name = holobot && typeof holobot === "object" ? (holobot as { name?: unknown }).name : undefined;
    return typeof name === "string" && name.trim().toUpperCase() === target;
  });
  if (index < 0) return "not_owned";

  const ledger = readBoostLedger(userData);
  if (ledger.includes(request.requestId)) {
    return {
      reply: { applied: false, holobot: normalizeUserHolobot(holobots[index]), reason: "already_processed" },
      updates: null,
    };
  }

  const result = applyAttributeBoost(holobots[index], request.attribute);
  if (!result.applied) {
    return { reply: { applied: false, holobot: result.holobot, reason: result.reason }, updates: null };
  }

  return {
    reply: { applied: true, holobot: result.holobot },
    updates: {
      [ATTRIBUTE_BOOST_REQUEST_IDS_FIELD]: [...ledger, request.requestId].slice(-MAX_ATTRIBUTE_BOOST_REQUEST_IDS),
      holobots: holobots.map((holobot, i) => (i === index ? result.holobot : holobot)),
    },
  };
}
