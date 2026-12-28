// One toy before a wild duel: 10 points more that the wild Holobot joins on a win. Spent with the Unit, given back with it. Optional: a
// request without it, and every answer to it, is what it was.
import test from 'node:test';
import { bothRewards } from './lib/both-rewards.mjs';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { withFlagsAsync } from './lib/flag-env.mjs';
import { account, code, dump, FIGHT, rushLog, T0 } from './lib/live-hosts.mjs';
const require = createRequire(import.meta.url), City = require('../lib/city/cityEncounterHost.js'), Host = require('../lib/city/wildDuelHost.js'), W = require('../lib/lib/wildDuel.js');
const TOY = 'city_link_signal', TEN = 'duel-rules-10';
async function wild(units = { light: 3, medium: 1, heavy: 1 }) {
  const { db, uid, user } = account({ buddyUnits: units }); let n = 0;
  await City.provisionCityEncounter(db, uid, { schemaVersion: 'city-encounter-1', operation: 'provisionSpot', spotId: 'kuma_transit' }, 'cd'.repeat(32), T0);
  const call = (c, t) => { db.clock.now = t; return Host.transactWildDuel(db, uid, { schemaVersion: 'wild-duel-1', ...c }, t, { enabled: true, battleId: () => `wd_${String(n).padStart(32, '0')}`, ...FIGHT }); };
  return { db, uid, user, call, issue: (t, more = {}) => { n++; return call({ operation: 'issue', requestId: `req_toy_${n}`, spotId: 'kuma_transit', tier: 'light', holobotId: 'ace', duelInputs: 'duel-inputs-2', fightRules: TEN, ...more }, t); },
    quote: (t) => call({ operation: 'quote', spotId: 'kuma_transit' }, t), toys: () => db.read(`wildEncounterSessions/${uid}`).encounters.find((e) => e.holobotId === 'kuma').items.find((i) => i.kind === 'affinity_toy').remaining,
    leave: (i, t, left = true) => call({ operation: 'forfeit', battleId: i.battleId, ...(left ? { leftBeforeFight: true } : {}) }, t), mark: (i, t) => call({ operation: 'fight_started', battleId: i.battleId }, t), win: (i, t) => call({ operation: 'settle', battleId: i.battleId, inputLog: rushLog(i.duel) }, t) };
}
const ten = (f) => () => withFlagsAsync({ HOLOCITY_RULES_10: '1' }, f);

bothRewards(test, 'the chance: 10 points on top of the Unit and the earlier wins, never above certain; the next win is counted without it', (R79) => {
  assert.equal(W.WILD_TOY_BONUS, 0.1);
  assert.deepEqual([W.wildDuelChance01('light', 0, true), W.wildDuelChance01('medium', 1, true), W.wildDuelChance01('heavy', 0, true)], [0.35, R79 ? 1 : 0.75, 1]);
  assert.deepEqual([W.wildDuelWinOutcome('light', 0, 0.3, true).joined, W.wildDuelWinOutcome('light', 0, 0.3).joined], [true, false]);
  const o = W.wildDuelWinOutcome('light', 0, 0.9, true); assert.deepEqual([o.chance01, o.joined, o.nextChance01], [0.35, false, R79 ? 1 : 0.45]);
});

bothRewards(test, 'the toy is offered, spent when the duel is issued and said in each answer', (R79) => ten(async () => {
  const w = await wild(); assert.deepEqual((await w.quote(T0)).toy, { itemId: TOY, displayName: 'Pilot Link signal', remaining: 1, bonus01: 0.1 });
  const i = await w.issue(T0 + 1_000, { toyId: TOY }); assert.deepEqual([i.toy, i.chance01, w.toys()], [{ itemId: TOY, bonus01: 0.1 }, 0.35, 0]); assert.equal((await w.quote(T0 + 1_500)).toy.remaining, 0);
  const r = await w.win(i, T0 + 100_000); assert.deepEqual([r.winner, r.chance01, r.toySpent], ['player', 0.35, true]); assert.equal(w.toys(), 0);
  if (!r.joined) await assert.rejects(w.issue(T0 + 110_000, { toyId: TOY }), code(R79 ? 'toy_not_needed' : 'no_toy'));
})());

test('left before FIGHT!: the toy comes back with the Unit, once; after it, both are gone', ten(async () => {
  const w = await wild(), i = await w.issue(T0 + 1_000, { toyId: TOY }), units = () => w.user().buddyUnits.light; assert.deepEqual([units(), w.toys()], [2, 0]);
  assert.equal((await w.leave(i, T0 + 5_000)).toySpent, false); assert.deepEqual([units(), w.toys()], [3, 1]); assert.equal((await w.leave(i, T0 + 6_000)).toySpent, false); assert.deepEqual([units(), w.toys()], [3, 1]);
  const j = await w.issue(T0 + 10_000, { toyId: TOY }); assert.equal(j.duel.seed, i.duel.seed); await w.mark(j, T0 + 14_000); assert.equal((await w.leave(j, T0 + 15_000)).toySpent, true); assert.deepEqual([units(), w.toys()], [2, 0]);
}));

test('a duel replaced before FIGHT! gives its toy back, also to the new one; one replaced after it does not', ten(async () => {
  const w = await wild(); await w.issue(T0 + 1_000, { toyId: TOY }); await w.issue(T0 + 2_000, { toyId: TOY }); assert.equal(w.toys(), 0); const k = await w.issue(T0 + 3_000); assert.equal(w.toys(), 1); assert.ok(!('toy' in k));
  const l = await w.issue(T0 + 4_000, { toyId: TOY }); await w.mark(l, T0 + 8_000); await assert.rejects(w.issue(T0 + 9_000, { toyId: TOY }), code('no_toy')); await w.issue(T0 + 9_000); assert.equal(w.toys(), 0);
}));

test('refused before anything is spent: an unknown toy, one where the catch is certain anyway; the same request again answers the same duel', ten(async () => {
  const w = await wild(), before = dump(w.db);
  for (const toyId of ['city_buddy_unit', 'nope', 7, '', null, true]) await assert.rejects(w.issue(T0 + 1_000, { toyId }), code('invalid_request')); await assert.rejects(w.issue(T0 + 1_000, { tier: 'heavy', toyId: TOY }), code('toy_not_needed')); assert.equal(dump(w.db), before);
  const ask = { requestId: 'req_same_1', toyId: TOY }, a = await w.issue(T0 + 2_000, ask), b = await w.issue(T0 + 3_000, ask); assert.deepEqual([b.battleId, b.alreadyProcessed, b.toy, b.chance01, w.toys()], [a.battleId, true, a.toy, 0.35, 0]);
  await assert.rejects(w.issue(T0 + 4_000, { requestId: 'req_same_1' }), code('request_conflict'));
}));

test('without the field nothing speaks of a toy but the offer', ten(async () => {
  const w = await wild(), i = await w.issue(T0 + 1_000); assert.ok(!('toy' in i)); assert.equal(i.chance01, 0.25); const r = await w.win(i, T0 + 100_000); assert.ok(!('toySpent' in r)); assert.equal(r.chance01, 0.25);
  const j = await wild(), k = await j.issue(T0 + 1_000); assert.ok(!('toySpent' in await j.leave(k, T0 + 2_000))); assert.equal(j.toys(), 1);
}));

test('rewards-79: the second won duel always catches, and then no toy is taken', () => withFlagsAsync({ HOLOCITY_RULES_10: '1', HOLOCITY_REWARDS_79: '1' }, async () => {
  assert.deepEqual([W.wildDuelChance01('light', 0), W.wildDuelChance01('light', 1), W.wildDuelChances(1)], [0.25, 1, { light: 1, medium: 1, heavy: 1 }]);
  const w = await wild(); w.db.put(`wildDuels/${w.uid}`, { schemaVersion: 'wild-duel-state-1', progress: { kuma: { failedWins: 1, lastBattleId: 'x', updatedAtMs: 1 } }, open: null }); await assert.rejects(w.issue(T0 + 1_000, { toyId: TOY }), code('toy_not_needed'));
  const r = await w.win(await w.issue(T0 + 2_000), T0 + 100_000); assert.deepEqual([r.joined, r.chance01], [true, 1]);
}));
bothRewards(test, 'the sure win: the fourth, or the second', (R79) => { assert.deepEqual([W.wildDuelChance01('light', 1), W.wildDuelChance01('light', 2), W.wildDuelChance01('light', 3)], R79 ? [1, 1, 1] : [0.45, 0.65, 1]); });
