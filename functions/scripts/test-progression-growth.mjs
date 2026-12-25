// b78: 3 attribute points for each level an award reaches; a drill gives +3 to +5. Neither rule is retroactive.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fakeDb } from './lib/fake-firestore.mjs';
const require = createRequire(import.meta.url);
const P = require('../lib/lib/progression.js');
const PE = require('../lib/lib/progressionEconomy.js');
const PT = require('../lib/lib/progressionTimers.js');
const BP = require('../lib/lib/battleProgression.js');
const AE = require('../lib/lib/arenaEconomy.js');
const { repairHolobotProgression, catchUpHolobotLevels } = require('../lib/lib/holobotRecordRepair.js');
const { transactClaimTrainingSession } = require('../lib/progression/claimTrainingSession.js');

const T = Date.UTC(2026, 11, 24, 12), MIN = 60_000;
const bot = (level, experience, over = {}) => ({ name: 'ACE', level, experience, nextLevelExp: P.calculateExperience(level + 1), attributePoints: 4, boostedAttributes: { attack: 40 }, ...over });

// ---- points per level ----
test('an award pays 3 points for every level it reaches, none without a level', () => {
  assert.equal(P.applyHolobotExperience(bot(1, 0), 199).attributePoints, 4);
  const one = P.applyHolobotExperience(bot(1, 0), 200);
  assert.deepEqual([one.level, one.attributePoints], [2, 7]);
  const many = P.applyHolobotExperience(bot(5, 1800), 100 * 11 * 11 - 1800);
  assert.deepEqual([many.level, many.attributePoints], [11, 4 + 6 * 3]);
  assert.deepEqual(many.boostedAttributes, { attack: 40 }, 'boosts already bought or drilled are untouched');
});

test('every EXP path pays the same 3: battle table, Arena settle, quest, drill', () => {
  const user = () => ({ holobots: [bot(10, 12099)], rewardSystem: {} });
  const row = BP.awardBattleExperienceRaw(user(), ['ace'], { kind: 'rival', tier: 0, didWin: true }, T).progression[0];
  assert.deepEqual([row.levelBefore, row.levelAfter, row.attributePoints], [10, 11, 7]);
  const arena = AE.buildArenaSettlementUpdatesRaw(user(), 'ACE', { tierId: 'rookie', didWin: true, opponentName: 'HARE', combosCompleted: 0, perfectDefenses: 0 }, new Date(T));
  assert.equal(arena.updates.holobots[0].attributePoints, 7);
  assert.equal(PE.applyQuestClaim(user(), { id: 'q', questId: 'forest_patrol', holobotName: 'ACE', holobotPower: 50000 }, 0).updates.holobots[0].attributePoints, 7);
  assert.equal(PE.applyTrainingClaim(user(), { courseId: 'attack', holobotName: 'ACE', statBoosts: { attack: 3 } }).updates.holobots[0].attributePoints, 7);
});

test('not retroactive: a level the stored EXP had already reached pays the old 1 point, with or without the record repair', () => {
  // EXP 335 at LV1 passed the 200 line under the older, dearer curve: LV2 was earned before this rule.
  const behind = bot(1, 335, { nextLevelExp: 400 });
  assert.deepEqual([P.applyHolobotExperience(behind, 0).level, P.applyHolobotExperience(behind, 0).attributePoints], [2, 5]);
  assert.equal(repairHolobotProgression(behind).holobot.attributePoints, 5);
  assert.equal(catchUpHolobotLevels([behind]).holobots[0].attributePoints, 5);
  // 335 + 200 = 535: LV2 was owed (1 point), LV3 is new (3 points). Repairing first gives the same record.
  const direct = P.applyHolobotExperience(behind, 200), healed = P.applyHolobotExperience(repairHolobotProgression(behind).holobot, 200);
  assert.deepEqual([direct.level, direct.attributePoints], [3, 4 + 1 + 3]); assert.equal(healed.attributePoints, direct.attributePoints);
  // an old record far behind its EXP gets no flood of points from one small award
  const old = P.applyHolobotExperience(bot(5, 90000), 1);
  assert.deepEqual([old.level, old.attributePoints], [30, 4 + 25]);
});

test('the record repair takes no points away from a Holobot grown under the new rule', () => {
  let h = bot(1, 0, { attributePoints: 1 });
  for (let i = 0; i < 60; i++) h = P.applyHolobotExperience(h, 200);
  assert.deepEqual([h.level, h.attributePoints], [10, 1 + 9 * 3]);
  assert.deepEqual(repairHolobotProgression(h), { ok: true, holobot: h, changes: [] });
  assert.equal(P.applyHolobotExperience(h, 0).attributePoints, 28);
});

// ---- drills ----
const pilot = (over = {}) => ({ holobots: [bot(10, 11000)], dailyEnergy: 100, rewardSystem: {}, ...over });
const start = (courseId, roll, profile = pilot()) => PT.buildTrainingStart(profile, { courseId, holobotName: 'ACE', requestId: 'growth_drill_1' }, T, roll);

test('a new single-stat drill rolls 3, 4 or 5; BALANCED keeps its proportion, rounded down (1 or 2 on each stat)', () => {
  for (const id of ['attack', 'defense', 'health', 'speed', 'special'])
    assert.deepEqual([0, 0.34, 0.67, 0.999999].map(r => start(id, r).run.statBoosts), [3, 4, 5, 5].map(n => ({ [id]: n })), id);
  for (const [roll, n] of [[0, 1], [0.999999, 2]])
    assert.deepEqual(start('balanced', roll).run.statBoosts, { attack: n, defense: n, health: n, special: n, speed: n });
});

test('length, energy and EXP of the drills are unchanged', () => {
  for (const c of PE.TRAINING_ECONOMY) assert.deepEqual([c.durationMinutes, c.energyCost, c.expReward], c.id === 'balanced' ? [60, 20, 140] : [30, 10, 70], c.id);
});

const oldRun = (over = {}) => ({ schemaVersion: 'progression-timers-1', quests: {}, training: { runId: 'tr_before_change', courseId: 'attack', holobotName: 'ACE', statBoosts: { attack: 18 }, expReward: 70, energyCost: 10, startedAtMs: T, endsAtMs: T + 30 * MIN, ...over } });
function claimWorld(over) {
  const db = fakeDb({ now: T }), uid = 'growth';
  // the claim writes with set(..., { merge: true }); the double's set replaces, so merge here
  const run = db.runTransaction.bind(db);
  db.runTransaction = fn => run(tx => { const set = tx.set.bind(tx); tx.set = (ref, data, o) => set(ref, o?.merge ? { ...db.read(ref.path), ...data } : data); return fn(tx); });
  db.put(`users/${uid}`, pilot(over));
  return { claim: (now, legacyTimers = false) => transactClaimTrainingSession(db, uid, now, { legacyTimers }), user: () => db.read(`users/${uid}`) };
}

test('a drill already running keeps the boost the server rolled at its start, is paid once, and earlier boosts stay', async () => {
  const w = claimWorld({ progressionTimers: oldRun() });
  assert.deepEqual(await w.claim(T + 30 * MIN), { claimed: true });
  assert.equal(w.user().holobots[0].boostedAttributes.attack, 40 + 18);
  assert.deepEqual(await w.claim(T + 31 * MIN), { claimed: true, alreadyProcessed: true });
  assert.equal(w.user().holobots[0].boostedAttributes.attack, 58);
  const b = { attack: 8, defense: 8, health: 8, special: 8, speed: 8 };
  const balanced = claimWorld({ progressionTimers: oldRun({ courseId: 'balanced', statBoosts: b, expReward: 140, energyCost: 20, endsAtMs: T + 60 * MIN }) });
  await balanced.claim(T + 60 * MIN);
  assert.deepEqual(balanced.user().holobots[0].boostedAttributes, { ...b, attack: 48 });
});

test('a running drill does not lock the account: its record still reads, and a value no rule ever rolled is still refused', () => {
  assert.equal(PT.readProgressionTimers(oldRun()).training.statBoosts.attack, 18);
  assert.throws(() => PT.readProgressionTimers(oldRun({ statBoosts: { attack: 19 } })), e => e.code === 'unavailable');
});

test('a drill record the server did not write is held to the new top value', async () => {
  const w = claimWorld({ rewardSystem: { activeTraining: { courseId: 'attack', holobotName: 'ACE', statBoosts: { attack: 18 }, expReward: 70, endsAt: new Date(T).toISOString() } } });
  await w.claim(T + MIN, true);
  assert.equal(w.user().holobots[0].boostedAttributes.attack, 45);
});
