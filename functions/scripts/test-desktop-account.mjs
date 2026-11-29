// DECISIONS #53 amendment 1 + 2 domain tests: desktopAccountSnapshot — desktop-account-3 normalised holobots with
// battleStats (combat scale) + displayStats (mobile display scale); v1 / v2 exactly the deployed shapes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { pinFlags, withFlags } from './lib/flag-env.mjs';
// The pre-existing tests pin the flag-OFF shapes (no syncReadiness, pre-#72.78 stats); production (#72.86) has both ON,
// pinned in the ON tests at the end of this file.
pinFlags({ HOLOCITY_READINESS_ACCRUE: undefined, HOLOCITY_FIGHT_ATTRS: undefined });
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const S = require('../lib/desktop/desktopAccountReply.js');
const E = require('../lib/lib/progressionEconomy.js');
const P = require('../lib/lib/progression.js');
const { readTravelSquad } = require('../lib/acquisition/captureOwnership.js');
const { BLUEPRINT_TIERS } = require('../lib/lib/mintingEconomy.js');
const { readBuddyInventory, totalBuddyUnits } = require('../lib/lib/buddyUnits.js');
const SF = require('../lib/story/storyFlags.js');
const Z = require('../lib/lib/holoZoneRuns.js');
/** Run fn with the HoloZones open-for-all switch (story/storyFlags.ts STORY_HOLOZONES) set to `open`, restored after. */
const withHoloZones = (open, fn) => { const was = SF.STORY_HOLOZONES.openForAll; SF.STORY_HOLOZONES.openForAll = open; try { return fn(); } finally { SF.STORY_HOLOZONES.openForAll = was; } };

/** Verbatim copy of the deployed reply literal (desktopAccountSnapshot.ts at origin/main 490ba4b). */
const deployed = (profile, uid, version, inv) => ({
  schemaVersion: version,
  uid,
  holobots: Array.isArray(profile.holobots) ? profile.holobots : [],
  blueprints: profile.blueprints ?? {},
  travelSquad: readTravelSquad(profile),
  blueprintTiers: BLUEPRINT_TIERS,
  buddyUnits: version === 'desktop-account-2' ? inv.units : totalBuddyUnits(inv.units),
});

const ace = () => ({ name: 'ACE', level: 4, experience: 1700, nextLevelExp: 2500, rank: 'Starter', attributePoints: 1, boostedAttributes: { attack: 3, health: 20 }, syncStats: { power: 10, guard: 20, tempo: 5, focus: 30, bond: 0 }, career: { workouts: 2 } });
const profiles = () => [
  {},
  { holobots: [] },
  { holobots: [ace()], blueprints: { ace: 3 }, buddyUnits: { light: 1, medium: 2, heavy: 0 } },
  { holobots: [ace(), { name: 'KUMA', level: 1 }, { name: 'WOLF' }], travelSquad: { schemaVersion: 'travel-squad-1', revision: 2, holobotIds: ['ace', 'kuma'] }, buddyUnits: 4 },
  { holobots: [{ name: 'HARE', level: 7, attributePoints: 0, boostedAttributes: { speed: 4 } }, null, 7, { level: 2 }], blueprints: null },
];

test('version negotiation: missing / v1 → v1, v2, v3; anything else refused', () => {
  assert.equal(S.desktopAccountVersionOf(undefined), 'desktop-account-1'); assert.equal(S.desktopAccountVersionOf({}), 'desktop-account-1');
  assert.equal(S.desktopAccountVersionOf({ schemaVersion: 'desktop-account-1' }), 'desktop-account-1');
  assert.equal(S.desktopAccountVersionOf({ schemaVersion: 'desktop-account-2' }), 'desktop-account-2');
  assert.equal(S.desktopAccountVersionOf({ schemaVersion: 'desktop-account-3' }), 'desktop-account-3');
  for (const bad of ['desktop-account-4', 3, null, '']) assert.equal(S.desktopAccountVersionOf({ schemaVersion: bad }), null, String(bad));
});

test('v1 / v2 retain deployed fields byte for byte after additive storyFlags, pilotRank, tournamentUnlocks, dailyMissionLedger and onboarding fields are removed', () => {
  let n = 0;
  // Both settings of the HoloZones switch: only the reported holoZonesArcBuilt differs; the deployed fields never do.
  for (const open of [false, true]) withHoloZones(open, () => {
  for (const profile of profiles()) {
    const inv = readBuddyInventory(profile);
    for (const version of ['desktop-account-1', 'desktop-account-2']) {
      const a = S.buildDesktopAccountReply(structuredClone(profile), 'uid-1', version, inv.units);
      assert.deepEqual(a.storyFlags, {arenaGatheringSeen:false,tournamentsWon:0,arenaArcBuilt:false,holoZonesArcBuilt:open});
      delete a.storyFlags;
      assert.equal(a.pilotRank, 0);
      delete a.pilotRank;
      assert.ok(Array.isArray(a.tournamentUnlocks));
      delete a.tournamentUnlocks;
      assert.equal(a.dailyMissionLedger.schemaVersion, 'daily-mission-ledger-1');
      delete a.dailyMissionLedger;
      // onboarding-host-1: a profile with no stored field reads as returning (skipped, retired).
      assert.deepEqual(a.onboarding, { schemaVersion: 'onboarding-1', step: 7, stepId: 'done', skipped: true, stepAt: null });
      delete a.onboarding;
      for (const key of ["username", "pilotPortraitId", "pilotColourwayId", "syncPoints", "zones"]) delete a[key];
      const b = deployed(structuredClone(profile), 'uid-1', version, inv);
      assert.equal(JSON.stringify(a), JSON.stringify(b), `${version} ${JSON.stringify(profile)}`);
      n++;
    }
  }
  });
  assert.equal(n, 20);
  // Known-bad control: the comparison sees a key-order-only difference.
  const p = profiles()[2], inv = readBuddyInventory(p);
  const reordered = Object.fromEntries(Object.entries(S.buildDesktopAccountReply(p, 'u', 'desktop-account-2', inv.units)).reverse());
  assert.notEqual(JSON.stringify(reordered), JSON.stringify(deployed(p, 'u', 'desktop-account-2', inv)));
});

test('v3: every holobot normalised (mobile defaults) with battleStats = getPlayerBattleStats and displayStats = getHolobotDisplayStats', () => {
  const profile = profiles()[3];
  const inv = readBuddyInventory(profile);
  const r = S.buildDesktopAccountReply(structuredClone(profile), 'uid-1', 'desktop-account-3', inv.units);
  assert.deepEqual(Object.keys(r), ['schemaVersion', 'battlefieldMovement', 'uid', 'username', 'pilotPortraitId', 'pilotColourwayId', 'syncPoints', 'zones', 'storyFlags', 'pilotRank', 'tournamentUnlocks', 'dailyMissionLedger', 'onboarding', 'holobots', 'blueprints', 'travelSquad', 'blueprintTiers', 'buddyUnits']);
  assert.equal(r.schemaVersion, 'desktop-account-3'); assert.deepEqual(r.buddyUnits, { light: 4, medium: 0, heavy: 0 }, 'tier map like v2');
  assert.deepEqual(r.travelSquad, profile.travelSquad);
  const [a, k, w] = r.holobots;
  // ACE L4 (+3 atk / +20 HP, sync power 10 / guard 20 / tempo 5 / focus 30): the rival-battle-3 combatant numbers.
  assert.deepEqual(a.battleStats, { attack: 96, defense: 71, maxHP: 192, speed: 80, intelligence: 60 });
  assert.deepEqual(a.displayStats, { attack: 12, defense: 6, hp: 192, special: 5, speed: 8 });
  assert.deepEqual(a.career, { workouts: 2 }, 'extra keys kept'); assert.deepEqual(a.syncStats, ace().syncStats);
  assert.deepEqual(Object.keys(a).slice(-3), ['battleStats', 'battlefieldMovement', 'displayStats']);
  // KUMA with only name + level: the mobile defaults.
  assert.deepEqual({ level: k.level, experience: k.experience, nextLevelExp: k.nextLevelExp, attributePoints: k.attributePoints, rank: k.rank, boostedAttributes: k.boostedAttributes }, { level: 1, experience: 0, nextLevelExp: 200, attributePoints: 1, rank: 'Rookie', boostedAttributes: {} }); // early-progression-1: LV2 at 200
  assert.deepEqual(k.battleStats, { attack: 70, defense: 50, maxHP: 200, speed: 30, intelligence: 40 });
  assert.deepEqual(k.displayStats, { attack: 7, defense: 5, hp: 200, special: 4, speed: 3 });
  assert.equal(w.level, 1); assert.equal(w.nextLevelExp, 200);
  for (const h of r.holobots) {
    const s = E.getPlayerBattleStats(h);
    assert.deepEqual(h.battleStats, { attack: s.attack, defense: s.defense, maxHP: s.maxHP, speed: s.speed, intelligence: s.intelligence });
    assert.deepEqual(h.displayStats, P.getHolobotDisplayStats(h.name, h.level, h.boostedAttributes));
  }
  // The stored profile is not mutated.
  assert.deepEqual(profile.holobots[1], { name: 'KUMA', level: 1 });
});

test('v3 drops entries that are not named records; v1 / v2 keep them verbatim', () => {
  const profile = profiles()[4];
  const inv = readBuddyInventory(profile);
  const v3 = S.buildDesktopAccountReply(structuredClone(profile), 'u', 'desktop-account-3', inv.units);
  assert.deepEqual(v3.holobots.map(h => h.name), ['HARE']); assert.deepEqual(v3.blueprints, {});
  assert.equal(v3.holobots[0].attributePoints, 0); assert.deepEqual(v3.holobots[0].displayStats, P.getHolobotDisplayStats('HARE', 7, { speed: 4 }));
  assert.deepEqual(S.buildDesktopAccountReply(structuredClone(profile), 'u', 'desktop-account-2', inv.units).holobots, profile.holobots);
});

 test('dashboard identity is stored-only, nullable, and never accepts client-like appearance/catalog fields', () => {
  for (const open of [false, true]) withHoloZones(open, () => {
  for (const version of ['desktop-account-1', 'desktop-account-2', 'desktop-account-3']) {
    const profile = {username:'Pilot Actual',syncPoints:0,pilotPortraitId:'forged',pilotColourwayId:'forged',zones:[{isOpen:true}],wardrobe:{preset:'Default_Boy'}};
    const before = structuredClone(profile);
    // phone-parity C1: a client listing every scene (zoneScenes); without it Tide Hollow / Sky Reach stay closed.
    const r = S.buildDesktopAccountReply(profile,'not-a-name',version,{light:0,medium:0,heavy:0},undefined,new Set(['HoloCity_Main','HoloZone_NeonForest','HoloZone_SkyReach','HoloZone_TideHollow']));
    assert.equal(r.username,'Pilot Actual'); assert.equal(r.syncPoints,0);
    assert.equal(r.pilotPortraitId,null); assert.equal(r.pilotColourwayId,null);
    assert.deepEqual(r.zones.map(z=>z.zoneId),['holocity','neonforest','tide_hollow','sky_reach']);
    if (!open) {
      // Switch closed, no storyFlags = defaults (holoZonesArcBuilt false): every zone is closed, not travelable (critic review 2026-10-17 #1).
      assert.deepEqual(r.zones.map(z=>z.sceneName),['HoloCity_Main',null,null,null]);
      assert.deepEqual(r.zones.map(z=>z.isOpen),[true,false,false,false]);
      assert.deepEqual(r.zones.map(z=>z.statusLabel),['OPEN','NOT YET AVAILABLE','NOT YET AVAILABLE','NOT YET AVAILABLE']);
    } else {
      // Switch open (Pak 2026-11-28): the same pilot sees all three HoloZones open with their scenes; the request's zones are still ignored.
      assert.deepEqual(r.zones.map(z=>z.sceneName),['HoloCity_Main','HoloZone_NeonForest','HoloZone_TideHollow','HoloZone_SkyReach']);
      assert.deepEqual(r.zones.map(z=>z.isOpen),[true,true,true,true]);
      assert.deepEqual(r.zones.map(z=>z.statusLabel),['OPEN','OPEN','OPEN','OPEN']);
    }
    assert.deepEqual(profile,before);
  }
  });
  for (const invalid of [undefined,null,-1,1.5,NaN,Infinity,Number.MAX_SAFE_INTEGER+1,'5']) {
    const r=S.buildDesktopAccountReply({username:42,syncPoints:invalid},'uid','desktop-account-3',{light:0,medium:0,heavy:0});
    assert.equal(r.username,null); assert.equal(r.syncPoints,null);
  }
});

const { desktopDashboardFields } = require('../lib/desktop/desktopDashboardFields.js');
const ZONE_SCENES = { neonforest: 'HoloZone_NeonForest', tide_hollow: 'HoloZone_TideHollow', sky_reach: 'HoloZone_SkyReach' };
const ZONE_NAMES = { neonforest: 'Neon Forest', tide_hollow: 'Tide Hollow', sky_reach: 'Sky Reach' };
const zoneRow = (zoneId, open) => ({ zoneId, displayName: ZONE_NAMES[zoneId], statusLabel: open ? 'OPEN' : 'NOT YET AVAILABLE', isOpen: open, cardImageId: zoneId, sceneName: open ? ZONE_SCENES[zoneId] : null });
const arcFlags = built => ({ arenaGatheringSeen: true, tournamentsWon: 3, arenaArcBuilt: true, holoZonesArcBuilt: built });
/** phone-parity C1: the request zoneScenes a current Unity build sends (DesktopDashboardFields.SceneNames, Tide Hollow registered). */
const CLIENT_SCENES = new Set(['HoloCity_Main', 'HoloZone_NeonForest', 'HoloZone_SkyReach', 'HoloZone_TideHollow']);

test('HoloZones arc gate, switch closed (the per-pilot gate behind STORY_HOLOZONES): each HoloZone is open (with its scene) only when storyFlags.holoZonesArcBuilt and its tier is configured; the fixtures are the builder output', () => withHoloZones(false, () => {
  // Every non-town row has a tier now (tide_hollow / sky_reach promoted 2026-11-28), so the stored flag opens all three.
  for (const id of Object.keys(ZONE_SCENES)) assert.ok(Object.hasOwn(Z.HOLOZONE_ZONE_TIERS, id), `${id} has a tier`);
  for (const version of ['desktop-account-1', 'desktop-account-2', 'desktop-account-3']) {
    for (const [storyFlags, open] of [[undefined, false], [arcFlags(false), false], [{ holoZonesArcBuilt: false }, false], [arcFlags(true), true], [{ holoZonesArcBuilt: true }, true]]) {
      const r = S.buildDesktopAccountReply({ storyFlags, zones: [{ zoneId: 'neonforest', isOpen: !open }] }, 'u', version, { light: 0, medium: 0, heavy: 0 }, undefined, CLIENT_SCENES);
      assert.deepEqual(r.zones.slice(1), Object.keys(ZONE_SCENES).map(id => zoneRow(id, open)), JSON.stringify(storyFlags));
      for (const z of r.zones.slice(1)) assert.equal(z.isOpen, open && Object.hasOwn(Z.HOLOZONE_ZONE_TIERS, z.zoneId), 'the flag never opens a zone without a configured tier');
      assert.equal(r.storyFlags.holoZonesArcBuilt, open, 'the reply reports the stored flag while the switch is closed');
    }
  }
  // Malformed flags fail closed in the projection (the callable itself refuses them as unavailable).
  for (const storyFlags of [null, [], 'yes', { holoZonesArcBuilt: 'true' }, { holoZonesArcBuilt: null }, { tournamentsWon: 3 }])
    assert.deepEqual(desktopDashboardFields({ storyFlags }, CLIENT_SCENES).zones.map(z => z.isOpen), [true, false, false, false], JSON.stringify(storyFlags));
  const dir = '../../Documentation/QA/2026-10-17-desktop-snapshot-identity-1/';
  for (const [file, open] of [['desktop-account-3.json', false], ['desktop-account-3_holozones-arc-built.json', true]]) {
    const fixture = require(dir + file);
    assert.equal(fixture.storyFlags.holoZonesArcBuilt, open);
    const pilotFields = { username: fixture.username, syncPoints: fixture.syncPoints, storyFlags: fixture.storyFlags };
    const fields = desktopDashboardFields(pilotFields, CLIENT_SCENES);
    // phone-parity C1: a client that sends no zoneScenes (every installed build) still gets the 2026-10-17 fixture exactly.
    const legacy = desktopDashboardFields(pilotFields);
    assert.deepEqual(Object.fromEntries(Object.keys(legacy).map(k => [k, fixture[k]])), legacy, `${file}: no zoneScenes`);
    if (!open) { assert.deepEqual(Object.fromEntries(Object.keys(fields).map(k => [k, fixture[k]])), fields, file); continue; }
    // The arc-built fixture (2026-10-17) predates the Tide Hollow / Sky Reach tiers: its rows 3-4 are the old closed rows.
    // Everything else is still the builder output; the two promoted rows now open with their scenes for a client listing them.
    const { zones, ...rest } = fields;
    assert.deepEqual(Object.fromEntries(Object.keys(rest).map(k => [k, fixture[k]])), rest, file);
    assert.deepEqual(zones.slice(0, 2), fixture.zones.slice(0, 2), file);
    assert.deepEqual(fixture.zones.slice(2), [zoneRow('tide_hollow', false), zoneRow('sky_reach', false)], `${file}: the pre-promotion rows`);
    assert.deepEqual(zones.slice(2), [zoneRow('tide_hollow', true), zoneRow('sky_reach', true)], `${file}: the builder now opens both`);
  }
}));

test('HoloZones open for every pilot (STORY_HOLOZONES, Pak 2026-11-28): on by default; the snapshot reports holoZonesArcBuilt true and opens all three zones for a locked pilot, never by rewriting the stored flag; malformed flags still fail closed; known-bad: switch closed', () => {
  assert.equal(SF.STORY_HOLOZONES.openForAll, true, 'the ruling is the default');
  const locked = [undefined, arcFlags(false), { holoZonesArcBuilt: false }, { arenaGatheringSeen: false, tournamentsWon: 0, arenaArcBuilt: false, holoZonesArcBuilt: false }];
  for (const version of ['desktop-account-1', 'desktop-account-2', 'desktop-account-3']) {
    for (const storyFlags of locked) {
      const profile = { storyFlags: structuredClone(storyFlags) }, before = structuredClone(profile);
      const r = S.buildDesktopAccountReply(profile, 'u', version, { light: 0, medium: 0, heavy: 0 }, undefined, CLIENT_SCENES);
      const stored = SF.readStoryFlags(storyFlags);
      // Same four keys in the same order; only holoZonesArcBuilt is reported open.
      assert.deepEqual(Object.keys(r.storyFlags), ['arenaGatheringSeen', 'tournamentsWon', 'arenaArcBuilt', 'holoZonesArcBuilt']);
      assert.deepEqual(r.storyFlags, { ...stored, holoZonesArcBuilt: true }, JSON.stringify(storyFlags));
      assert.deepEqual(r.zones.slice(1), Object.keys(ZONE_SCENES).map(id => zoneRow(id, true)), JSON.stringify(storyFlags));
      assert.deepEqual(profile, before, 'the profile is not mutated');
      // The persisted reads are the STORED flag (desktopAccountSnapshot persists readStoryFlagsTolerant(...).flags): never the overlay.
      assert.equal(stored.holoZonesArcBuilt, false);
      assert.deepEqual(SF.readStoryFlagsTolerant(storyFlags), { flags: stored, exact: true });
      // Known-bad control: the same pilot with the switch closed is locked out again.
      withHoloZones(false, () => {
        const c = S.buildDesktopAccountReply(structuredClone(profile), 'u', version, { light: 0, medium: 0, heavy: 0 }, undefined, CLIENT_SCENES);
        assert.equal(c.storyFlags.holoZonesArcBuilt, false);
        assert.deepEqual(c.zones.map(z => z.isOpen), [true, false, false, false]);
      });
    }
    // A pilot whose stored flag is already true reads the same either way.
    for (const open of [false, true]) withHoloZones(open, () => assert.equal(S.buildDesktopAccountReply({ storyFlags: arcFlags(true) }, 'u', version, { light: 0, medium: 0, heavy: 0 }).storyFlags.holoZonesArcBuilt, true));
  }
  // Malformed / inconsistent records fail closed: zones closed and the display fallback reported as read (no overlay).
  for (const storyFlags of [null, [], { holoZonesArcBuilt: 'true' }, { holoZonesArcBuilt: null }, { tournamentsWon: 3 }, { arenaArcBuilt: true }]) {
    const r = S.buildDesktopAccountReply({ storyFlags }, 'u', 'desktop-account-3', { light: 0, medium: 0, heavy: 0 }, undefined, CLIENT_SCENES);
    assert.deepEqual(r.zones.map(z => z.isOpen), [true, false, false, false], JSON.stringify(storyFlags));
    assert.equal(r.storyFlags.holoZonesArcBuilt, false, JSON.stringify(storyFlags));
  }
  // The gate helpers: open for all, or the stored flag when closed.
  const f = SF.readStoryFlags(undefined);
  assert.equal(SF.holoZonesArcBuiltFor(f), true);
  assert.deepEqual(SF.storyFlagsForReply(f), { ...f, holoZonesArcBuilt: true });
  assert.notEqual(SF.storyFlagsForReply(f), f, 'a fresh object: the stored read is never mutated');
  assert.equal(f.holoZonesArcBuilt, false);
  withHoloZones(false, () => { assert.equal(SF.holoZonesArcBuiltFor(f), false); assert.deepEqual(SF.storyFlagsForReply(f), f); });
});

test('the HoloZone scene names the snapshot can send are the ones Unity travels to (DesktopDashboardFields.SceneNames + HoloZone_TideHollow from the Tide Hollow registration)', () => {
  // Unity refuses the WHOLE snapshot on a sceneName outside its list; HoloZone_TideHollow needs the Unity build that registers it.
  const UNITY_SCENE_NAMES = ['HoloCity_Main', 'HoloZone_NeonForest', 'HoloZone_SkyReach', 'HoloZone_TideHollow'];
  const sent = new Set();
  for (const open of [false, true]) withHoloZones(open, () => { for (const z of desktopDashboardFields({}, CLIENT_SCENES).zones) if (z.sceneName !== null) sent.add(z.sceneName); });
  assert.deepEqual([...sent].sort(), [...UNITY_SCENE_NAMES].sort());
});

// phone-parity C1: installed Unity builds refuse the WHOLE snapshot on a sceneName outside their SceneNames list, and their
// request carries only schemaVersion. Tide Hollow / Sky Reach rows open only for a client that lists the scene in zoneScenes.
const PRE_PATCH_TIDE = { zoneId: 'tide_hollow', displayName: 'Tide Hollow', statusLabel: 'NOT YET AVAILABLE', isOpen: false, cardImageId: 'tide_hollow', sceneName: null };
const PRE_PATCH_SKY = { zoneId: 'sky_reach', displayName: 'Sky Reach', statusLabel: 'NOT YET AVAILABLE', isOpen: false, cardImageId: 'sky_reach', sceneName: null };
/** Unity DesktopDashboardFields.SceneNames at base 724a852c5, and before b4b2d2e14 (2026-11-08, SkyReach added). */
const SCENES_724A852C5 = ['HoloCity_Main', 'HoloZone_NeonForest', 'HoloZone_SkyReach'];
const SCENES_PRE_NOV_8 = ['HoloCity_Main', 'HoloZone_NeonForest'];

test('phone-parity C1: a request without zoneScenes (every installed build) gets Tide Hollow / Sky Reach as the pre-2026-11-28 closed literal, even with the zones open; every scene name it can receive is on the oldest Unity list', () => {
  const profiles = [{}, { storyFlags: arcFlags(false) }, { storyFlags: arcFlags(true) }];
  for (const open of [true, false]) withHoloZones(open, () => {
    for (const version of ['desktop-account-1', 'desktop-account-2', 'desktop-account-3']) {
      for (const p of profiles) {
        const r = S.buildDesktopAccountReply(structuredClone(p), 'u', version, { light: 0, medium: 0, heavy: 0 });
        // Control: the unfixed builder opens both rows here with HoloZone_TideHollow / HoloZone_SkyReach.
        assert.equal(JSON.stringify(r.zones.slice(2)), JSON.stringify([PRE_PATCH_TIDE, PRE_PATCH_SKY]), `${version} ${JSON.stringify(p)} open=${open}`);
        for (const z of r.zones) if (z.sceneName !== null) { assert.ok(SCENES_PRE_NOV_8.includes(z.sceneName), z.sceneName); assert.ok(SCENES_724A852C5.includes(z.sceneName), z.sceneName); }
        // neonforest keeps its behaviour: the gate alone decides it.
        const neon = open || p.storyFlags?.holoZonesArcBuilt === true;
        assert.deepEqual(r.zones[1], zoneRow('neonforest', neon));
        // The reported storyFlags are unchanged by zoneScenes.
        assert.equal(r.storyFlags.holoZonesArcBuilt, neon);
      }
    }
  });
});

test('phone-parity C1: zoneScenes opens only the rows whose scene it lists, and only when the gate opens them', () => {
  const rows = (scenes, p = {}) => S.buildDesktopAccountReply(p, 'u', 'desktop-account-3', { light: 0, medium: 0, heavy: 0 }, undefined, scenes).zones.slice(2);
  assert.deepEqual(rows(CLIENT_SCENES), [zoneRow('tide_hollow', true), zoneRow('sky_reach', true)]);
  assert.deepEqual(rows(new Set(['HoloZone_SkyReach'])), [PRE_PATCH_TIDE, zoneRow('sky_reach', true)], 'a build without Tide Hollow');
  assert.deepEqual(rows(new Set(['HoloZone_TideHollow'])), [zoneRow('tide_hollow', true), PRE_PATCH_SKY]);
  assert.deepEqual(rows(new Set()), [PRE_PATCH_TIDE, PRE_PATCH_SKY], 'an empty list opens nothing');
  assert.deepEqual(rows(new Set(['tide_hollow', 'sky_reach', 'HoloZone_Tidehollow'])), [PRE_PATCH_TIDE, PRE_PATCH_SKY], 'zone ids and near-miss names are not scene names');
  // The gate still decides: closed switch + locked pilot, or malformed flags, keep both rows closed whatever the client lists.
  withHoloZones(false, () => {
    assert.deepEqual(rows(CLIENT_SCENES, { storyFlags: arcFlags(false) }), [PRE_PATCH_TIDE, PRE_PATCH_SKY]);
    assert.deepEqual(rows(CLIENT_SCENES, { storyFlags: arcFlags(true) }), [zoneRow('tide_hollow', true), zoneRow('sky_reach', true)]);
  });
  assert.deepEqual(rows(CLIENT_SCENES, { storyFlags: { holoZonesArcBuilt: 'true' } }), [PRE_PATCH_TIDE, PRE_PATCH_SKY]);
  // zoneScenes never changes anything else in the reply.
  const p = { storyFlags: arcFlags(false), username: 'Pilot', syncPoints: 3, holobots: [ace()] }, inv = readBuddyInventory(p);
  const { zones: a, ...restA } = S.buildDesktopAccountReply(structuredClone(p), 'u', 'desktop-account-3', inv.units, 0, CLIENT_SCENES);
  const { zones: b, ...restB } = S.buildDesktopAccountReply(structuredClone(p), 'u', 'desktop-account-3', inv.units, 0);
  assert.deepEqual(restA, restB); assert.deepEqual(a.slice(0, 2), b.slice(0, 2));
});

test('phone-parity C1: request zoneScenes validation: absent → undefined; an array of at most 16 non-empty strings of at most 64 chars → the set; anything else → null (invalid_request)', () => {
  for (const data of [undefined, null, {}, { schemaVersion: 'desktop-account-3' }, { zoneScenes: undefined }]) assert.equal(S.desktopZoneScenesOf(data), undefined, JSON.stringify(data));
  assert.deepEqual([...S.desktopZoneScenesOf({ zoneScenes: [...CLIENT_SCENES] })], [...CLIENT_SCENES]);
  assert.deepEqual([...S.desktopZoneScenesOf({ zoneScenes: [] })], []);
  assert.deepEqual([...S.desktopZoneScenesOf({ zoneScenes: ['A', 'A'] })], ['A'], 'duplicates are harmless');
  const sixteen = Array.from({ length: 16 }, (_, i) => `Scene_${i}`), longest = 'x'.repeat(64);
  assert.equal(S.desktopZoneScenesOf({ zoneScenes: sixteen }).size, 16);
  assert.ok(S.desktopZoneScenesOf({ zoneScenes: [longest] }).has(longest));
  for (const zoneScenes of [null, 'HoloZone_TideHollow', 3, {}, { 0: 'HoloZone_TideHollow' }, [1], [null], [''], ['x'.repeat(65)], [['HoloZone_TideHollow']], [...sixteen, 'Scene_16'], ['HoloZone_TideHollow', 7]])
    assert.equal(S.desktopZoneScenesOf({ zoneScenes }), null, JSON.stringify(zoneScenes));
  assert.equal(S.DESKTOP_ZONE_SCENES_MAX, 16); assert.equal(S.DESKTOP_ZONE_SCENE_NAME_MAX, 64);
});

test('production flags ON: READINESS_ACCRUE adds syncReadiness to every version after onboarding; FIGHT_ATTRS gives the rules-5 stats', () => {
  withFlags({ HOLOCITY_READINESS_ACCRUE: '1', HOLOCITY_FIGHT_ATTRS: '1' }, () => {
    const profile = profiles()[3], inv = readBuddyInventory(profile);
    for (const version of ['desktop-account-1', 'desktop-account-2', 'desktop-account-3']) {
      const r = S.buildDesktopAccountReply(structuredClone(profile), 'uid-1', version, inv.units);
      const keys = Object.keys(r);
      assert.equal(keys[keys.indexOf('onboarding') + 1], 'syncReadiness', version);
      assert.equal(keys[keys.indexOf('syncReadiness') + 1], 'holobots', version);
      assert.deepEqual(Object.keys(r.syncReadiness).sort(), profile.holobots.map(h => h.name).sort(), 'one view entry per owned bot');
      for (const e of Object.values(r.syncReadiness)) assert.deepEqual({ value: e.value, fadePerDay: e.fadePerDay }, { value: 0, fadePerDay: 20 }, 'no stored readiness = 0, base fade');
    }
    const r = S.buildDesktopAccountReply(structuredClone(profile), 'uid-1', 'desktop-account-3', inv.units);
    const [a, k] = r.holobots;
    assert.deepEqual(a.battleStats, { attack: 96, defense: 71, maxHP: 192, speed: 69, intelligence: 60 });
    assert.deepEqual(a.displayStats, { attack: 12, defense: 6, hp: 192, special: 5, speed: 6 });
    assert.deepEqual(k.battleStats, { attack: 70, defense: 50, maxHP: 200, speed: 40, intelligence: 40 });
    assert.deepEqual(k.displayStats, { attack: 7, defense: 5, hp: 200, special: 4, speed: 4 });
    for (const h of r.holobots) {
      const s = E.getPlayerBattleStats(h);
      assert.equal(h.battleStats.speed, s.speed);
      assert.deepEqual(h.displayStats, P.getHolobotDisplayStats(h.name, h.level, h.boostedAttributes));
    }
  });
});
