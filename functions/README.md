# Holobots Cloud Functions

## ⚠️ Deploy scope — read before deploying

This Firebase project (`holobots-24046`) hosts functions deployed from **two
repositories**:

- this repo (`syncWatchWorkoutRewards`, `syncFitnessActivity`,
  `clearWorkoutCooldown`, `openGachaPack`, `purchaseMarketplaceItem`,
  `purchaseMarketplaceBooster`, `useEnergyRefill`, `chargeArenaEntry`,
  `settleArenaBattle`, `claimQuestRun`, `claimTrainingSession`,
  `upgradeSyncStat`, `mintHolobot`, `upgradeHolobotRank`,
  `deleteUserAccountV2`, `revenuecatWebhook`)
- the `holobots-fun` web repo (`matchmaker`, `cleanupAbandonedRooms` — web PvP triggers; `createWebviewBridgeToken` moved INTO this repo 2026-07-12 after its source was lost and an old unscoped deploy removed it from prod)

A bare `firebase deploy --only functions` from this repo will offer to
**delete every function not defined here**, including the web app's WebView
auth bridge. Always deploy with an explicit function list:

```bash
firebase deploy --project holobots-24046 --only functions:applyReferralCode,functions:assignWildcardBlueprints,functions:chargeArenaEntry,functions:createGenesisProfile,functions:createWebviewBridgeToken,functions:claimDailyMission,functions:claimGenesisSquad,functions:claimQuestRun,functions:claimTrainingSession,functions:clearWorkoutCooldown,functions:deleteUserAccountV2,functions:mintHolobot,functions:mirrorLeaderboardEntry,functions:openGachaPack,functions:purchaseMarketplaceBooster,functions:purchaseMarketplaceItem,functions:redeemLegendaryBlueprint,functions:revenuecatWebhook,functions:purchaseMarketplacePart,functions:saveHolobotCombatKit,functions:settleArenaBattle,functions:syncFitnessActivity,functions:syncWatchWorkoutRewards,functions:upgradeHolobotRank,functions:upgradeHolobotMove,functions:upgradeSyncStat,functions:useEnergyRefill,functions:useExpBooster,functions:useRankSkip,functions:wildEncounterHost,functions:travelSquadHost,functions:desktopAccountSnapshot,functions:rivalBattleHost,functions:introQuestHost,functions:vendorCatalogHost,functions:purchaseBuddyUnit,functions:wardrobeHost,functions:boostHolobotAttribute,functions:holoZoneHost
```

That is all 39 functions exported from `src/index.ts` (2026-10-17: `holoZoneHost` serves `zone-run-4` — expedition
utility results `run.utilityUsed` / `utilityResult`, refusals `utility_spent` / `utility_cooling`, layout `glimpse` /
`dangerLabel` — additive over `zone-run-3` (whose replies are unchanged); schema `Schemas/zone-run-4.json`, redeploy
`holoZoneHost` only (`vendorCatalogHost` imports the module but its behaviour is unchanged); 2026-10-10: `holoZoneHost` also serves `rival-health-1` on the zone
— the one `users/{uid}.holobotVitals` ledger the rival host and the repair item write — see `docs/HOLOCITY_PROGRESSION.md`
section 9, redeploy `holoZoneHost` only; 2026-10-10: `holoZoneHost` serves `holozone-run-2` — the zone
population by zone and tier — see `docs/HOLOCITY_PROGRESSION.md` section 5a, redeploy `holoZoneHost` only; 2026-10-06: `holoZoneHost` added for
DECISIONS #53 amendment 1 and `boostHolobotAttribute` for DECISIONS #53, see
`docs/HOLOCITY_PROGRESSION.md` — its section 7 has the short deploy list for that change; 2026-10-03: `wardrobeHost` added
for DECISIONS #48, see `Documentation/QA/2026-10-03-pilot-wardrobe/CONTRACT.md`; `introQuestHost`,
`vendorCatalogHost` and `purchaseBuddyUnit` added for DECISIONS #46/#47; see
`Documentation/QA/2026-10-03-intro-quests-vendors/CONTRACT.md`. 2026-09-30: `rivalBattleHost`
added for DECISIONS #43; see `Documentation/QA/2026-09-30-buddy-units/CONTRACT.md`).

Scheduled function (C4.2, 2026-12-09): `arenaCupLeaseSweep` closes expired cup leases with the player's own
close calls, every 15 minutes in `us-central1` (`src/arena/cupLeaseSweep.ts`, `src/arena/cupLeaseSweepHost.ts`).
It is the project's first scheduled function, so deploy it on its own:

```bash
firebase deploy --project holobots-24046 --only functions:arenaCupLeaseSweep
```

- The first deploy turns on the Cloud Scheduler API for the project if it is off, and creates the scheduler job.
- Each run logs one line of counts (`"event":"arena_cup_lease_sweep"`, no ids).
- Its first deploy (2026-12-14) was **report-only** (`CUP_LEASE_SWEEP_WRITES = false`): it logged the counts and
  closed nothing. Its one scheduled run before the switch logged scanned 0 with no errors; closes are now on
  (`CUP_LEASE_SWEEP_WRITES = true`, C4.2).
  The switch is that one constant plus its one pin in `scripts/test-cup-lease-sweep.mjs`; setting it back to
  `false` (and redeploying) makes the sweep report-only again.
- Its only own doc is `arenaCupLeaseSweep/state` (where a capped run stopped; server-only in `firestore.rules`).
- Remove it with `firebase functions:delete arenaCupLeaseSweep --region us-central1 --project holobots-24046`
  (this also deletes its scheduler job). The `arenaCupLeaseSweep/state` doc stays if a run ever wrote it;
  delete it by hand if wanted.

`revenuecatWebhook` requires the `REVENUECAT_WEBHOOK_AUTH` secret to exist
before its first deploy (`firebase functions:secrets:set
REVENUECAT_WEBHOOK_AUTH` — the same value goes into the RevenueCat webhook's
Authorization header field; see `mobile/docs/revenuecat-setup.md`).

Deliberately still client-side (documented, not forgotten): quest/training
STARTS (energy spend, board refresh, session records — the endsAt/startedAt
anchors are client-written, so true timer validation requires migrating the
starts themselves; the claims that pay out are server-side, so forged starts
only skip wait timers). The arena battle simulation also remains client-side
(C4): settlement derives payouts from the tier table with clamped
performance bonuses, so a dishonest client can claim a win but cannot
invent reward amounts.

## Rival battle cleanup (Firestore TTL) — one-time, Pak runs it

`rivalBattleHost` writes one document per issued battle at
`rivalBattles/{uid}/battles/{battleId}` (collection group **`battles`**). Each
carries `expireAt`, a Firestore Timestamp = `expiresAtMs` (issue + 2 h) +
`RIVAL_BATTLE_TTL_GRACE_MS` (7 days), both in `src/lib/rivalLadder.ts`. The
field does nothing until the TTL policy is enabled once per project:

```bash
gcloud firestore fields ttls update expireAt \
  --collection-group=battles \
  --database='(default)' \
  --enable-ttl \
  --project=holobots-24046
```

Check it with `gcloud firestore fields ttls list --project=holobots-24046`
(state goes `CREATING` → `ACTIVE`; it can take a while on first enable).

Recommended alongside it (same one-time step, optional): exempt the two
fields nothing queries from single-field indexing. `expireAt` is a
near-sequential timestamp (Google's TTL guidance: exempt it to avoid index
hot-spotting), and `lineup` is a nested map/array that otherwise produces a
dozen-plus index entries per battle:

```bash
gcloud firestore indexes fields update expireAt --collection-group=battles --database='(default)' --disable-indexes --project=holobots-24046
gcloud firestore indexes fields update lineup   --collection-group=battles --database='(default)' --disable-indexes --project=holobots-24046
```

Notes:

- The policy applies to **every** collection group named `battles`. Today
  only `rivalBattles/{uid}/battles` uses that name; don't reuse it for data
  that must not expire.
- Settlement is still gated by `expiresAtMs` (2 h), not by `expireAt`. A
  settled battle replays its ruling (`alreadyProcessed: true`) for the whole
  grace window. Deletion is not instant (typically within 24 h after
  `expireAt`); once the record is gone a late duplicate settle returns
  `unknown_battle` and writes nothing, so no ruling is ever re-granted.
- Battles issued before this change have no `expireAt` and are never
  deleted by TTL. `rivalBattleHost` **was** deployed to production on
  2026-09-30 (before this field existed), so production already holds
  some. They are small (about 1–2 KB each) and harmless. They expired for
  settlement 2 h after issue, and they are not in the open-battle ledger,
  so they never count toward the 3-open cap. To reclaim them, a one-time
  admin backfill would set `expireAt = expiresAtMs + 7 days` on each
  `battles` doc that lacks it; nothing in this repo runs one.
- Cost: TTL deletes are billed as ordinary document deletes (one per issued
  battle) and need no reads; no query, index or client read is added
  (settle/issue are point reads). The new field adds no write operations.
  Without the index exemptions above each battle write also maintains index
  entries for every field, which costs index storage, not extra billed ops.
- The parent doc `rivalBattles/{uid}` (the open-battle ledger, at most 3
  entries) is not in the `battles` group and is never TTL-deleted. It is a
  single small doc per pilot, removed by `deleteUserAccountV2`.
- `firestore.indexes.json` is not changed. If you later deploy it with
  `firebase deploy --only firestore:indexes --force`, the CLI may remove
  field overrides that the file does not list, so re-check the TTL policy
  (or add the overrides to the file first).

## Zell story rival flag (`HOLOCITY_ZELL_STORY`) — off by default

`rivalBattleHost` issues the opt-in Zell story rival (DECISIONS #54-1, `src/lib/zellStory.ts`) only while
the function's environment has `HOLOCITY_ZELL_STORY=1` — exactly `1`; unset, empty, `0`, `true` are all off.
The callable reads it on every request. While it is off, the Zell issue
(`{schemaVersion: "rival-battle-3", storySchema: "zell-story-1", operation: "issue", rivalId: "zell"}`) is
refused `unavailable` and nothing is written; status / settle that carry `storySchema` still answer with
`story.enabled: false`, and a Zell battle issued while it was on still settles. Requests without
`storySchema` / `rivalId` never depend on it.

- Tests / Firestore emulator (no functions emulator): pass `{ zellEnabled: true }` as the sixth argument of
  `transactRivalBattle`, or set `process.env.HOLOCITY_ZELL_STORY = '1'` in the test process before
  `rivalBattleHost.run(...)` (both in `scripts/test-zell-story-emulator.mjs`). With the functions emulator,
  put `HOLOCITY_ZELL_STORY=1` in `functions/.env.local` (read by the emulator only).
- Deployed: put `HOLOCITY_ZELL_STORY=1` in `functions/.env.holobots-24046` (or `functions/.env`) and redeploy
  `rivalBattleHost` alone (`--only functions:rivalBattleHost`). The Firebase CLI applies these dotenv files at
  deploy time; `.env*` files are git-ignored, so the file lives on the deploying machine and every later
  `rivalBattleHost` deploy must carry it or the flag reverts to off. To switch off: remove the line, redeploy.
  Turning it on is Pak's call, after the Unity story reader lands; nothing in this repo enables it.

## Live duel rules `duel-rules-10` (`HOLOCITY_RULES_10`) — off by default

A live fight is issued with `duel-rules-10` only when the client asks for it (`fightRules: "duel-rules-10"`) and the function's
environment has `HOLOCITY_RULES_10=1` — exactly `1`. Off, that ask gets exactly the `duel-rules-9` issue; older asks never see the
switch. The other live-duel flags are needed as for `duel-rules-9`. A fight that was issued with it settles with it, whatever the
switch says later. Read by `rivalBattleHost`, the daily PvP host, `arenaMatchHost`, `holoZoneHost` (Guild Court) and
`wildDuelHost`; an expedition answers the ask with `duel-rules-9`, because its pending fight has no end time. The rules are `src/sim/fight` (`rules.ts` `KO_DEFAULTS`, `core.ts`, `koBrain.ts`), the rows and rates by rank
`src/lib/rules10Issue.ts`; a core is checked against `scripts/fixtures/duel-rules-10/`.

Such a fight is left without a loss only until FIGHT! appears. The client says so once on the fight's own host:
`{ operation: "fight_started", battleId | matchId | runId }` (Arena: after `start`); a repeat changes nothing. Older rules versions take no mark and keep their 60 seconds.

Before the switch goes on, `introQuestHost` must run this code too: an older one does not recognise an Arena win under these rules.
Before going back to code that does not know these rules, turn the switch off and let the open fights run out.

## Legacy quest / training timers (`HOLOCITY_LEGACY_QUEST_TIMERS`) — off by default

`claimQuestRun` / `claimTrainingSession` (critic review 2026-10-17 S3) pay only from the server-only
`users/{uid}.progressionTimers` record that `startQuestRun` / `startTrainingSession` write (host clock, host-computed
holobotPower, host-rolled training boost; `src/lib/progressionTimers.ts`). A run a client wrote straight into
`rewardSystem` (the pre-hardening start path) is claimable ONLY when no server record exists AND the function's
environment has `HOLOCITY_LEGACY_QUEST_TIMERS=1` — exactly `1`; anything else is off and the claim refuses
`failed-precondition` / `details.rejectionCode: "not_started_on_host"`, nothing written. The callables read it on
every request.

- Deploy day: set `HOLOCITY_LEGACY_QUEST_TIMERS=1` in `functions/.env.holobots-24046` (or `functions/.env`) for the
  deploy of `claimQuestRun` + `claimTrainingSession`, so quests / training already in flight on old clients can still
  be claimed (longest quest 4 h, training 1 h). Once the clients call `startQuestRun` / `startTrainingSession`,
  remove the line and redeploy those two functions (`.env*` files are git-ignored; every later deploy must carry or
  omit it deliberately). With the flag on, a client-written record is trusted exactly as before this change.
- **The flag STAYS ON** (2026-10-18) until the original app ships the start callables (`startQuestRun` /
  `startTrainingSession`) and store adoption retires the client-timer builds. Under it every claim pays exactly once:
  the server-only claim ledger `progressionTimers.claimed` is read before any payout, and a replay returns the stored
  receipt (`alreadyProcessed: true`) (training-reward-replay-proof-1, `scripts/test-progression-replay-emulator.mjs`).
- Tests: pass `{ legacyTimers: true }` to `transactClaimQuestRun` / `transactClaimTrainingSession`, or set
  `process.env.HOLOCITY_LEGACY_QUEST_TIMERS = '1'` before `claimQuestRun.run(...)`
  (`scripts/test-progression-timers-emulator.mjs`).

## Layout

Functions are TypeScript, compiled to `lib/` (`npm run build`, which also
runs the shared-file parity check). `src/index.ts` is re-exports only:

- `src/account/` — auth / account lifecycle (`deleteUserAccountV2`)
- `src/fitness/` — watch workout reward syncing (`syncWatchWorkoutRewards`)
- `src/lib/` — server-side domain logic (progression, scoring)
- `src/shared/` (and `src/lib/battleSettlement.ts`) — files kept **byte-identical** with the
  mobile app, enforced by `scripts/check-shared-parity.mjs` on every build

## Shared progression math

`src/lib/progression.ts` is the server mirror of the mobile app's canonical
progression module (`mobile/src/lib/progression.ts` plus the sync-rank
thresholds in `mobile/src/lib/syncProgression.ts`). The two sides must stay
behaviorally identical — `mobile/src/lib/__tests__/progressionParity.test.ts`
imports this file directly and fails CI if they drift. If you change a
formula, change it in both places and run `npm test` in `mobile/`.

## Shared Firestore fields

`users/{uid}` documents are read and written by the mobile app, the watch
sync function, and the `holobots-fun` web app. Treat field shapes as a
cross-repo contract (see `docs/firebase-sync-contract.md`). Notably:

- `lastEnergyRefresh` is a Firestore **Timestamp** (the web app reads it via
  `.toDate()`); never write it as a string.
- `holobots[]` entries carry optional extra keys (`career`, sync stats).
  Any code that rewrites a holobot must spread the existing object rather
  than reconstructing it field-by-field.
