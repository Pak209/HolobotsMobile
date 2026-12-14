// C3.28 (Pak 2026-12-14, P21): a HoloZone visit with no kill pays nothing. Through the real holoZoneHost transaction
// (holozone/holoZoneStore.ts transactHoloZoneRun) on the in-memory Firestore double (npm test), or on the Firestore
// emulator when FIRESTORE_EMULATOR_HOST and a demo- project are set.
// Before: leaving a zone with no kill settled as a beast loss and paid the table's loss EXP (41 at Tide Hollow) and 25 Holos,
// every zone cooldown. Now: kills 0 and no boss = 0 EXP, 0 Holos, no fragment, no Kit. A run with a kill (or the boss) keeps
// today's pay exactly. The Guild Court (a city court, not a HoloZone) keeps its loss pay.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fakeDb } from './lib/fake-firestore.mjs';
const require = createRequire(import.meta.url);
const emulator = !!process.env.FIRESTORE_EMULATOR_HOST;
if (emulator && (!/^127\.0\.0\.1:\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST) || !process.env.GCLOUD_PROJECT?.startsWith('demo-'))) throw new Error('loopback demo emulator only');
const T0 = Date.UTC(2026, 11, 14, 18, 0, 0);
const db = emulator ? require('../lib/admin.js').db : fakeDb({ now: T0 });
const { transactHoloZoneRun } = require('../lib/holozone/holoZoneStore.js');
const Z = require('../lib/lib/holoZoneRuns.js');
const B = require('../lib/lib/battleSettlement.js');

const ISSUED = T0 - Z.HOLOZONE_MIN_XP_MS; // settled at T0: exactly 20 s, so the anti-farm rule does not withhold anything
const PORTAL_ZONES = [['neonforest', 0], ['tide_hollow', 1], ['sky_reach', 2]];
const HOLOS = 400;
const bots = () => [
  { name: 'ACE', level: 4, experience: 1700, nextLevelExp: 2500, rank: 'Starter', attributePoints: 1, boostedAttributes: {} },
  { name: 'KUMA', level: 1, experience: 350, nextLevelExp: 400, attributePoints: 0 },
];
let serial = 0, runSerial = 0;
const newRun = () => `${String(++runSerial).padStart(8, '0')}-3333-4333-8333-333333333333`;
async function pilot() {
  const uid = `zone_no_kill_${Date.now()}_${serial++}`;
  await db.doc(`users/${uid}`).set({ holobots: bots(), holosTokens: HOLOS, itemStocks: {},
    travelSquad: { schemaVersion: 'travel-squad-1', revision: 1, holobotIds: ['ace', 'kuma'] } });
  const call = (body, now = ISSUED) => transactHoloZoneRun(db, uid, { schemaVersion: 'holozone-run-2', ...body }, now, newRun);
  const user = async () => (await db.doc(`users/${uid}`).get()).data();
  return { uid, call, user };
}
const visit = async (zoneId, kills, bossDefeated, fielded, extra = {}, settleAt = T0) => {
  const w = await pilot();
  const issued = await w.call({ operation: 'issue', zoneId, ...extra.issue });
  const before = await w.user();
  const settled = await w.call({ operation: 'settle', runId: issued.runId, kills, bossDefeated, fielded, ...extra.settle }, settleAt);
  return { ...w, issued, before, settled, after: await w.user() };
};
const ace = (u) => u.holobots.find((b) => b.name === 'ACE');
const stock = (u, key) => u.itemStocks?.[key] ?? 0;

test('C3.28 known-bad first: a HoloZone visit with no kill pays nothing (0 EXP, 0 Holos, no fragment), in every portal zone', async () => {
  for (const [zoneId, tier] of PORTAL_ZONES) {
    // fielded [] = left with no fight; ['ace'] = fought and killed nothing.
    for (const fielded of [[], ['ace']]) {
      const v = await visit(zoneId, 0, false, fielded);
      const s = v.settled, label = `${zoneId} (tier ${tier}) fielded [${fielded}]`;
      assert.equal(s.alreadyProcessed, false, label);
      assert.equal(s.holosGranted, 0, `${label}: a no-kill visit paid ${s.holosGranted} Holos`);
      assert.equal(s.settlement.tableExp, 0, `${label}: a no-kill visit still rules ${s.settlement.tableExp} table EXP`);
      assert.equal(s.settlement.expPerHolobot, 0, `${label}: a no-kill visit paid ${s.settlement.expPerHolobot} EXP per Holobot`);
      assert.equal(s.blueprintFragmentsGranted, 0, label);
      assert.deepEqual(s.progression.map((r) => r.expGained), fielded.map(() => 0), label);
      assert.equal(v.after.holosTokens, HOLOS, `${label}: Holos moved ${HOLOS} -> ${v.after.holosTokens}`);
      assert.deepEqual(v.after.holobots, v.before.holobots, `${label}: Holobot EXP moved ${ace(v.before).experience} -> ${ace(v.after).experience}`);
      assert.deepEqual(v.after.itemStocks, {}, label);
      // Still a settled run (the record and the zone cooldown are as before; only the pay is gone).
      assert.equal(s.settlement.kind, 'beast', label); assert.equal(s.settlement.didWin, false, label); assert.equal(s.settlement.kills, 0, label);
      assert.equal(s.settlement.expWithheld, false, `${label}: the 20 s anti-farm flag is not reused for this rule`);
      await assert.rejects(v.call({ operation: 'issue', zoneId }, T0 + 1000), (e) => e.code === 'zone_cooldown', `${label}: the cooldown still starts`);
    }
  }
});

test('C3.28: the playtest case, Tide Hollow left with no fight: was +41 EXP and +25 Holos, now nothing; a replay repeats the zeros and writes nothing', async () => {
  const v = await visit('tide_hollow', 0, false, ['ace']);
  assert.equal(B.computeBattleSettlement(Z.beastSettlementInput(1, 0, false)).exp, 41, 'the table loss row the visit used to pay');
  assert.deepEqual([v.settled.settlement.tableExp, v.settled.settlement.expPerHolobot, v.settled.holosGranted], [0, 0, 0]);
  assert.equal(ace(v.after).experience, ace(v.before).experience);
  const replay = await v.call({ operation: 'settle', runId: v.issued.runId, kills: 3, bossDefeated: false, fielded: ['ace'] }, T0 + 5000);
  assert.equal(replay.alreadyProcessed, true);
  assert.deepEqual([replay.settlement.tableExp, replay.holosGranted, replay.blueprintFragmentsGranted], [0, 0, 0]);
  assert.deepEqual(await v.user(), v.after);
});

test('C3.28 control: a run with at least one kill keeps today\'s pay exactly (table EXP, 100 Holos, 1 fragment)', async () => {
  for (const [zoneId, tier] of PORTAL_ZONES) {
    for (const kills of [1, 3]) {
      const v = await visit(zoneId, kills, false, ['ace']);
      const exp = B.computeBattleSettlement(Z.beastSettlementInput(tier, kills, false)).exp, label = `${zoneId} kills ${kills}`;
      assert.equal(v.settled.settlement.didWin, true, label);
      assert.deepEqual([v.settled.settlement.tableExp, v.settled.settlement.expPerHolobot], [exp, exp], label);
      assert.equal(v.settled.holosGranted, 100, label); assert.equal(v.after.holosTokens, HOLOS + 100, label);
      assert.equal(v.settled.blueprintFragmentsGranted, 1, label); assert.equal(stock(v.after, 'blueprint_fragment'), 1, label);
      assert.equal(ace(v.after).experience, ace(v.before).experience + exp, label);
    }
  }
  // Pinned tier 0 numbers (unchanged since DECISIONS #53-1): 1 kill 104, 3 kills 123.
  assert.equal((await visit('neonforest', 1, false, ['ace'])).settled.settlement.tableExp, 104);
  assert.equal((await visit('neonforest', 3, false, ['ace'])).settled.settlement.tableExp, 123);
});

test('C3.28 control: the boss counts as a kill; a boss defeat with kills 0 keeps the win pay and the Repair Kit', async () => {
  const v = await visit('neonforest', 0, true, ['ace']);
  assert.equal(v.settled.settlement.didWin, true);
  assert.deepEqual([v.settled.settlement.tableExp, v.settled.settlement.expPerHolobot], [118, 118]);
  assert.equal(v.settled.holosGranted, 100); assert.equal(v.after.holosTokens, HOLOS + 100);
  assert.equal(v.settled.blueprintFragmentsGranted, 0);
  assert.equal(stock(v.after, 'repair_kit'), 1);
});

test('C3.28 control: the Guild Court is not a HoloZone, so a court loss keeps its loss pay (28 EXP, 25 Holos)', async () => {
  const v = await visit('guild_court', 0, false, ['ace']);
  assert.equal(v.settled.settlement.didWin, false);
  assert.deepEqual([v.settled.settlement.tableExp, v.settled.settlement.expPerHolobot], [28, 28]);
  assert.equal(v.settled.holosGranted, 25); assert.equal(v.after.holosTokens, HOLOS + 25);
  assert.equal(ace(v.after).experience, ace(v.before).experience + 28);
});

test('C3.28 control: the 20 s anti-farm rule is unchanged; a no-kill visit still records its HP report', async () => {
  const fast = await visit('neonforest', 3, false, ['ace'], {}, ISSUED + 1000);
  assert.equal(fast.settled.settlement.expWithheld, true);
  assert.deepEqual([fast.settled.settlement.expPerHolobot, fast.settled.holosGranted, fast.settled.blueprintFragmentsGranted], [0, 0, 0]);
  const hp = await visit('neonforest', 0, false, ['ace'], { issue: { healthSchema: 'rival-health-1' }, settle: { healthSchema: 'rival-health-1', health: [{ holobotId: 'ace', currentHealth: 10 }] } });
  assert.equal(hp.settled.settlement.didWin, false);
  assert.equal(hp.after.holobotVitals.ace.currentHealth, 10, 'the HP report of a no-kill visit is still written');
});
