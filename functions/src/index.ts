/**
 * Cloud Functions entry point. Keep this file to re-exports only — each
 * function lives in its own module, grouped by domain:
 *
 *   account/  — auth / account lifecycle
 *   fitness/  — watch + HealthKit workout reward syncing
 *   lib/      — shared server-side domain logic (progression, scoring)
 *   shared/   — modules kept byte-identical with the mobile app (see check:shared)
 */
export { applyReferralCode } from "./growth/applyReferralCode";
export { assignWildcardBlueprints } from "./growth/assignWildcardBlueprints";
export { chargeArenaEntry } from "./arena/chargeArenaEntry";
export { createGenesisProfile } from "./account/createGenesisProfile";
export { createWebviewBridgeToken } from "./account/createWebviewBridgeToken";
export { boostHolobotAttribute } from "./progression/boostHolobotAttribute";
export { claimDailyMission } from "./economy/claimDailyMission";
export { claimGenesisSquad } from "./growth/claimGenesisSquad";
export { claimQuestRun } from "./progression/claimQuestRun";
export { claimTrainingSession } from "./progression/claimTrainingSession";
export { startQuestRun } from "./progression/startQuestRun";
export { startTrainingSession } from "./progression/startTrainingSession";
export { clearWorkoutCooldown } from "./fitness/clearWorkoutCooldown";
export { deleteUserAccountV2 } from "./account/deleteUserAccount";
export { mintHolobot } from "./progression/mintHolobot";
export { mirrorLeaderboardEntry } from "./leaderboard/mirrorLeaderboardEntry";
export { openGachaPack } from "./economy/openGachaPack";
export { purchaseMarketplaceBooster } from "./economy/purchaseMarketplaceBooster";
export { purchaseMarketplaceItem } from "./economy/purchaseMarketplaceItem";
export { redeemLegendaryBlueprint } from "./progression/redeemLegendaryBlueprint";
export { revenuecatWebhook } from "./monetization/revenuecatWebhook";
export { purchaseMarketplacePart } from "./economy/purchaseMarketplacePart";
export { saveHolobotCombatKit } from "./progression/saveHolobotCombatKit";
export { settleArenaBattle } from "./arena/settleArenaBattle";
export { syncFitnessActivity } from "./fitness/syncFitnessActivity";
export { syncWatchWorkoutRewards } from "./fitness/syncWatchWorkoutRewards";
export { upgradeHolobotRank } from "./progression/upgradeHolobotRank";
export { upgradeHolobotMove } from "./progression/upgradeHolobotMove";
// Signature Specials (Pak 2026-11-14 / 2026-11-17): Move Lab SPECIAL slot purchase (750 SP) and the SPECIAL I toggle.
export { unlockSyncMove, equipSyncMove } from "./progression/syncMoveCallables";
export { upgradeSyncStat } from "./progression/upgradeSyncStat";
export { useEnergyRefill } from "./economy/useEnergyRefill";
export { refreshEnergy } from "./energy/refreshEnergy";
export { useExpBooster } from "./economy/useExpBooster";
export { useRankSkip } from "./progression/useRankSkip";

export { wildEncounterHost } from "./acquisition/wildEncounterHost";

export { travelSquadHost } from "./acquisition/travelSquadHost";

export { desktopAccountSnapshot } from "./desktop/desktopAccountSnapshot";

export { rivalBattleHost } from "./rival/rivalBattleHost";
export { holoZoneHost } from "./holozone/holoZoneHost";
export { introQuestHost } from "./quests/introQuestHost";
export { vendorCatalogHost, purchaseBuddyUnit } from "./vendors/vendorCatalogHost";
export { wardrobeHost } from "./vendors/wardrobeHost";

export {desktopItemsHost} from "./vendors/desktopItemsHost";

export { presenceHost } from "./presence/presenceHost";

export { arenaMatchHost } from "./arena/arenaMatchHost";
export { townGrantIssue, townGrantRevoke } from "./town/townGrantHost";
export {duelHealingHost} from "./duels/duelHealingHost";

export {workshopHealHost} from "./workshop/workshopHealHost";
export {workshopCraftHost} from "./workshop/workshopCraftHost";


export { arenaGatheringHost } from "./story/arenaGatheringHost";
export { tournamentResultHost } from "./story/tournamentResultHost";

export { tournamentBracketHost } from "./story/tournamentBracketHost";

// pvp-room-fighters-1: host-minted PvP room fighter snapshots (presentation only).
export { pvpRoomFighterHost } from "./pvp/pvpRoomFighterHost";
// pvp-daily-1 (ship-readiness item 7): async PvP, the day's three opponents served as AI rivals (rivalLadder family).
export { pvpDaily } from "./pvp/pvpDailyHost";

// holobots-write-lockdown-1: the last client profile writes (holobots, equippedParts, starter deck) as callables.
export { equipSyncAbility } from "./progression/equipSyncAbility";
export { equipHolobotPart } from "./progression/equipHolobotPart";
export { claimStarterDeck } from "./account/claimStarterDeck";
// LITE CITY (Pak approved, 2026-11-07): provisions the Research Garden KURAI encounter.
export { cityEncounterHost } from "./city/cityEncounterHost";
// buddy-capture-1 (owner 2026-11-11): Buddy capture by live duel at the wild spots (HOLOCITY_WILD_DUEL, default off).
export { wildDuelHost } from "./city/wildDuelHost";
// HoloCity Mission Board (Pak, 2026-11-07): the board postings Unity and Lite share (mission-board-1).
export { missionBoardHost } from "./missionBoard/missionBoardHost";
// desktop-telemetry-1 (ruling 4, 2026-12-02): the analytics + crash-report callable shipped desktop and phone Unity builds already call.
export { desktopTelemetry } from "./desktop/desktopTelemetry";
// C4.2 (Pak 2026-12-08 "Yes, add the sweep"): scheduled close of expired cup leases with the player's own close calls.
export { arenaCupLeaseSweep } from "./arena/cupLeaseSweepHost";
