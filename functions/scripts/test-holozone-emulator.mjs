// DECISIONS #53 amendment 1 Firestore-emulator tests: holoZoneHost through the real transaction and callable —
// server-issued runs at holoZoneRuns/{uid}, beast XP written once per runId, the refusals write nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Emulator required; never run against production');
process.env.GCLOUD_PROJECT ||= 'demo-holobots-holozone-tests';
const { db } = require('../lib/admin.js');
const { transactHoloZoneRun } = require('../lib/holozone/holoZoneStore.js');
const { holoZoneHost } = require('../lib/holozone/holoZoneHost.js');
const Z = require('../lib/lib/holoZoneRuns.js');
const POP = require('../lib/lib/holoZonePopulation.js');
const P = require('../lib/lib/progression.js');
const SF = require('../lib/story/storyFlags.js');
/** Run fn with the HoloZones open-for-all switch (STORY_HOLOZONES, Pak 2026-11-28) set to `open`, restored after. */
const withHoloZones = async (open, fn) => { const was = SF.STORY_HOLOZONES.openForAll; SF.STORY_HOLOZONES.openForAll = open; try { return await fn(); } finally { SF.STORY_HOLOZONES.openForAll = was; } };
const T0 = Date.UTC(2026, 9, 6, 18, 0, 0);
let serial = 0;
const bots = () => [
  { name: 'ACE', level: 4, experience: 1700, nextLevelExp: 2500, rank: 'Starter', attributePoints: 1, boostedAttributes: { attack: 3 }, career: { workouts: 2 } },
  { name: 'KUMA', level: 1, experience: 350, nextLevelExp: 400, attributePoints: 0 },
  { name: 'WOLF', level: 12, experience: 16000, nextLevelExp: 16900, attributePoints: 4 },
];
// Every pilot here has built the HoloZones arc (issue is gated on it; critic review 2026-10-17 #1).
const OPEN_FLAGS = () => ({ arenaGatheringSeen: false, tournamentsWon: 0, arenaArcBuilt: false, holoZonesArcBuilt: true });
const squad = (ids, revision = 1) => ({ schemaVersion: 'travel-squad-1', revision, holobotIds: ids });
const setup = async (fields = {}) => { const uid = `hz_${Date.now()}_${serial++}`; await db.doc(`users/${uid}`).set({ storyFlags: OPEN_FLAGS(),  holobots: bots(), travelSquad: squad(['ace', 'kuma']), ...fields }); return uid; };
const user = async uid => (await db.doc(`users/${uid}`).get()).data();
const runsDoc = async uid => (await db.doc(`holoZoneRuns/${uid}`).get()).data();
const call = (uid, data, now = T0) => transactHoloZoneRun(db, uid, { schemaVersion: 'holozone-run-1', ...data }, now);
const ISSUED = T0 - Z.HOLOZONE_MIN_XP_MS;

test('issue → settle → replay: server uuid, travel squad snapshot, XP written once; duplicates and parallel settles replay', async () => {
  const uid = await setup();
  assert.deepEqual(await call(uid, { operation: 'status' }), { schemaVersion: 'holozone-run-1', run: null });
  const i = await call(uid, { operation: 'issue', zoneId: 'neonforest' }, ISSUED);
  assert.match(i.runId, Z.HOLOZONE_RUN_ID); assert.equal(i.tier, 0); assert.deepEqual(i.squad, ['ace', 'kuma']);
  assert.equal(i.issuedAtMs, ISSUED); assert.equal(i.expiresAtMs, ISSUED + Z.HOLOZONE_RUN_TTL_MS);
  assert.deepEqual((await call(uid, { operation: 'status' })).run, { runId: i.runId, zoneId: 'neonforest', tier: 0, squad: ['ace', 'kuma'], issuedAtMs: ISSUED, expiresAtMs: i.expiresAtMs });
  assert.deepEqual(await user(uid), { storyFlags: OPEN_FLAGS(), holobots: bots(), travelSquad: squad(['ace', 'kuma']) }, 'issue writes nothing on users/{uid}');
  const results = await Promise.all(Array.from({ length: 5 }, () => call(uid, { operation: 'settle', runId: i.runId, kills: 3, bossDefeated: false, fielded: ['ace', 'kuma'] })));
  assert.equal(results.filter(r => !r.alreadyProcessed).length, 1, 'exactly one first settle');
  const s = results.find(r => !r.alreadyProcessed);
  assert.deepEqual(s.progression.map(r => [r.holobotId, r.expGained, r.levelBefore, r.levelAfter]), [['ace', 123, 4, 5], ['kuma', 123, 1, 2]]);
  for (const r of results) { assert.deepEqual(r.settlement, s.settlement); assert.deepEqual(r.progression, s.progression); }
  const u = await user(uid);
  assert.deepEqual(u.holobots[0], P.applyHolobotExperience(bots()[0], 123)); assert.equal(u.holobots[1].level, 2); assert.deepEqual(u.holobots[2], bots()[2]);
  const replay = await holoZoneHost.run({ auth: { uid }, data: { schemaVersion: 'holozone-run-1', operation: 'settle', runId: i.runId, kills: 99, bossDefeated: true, fielded: ['ace'] } });
  assert.equal(replay.alreadyProcessed, true); assert.deepEqual(replay.settlement, s.settlement);
  assert.deepEqual(await user(uid), u, 'no second XP write');
  const stored = await runsDoc(uid);
  assert.equal(stored.schemaVersion, 'holozone-runs-1'); assert.equal(stored.runs.length, 1);
  assert.deepEqual(stored.runs[0].settlement, s.settlement); assert.deepEqual(stored.runs[0].progression, s.progression);
  assert.equal((await call(uid, { operation: 'status' })).run, null);
});

test('expired run: run_expired (failed-precondition), nothing written', async () => {
  const uid = await setup();
  const i = await call(uid, { operation: 'issue', zoneId: 'neonforest' }, ISSUED);
  const before = [await user(uid), await runsDoc(uid)];
  // Through the store at expiresAtMs + 1, and through the callable on the real clock (well past T0 + TTL).
  await assert.rejects(() => call(uid, { operation: 'settle', runId: i.runId, kills: 1, bossDefeated: false, fielded: ['ace'] }, i.expiresAtMs + 1), /run_expired/);
  await assert.rejects(() => holoZoneHost.run({ auth: { uid }, data: { operation: 'settle', runId: i.runId, kills: 1, bossDefeated: false, fielded: ['ace'] } }), e => e.code === 'failed-precondition' && e.details.rejectionCode === 'run_expired');
  assert.deepEqual([await user(uid), await runsDoc(uid)], before);
});

test('wrong owner: another pilot settling the run id reads unknown_run (not-found); both pilots unchanged', async () => {
  const alice = await setup(), bob = await setup();
  const i = await call(alice, { operation: 'issue', zoneId: 'neonforest' }, ISSUED);
  const before = [await user(alice), await runsDoc(alice), await user(bob)];
  await assert.rejects(() => call(bob, { operation: 'settle', runId: i.runId, kills: 5, bossDefeated: true, fielded: ['ace'] }), /unknown_run/);
  await assert.rejects(() => holoZoneHost.run({ auth: { uid: bob }, data: { operation: 'settle', runId: i.runId, kills: 5, bossDefeated: true, fielded: ['ace'] } }), e => e.code === 'not-found' && e.details.rejectionCode === 'unknown_run');
  assert.deepEqual([await user(alice), await runsDoc(alice), await user(bob)], before);
  assert.equal((await db.doc(`holoZoneRuns/${bob}`).get()).exists, false);
  await assert.rejects(() => holoZoneHost.run({ data: { operation: 'status' } }), e => e.code === 'unauthenticated');
});

test('fielded outside the run squad is invalid_request (nothing written), even when the bot is owned or joined the squad later', async () => {
  const uid = await setup();
  // Issued on the real clock: the callable below settles with Date.now(), inside the window.
  const i = await call(uid, { operation: 'issue', zoneId: 'neonforest' }, Date.now() - Z.HOLOZONE_MIN_XP_MS);
  await db.doc(`users/${uid}`).update({ travelSquad: squad(['ace', 'kuma', 'wolf'], 2) });
  const before = [await user(uid), await runsDoc(uid)];
  for (const fielded of [['wolf'], ['ace', 'wolf'], ['hare']]) {
    await assert.rejects(() => holoZoneHost.run({ auth: { uid }, data: { operation: 'settle', runId: i.runId, kills: 2, bossDefeated: false, fielded } }), e => e.code === 'invalid-argument' && e.details.rejectionCode === 'invalid_request', JSON.stringify(fielded));
  }
  assert.deepEqual([await user(uid), await runsDoc(uid)], before);
  await assert.rejects(() => holoZoneHost.run({ auth: { uid }, data: { operation: 'issue', zoneId: 'crystalcaves' } }), e => e.code === 'invalid-argument' && e.details.rejectionCode === 'unknown_zone');
  await assert.rejects(() => holoZoneHost.run({ auth: { uid }, data: { operation: 'settle', runId: i.runId, kills: -1, bossDefeated: false, fielded: [] } }), e => e.code === 'invalid-argument' && e.details.rejectionCode === 'invalid_request');
});

test('zero-kill HoloZone visit earns nothing (C3.28), a court loss earns the loss amount; a settle < 20 s after issue earns 0; a re-issue supersedes the open run', async () => {
  const uid = await setup({ expBoosterActiveUntil: T0 + 60000 });
  const i = await call(uid, { operation: 'issue', zoneId: 'neonforest' }, ISSUED);
  const s = await call(uid, { operation: 'settle', runId: i.runId, kills: 0, bossDefeated: false, fielded: ['ace'] });
  assert.equal(s.settlement.didWin, false); assert.equal(s.settlement.tableExp, 0); assert.equal(s.settlement.expPerHolobot, 0, 'C3.28: no EXP, booster or not');
  assert.equal((await user(uid)).holobots[0].experience, 1700);
  // The Guild Court is not a HoloZone: its zero-kill loss keeps the loss amount (EXP Booster doubles it).
  const c = await call(uid, { operation: 'issue', zoneId: 'guild_court' }, T0 + 1000);
  const cs = await call(uid, { operation: 'settle', runId: c.runId, kills: 0, bossDefeated: false, fielded: ['ace'] }, T0 + 1000 + Z.HOLOZONE_MIN_XP_MS);
  assert.equal(cs.settlement.didWin, false); assert.equal(cs.settlement.tableExp, 28); assert.equal(cs.settlement.expPerHolobot, 56, 'EXP Booster');
  assert.equal((await user(uid)).holobots[0].experience, 1756);
  const next = T0 + Z.HOLOZONE_COOLDOWN_MS;
  const fast = await call(uid, { operation: 'issue', zoneId: 'neonforest' }, next);
  const f = await call(uid, { operation: 'settle', runId: fast.runId, kills: 25, bossDefeated: true, fielded: ['ace', 'kuma'] }, next + 5000);
  assert.equal(f.alreadyProcessed, false); assert.equal(f.settlement.expWithheld, true); assert.deepEqual(f.progression.map(r => r.expGained), [0, 0]);
  assert.equal((await user(uid)).holobots[0].experience, 1756, 'withheld: no write');
  const a = await call(uid, { operation: 'issue', zoneId: 'neonforest' }, next + 5000 + Z.HOLOZONE_COOLDOWN_MS);
  const b = await call(uid, { operation: 'issue', zoneId: 'neonforest' }, next + 6000 + Z.HOLOZONE_COOLDOWN_MS);
  assert.notEqual(a.runId, b.runId);
  await assert.rejects(() => call(uid, { operation: 'settle', runId: a.runId, kills: 1, bossDefeated: false, fielded: ['ace'] }, next + 60000 + Z.HOLOZONE_COOLDOWN_MS), /run_closed/);
  assert.equal((await call(uid, { operation: 'status' }, next + 7000 + Z.HOLOZONE_COOLDOWN_MS)).run.runId, b.runId);
  // An empty / malformed travel squad: an empty squad issues (fielded must be []); a malformed one fails closed.
  const empty = await setup({ travelSquad: squad([]) });
  assert.deepEqual((await call(empty, { operation: 'issue', zoneId: 'neonforest' })).squad, []);
  const broken = await setup({ travelSquad: squad(['NOT_A_BOT']) });
  await assert.rejects(() => call(broken, { operation: 'issue', zoneId: 'neonforest' }), /unavailable/);
});

test('holozone-run-2: issue / status carry the population by zone and tier; v1 replies and the stored run are untouched', async () => {
  const uid = await setup();
  const v2 = (data, now = T0) => transactHoloZoneRun(db, uid, { schemaVersion: 'holozone-run-2', ...data }, now);
  assert.deepEqual(await v2({ operation: 'status' }), { schemaVersion: 'holozone-run-2', run: null, population: null });
  const i = await v2({ operation: 'issue', zoneId: 'neonforest' }, ISSUED);
  assert.equal(i.schemaVersion, 'holozone-run-2'); assert.match(i.runId, Z.HOLOZONE_RUN_ID); assert.deepEqual(i.squad, ['ace', 'kuma']);
  assert.deepEqual(i.population, POP.holoZonePopulation('neonforest', 0));
  assert.deepEqual(i.population.beasts.map(b => [b.beastId, b.count, b.respawn.kind]), [['scrapling', 3, 'timer']]); assert.equal(i.population.boss.bossId, 'root_nexus');
  const st = await v2({ operation: 'status' });
  assert.equal(st.schemaVersion, 'holozone-run-2'); assert.equal(st.run.runId, i.runId); assert.deepEqual(st.population, i.population);
  // The same open run through v1 (the shipped client): the deployed shape, no population key.
  const v1 = await call(uid, { operation: 'status' });
  assert.deepEqual(Object.keys(v1), ['schemaVersion', 'run']); assert.equal(v1.schemaVersion, 'holozone-run-1'); assert.deepEqual(v1.run, st.run);
  // The stored record does not carry the population (it is derived from zone + tier at read time).
  const stored = await runsDoc(uid);
  assert.deepEqual(Object.keys(stored.runs[0]).sort(), ['closedAtMs', 'expiresAtMs', 'issuedAtMs', 'progression', 'runId', 'settlement', 'squad', 'tier', 'zoneId']);
  // settle under v2 = the v1 ruling under the v2 version; afterwards status v2 has no open run and population null.
  const s = await v2({ operation: 'settle', runId: i.runId, kills: 2, bossDefeated: true, fielded: ['ace'] });
  assert.equal(s.schemaVersion, 'holozone-run-2'); assert.equal(s.alreadyProcessed, false); assert.equal(s.settlement.tableExp, 137); assert.equal('population' in s, false);
  assert.deepEqual(await v2({ operation: 'status' }), { schemaVersion: 'holozone-run-2', run: null, population: null });
  // Through the callable (real clock), both versions: a v2 issue carries the population, a v1 status of the same run does not.
  const c2 = await holoZoneHost.run({ auth: { uid }, data: { schemaVersion: 'holozone-run-2', operation: 'issue', zoneId: 'neonforest' } });
  assert.equal(c2.schemaVersion, 'holozone-run-2'); assert.deepEqual(c2.population, POP.holoZonePopulation('neonforest', 0));
  const c1 = await holoZoneHost.run({ auth: { uid }, data: { operation: 'status' } });
  assert.equal(c1.schemaVersion, 'holozone-run-1'); assert.equal(c1.run.runId, c2.runId); assert.equal('population' in c1, false);
  const c2s = await holoZoneHost.run({ auth: { uid }, data: { schemaVersion: 'holozone-run-2', operation: 'status' } });
  assert.deepEqual(c2s.population, c2.population);
  // An unknown version is invalid-argument through the callable, nothing written.
  const before = await runsDoc(uid);
  await assert.rejects(() => holoZoneHost.run({ auth: { uid }, data: { schemaVersion: 'holozone-run-3', operation: 'status' } }), e => e.code === 'invalid-argument' && e.details.rejectionCode === 'invalid_request');
  assert.deepEqual(await runsDoc(uid), before);
});

test('HoloZones arc gate (critic review 2026-10-17 #1), switch closed: issue refuses zone_locked (failed-precondition) for v1 and v2 with nothing written; an open run still settles; malformed flags are unavailable', () => withHoloZones(false, async () => {
  const locked = { arenaGatheringSeen: false, tournamentsWon: 0, arenaArcBuilt: false, holoZonesArcBuilt: false };
  for (const storyFlags of [undefined, locked]) {
    const uid = await setup(storyFlags ? { storyFlags } : {});
    if (!storyFlags) await db.doc(`users/${uid}`).update({ storyFlags: require('firebase-admin/firestore').FieldValue.delete() });
    const before = await user(uid);
    for (const schemaVersion of ['holozone-run-1', 'holozone-run-2']) {
      await assert.rejects(() => holoZoneHost.run({ auth: { uid }, data: { schemaVersion, operation: 'issue', zoneId: 'neonforest' } }),
        e => e.code === 'failed-precondition' && e.details.rejectionCode === 'zone_locked');
      await assert.rejects(() => transactHoloZoneRun(db, uid, { schemaVersion, operation: 'issue', zoneId: 'neonforest' }, T0), /zone_locked/);
    }
    assert.deepEqual(await user(uid), before, 'nothing written to the account');
    assert.equal(await runsDoc(uid), undefined, 'no run document');
    assert.equal((await call(uid, { operation: 'status' })).run, null, 'status still answers');
  }
  // A run issued while the arc was open (or before this gate deployed) still settles once; only ISSUE is gated.
  const uid = await setup();
  const issued = await call(uid, { operation: 'issue', zoneId: 'neonforest' }, ISSUED);
  await db.doc(`users/${uid}`).update({ storyFlags: locked });
  const settled = await call(uid, { operation: 'settle', runId: issued.runId, kills: 1, bossDefeated: false, fielded: ['ace'] });
  assert.equal(settled.alreadyProcessed, false);
  await assert.rejects(() => call(uid, { operation: 'issue', zoneId: 'neonforest' }), /zone_locked/);
  const bad = await setup({ storyFlags: { holoZonesArcBuilt: 'yes' } });
  await assert.rejects(() => holoZoneHost.run({ auth: { uid: bad }, data: { schemaVersion: 'holozone-run-1', operation: 'issue', zoneId: 'neonforest' } }),
    e => e.code === 'unavailable' && e.details.rejectionCode === 'unavailable');
}));

test('HoloZones open for every pilot (STORY_HOLOZONES on, Pak 2026-11-28): a locked pilot issues neonforest / tide_hollow / sky_reach through the callable at their tiers with their populations; the account is never written; malformed flags stay unavailable', () => withHoloZones(true, async () => {
  const locked = { arenaGatheringSeen: false, tournamentsWon: 0, arenaArcBuilt: false, holoZonesArcBuilt: false };
  for (const [zoneId, tier] of [['neonforest', 0], ['tide_hollow', 1], ['sky_reach', 2]]) {
    for (const storyFlags of [undefined, locked]) {
      const uid = await setup(storyFlags ? { storyFlags } : {});
      if (!storyFlags) await db.doc(`users/${uid}`).update({ storyFlags: require('firebase-admin/firestore').FieldValue.delete() });
      const before = await user(uid);
      const issued = await holoZoneHost.run({ auth: { uid }, data: { schemaVersion: 'holozone-run-2', operation: 'issue', zoneId } });
      assert.equal(issued.zoneId, zoneId); assert.equal(issued.tier, tier);
      assert.deepEqual(issued.population, POP.holoZonePopulation(zoneId, tier));
      assert.deepEqual(await user(uid), before, `${zoneId}: issue writes nothing on users/{uid} (the stored flag stays as it was)`);
      // The callable runs on the real clock, so this settle lands inside the 20 s window: it settles with the EXP withheld.
      const settled = await holoZoneHost.run({ auth: { uid }, data: { schemaVersion: 'holozone-run-2', operation: 'settle', runId: issued.runId, kills: 2, bossDefeated: false, fielded: ['ace'] } });
      assert.equal(settled.alreadyProcessed, false); assert.equal(settled.settlement.zoneId, zoneId); assert.equal(settled.settlement.tier, tier);
      assert.deepEqual((await user(uid)).storyFlags, before.storyFlags, `${zoneId}: settle never writes the flag`);
    }
  }
  const bad = await setup({ storyFlags: { holoZonesArcBuilt: 'yes' } });
  await assert.rejects(() => holoZoneHost.run({ auth: { uid: bad }, data: { schemaVersion: 'holozone-run-2', operation: 'issue', zoneId: 'tide_hollow' } }),
    e => e.code === 'unavailable' && e.details.rejectionCode === 'unavailable');
}));

// ---- P33 option A: daily paid caps on the plain HoloZone run settle. At the cap the settle still SUCCEEDS
// (closes the run, starts the zone cooldown) and pays 0 with payoutWithheld 'daily_cap' and expWithheld FALSE. ----
const RK = require('../lib/lib/repairItems.js');
const capDayZ = now => new Date(now).toISOString().slice(0, 10);
const zoneCapRef = uid => db.doc(`holoZoneRuns/${uid}/ledger/legacyPayouts`);
const seedZoneCap = (uid, over) => zoneCapRef(uid).set({ schemaVersion: 'legacy-payouts-1', day: capDayZ(T0), rivalWins: 0, rivalLosses: 0, zoneRuns: 0, zoneKits: 0, ...over });
const zoneCounts = async uid => { const d = (await zoneCapRef(uid).get()).data(); return d && { day: d.day, zoneRuns: d.zoneRuns, zoneKits: d.zoneKits }; };

test('P33 known-bad first: with today\'s 30 paid runs spent, a plain zone clear pays 0 Holos (base pays 100) and still closes', async () => {
  const uid = await setup({ holosTokens: 0 });
  await seedZoneCap(uid, { zoneRuns: 30 });
  const a = await call(uid, { operation: 'issue', zoneId: 'neonforest' }, ISSUED);
  const s = await call(uid, { operation: 'settle', runId: a.runId, kills: 3, bossDefeated: false, fielded: ['ace'] });
  assert.equal((await user(uid)).holosTokens, 0, 'over the daily limit the run must pay 0 Holos');
  assert.equal(s.settlement.payoutWithheld, 'daily_cap'); assert.equal(s.settlement.expWithheld, false);
  assert.equal((await call(uid, { operation: 'status' }, T0 + 1)).run, null, 'closed');
});

test('P33 cap: plain run 30 pays and fills the counter; run 31 closes, pays 0, expWithheld false, cooldown started', async () => {
  const uid = await setup({ holosTokens: 0 });
  await seedZoneCap(uid, { zoneRuns: 29 });
  const a = await call(uid, { operation: 'issue', zoneId: 'neonforest' }, ISSUED);
  const sa = await call(uid, { operation: 'settle', runId: a.runId, kills: 3, bossDefeated: false, fielded: ['ace'] });
  assert.equal((await user(uid)).holosTokens, 100, 'below the cap: paid'); assert.equal('payoutWithheld' in sa.settlement, false);
  assert.deepEqual(await zoneCounts(uid), { day: capDayZ(T0), zoneRuns: 30, zoneKits: 0 });
  const u1 = await user(uid);
  const b = await call(uid, { operation: 'issue', zoneId: 'tide_hollow' }, ISSUED + 1);
  const sb = await call(uid, { operation: 'settle', runId: b.runId, kills: 25, bossDefeated: false, fielded: ['ace', 'kuma'] }, T0 + 1);
  assert.equal(sb.alreadyProcessed, false); assert.equal(sb.settlement.didWin, true);
  assert.equal(sb.settlement.payoutWithheld, 'daily_cap', 'known-bad on base: the over-cap run still pays');
  assert.equal(sb.settlement.expWithheld, false, 'never RUN TOO SHORT'); assert.equal(sb.settlement.expPerHolobot, 0);
  const u2 = await user(uid);
  assert.equal(u2.holosTokens, 100, 'no Holos'); assert.deepEqual(u2.holobots, u1.holobots, 'no EXP'); assert.deepEqual(u2.itemStocks, u1.itemStocks, 'no fragment');
  assert.deepEqual(await zoneCounts(uid), { day: capDayZ(T0), zoneRuns: 30, zoneKits: 0 }, 'a capped run spends no slot');
  const stored = (await runsDoc(uid)).runs.find(r => r.runId === b.runId);
  assert.equal(stored.settlement.payoutWithheld, 'daily_cap'); assert.equal(stored.holosGranted, 0);
  const rep = await call(uid, { operation: 'settle', runId: b.runId, kills: 25, bossDefeated: false, fielded: ['ace'] }, T0 + 2);
  assert.equal(rep.alreadyProcessed, true); assert.equal(rep.settlement.payoutWithheld, 'daily_cap');
  assert.equal((await call(uid, { operation: 'status' }, T0 + 3)).run, null, 'the run is closed');
  await assert.rejects(() => call(uid, { operation: 'issue', zoneId: 'tide_hollow' }, T0 + 4), /zone_cooldown/);
});

test('P33 cap: a boss run at the kit cap pays Holos and EXP but no Repair Kit; a court plan-and-send run at the run cap is paid', async () => {
  const uid = await setup({ holosTokens: 0 });
  await seedZoneCap(uid, { zoneRuns: 5, zoneKits: 10 });
  const kits = RK.healingStock(await user(uid), 'item.repair_kit');
  const a = await call(uid, { operation: 'issue', zoneId: 'neonforest' }, ISSUED);
  const sa = await call(uid, { operation: 'settle', runId: a.runId, kills: 25, bossDefeated: true, fielded: ['ace'] });
  const u = await user(uid);
  assert.equal(u.holosTokens, 100); assert.ok(sa.progression[0].expGained > 0); assert.equal('payoutWithheld' in sa.settlement, false);
  assert.equal(RK.healingStock(u, 'item.repair_kit'), kits, 'no kit over the kit cap');
  assert.deepEqual(await zoneCounts(uid), { day: capDayZ(T0), zoneRuns: 6, zoneKits: 10 });
  // control inside the same file: below the kit cap the boss run pays the kit and counts it
  const k = await setup({ holosTokens: 0 }); await seedZoneCap(k, { zoneKits: 9 });
  const ka = await call(k, { operation: 'issue', zoneId: 'neonforest' }, ISSUED);
  await call(k, { operation: 'settle', runId: ka.runId, kills: 25, bossDefeated: true, fielded: ['ace'] });
  assert.equal(RK.healingStock(await user(k), 'item.repair_kit'), kits + 1); assert.deepEqual(await zoneCounts(k), { day: capDayZ(T0), zoneRuns: 1, zoneKits: 10 });
  // a resolver (plan-and-send) Guild Court run is server-ruled: never capped, never counted
  const c = await setup({ holosTokens: 0, holobots: [{ name: 'ACE', level: 1, experience: 0, nextLevelExp: 400, attributePoints: 0 }, { name: 'KUMA', level: 1, experience: 0, nextLevelExp: 400, attributePoints: 0 }] });
  await seedZoneCap(c, { zoneRuns: 30, zoneKits: 10 });
  const ci = await transactHoloZoneRun(db, c, { schemaVersion: 'holozone-run-2', operation: 'issue', zoneId: 'guild_court', duelSchema: 'duel-receipt-1', holobotId: 'ace' }, T0);
  assert.equal(ci.duel.mode, 'resolver');
  const cs = await transactHoloZoneRun(db, c, { schemaVersion: 'holozone-run-2', operation: 'settle', runId: ci.runId, playerIntents: ['strike', 'strike', 'heavy', 'defend'] }, T0 + Z.HOLOZONE_MIN_XP_MS);
  assert.ok(cs.holosGranted > 0, 'a court resolver run is paid at the cap'); assert.equal('payoutWithheld' in cs.settlement, false);
  assert.deepEqual(await zoneCounts(c), { day: capDayZ(T0), zoneRuns: 30, zoneKits: 10 });
});
