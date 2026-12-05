// DECISIONS #53 amendment 1 + 2 Firestore-emulator tests: desktopAccountSnapshot desktop-account-3 through the real
// callable — normalised holobots with battleStats / displayStats, the starter grant still once, v1 / v2 untouched.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { withFlagsAsync } from './lib/flag-env.mjs';
const require = createRequire(import.meta.url);
const Ajv = createRequire(new URL('../../rules-tests/package.json', import.meta.url))('ajv');
const validateDashboard = new Ajv().compile(require('../../Schemas/desktop-account-dashboard-fields.json'));
assert.equal(validateDashboard(require('../../Documentation/QA/2026-10-17-desktop-snapshot-identity-1/known-bad-before.json')),false);
assert.equal(validateDashboard(require('../../Documentation/QA/2026-10-17-desktop-snapshot-identity-1/desktop-account-3.json')),true);
assert.equal(validateDashboard(require('../../Documentation/QA/2026-10-17-desktop-snapshot-identity-1/desktop-account-3_holozones-arc-built.json')),true);
if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Emulator required; never run against production');
process.env.GCLOUD_PROJECT ||= 'demo-holobots-desktop-tests';
const { db } = require('../lib/admin.js');
const { desktopAccountSnapshot } = require('../lib/desktop/desktopAccountSnapshot.js');
const E = require('../lib/lib/progressionEconomy.js');
const P = require('../lib/lib/progression.js');
const SF = require('../lib/story/storyFlags.js');
/** Run fn with the HoloZones open-for-all switch (STORY_HOLOZONES, Pak 2026-11-28) set to `open`, restored after. */
const withHoloZones = async (open, fn) => { const was = SF.STORY_HOLOZONES.openForAll; SF.STORY_HOLOZONES.openForAll = open; try { return await fn(); } finally { SF.STORY_HOLOZONES.openForAll = was; } };
/** phone-parity C1: the request zoneScenes a current Unity build sends (DesktopDashboardFields.SceneNames). */
const ZONE_SCENES = ['HoloCity_Main', 'HoloZone_NeonForest', 'HoloZone_SkyReach', 'HoloZone_TideHollow'];
let serial = 0;
const ace = () => ({ name: 'ACE', level: 4, experience: 1700, nextLevelExp: 2500, rank: 'Starter', attributePoints: 1, boostedAttributes: { attack: 3, health: 20 }, syncStats: { power: 10, guard: 20, tempo: 5, focus: 30, bond: 0 } });
const setup = async (fields = {}) => { const uid = `desk_${Date.now()}_${serial++}`; await db.doc(`users/${uid}`).set({ holobots: [ace(), { name: 'KUMA', level: 1 }], ...fields }); return uid; };

// Pre-#72.78 SPEED column pinned OFF here (production runs HOLOCITY_FIGHT_ATTRS=1, #72.86); the rules-5 test below pins ON.
test('v3: normalised holobots + battleStats / displayStats; the starter Buddy Unit is granted once; the stored records are not rewritten', () => withFlagsAsync({ HOLOCITY_FIGHT_ATTRS: undefined }, async () => {
  const uid = await setup();
  const r = await desktopAccountSnapshot.run({ auth: { uid }, data: { schemaVersion: 'desktop-account-3' } });
  assert.equal(r.schemaVersion, 'desktop-account-3'); assert.deepEqual(r.buddyUnits, { light: 1, medium: 0, heavy: 0 });
  assert.deepEqual(r.holobots[0].battleStats, { attack: 96, defense: 71, maxHP: 192, speed: 80, intelligence: 60 });
  assert.deepEqual(r.holobots[0].displayStats, P.getHolobotDisplayStats('ACE', 4, { attack: 3, health: 20 }));
  assert.deepEqual({ ...r.holobots[1], battleStats: undefined, battlefieldMovement: undefined, displayStats: undefined }, { name: 'KUMA', level: 1, attributePoints: 1, experience: 0, nextLevelExp: 200, rank: 'Rookie', boostedAttributes: {}, battleStats: undefined, battlefieldMovement: undefined, displayStats: undefined });
  const s = E.getPlayerBattleStats({ name: 'KUMA', level: 1 });
  assert.deepEqual(r.holobots[1].battleStats, { attack: s.attack, defense: s.defense, maxHP: s.maxHP, speed: s.speed, intelligence: s.intelligence });
  const stored = (await db.doc(`users/${uid}`).get()).data();
  assert.deepEqual(stored.holobots, [ace(), { name: 'KUMA', level: 1 }], 'v3 is a read view; nothing normalised is written back');
  assert.deepEqual(stored.buddyUnits, { light: 1, medium: 0, heavy: 0 });
  const again = await desktopAccountSnapshot.run({ auth: { uid }, data: { schemaVersion: 'desktop-account-3' } });
  assert.deepEqual(again.buddyUnits, { light: 1, medium: 0, heavy: 0 }, 'granted once');
}));

test('v1 / v2 keep the stored records verbatim; an unknown version is invalid-argument', async () => {
  const uid = await setup({ buddyUnits: { light: 2, medium: 1, heavy: 0 } });
  const v1 = await desktopAccountSnapshot.run({ auth: { uid }, data: {} });
  const v2 = await desktopAccountSnapshot.run({ auth: { uid }, data: { schemaVersion: 'desktop-account-2' } });
  assert.equal(v1.schemaVersion, 'desktop-account-1'); assert.equal(v1.buddyUnits, 3);
  assert.deepEqual(v2.buddyUnits, { light: 2, medium: 1, heavy: 0 });
  for (const r of [v1, v2]) { assert.deepEqual(r.holobots, [ace(), { name: 'KUMA', level: 1 }]); assert.equal('battleStats' in r.holobots[0], false); }
  await assert.rejects(() => desktopAccountSnapshot.run({ auth: { uid }, data: { schemaVersion: 'desktop-account-9' } }), e => e.code === 'invalid-argument' && e.details.rejectionCode === 'invalid_request');
  await assert.rejects(() => desktopAccountSnapshot.run({ data: { schemaVersion: 'desktop-account-3' } }), e => e.code === 'unauthenticated');
});

test('dashboard projection ignores request overrides and preserves stored account fields (switch closed: the per-pilot gate)', () => withHoloZones(false, async () => {
  const uid=await setup({username:'Throwaway Pilot',syncPoints:37,privateSentinel:{keep:true}});
  for(const schemaVersion of ['desktop-account-1','desktop-account-2','desktop-account-3']) {
    const r=await desktopAccountSnapshot.run({auth:{uid},data:{schemaVersion,username:'Spoof',syncPoints:999,zones:[{zoneId:'sky_reach',isOpen:true}]}});
    assert.equal(validateDashboard(r),true,JSON.stringify(validateDashboard.errors));
    assert.equal(r.username,'Throwaway Pilot');assert.equal(r.syncPoints,37);
    assert.equal(r.pilotPortraitId,null);assert.equal(r.pilotColourwayId,null);
    // A request cannot open a zone, and a pilot without holoZonesArcBuilt sees Neon Forest closed (critic review 2026-10-17 #1).
    assert.deepEqual(r.zones.map(z=>z.isOpen),[true,false,false,false]);assert.equal(r.zones[1].sceneName,null);
  }
  const stored=(await db.doc(`users/${uid}`).get()).data();
  assert.equal(stored.username,'Throwaway Pilot');assert.equal(stored.syncPoints,37);
  assert.deepEqual(stored.privateSentinel,{keep:true});assert.equal(stored.zones,undefined);
}));

// Validating an OPEN row needs HoloZone_SkyReach / HoloZone_TideHollow in Schemas/desktop-account-dashboard-fields.json.
test('HoloZones arc gate through the real callable (switch closed): closed until storyFlags.holoZonesArcBuilt, then all three zones open with their scenes; malformed flags fail closed', () => withHoloZones(false, async () => {
  const flags=built=>({arenaGatheringSeen:true,tournamentsWon:3,arenaArcBuilt:true,holoZonesArcBuilt:built});
  const scenes={neonforest:'HoloZone_NeonForest',tide_hollow:'HoloZone_TideHollow',sky_reach:'HoloZone_SkyReach'};
  for(const [storyFlags,open] of [[flags(false),false],[flags(true),true]]){
    const uid=await setup({storyFlags});
    for(const schemaVersion of ['desktop-account-1','desktop-account-2','desktop-account-3']){
      const r=await desktopAccountSnapshot.run({auth:{uid},data:{schemaVersion,zoneScenes:ZONE_SCENES}});
      assert.equal(validateDashboard(r),true,JSON.stringify(validateDashboard.errors));
      assert.deepEqual(r.zones[1],{zoneId:'neonforest',displayName:'Neon Forest',statusLabel:open?'OPEN':'NOT YET AVAILABLE',isOpen:open,cardImageId:'neonforest',sceneName:open?'HoloZone_NeonForest':null});
      assert.deepEqual(r.zones.slice(1).map(z=>[z.zoneId,z.isOpen,z.sceneName]),Object.entries(scenes).map(([id,scene])=>[id,open,open?scene:null]));
      assert.equal(r.storyFlags.holoZonesArcBuilt,open);
    }
  }
  const bad=await setup({storyFlags:{holoZonesArcBuilt:'true'}});
  // host-crawl-fixes-1: malformed flags no longer refuse the snapshot (blanked Home); the zone fails closed, nothing is persisted.
  const r=await desktopAccountSnapshot.run({auth:{uid:bad},data:{schemaVersion:'desktop-account-3'}});
  assert.equal(r.zones[1].isOpen,false);assert.equal(r.storyFlags.holoZonesArcBuilt,false);
  assert.deepEqual((await db.doc(`users/${bad}`).get()).data().storyFlags,{holoZonesArcBuilt:'true'});
}));

test('HoloZones open for every pilot (STORY_HOLOZONES on, Pak 2026-11-28) through the real callable: a locked pilot reads holoZonesArcBuilt true and all three zones open; the stored flag is never written; malformed flags still fail closed', () => withHoloZones(true, async () => {
  const locked={arenaGatheringSeen:false,tournamentsWon:0,arenaArcBuilt:false,holoZonesArcBuilt:false};
  for(const storyFlags of [undefined,locked]){
    const uid=await setup(storyFlags?{storyFlags}:{});
    for(const schemaVersion of ['desktop-account-1','desktop-account-2','desktop-account-3']){
      const r=await desktopAccountSnapshot.run({auth:{uid},data:{schemaVersion,zoneScenes:ZONE_SCENES}});
      assert.equal(validateDashboard(r),true,JSON.stringify(validateDashboard.errors));
      assert.deepEqual(r.storyFlags,{...locked,holoZonesArcBuilt:true});
      assert.deepEqual(r.zones.map(z=>[z.isOpen,z.sceneName]),[[true,'HoloCity_Main'],[true,'HoloZone_NeonForest'],[true,'HoloZone_TideHollow'],[true,'HoloZone_SkyReach']]);
    }
    // The snapshot backfills the STORED defaults (a missing record) and never the reported true.
    assert.deepEqual((await db.doc(`users/${uid}`).get()).data().storyFlags,locked);
  }
  const bad=await setup({storyFlags:{holoZonesArcBuilt:'true'}});
  const r=await desktopAccountSnapshot.run({auth:{uid:bad},data:{schemaVersion:'desktop-account-3'}});
  assert.deepEqual(r.zones.map(z=>z.isOpen),[true,false,false,false]);assert.equal(r.storyFlags.holoZonesArcBuilt,false);
  assert.deepEqual((await db.doc(`users/${bad}`).get()).data().storyFlags,{holoZonesArcBuilt:'true'});
}));

// phone-parity C1: installed Unity builds send only schemaVersion and refuse the whole snapshot on an unknown sceneName.
test('phone-parity C1 through the real callable: without zoneScenes Tide Hollow / Sky Reach are the old closed rows (zones open); with zoneScenes they open; malformed zoneScenes is invalid_request on every operation; ack operations accept it', () => withHoloZones(true, async () => {
  const closed=(zoneId,displayName)=>({zoneId,displayName,statusLabel:'NOT YET AVAILABLE',isOpen:false,cardImageId:zoneId,sceneName:null});
  const uid=await setup();
  for(const schemaVersion of ['desktop-account-1','desktop-account-2','desktop-account-3']){
    const old=await desktopAccountSnapshot.run({auth:{uid},data:{schemaVersion}});
    assert.equal(validateDashboard(old),true,JSON.stringify(validateDashboard.errors));
    // Control: the unfixed callable sends HoloZone_TideHollow / HoloZone_SkyReach here.
    assert.deepEqual(old.zones.slice(2),[closed('tide_hollow','Tide Hollow'),closed('sky_reach','Sky Reach')]);
    for(const z of old.zones) if(z.sceneName!==null) assert.ok(['HoloCity_Main','HoloZone_NeonForest'].includes(z.sceneName),z.sceneName);
    assert.equal(old.storyFlags.holoZonesArcBuilt,true);
    const now=await desktopAccountSnapshot.run({auth:{uid},data:{schemaVersion,zoneScenes:ZONE_SCENES}});
    assert.deepEqual(now.zones.map(z=>z.sceneName),['HoloCity_Main','HoloZone_NeonForest','HoloZone_TideHollow','HoloZone_SkyReach']);
    const sky=await desktopAccountSnapshot.run({auth:{uid},data:{schemaVersion,zoneScenes:['HoloCity_Main','HoloZone_NeonForest','HoloZone_SkyReach']}});
    assert.deepEqual(sky.zones.map(z=>z.sceneName),['HoloCity_Main','HoloZone_NeonForest',null,'HoloZone_SkyReach']);
  }
  const before=(await db.doc(`users/${uid}`).get()).data();
  for(const zoneScenes of [null,'HoloZone_TideHollow',[1],[''],['x'.repeat(65)],Array.from({length:17},(_,i)=>`S${i}`)])
    for(const extra of [{},{operation:'snapshot'},{operation:'ackTournamentUnlock',tournamentId:'starter'},{operation:'ackOnboarding',onboarding:{skip:true}}])
      await assert.rejects(()=>desktopAccountSnapshot.run({auth:{uid},data:{schemaVersion:'desktop-account-3',...extra,zoneScenes}}),e=>e.code==='invalid-argument'&&e.details.rejectionCode==='invalid_request',JSON.stringify([zoneScenes,extra]));
  assert.deepEqual((await db.doc(`users/${uid}`).get()).data(),before,'a refused request writes nothing');
  // The ack operations' allowed keys include zoneScenes: the refusal (if any) is the ack's own, never invalid_request for the key.
  const ackT=await desktopAccountSnapshot.run({auth:{uid},data:{schemaVersion:'desktop-account-3',operation:'ackTournamentUnlock',tournamentId:'starter',zoneScenes:ZONE_SCENES}}).catch(e=>e);
  assert.notEqual(ackT?.details?.rejectionCode,'invalid_request',String(ackT?.message));
  const ackO=await desktopAccountSnapshot.run({auth:{uid},data:{schemaVersion:'desktop-account-3',operation:'ackOnboarding',onboarding:{skip:true},zoneScenes:ZONE_SCENES}}).catch(e=>e);
  assert.notEqual(ackO?.details?.rejectionCode,'invalid_request',String(ackO?.message));
  if(ackO?.zones) assert.deepEqual(ackO.zones.map(z=>z.sceneName),['HoloCity_Main','HoloZone_NeonForest','HoloZone_TideHollow','HoloZone_SkyReach']);
}));

// rules5-progression-gate-1: the #72.78 progression changes are live only with the duel-rules-5 host flag (read at call time).
const withRules5 = fn => withFlagsAsync({ HOLOCITY_FIGHT_ATTRS: '1' }, fn);

test('rules-5 flag on (#72.78): v3 battleStats / displayStats read the SPEED 4-6 column (ACE LV4 speed 69, KUMA LV1 40)', () => withRules5(async () => {
  const uid = await setup();
  const r = await desktopAccountSnapshot.run({ auth: { uid }, data: { schemaVersion: 'desktop-account-3' } });
  assert.deepEqual(r.holobots[0].battleStats, { attack: 96, defense: 71, maxHP: 192, speed: 69, intelligence: 60 });
  assert.deepEqual(r.holobots[0].displayStats, { attack: 12, defense: 6, hp: 192, special: 5, speed: 6 });
  assert.deepEqual(r.holobots[1].battleStats, { attack: 70, defense: 50, maxHP: 200, speed: 40, intelligence: 40 });
  assert.deepEqual(r.holobots[1].displayStats, { attack: 7, defense: 5, hp: 200, special: 4, speed: 4 });
}));

// pilot-look-1 (owner ruling 2, 2026-12-02): the optional pilotLook field through the real callable on real Firestore.
test('pilot-look-1 through the real callable: pilotLook:true carries the wardrobe view (never saved, then saved through wardrobeHost equip); no flag → no field; a malformed wardrobe doc → omitted, snapshot answers; acks and a non-boolean are invalid_request', async () => {
  const W = require('../lib/lib/wardrobe.js');
  const { transactWardrobe } = require('../lib/vendors/wardrobeStore.js');
  const { readFileSync } = await import('node:fs');
  const validateLook = new Ajv().compile(require('../../Schemas/pilot-look-1.json'));
  const townText = readFileSync(new URL('../../Schemas/fixtures/pilot-look-1.town-default.json', import.meta.url), 'utf8').trim();
  const uid = await setup();
  const ask = (extra = {}) => desktopAccountSnapshot.run({ auth: { uid }, data: { schemaVersion: 'desktop-account-3', zoneScenes: ZONE_SCENES, ...extra } });
  const fresh = await ask({ pilotLook: true });
  assert.deepEqual(fresh.pilotLook, W.pilotLookView(undefined), 'no wardrobe doc: never saved');
  assert.equal(fresh.pilotLook.saved.city, false); assert.equal(validateLook(fresh.pilotLook), true, JSON.stringify(validateLook.errors));
  assert.equal((await db.doc(`wardrobes/${uid}`).get()).exists, false, 'the read creates nothing');
  await transactWardrobe(db, uid, { schemaVersion: 'wardrobe-3', operation: 'equip', loadout: 'city', requestId: 'pl-town-1', recipe: JSON.parse(townText) });
  const saved = await ask({ pilotLook: true });
  assert.deepEqual(saved.pilotLook.saved, { city: true, field: false });
  assert.equal(JSON.stringify(saved.pilotLook.loadouts.city), townText, 'the stored TownDefault reads back byte for byte');
  assert.equal(validateLook(saved.pilotLook), true, JSON.stringify(validateLook.errors));
  const snap = await ask({ operation: 'snapshot', pilotLook: true });
  assert.deepEqual(snap.pilotLook, saved.pilotLook);
  const plain = await ask();
  assert.equal('pilotLook' in plain, false);
  assert.deepEqual(Object.keys(saved), [...Object.keys(plain), 'pilotLook'], 'additive last key; nothing else moves');
  assert.equal('pilotLook' in await ask({ pilotLook: false }), false);
  const stored = (await db.doc(`wardrobes/${uid}`).get()).data();
  await db.doc(`wardrobes/${uid}`).set({ schemaVersion: 'wardrobe-2' });
  const broken = await ask({ pilotLook: true });
  assert.equal('pilotLook' in broken, false, 'malformed doc: field omitted'); assert.equal(broken.uid, uid);
  await db.doc(`wardrobes/${uid}`).set(stored);
  for (const extra of [{ pilotLook: 1 }, { pilotLook: 'yes' }, { pilotLook: null }, { operation: 'snapshot', pilotLook: {} },
    { operation: 'ackTournamentUnlock', tournamentId: 'starter', pilotLook: true }, { operation: 'ackOnboarding', onboarding: { skip: true }, pilotLook: true }])
    await assert.rejects(() => ask(extra), e => e.code === 'invalid-argument' && e.details.rejectionCode === 'invalid_request', JSON.stringify(extra));
  assert.deepEqual((await db.doc(`wardrobes/${uid}`).get()).data(), stored, 'the snapshot never writes the wardrobe');
});
