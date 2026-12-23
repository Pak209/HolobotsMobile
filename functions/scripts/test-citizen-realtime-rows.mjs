// citizen-realtime-1 (Pak 2026-11-30: citizen duels open for phone accounts in Unity). A REAL-TIME (legacy) Arena-gathering citizen
// issue keeps the player snapshot (playerCombatants): its duel block is {mode:'legacy'} and carries no player, so those rows are the
// only place the client reads who fights, each fighter's commandRules (desktopPracticeCommands) and the issued currentHealth its
// settle's HP rows must stay under. Known-bad (main f57762a / production rules-9): every citizen reply dropped playerCombatants, so a
// phone account's real-time citizen fight ran without the host's command rules and could write no HP loss back.
// Resolver and input-log citizen replies are unchanged (their duel block carries the player: desktop Unity / Lite read that).
// In-memory Firestore double (no emulator).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fakeDb } from './lib/fake-firestore.mjs';
const require = createRequire(import.meta.url);
const { transactRivalBattle } = require('../lib/rival/rivalBattleStore.js');
const { gatheringRoster } = require('../lib/story/arenaGathering.js');
const { desktopPracticeCommands } = require('../lib/lib/desktopPracticeCommands.js');

const now = Date.UTC(2026, 10, 30, 12), random = () => 0.4, SEED = '5c'.repeat(32);
const G = 'arena-gathering-1';
const LEGACY = { fightReplay: false, issueLegacy: true, allowLegacySettlement: true, fightSeed: () => SEED };
const RESOLVER = { ...LEGACY, issueLegacy: false };
const LIVE = { fightReplay: true, fightChase: true, fightAttrs: true, issueLegacy: false, allowLegacySettlement: true, fightSeed: () => SEED };
const LIVE_ONLY = { duelInputs: 'duel-inputs-2', fightRules: 'duel-rules-6' };

let serial = 0;
function world() {
  const db = fakeDb({ now }), uid = `ccr${serial++}`;
  db.put(`users/${uid}`, {
    holobots: [{ name: 'ACE', level: 20, experience: 0, nextLevelExp: 400, attributePoints: 0 }, { name: 'HARE', level: 12, experience: 0, nextLevelExp: 300, attributePoints: 0 }],
    holosTokens: 0, buddyUnits: { light: 0, medium: 0, heavy: 0 },
    travelSquad: { schemaVersion: 'travel-squad-1', revision: 1, holobotIds: ['hare', 'ace'] },
    storyFlags: { arenaGatheringSeen: true },
  });
  const citizen = gatheringRoster(uid)[0].citizenId;
  const call = (data, options) => transactRivalBattle(db, uid, { schemaVersion: 'rival-battle-3', ...data }, now, random, options);
  const issue = (extra, options) => call({ operation: 'issue', healthSchema: 'rival-health-1', storySchema: G, rivalId: citizen, ...extra }, options);
  const battle = id => db.read(`rivalBattles/${uid}/battles/${id}`);
  const profile = () => db.read(`users/${uid}`);
  const age = id => db.put(`rivalBattles/${uid}/battles/${id}`, { ...battle(id), issuedAtMs: now - 21000 });
  return { db, uid, citizen, call, issue, battle, profile, age };
}

test('known-bad first: a real-time citizen issue carries the player rows (squad, per-bot commandRules, issued HP)', async () => {
  const w = world();
  // The ledger has HARE hurt: the issued HP is the ledger's, not max.
  w.db.put(`users/${w.uid}`, { ...w.profile(), holobotVitals: { hare: { currentHealth: 30, maxHealth: 40, hpUpdatedAt: now } } });
  const r = await w.issue({}, LEGACY);
  assert.equal(r.duel.mode, 'legacy');
  assert.ok(Array.isArray(r.playerCombatants), 'known-bad: the citizen reply dropped playerCombatants');
  assert.deepEqual(r.playerCombatants.map(c => c.holobotId), ['hare', 'ace'], 'the travel squad the host issued, slot order');
  assert.deepEqual(r.playerCombatants.map(c => c.holobotId), r.battlefieldMovement.player.map(p => p.holobotId), 'the movement rows name the same squad');
  for (const c of r.playerCombatants) assert.deepEqual(c.commandRules, desktopPracticeCommands(c.holobotId), c.holobotId + ': the host table rules');
  assert.equal(r.playerCombatants[0].commandRules.guardCharges, 2, 'premise: the table differs per bot (hare)');
  const issued = w.battle(r.battleId).issuedVitals;
  for (const c of r.playerCombatants) assert.equal(c.currentHealth, issued[c.holobotId].currentHealth, c.holobotId + ': the issued HP');
  assert.ok(r.playerCombatants[0].currentHealth < r.playerCombatants[0].maxHealth, 'premise: hare starts hurt');
  // the citizen is still the opponent (bindGatheringRival) and the duel stays real time
  assert.equal(r.encounter.opponentPilot.pilotId, w.citizen);
  assert.deepEqual(Object.keys(r).sort(), ['schemaVersion', 'battleId', 'expiresAtMs', 'tier', 'encounter', 'status', 'duel', 'battlefieldMovement', 'playerCombatants'].sort());
});

test('the real-time citizen settle writes the lowered HP back and pays as before', async () => {
  const w = world();
  const r = await w.issue({}, LEGACY);
  const hare = r.playerCombatants.find(c => c.holobotId === 'hare');
  w.age(r.battleId);
  const settled = await w.call({ operation: 'settle', battleId: r.battleId, didWin: true, fielded: ['hare'], healthSchema: 'rival-health-1',
    health: [{ holobotId: 'hare', currentHealth: Math.floor(hare.currentHealth / 2) }] }, LEGACY);
  assert.equal(settled.holosGranted, 100);
  assert.equal(w.profile().holobotVitals.hare.currentHealth, Math.floor(hare.currentHealth / 2), 'the fight cost HP');
  // a row above the issued HP is still refused (downward only)
  const w2 = world(), r2 = await w2.issue({}, LEGACY); w2.age(r2.battleId);
  const ace = r2.playerCombatants.find(c => c.holobotId === 'ace');
  await assert.rejects(w2.call({ operation: 'settle', battleId: r2.battleId, didWin: true, healthSchema: 'rival-health-1', health: [{ holobotId: 'ace', currentHealth: ace.currentHealth + 1 }] }, LEGACY),
    e => e.code === 'invalid_request');
});

test('resolver and input-log citizen replies are unchanged: no playerCombatants (the duel block carries the player)', async () => {
  const resolver = await world().issue({ duelSchema: 'duel-receipt-1' }, RESOLVER);
  assert.equal(resolver.duel.mode, 'resolver');
  assert.equal(Object.hasOwn(resolver, 'playerCombatants'), false, 'desktop plan-and-send citizen reply unchanged');
  assert.deepEqual(resolver.duel.player.map(p => p.holobotId), ['hare', 'ace']);
  const live = await world().issue(LIVE_ONLY, LIVE);
  assert.equal(live.duel.mode, 'input-log');
  assert.equal(Object.hasOwn(live, 'playerCombatants'), false, 'Lite live citizen reply unchanged');
});

test('ordinary rival replies are unchanged: playerCombatants on every mode', async () => {
  const w = world();
  const r = await w.call({ operation: 'issue', healthSchema: 'rival-health-1' }, LEGACY);
  assert.equal(r.duel.mode, 'legacy');
  assert.deepEqual(r.playerCombatants.map(c => c.holobotId), ['hare', 'ace']);
});

// ---- P33 option A: at the daily cap a citizen legacy settle still closes and writes the HP rows (it pays 0) ----
test('P33: a real-time citizen win at the daily cap still writes the lowered HP, frees the slot and pays 0', async () => {
  const w = world();
  w.db.put(`rivalBattles/${w.uid}/ledger/legacyPayouts`, { schemaVersion: 'legacy-payouts-1', day: new Date(now).toISOString().slice(0, 10), rivalWins: 60, rivalLosses: 0, zoneRuns: 0, zoneKits: 0 });
  const r = await w.issue({}, LEGACY);
  const hare = r.playerCombatants.find(c => c.holobotId === 'hare');
  w.age(r.battleId);
  const settled = await w.call({ operation: 'settle', battleId: r.battleId, didWin: true, fielded: ['hare'], healthSchema: 'rival-health-1',
    health: [{ holobotId: 'hare', currentHealth: Math.floor(hare.currentHealth / 2) }] }, LEGACY);
  assert.equal(settled.holosGranted, 0); assert.equal(settled.payoutWithheld, 'daily_cap');
  assert.equal(w.profile().holobotVitals.hare.currentHealth, Math.floor(hare.currentHealth / 2), 'the HP rows are written');
  assert.deepEqual(w.db.read(`rivalBattles/${w.uid}`).openBattles, {}, 'the slot is free');
  assert.equal(w.db.read(`rivalBattles/${w.uid}/ledger/legacyPayouts`).rivalWins, 60, 'a capped settle spends no slot');
});
