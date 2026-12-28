// A duel-healing run that stands beside a fight the server replays itself (a wild duel, an input-log rival duel) changes no HP on the client's
// word: that fight writes the HP. Every other run settles as before. In-memory Firestore double.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fakeDb } from './lib/fake-firestore.mjs';
import { recordFightLog, smartPlayer } from './lib/fight-replay-helpers.mjs';
const require = createRequire(import.meta.url);
const { transactDuelHealing } = require('../lib/duels/duelHealingHost.js'), Wild = require('../lib/city/wildDuelHost.js'), City = require('../lib/city/cityEncounterHost.js');
const { calculateExperience } = require('../lib/lib/progression.js'), { effectiveHealth } = require('../lib/lib/autoHeal.js');
const T0 = Date.UTC(2026, 11, 28, 10), UID = 'beside', SPOT = 'kuma_transit', SQUAD = ['ace', 'hare', 'tora'];
const bot = (name, level, boost = 0) => ({ name, level, experience: 0, nextLevelExp: calculateExperience(level + 1), attributePoints: 0, boostedAttributes: boost ? { attack: boost, defense: boost, health: boost, speed: boost } : {} });
async function world() {
  const db = fakeDb({ now: T0 });
  db.put(`users/${UID}`, { holosTokens: 0, buddyUnits: { light: 3, medium: 0, heavy: 0 }, holobots: [bot('ACE', 21, 400), bot('HARE', 5), bot('TORA', 5)], travelSquad: { schemaVersion: 'travel-squad-1', revision: 1, holobotIds: SQUAD } });
  const duel = (body, now) => { db.clock.now = now; return transactDuelHealing(db, UID, { schemaVersion: 'duel-healing-1', ...body }, now); };
  // the first run seeds the squad's rows; it is closed, and two of the squad are nearly out
  const first = await duel({ operation: 'issue', fielded: ['ace'] }, T0 - 60_000);
  await duel({ operation: 'settle', runId: first.runId, health: SQUAD.map(holobotId => ({ holobotId, currentHealth: first.vitals[holobotId].currentHealth })) }, T0 - 59_000);
  const max = Object.fromEntries(SQUAD.map(id => [id, first.vitals[id].maxHealth]));
  db.put(`users/${UID}`, { ...db.read(`users/${UID}`), holobotVitals: { ace: { currentHealth: max.ace, maxHealth: max.ace }, hare: { currentHealth: 3, maxHealth: max.hare, hpUpdatedAt: T0 }, tora: { currentHealth: 2, maxHealth: max.tora, hpUpdatedAt: T0 } } });
  await City.provisionCityEncounter(db, UID, { schemaVersion: 'city-encounter-1', operation: 'provisionSpot', spotId: SPOT }, 'cd'.repeat(32), T0);
  const wild = (body, now) => { db.clock.now = now; return Wild.transactWildDuel(db, UID, { schemaVersion: 'wild-duel-1', ...body }, now, { enabled: true, fightChase: true, fightAttrs: true, fightSeed: () => '4f'.repeat(32), battleId: () => `wd_${'1'.repeat(32)}` }); };
  const issueWild = () => wild({ operation: 'issue', requestId: 'req_beside_1', spotId: SPOT, tier: 'light', holobotId: 'ace', duelInputs: 'duel-inputs-2', fightRules: 'duel-rules-8' }, T0);
  const stored = () => structuredClone(db.read(`users/${UID}`).holobotVitals), run = () => db.read(`duelHealingRuns/${UID}`);
  return { db, max, duel, wild, issueWild, stored, run };
}
const rows = (ace, hare = 0, tora = 0) => [{ holobotId: 'ace', currentHealth: ace }, { holobotId: 'hare', currentHealth: hare }, { holobotId: 'tora', currentHealth: tora }];
const log = (duel, rank = 'Rookie') => recordFightLog(duel, smartPlayer(duel, 'ace', rank)).wire;

test('a run beside a wild duel: the settle after the fight changes no HP, neither of him who fought nor of the two who did not', async () => {
  const w = await world(), i = await w.issueWild(), r = await w.duel({ operation: 'issue', fielded: ['ace'] }, T0 + 60);
  await w.wild({ operation: 'settle', battleId: i.battleId, inputLog: log(i.duel) }, T0 + 90_000);
  const fought = w.stored();
  const s = await w.duel({ operation: 'settle', runId: r.runId, health: rows(59.136) }, T0 + 90_060);
  assert.deepEqual(w.stored(), fought); assert.deepEqual([w.run().open, s.alreadyProcessed], [false, false]);
  assert.equal(s.vitals.ace.currentHealth, effectiveHealth(fought.ace, T0 + 90_060), 'the answer says what is stored');
  assert.equal((await w.duel({ operation: 'settle', runId: r.runId, health: rows(1) }, T0 + 91_000)).alreadyProcessed, true); assert.deepEqual(w.stored(), fought);
});
test('the same with the run settled while the wild duel is still open', async () => {
  const w = await world(); await w.issueWild(); const r = await w.duel({ operation: 'issue', fielded: ['ace'] }, T0 + 60), before = w.stored();
  await w.duel({ operation: 'settle', runId: r.runId, health: rows(59.136) }, T0 + 30_000); assert.deepEqual(w.stored(), before); assert.equal(w.run().open, false);
});
for (const [how, close] of [['settled', (w, i) => w.wild({ operation: 'settle', battleId: i.battleId, inputLog: log(i.duel) }, T0 + 90_000)], ['left', (w, i) => w.wild({ operation: 'forfeit', battleId: i.battleId }, T0 + 90_000)]]) test(`a run opened just after a wild duel was ${how} changes nothing either`, async () => {
  const w = await world(), i = await w.issueWild(); await close(w, i);
  const before = w.stored(), r = await w.duel({ operation: 'issue', fielded: ['ace'] }, T0 + 91_000);
  await w.duel({ operation: 'settle', runId: r.runId, health: rows(20) }, T0 + 92_000); assert.deepEqual(w.stored(), before);
});
test('a wild duel nobody came back to counts only until its time is up', async () => {
  for (const hours of [1, 3, 26]) for (const touched of [false, true]) {
    const w = await world(); await w.issueWild(); const at = T0 + hours * 3_600_000;
    if (touched) try { await w.wild({ operation: 'forfeit', battleId: `wd_${'1'.repeat(32)}` }, at - 1_000); } catch {}
    const r = await w.duel({ operation: 'issue', fielded: ['ace'] }, at); await w.duel({ operation: 'settle', runId: r.runId, health: rows(59.136, r.vitals.hare.currentHealth, r.vitals.tora.currentHealth) }, at + 60_000);
    assert.equal(w.stored().ace.currentHealth, 59.136, `${hours} h`);
  }
});
test('a fight of the older kind that has just closed does not count: the server did not replay it', async () => {
  for (const prepare of [(w) => w.db.put(`rivalBattles/${UID}`, { openBattles: {}, rivalLastSettledAtMs: { kaz: T0 } }), (w) => { const matchId = `am_${'a'.repeat(32)}`; w.db.put(`arenaMatches/${UID}`, { schemaVersion: 'arena-healing-1', matchId, open: false, closedAtMs: T0 }); w.db.put(`arenaMatches/${UID}/matches/${matchId}`, { tournament: {} }); }]) {
    const w = await world(); prepare(w); const r = await w.duel({ operation: 'issue', fielded: ['ace'] }, T0 + 2_000);
    await w.duel({ operation: 'settle', runId: r.runId, health: rows(59.136) }, T0 + 3_000); assert.equal(w.stored().ace.currentHealth, 59.136);
  }
});
test('a live Arena fight that has just closed counts', async () => {
  const w = await world(), matchId = `am_${'a'.repeat(32)}`; w.db.put(`arenaMatches/${UID}`, { schemaVersion: 'arena-healing-1', matchId, open: false, closedAtMs: T0 }); w.db.put(`arenaMatches/${UID}/matches/${matchId}`, { duel: { mode: 'input-log' }, expiresAtMs: T0 + 1_800_000 });
  const before = w.stored(), r = await w.duel({ operation: 'issue', fielded: ['ace'] }, T0 + 2_000); await w.duel({ operation: 'settle', runId: r.runId, health: rows(59.136) }, T0 + 3_000); assert.deepEqual(w.stored(), before);
});
test('a value above the HP does not leave the run open beside a wild duel; a value that cannot be HP is refused', async () => {
  const w = await world(); await w.issueWild(); const r = await w.duel({ operation: 'issue', fielded: ['ace'] }, T0 + 60), before = w.stored();
  for (const bad of [-1, NaN, Infinity, '85', null]) await assert.rejects(w.duel({ operation: 'settle', runId: r.runId, health: rows(bad) }, T0 + 100)); assert.equal(w.run().open, true);
  await w.duel({ operation: 'settle', runId: r.runId, health: rows(10, 99, 99) }, T0 + 200); assert.deepEqual([w.stored(), w.run().open], [before, false]);
});
test('a paid heal on the bench beside a wild duel stays paid', async () => {
  const w = await world(); await w.issueWild(); const r = await w.duel({ operation: 'issue', fielded: ['ace'] }, T0 + 60);
  w.db.put(`duelHealingRuns/${UID}`, { ...w.run(), heals: [{ requestId: 'h', itemId: 'item.emergency_patch', holobotId: 'hare', before: 0, after: 30, usedAtMs: T0 + 70 }] });
  await w.duel({ operation: 'settle', runId: r.runId, health: rows(10) }, T0 + 200);
  assert.ok(w.stored().hare.currentHealth >= 33 && w.stored().hare.currentHealth < 34); assert.equal(w.stored().tora.currentHealth, 2);
});
const battle = (w, mode) => { const id = `rb_${'a'.repeat(24)}`; w.db.put(`rivalBattles/${UID}`, { openBattles: { [id]: T0 + 7_200_000 } }); w.db.put(`rivalBattles/${UID}/battles/${id}`, { battleId: id, duel: { mode } }); };
test('bound to an input-log rival duel: the run closes without the client\'s HP, and the rival settle writes the replay\'s', async () => {
  const w = await world(); battle(w, 'input-log'); const r = await w.duel({ operation: 'issue', fielded: ['ace'] }, T0 + 60), before = w.stored(); assert.ok(w.run().rivalBattleId);
  await w.duel({ operation: 'settle', runId: r.runId, health: rows(59.136) }, T0 + 1000);
  assert.deepEqual(w.stored(), before); assert.deepEqual([w.run().open, w.run().closedBy], [false, 'battle_closed'], 'the rival settle then writes its receipt rows (rivalSettleHp: capped)');
});
test('as before: bound to a legacy rival duel, or beside no fight of the server, the presented HP lands', async () => {
  for (const prepare of [(w) => battle(w, 'legacy'), () => {}, (w) => w.db.put(`wildDuels/${UID}`, { schemaVersion: 'wild-duel-state-1', open: null, progress: {}, closedAtMs: T0 - 11_000 })]) {
    const w = await world(); prepare(w); const r = await w.duel({ operation: 'issue', fielded: ['ace'] }, T0 + 60);
    await w.duel({ operation: 'settle', runId: r.runId, health: rows(59.136, 1, 0) }, T0 + 1000);
    assert.deepEqual(SQUAD.map(id => w.stored()[id].currentHealth), [59.136, 1, 0]); assert.equal(w.run().closedBy, undefined);
  }
});
test('as before: a wild duel left open does not touch a run bound to a legacy rival duel', async () => {
  const w = await world(); await w.issueWild(); battle(w, 'legacy'); const r = await w.duel({ operation: 'issue', fielded: ['ace'] }, T0 + 60);
  await w.duel({ operation: 'settle', runId: r.runId, health: rows(59.136) }, T0 + 1000); assert.equal(w.stored().ace.currentHealth, 59.136);
});
